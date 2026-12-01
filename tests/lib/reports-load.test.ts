import { describe, expect, it } from "vitest";
import { loadReports } from "@/app/reportes/load";
import { resolvePeriod } from "@/lib/reports/periods";
import type { ReportsCtx } from "@/lib/reports/service";

// La pantalla /reportes lee todas sus secciones con un solo reloj (`now`) por petición. Aquí se
// usa un cliente falso que anota cada llamada a `sales_report` y responde con la forma mínima.

const CUN = "America/Cancun"; // UTC−5 todo el año
const ORG = "5b0c1f0e-0000-4000-8000-000000000001";
const BRANCH = "5b0c1f0e-0000-4000-8000-000000000002";

type Call = { kind: string; from: string; to: string };

const summaryBody = {
  timezone: CUN,
  orders_count: 0,
  gross_cents: 0,
  promotions_cents: 0,
  manual_discount_cents: 0,
  rewards_cents: 0,
  rewards_count: 0,
  discount_cents: 0,
  sales_cents: 0,
  tax_cents: 0,
  tips_cents: 0,
  refunds_count: 0,
  refunds_cents: 0,
  refunds_tax_cents: 0,
  refunds_tips_cents: 0,
  net_sales_cents: 0,
  net_tax_cents: 0,
  net_tips_cents: 0,
  average_ticket_cents: 0,
  cancelled_count: 0,
  by_kind: { dine_in: { orders_count: 0, sales_cents: 0 }, takeout: { orders_count: 0, sales_cents: 0 } },
};

function fakeCtx(calls: Call[], bodies: Record<string, unknown> = {}): ReportsCtx {
  const db = {
    rpc: async (_fn: string, args: Record<string, string>) => {
      calls.push({ kind: args.p_kind, from: args.p_from, to: args.p_to });
      if (args.p_kind in bodies) return { data: bodies[args.p_kind], error: null };
      return { data: args.p_kind === "summary" ? summaryBody : { rows: [] }, error: null };
    },
  };
  return { db, orgId: ORG, branchId: BRANCH } as unknown as ReportsCtx;
}

describe("loadReports: canjes (0059)", () => {
  const staffRow = {
    membership_id: "5b0c1f0e-0000-4000-8000-0000000000c1",
    display_name: "Caja",
    role: "cashier",
    opened_count: 0,
    opened_sales_cents: 0,
    closed_count: 0,
    closed_sales_cents: 0,
    closed_tips_cents: 0,
    rewards_count: 2,
    rewards_cents: 10500,
  };
  const period = resolvePeriod("week", "2026-11-05", CUN);
  const now = new Date("2026-11-18T20:30:00.000Z");

  it("mapea rewards_cents / rewards_count del resumen y de cada empleado", async () => {
    const summary = { ...summaryBody, rewards_cents: 10500, rewards_count: 2 };
    const data = await loadReports(fakeCtx([], { summary, staff: { rows: [staffRow] } }), period, now);
    expect(data.summary.ok && data.summary.data).toMatchObject({ rewardsCents: 10500, rewardsCount: 2 });
    expect(data.staff.ok && data.staff.data).toEqual([
      {
        membershipId: staffRow.membership_id,
        displayName: "Caja",
        role: "cashier",
        openedCount: 0,
        openedSalesCents: 0,
        closedCount: 0,
        closedSalesCents: 0,
        closedTipsCents: 0,
        rewardsCount: 2,
        rewardsCents: 10500,
      },
    ]);
  });

  it("sin las llaves de canjes la respuesta no tiene la forma esperada: esa sección no carga", async () => {
    const { rewards_cents: _c, rewards_count: _n, ...old } = summaryBody;
    void _c;
    void _n;
    const { rewards_count: _r, ...oldStaff } = staffRow;
    void _r;
    const data = await loadReports(fakeCtx([], { summary: old, staff: { rows: [oldStaff] } }), period, now);
    expect(data.summary).toEqual({ ok: false, error: "failed" });
    expect(data.staff).toEqual({ ok: false, error: "failed" });
  });
});

describe("loadReports: comparación del periodo en curso", () => {
  it("semana en curso: el anterior es el MISMO tramo (no la semana completa)", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("week", "2026-11-18", CUN); // lun 16 – dom 22 nov
    // Miércoles 18 a las 15:30 local = 20:30 UTC: van 2 días 15.5 h de la semana.
    const now = new Date("2026-11-18T20:30:00.000Z");
    const data = await loadReports(fakeCtx(calls), period, now);
    expect(data.partial).toBe(true);
    const prev = calls.filter((c) => c.kind === "summary" && c.from === period.previous.from.toISOString());
    expect(prev).toHaveLength(1);
    expect(prev[0].to).toBe("2026-11-11T20:30:00.000Z"); // miércoles 11 a las 15:30 local
  });

  it("mes en curso: los mismos días y horas del mes anterior", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("month", "2026-11-18", CUN);
    const now = new Date("2026-11-18T20:30:00.000Z");
    const data = await loadReports(fakeCtx(calls), period, now);
    expect(data.partial).toBe(true);
    const prev = calls.find((c) => c.kind === "summary" && c.from === period.previous.from.toISOString())!;
    expect(prev.to).toBe("2026-10-18T20:30:00.000Z");
  });

  it("periodo ya terminado: contra el anterior completo", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("week", "2026-11-05", CUN);
    const data = await loadReports(fakeCtx(calls), period, new Date("2026-11-18T20:30:00.000Z"));
    expect(data.partial).toBe(false);
    const prev = calls.find((c) => c.kind === "summary" && c.from === period.previous.from.toISOString())!;
    expect(prev.to).toBe(period.previous.to.toISOString());
  });

  it("un solo `to` = min(fin del periodo, ahora) en TODAS las lecturas del periodo actual", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("week", "2026-11-18", CUN);
    const now = new Date("2026-11-18T20:30:00.000Z");
    await loadReports(fakeCtx(calls), period, now);
    const current = calls.filter((c) => c.from === period.from.toISOString());
    expect(current.map((c) => c.kind).sort()).toEqual(
      ["categories", "daily", "methods", "products", "shifts", "staff", "summary"].sort(),
    );
    expect(new Set(current.map((c) => c.to))).toEqual(new Set([now.toISOString()]));
  });

  it("periodo terminado: todas las lecturas hasta el fin del periodo", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("week", "2026-11-05", CUN);
    await loadReports(fakeCtx(calls), period, new Date("2026-11-18T20:30:00.000Z"));
    const current = calls.filter((c) => c.from === period.from.toISOString());
    expect(new Set(current.map((c) => c.to))).toEqual(new Set([period.to.toISOString()]));
  });

  it("el tramo anterior nunca pasa del fin del periodo anterior (mes largo contra mes corto)", async () => {
    const calls: Call[] = [];
    const period = resolvePeriod("month", "2026-03-31", CUN); // marzo; anterior febrero (28 días)
    const now = new Date("2026-03-31T20:00:00.000Z");
    await loadReports(fakeCtx(calls), period, now);
    const prev = calls.find((c) => c.kind === "summary" && c.from === period.previous.from.toISOString())!;
    expect(prev.to).toBe(period.previous.to.toISOString());
  });
});
