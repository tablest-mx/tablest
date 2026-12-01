import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  buildExportFile,
  dailyCsv,
  EXPORT_KINDS,
  exportFilename,
  exportHref,
  exportWillTruncate,
  handleExportRequest,
  methodsCsv,
  MAX_EXPORT_ROWS,
  methodLabel,
  ordersCsv,
  parseExportParams,
  refundsCsv,
} from "@/lib/reports/export";
import { fail, ok, type OrderResult } from "@/lib/orders/errors";
import type { OrderSaleRow, ReportsCtx } from "@/lib/reports/service";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

const ORG = "5b0c1f0e-0000-4000-8000-000000000001";
const BRANCH = "5b0c1f0e-0000-4000-8000-0000000000b1";
const NOW = new Date("2026-11-18T18:00:00Z"); // 13:00 en Cancún
const q = (s: string) => new URLSearchParams(s);

describe("parseExportParams", () => {
  it("kind válido y valores por omisión", () => {
    expect(parseExportParams(q("kind=ordenes"))).toEqual({
      kind: "ordenes",
      period: "week",
      anchor: null,
      custom: undefined,
      lang: "es",
      org: null,
      branch: null,
    });
  });
  it("acepta los cinco tipos y nada más", () => {
    for (const kind of EXPORT_KINDS) expect(parseExportParams(q(`kind=${kind}`))?.kind).toBe(kind);
    for (const bad of ["", "summary", "ORDENES", "ordenes ", "__proto__", "dias,pagos"]) {
      expect(parseExportParams(q(`kind=${encodeURIComponent(bad)}`))).toBeNull();
    }
    expect(parseExportParams(q(""))).toBeNull();
  });
  it("periodo, fecha, idioma, negocio y sucursal: estrictos (nada se corrige en silencio)", () => {
    expect(parseExportParams(q("kind=dias&p=month&d=2026-11-05"))).toMatchObject({ period: "month", anchor: "2026-11-05" });
    expect(parseExportParams(q("kind=dias&p=year"))).toBeNull();
    expect(parseExportParams(q("kind=dias&d=2026-02-30"))).toBeNull();
    expect(parseExportParams(q("kind=dias&d=hoy"))).toBeNull();
    expect(parseExportParams(q("kind=dias&lang=fr"))).toBeNull();
    expect(parseExportParams(q("kind=dias&lang=en"))?.lang).toBe("en");
    expect(parseExportParams(q("kind=dias&org=nope"))).toBeNull();
    expect(parseExportParams(q(`kind=dias&org=${ORG.toUpperCase()}&branch=${BRANCH}`))).toMatchObject({ org: ORG, branch: BRANCH });
    expect(parseExportParams(q(`kind=dias&branch=${BRANCH}x`))).toBeNull();
  });
  it("rango libre: from y to reales, ordenados y de a lo más 366 días", () => {
    expect(parseExportParams(q("kind=pagos&p=custom&from=2026-11-01&to=2026-11-10"))?.custom).toEqual({
      from: "2026-11-01",
      to: "2026-11-10",
    });
    expect(parseExportParams(q("kind=pagos&p=custom"))).toBeNull();
    expect(parseExportParams(q("kind=pagos&p=custom&from=2026-11-10&to=2026-11-01"))).toBeNull();
    expect(parseExportParams(q("kind=pagos&p=custom&from=2026-11-01&to=2026-13-01"))).toBeNull();
    // 366 días exactos sí; 367, no.
    expect(parseExportParams(q("kind=pagos&p=custom&from=2025-11-18&to=2026-11-18"))).not.toBeNull();
    expect(parseExportParams(q("kind=pagos&p=custom&from=2025-11-17&to=2026-11-18"))).toBeNull();
    expect(parseExportParams(q("kind=pagos&p=custom&from=2020-01-01&to=2026-11-18"))).toBeNull();
  });
  it("acepta también un objeto de parámetros", () => {
    expect(parseExportParams({ kind: ["productos", "x"], p: "month" })).toMatchObject({ kind: "productos", period: "month" });
  });
});

describe("exportHref", () => {
  it("los botones llevan el mismo periodo que la pantalla y la ruta lo acepta de vuelta", () => {
    const week = exportHref("pagos", ORG, BRANCH, { kind: "week", anchor: "2026-11-05" }, "en");
    expect(week).toBe(`/reportes/export?kind=pagos&org=${ORG}&branch=${BRANCH}&p=week&d=2026-11-05&lang=en`);
    const custom = exportHref("dias", ORG, BRANCH, { kind: "custom", anchor: "2026-11-10", custom: { from: "2026-11-01", to: "2026-11-10" } }, "es");
    expect(parseExportParams(new URL(custom, "http://x").searchParams)).toMatchObject({
      kind: "dias",
      period: "custom",
      custom: { from: "2026-11-01", to: "2026-11-10" },
      org: ORG,
      branch: BRANCH,
    });
    for (const kind of EXPORT_KINDS) {
      expect(parseExportParams(new URL(exportHref(kind, ORG, BRANCH, { kind: "month", anchor: "2026-11-05" }, "es"), "http://x").searchParams)?.kind).toBe(kind);
    }
  });
});

describe("exportFilename", () => {
  it("ventas-<kind>-<desde>-<hasta>.csv", () => {
    expect(exportFilename("ordenes", "2026-11-02", "2026-11-08")).toBe("ventas-ordenes-2026-11-02-2026-11-08.csv");
    expect(exportFilename("reembolsos", "2026-11-01", "2026-11-30")).toBe("ventas-reembolsos-2026-11-01-2026-11-30.csv");
  });
});

const row = (n: number, extra: Partial<OrderSaleRow> = {}): OrderSaleRow => ({
  orderId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  folio: n,
  closedAt: `2026-11-04T19:00:0${n % 10}.123456Z`,
  closedAtLocal: "2026-11-04T14:00:00",
  kind: "dine_in",
  tableName: "Mesa 1",
  takeoutNumber: null,
  customerName: null,
  openedByName: "Ana",
  closedByName: "Luis",
  grossCents: 12000,
  promotionsCents: 2320,
  manualDiscountCents: 1044,
  rewardsCents: 0,
  discountCents: 3364,
  totalCents: 9396,
  taxCents: 1296,
  subtotalCents: 8100,
  tipCents: 500,
  cashCents: 4396,
  cardCents: 5000,
  transferCents: 0,
  paymentsCount: 2,
  refundsCount: 0,
  refundedCents: 0,
  refundedTipCents: 0,
  ...extra,
});

describe("CSV por tipo", () => {
  it("cuentas: encabezados en español, importes con 2 decimales, BOM y CRLF", () => {
    const csv = ordersCsv([row(1)], "es");
    const [head, line] = csv.split("\r\n");
    expect(csv.startsWith("﻿")).toBe(true);
    expect(head).toContain('"Folio"');
    expect(head).toContain('"Fecha y hora (local)"');
    expect(head).toContain('"Venta sin propina"');
    expect(line).toContain("93.96");
    expect(line).toContain("12.96");
    expect(line).toContain('"2026-11-04T14:00:00"');
    expect(line).toContain('"Mesa"');
    expect(line.split(",").length).toBe(head.split(",").length);
  });
  it("respeta el idioma activo", () => {
    expect(ordersCsv([row(1)], "en").split("\r\n")[0]).toContain('"Receipt no."');
    expect(ordersCsv([row(1)], "en").split("\r\n")[1]).toContain('"Dine-in"');
    expect(dailyCsv([], "en")).toContain('"Net sales"');
    expect(methodsCsv([], "es")).toContain('"Forma de pago"');
  });
  it("protege contra fórmulas en nombres de cliente y de mesa", () => {
    const csv = ordersCsv([row(1, { customerName: '=HYPERLINK("http://x")', tableName: "+SUMA(A1)" })], "es");
    expect(csv).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(csv).toContain(`"'+SUMA(A1)"`);
  });
  it("sin filas: solo el encabezado; con corte, el aviso es la PRIMERA línea (tras el BOM)", () => {
    expect(ordersCsv([], "es").split("\r\n")).toHaveLength(1);
    const cut = ordersCsv([row(1), row(2)], "es", true).split("\r\n");
    expect(cut).toHaveLength(4);
    expect(cut[0]).toBe('﻿"AVISO: el archivo se cortó en 2 cuentas; reduce el periodo para descargar todo."');
    expect(cut[1]).toContain('"Folio"');
    expect(ordersCsv([row(1)], "en", true).split("\r\n")[0]).toContain("NOTICE: the file was cut at 1 orders");
  });
  it("mesa y cliente que Excel volvería fecha van protegidos; importes y folio siguen siendo números", () => {
    const line = ordersCsv([row(1, { tableName: "1-2", customerName: "3/4", openedByName: " =x" })], "es").split("\r\n")[1];
    expect(line).toContain(`"'1-2"`);
    expect(line).toContain(`"'3/4"`);
    expect(line).toContain(`"' =x"`);
    expect(line.startsWith("1,")).toBe(true);
    expect(line).toContain(",93.96,");
  });
  it("¿se cortará la descarga de cuentas? (aviso en pantalla)", () => {
    expect(exportWillTruncate(MAX_EXPORT_ROWS)).toBe(false);
    expect(exportWillTruncate(MAX_EXPORT_ROWS + 1)).toBe(true);
    for (const m of [es, en]) expect(m.reportes.export.truncated).toContain("{count}");
    const src = readFileSync(path.resolve(__dirname, "../../src/app/reportes/_components/ExportLinks.tsx"), "utf8");
    expect(src).toContain("exportWillTruncate(");
  });
  it("forma de pago: el CSV usa el MISMO término que la pantalla ('Terminal' en es, 'Card' en en)", () => {
    for (const [lang, m] of [["es", es], ["en", en]] as const) {
      for (const method of ["cash", "card", "transfer"] as const) {
        expect(methodLabel(method, lang)).toBe(m.reportes.methods[method]);
      }
    }
    expect(methodLabel("card", "es")).toBe("Terminal");
    expect(methodLabel("card", "en")).toBe("Card");
    const head = ordersCsv([row(1)], "es").split("\r\n")[0];
    expect(head).toContain('"Pagado con terminal"');
    expect(head).not.toMatch(/tarjeta/i);
  });
  it("canjes: columna 'Recompensas' / 'Rewards' entre promociones y descuento manual", () => {
    for (const [lang, promo, rewards, manual] of [
      ["es", "Promociones", "Recompensas", "Descuento manual"],
      ["en", "Promotions", "Rewards", "Manual discount"],
    ] as const) {
      const [head, line] = ordersCsv([row(1, { promotionsCents: 7000, rewardsCents: 7000, manualDiscountCents: 1400 })], lang).split("\r\n");
      const cols = head.replace(/^﻿/, "").split(",");
      const at = cols.indexOf(`"${rewards}"`);
      expect(at, lang).toBeGreaterThan(0);
      expect(cols[at - 1], lang).toBe(`"${promo}"`);
      expect(cols[at + 1], lang).toBe(`"${manual}"`);
      expect(line.split(",")[at], lang).toBe("70.00");
      expect(line.split(",")[at + 1], lang).toBe("14.00");
    }
  });
  it("el CSV de cuentas lee rewards_cents de la base", async () => {
    const { ctx } = fakeCtx(1);
    const r = await buildExportFile(ctx, params("kind=ordenes&p=week&d=2026-11-05"), NOW);
    expect(r.ok).toBe(true);
    const [head, line] = r.ok ? r.data.csv.split("\r\n") : [];
    const at = head.replace(/^﻿/, "").split(",").indexOf('"Recompensas"');
    expect(at).toBeGreaterThan(0);
    expect(line.split(",")[at]).toBe("0.00");
  });
  it("reembolsos: importes y texto", () => {
    const csv = refundsCsv(
      [
        {
          refundId: "r",
          createdAt: "2026-11-06T17:00:00Z",
          createdAtLocal: "2026-11-06T12:00:00",
          orderId: "o",
          folio: 3,
          orderClosedAt: "2026-11-04T19:00:00Z",
          orderClosedAtLocal: "2026-11-04T14:00:00",
          method: "cash",
          amountCents: 1000,
          tipCents: 100,
          taxCents: 138,
          reason: "Cliente, inconforme",
          createdByName: "Ana",
          authorizedByName: null,
        },
      ],
      "es",
    );
    const line = csv.split("\r\n")[1];
    expect(line).toContain('"Efectivo",10.00,1.00,1.38,"Cliente, inconforme"');
    // El cobro original va en hora LOCAL, como la del reembolso (nada de UTC mezclado).
    expect(line.endsWith(',"2026-11-04T14:00:00"')).toBe(true);
    expect(csv.split("\r\n")[0]).toContain('"Cobro original (local)"');
    expect(csv).not.toContain("UTC");
  });
});

// ---------------------------------------------------------------- contexto simulado

type Page = { rows: OrderSaleRow[]; next: { closed_at: string; id: string } | null };
const dbRow = (r: OrderSaleRow) => ({
  order_id: r.orderId,
  folio: r.folio,
  closed_at: r.closedAt,
  closed_at_local: r.closedAtLocal,
  kind: r.kind,
  table_name: r.tableName,
  takeout_number: r.takeoutNumber,
  customer_name: r.customerName,
  opened_by_name: r.openedByName,
  closed_by_name: r.closedByName,
  gross_cents: r.grossCents,
  promotions_cents: r.promotionsCents,
  manual_discount_cents: r.manualDiscountCents,
  rewards_cents: r.rewardsCents,
  discount_cents: r.discountCents,
  total_cents: r.totalCents,
  tax_cents: r.taxCents,
  subtotal_cents: r.subtotalCents,
  tip_cents: r.tipCents,
  cash_cents: r.cashCents,
  card_cents: r.cardCents,
  transfer_cents: r.transferCents,
  payments_count: r.paymentsCount,
  refunds_count: r.refundsCount,
  refunded_cents: r.refundedCents,
  refunded_tip_cents: r.refundedTipCents,
});

/** `total` cuentas en la base; la función de página respeta `p_limit` y el cursor por folio. */
function fakeCtx(total: number, timezone: string | null = "America/Cancun") {
  const all = Array.from({ length: total }, (_, i) => row(i + 1));
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "sales_orders_page") {
      const limit = args.p_limit as number;
      const afterId = args.p_after_id as string | null;
      const start = afterId ? all.findIndex((r) => r.orderId === afterId) + 1 : 0;
      const rows = all.slice(start, start + limit);
      const last = rows[rows.length - 1];
      const page: Page = {
        rows: rows.map(dbRow) as unknown as OrderSaleRow[],
        next: rows.length === limit ? { closed_at: last.closedAt, id: last.orderId } : null,
      };
      return { data: page, error: null };
    }
    if (fn === "sales_report" && args.p_kind === "daily") {
      return { data: { rows: [{ date: "2026-11-04", orders_count: 2, sales_cents: 100, tax_cents: 13, discount_cents: 0, tips_cents: 5, refunds_cents: 0, refunds_tax_cents: 0, refunds_tips_cents: 0, net_sales_cents: 100, net_tax_cents: 13 }] }, error: null };
    }
    return { data: null, error: { code: "P0001", message: "invalid" } };
  });
  const branches = {
    select: () => branches,
    eq: () => branches,
    maybeSingle: async () => ({ data: timezone ? { timezone } : null, error: null }),
  };
  const db = { rpc, from: vi.fn(() => branches) };
  const ctx = { db, orgId: ORG, branchId: BRANCH } as unknown as ReportsCtx;
  return { ctx, rpc };
}

const params = (s: string) => parseExportParams(q(s))!;

describe("buildExportFile", () => {
  it("pagina las cuentas hasta el final y arma el nombre con el periodo de la sucursal", async () => {
    const { ctx, rpc } = fakeCtx(2500);
    const r = await buildExportFile(ctx, params("kind=ordenes&p=week&d=2026-11-05"), NOW);
    expect(r.ok && r.data.filename).toBe("ventas-ordenes-2026-11-02-2026-11-08.csv");
    expect(r.ok && r.data.truncated).toBe(false);
    expect(r.ok && r.data.csv.split("\r\n")).toHaveLength(2501);
    expect(rpc.mock.calls.filter((c) => c[0] === "sales_orders_page")).toHaveLength(3);
    // El rango pedido son las medianoches locales de Cancún (UTC−5).
    const first = rpc.mock.calls[0][1] as Record<string, string>;
    expect(first.p_from).toBe("2026-11-02T05:00:00.000Z");
    expect(first.p_to).toBe("2026-11-09T05:00:00.000Z");
  });
  it("periodo en curso: todas las páginas se leen hasta el mismo instante (ahora), no hasta el fin", async () => {
    const { ctx, rpc } = fakeCtx(2500);
    const r = await buildExportFile(ctx, params("kind=ordenes&p=week&d=2026-11-18"), NOW);
    expect(r.ok && r.data.filename).toBe("ventas-ordenes-2026-11-16-2026-11-22.csv");
    const tos = rpc.mock.calls.map((c) => (c[1] as Record<string, string>).p_to);
    expect(tos.length).toBe(3);
    expect(new Set(tos)).toEqual(new Set([NOW.toISOString()]));
  });
  it("sin `d`, el periodo es el de hoy en la zona de la sucursal", async () => {
    const { ctx } = fakeCtx(1);
    const r = await buildExportFile(ctx, params("kind=dias&p=month"), NOW);
    expect(r.ok && r.data.filename).toBe("ventas-dias-2026-11-01-2026-11-30.csv");
  });
  it("corta en el tope de filas y avisa", async () => {
    const { ctx } = fakeCtx(7);
    const r = await buildExportFile(ctx, params("kind=ordenes&d=2026-11-05"), NOW, 5);
    expect(r.ok && r.data.truncated).toBe(true);
    expect(r.ok && r.data.csv.split("\r\n")).toHaveLength(1 + 5 + 1);
    expect(r.ok && r.data.csv).toContain("AVISO");
  });
  it("exactamente el tope: no se corta", async () => {
    const { ctx } = fakeCtx(5);
    const r = await buildExportFile(ctx, params("kind=ordenes&d=2026-11-05"), NOW, 5);
    expect(r.ok && r.data.truncated).toBe(false);
    expect(r.ok && r.data.csv.split("\r\n")).toHaveLength(6);
  });
  it("el tope por omisión es de 50,000", () => {
    expect(MAX_EXPORT_ROWS).toBe(50_000);
  });
  it("días: una lectura del reporte diario", async () => {
    const { ctx } = fakeCtx(0);
    const r = await buildExportFile(ctx, params("kind=dias&p=custom&from=2026-11-04&to=2026-11-04"), NOW);
    expect(r.ok && r.data.filename).toBe("ventas-dias-2026-11-04-2026-11-04.csv");
    expect(r.ok && r.data.csv).toContain("1.00");
  });
  it("sucursal sin zona válida: not_found; error de la base: se traduce", async () => {
    expect(await buildExportFile(fakeCtx(1, null).ctx, params("kind=dias"), NOW)).toEqual(fail("not_found"));
    expect(await buildExportFile(fakeCtx(1).ctx, params("kind=pagos"), NOW)).toEqual(fail("invalid"));
  });
});

describe("handleExportRequest", () => {
  const url = (s: string) => new URL(`http://localhost/reportes/export?${s}`);
  const okCtx = (c: ReportsCtx) => async (): Promise<OrderResult<ReportsCtx>> => ok(c);

  it("200: text/csv con BOM, attachment, nombre del archivo y sin caché", async () => {
    const { ctx } = fakeCtx(3);
    const res = await handleExportRequest(url("kind=ordenes&p=week&d=2026-11-05"), okCtx(ctx), { now: NOW });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="ventas-ordenes-2026-11-02-2026-11-08.csv"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Truncated")).toBeNull();
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect((await res.text()).split("\r\n")).toHaveLength(4);
  });
  it("cortado: cabecera X-Truncated", async () => {
    const { ctx } = fakeCtx(9);
    const res = await handleExportRequest(url("kind=ordenes&d=2026-11-05"), okCtx(ctx), { now: NOW, maxRows: 4 });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Truncated")).toBe("1");
  });
  it("sin sesión: 401; sin permiso: 403; ninguna de las dos toca la base ni devuelve datos", async () => {
    const { ctx, rpc } = fakeCtx(3);
    for (const [error, status] of [["unauthenticated", 401], ["forbidden", 403]] as const) {
      const res = await handleExportRequest(url("kind=ordenes"), async () => fail(error), { now: NOW });
      expect(res.status).toBe(status);
      expect(res.headers.get("Content-Type")).toContain("text/plain");
      expect(res.headers.get("Content-Disposition")).toBeNull();
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      expect(await res.text()).toBe(error);
    }
    expect(rpc).not.toHaveBeenCalled();
    void ctx;
  });
  it("parámetros malos: 400 sin pedir sesión", async () => {
    const getCtx = vi.fn(async () => fail("unauthenticated") as OrderResult<ReportsCtx>);
    for (const s of ["", "kind=nada", "kind=dias&p=custom&from=2020-01-01&to=2026-11-01", "kind=dias&d=2026-02-30", "kind=dias&org=x"]) {
      const res = await handleExportRequest(url(s), getCtx, { now: NOW });
      expect(res.status).toBe(400);
    }
    expect(getCtx).not.toHaveBeenCalled();
  });
  it("sin sucursal elegida o fallas: 400 / 500 sin detalle", async () => {
    expect((await handleExportRequest(url("kind=dias"), async () => fail("no_device"))).status).toBe(400);
    const res = await handleExportRequest(url("kind=dias"), async () => fail("failed"));
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("error");
  });
  it("pasa negocio y sucursal de la URL al contexto", async () => {
    const getCtx = vi.fn(async () => fail("forbidden") as OrderResult<ReportsCtx>);
    await handleExportRequest(url(`kind=dias&org=${ORG}&branch=${BRANCH}`), getCtx);
    expect(getCtx).toHaveBeenCalledWith(ORG, BRANCH);
  });
});
