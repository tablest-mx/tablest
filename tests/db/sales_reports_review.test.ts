import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { loadLocalEnv } from "./helpers/local-env";
import { adminClient, anonClient, cleanup, createOrgMember, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { setRolePermission } from "@/lib/auth/permissions";
import { unlockStaff } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import { reportOrgIdsFor, reportsCtxFrom } from "@/lib/reports/context";
import { handleExportRequest } from "@/lib/reports/export";
import { localMidnight, resolvePeriod } from "@/lib/reports/periods";

/**
 * Reportes de ventas, correcciones de la revisión: lo que se prueba contra la base real.
 */

const env = loadLocalEnv();
const admin = adminClient();
const SCL = "America/Santiago"; // 2026-09-06: la medianoche no existe (00:00 → 01:00)

let pg: Client;
let a: OrgWithOwner;
const users: string[] = [];

beforeAll(async () => {
  pg = new Client({ connectionString: env.dbUrl });
  await pg.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Revisión reportes ${run}`);
  users.push(a.userId);
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(a ? [a.orgId] : [], users);
  } finally {
    await pg?.end();
  }
}, 60_000);

type J = Record<string, unknown>;
async function report(kind: string, from: Date, to: Date, branch = a.branchId): Promise<J> {
  const res = await a.client.rpc("sales_report", {
    p_org: a.orgId,
    p_branch: branch,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    p_kind: kind,
  });
  if (res.error) throw new Error(`sales_report ${kind}: ${res.error.message}`);
  return res.data as J;
}

let pinSeq = 7300;

/** Da `reports.view` a un rol saltándose el disparador (simula un dato viejo o forzado). */
async function forceGrant(orgId: string, role: string): Promise<void> {
  await pg.query("begin");
  try {
    await pg.query("set local session_replication_role = replica");
    await pg.query(
      "insert into public.role_permissions (org_id, role, permission_key) values ($1, $2, 'reports.view') on conflict do nothing",
      [orgId, role],
    );
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

async function pinEmployee(org: OrgWithOwner, role: "cashier" | "waiter" | "cook"): Promise<SupabaseClient> {
  const pin = String(pinSeq++);
  const res = await createStaff(org.client, admin, { orgId: org.orgId, role, displayName: `Rep ${pin}`, pin });
  if (!res.ok) throw new Error(`alta: ${res.error}`);
  const { data } = await admin.from("memberships").select("user_id").eq("id", res.membershipId).single<{ user_id: string }>();
  if (data) users.push(data.user_id);
  const s = anonClient();
  const u = await unlockStaff(admin, s, { orgId: org.orgId }, res.membershipId, pin);
  if (!u.ok) throw new Error(`PIN: ${u.reason}`);
  return s;
}

describe("reports.view: solo cuentas con correo (G6)", () => {
  const W = { from: new Date("2026-11-16T05:00:00Z"), to: new Date("2026-11-23T05:00:00Z") };

  it("el dueño no puede dar reports.view a cajero, mesero ni cocina (app y base)", async () => {
    for (const role of ["cashier", "waiter", "cook"] as const) {
      const r = await setRolePermission(a.client, admin, { orgId: a.orgId, role, permissionKey: "reports.view", enabled: true });
      expect(r).toEqual({ ok: false, error: "not_allowed" });
      const direct = await a.client
        .from("role_permissions")
        .insert({ org_id: a.orgId, role, permission_key: "reports.view" });
      expect(direct.error?.code).toBe("42501");
    }
    const { rows } = await pg.query(
      "select role from public.role_permissions where org_id = $1 and permission_key = 'reports.view' order by role",
      [a.orgId],
    );
    expect(rows.map((r) => r.role)).toEqual(["owner", "manager"]);
    // Al gerente sí se le puede quitar y volver a dar.
    expect(await setRolePermission(a.client, admin, { orgId: a.orgId, role: "manager", permissionKey: "reports.view", enabled: false })).toEqual({ ok: true });
    expect(await setRolePermission(a.client, admin, { orgId: a.orgId, role: "manager", permissionKey: "reports.view", enabled: true })).toEqual({ ok: true });
  });

  it("cajero con PIN y el permiso forzado: forbidden al llamar las funciones directo", async () => {
    const cashierPin = await pinEmployee(a, "cashier");
    await forceGrant(a.orgId, "cashier");
    try {
      const has = await cashierPin.rpc("has_permission", { p_org: a.orgId, p_key: "reports.view" });
      expect(has.data).toBe(true); // el permiso está, pero la cuenta es de empleado
      const rep = await cashierPin.rpc("sales_report", {
        p_org: a.orgId,
        p_branch: a.branchId,
        p_from: W.from.toISOString(),
        p_to: W.to.toISOString(),
        p_kind: "summary",
      });
      expect(rep.error?.code).toBe("42501");
      expect(rep.data).toBeNull();
      const page = await cashierPin.rpc("sales_orders_page", {
        p_org: a.orgId,
        p_branch: a.branchId,
        p_from: W.from.toISOString(),
        p_to: W.to.toISOString(),
        p_after_closed_at: null,
        p_after_id: null,
        p_limit: 10,
      });
      expect(page.error?.code).toBe("42501");
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'reports.view'", [a.orgId]);
    }
  });

  it("/reportes y /reportes/export usan el MISMO criterio (correo + has_permission)", async () => {
    const cashier = await createOrgMember(a.orgId, "cashier"); // cuenta con correo
    const manager = await createOrgMember(a.orgId, "manager");
    users.push(cashier.userId, manager.userId);
    const exportStatus = async (client: SupabaseClient) =>
      (
        await handleExportRequest(
          new URL(`http://localhost/reportes/export?kind=dias&org=${a.orgId}&branch=${a.branchId}&d=2026-11-18`),
          (org, br) => reportsCtxFrom(client, null, org, br),
        )
      ).status;

    // Sin permiso: ninguna de las dos.
    expect(await reportOrgIdsFor(cashier.client)).toEqual([]);
    expect(await exportStatus(cashier.client)).toBe(403);
    // Gerente: las dos.
    expect(await reportOrgIdsFor(manager.client)).toEqual([a.orgId]);
    expect(await exportStatus(manager.client)).toBe(200);
    // Cajero con correo y el permiso (forzado): las dos, igual.
    await forceGrant(a.orgId, "cashier");
    try {
      expect(await reportOrgIdsFor(cashier.client)).toEqual([a.orgId]);
      expect(await exportStatus(cashier.client)).toBe(200);
    } finally {
      await pg.query("delete from public.role_permissions where org_id = $1 and role = 'cashier' and permission_key = 'reports.view'", [a.orgId]);
    }
    // Cuenta de empleado con PIN: ninguna.
    const pinCook = await pinEmployee(a, "cook");
    expect(await reportOrgIdsFor(pinCook)).toEqual([]);
    // Sin caja vinculada la cuenta interna ni siquiera tiene contexto (401); con ella, 403.
    expect([401, 403]).toContain(await exportStatus(pinCook));
  });
});

describe("daily en una zona con cambio de horario a las 00:00 (G2)", () => {
  beforeAll(async () => {
    await pg.query("update public.branches set timezone = $1 where id = $2", [SCL, a.branchId]);
  });
  afterAll(async () => {
    await pg.query("update public.branches set timezone = 'America/Cancun' where id = $1", [a.branchId]);
  });

  it("el día del cambio da UN renglón (sin el 5 de sept colado)", async () => {
    const from = localMidnight("2026-09-06", SCL);
    const to = localMidnight("2026-09-07", SCL);
    const rows = (await report("daily", from, to)).rows as J[];
    expect(rows.map((r) => r.date)).toEqual(["2026-09-06"]);
  });

  it("la semana que contiene el cambio da sus 7 días y la siguiente también", async () => {
    for (const anchor of ["2026-09-06", "2026-09-07"]) {
      const p = resolvePeriod("week", anchor, SCL);
      const rows = (await report("daily", p.from, p.to)).rows as J[];
      expect(rows).toHaveLength(7);
      expect(rows[0].date).toBe(p.fromDate);
      expect(rows[6].date).toBe(p.toDate);
    }
  });
});
