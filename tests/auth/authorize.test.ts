import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { authorizeAction } from "@/components/manager-auth-actions";
import { hashPin } from "@/lib/auth/pin";
import { verifyAccountPassword } from "@/lib/auth/reauth";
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

let pinSeq = 20000;
/** PIN de entrada (4 dígitos) que no se repite en esta corrida. */
const freshPin = () => String(pinSeq++);
let authPinSeq = 200000;
/** PIN de autorización (6 dígitos). */
const freshAuthPin = () => String(authPinSeq++);
/** Reautenticación real contra Auth local, en un cliente aislado. */
const verify = (email: string, password: string) =>
  verifyAccountPassword(env.url, env.anonKey, email, password);
const setPin = (m: TestUser, orgId: string, pin: string, password = m.password) =>
  setOwnAuthorizationPin(m.client, admin, { orgId, pin, password }, verify);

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
  m.pin = freshAuthPin();
  const res = await setPin(m, org.orgId, m.pin);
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

// Los fallos de una prueba no deben frenar al solicitante compartido en la siguiente
// (10 fallos en 15 minutos lo bloquean). Las pruebas del freno crean los suyos.
beforeEach(async () => {
  await db.query("delete from public.pin_authorize_failures where org_id = any($1)", [
    [a.orgId, b.orgId],
  ]);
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
    // Con su longitud: un PIN de entrada nuevo declara 5 o 6 dígitos (0056).
    await db.query("update public.memberships set pin_hash = $1, pin_length = $3 where id = $2", [
      await hashPin(a.orgId, pin),
      emailCashier.membershipId,
      pin.length,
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
    expect(await authorizeWithManagerPin(noPin.membershipId, "123456", PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await pinState(noPin.membershipId)).pin_failed_attempts).toBe(0);

    // Cuenta interna (su PIN lo eligió quien la dio de alta) ascendida con un UPDATE.
    const promoted = await cashierSession(a);
    await db.query("update public.memberships set role = 'manager' where id = $1", [
      promoted.membershipId,
    ]);
    // Al cruzar a gerente su PIN de entrada se borra: no hereda una firma.
    expect((await pinState(promoted.membershipId)).pin_hash).toBeNull();
    for (const pin of [promoted.pin, "123456"]) {
      expect(await authorizeWithManagerPin(promoted.membershipId, pin, PERMISSION)).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
    // Ni poniéndole un PIN de 6 dígitos directamente en la base: una cuenta interna no firma.
    await db.query("update public.memberships set pin_hash = $1, pin_length = 6 where id = $2", [
      await hashPin(a.orgId, "123456"),
      promoted.membershipId,
    ]);
    expect(await authorizeWithManagerPin(promoted.membershipId, "123456", PERMISSION)).toEqual({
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

  describe("atado a un objetivo (sujeto)", () => {
    const grant = async (subject?: string | null) => {
      at(cashier.session, a);
      const g = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, subject);
      if (!g.ok) throw new Error(g.reason);
      return g;
    };
    const stored = async (id: string) =>
      (
        await db.query<{ subject_id: string | null; used_at: Date | null }>(
          "select subject_id, used_at from public.pin_authorizations where id = $1",
          [id],
        )
      ).rows[0];

    it("un comprobante con sujeto no sirve para otro sujeto ni sin sujeto, y sigue sirviendo para el suyo", async () => {
      const subject = randomUUID();
      const g = await grant(subject);
      expect((await stored(g.authorizationId)).subject_id).toBe(subject);

      expect(await redeemManagerAuthorization(g.authorizationId, PERMISSION, randomUUID())).toEqual({ ok: false });
      expect(await redeemManagerAuthorization(g.authorizationId, PERMISSION)).toEqual({ ok: false });
      expect(await redeemManagerAuthorization(g.authorizationId, PERMISSION, "no-es-uuid")).toEqual({ ok: false });
      // Los intentos ajenos no lo gastaron.
      expect((await stored(g.authorizationId)).used_at).toBeNull();

      expect(await redeemManagerAuthorization(g.authorizationId, PERMISSION, subject)).toEqual({
        ok: true,
        authorizedBy: manager.membershipId,
      });
      expect(await redeemManagerAuthorization(g.authorizationId, PERMISSION, subject)).toEqual({ ok: false });
    });

    it("un comprobante sin sujeto sigue sirviendo como antes (con o sin sujeto al canjear)", async () => {
      const g1 = await grant();
      expect((await stored(g1.authorizationId)).subject_id).toBeNull();
      expect(await redeemManagerAuthorization(g1.authorizationId, PERMISSION)).toEqual({
        ok: true,
        authorizedBy: manager.membershipId,
      });
      const g2 = await grant(null);
      expect(await redeemManagerAuthorization(g2.authorizationId, PERMISSION, randomUUID())).toEqual({
        ok: true,
        authorizedBy: manager.membershipId,
      });
    });

    it("authorizeWithManagerPin acepta el sujeto; uno mal formado responde invalid sin gastar intentos", async () => {
      at(cashier.session, a);
      const before = (await pinState(manager.membershipId)).pin_failed_attempts;
      const ok = await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION, randomUUID());
      expect(ok).toEqual({ ok: true, authorizedBy: manager.membershipId });
      const bad = await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION, "no-es-uuid");
      expect(bad).toEqual({ ok: false, reason: "invalid" });
      expect((await pinState(manager.membershipId)).pin_failed_attempts).toBe(before);
    });

    it("un sujeto que no es texto ni uuid (número, objeto, arreglo) responde invalid: sin comprobante ni intento gastado", async () => {
      at(cashier.session, a);
      const before = (await pinState(manager.membershipId)).pin_failed_attempts;
      const count = async () =>
        (await db.query<{ n: number }>("select count(*)::int as n from public.pin_authorizations where authorized_by = $1", [manager.membershipId])).rows[0].n;
      const issued = await count();
      for (const bad of [42, { id: randomUUID() }, [randomUUID()], true, ""]) {
        const viaRequest = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, bad as never);
        expect(viaRequest, JSON.stringify(bad)).toEqual({ ok: false, reason: "invalid" });
        const viaAuthorize = await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION, bad as never);
        expect(viaAuthorize, JSON.stringify(bad)).toEqual({ ok: false, reason: "invalid" });
      }
      expect(await count()).toBe(issued);
      expect((await pinState(manager.membershipId)).pin_failed_attempts).toBe(before);
    });

    it("con versión (migración 0022) el comprobante la guarda; mal formada o sin sujeto: invalid sin comprobante ni intento gastado", async () => {
      at(cashier.session, a);
      const subject = randomUUID();
      const g = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, subject, 7);
      if (!g.ok) throw new Error(g.reason);
      const row = (
        await db.query<{ subject_id: string; subject_version: number | null }>(
          "select subject_id, subject_version from public.pin_authorizations where id = $1",
          [g.authorizationId],
        )
      ).rows[0];
      expect(row).toEqual({ subject_id: subject, subject_version: 7 });
      // Sin versión, la columna queda nula (como antes).
      const plain = await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, subject);
      if (!plain.ok) throw new Error(plain.reason);
      expect(
        (await db.query("select subject_version from public.pin_authorizations where id = $1", [plain.authorizationId])).rows[0],
      ).toEqual({ subject_version: null });

      const before = (await pinState(manager.membershipId)).pin_failed_attempts;
      const count = async () =>
        (await db.query<{ n: number }>("select count(*)::int as n from public.pin_authorizations where authorized_by = $1", [manager.membershipId])).rows[0].n;
      const issued = await count();
      for (const bad of [0, -3, 2.5, 2 ** 31, "7", { v: 7 }, [7], true]) {
        expect(
          await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, subject, bad as never),
          JSON.stringify(bad),
        ).toEqual({ ok: false, reason: "invalid" });
      }
      // Una versión sin sujeto no tiene sentido.
      expect(await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, null, 7)).toEqual({
        ok: false,
        reason: "invalid",
      });
      expect(await count()).toBe(issued);
      expect((await pinState(manager.membershipId)).pin_failed_attempts).toBe(before);
    });

    it("con motivo e importe (migración 0024) el comprobante los guarda: motivo recortado, importe tal cual", async () => {
      at(cashier.session, a);
      const subject = randomUUID();
      const row = async (id: string) =>
        (
          await db.query<{ subject_id: string; subject_version: number | null; subject_reason: string | null; subject_amount_cents: number | null }>(
            "select subject_id, subject_version, subject_reason, subject_amount_cents from public.pin_authorizations where id = $1",
            [id],
          )
        ).rows[0];
      const g = await authorizeAction(manager.membershipId, manager.pin, "discount.apply", subject, 7, "  Cliente frecuente\n", 2350);
      if (!g.ok) throw new Error(g.reason);
      expect(await row(g.authorizationId)).toEqual({
        subject_id: subject,
        subject_version: 7,
        subject_reason: "Cliente frecuente",
        subject_amount_cents: 2350,
      });
      // Importe 0 se guarda como 0 (no como "sin importe"); sin motivo ni importe, nulos como antes.
      const zero = await requestManagerAuthorization(manager.membershipId, manager.pin, "discount.apply", subject, 7, "Cortesía", 0);
      if (!zero.ok) throw new Error(zero.reason);
      expect(await row(zero.authorizationId)).toMatchObject({ subject_reason: "Cortesía", subject_amount_cents: 0 });
      const plain = await authorizeAction(manager.membershipId, manager.pin, PERMISSION, subject, 7);
      if (!plain.ok) throw new Error(plain.reason);
      expect(await row(plain.authorizationId)).toMatchObject({ subject_reason: null, subject_amount_cents: null });
      // authorizeWithManagerPin: sujeto, motivo e importe (sin versión).
      const direct = await authorizeWithManagerPin(manager.membershipId, manager.pin, "sale.refund", subject, " Devolución ", 500);
      expect(direct).toEqual({ ok: true, authorizedBy: manager.membershipId });
      const last = (
        await db.query<{ subject_version: number | null; subject_reason: string | null; subject_amount_cents: number | null; permission_key: string }>(
          "select subject_version, subject_reason, subject_amount_cents, permission_key from public.pin_authorizations where subject_id = $1 order by created_at desc limit 1",
          [subject],
        )
      ).rows[0];
      expect(last).toEqual({ subject_version: null, subject_reason: "Devolución", subject_amount_cents: 500, permission_key: "sale.refund" });
    });

    it("authorizeAction con motivo no textual o importe negativo devuelve invalid: sin comprobante, sin intento gastado y con un solo hash", async () => {
      at(cashier.session, a);
      const subject = randomUUID();
      const before = (await pinState(manager.membershipId)).pin_failed_attempts;
      const count = async () =>
        (await db.query<{ n: number }>("select count(*)::int as n from public.pin_authorizations where authorized_by = $1", [manager.membershipId])).rows[0].n;
      const issued = await count();
      const spy = vi.spyOn(bcrypt, "hash");
      const invalid = { ok: false, reason: "invalid" };
      for (const bad of [42, { r: "x" }, ["x"], true, "", "   ", "x".repeat(201)]) {
        spy.mockClear();
        expect(
          await authorizeAction(manager.membershipId, manager.pin, PERMISSION, subject, 7, bad as never),
          `motivo ${JSON.stringify(bad).slice(0, 30)}`,
        ).toEqual(invalid);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(
          await requestManagerAuthorization(manager.membershipId, manager.pin, PERMISSION, subject, 7, bad as never),
        ).toEqual(invalid);
        expect(
          await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION, subject, bad as never),
        ).toEqual(invalid);
      }
      for (const bad of [-1, -2350, 1.5, 2 ** 31, "100", { c: 1 }, [1], true, Number.NaN, Number.POSITIVE_INFINITY]) {
        spy.mockClear();
        expect(
          await authorizeAction(manager.membershipId, manager.pin, PERMISSION, subject, 7, "Se cayó", bad as never),
          `importe ${String(bad)}`,
        ).toEqual(invalid);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(
          await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION, subject, "Se cayó", bad as never),
        ).toEqual(invalid);
      }
      // Motivo o importe sin sujeto no tienen sentido.
      expect(await authorizeAction(manager.membershipId, manager.pin, PERMISSION, null, null, "Se cayó")).toEqual(invalid);
      expect(await authorizeAction(manager.membershipId, manager.pin, PERMISSION, undefined, undefined, undefined, 100)).toEqual(invalid);
      spy.mockRestore();
      expect(await count()).toBe(issued);
      expect((await pinState(manager.membershipId)).pin_failed_attempts).toBe(before);
      // El límite es 200 ya recortado.
      const ok = await authorizeAction(manager.membershipId, manager.pin, PERMISSION, subject, 7, ` ${"x".repeat(200)} `);
      expect(ok.ok).toBe(true);
      // ~20 hashes bcrypt seguidos: con la suite completa en paralelo pasa de los 5 s por omisión.
    }, 30_000);

    it("el sujeto no cambia las reglas del PIN: PIN equivocado sigue sumando intento e invalid", async () => {
      at(cashier.session, a);
      const m = await managerWithPin(a);
      const res = await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION, randomUUID());
      expect(res).toEqual({ ok: false, reason: "invalid" });
      expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(1);
    });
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

describe("PIN de autorización: lo fija cada gerente o dueño para sí mismo, con su contraseña", () => {
  it("lo fija con su sesión de correo y su contraseña; se guarda solo el hash y no se cierra su sesión", async () => {
    const m = await emailMember(a, "manager");
    const pin = freshAuthPin();
    const before = await sessionCount([m.userId]);
    expect(await setPin(m, a.orgId, pin)).toEqual({ ok: true });
    const state = await pinState(m.membershipId);
    expect(state.pin_hash).toBe(await hashPin(a.orgId, pin));
    expect(state.pin_hash).not.toContain(pin);
    // Reautenticar no deja sesiones de más ni cierra la que tenía.
    expect(await sessionCount([m.userId])).toBe(before);
    expect((await m.client.auth.getUser()).data.user?.id).toBe(m.userId);
    expect(await log(a.orgId, m.membershipId)).toEqual([
      { event: "pin_set", actor_membership_id: m.membershipId, detail: null },
    ]);
    // Cambiarlo: el viejo deja de servir.
    const next = freshAuthPin();
    expect(await setPin(m, a.orgId, next)).toEqual({ ok: true });
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(m.membershipId, pin, PERMISSION)).ok).toBe(false);
    expect((await authorizeWithManagerPin(m.membershipId, next, PERMISSION)).ok).toBe(true);
  });

  it("sin la contraseña correcta de la cuenta no se fija ni se cambia", async () => {
    const m = await emailMember(a, "manager");
    const pin = freshAuthPin();
    for (const bad of ["", "no-es-la-contraseña", a.password]) {
      expect(await setPin(m, a.orgId, pin, bad), bad).toEqual({ ok: false, error: "wrong_password" });
    }
    expect((await pinState(m.membershipId)).pin_hash).toBeNull();
    expect((await events(a.orgId, m.membershipId)).filter((e) => e === "pin_set_reauth_failed")).toHaveLength(3);

    // Con un PIN ya puesto tampoco se cambia sin contraseña (p. ej. sesión desatendida).
    expect(await setPin(m, a.orgId, pin)).toEqual({ ok: true });
    const before = await pinState(m.membershipId);
    expect(await setPin(m, a.orgId, freshAuthPin(), "otra")).toEqual({ ok: false, error: "wrong_password" });
    expect(await pinState(m.membershipId)).toEqual(before);
    // La contraseña nunca queda en la bitácora.
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.access_log where org_id = $1 and (event like $2 or detail like $2)",
      [a.orgId, `%${m.password}%`],
    );
    expect(rows[0].n).toBe(0);
  });

  it("la reautenticación comprueba la contraseña de ESA cuenta, en un cliente aparte", async () => {
    const m = await emailMember(a, "manager");
    expect(await verify(m.email, m.password)).toBe(true);
    expect(await verify(m.email, a.password)).toBe(false);
    expect(await verify(m.email, "")).toBe(false);
    expect(await verify(`nadie-${randomUUID()}@test.local`, m.password)).toBe(false);
    expect(await verify(m.email, "x".repeat(2000))).toBe(false);
  });

  it("debe tener exactamente 6 dígitos", async () => {
    const m = await emailMember(a, "manager");
    for (const bad of ["1234", "12345", "1234567", "12a456", "", "      "]) {
      expect(await setPin(m, a.orgId, bad), bad).toEqual({ ok: false, error: "invalid" });
    }
    expect(await setPin(m, "x", freshAuthPin())).toEqual({ ok: false, error: "invalid" });
    expect((await pinState(m.membershipId)).pin_hash).toBeNull();

    // La base tampoco lo acepta, ni por la función ni escribiendo la fila.
    const short = await admin.rpc("set_member_pin", {
      p_org: a.orgId,
      p_membership: m.membershipId,
      p_pin_hash: await hashPin(a.orgId, "12345"),
      p_pin_length: 5,
      p_actor: m.membershipId,
      p_event: "pin_set",
    });
    expect(short.error?.code).toBe("22023");
    await expect(
      db.query("update public.memberships set pin_hash = $1, pin_length = 4 where id = $2", [
        await hashPin(a.orgId, "1234"),
        m.membershipId,
      ]),
    ).rejects.toThrow(/memberships_authorization_pin_length/);
    expect((await pinState(m.membershipId)).pin_hash).toBeNull();

    // Y un PIN de gerente que no fuera de 6 dígitos no autoriza (4 a 5 dígitos: fallo normal).
    expect(await setPin(m, a.orgId, "135790")).toEqual({ ok: true });
    at(cashier.session, a);
    expect(await authorizeWithManagerPin(m.membershipId, "1357", PERMISSION)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await authorizeWithManagerPin(m.membershipId, "135790", PERMISSION)).ok).toBe(true);
  });

  it("solo gerentes y dueños activos con cuenta de correo, y solo en su negocio", async () => {
    const pin = freshAuthPin();
    expect(
      await setOwnAuthorizationPin(anonClient(), admin, { orgId: a.orgId, pin, password: "x" }, verify),
    ).toEqual({ ok: false, error: "unauthenticated" });
    // Cajero con sesión de PIN: no (y su PIN de entrada no cambia). No tiene contraseña.
    const before = await pinState(cashier.membershipId);
    expect(
      await setOwnAuthorizationPin(cashier.session, admin, { orgId: a.orgId, pin, password: "x" }, verify),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(await pinState(cashier.membershipId)).toEqual(before);
    // Cajero con correo: no.
    const emailCashier = await emailMember(a, "cashier");
    expect(await setPin(emailCashier, a.orgId, pin)).toEqual({ ok: false, error: "forbidden" });
    // Gerente de A en el negocio B: no.
    expect(await setPin(manager, b.orgId, pin)).toEqual({ ok: false, error: "forbidden" });
    // Gerente desactivado: no.
    const off = await emailMember(a, "manager");
    await db.query("update public.memberships set active = false where id = $1", [off.membershipId]);
    expect(await setPin(off, a.orgId, pin)).toEqual({ ok: false, error: "forbidden" });
    // Cuenta interna ascendida a gerente con la sesión recién abierta por el servidor.
    const promoted = await cashierSession(a);
    await db.query("update public.memberships set role = 'manager' where id = $1", [
      promoted.membershipId,
    ]);
    const session = anonClient();
    await openStaffSession(admin, session, promoted.userId);
    expect(
      await setOwnAuthorizationPin(session, admin, { orgId: a.orgId, pin, password: "x" }, verify),
    ).toEqual({ ok: false, error: "forbidden" });
  });
});

describe("I-1: nadie le pone el PIN a otro gerente o dueño (lo impone la base)", () => {
  it("ni el dueño ni otro gerente, ni por la pantalla de empleados ni llamando a la función", async () => {
    const m = await managerWithPin(a);
    const before = await pinState(m.membershipId);
    for (const actor of [a, manager]) {
      expect(
        await resetStaffPin(actor.client, admin, {
          orgId: a.orgId,
          membershipId: m.membershipId,
          pin: freshAuthPin(),
        }),
      ).toEqual({ ok: false, error: "forbidden" });
    }
    // Tampoco el propio gerente por esa vía: su PIN exige reautenticarse.
    expect(
      await resetStaffPin(m.client, admin, { orgId: a.orgId, membershipId: m.membershipId, pin: freshAuthPin() }),
    ).toEqual({ ok: false, error: "forbidden" });
    // La función de la base se niega aunque el servidor se equivocara.
    const hash = await hashPin(a.orgId, "111111");
    for (const actor of [a.membershipId, manager.membershipId, null]) {
      const res = await admin.rpc("set_member_pin", {
        p_org: a.orgId,
        p_membership: m.membershipId,
        p_pin_hash: hash,
        p_pin_length: 6,
        p_actor: actor,
        p_event: "pin_reset",
      });
      expect(res.error?.code, String(actor)).toBe("42501");
    }
    expect(await pinState(m.membershipId)).toEqual(before);
  });

  it("el atajo degradar → poner un PIN conocido → volver a ascender no deja un PIN utilizable", async () => {
    const victim = await managerWithPin(a);
    const known = "424242";
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(victim.membershipId, victim.pin, PERMISSION)).ok).toBe(true);

    // El gerente atacante (tiene staff.manage) lo degrada a cajero por la API...
    const down = await manager.client.from("memberships").update({ role: "cashier" }).eq("id", victim.membershipId);
    expect(down.error).toBeNull();
    // ...en ese instante el PIN de autorización desaparece.
    expect((await pinState(victim.membershipId)).pin_hash).toBeNull();
    // Como cajero, restablecerle el PIN está permitido (es un PIN de entrada)...
    expect(
      await resetStaffPin(manager.client, admin, { orgId: a.orgId, membershipId: victim.membershipId, pin: known }),
    ).toEqual({ ok: true });
    // ...pero un cajero no autoriza, con ese PIN ni con ninguno.
    expect(await authorizeWithManagerPin(victim.membershipId, known, PERMISSION)).toEqual({
      ok: false,
      reason: "no_permission",
    });
    // Al volver a ascenderlo el PIN conocido se borra.
    const up = await manager.client.from("memberships").update({ role: "manager" }).eq("id", victim.membershipId);
    expect(up.error).toBeNull();
    const state = await pinState(victim.membershipId);
    expect(state.pin_hash).toBeNull();
    expect(state.pin_failed_attempts).toBe(0);
    expect(state.pin_locked_until).toBeNull();
    for (const pin of [known, victim.pin]) {
      expect(await authorizeWithManagerPin(victim.membershipId, pin, PERMISSION)).toEqual({
        ok: false,
        reason: "invalid",
      });
    }
    expect((await listAuthorizers(PERMISSION)).map((x) => x.id)).not.toContain(victim.membershipId);
    // Solo él, con su contraseña, vuelve a tener firma.
    const own = freshAuthPin();
    expect(await setPin(victim, a.orgId, own)).toEqual({ ok: true });
    expect((await authorizeWithManagerPin(victim.membershipId, own, PERMISSION)).ok).toBe(true);
  });

  it("cruzar la frontera también levanta bloqueos y niveles; cambiar entre cajero y mesero conserva el PIN", async () => {
    const c = await cashierSession(a);
    const before = await pinState(c.membershipId);
    await db.query("update public.memberships set role = 'waiter' where id = $1", [c.membershipId]);
    expect(await pinState(c.membershipId)).toEqual(before);
    await db.query(
      `update public.memberships
          set pin_failed_attempts = 3, pin_locked_until = now() + interval '1 hour', role = 'owner'
        where id = $1`,
      [c.membershipId],
    );
    expect(await pinState(c.membershipId)).toEqual({
      pin_hash: null,
      pin_failed_attempts: 0,
      pin_locked_until: null,
    });
  });

  it("el dueño sí restablece el PIN de entrada de un cajero, como siempre", async () => {
    const c = await cashierSession(a);
    const next = freshPin();
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: c.membershipId, pin: next }),
    ).toEqual({ ok: true });
    expect((await unlockStaff(admin, anonClient(), { orgId: a.orgId }, c.membershipId, c.pin)).ok).toBe(false);
    expect((await unlockStaff(admin, anonClient(), { orgId: a.orgId }, c.membershipId, next)).ok).toBe(true);
  });
});

describe("I-2: fijar un PIN de autorización no revela los PIN de nadie", () => {
  it("un gerente, otro gerente, el dueño y un cajero pueden tener los mismos dígitos", async () => {
    const digits = "246813";
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Mismos dígitos",
      pin: digits,
    });
    if (!created.ok) throw new Error(created.error);
    const one = await emailMember(a, "manager");
    const two = await emailMember(a, "manager");
    const owner = await emailMember(a, "owner");
    for (const m of [one, two, owner]) {
      expect(await setPin(m, a.orgId, digits)).toEqual({ ok: true });
    }
    // Ninguno dejó rastro de "PIN ocupado": no hay nada que tantear.
    for (const m of [one, two, owner]) {
      expect(await events(a.orgId, m.membershipId)).toEqual(["pin_set"]);
    }
    // Todos funcionan, cada uno para lo suyo.
    at(cashier.session, a);
    for (const m of [one, two, owner]) {
      expect(await authorizeWithManagerPin(m.membershipId, digits, PERMISSION)).toEqual({
        ok: true,
        authorizedBy: m.membershipId,
      });
    }
    expect(
      (await unlockStaff(admin, anonClient(), { orgId: a.orgId }, created.membershipId, digits)).ok,
    ).toBe(true);
  });

  it("dar de alta un cajero con los dígitos de un gerente se permite; con los de otro cajero, no", async () => {
    const m = await managerWithPin(a);
    const sameAsManager = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      displayName: "Como el gerente",
      pin: m.pin,
    });
    expect(sameAsManager.ok).toBe(true);
    const sameAsCashier = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "Repetido",
      pin: m.pin,
    });
    expect(sameAsCashier).toEqual({ ok: false, error: "pin_taken" });
    // Tantear PIN de entrada sigue quedando en la bitácora.
    const { rows } = await db.query<{ actor_membership_id: string }>(
      `select actor_membership_id from public.access_log
        where org_id = $1 and event = 'pin_taken_probe' order by created_at desc limit 1`,
      [a.orgId],
    );
    expect(rows).toEqual([{ actor_membership_id: a.membershipId }]);
  });
});

describe("I-3: fuerza bruta contra el PIN de autorización", () => {
  const fail = async (m: Member, times: number) => {
    let last: Awaited<ReturnType<typeof authorizeWithManagerPin>> | undefined;
    for (let i = 0; i < times; i++) {
      last = await authorizeWithManagerPin(m.membershipId, "999999", PERMISSION);
    }
    return last;
  };
  const expire = (m: Member) =>
    db.query("update public.memberships set pin_locked_until = now() - interval '1 second' where id = $1", [
      m.membershipId,
    ]);
  const forget = () =>
    db.query("delete from public.pin_authorize_failures where org_id = $1", [a.orgId]);
  const lockMinutes = async (m: Member) => {
    const until = (await pinState(m.membershipId)).pin_locked_until;
    return until ? (until.getTime() - Date.now()) / 60_000 : 0;
  };
  const level = async (m: Member) =>
    (
      await db.query<{ pin_lock_level: number }>(
        "select pin_lock_level from public.memberships where id = $1",
        [m.membershipId],
      )
    ).rows[0].pin_lock_level;
  const near = (minutes: number, expected: number) => {
    expect(minutes).toBeGreaterThan(expected * 0.95 - 0.2);
    expect(minutes).toBeLessThan(expected * 1.05 + 0.2);
  };

  it("cada ciclo de bloqueo dura el doble: 5, 10, 20 minutos…", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    for (const expected of [5, 10, 20]) {
      expect(await fail(m, 5), `${expected} min`).toEqual({ ok: false, reason: "locked" });
      near(await lockMinutes(m), expected);
      await expire(m);
      await forget();
    }
    expect(await level(m)).toBe(3);

    // Acertar justo después NO borra el nivel: el siguiente bloqueo sigue escalado.
    expect((await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).ok).toBe(true);
    expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(0);
    expect(await level(m)).toBe(3);
    expect(await fail(m, 5)).toEqual({ ok: false, reason: "locked" });
    near(await lockMinutes(m), 40);
    expect(
      (await events(a.orgId, m.membershipId)).filter((e) => e === "pin_authorize_locked"),
    ).toHaveLength(4);
  });

  it("el nivel vuelve a cero al acertar pasada 1 h del último fallo, o tras 24 h sin fallos", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    const set = (lvl: number, lastFailure: string) =>
      db.query(
        `update public.memberships
            set pin_lock_level = $2, pin_last_failure_at = now() - $3::interval,
                pin_failed_attempts = 0, pin_locked_until = null
          where id = $1`,
        [m.membershipId, lvl, lastFailure],
      );

    // Último fallo hace 2 h + acierto → nivel 0.
    await set(4, "2 hours");
    expect((await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).ok).toBe(true);
    expect(await level(m)).toBe(0);

    // Último fallo hace 30 min + acierto → el nivel se conserva.
    await set(4, "30 minutes");
    expect((await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).ok).toBe(true);
    expect(await level(m)).toBe(4);

    // 23 h sin fallos no basta...
    await set(2, "23 hours");
    await forget();
    expect(await fail(m, 5)).toEqual({ ok: false, reason: "locked" });
    near(await lockMinutes(m), 20);
    // ...25 h sí: vuelve a empezar en 5 minutos.
    await set(6, "25 hours");
    await forget();
    expect(await fail(m, 5)).toEqual({ ok: false, reason: "locked" });
    near(await lockMinutes(m), 5);
    expect(await level(m)).toBe(1);
  });

  it("el bloqueo tiene tope de 24 h", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    await db.query(
      "update public.memberships set pin_lock_level = 15, pin_last_failure_at = now() where id = $1",
      [m.membershipId],
    );
    expect(await fail(m, 5)).toEqual({ ok: false, reason: "locked" });
    near(await lockMinutes(m), 24 * 60);
  });

  it("intercalar aciertos no esquiva el bloqueo: 10 fallos en una hora bloquean aunque nunca haya 5 seguidos", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    // Los fallos se envejecen 16 minutos para que no actúe el freno a quien pide
    // (10 en 15 minutos), que se prueba aparte: aquí se mide el tope por persona.
    const age = () =>
      db.query(
        "update public.pin_authorize_failures set created_at = created_at - interval '16 minutes' where membership_id = $1",
        [m.membershipId],
      );
    for (let round = 0; round < 2; round++) {
      expect(await fail(m, 4)).toEqual({ ok: false, reason: "invalid" });
      expect((await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).ok).toBe(true);
      expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(0);
      await age();
    }
    expect(await fail(m, 1)).toEqual({ ok: false, reason: "invalid" });
    // El décimo fallo de la hora bloquea, con solo 2 seguidos.
    expect(await fail(m, 1)).toEqual({ ok: false, reason: "locked" });
    expect((await pinState(m.membershipId)).pin_failed_attempts).toBe(2);
    near(await lockMinutes(m), 5);
    expect(await authorizeWithManagerPin(m.membershipId, m.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });

    // Vencido el bloqueo, mientras siga habiendo 10 en la hora, UN fallo vuelve a
    // bloquear, y el doble de tiempo.
    await expire(m);
    await age();
    expect(await fail(m, 1)).toEqual({ ok: false, reason: "locked" });
    near(await lockMinutes(m), 10);

    // Cuando esos fallos salen de la última hora, un fallo suelto ya no bloquea.
    await expire(m);
    await db.query(
      "update public.pin_authorize_failures set created_at = created_at - interval '2 hours' where membership_id = $1",
      [m.membershipId],
    );
    expect(await fail(m, 1)).toEqual({ ok: false, reason: "invalid" });
  });

  it("freno a quien pide: con 10 fallos en 15 minutos, contra quien sea, no puede pedir más durante 15 minutos", async () => {
    const requester = await cashierSession(a);
    const targets = [await managerWithPin(a), await managerWithPin(a), await managerWithPin(a)];
    const fresh = await managerWithPin(a);
    at(requester.session, a);
    // 4 + 4 + 2: ningún gerente llega a bloquearse.
    expect(await fail(targets[0], 4)).toEqual({ ok: false, reason: "invalid" });
    expect(await fail(targets[1], 4)).toEqual({ ok: false, reason: "invalid" });
    expect(await fail(targets[2], 2)).toEqual({ ok: false, reason: "invalid" });
    for (const t of targets) expect((await pinState(t.membershipId)).pin_locked_until).toBeNull();

    // A partir de ahí: locked, con el PIN correcto de un gerente intacto y contra quien sea.
    const before = await pinState(fresh.membershipId);
    expect(await authorizeWithManagerPin(fresh.membershipId, fresh.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await authorizeWithManagerPin(fresh.membershipId, "999999", PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await authorizeWithManagerPin(cashier.membershipId, cashier.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    expect(await pinState(fresh.membershipId)).toEqual(before);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.access_log
        where org_id = $1 and actor_membership_id = $2 and event = 'pin_authorize_requester_locked'`,
      [a.orgId, requester.membershipId],
    );
    expect(rows[0].n).toBe(3);

    // Otro empleado no está frenado: el freno es por quien pide.
    at(cashier.session, a);
    expect((await authorizeWithManagerPin(fresh.membershipId, fresh.pin, PERMISSION)).ok).toBe(true);

    // Pasados 14 minutos sigue frenado; pasados 15, ya no.
    const age = (interval: string) =>
      db.query(
        "update public.pin_authorize_failures set created_at = created_at - $2::interval where requester_id = $1",
        [requester.membershipId, interval],
      );
    at(requester.session, a);
    await age("14 minutes");
    expect(await authorizeWithManagerPin(fresh.membershipId, fresh.pin, PERMISSION)).toEqual({
      ok: false,
      reason: "locked",
    });
    await age("90 seconds");
    expect((await authorizeWithManagerPin(fresh.membershipId, fresh.pin, PERMISSION)).ok).toBe(true);
  });

  it("los fallos quedan en la bitácora a nombre de quien pidió", async () => {
    const m = await managerWithPin(a);
    at(cashier.session, a);
    await fail(m, 5);
    const rows = (await log(a.orgId, m.membershipId)).filter((r) => r.event.startsWith("pin_authorize"));
    expect(rows.map((r) => r.event)).toEqual([
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_failed",
      "pin_authorize_locked",
    ]);
    for (const r of rows) {
      expect(r.actor_membership_id).toBe(cashier.membershipId);
      expect(r.detail).toBe(PERMISSION);
    }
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
      [
        "register_authorize_failure",
        { p_membership: manager.membershipId, p_requester: a.membershipId, p_detail: null },
      ],
      [
        "set_member_pin",
        {
          p_org: a.orgId,
          p_membership: manager.membershipId,
          p_pin_hash: hash,
          p_pin_length: 6,
          p_actor: manager.membershipId,
          p_event: "pin_set",
        },
      ],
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

    // Lo mismo con el registro de fallos: quien pide no puede borrar los suyos.
    await authorizeWithManagerPin(manager.membershipId, "999999", PERMISSION);
    for (const client of [cashier.session, a.client]) {
      const wiped = await client.from("pin_authorize_failures").delete().eq("org_id", a.orgId);
      expect(wiped.error?.code).toBe("42501");
    }
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.pin_authorize_failures where requester_id = $1",
      [cashier.membershipId],
    );
    expect(rows[0].n).toBe(1);
    expect((await authorizeWithManagerPin(manager.membershipId, manager.pin, PERMISSION)).ok).toBe(true);
  });
});
