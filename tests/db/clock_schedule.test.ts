import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeAttendance,
  type AttendanceSettings,
  type ClockEntry,
  type ScheduleSlot,
} from "@/lib/clock/attendance";
import { addDays, localDate, localTime, zonedToUtc } from "@/lib/clock/time";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { seedStaff } from "./helpers/clock";

/**
 * Bloque 4, Tarea 4: horario semanal (`shift_schedule_weeks`, `shift_schedule_slots`,
 * `schedule_set_slot`, `schedule_copy_week`), reglas de asistencia
 * (`set_attendance_settings`) y lecturas (`attendance_between`, `list_present`).
 */

const env = loadLocalEnv();

let pg: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let mgr: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let pinSeq = 300000;
const nextPin = () => String(pinSeq++);

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Horario A ${run}`);
  b = await createOrgWithOwner(`Horario B ${run}`);
  mgr = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
}, 120_000);

afterAll(async () => {
  try {
    const users = [a, b, mgr, cashier, waiter].filter(Boolean).map((u) => u.userId);
    await cleanup([a, b].filter(Boolean).map((o) => o.orgId), users);
  } finally {
    await pg?.end();
  }
}, 60_000);

type Br = { orgId: string; branchId: string };
type Slot = { id: string; staff_id: string; work_date: string; starts_at: string | null; ends_at: string | null; is_rest: boolean };
type SetSlotResult = { week_id: string | null; week_start: string | null; slot: Slot | null };

const TZ = "America/Cancun";

async function freshBranch(org: OrgWithOwner = a): Promise<Br> {
  const { rows } = await pg.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, $2) returning id",
    [org.orgId, `Sucursal ${randomUUID().slice(0, 6)}`],
  );
  return { orgId: org.orgId, branchId: rows[0].id };
}

const setSlot = (
  client: SupabaseClient,
  br: Br,
  staff: string,
  date: string,
  startsAt: string | null,
  endsAt: string | null,
  isRest = false,
) =>
  client.rpc("schedule_set_slot", {
    p_org: br.orgId,
    p_branch: br.branchId,
    p_staff: staff,
    p_work_date: date,
    p_starts_at: startsAt,
    p_ends_at: endsAt,
    p_is_rest: isRest,
  });

const copyWeek = (client: SupabaseClient, br: Br, from: string, to: string) =>
  client.rpc("schedule_copy_week", {
    p_org: br.orgId,
    p_branch: br.branchId,
    p_from_week_start: from,
    p_to_week_start: to,
  });

const DEFAULTS = {
  late_tolerance_min: 10,
  daily_hours_limit: 8,
  weekly_hours_limit: 48,
  early_clock_in_min: 30,
  stale_open_hours: 16,
  week_starts_on: 1,
  overtime_outside_shift: false,
};

const setSettings = (client: SupabaseClient, br: Br, settings: Record<string, unknown>) =>
  client.rpc("set_attendance_settings", { p_org: br.orgId, p_branch: br.branchId, p_settings: settings });

const between = (client: SupabaseClient, br: Br, from: string, to: string) =>
  client.rpc("attendance_between", { p_org: br.orgId, p_branch: br.branchId, p_from: from, p_to: to });

const present = (client: SupabaseClient, br: Br) =>
  client.rpc("list_present", { p_org: br.orgId, p_branch: br.branchId });

function okOf<T>(res: { data: unknown; error: { message: string } | null }): T {
  expect(res.error, res.error?.message).toBeNull();
  return res.data as T;
}

function expectError(res: { error: { message: string; code?: string } | null }, message: string, code = "P0001") {
  expect(res.error?.message).toBe(message);
  expect(res.error?.code).toBe(code);
}

const slotsOf = async (br: Br) =>
  (
    await pg.query<{ staff_id: string; work_date: string; starts_at: string | null; ends_at: string | null; is_rest: boolean }>(
      `select staff_id, to_char(work_date, 'YYYY-MM-DD') as work_date, starts_at::text, ends_at::text, is_rest
         from public.shift_schedule_slots where branch_id = $1 order by work_date, staff_id`,
      [br.branchId],
    )
  ).rows;

const weeksOf = async (br: Br) =>
  (
    await pg.query<{ id: string; week_start: string }>(
      `select id, to_char(week_start, 'YYYY-MM-DD') as week_start
         from public.shift_schedule_weeks where branch_id = $1 order by week_start`,
      [br.branchId],
    )
  ).rows;

/** Checada `kind` directa (como la haría `clock_punch`) a la hora `iso`. */
async function entryAt(br: Br, staffId: string, kind: "in" | "out", iso: string): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source, request_id)
     values ($1, $2, $3, $4, $5, 'none', 'pin', $6) returning id`,
    [br.orgId, br.branchId, staffId, kind, iso, randomUUID()],
  );
  return rows[0].id;
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

// 2026-11-16 es lunes.
const MON = "2026-11-16";

describe("schedule_set_slot", () => {
  it("el gerente pone a Ana de 9:00 a 17:00 el lunes y la semana nace con su lunes", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    // Miércoles de esa semana primero: la semana nace con su lunes.
    const res = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, "2026-11-18", "09:00", "17:00"));
    expect(res.week_start).toBe(MON);
    expect(res.slot).toMatchObject({ staff_id: ana, work_date: "2026-11-18", starts_at: "09:00", ends_at: "17:00", is_rest: false });
    const monday = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    expect(monday.week_id).toBe(res.week_id);
    expect(await weeksOf(br)).toEqual([{ id: res.week_id, week_start: MON }]);
    expect(await slotsOf(br)).toEqual([
      { staff_id: ana, work_date: MON, starts_at: "09:00:00", ends_at: "17:00:00", is_rest: false },
      { staff_id: ana, work_date: "2026-11-18", starts_at: "09:00:00", ends_at: "17:00:00", is_rest: false },
    ]);
  });

  it("volver a poner el turno del mismo día lo reemplaza y un descanso se guarda sin horas", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    okOf(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, ana, MON, "10:00", "18:00"));
    const rest = okOf<SetSlotResult>(await setSlot(a.client, br, ana, "2026-11-17", null, null, true));
    expect(rest.slot).toMatchObject({ starts_at: null, ends_at: null, is_rest: true });
    expect(await slotsOf(br)).toEqual([
      { staff_id: ana, work_date: MON, starts_at: "10:00:00", ends_at: "18:00:00", is_rest: false },
      { staff_id: ana, work_date: "2026-11-17", starts_at: null, ends_at: null, is_rest: true },
    ]);
  });

  it("un turno 22:00–06:00 se guarda", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const res = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "22:00", "06:00"));
    expect(res.slot).toMatchObject({ starts_at: "22:00", ends_at: "06:00", is_rest: false });
  });

  it("horas nulas sin descanso borran el turno", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const set = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    const del = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, null, null));
    expect(del).toEqual({ week_id: set.week_id, week_start: MON, slot: null });
    expect(await slotsOf(br)).toEqual([]);
    // Sin turno que borrar tampoco falla.
    expect(okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, "2027-01-04", null, null)).slot).toBeNull();
  });

  it("descanso con horas o inicio igual a fin: invalid", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    expectError(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00", true), "invalid");
    expectError(await setSlot(mgr.client, br, ana, MON, "09:00", "09:00"), "invalid");
    // Una sola hora, segundos o descanso nulo tampoco.
    expectError(await setSlot(mgr.client, br, ana, MON, "09:00", null), "invalid");
    expectError(await setSlot(mgr.client, br, ana, MON, "09:00:30", "17:00"), "invalid");
    expectError(
      await mgr.client.rpc("schedule_set_slot", {
        p_org: br.orgId, p_branch: br.branchId, p_staff: ana, p_work_date: MON,
        p_starts_at: "09:00", p_ends_at: "17:00", p_is_rest: null,
      }),
      "invalid",
    );
    expect(await slotsOf(br)).toEqual([]);
    expect(await weeksOf(br)).toEqual([]);
  });

  it("persona inactiva: invalid; de otra sucursal: not_found", async () => {
    const br = await freshBranch();
    const other = await freshBranch();
    const ina = await seedStaff(br, { name: "Inés", pin: nextPin() });
    await pg.query("update public.staff_members set active = false where id = $1", [ina]);
    expectError(await setSlot(mgr.client, br, ina, MON, "09:00", "17:00"), "invalid");
    const lejos = await seedStaff(other, { name: "Leo", pin: nextPin() });
    expectError(await setSlot(mgr.client, br, lejos, MON, "09:00", "17:00"), "not_found");
    expectError(await setSlot(mgr.client, br, randomUUID(), MON, "09:00", "17:00"), "not_found");
  });

  it("el turno de una persona inactiva se puede borrar, pero no poner ni cambiar", async () => {
    const br = await freshBranch();
    const beto = await seedStaff(br, { name: "Beto", pin: nextPin() });
    const set = okOf<SetSlotResult>(await setSlot(mgr.client, br, beto, MON, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, beto, "2026-11-17", "09:00", "17:00"));
    await pg.query("update public.staff_members set active = false where id = $1", [beto]);
    expectError(await setSlot(mgr.client, br, beto, MON, "10:00", "18:00"), "invalid");
    expectError(await setSlot(mgr.client, br, beto, "2026-11-18", null, null, true), "invalid");
    const del = okOf<SetSlotResult>(await setSlot(mgr.client, br, beto, MON, null, null));
    expect(del).toEqual({ week_id: set.week_id, week_start: MON, slot: null });
    expect((await slotsOf(br)).map((s) => s.work_date)).toEqual(["2026-11-17"]);
    // Sin semana ni turno que borrar tampoco falla.
    expect(okOf<SetSlotResult>(await setSlot(mgr.client, br, beto, "2027-01-04", null, null)).slot).toBeNull();
  });

  it("dar de baja quita los turnos que aún no empiezan: el resumen no cuenta faltas falsas", async () => {
    const br = await freshBranch();
    const beto = await seedStaff(br, { name: "Beto", pin: nextPin() });
    const nowIso = new Date().toISOString();
    const today = localDate(nowIso, TZ);
    // Turno ya empezado (hace 2 h) y uno pasado sin checadas (falta real).
    const startedIso = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 2 * 3_600_000).toISOString();
    const started = localDate(startedIso, TZ);
    okOf(await setSlot(mgr.client, br, beto, started, localTime(startedIso, TZ), localTime(new Date(Date.parse(startedIso) + 8 * 3_600_000).toISOString(), TZ)));
    okOf(await setSlot(mgr.client, br, beto, addDays(today, -3), "09:00", "17:00"));
    // Turnos que aún no empiezan: en dos días y un descanso en tres.
    okOf(await setSlot(mgr.client, br, beto, addDays(today, 2), "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, beto, addDays(today, 3), null, null, true));
    await entryAt(br, beto, "in", hoursAgo(1.5));
    // Carla: su turno empieza más tarde (dentro de 2 h); también se quita al darla de baja.
    const carla = await seedStaff(br, { name: "Carla", pin: nextPin() });
    const laterIso = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 2 * 3_600_000).toISOString();
    okOf(await setSlot(mgr.client, br, carla, localDate(laterIso, TZ), localTime(laterIso, TZ), localTime(new Date(Date.parse(laterIso) + 3_600_000).toISOString(), TZ)));

    for (const staff of [beto, carla]) {
      const off = await a.client.rpc("staff_set_active", { p_org: br.orgId, p_branch: br.branchId, p_staff: staff, p_active: false });
      expect(off.error, off.error?.message).toBeNull();
    }
    expect((await slotsOf(br)).map((s) => [s.staff_id, s.work_date])).toEqual([
      [beto, addDays(today, -3)],
      [beto, started],
    ]);

    // Cuatro días después: solo la falta real del día −3.
    const data = okOf<Between>(await between(mgr.client, br, addDays(today, -3), addDays(today, 3)));
    const days = computeAttendance(
      data.entries as unknown as ClockEntry[],
      data.slots as unknown as ScheduleSlot[],
      data.settings as unknown as AttendanceSettings,
      TZ,
      { from: addDays(today, -3), to: addDays(today, 3) },
      new Date(Date.now() + 4 * 86_400_000),
    );
    expect(days.filter((d) => d.status === "absent").map((d) => d.date)).toEqual([addDays(today, -3)]);
    // Reactivar no devuelve los turnos quitados.
    okOf(await a.client.rpc("staff_set_active", { p_org: br.orgId, p_branch: br.branchId, p_staff: beto, p_active: true }));
    expect(await slotsOf(br)).toHaveLength(2);
  });

  it("con semanas ya creadas, cambiar week_starts_on es conflict y ningún día queda sin poder asignarse", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    okOf(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    // Las semanas ya creadas empiezan en lunes: pasar a domingo dejaría días sin semana posible.
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, week_starts_on: 7 }), "conflict");
    const { rows } = await pg.query("select count(*)::int as n from public.attendance_settings where branch_id = $1", [br.branchId]);
    expect(rows[0].n).toBe(0);
    // Sin cambiar el inicio de semana, las demás reglas sí se guardan.
    okOf(await setSettings(mgr.client, br, { ...DEFAULTS, late_tolerance_min: 5 }));
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, late_tolerance_min: 5, week_starts_on: 2 }), "conflict");
    // Todos los días alrededor siguen recibiendo turnos en semanas de lunes.
    for (const [day, week] of [
      ["2026-11-15", "2026-11-09"],
      ["2026-11-22", MON],
      ["2026-11-23", "2026-11-23"],
      ["2026-11-28", "2026-11-23"],
    ]) {
      expect(okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, day, "09:00", "17:00")).week_start, day).toBe(week);
    }
    // En una sucursal sin semanas el inicio de semana sí cambia.
    const empty = await freshBranch();
    okOf(await setSettings(mgr.client, empty, { ...DEFAULTS, week_starts_on: 7 }));
  });

  it("cajero sin schedule.manage: forbidden", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    expectError(await setSlot(cashier.client, br, ana, MON, "09:00", "17:00"), "forbidden", "42501");
    expectError(await copyWeek(cashier.client, br, MON, "2026-11-23"), "forbidden", "42501");
    expectError(await setSettings(cashier.client, br, DEFAULTS), "forbidden", "42501");
    expect(await slotsOf(br)).toEqual([]);
  });

  it("otro negocio: forbidden (sucursal ajena o negocio ajeno)", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const foreign = { orgId: a.orgId, branchId: b.branchId };
    expectError(await setSlot(mgr.client, foreign, ana, MON, "09:00", "17:00"), "forbidden", "42501");
    expectError(await setSlot(b.client, br, ana, MON, "09:00", "17:00"), "forbidden", "42501");
    expectError(await between(b.client, br, MON, MON), "forbidden", "42501");
    expectError(await present(b.client, br), "forbidden", "42501");
    expectError(await between(mgr.client, foreign, MON, MON), "forbidden", "42501");
    expectError(await present(mgr.client, foreign), "forbidden", "42501");
  });
});

describe("schedule_copy_week", () => {
  it("copiar la semana anterior copia 5 turnos y omite a la persona inactiva; destino con turnos: conflict; origen inexistente: not_found", async () => {
    const br = await freshBranch();
    const people: string[] = [];
    for (const name of ["Ana", "Beto", "Carla"]) people.push(await seedStaff(br, { name, pin: nextPin() }));
    const ina = await seedStaff(br, { name: "Inés", pin: nextPin() });
    const [ana, beto, carla] = people;
    okOf(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, ana, "2026-11-17", "22:00", "06:00"));
    okOf(await setSlot(mgr.client, br, beto, "2026-11-18", "10:00", "18:00"));
    okOf(await setSlot(mgr.client, br, beto, "2026-11-19", null, null, true));
    okOf(await setSlot(mgr.client, br, carla, "2026-11-22", "08:00", "14:00"));
    okOf(await setSlot(mgr.client, br, ina, "2026-11-20", "09:00", "17:00"));
    await pg.query("update public.staff_members set active = false where id = $1", [ina]);

    const res = okOf<{ week_id: string; copied: number }>(await copyWeek(mgr.client, br, MON, "2026-11-23"));
    expect(res.copied).toBe(5);
    const target = (await slotsOf(br)).filter((s) => s.work_date >= "2026-11-23");
    expect(target).toEqual(
      [
        { staff_id: ana, work_date: "2026-11-23", starts_at: "09:00:00", ends_at: "17:00:00", is_rest: false },
        { staff_id: ana, work_date: "2026-11-24", starts_at: "22:00:00", ends_at: "06:00:00", is_rest: false },
        { staff_id: beto, work_date: "2026-11-25", starts_at: "10:00:00", ends_at: "18:00:00", is_rest: false },
        { staff_id: beto, work_date: "2026-11-26", starts_at: null, ends_at: null, is_rest: true },
        { staff_id: carla, work_date: "2026-11-29", starts_at: "08:00:00", ends_at: "14:00:00", is_rest: false },
      ],
    );
    expect((await weeksOf(br)).map((w) => w.week_start)).toEqual([MON, "2026-11-23"]);
    expect((await weeksOf(br))[1].id).toBe(res.week_id);

    expectError(await copyWeek(mgr.client, br, MON, "2026-11-23"), "conflict");
    expectError(await copyWeek(mgr.client, br, "2026-11-09", "2026-11-30"), "not_found");
    // Varias semanas adelante (múltiplo de 7) sí.
    expect(okOf<{ copied: number }>(await copyWeek(mgr.client, br, MON, "2026-12-14")).copied).toBe(5);
  });

  it("diferencia cero o no múltiplo de 7: invalid; destino encimado con otra semana: conflict", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    okOf(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, ana, "2026-11-25", "09:00", "17:00"));
    expectError(await copyWeek(mgr.client, br, MON, MON), "invalid");
    expectError(await copyWeek(mgr.client, br, MON, "2026-11-26"), "invalid");
    expectError(await copyWeek(mgr.client, br, MON, null as unknown as string), "invalid");
    // Con la semana destino creada pero vacía, la copia entra.
    okOf(await setSlot(mgr.client, br, ana, "2026-11-25", null, null));
    expect(okOf<{ copied: number }>(await copyWeek(mgr.client, br, MON, "2026-11-23")).copied).toBe(1);
  });
});

describe("set_attendance_settings", () => {
  it("guarda las siete reglas y devuelve la fila", async () => {
    const br = await freshBranch();
    const next = { ...DEFAULTS, late_tolerance_min: 5, overtime_outside_shift: true, week_starts_on: 7 };
    const row = okOf<Record<string, unknown>>(await setSettings(mgr.client, br, next));
    expect(row).toMatchObject({ ...next, org_id: br.orgId, branch_id: br.branchId, updated_by: mgr.membershipId });
    const again = okOf<Record<string, unknown>>(await setSettings(a.client, br, { ...next, late_tolerance_min: 0 }));
    expect(again).toMatchObject({ late_tolerance_min: 0, updated_by: a.membershipId });
    const { rows } = await pg.query("select count(*)::int as n from public.attendance_settings where branch_id = $1", [br.branchId]);
    expect(rows[0].n).toBe(1);
  });

  it("set_attendance_settings con tolerancia 121 o una llave de más: invalid", async () => {
    const br = await freshBranch();
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, late_tolerance_min: 121 }), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, extra: 1 }), "invalid");
    const missing: Record<string, unknown> = { ...DEFAULTS };
    delete missing.stale_open_hours;
    expectError(await setSettings(mgr.client, br, missing), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, daily_hours_limit: 8.5 }), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, week_starts_on: "1" }), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, week_starts_on: 0 }), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, overtime_outside_shift: "no" }), "invalid");
    expectError(await setSettings(mgr.client, br, { ...DEFAULTS, stale_open_hours: null }), "invalid");
    expectError(await setSettings(mgr.client, br, [1, 2] as unknown as Record<string, unknown>), "invalid");
    const { rows } = await pg.query("select count(*)::int as n from public.attendance_settings where branch_id = $1", [br.branchId]);
    expect(rows[0].n).toBe(0);
  });
});

type Between = {
  timezone: string;
  settings: Record<string, unknown>;
  staff: Record<string, unknown>[];
  entries: Record<string, unknown>[];
  slots: Record<string, unknown>[];
};

describe("attendance_between", () => {
  it("attendance_between devuelve horario, reglas por omisión sin fila, correcciones con nombres y nada de clock_pin_hash", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const ina = await seedStaff(br, { name: "Inés", pin: nextPin() });
    await pg.query("update public.staff_members set active = false, role_title = 'Cocinera' where id = $1", [ina]);
    const today = localDate(new Date().toISOString(), TZ);
    okOf(await setSlot(mgr.client, br, ana, today, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, ana, addDays(today, 1), null, null, true));
    // Fuera del rango ampliado de horario (más de un día después).
    okOf(await setSlot(mgr.client, br, ana, addDays(today, 5), "09:00", "17:00"));

    const inId = await entryAt(br, ana, "in", hoursAgo(3));
    const old = await entryAt(br, ana, "in", hoursAgo(24 * 10));
    const corrId = (
      await pg.query<{ id: string }>(
        `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source,
                                          corrects_entry_id, reason, corrected_by, authorized_by, request_id)
         values ($1, $2, $3, 'in', $4, 'none', 'correction', $5, 'Hora real', $6, $7, $8) returning id`,
        [br.orgId, br.branchId, ana, hoursAgo(4), inId, mgr.membershipId, a.membershipId, randomUUID()],
      )
    ).rows[0].id;

    const res = okOf<Between>(await between(mgr.client, br, addDays(today, -1), today));
    expect(res.timezone).toBe(TZ);
    expect(res.settings).toEqual(DEFAULTS);
    expect(res.staff).toEqual(
      expect.arrayContaining([
        { id: ana, name: "Ana", role_title: null, active: true, membership_id: null },
        { id: ina, name: "Inés", role_title: "Cocinera", active: false, membership_id: null },
      ]),
    );
    expect(res.staff).toHaveLength(2);
    expect(JSON.stringify(res)).not.toContain("clock_pin_hash");
    const ids = res.entries.map((e) => e.id);
    expect(ids).toContain(inId);
    expect(ids).toContain(corrId);
    expect(ids).not.toContain(old);
    const corr = res.entries.find((e) => e.id === corrId)!;
    expect(corr).toMatchObject({
      staff_id: ana,
      kind: "in",
      source: "correction",
      corrects_entry_id: inId,
      photo_status: "none",
      has_photo: false,
      reason: "Hora real",
      corrected_by_name: "manager de prueba",
      authorized_by_name: expect.stringContaining("Dueño de"),
    });
    expect(Object.keys(corr).sort()).toEqual(
      [
        "authorized_by_name", "corrected_by_name", "corrects_entry_id", "has_photo", "id", "kind",
        "occurred_at", "photo_status", "reason", "recorded_at", "source", "staff_id",
      ].sort(),
    );
    const orig = res.entries.find((e) => e.id === inId)!;
    expect(orig).toMatchObject({ source: "pin", corrected_by_name: null, authorized_by_name: null, reason: null });
    expect(res.slots).toEqual([
      { staff_id: ana, work_date: today, starts_at: "09:00", ends_at: "17:00", is_rest: false },
      { staff_id: ana, work_date: addDays(today, 1), starts_at: null, ends_at: null, is_rest: true },
    ]);
  });

  it("con reglas guardadas las devuelve", async () => {
    const br = await freshBranch();
    okOf(await setSettings(mgr.client, br, { ...DEFAULTS, late_tolerance_min: 3 }));
    const res = okOf<Between>(await between(mgr.client, br, MON, MON));
    expect(res.settings).toEqual({ ...DEFAULTS, late_tolerance_min: 3 });
    expect(res).toMatchObject({ staff: [], entries: [], slots: [] });
  });

  it("rango de 62 días: invalid", async () => {
    const br = await freshBranch();
    expectError(await between(mgr.client, br, "2026-01-01", addDays("2026-01-01", 62)), "invalid");
    expectError(await between(mgr.client, br, "2026-01-02", "2026-01-01"), "invalid");
    expectError(await between(mgr.client, br, "2026-01-02", null as unknown as string), "invalid");
    okOf(await between(mgr.client, br, "2026-01-01", addDays("2026-01-01", 61)));
  });
});

type Present = {
  timezone: string;
  late_tolerance_min: number;
  rows: {
    staff_id: string;
    name: string;
    role_title: string | null;
    entry_id: string;
    in_at: string;
    starts_at: string | null;
    work_date: string | null;
    shift_start: string | null;
    inactive: boolean;
  }[];
};

describe("list_present", () => {
  it("list_present muestra a Ana tras su entrada y no tras su salida ni tras 17 h sin salir", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const beto = await seedStaff(br, { name: "Beto", pin: nextPin() });
    const carla = await seedStaff(br, { name: "Carla", pin: nextPin() });
    const inAt = hoursAgo(2);
    // Turno que empieza 10 min antes de la entrada (la entrada cae en su ventana).
    const startIso = new Date(Math.floor(Date.parse(inAt) / 60_000) * 60_000 - 10 * 60_000).toISOString();
    const startHm = localTime(startIso, TZ);
    okOf(await setSlot(mgr.client, br, ana, localDate(startIso, TZ), startHm, localTime(new Date(Date.parse(startIso) + 8 * 3_600_000).toISOString(), TZ)));
    const anaIn = await entryAt(br, ana, "in", inAt);
    await entryAt(br, beto, "in", hoursAgo(17));
    const carlaIn = await entryAt(br, carla, "in", hoursAgo(15));

    let res = okOf<Present>(await present(mgr.client, br));
    expect(res.timezone).toBe(TZ);
    expect(res.late_tolerance_min).toBe(10);
    expect(res.rows.map((r) => r.staff_id)).toEqual([carla, ana]);
    expect(res.rows[1]).toMatchObject({ staff_id: ana, name: "Ana", role_title: null, entry_id: anaIn, starts_at: startHm, work_date: localDate(startIso, TZ), inactive: false });
    expect(Date.parse(res.rows[1].in_at)).toBe(Date.parse(inAt));
    expect(res.rows[0]).toMatchObject({ entry_id: carlaIn, starts_at: null, work_date: null, shift_start: null, inactive: false });

    await entryAt(br, ana, "out", hoursAgo(1));
    res = okOf<Present>(await present(mgr.client, br));
    expect(res.rows.map((r) => r.staff_id)).toEqual([carla]);
  });

  it("una corrección cuenta: anular la entrada saca a la persona; una inactiva que sigue dentro aparece marcada", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const ina = await seedStaff(br, { name: "Inés", pin: nextPin() });
    const anaIn = await entryAt(br, ana, "in", hoursAgo(2.1));
    const inaIn = await entryAt(br, ina, "in", hoursAgo(2));
    await pg.query("update public.staff_members set active = false where id = $1", [ina]);
    // Inés se dio de baja estando dentro: el gerente la ve para cerrar su entrada.
    const before = okOf<Present>(await present(mgr.client, br)).rows;
    expect(before.map((r) => [r.staff_id, r.inactive])).toEqual([[ana, false], [ina, true]]);
    expect(before[1]).toMatchObject({ entry_id: inaIn, name: "Inés" });
    await pg.query(
      `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source,
                                        corrects_entry_id, reason, corrected_by, authorized_by, request_id)
       values ($1, $2, $3, 'void', $4, 'none', 'correction', $5, 'Toque erróneo', $6, $6, $7)`,
      [br.orgId, br.branchId, ana, hoursAgo(2), anaIn, a.membershipId, randomUUID()],
    );
    expect(okOf<Present>(await present(mgr.client, br)).rows.map((r) => r.staff_id)).toEqual([ina]);
    // Con su salida (corrección) ya no aparece.
    await pg.query(
      `insert into public.time_entries (org_id, branch_id, staff_id, kind, occurred_at, photo_status, source,
                                        reason, corrected_by, authorized_by, request_id)
       values ($1, $2, $3, 'out', $4, 'none', 'correction', 'Salida olvidada', $5, $5, $6)`,
      [br.orgId, br.branchId, ina, hoursAgo(1), a.membershipId, randomUUID()],
    );
    expect(okOf<Present>(await present(mgr.client, br)).rows).toEqual([]);
  });

  it("el turno sale con la misma regla que computeAttendance: nocturno de ayer y el que empieza tras medianoche", async () => {
    const br = await freshBranch();
    // Margen de 48 h sin salida para poder fijar horas de días anteriores.
    okOf(await setSettings(mgr.client, br, { ...DEFAULTS, stale_open_hours: 48 }));
    const nora = await seedStaff(br, { name: "Nora", pin: nextPin() });
    const memo = await seedStaff(br, { name: "Memo", pin: nextPin() });
    const today = localDate(new Date().toISOString(), TZ);
    const d1 = addDays(today, -1);
    const d2 = addDays(today, -2);
    // Nora: turno del día −2 de 22:00 a 06:00; entra a las 00:20 del día −1 (140 min tarde).
    okOf(await setSlot(mgr.client, br, nora, d2, "22:00", "06:00"));
    okOf(await setSlot(mgr.client, br, nora, d1, "15:00", "23:00"));
    const noraAt = zonedToUtc(d1, "00:20", TZ).toISOString();
    await entryAt(br, nora, "in", noraAt);
    // Memo: turno de hoy de 00:10 a 08:00; entra a las 23:50 del día −1 (20 min antes).
    okOf(await setSlot(mgr.client, br, memo, d1, "09:00", "17:00"));
    okOf(await setSlot(mgr.client, br, memo, today, "00:10", "08:00"));
    const memoAt = zonedToUtc(d1, "23:50", TZ).toISOString();
    await entryAt(br, memo, "in", memoAt);

    const rows = okOf<Present>(await present(mgr.client, br)).rows;
    expect(rows.map((r) => r.staff_id)).toEqual([nora, memo]);
    expect(rows[0]).toMatchObject({ staff_id: nora, starts_at: "22:00", work_date: d2, inactive: false });
    expect(Date.parse(rows[0].shift_start!)).toBe(zonedToUtc(d2, "22:00", TZ).getTime());
    expect(rows[1]).toMatchObject({ staff_id: memo, starts_at: "00:10", work_date: today });
    expect(Date.parse(rows[1].shift_start!)).toBe(zonedToUtc(today, "00:10", TZ).getTime());

    // Lo mismo que diría computeAttendance con los datos de attendance_between.
    const data = okOf<Between>(await between(mgr.client, br, d2, today));
    const days = computeAttendance(
      data.entries as unknown as ClockEntry[],
      data.slots as unknown as ScheduleSlot[],
      data.settings as unknown as AttendanceSettings,
      TZ,
      { from: d2, to: today },
      new Date(),
    );
    for (const r of rows) {
      const day = days.find((d) => d.staffId === r.staff_id && d.pairs.some((p) => Date.parse(p.in) === Date.parse(r.in_at)));
      expect(day?.date, r.name).toBe(r.work_date);
    }
    expect(days.find((d) => d.staffId === nora && d.date === d2)?.lateMin).toBe(140);
  });

  it("mesero sin clock.view: forbidden en ambas lecturas", async () => {
    const br = await freshBranch();
    expectError(await present(waiter.client, br), "forbidden", "42501");
    expectError(await between(waiter.client, br, MON, MON), "forbidden", "42501");
    // El cajero tampoco tiene clock.view.
    expectError(await present(cashier.client, br), "forbidden", "42501");
  });
});

describe("tablas de horario: solo las funciones escriben", () => {
  it("nadie escribe directamente en las tablas de horario (42501)", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const set = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    for (const client of [a.client, mgr.client]) {
      const w = await client
        .from("shift_schedule_weeks")
        .insert({ org_id: br.orgId, branch_id: br.branchId, week_start: "2027-01-04" });
      expect(w.error?.code).toBe("42501");
      const s = await client.from("shift_schedule_slots").insert({
        org_id: br.orgId, branch_id: br.branchId, week_id: set.week_id, staff_id: ana,
        work_date: "2026-11-17", starts_at: "09:00", ends_at: "17:00", is_rest: false,
      });
      expect(s.error?.code).toBe("42501");
      const u = await client.from("shift_schedule_slots").update({ starts_at: "10:00" }).eq("week_id", set.week_id);
      expect(u.error?.code).toBe("42501");
      const d = await client.from("shift_schedule_slots").delete().eq("week_id", set.week_id);
      expect(d.error?.code).toBe("42501");
      const dw = await client.from("shift_schedule_weeks").delete().eq("id", set.week_id);
      expect(dw.error?.code).toBe("42501");
    }
    const anon = await anonClient().from("shift_schedule_slots").select("id");
    expect(anon.error?.code).toBe("42501");
    expect(await slotsOf(br)).toHaveLength(1);
  });

  it("cualquier miembro lee el horario de su negocio; otro negocio no ve nada", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const set = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    const mine = await waiter.client.from("shift_schedule_slots").select("id, week_id").eq("week_id", set.week_id);
    expect(mine.error).toBeNull();
    expect(mine.data).toHaveLength(1);
    const theirs = await b.client.from("shift_schedule_weeks").select("id").eq("id", set.week_id);
    expect(theirs.data).toEqual([]);
  });

  it("la guardia vale también para service_role: semana inmutable y no se borra; turno fuera de su semana no entra ni cambia de día", async () => {
    const br = await freshBranch();
    const ana = await seedStaff(br, { name: "Ana", pin: nextPin() });
    const set = okOf<SetSlotResult>(await setSlot(mgr.client, br, ana, MON, "09:00", "17:00"));
    const admin = adminClient();
    const up = await admin.from("shift_schedule_weeks").update({ week_start: "2026-11-23" }).eq("id", set.week_id!);
    expect(up.error?.message).toBe("conflict");
    const del = await admin.from("shift_schedule_weeks").delete().eq("id", set.week_id!);
    expect(del.error?.message).toBe("conflict");
    const outside = await admin.from("shift_schedule_slots").insert({
      org_id: br.orgId, branch_id: br.branchId, week_id: set.week_id, staff_id: ana,
      work_date: "2026-11-23", starts_at: "09:00", ends_at: "17:00", is_rest: false,
    });
    expect(outside.error?.message).toBe("invalid");
    const move = await admin.from("shift_schedule_slots").update({ work_date: "2026-11-17" }).eq("id", set.slot!.id);
    expect(move.error?.message).toBe("conflict");
    const same = await admin.from("shift_schedule_slots").insert({
      org_id: br.orgId, branch_id: br.branchId, week_id: set.week_id, staff_id: ana,
      work_date: "2026-11-17", starts_at: "09:00", ends_at: "09:00", is_rest: false,
    });
    expect(same.error?.code).toBe("23514");
    // Semana encimada aun con service_role.
    const overlap = await admin
      .from("shift_schedule_weeks")
      .insert({ org_id: br.orgId, branch_id: br.branchId, week_start: "2026-11-18" });
    expect(overlap.error?.message).toBe("conflict");
  });

  it("las funciones de sesión no las ejecuta anon", async () => {
    const br = await freshBranch();
    const res = await anonClient().rpc("list_present", { p_org: br.orgId, p_branch: br.branchId });
    expect(res.error).not.toBeNull();
  });

  it("los ayudantes internos no son ejecutables por anon ni authenticated", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const fn of [
        "_week_start_of(date, integer)",
        "_schedule_slot_json(public.shift_schedule_slots)",
        "_attendance_settings_json(public.attendance_settings)",
        "shift_schedule_weeks_guard()",
        "shift_schedule_slots_guard()",
      ]) {
        const { rows } = await pg.query<{ ok: boolean }>(
          "select has_function_privilege($1, $2, 'execute') as ok",
          [role, `public.${fn}`],
        );
        expect(rows[0].ok, `${role} ejecuta ${fn}`).toBe(false);
      }
    }
    const res = await a.client.rpc("_week_start_of", { p_date: MON, p_week_starts_on: 1 });
    expect(res.error).not.toBeNull();
  });
});
