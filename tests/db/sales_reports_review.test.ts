import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";
import { localMidnight, resolvePeriod } from "@/lib/reports/periods";

/**
 * Reportes de ventas, correcciones de la revisión: lo que se prueba contra la base real.
 */

const env = loadLocalEnv();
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
