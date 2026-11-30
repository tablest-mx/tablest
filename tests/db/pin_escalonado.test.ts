import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { hashPin } from "@/lib/auth/pin";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff, resetStaffPin, setStaffActive } from "@/lib/auth/staff";

/**
 * PIN de caja endurecido (migración 0056, hallazgo M4 de la auditoría):
 *   - bloqueo escalonado: 5 fallos bloquean 5 min; los siguientes bloqueos dentro de la
 *     ventana de 24 h duran 15 min, 1 h y 24 h (tope); acertar reinicia la escalera;
 *   - la bitácora no crece sin límite con intentos durante un bloqueo, de membresías
 *     inexistentes, desactivadas o sin entrada con PIN;
 *   - los PIN NUEVOS de entrada son de 5 o 6 dígitos (aplicación y base); los de 4 dígitos
 *     que ya existen siguen entrando.
 */

const env = loadLocalEnv();
const admin = adminClient();
let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;

let pinSeq = 61000;
const freshPin = () => String(pinSeq++);
const WRONG = "999999";

async function employee(org: OrgWithOwner, pin = freshPin(), role: "cashier" | "waiter" | "cook" = "cashier") {
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Escalera ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  return res.membershipId;
}

const unlock = (org: OrgWithOwner, id: string, pin: string) => unlockStaff(admin, anonClient(), { orgId: org.orgId }, id, pin);

interface State {
  pin_failed_attempts: number;
  pin_locked_until: Date | null;
  pin_lock_level: number;
}
async function state(id: string): Promise<State> {
  const { rows } = await db.query<State>(
    "select pin_failed_attempts, pin_locked_until, pin_lock_level from public.memberships where id = $1",
    [id],
  );
  return rows[0];
}

/** Cinco fallos seguidos; devuelve los minutos de bloqueo resultantes. */
async function lockOnce(org: OrgWithOwner, id: string): Promise<number> {
  for (let i = 1; i <= 4; i++) expect(await unlock(org, id, WRONG), `fallo ${i}`).toEqual({ ok: false, reason: "invalid" });
  const t0 = Date.now();
  expect(await unlock(org, id, WRONG)).toEqual({ ok: false, reason: "locked" });
  const s = await state(id);
  return (s.pin_locked_until!.getTime() - t0) / 60_000;
}

/** Simula que el bloqueo vigente ya venció (sin tocar nivel ni hora del último fallo). */
const expire = (id: string) =>
  db.query("update public.memberships set pin_locked_until = now() - interval '1 second' where id = $1", [id]);

async function events(orgId: string, membershipId: string | null, event: string): Promise<number> {
  const { rows } = await db.query<{ n: string }>(
    `select count(*) as n from public.access_log
      where org_id = $1 and event = $3 and membership_id is not distinct from $2`,
    [orgId, membershipId, event],
  );
  return Number(rows[0].n);
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`PIN escalonado A ${run}`);
  b = await createOrgWithOwner(`PIN escalonado B ${run}`);
}, 60_000);

afterAll(async () => {
  try {
    for (const org of [a, b].filter(Boolean)) {
      const { rows } = await db.query<{ id: string }>(
        "select id from auth.users where raw_app_meta_data ->> 'org_id' = $1",
        [org.orgId],
      );
      await cleanup([org.orgId], [org.userId, ...rows.map((r) => r.id)]);
    }
  } finally {
    await db?.end();
  }
}, 120_000);

describe("bloqueo escalonado de la entrada con PIN", () => {
  it("5 min, 15 min, 1 h y 24 h (tope) con fallos acumulados en la ventana", async () => {
    const id = await employee(a);
    const expected = [5, 15, 60, 24 * 60, 24 * 60];
    for (const [i, minutes] of expected.entries()) {
      const got = await lockOnce(a, id);
      expect(got, `bloqueo ${i + 1}`).toBeGreaterThan(minutes * 0.97);
      expect(got, `bloqueo ${i + 1}`).toBeLessThan(minutes * 1.03 + 0.5);
      await expire(id);
    }
  });

  it("acertar el PIN reinicia la escalera: el siguiente bloqueo vuelve a ser de 5 min", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    await lockOnce(a, id);
    await expire(id);
    await lockOnce(a, id); // 15 min
    await expire(id);
    expect(await unlock(a, id, pin)).toEqual({ ok: true });
    expect(await state(id)).toEqual({ pin_failed_attempts: 0, pin_locked_until: null, pin_lock_level: 0 });
    const minutes = await lockOnce(a, id);
    expect(minutes).toBeGreaterThan(4.5);
    expect(minutes).toBeLessThan(5.5);
  });

  it("durante el bloqueo, ni el PIN correcto entra; vencido, entra", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    await lockOnce(a, id);
    expect(await unlock(a, id, pin)).toEqual({ ok: false, reason: "locked" });
    await expire(id);
    expect(await unlock(a, id, pin)).toEqual({ ok: true });
  });

  it("fuera de la ventana de 24 h la escalera empieza de nuevo", async () => {
    const id = await employee(a);
    await db.query(
      `update public.memberships
          set pin_lock_level = 3, pin_failed_attempts = 5,
              pin_locked_until = now() - interval '25 hours',
              pin_last_failure_at = now() - interval '49 hours'
        where id = $1`,
      [id],
    );
    const minutes = await lockOnce(a, id);
    expect(minutes).toBeGreaterThan(4.5);
    expect(minutes).toBeLessThan(5.5);
  });

  it("dentro de la ventana, tras un bloqueo de 24 h vencido, sigue en 24 h (no regresa a 5 min)", async () => {
    const id = await employee(a);
    await db.query(
      `update public.memberships
          set pin_lock_level = 4, pin_failed_attempts = 5,
              pin_locked_until = now() - interval '1 minute',
              pin_last_failure_at = now() - interval '24 hours 1 minute'
        where id = $1`,
      [id],
    );
    const minutes = await lockOnce(a, id);
    expect(minutes).toBeGreaterThan(24 * 60 - 5);
  });

  it("los fallos de un empleado no bloquean ni escalan a otro", async () => {
    const pin2 = freshPin();
    const one = await employee(a);
    const two = await employee(a, pin2);
    await lockOnce(a, one);
    await expire(one);
    await lockOnce(a, one); // 15 min
    expect(await state(two)).toEqual({ pin_failed_attempts: 0, pin_locked_until: null, pin_lock_level: 0 });
    expect(await unlock(a, two, pin2)).toEqual({ ok: true });
    const minutes = await lockOnce(a, two);
    expect(minutes).toBeLessThan(5.5);
  });

  it("restablecer el PIN levanta el bloqueo y reinicia la escalera", async () => {
    const id = await employee(a);
    await lockOnce(a, id);
    await expire(id);
    await lockOnce(a, id);
    expect(await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: freshPin() })).toEqual({ ok: true });
    expect(await state(id)).toEqual({ pin_failed_attempts: 0, pin_locked_until: null, pin_lock_level: 0 });
  });
});

describe("la bitácora no crece sin límite con intentos fallidos", () => {
  it("durante un bloqueo, muchos intentos dejan UNA fila pin_login_while_locked", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    await lockOnce(a, id);
    for (let i = 0; i < 15; i++) await unlock(a, id, i % 2 ? pin : WRONG);
    expect(await events(a.orgId, id, "pin_login_failed")).toBe(5);
    expect(await events(a.orgId, id, "pin_locked")).toBe(1);
    expect(await events(a.orgId, id, "pin_login_while_locked")).toBe(1);
    // El bloqueo siguiente vuelve a dejar su propia fila.
    await expire(id);
    await lockOnce(a, id);
    await unlock(a, id, WRONG);
    await unlock(a, id, WRONG);
    expect(await events(a.orgId, id, "pin_login_while_locked")).toBe(2);
  });

  it("membresías inexistentes, desactivadas o sin entrada con PIN: una fila por ventana, no una por intento", async () => {
    for (let i = 0; i < 10; i++) await unlock(b, randomUUID(), WRONG);
    expect(await events(b.orgId, null, "pin_login_unknown")).toBe(1);

    const inactive = await employee(b);
    expect(await setStaffActive(b.client, admin, { orgId: b.orgId, membershipId: inactive, active: false })).toEqual({ ok: true });
    for (let i = 0; i < 10; i++) expect(await unlock(b, inactive, WRONG)).toEqual({ ok: false, reason: "inactive" });
    expect(await events(b.orgId, inactive, "pin_login_inactive")).toBe(1);

    // Dueño con PIN de autorización: no entra con PIN; tampoco llena la bitácora.
    await db.query("update public.memberships set pin_hash = $1, pin_length = 6 where id = $2", [
      await hashPin(b.orgId, "246810"),
      b.membershipId,
    ]);
    for (let i = 0; i < 10; i++) await unlock(b, b.membershipId, "246810");
    expect(await events(b.orgId, b.membershipId, "pin_login_not_allowed")).toBe(1);
  });
});

describe("PIN nuevos de 5 o 6 dígitos; los de 4 que ya existen siguen entrando", () => {
  it("alta y restablecimiento rechazan 4 dígitos y aceptan 5 y 6", async () => {
    const base = { orgId: a.orgId, role: "waiter" as const, displayName: "Corto" };
    expect(await createStaff(a.client, admin, { ...base, pin: "4682" })).toEqual({ ok: false, error: "invalid" });
    const five = await createStaff(a.client, admin, { ...base, pin: freshPin() });
    expect(five.ok).toBe(true);
    const six = await createStaff(a.client, admin, { ...base, pin: `9${freshPin()}` });
    expect(six.ok).toBe(true);
    if (!five.ok) return;
    expect(await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: five.membershipId, pin: "4683" })).toEqual({
      ok: false,
      error: "invalid",
    });
  });

  it("la base rechaza un PIN de entrada nuevo de 4 dígitos, por la función y escribiendo la fila", async () => {
    const id = await employee(a);
    const r = await admin.rpc("set_member_pin", {
      p_org: a.orgId,
      p_membership: id,
      p_pin_hash: await hashPin(a.orgId, "4684"),
      p_pin_length: 4,
      p_actor: a.membershipId,
      p_event: "pin_reset",
    });
    expect(r.error?.code).toBe("22023");
    await expect(
      db.query("update public.memberships set pin_hash = $1, pin_length = 4 where id = $2", [
        await hashPin(a.orgId, "4685"),
        id,
      ]),
    ).rejects.toThrow(/pin_too_short/);
    const user = await admin.auth.admin.createUser({ email: `${randomUUID()}@staff.invalid`, email_confirm: true });
    try {
      await expect(
        db.query(
          `insert into public.memberships (org_id, user_id, role, display_name, pin_hash, pin_length)
           values ($1, $2, 'cook', 'Corto', $3, 4)`,
          [a.orgId, user.data.user!.id, await hashPin(a.orgId, "4686")],
        ),
      ).rejects.toThrow(/pin_too_short/);
    } finally {
      await admin.auth.admin.deleteUser(user.data.user!.id);
    }
  });

  it("un PIN de 4 dígitos que ya existía sigue entrando, también tras cambiar de puesto", async () => {
    const id = await employee(a);
    // Fila de antes de la 0056: se escribe con los disparadores apagados en esta sesión.
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query("update public.memberships set pin_hash = $1, pin_length = 4 where id = $2", [
        await hashPin(a.orgId, "4687"),
        id,
      ]);
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
    expect(await unlock(a, id, "4687")).toEqual({ ok: true });
    await db.query("update public.memberships set role = 'waiter' where id = $1", [id]);
    expect(await unlock(a, id, "4687")).toEqual({ ok: true });
  });
});
