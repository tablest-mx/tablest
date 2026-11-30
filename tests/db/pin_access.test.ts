import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
} from "./helpers";
import { hashPin } from "@/lib/auth/pin";
import { attemptPin, listPinStaff, unlockStaff } from "@/lib/auth/pin-access";
import { closeAuthSession } from "@/lib/auth/signout";
import { createStaff, resetStaffPin, setStaffActive } from "@/lib/auth/staff";

/**
 * Acceso con PIN (especificación, sección 2). Todo va contra Supabase local con
 * usuarios reales; lo que quedó en la base se verifica por fuera con una conexión
 * de administrador a Postgres.
 */

const env = loadLocalEnv();
const admin = adminClient();

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;

interface PinState {
  pin_hash: string | null;
  pin_failed_attempts: number;
  pin_locked_until: Date | null;
  active: boolean;
  user_id: string;
}

async function pinState(membershipId: string): Promise<PinState> {
  const { rows } = await db.query<PinState>(
    `select pin_hash, pin_failed_attempts, pin_locked_until, active, user_id
       from public.memberships where id = $1`,
    [membershipId],
  );
  return rows[0];
}

async function events(orgId: string, membershipId?: string): Promise<string[]> {
  const { rows } = await db.query<{ event: string }>(
    `select event from public.access_log
      where org_id = $1 and ($2::uuid is null or membership_id = $2)
      order by created_at, id`,
    [orgId, membershipId ?? null],
  );
  return rows.map((r) => r.event);
}

/** Cuentas internas de empleado que existen para un negocio (para detectar huérfanas). */
async function staffUserIds(orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    "select id from auth.users where raw_app_meta_data ->> 'org_id' = $1",
    [orgId],
  );
  return rows.map((r) => r.id);
}

/** Usuarios con correo creados por pruebas sueltas (se borran al final). */
const extraUserIds: string[] = [];

let pinSeq = 10000;
/** PIN de 4 dígitos que no se repite dentro de esta corrida. */
const freshPin = () => String(pinSeq++);

async function employee(
  org: OrgWithOwner,
  pin: string,
  role: "cashier" | "waiter" = "cashier",
): Promise<string> {
  const res = await createStaff(org.client, admin, {
    orgId: org.orgId,
    role,
    displayName: `Empleado ${pin}`,
    pin,
  });
  if (!res.ok) throw new Error(`alta de empleado: ${res.error}`);
  return res.membershipId;
}

const unlock = (org: OrgWithOwner, membershipId: string, pin: string, session = anonClient()) =>
  unlockStaff(admin, session, { orgId: org.orgId }, membershipId, pin);

/** Abre sesión real de un empleado con su PIN y devuelve el cliente con esa sesión. */
async function employeeSession(
  org: OrgWithOwner,
  membershipId: string,
  pin: string,
): Promise<SupabaseClient> {
  const session = anonClient();
  const res = await unlock(org, membershipId, pin, session);
  if (!res.ok) throw new Error(`entrada con PIN: ${res.reason}`);
  return session;
}

async function removeOrg(org: OrgWithOwner): Promise<void> {
  const staff = await staffUserIds(org.orgId);
  await cleanup([org.orgId], [org.userId, ...staff]);
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`PIN A ${run}`);
  b = await createOrgWithOwner(`PIN B ${run}`);
}, 60_000);

afterAll(async () => {
  try {
    for (const org of [a, b].filter(Boolean)) await removeOrg(org);
    await cleanup([], extraUserIds);
  } finally {
    await db?.end();
  }
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("alta de empleados y unicidad del PIN", () => {
  it("crea una cuenta interna sin contraseña y guarda solo el hash", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const state = await pinState(id);
    expect(state.pin_hash).toBe(await hashPin(a.orgId, pin));
    expect(state.pin_hash).not.toContain(pin);
    const { rows } = await db.query<{ email: string; pw: string | null; phone: string | null; staff: string }>(
      `select email, encrypted_password as pw, phone, raw_app_meta_data ->> 'staff' as staff
         from auth.users where id = $1`,
      [state.user_id],
    );
    expect(rows[0].email).toMatch(/^[0-9a-f-]{36}@staff\.invalid$/);
    // El correo interno no se deduce del id del usuario (que los compañeros sí ven).
    expect(rows[0].email).not.toContain(state.user_id);
    expect(rows[0].pw).toBeNull();
    expect(rows[0].phone).toBeNull();
    expect(rows[0].staff).toBe("true");
    expect(await events(a.orgId, id)).toEqual(["staff_created"]);
  });

  it("dos empleados con el mismo PIN en el mismo negocio: falla con error claro y no deja nada a medias", async () => {
    const pin = freshPin();
    await employee(a, pin);
    const members = await db.query("select id from public.memberships where org_id = $1", [a.orgId]);
    const users = await staffUserIds(a.orgId);
    const dup = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "waiter",
      displayName: "Repetido",
      pin,
    });
    expect(dup).toEqual({ ok: false, error: "pin_taken" });
    const after = await db.query("select id from public.memberships where org_id = $1", [a.orgId]);
    expect(after.rowCount).toBe(members.rowCount);
    expect((await staffUserIds(a.orgId)).sort()).toEqual(users.sort());
  });

  it("el mismo PIN en negocios distintos sí se permite", async () => {
    const pin = freshPin();
    const inA = await employee(a, pin);
    const inB = await employee(b, pin);
    expect((await pinState(inA)).pin_hash).not.toBe((await pinState(inB)).pin_hash);
    expect((await unlock(a, inA, pin)).ok).toBe(true);
    expect((await unlock(b, inB, pin)).ok).toBe(true);
  });

  it("rechaza PIN mal formado, nombre vacío y el rol de dueño", async () => {
    const base = { orgId: a.orgId, role: "cashier" as const, displayName: "X", pin: freshPin() };
    for (const bad of [
      { ...base, pin: "123" },
      { ...base, pin: "1234567" },
      { ...base, pin: "12a4" },
      { ...base, displayName: "   " },
      { ...base, displayName: "x".repeat(121) },
      { ...base, role: "owner" as unknown as "cashier" },
      // Tampoco gerentes: el poder de administración exige cuenta con correo.
      { ...base, role: "manager" as unknown as "cashier" },
      { ...base, orgId: "no-es-uuid" },
    ]) {
      expect(await createStaff(a.client, admin, bad), JSON.stringify(bad)).toEqual({
        ok: false,
        error: "invalid",
      });
    }
  });
});

describe("quién puede administrar personal", () => {
  it("el dueño de otro negocio no puede dar de alta, restablecer ni desactivar aquí", async () => {
    const id = await employee(a, freshPin());
    const before = await pinState(id);
    const members = await db.query("select id from public.memberships where org_id = $1", [a.orgId]);
    expect(
      await createStaff(b.client, admin, {
        orgId: a.orgId,
        role: "cashier",
        displayName: "Intruso",
        pin: freshPin(),
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await resetStaffPin(b.client, admin, { orgId: a.orgId, membershipId: id, pin: freshPin() }),
    ).toEqual({ ok: false, error: "forbidden" });
    // Tampoco diciendo que la membresía es de SU negocio.
    expect(
      await resetStaffPin(b.client, admin, { orgId: b.orgId, membershipId: id, pin: freshPin() }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(
      await setStaffActive(b.client, admin, { orgId: a.orgId, membershipId: id, active: false }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setStaffActive(b.client, admin, { orgId: b.orgId, membershipId: id, active: false }),
    ).toEqual({ ok: false, error: "not_found" });
    expect(await pinState(id)).toEqual(before);
    const after = await db.query("select id from public.memberships where org_id = $1", [a.orgId]);
    expect(after.rowCount).toBe(members.rowCount);
  });

  it("sin sesión no se puede nada", async () => {
    const id = await employee(a, freshPin());
    const before = await pinState(id);
    const anon = anonClient();
    expect(
      await createStaff(anon, admin, {
        orgId: a.orgId,
        role: "cashier",
        displayName: "Anon",
        pin: freshPin(),
      }),
    ).toEqual({ ok: false, error: "unauthenticated" });
    expect(
      await resetStaffPin(anon, admin, { orgId: a.orgId, membershipId: id, pin: freshPin() }),
    ).toEqual({ ok: false, error: "unauthenticated" });
    expect(
      await setStaffActive(anon, admin, { orgId: a.orgId, membershipId: id, active: false }),
    ).toEqual({ ok: false, error: "unauthenticated" });
    expect(await pinState(id)).toEqual(before);
  });

  it("un cajero (sin staff.manage) no puede dar de alta ni restablecer PIN, ni el suyo", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const cashier = await employeeSession(a, id, pin);
    expect(
      await createStaff(cashier, admin, {
        orgId: a.orgId,
        role: "waiter",
        displayName: "Amigo",
        pin: freshPin(),
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    const before = await pinState(id);
    expect(
      await resetStaffPin(cashier, admin, { orgId: a.orgId, membershipId: id, pin: freshPin() }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setStaffActive(cashier, admin, { orgId: a.orgId, membershipId: a.membershipId, active: false }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect((await pinState(id)).pin_hash).toBe(before.pin_hash);
    expect((await pinState(a.membershipId)).active).toBe(true);
  });

  it("un gerente administra empleados pero no toca al dueño", async () => {
    // Gerente con cuenta de correo (los gerentes ya no se dan de alta con PIN).
    const user = await createUser("gerente");
    extraUserIds.push(user.userId);
    await db.query(
      "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'manager', 'Gerente')",
      [a.orgId, user.userId],
    );
    const manager = user.client;
    const created = await createStaff(manager, admin, {
      orgId: a.orgId,
      role: "waiter",
      displayName: "Mesero del gerente",
      pin: freshPin(),
    });
    expect(created.ok).toBe(true);
    const ownerBefore = await pinState(a.membershipId);
    expect(
      await resetStaffPin(manager, admin, {
        orgId: a.orgId,
        membershipId: a.membershipId,
        pin: freshPin(),
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(
      await setStaffActive(manager, admin, {
        orgId: a.orgId,
        membershipId: a.membershipId,
        active: false,
      }),
    ).toEqual({ ok: false, error: "forbidden" });
    expect(await pinState(a.membershipId)).toEqual(ownerBefore);
  });
});

describe("entrada con PIN", () => {
  it("el PIN correcto abre una sesión real de ese empleado, sujeta al RLS de su negocio", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    const { data } = await session.auth.getUser();
    expect(data.user?.id).toBe((await pinState(id)).user_id);
    const orgs = await session.from("orgs").select("id");
    expect(orgs.data).toEqual([{ id: a.orgId }]);
    expect(await events(a.orgId, id)).toEqual(["staff_created", "pin_login_ok"]);
  });

  it("el PIN incorrecto no abre sesión y suma un intento", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = anonClient();
    expect(await unlock(a, id, "999999", session)).toEqual({ ok: false, reason: "invalid" });
    expect((await session.auth.getSession()).data.session).toBeNull();
    expect((await pinState(id)).pin_failed_attempts).toBe(1);
    expect(await events(a.orgId, id)).toEqual(["staff_created", "pin_login_failed"]);
  });

  it("5 fallos bloquean 5 minutos; durante el bloqueo el PIN correcto devuelve locked y no abre sesión", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    for (let i = 1; i <= 4; i++) {
      expect(await unlock(a, id, "999999"), `fallo ${i}`).toEqual({ ok: false, reason: "invalid" });
      expect((await pinState(id)).pin_locked_until).toBeNull();
    }
    const t0 = Date.now();
    expect(await unlock(a, id, "999999")).toEqual({ ok: false, reason: "locked" });
    const locked = await pinState(id);
    expect(locked.pin_failed_attempts).toBe(5);
    const ms = locked.pin_locked_until!.getTime() - t0;
    expect(ms).toBeGreaterThan(4.5 * 60_000);
    expect(ms).toBeLessThan(5.5 * 60_000);

    const session = anonClient();
    expect(await unlock(a, id, pin, session)).toEqual({ ok: false, reason: "locked" });
    expect((await session.auth.getSession()).data.session).toBeNull();
    // Durante el bloqueo un PIN incorrecto responde exactamente igual...
    expect(await unlock(a, id, "999998")).toEqual({ ok: false, reason: "locked" });
    // ...y nada cambia: ni el contador ni la hora de desbloqueo.
    expect(await pinState(id)).toEqual(locked);

    // Pasan los 5 minutos (se simula moviendo la hora de desbloqueo al pasado).
    await db.query(
      "update public.memberships set pin_locked_until = now() - interval '1 second' where id = $1",
      [id],
    );
    expect(await unlock(a, id, pin)).toEqual({ ok: true });
    const after = await pinState(id);
    expect(after.pin_failed_attempts).toBe(0);
    expect(after.pin_locked_until).toBeNull();

    expect(await events(a.orgId, id)).toEqual([
      "staff_created",
      "pin_login_failed",
      "pin_login_failed",
      "pin_login_failed",
      "pin_login_failed",
      "pin_login_failed",
      "pin_locked",
      // Bitácora acotada (0056): una sola fila por bloqueo, no una por intento.
      "pin_login_while_locked",
      "pin_login_ok",
    ]);
  });

  it("vencido el bloqueo, un fallo empieza la cuenta de nuevo", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    await db.query(
      `update public.memberships
          set pin_failed_attempts = 5, pin_locked_until = now() - interval '1 second' where id = $1`,
      [id],
    );
    expect(await unlock(a, id, "999999")).toEqual({ ok: false, reason: "invalid" });
    const state = await pinState(id);
    expect(state.pin_failed_attempts).toBe(1);
    expect(state.pin_locked_until).toBeNull();
  });

  it("el contador es por empleado: no se mezcla ni se reinicia al cambiar de empleado", async () => {
    const pin1 = freshPin();
    const pin2 = freshPin();
    const one = await employee(a, pin1);
    const two = await employee(a, pin2);
    for (let i = 0; i < 3; i++) await unlock(a, one, "999999");
    await unlock(a, two, "999999");
    expect((await pinState(one)).pin_failed_attempts).toBe(3);
    expect((await pinState(two)).pin_failed_attempts).toBe(1);
    // Que otro empleado entre bien no borra los fallos del primero.
    expect(await unlock(a, two, pin2)).toEqual({ ok: true });
    expect((await pinState(two)).pin_failed_attempts).toBe(0);
    expect((await pinState(one)).pin_failed_attempts).toBe(3);
    // Y el PIN de un compañero no sirve para entrar como otro: cuenta como fallo.
    expect(await unlock(a, one, pin2)).toEqual({ ok: false, reason: "invalid" });
    expect(await unlock(a, one, "999999")).toEqual({ ok: false, reason: "locked" });
    expect((await pinState(two)).pin_locked_until).toBeNull();
  });

  it("intentos concurrentes no superan el límite: exactamente 5 se evalúan", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const results = await Promise.all(
      Array.from({ length: 14 }, (_, i) => unlock(a, id, String(900000 + i))),
    );
    const reasons = results.map((r) => (r.ok ? "ok" : r.reason));
    expect(reasons.filter((r) => r === "invalid")).toHaveLength(4);
    expect(reasons.filter((r) => r === "locked")).toHaveLength(10);
    expect((await pinState(id)).pin_failed_attempts).toBe(5);
    const log = await events(a.orgId, id);
    expect(log.filter((e) => e === "pin_login_failed")).toHaveLength(5);
    expect(log.filter((e) => e === "pin_locked")).toHaveLength(1);
    // Los 9 intentos durante el bloqueo dejan una sola fila (0056).
    expect(log.filter((e) => e === "pin_login_while_locked")).toHaveLength(1);
  });

  it("el PIN correcto compitiendo con una ráfaga de incorrectos no deja pasar más de 5 fallos", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const attempts = Array.from({ length: 12 }, (_, i) => unlock(a, id, String(900000 + i)));
    attempts.push(unlock(a, id, pin));
    const results = await Promise.all(attempts);
    const log = await events(a.orgId, id);
    // Si el correcto entra, reinicia la cuenta; aun así, entre dos entradas
    // correctas nunca hay más de 5 fallos evaluados seguidos.
    let streak = 0;
    for (const e of log) {
      if (e === "pin_login_failed") streak++;
      if (e === "pin_login_ok") streak = 0;
      expect(streak).toBeLessThanOrEqual(5);
    }
    expect(results.filter((r) => r.ok).length).toBeLessThanOrEqual(1);
  });

  it("empleado desactivado: inactive con PIN correcto o incorrecto, sin sesión y sin tocar el contador", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    expect(
      await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: id, active: false }),
    ).toEqual({ ok: true });
    const before = await pinState(id);
    expect(before.active).toBe(false);
    const session = anonClient();
    expect(await unlock(a, id, pin, session)).toEqual({ ok: false, reason: "inactive" });
    expect((await session.auth.getSession()).data.session).toBeNull();
    expect(await unlock(a, id, "999999")).toEqual({ ok: false, reason: "inactive" });
    expect(await pinState(id)).toEqual(before);
    expect(await events(a.orgId, id)).toEqual([
      "staff_created",
      "staff_deactivated",
      // Bitácora acotada (0056): una fila por ventana de 15 minutos.
      "pin_login_inactive",
    ]);
    // Reactivado vuelve a entrar con el mismo PIN.
    expect(
      await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: id, active: true }),
    ).toEqual({ ok: true });
    expect(await unlock(a, id, pin)).toEqual({ ok: true });
  });

  it("una sesión abierta deja de ver el negocio en cuanto se desactiva al empleado", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    expect((await session.from("orgs").select("id")).data).toEqual([{ id: a.orgId }]);
    await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: id, active: false });
    expect((await session.from("orgs").select("id")).data).toEqual([]);
  });

  it("la computadora vinculada a un negocio no sirve para entrar ni para bloquear a empleados de otro", async () => {
    const pin = freshPin();
    const inB = await employee(b, pin);
    const before = await pinState(inB);
    const session = anonClient();
    // Computadora vinculada a A, membresía de B, PIN correcto de B.
    expect(await unlock(a, inB, pin, session)).toEqual({ ok: false, reason: "invalid" });
    expect((await session.auth.getSession()).data.session).toBeNull();
    for (let i = 0; i < 6; i++) {
      expect(await unlock(a, inB, "999999")).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await pinState(inB)).toEqual(before);
    expect(await events(b.orgId, inB)).toEqual(["staff_created"]);
    // Desde su propia computadora sigue entrando.
    expect(await unlock(b, inB, pin)).toEqual({ ok: true });
  });

  it("membresía inexistente, id o PIN mal formados: invalid", async () => {
    expect(await unlock(a, randomUUID(), "1234")).toEqual({ ok: false, reason: "invalid" });
    expect(await unlock(a, "no-es-uuid", "1234")).toEqual({ ok: false, reason: "invalid" });
    const id = await employee(a, freshPin());
    for (const bad of ["", "12", "1234567", "12a4", "' or 1=1 --"]) {
      expect(await unlock(a, id, bad), bad).toEqual({ ok: false, reason: "invalid" });
    }
    // Un PIN que no puede ser válido no gasta intentos del empleado.
    expect((await pinState(id)).pin_failed_attempts).toBe(0);
  });

  it("un PIN nunca abre la sesión de una cuenta con correo (dueño), aunque tenga PIN", async () => {
    // El PIN de autorización del dueño (6 dígitos; se lo fija él mismo en otra
    // pantalla). Aquí se pone directamente en la base: lo que se prueba es que no abre sesión.
    const pin = "654321";
    await db.query("update public.memberships set pin_hash = $1, pin_length = 6 where id = $2", [
      await hashPin(a.orgId, pin),
      a.membershipId,
    ]);
    const session = anonClient();
    expect(await unlock(a, a.membershipId, pin, session)).toEqual({ ok: false, reason: "invalid" });
    expect((await session.auth.getSession()).data.session).toBeNull();
    expect((await events(a.orgId, a.membershipId)).at(-1)).toBe("pin_login_not_allowed");
    const listed = await listPinStaff(admin, a.orgId);
    expect(listed.map((s) => s.id)).not.toContain(a.membershipId);
  });

  it("todos los caminos calculan exactamente un hash: el tiempo no delata si la membresía existe o está activa", async () => {
    const pin = freshPin();
    const active = await employee(a, pin);
    const inactive = await employee(a, freshPin());
    await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: inactive, active: false });
    const spy = vi.spyOn(bcrypt, "hash");
    const cases: [string, string, string, string][] = [
      ["correcto", a.orgId, active, pin],
      ["incorrecto", a.orgId, active, "999999"],
      ["inactivo", a.orgId, inactive, "999999"],
      ["inexistente", a.orgId, randomUUID(), "999999"],
      ["id mal formado", a.orgId, "x", "999999"],
      ["pin mal formado", a.orgId, active, "abc"],
      ["negocio mal formado", "x", active, "999999"],
    ];
    for (const [label, orgId, id, candidate] of cases) {
      spy.mockClear();
      await attemptPin(admin, { orgId, membershipId: id, pin: candidate });
      expect(spy, label).toHaveBeenCalledTimes(1);
    }
  });
});

describe("solo cajeros y meseros entran con PIN", () => {
  it.each(["manager", "owner"])(
    "una cuenta interna ascendida a %s con un UPDATE directo no entra con PIN ni aparece en la lista",
    async (role) => {
      const pin = freshPin();
      const id = await employee(a, pin);
      expect(await unlock(a, id, pin)).toEqual({ ok: true });
      await db.query("update public.memberships set role = $1 where id = $2", [role, id]);
      try {
        const session = anonClient();
        expect(await unlock(a, id, pin, session)).toEqual({ ok: false, reason: "invalid" });
        expect((await session.auth.getSession()).data.session).toBeNull();
        expect((await events(a.orgId, id)).at(-1)).toBe("pin_login_not_allowed");
        // No gasta intentos: no es un PIN equivocado, es un puesto sin entrada con PIN.
        expect((await pinState(id)).pin_failed_attempts).toBe(0);
        expect((await listPinStaff(admin, a.orgId)).map((s) => s.id)).not.toContain(id);
      } finally {
        await db.query("update public.memberships set role = 'cashier' where id = $1", [id]);
      }
      // Cruzar la frontera de puestos borra el PIN (migración 0008): de vuelta a cajero
      // el PIN viejo ya no sirve...
      expect((await pinState(id)).pin_hash).toBeNull();
      expect(await unlock(a, id, pin)).toEqual({ ok: false, reason: "invalid" });
      // ...y entra otra vez en cuanto el dueño le pone uno nuevo: lo que decide es el puesto.
      const next = freshPin();
      expect(
        await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: next }),
      ).toEqual({ ok: true });
      expect(await unlock(a, id, next)).toEqual({ ok: true });
    },
  );

  it("un mesero sí entra con PIN", async () => {
    const pin = freshPin();
    const id = await employee(a, pin, "waiter");
    expect(await unlock(a, id, pin)).toEqual({ ok: true });
  });
});

describe("sesiones de empleado: una sola y revocable", () => {
  /** ¿El token de refresco de esta sesión sigue sirviendo? */
  const refreshWorks = async (session: SupabaseClient) => {
    const { data, error } = await session.auth.refreshSession();
    return !error && Boolean(data.session);
  };
  const openSessions = async (membershipId: string) =>
    (
      await db.query<{ n: number }>(
        `select count(*)::int as n from auth.sessions s
           join public.memberships m on m.user_id = s.user_id where m.id = $1`,
        [membershipId],
      )
    ).rows[0].n;

  it("una segunda entrada con PIN mata la sesión anterior", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const first = await employeeSession(a, id, pin);
    expect(await refreshWorks(first)).toBe(true);
    const second = await employeeSession(a, id, pin);
    expect(await openSessions(id)).toBe(1);
    expect(await refreshWorks(first)).toBe(false);
    expect(await refreshWorks(second)).toBe(true);
  });

  it("un PIN incorrecto no cierra la sesión abierta del empleado", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    expect(await unlock(a, id, "999999")).toEqual({ ok: false, reason: "invalid" });
    expect(await refreshWorks(session)).toBe(true);
  });

  it("desactivar al empleado mata su sesión, también con un UPDATE directo del dueño por la API", async () => {
    const pin1 = freshPin();
    const one = await employee(a, pin1);
    const s1 = await employeeSession(a, one, pin1);
    await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: one, active: false });
    expect(await openSessions(one)).toBe(0);
    expect(await refreshWorks(s1)).toBe(false);

    const pin2 = freshPin();
    const two = await employee(a, pin2);
    const s2 = await employeeSession(a, two, pin2);
    const direct = await a.client.from("memberships").update({ active: false }).eq("id", two);
    expect(direct.error).toBeNull();
    expect(await openSessions(two)).toBe(0);
    expect(await refreshWorks(s2)).toBe(false);
  });

  it("restablecer el PIN mata la sesión abierta", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: freshPin() }),
    ).toEqual({ ok: true });
    expect(await openSessions(id)).toBe(0);
    expect(await refreshWorks(session)).toBe(false);
  });

  it("cambiar el puesto a gerente o dueño mata la sesión abierta con PIN, también con un UPDATE directo por la API", async () => {
    for (const role of ["manager", "owner"]) {
      const pin = freshPin();
      const id = await employee(a, pin);
      const session = await employeeSession(a, id, pin);
      expect(await openSessions(id)).toBe(1);
      const direct = await a.client.from("memberships").update({ role }).eq("id", id);
      expect(direct.error, role).toBeNull();
      expect(await openSessions(id), role).toBe(0);
      expect(await refreshWorks(session), role).toBe(false);
    }
  });

  it("cambiar entre cajero y mesero, o renombrar, no cierra la sesión", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    const moved = await a.client.from("memberships").update({ role: "waiter" }).eq("id", id);
    expect(moved.error).toBeNull();
    const renamed = await a.client.from("memberships").update({ display_name: "Otro nombre" }).eq("id", id);
    expect(renamed.error).toBeNull();
    expect(await openSessions(id)).toBe(1);
    expect(await refreshWorks(session)).toBe(true);
  });

  it("cambiar el puesto de una cuenta con correo no le cierra sus sesiones", async () => {
    const user = await createUser("ascenso");
    extraUserIds.push(user.userId);
    const { rows } = await db.query<{ id: string }>(
      "insert into public.memberships (org_id, user_id, role, display_name) values ($1, $2, 'cashier', 'Con correo') returning id",
      [a.orgId, user.userId],
    );
    const before = await openSessions(rows[0].id);
    expect(before).toBeGreaterThan(0);
    const direct = await a.client.from("memberships").update({ role: "manager" }).eq("id", rows[0].id);
    expect(direct.error).toBeNull();
    expect(await openSessions(rows[0].id)).toBe(before);
  });

  it("varias entradas correctas A LA VEZ dejan una sola sesión viva", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    for (let round = 0; round < 4; round++) {
      const sessions = [anonClient(), anonClient(), anonClient()];
      const results = await Promise.all(sessions.map((s) => unlock(a, id, pin, s)));
      expect(await openSessions(id), `ronda ${round}`).toBe(1);
      // Al menos una entrada se dio por buena, y quien recibió un rechazo no tiene sesión.
      expect(results.some((r) => r.ok)).toBe(true);
      for (const [i, r] of results.entries()) {
        if (!r.ok) expect((await sessions[i].auth.getSession()).data.session).toBeNull();
      }
      let alive = 0;
      for (const s of sessions) if (await refreshWorks(s)) alive++;
      expect(alive, `ronda ${round}`).toBe(1);
      expect(await openSessions(id), `ronda ${round}`).toBe(1);
    }
  }, 60_000);

  it("si Auth no cierra la sesión global de un empleado, el servidor la revoca igual", async () => {
    const broken = (how: "error" | "throw") =>
      ({
        auth: {
          signOut: async () => {
            if (how === "throw") throw new Error("Auth caído");
            return { error: { code: "unexpected_failure", status: 500, message: "Auth caído" } };
          },
        },
      }) as unknown as SupabaseClient;
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const how of ["error", "throw"] as const) {
      const pin = freshPin();
      const id = await employee(a, pin);
      const session = await employeeSession(a, id, pin);
      const userId = (await pinState(id)).user_id;
      await closeAuthSession(broken(how), "global", { admin, userId });
      expect(await openSessions(id), how).toBe(0);
      expect(await refreshWorks(session), how).toBe(false);
    }

    // Si Auth sí la cerró, no hace falta nada más; y la sesión queda cerrada.
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    const userId = (await pinState(id)).user_id;
    const rpc = vi.spyOn(admin, "rpc");
    await closeAuthSession(session, "global", { admin, userId });
    expect(rpc).not.toHaveBeenCalled();
    expect(await openSessions(id)).toBe(0);

    // Una cuenta con correo (o un cierre local) nunca se revoca por esta vía.
    const ownerSessions = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from auth.sessions where user_id = $1",
          [a.userId],
        )
      ).rows[0].n;
    const before = await ownerSessions();
    await closeAuthSession(broken("error"), "global", { admin, userId: a.userId });
    await closeAuthSession(broken("error"), "local", { admin, userId: a.userId });
    await closeAuthSession(broken("error"), "local");
    expect(await ownerSessions()).toBe(before);
  });

  it("no toca las sesiones de una cuenta con correo ni las de otros empleados", async () => {
    const pin1 = freshPin();
    const pin2 = freshPin();
    const one = await employee(a, pin1);
    const two = await employee(a, pin2);
    const other = await employeeSession(a, two, pin2);
    const ownerSessions = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from auth.sessions where user_id = $1",
          [a.userId],
        )
      ).rows[0].n;
    const before = await ownerSessions();
    expect(before).toBeGreaterThan(0);
    await employeeSession(a, one, pin1);
    await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: one, active: false });
    // Restablecer el PIN del dueño (cuenta con correo) no le cierra sus sesiones.
    await resetStaffPin(a.client, admin, {
      orgId: a.orgId,
      membershipId: a.membershipId,
      pin: freshPin(),
    });
    const direct = await admin.rpc("revoke_staff_sessions", { p_user: a.userId });
    expect(direct.error).toBeNull();
    expect(direct.data).toBe(0);
    expect(await ownerSessions()).toBe(before);
    expect(await refreshWorks(other)).toBe(true);
  });
});

describe("tantear PIN ocupados queda en la bitácora", () => {
  it("cada PIN repetido (alta o restablecimiento) anota pin_taken_probe con quién lo intentó", async () => {
    const c = await createOrgWithOwner(`PIN D ${randomUUID().slice(0, 8)}`);
    try {
      const taken = freshPin();
      await employee(c, taken);
      const id = await employee(c, freshPin());
      await createStaff(c.client, admin, {
        orgId: c.orgId,
        role: "waiter",
        displayName: "Sonda",
        pin: taken,
      });
      await resetStaffPin(c.client, admin, { orgId: c.orgId, membershipId: id, pin: taken });
      const { rows } = await db.query<{ membership_id: string | null; actor_membership_id: string }>(
        `select membership_id, actor_membership_id from public.access_log
          where org_id = $1 and event = 'pin_taken_probe' order by created_at`,
        [c.orgId],
      );
      expect(rows).toEqual([
        { membership_id: null, actor_membership_id: c.membershipId },
        { membership_id: id, actor_membership_id: c.membershipId },
      ]);
    } finally {
      await removeOrg(c);
    }
  });
});

describe("pantalla de caja: lista de empleados", () => {
  it("solo empleados activos, con PIN, del negocio vinculado; solo id y nombre", async () => {
    const c = await createOrgWithOwner(`PIN C ${randomUUID().slice(0, 8)}`);
    try {
      const one = await employee(c, freshPin());
      const two = await employee(c, freshPin(), "waiter");
      const off = await employee(c, freshPin());
      await setStaffActive(c.client, admin, { orgId: c.orgId, membershipId: off, active: false });
      const inB = await employee(b, freshPin());
      const listed = await listPinStaff(admin, c.orgId);
      expect(listed.map((s) => s.id).sort()).toEqual([one, two].sort());
      expect(listed.map((s) => s.id)).not.toContain(inB);
      for (const row of listed) expect(Object.keys(row).sort()).toEqual(["displayName", "id"]);
      expect(await listPinStaff(admin, "no-es-uuid")).toEqual([]);
    } finally {
      await removeOrg(c);
    }
  });
});

describe("restablecer PIN", () => {
  it("el dueño restablece: el PIN nuevo entra, el viejo no, y se levanta el bloqueo", async () => {
    const oldPin = freshPin();
    const newPin = freshPin();
    const id = await employee(a, oldPin);
    for (let i = 0; i < 5; i++) await unlock(a, id, "999999");
    expect((await pinState(id)).pin_locked_until).not.toBeNull();
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: newPin }),
    ).toEqual({ ok: true });
    const state = await pinState(id);
    expect(state.pin_failed_attempts).toBe(0);
    expect(state.pin_locked_until).toBeNull();
    expect(state.pin_hash).toBe(await hashPin(a.orgId, newPin));
    expect(await unlock(a, id, oldPin)).toEqual({ ok: false, reason: "invalid" });
    expect(await unlock(a, id, newPin)).toEqual({ ok: true });
    const { rows } = await db.query<{ event: string; actor_membership_id: string }>(
      "select event, actor_membership_id from public.access_log where membership_id = $1 and event = 'pin_reset'",
      [id],
    );
    expect(rows).toEqual([{ event: "pin_reset", actor_membership_id: a.membershipId }]);
  });

  it("no acepta un PIN que ya usa otro empleado del negocio, ni uno mal formado", async () => {
    const taken = freshPin();
    const mine = freshPin();
    await employee(a, taken);
    const id = await employee(a, mine);
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: taken }),
    ).toEqual({ ok: false, error: "pin_taken" });
    expect(
      await resetStaffPin(a.client, admin, { orgId: a.orgId, membershipId: id, pin: "12" }),
    ).toEqual({ ok: false, error: "invalid" });
    expect(await unlock(a, id, mine)).toEqual({ ok: true });
  });
});

describe("la cuenta interna no tiene ni puede obtener credenciales propias", () => {
  it("con su sesión abierta no puede ponerse contraseña, correo ni teléfono", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    const userId = (await pinState(id)).user_id;
    const account = async () =>
      (
        await db.query<{ email: string; pw: string | null; phone: string | null; email_change: string }>(
          "select email, encrypted_password as pw, phone, email_change from auth.users where id = $1",
          [userId],
        )
      ).rows[0];
    const before = await account();

    await session.auth.updateUser({ password: "una-contraseña-larga-123" });
    expect((await account()).pw).toBeNull();
    const login = await anonClient().auth.signInWithPassword({
      email: before.email,
      password: "una-contraseña-larga-123",
    });
    expect(login.data.session).toBeNull();
    expect(login.error).not.toBeNull();

    const mail = await session.auth.updateUser({ email: `real-${randomUUID()}@test.local` });
    expect(mail.error).not.toBeNull();
    const phone = await session.auth.updateUser({ phone: "+5215500000000" });
    expect(phone.error).not.toBeNull();
    expect(await account()).toEqual(before);
  });

  it("ni siquiera la API de administración puede darle contraseña o correo real", async () => {
    const id = await employee(a, freshPin());
    const userId = (await pinState(id)).user_id;
    await admin.auth.admin.updateUserById(userId, { password: "otra-contraseña-larga-123" });
    const moved = await admin.auth.admin.updateUserById(userId, {
      email: `real-${randomUUID()}@test.local`,
    });
    expect(moved.error).not.toBeNull();
    const { rows } = await db.query<{ email: string; pw: string | null }>(
      "select email, encrypted_password as pw from auth.users where id = $1",
      [userId],
    );
    expect(rows[0].pw).toBeNull();
    expect(rows[0].email).toMatch(/@staff\.invalid$/);
  });

  it("registrarse por cuenta propia con el dominio interno no da una cuenta de empleado", async () => {
    const email = `${randomUUID()}@staff.invalid`;
    const password = "contraseña-elegida-123";
    const signUp = await anonClient().auth.signUp({ email, password });
    const { rows } = await db.query<{ id: string; pw: string | null; staff: string | null }>(
      "select id, encrypted_password as pw, raw_app_meta_data ->> 'staff' as staff from auth.users where email = $1",
      [email],
    );
    try {
      for (const row of rows) {
        expect(row.pw).toBeNull();
        expect(row.staff).toBeNull();
      }
      const login = await anonClient().auth.signInWithPassword({ email, password });
      expect(login.data.session).toBeNull();
      // Aunque el alta devuelva sesión, no puede marcarse a sí misma como empleado.
      if (signUp.data.session) {
        const s = anonClient();
        await s.auth.setSession(signUp.data.session);
        await s.auth.updateUser({ data: { staff: true } });
        const again = await db.query<{ staff: string | null }>(
          "select raw_app_meta_data ->> 'staff' as staff from auth.users where email = $1",
          [email],
        );
        expect(again.rows[0].staff).toBeNull();
      }
    } finally {
      for (const row of rows) await admin.auth.admin.deleteUser(row.id);
    }
  });

  it("una cuenta interna no puede registrar un negocio propio, ni activa ni desactivada", async () => {
    const pin = freshPin();
    const id = await employee(a, pin);
    const session = await employeeSession(a, id, pin);
    const userId = (await pinState(id)).user_id;
    const register = () =>
      session.rpc("register_org", {
        p_org_name: `Negocio del empleado ${randomUUID()}`,
        p_branch_name: "Matriz",
        p_display_name: "Yo",
      });
    expect((await register()).error?.code).toBe("42501");
    await setStaffActive(a.client, admin, { orgId: a.orgId, membershipId: id, active: false });
    expect((await register()).error?.code).toBe("42501");
    const { rows } = await db.query<{ org_id: string }>(
      "select org_id from public.memberships where user_id = $1",
      [userId],
    );
    expect(rows).toEqual([{ org_id: a.orgId }]);
  });

  it("una cuenta con correo real no puede mudarse al dominio interno", async () => {
    const moved = await admin.auth.admin.updateUserById(a.userId, {
      email: `${randomUUID()}@staff.invalid`,
    });
    expect(moved.error).not.toBeNull();
    const { rows } = await db.query<{ email: string }>("select email from auth.users where id = $1", [
      a.userId,
    ]);
    expect(rows[0].email).toBe(a.email);
  });
});

describe("funciones de PIN: solo el servidor", () => {
  it("ni el dueño con sesión ni la clave anónima pueden ejecutarlas por la API", async () => {
    const id = await employee(a, freshPin());
    const hash = await hashPin(a.orgId, "1234");
    const calls: [string, Record<string, unknown>][] = [
      ["pin_attempt", { p_org: a.orgId, p_membership: id, p_pin_hash: hash }],
      ["register_pin_failure", { p_membership: id }],
      ["reset_pin_failures", { p_membership: id }],
      [
        "set_member_pin",
        {
          p_org: a.orgId,
          p_membership: id,
          p_pin_hash: hash,
          p_pin_length: 4,
          p_actor: null,
          p_event: "pin_reset",
        },
      ],
      ["list_pin_staff", { p_org: a.orgId }],
      ["log_email_login", { p_email: a.email, p_ok: true }],
      ["is_staff_email", { p_email: a.email }],
      ["revoke_staff_sessions", { p_user: a.userId }],
    ];
    const before = await pinState(id);
    for (const client of [a.client, anonClient()]) {
      for (const [fn, args] of calls) {
        const res = await client.rpc(fn, args);
        expect(res.data, fn).toBeNull();
        expect(res.error?.code, `${fn}: ${res.error?.message}`).toBe("42501");
      }
    }
    expect(await pinState(id)).toEqual(before);
  });

  it("register_pin_failure y reset_pin_failures con una membresía inexistente no hacen nada", async () => {
    const fail = await admin.rpc("register_pin_failure", { p_membership: randomUUID() });
    expect(fail.error).toBeNull();
    expect(fail.data).toBeNull();
    expect((await admin.rpc("reset_pin_failures", { p_membership: randomUUID() })).error).toBeNull();
  });
});

describe("bitácora de entradas con correo", () => {
  it("anota la entrada correcta y la fallida en el negocio del usuario; un correo desconocido no anota nada", async () => {
    const emailEvents = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.access_log where event like 'email_login%'",
        )
      ).rows[0].n;
    await admin.rpc("log_email_login", { p_email: a.email.toUpperCase(), p_ok: true });
    await admin.rpc("log_email_login", { p_email: a.email, p_ok: false });
    expect(
      (await events(a.orgId, a.membershipId)).filter((e) => e.startsWith("email_login")),
    ).toEqual(["email_login_ok", "email_login_failed"]);
    // Ningún otro archivo de prueba llama a esta función: el total no se mueve solo.
    const before = await emailEvents();
    const res = await admin.rpc("log_email_login", {
      p_email: `nadie-${randomUUID()}@test.local`,
      p_ok: false,
    });
    expect(res.error).toBeNull();
    expect(await emailEvents()).toBe(before);
  });
});
