import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "../db/helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "../db/helpers";

/**
 * Autorización con PIN de gerente (especificación, secciones 1 y 2): una acción
 * sensible la autoriza un gerente o dueño tecleando su PIN, sin abrir sesión.
 *
 * Se prueba la función real `authorizeWithManagerPin(membershipId, pin, permissionKey)`
 * contra Supabase local. Lo único simulado es de dónde salen la sesión y la cookie de
 * vinculación (en la aplicación, de las cookies de la petición): aquí las fija cada
 * prueba. El negocio NUNCA es un argumento.
 */

const ctx = vi.hoisted(() => ({
  session: null as unknown,
  device: null as { orgId: string; branchId: string } | null,
}));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient: admin } = await import("../db/helpers");
  return {
    createServerClient: async () => ctx.session,
    createAdminClient: () => admin(),
  };
});
vi.mock("@/lib/auth/session", () => ({ readDevice: async () => ctx.device }));

import {
  attemptAuthorization,
  authorizeWithManagerPin,
  listAuthorizers,
  redeemManagerAuthorization,
  requestManagerAuthorization,
  setOwnAuthorizationPin,
} from "@/lib/auth/authorize";
import { hashPin } from "@/lib/auth/pin";
import { openStaffSession, unlockStaff } from "@/lib/auth/pin-access";
import { createStaff, resetStaffPin } from "@/lib/auth/staff";

const env = loadLocalEnv();
const admin = adminClient();

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
const userIds: string[] = [];

interface Member extends TestUser {
  membershipId: string;
  pin: string;
}

let pinSeq = 2000;
const freshPin = () => String(pinSeq++);

/** Miembro con cuenta de correo (gerente, dueño o cajero con correo). */
async function emailMember(org: OrgWithOwner, role: string): Promise<Member> {
  const user = await createUser(role);
  userIds.push(user.userId);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.memberships (org_id, user_id, role, display_name)
     values ($1, $2, $3, $4) returning id`,
    [org.orgId, user.userId, role, `${role} ${user.userId.slice(0, 6)}`],
  );
  return { ...user, membershipId: rows[0].id, pin: "" };
}

/** Gerente (o dueño) con correo que se fijó a sí mismo un PIN de autorización. */
async function managerWithPin(org: OrgWithOwner, role: "manager" | "owner" = "manager"): Promise<Member> {
  const m = await emailMember(org, role);
  m.pin = freshPin();
  const res = await setOwnAuthorizationPin(m.client, admin, { orgId: org.orgId, pin: m.pin });
  if (!res.ok) throw new Error(`fijar PIN de autorización: ${res.error}`);
  return m;
}

interface Cashier {
  membershipId: string;
  userId: string;
  pin: string;
  session: SupabaseClient;
}

/** Cajero con cuenta interna y sesión abierta con PIN. */
async function cashierSession(org: OrgWithOwner, role: "cashier" | "waiter" = "cashier"): Promise<Cashier> {
  const pin = freshPin();
  const created = await createStaff(org.client, admin, {
    orgId: org.orgId,
    role,
    displayName: `Cajero ${pin}`,
    pin,
  });
  if (!created.ok) throw new Error(`alta: ${created.error}`);
  const session = anonClient();
  const res = await unlockStaff(admin, session, { orgId: org.orgId }, created.membershipId, pin);
  if (!res.ok) throw new Error(`entrada con PIN: ${res.reason}`);
  const { data } = await session.auth.getUser();
  return { membershipId: created.membershipId, userId: data.user!.id, pin, session };
}

/** Fija quién tiene la sesión y a qué negocio está vinculada la computadora. */
function at(session: SupabaseClient | null, org: OrgWithOwner | null): void {
  ctx.session = session ?? anonClient();
  ctx.device = org ? { orgId: org.orgId, branchId: org.branchId } : null;
}

interface PinState {
  pin_failed_attempts: number;
  pin_locked_until: Date | null;
  pin_hash: string | null;
}
async function pinState(membershipId: string): Promise<PinState> {
  const { rows } = await db.query<PinState>(
    "select pin_failed_attempts, pin_locked_until, pin_hash from public.memberships where id = $1",
    [membershipId],
  );
  return rows[0];
}

interface LogRow {
  event: string;
  actor_membership_id: string | null;
  detail: string | null;
}
async function log(orgId: string, membershipId: string): Promise<LogRow[]> {
  const { rows } = await db.query<LogRow>(
    `select event, actor_membership_id, detail from public.access_log
      where org_id = $1 and membership_id = $2 order by created_at, id`,
    [orgId, membershipId],
  );
  return rows;
}
const events = async (orgId: string, membershipId: string) =>
  (await log(orgId, membershipId)).map((r) => r.event);

async function sessionCount(userIdList: string[]): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from auth.sessions where user_id = any($1)",
    [userIdList],
  );
  return rows[0].n;
}

const PERMISSION = "sale.cancel";

let cashier: Cashier;
let manager: Member;

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Autoriza A ${run}`);
  b = await createOrgWithOwner(`Autoriza B ${run}`);
  cashier = await cashierSession(a);
  manager = await managerWithPin(a);
}, 120_000);

afterAll(async () => {
  try {
    const orgIds = [a, b].filter(Boolean).map((o) => o.orgId);
    const { rows } = await db.query<{ id: string }>(
      "select id from auth.users where raw_app_meta_data ->> 'org_id' = any($1)",
      [orgIds],
    );
    await cleanup(orgIds, [
      ...[a, b].filter(Boolean).map((o) => o.userId),
      ...userIds,
      ...rows.map((r) => r.id),
    ]);
  } finally {
    await db?.end();
  }
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("autorizar con PIN de gerente", () => {
  it("gerente del mismo negocio con el permiso: ok y su id; queda en la bitácora quién pidió y qué", async () => {
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: true,
      authorizedBy: manager.membershipId,
    });
    const last = (await log(a.orgId, manager.membershipId)).at(-1);
    expect(last).toEqual({
      event: "pin_authorize_ok",
      actor_membership_id: cashier.membershipId,
      detail: PERMISSION,
    });
  });

  it("el dueño con PIN de autorización también autoriza", async () => {
    const owner = await managerWithPin(a, "owner");
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(owner.membershipId, owner.pin, "settings.manage")).toEqual({
      ok: true,
      authorizedBy: owner.membershipId,
    });
  });

  it("autorizar nunca crea ni cierra sesiones: ni del gerente ni de quien pide", async () => {
    at(cashier.session, a);
    const users = [manager.userId, cashier.userId];
    const before = await sessionCount(users);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
    expect((await authorizeWithManagerPin(manager.membershipId, "999999", PERMISSION)).ok).toBe(false);
    expect(await sessionCount(users)).toBe(before);
    // La sesión del cajero sigue siendo la del cajero y sigue viva.
    const { data } = await cashier.session.auth.getUser();
    expect(data.user?.id).toBe(cashier.userId);
    const refreshed = await cashier.session.auth.refreshSession();
    expect(refreshed.error).toBeNull();
    expect(await sessionCount(users)).toBe(before);
    // Y la del gerente (correo) también.
    expect((await manager.client.auth.getUser()).data.user?.id).toBe(manager.userId);
    // Limpia el fallo para no afectar a otras pruebas.
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
  });

  it("el PIN de otro cajero: no_permission, sin comparar el PIN ni gastar intentos", async () => {
    const other = await cashierSession(a);
    at(cashier.session, a);
    const before = await pinState(other.membershipId);
    expect(await authorizeWithManagerPin(other.membershipId, other.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "no_permission",
    });
    // La respuesta es la misma con un PIN equivocado: no dice nada sobre el PIN.
    for (let i = 0; i < 6; i++) {
      expect(await authorizeWithManagerPin(other.membershipId, "999999", PERMISSION)).toEqual({
        ok: false,
        reason: "no_permission",
      });
    }
    expect(await pinState(other.membershipId)).toEqual(before);
    expect((await events(a.orgId, other.membershipId)).at(-1)).toBe("pin_authorize_no_permission");
    // El cajero tampoco se autoriza a sí mismo.
    expect(await authorizeWithManagerPin(cashier.membershipId, cashier.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "no_permission",
    });
  });

  it("un cajero o mesero con correo tampoco autoriza, aunque tenga PIN", async () => {
    const emailCashier = await emailMember(a, "cashier");
    const pin = freshPin();
    await db.query("update public.memberships set pin_hash = $1 where id = $2", [
      await hashPin(a.orgId, pin),
      emailCashier.membershipId,
    ]);
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(emailCashier.membershipId, pin, PERMISSION)).toEqual({
      ok: false,
      reason: "no_permission",
    });
  });

  it("gerente de OTRO negocio: invalid, sin tocar su contador ni su bitácora", async () => {
    const foreign = await managerWithPin(b);
    const before = await pinState(foreign.membershipId);
    const logBefore = await events(b.orgId, foreign.membershipId);
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(foreign.membershipId, foreign.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    for (let i = 0; i < 6; i++) {
      expect(await authorizeWithManagerPin(foreign.membershipId, "999999", PERMISSION)).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
    expect(await pinState(foreign.membershipId)).toEqual(before);
    expect(await events(b.orgId, foreign.membershipId)).toEqual(logBefore);
    // En su propio negocio sí autoriza.
    const cashierB = await cashierSession(b);
    at(cashierB.session, b);
    expect(await authorizeWithManagerPin(foreign.membershipId, foreign.pin, PERMISSION)).toEqual({
      ok: true,
      authorizedBy: foreign.membershipId,
    });
  });

  it("PIN incorrecto: invalid y suma un intento; membresía inexistente o datos mal formados: invalid", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(1);
    expect((await log(a.orgId, m.membershipId)).at(-1)).toEqual({
      event: "pin_authorize_failed",
      actor_membership_id: cashier.membershipId,
      detail: PERMISSION,
    });
    expect(await authorizeWithManagerPin(randomUUID(), m.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await authorizeWithManagerPin("no-es-uuid", m.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    for (const bad of ["", "12", "1234567", "12a4", "' or 1=1 --"]) {
      expect(await authorizeWithManagerPin(m.membershipId, bad, PERMISSION), bad).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
    // Un PIN que no puede ser válido no gasta intentos.
    expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(1);
    // Un permiso que no existe no lo tiene nadie.
    for (const key of ["no.existe", "", "sale.cancel; drop table x", null as unknown as string]) {
      expect(await authorizeWithManagerPin(m.membershipId, m.pin, key), String(key)).toEqual({
        ok: false,
        reason: "no_permission",
      });
    }
    // El PIN nunca queda en la bitácora.
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.access_log
        where org_id = $1 and (event like '%' || $2 || '%' or detail like '%' || $2 || '%')`,
      [a.orgId, m.pin],
    );
    expect(rows[0].n).toBe(0);
  });

  it("5 fallos bloquean 5 minutos con el mismo bloqueo del PIN de entrada; bloqueado, el PIN correcto devuelve locked", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    for (let i = 1; i <= 4; i++) {
      expect(await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION), `fallo ${i}`).toEqual({
        ok: false,
        reason: "invalid",
      });
      expect((await pinState(m.membershipId)).pin_locked_until).toBeNull();
    }
    const t0 = Date.now();
    expect(await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    const locked = await pinState(m.membershipId);
    expect(locked.pin_failed_attempts).toBe(5);
    const ms = locked.pin_locked_until!.getTime() - t0;
    expect(ms).toBeGreaterThan(4.5 * 60_000);
    expect(ms).toBeLessThan(5.5 * 60_000);

    expect(await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await authorizeWithManagerPin(m.membershipId, "999998", PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await pinState(m.membershipId)).toEqual(locked);

    await db.query(
      "update public.memberships set pin_locked_until = now() - interval '1 second' where id = $1",
      [m.membershipId],
    );
    expect(await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).toEqual({
      ok: true,
      authorizedBy: m.membershipId,
    });
    const after = await pinState(m.membershipId);
    expect(after.pin_failed_attempts).toBe(0);
    expect(after.pin_locked_until).toBeNull();

    expect((await events(a.orgId, m.membershipId)).filter((e) => e !== "pin_set")).toEqual([
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_locked",
      "pin_authorize_while_locked",
      "pin_authorize_while_locked",
      "pin_authorize_ok",
    ]);
  });

  it("el contador es por membresía: los fallos de un gerente no se mezclan con los de otro", async () => {
    const one = await managerWithPin(a);
    const two = await managerWithPin(a);
    at(cashier.session, a);
    for (let i = 0; i < 3; i++) await authorizeWithManagerPin(one.membershipId, "999999", PERMISSION);
    await authorizeWithManagerPin(two.membershipId, "999999", PERMISSION);
    expect((await pinState(one.membershipId)).pin_failed_attempts).toBe(3);
    expect((await pinState(two.membershipId)).pin_failed_attempts).toBe(1);
    // Que otro autorice bien no borra los fallos del primero.
    expect((await authorizeWithManagerPin(two.membershipId, two.pin, PERMISSION)).ok).toBe(true);
    expect((await pinState(two.membershipId)).pin_failed_attempts).toBe(0);
    expect((await pinState(one.membershipId)).pin_failed_attempts).toBe(3);
    // El PIN de un gerente no sirve para autorizar como otro: cuenta como fallo.
    expect(await authorizeWithManagerPin(one.membershipId, two.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await authorizeWithManagerPin(one.membershipId, "999999", PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect((await pinState(two.membershipId)).pin_locked_until).toBeNull();
    // Tampoco se mezcla con el contador de quien pide.
    expect((await pinState(cashier.membershipId)).pin_failed_attempts).toBe(0);
  });

  it("intentos concurrentes no superan el límite: exactamente 5 se evalúan", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        authorizeWithManagerPin(m.membershipId, String(900000 + i), PERMISSION),
      ),
    );
    const reasons = results.map((r) => (r.ok ? "ok" : r.reason));
    expect(reasons.filter((r) => r === "invalid")).toHaveLength(4);
    expect(reasons.filter((r) => r === "locked")).toHaveLength(8);
    expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(5);
  });

  it("un gerente desactivado no autoriza, ni con el PIN correcto, y no gasta intentos", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).ok).toBe(true);
    const off = await a.client.from("memberships").update({ active: false }).eq("id", m.membershipId);
    expect(off.error).toBeNull();
    const before = await pinState(m.membershipId);
    expect(await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await pinState(m.membershipId)).toEqual(before);
    expect((await events(a.orgId, m.membershipId)).at(-1)).toBe("pin_authorize_inactive");
  });

  it("si el dueño le quita el permiso al rol gerente, el gerente deja de autorizar en ese instante", async () => {
    const c = await createOrgWithOwner(`Autoriza C ${randomUUID().slice(0, 8)}`);
    try {
      const m = await managerWithPin(c);
      const cashierC = await cashierSession(c);
      at(cashierC.session, c);
      expect((await authorizeWithManagerPin(m.membershipId, m.pin, "sale.refund")).ok).toBe(true);

      const removed = await c.client
        .from("role_permissions")
        .delete()
        .eq("org_id", c.orgId)
        .eq("role", "manager")
        .eq("permission_key", "sale.refund");
      expect(removed.error).toBeNull();

      const before = await pinState(m.membershipId);
      expect(await authorizeWithManagerPin(m.membershipId, m.pin, "sale.refund")).toEqual({
        ok: false,
        reason: "no_permission",
      });
      expect(await pinState(m.membershipId)).toEqual(before);
      // Otro permiso que sí conserva sigue sirviendo, y el dueño conserva todos.
      expect((await authorizeWithManagerPin(m.membershipId, m.pin, "sale.cancel")).ok).toBe(true);
      // De fábrica el gerente no tiene settings.manage.
      expect(await authorizeWithManagerPin(m.membershipId, m.pin, "settings.manage")).toEqual({
        ok: false,
        reason: "no_permission",
      });

      const added = await c.client
        .from("role_permissions")
        .insert({ org_id: c.orgId, role: "manager", permission_key: "sale.refund" });
      expect(added.error).toBeNull();
      expect((await authorizeWithManagerPin(m.membershipId, m.pin, "sale.refund")).ok).toBe(true);
    } finally {
      const { rows } = await db.query<{ id: string }>(
        "select id from auth.users where raw_app_meta_data ->> 'org_id' = $1",
        [c.orgId],
      );
      await cleanup([c.orgId], [c.userId, ...rows.map((r) => r.id)]);
    }
  });

  it("un gerente sin PIN de autorización, o una cuenta interna ascendida a gerente: invalid", async () => {
    const noPin = await emailMember(a, "manager");
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(noPin.membershipId, "1234", PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await pinState(noPin.membershipId)).pin_failed_attempts).toBe(0);

    // Cuenta interna (su PIN lo eligió quien la dio de alta) ascendida con un UPDATE.
    const promoted = await cashierSession(a);
    await db.query("update public.memberships set role = 'manager' where id = $1", [
      promoted.membershipId,
    ]);
    expect(await authorizeWithManagerPin(promoted.membershipId, promoted.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await events(a.orgId, promoted.membershipId)).at(-1)).toBe("pin_authorize_not_allowed");
    expect((await pinState(promoted.membershipId)).pin_failed_attempts).toBe(0);
  });
});

describe("el negocio sale de la sesión, nunca del navegador", () => {
  it("sin sesión: invalid", async () => {
    at(null, a);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    at(null, null);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("una sesión de empleado sin cookie de vinculación, o con la de otro negocio: invalid", async () => {
    at(cashier.session, null);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    // Caja vinculada a B con sesión de un cajero de A: ni autoriza con el gerente de
    // A ni con uno de B.
    const foreign = await managerWithPin(b);
    at(cashier.session, b);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await authorizeWithManagerPin(foreign.membershipId, foreign.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await pinState(foreign.membershipId)).pin_failed_attempts).toBe(0);
  });

  it("quien pide con cuenta de correo usa su único negocio; con varios, el de la caja vinculada o nada", async () => {
    // Cajero con correo de un solo negocio: su negocio.
    const emailCashier = await emailMember(a, "cashier");
    at(emailCashier.client, null);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);

    // Miembro de A y de B sin caja vinculada: no hay negocio actual, no se adivina.
    const dual = await emailMember(a, "cashier");
    await db.query(
      "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'cashier', 'Doble')",
      [b.orgId, dual.userId],
    );
    const foreign = await managerWithPin(b);
    at(dual.client, null);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    // En la caja de A, el negocio es A: el gerente de B no sirve.
    at(dual.client, a);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
    expect(await authorizeWithManagerPin(foreign.membershipId, foreign.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    at(dual.client, b);
    expect((await authorizeWithManagerPin(foreign.membershipId, foreign.pin, PERMISSION)).ok).toBe(true);

    // Dueño de B en una caja vinculada a A (donde no es miembro): su negocio es B, no A.
    at(b.client, a);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("quien pide debe ser miembro ACTIVO: desactivado ya no puede pedir autorizaciones", async () => {
    const emailCashier = await emailMember(a, "cashier");
    at(emailCashier.client, a);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
    await db.query("update public.memberships set active = false where id = $1", [
      emailCashier.membershipId,
    ]);
    expect(await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    // Tampoco llamando a la función de la base con su id.
    const direct = await attemptAuthorization(admin, {
      orgId: a.orgId,
      requesterId: emailCashier.membershipId,
      membershipId: manager.membershipId,
      pin: manager.pin,
      permissionKey: PERMISSION,
    });
    expect(direct).toEqual({ status: "invalid" });
    expect((await pinState(manager.membershipId)).pin_failed_attempts).toBe(0);
  });

  it("todos los caminos calculan exactamente un hash", async () => {
    const off = await managerWithPin(a);
    await db.query("update public.memberships set active = false where id = $1", [off.membershipId]);
    const spy = vi.spyOn(bcrypt, "hash");
    const cases: [string, SupabaseClient | null, OrgWithOwner | null, string, string, string][] = [
      ["correcto", cashier.session, a, manager.membershipId, manager.pin, PERMISSION],
      ["incorrecto", cashier.session, a, manager.membershipId, "999999", PERMISSION],
      ["sin permiso", cashier.session, a, cashier.membershipId, cashier.pin, PERMISSION],
      ["inactivo", cashier.session, a, off.membershipId, off.pin, PERMISSION],
      ["inexistente", cashier.session, a, randomUUID(), "999999", PERMISSION],
      ["id mal formado", cashier.session, a, "x", "999999", PERMISSION],
      ["pin mal formado", cashier.session, a, manager.membershipId, "abc", PERMISSION],
      ["permiso mal formado", cashier.session, a, manager.membershipId, manager.pin, "x"],
      ["sin sesión", null, a, manager.membershipId, manager.pin, PERMISSION],
      ["sin negocio", cashier.session, null, manager.membershipId, manager.pin, PERMISSION],
    ];
    for (const [label, session, org, id, pin, key] of cases) {
      at(session, org);
      spy.mockClear();
      await authorizeWithManagerPin(id, pin, key);
      expect(spy, label).toHaveBeenCalledTimes(1);
    }
    // Deja al gerente compartido sin fallos pendientes.
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
  });
});

describe("comprobante de autorización para acciones futuras (ventas)", () => {
  it("se canjea una sola vez, por quien la pidió y para ese permiso; devuelve quién autorizó", async () => {
    at(cashier.session, a);
    const granted = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION);
    if (!granted.ok) throw new Error(granted.reason);
    expect(granted.authorizedBy).toBe(manager.membershipId);
    expect(granted.authorizationId).toMatch(/^[0-9a-f-]{36}$/);

    // Otro permiso, otra persona u otro negocio: no vale (y no lo gasta).
    expect(await redeemManagerAuthorization(granted.authorizationId, "sale.refund")).toEqual({ ok: false });
    const other = await cashierSession(a);
    at(other.session, a);
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({ ok: false });
    at(b.client, null);
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({ ok: false });
    at(null, a);
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({ ok: false });

    at(cashier.session, a);
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({
      ok: true,
      authorizedBy: manager.membershipId,
    });
    // Una sola vez.
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({ ok: false });
    expect(await redeemManagerAuthorization(randomUUID(), PERMISSION)).toEqual({ ok: false });
    expect(await redeemManagerAuthorization("no-es-uuid", PERMISSION)).toEqual({ ok: false });
  });

  it("caduca a los 2 minutos", async () => {
    at(cashier.session, a);
    const t0 = Date.now();
    const granted = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION);
    if (!granted.ok) throw new Error(granted.reason);
    const { rows } = await db.query<{ expires_at: Date }>(
      "select expires_at from public.pin_authorizations where id = $1",
      [granted.authorizationId],
    );
    const ms = rows[0].expires_at.getTime() - t0;
    expect(ms).toBeGreaterThan(1.5 * 60_000);
    expect(ms).toBeLessThan(2.5 * 60_000);
    await db.query(
      "update public.pin_authorizations set expires_at = now() - interval '1 second' where id = $1",
      [granted.authorizationId],
    );
    expect(await redeemManagerAuthorization(granted.authorizationId, PERMISSION)).toEqual({ ok: false });
  });

  it("no vale si entre autorizar y canjear el gerente fue desactivado o su rol perdió el permiso", async () => {
    const c = await createOrgWithOwner(`Autoriza D ${randomUUID().slice(0, 8)}`);
    try {
      const m = await managerWithPin(c);
      const cashierC = await cashierSession(c);
      at(cashierC.session, c);
      const first = await requestManagerAuthorization(m.membershipId, m.pin, "sale.refund");
      const second = await requestManagerAuthorization(m.membershipId, m.pin, "sale.cancel");
      if (!first.ok || !second.ok) throw new Error("no autorizó");
      await c.client
        .from("role_permissions")
        .delete()
        .eq("org_id", c.orgId)
        .eq("role", "manager")
        .eq("permission_key", "sale.refund");
      expect(await redeemManagerAuthorization(first.authorizationId, "sale.refund")).toEqual({ ok: false });
      await db.query("update public.memberships set active = false where id = $1", [m.membershipId]);
      expect(await redeemManagerAuthorization(second.authorizationId, "sale.cancel")).toEqual({ ok: false });
    } finally {
      const { rows } = await db.query<{ id: string }>(
        "select id from auth.users where raw_app_meta_data ->> 'org_id' = $1",
        [c.orgId],
      );
      await cleanup([c.orgId], [c.userId, ...rows.map((r) => r.id)]);
    }
  });

  it("un intento fallido no deja comprobante", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION);
    await authorizeWithManagerPin(cashier.membershipId, cashier.pin, PERMISSION);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.pin_authorizations where authorized_by = any($1)",
      [[m.membershipId, cashier.membershipId]],
    );
    expect(rows[0].n).toBe(0);
  });
});

describe("quién aparece para autorizar", () => {
  it("solo gerentes y dueños activos, con PIN de autorización y con ese permiso, del negocio de la sesión", async () => {
    const c = await createOrgWithOwner(`Autoriza E ${randomUUID().slice(0, 8)}`);
    try {
      const withPin = await managerWithPin(c);
      const owner = await managerWithPin(c, "owner");
      await emailMember(c, "manager"); // sin PIN
      const off = await managerWithPin(c);
      await db.query("update public.memberships set active = false where id = $1", [off.membershipId]);
      const cashierC = await cashierSession(c);
      const promoted = await cashierSession(c);
      await db.query("update public.memberships set role = 'manager' where id = $1", [
        promoted.membershipId,
      ]);

      at(cashierC.session, c);
      const listed = await listAuthorizers("sale.cancel");
      expect(listed.map((m) => m.id).sort()).toEqual([withPin.membershipId, owner.membershipId].sort());
      for (const row of listed) expect(Object.keys(row).sort()).toEqual(["displayName", "id"]);
      // settings.manage: de fábrica solo el dueño.
      expect((await listAuthorizers("settings.manage")).map((m) => m.id)).toEqual([owner.membershipId]);
      expect(await listAuthorizers("no.existe")).toEqual([]);

      // Otro negocio, sin sesión o sin caja: nada.
      at(cashier.session, a);
      expect((await listAuthorizers("sale.cancel")).map((m) => m.id)).not.toContain(withPin.membershipId);
      at(null, c);
      expect(await listAuthorizers("sale.cancel")).toEqual([]);
      at(cashierC.session, null);
      expect(await listAuthorizers("sale.cancel")).toEqual([]);
    } finally {
      const { rows } = await db.query<{ id: string }>(
        "select id from auth.users where raw_app_meta_data ->> 'org_id' = $1",
        [c.orgId],
      );
      await cleanup([c.orgId], [c.userId, ...rows.map((r) => r.id)]);
    }
  });
});

describe("PIN de autorización: lo fija cada gerente o dueño para sí mismo", () => {
  it("lo fija con su sesión de correo; se guarda solo el hash y no se cierra su sesión", async () => {
    const m = await emailMember(a, "manager");
    const pin = freshPin();
    const before = await sessionCount([m.userId]);
    expect(await setOwnAuthorizationPin(m.client, admin, { orgId: a.orgId, pin })).toEqual({ ok: true });
    const state = await pinState(m.membershipId);
    expect(state.pin_hash).toBe(await hashPin(a.orgId, pin));
    expect(state.pin_hash).not.toContain(pin);
    expect(await sessionCount([m.userId])).toBe(before);
    expect(await log(a.orgId, m.membershipId)).toEqual([
      { event: "pin_set", actor_membership_id: m.membershipId, detail: null },
    ]);
    // Cambiarlo: el viejo deja de servir.
    const next = freshPin();
    expect(await setOwnAuthorizationPin(m.client, admin, { orgId: a.orgId, pin: next })).toEqual({ ok: true });
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(m.membershipId, pin, PERMISSION)).ok).toBe(false);
    expect((await authorizeWithManagerPin(m.membershipId, next, PERMISSION)).ok).toBe(true);
  });

  it("no acepta un PIN repetido en el negocio ni uno mal formado", async () => {
    const m = await emailMember(a, "manager");
    expect(await setOwnAuthorizationPin(m.client, admin, { orgId: a.orgId, pin: manager.pin })).toEqual({
      ok: false,
      error: "pin_taken",
    });
    for (const bad of ["123", "1234567", "12a4", ""]) {
      expect(await setOwnAuthorizationPin(m.client, admin, { orgId: a.orgId, pin: bad })).toEqual({
        ok: false,
        error: "invalid",
      });
    }
    expect(await setOwnAuthorizationPin(m.client, admin, { orgId: "x", pin: freshPin() })).toEqual({
      ok: false,
      error: "invalid",
    });
    expect((await pinState(m.membershipId)).pin_hash).toBeNull();
  });

  it("solo gerentes y dueños activos con cuenta de correo, y solo en su negocio", async () => {
    const pin = freshPin();
    expect(await setOwnAuthorizationPin(anonClient(), admin, { orgId: a.orgId, pin })).toEqual({
      ok: false,
      error: "unauthenticated",
    });
    // Cajero con sesión de PIN: no (y su PIN de entrada no cambia).
    const before = await pinState(cashier.membershipId);
    expect(await setOwnAuthorizationPin(cashier.session, admin, { orgId: a.orgId, pin })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await pinState(cashier.membershipId)).toEqual(before);
    // Cajero con correo: no.
    const emailCashier = await emailMember(a, "cashier");
    expect(await setOwnAuthorizationPin(emailCashier.client, admin, { orgId: a.orgId, pin })).toEqual({
      ok: false,
      error: "forbidden",
    });
    // Gerente de A en el negocio B: no.
    expect(await setOwnAuthorizationPin(manager.client, admin, { orgId: b.orgId, pin })).toEqual({
      ok: false,
      error: "forbidden",
    });
    // Gerente desactivado: no.
    const off = await emailMember(a, "manager");
    await db.query("update public.memberships set active = false where id = $1", [off.membershipId]);
    expect(await setOwnAuthorizationPin(off.client, admin, { orgId: a.orgId, pin })).toEqual({
      ok: false,
      error: "forbidden",
    });
    // Cuenta interna ascendida a gerente con la sesión recién abierta por el servidor.
    const promoted = await cashierSession(a);
    await db.query("update public.memberships set role = 'manager' where id = $1", [
      promoted.membershipId,
    ]);
    const session = anonClient();
    await openStaffSession(admin, session, promoted.userId);
    expect(await setOwnAuthorizationPin(session, admin, { orgId: a.orgId, pin })).toEqual({
      ok: false,
      error: "forbidden",
    });
  });

  it("nadie le fija el PIN de autorización a otro gerente o dueño, ni el dueño", async () => {
    const m = await managerWithPin(a);
    const before = await pinState(m.membershipId);
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: m.membershipId, pin: freshPin() }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await resetStaffPin(manager.client, admin, {
        orgId: a.orgId,
        membershipId: m.membershipId,
        pin: freshPin(),
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(await pinState(m.membershipId)).toEqual(before);
  });
});

describe("funciones de autorización: solo el servidor", () => {
  it("ni un dueño con sesión ni la clave anónima pueden ejecutarlas por la API", async () => {
    const hash = await hashPin(a.orgId, manager.pin);
    const calls: [string, Record<string, unknown>][] = [
      [
        "pin_authorize",
        {
          p_org: a.orgId,
          p_requester: a.membershipId,
          p_membership: manager.membershipId,
          p_pin_hash: hash,
          p_permission: PERMISSION,
        },
      ],
      [
        "consume_pin_authorization",
        { p_org: a.orgId, p_requester: a.membershipId, p_authorization: randomUUID(), p_permission: PERMISSION },
      ],
      ["list_pin_authorizers", { p_org: a.orgId, p_permission: PERMISSION }],
      [
        "register_pin_failure_as",
        {
          p_membership: manager.membershipId,
          p_failed_event: "x",
          p_locked_event: "y",
          p_actor: null,
          p_detail: null,
        },
      ],
      ["settle_staff_session", { p_user: cashier.userId, p_session: randomUUID() }],
    ];
    const before = await pinState(manager.membershipId);
    for (const client of [a.client, anonClient()]) {
      for (const [fn, args] of calls) {
        const res = await client.rpc(fn, args);
        expect(res.data, fn).toBeNull();
        expect(res.error?.code, `${fn}: ${res.error?.message}`).toBe("42501");
      }
    }
    expect(await pinState(manager.membershipId)).toEqual(before);
  });

  it("los comprobantes no se pueden crear, cambiar ni borrar con una sesión de cliente", async () => {
    at(cashier.session, a);
    const granted = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION);
    if (!granted.ok) throw new Error(granted.reason);
    const forged = await a.client.from("pin_authorizations").insert({
      org_id: a.orgId,
      authorized_by: a.membershipId,
      requested_by: a.membershipId,
      permission_key: PERMISSION,
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    });
    expect(forged.error?.code).toBe("42501");
    const changed = await a.client
      .from("pin_authorizations")
      .update({ used_at: null })
      .eq("id", granted.authorizationId);
    expect(changed.error?.code).toBe("42501");
    const removed = await a.client.from("pin_authorizations").delete().eq("id", granted.authorizationId);
    expect(removed.error?.code).toBe("42501");
    // El cajero ni siquiera los lee.
    const read = await cashier.session.from("pin_authorizations").select("id");
    expect(read.data).toEqual([]);
  });
});
