import { describe, expect, it } from "vitest";
import { buildAccount, buildReceipt } from "@/lib/print/receipt";
import { line, order, sale } from "./fixtures";

const NOW = new Date("2026-11-17T20:00:00Z");
const cfg = { widthMm: 80 as const, header: "Mary Kekas", footer: "Gracias por su visita", cols: 48 };
const ctx = { label: "Mesa 5", locale: "es" as const, now: NOW, timeZone: "UTC", waiter: null };
const text = (ls: { text: string }[]) => ls.map((l) => l.text).join("\n");

const paid = () =>
  sale(
    [
      line({ id: "a", qty: 2, name_snapshot: "Taco", line_total_cents: 10000 }),
      line({ id: "b", name_snapshot: "Anulada", status: "void", line_total_cents: 9900 }),
      line({ id: "c", name_snapshot: "Refresco", line_total_cents: 123450, note: "bien frío" }),
    ],
    {
      gross_cents: 133450,
      discount_cents: 0,
      subtotal_cents: 115043,
      tax_cents: 18407,
      total_cents: 133450,
      tip_cents: 20000,
      payments: [
        { id: "p1", position: 1, method: "card", amount_cents: 100000, tip_cents: 20000, received_cents: null, change_cents: 0, reference: "4242", created_at: "2026-11-17T19:30:00Z" },
        { id: "p2", position: 2, method: "cash", amount_cents: 33450, tip_cents: 0, received_cents: 50000, change_cents: 16550, reference: null, created_at: "2026-11-17T19:30:00Z" },
      ],
    },
  );

const fits = (ls: { text: string; style?: string }[], cols: number) => {
  for (const l of ls) expect([...l.text].length).toBeLessThanOrEqual(l.style === "big" ? Math.floor(cols / 2) : cols);
};

describe("buildAccount", () => {
  it("lista líneas activas con importes, total, encabezado y pie", () => {
    const o = order(
      [line({ qty: 2, name_snapshot: "Taco", line_total_cents: 10000 }), line({ id: "v", name_snapshot: "Anulada", status: "void" })],
      { gross_cents: 10000, subtotal_cents: 8621, tax_cents: 1379, total_cents: 10000 },
    );
    const out = text(buildAccount(o, cfg, ctx));
    expect(out).toContain("Mary Kekas");
    expect(out).toContain("Mesa 5");
    expect(out).toContain("2x Taco");
    expect(out).toContain("$100.00");
    expect(out).not.toContain("Anulada");
    expect(out).toContain("Total");
    expect(out).toContain("Gracias por su visita");
  });
  it("muestra descuento solo si lo hay", () => {
    const o = order([line()], { gross_cents: 5000, discount_cents: 500, subtotal_cents: 3880, tax_cents: 620, total_cents: 4500 });
    const out = text(buildAccount(o, cfg, ctx));
    expect(out).toContain("-$5.00");
    expect(out).toContain("$45.00");
    expect(text(buildAccount(order([line()], { total_cents: 5000 }), cfg, ctx))).not.toContain("Descuento");
  });
  it("imprime el canje con importe y omite el de importe 0", () => {
    const rw = (id: string, amount: number) => ({
      id, kind: "reward" as const, promotion_id: null, name: "Pambazo", amount_cents: amount,
      percent_bps: null, value_cents: null, reason: null, item_id: "l1", stamps_cost: 10,
    });
    const o = order([line({ name_snapshot: "Pambazo", line_total_cents: 7000 })], {
      gross_cents: 7000, discount_cents: 7000, subtotal_cents: 0, tax_cents: 0, total_cents: 0,
      adjustments: [rw("r1", 7000), rw("r2", 0)],
    });
    const out = text(buildAccount(o, cfg, ctx));
    expect(out).toContain("Recompensa: Pambazo");
    expect(out).toContain("-$70.00");
    expect(out.match(/Recompensa/g)).toHaveLength(1);
    expect(text(buildAccount(o, cfg, { ...ctx, locale: "en" }))).toContain("Reward: Pambazo");
  });
  it("encabezado y pie vacíos no dejan líneas vacías en los extremos", () => {
    const out = buildAccount(order([line()], { total_cents: 5000 }), { ...cfg, header: "", footer: "" }, ctx);
    expect(out[0].text.trim()).not.toBe("");
    expect(out[out.length - 1].text.trim()).not.toBe("");
  });
});

describe("buildReceipt", () => {
  it("folio, líneas, totales, pagos, propina y cambio coinciden con la venta", () => {
    const out = text(buildReceipt(paid(), cfg, ctx));
    expect(out).toContain("Mary Kekas");
    expect(out).toContain("#42");
    expect(out).toContain("2x Taco");
    expect(out).toContain("Refresco");
    expect(out).toContain("bien frío");
    expect(out).not.toContain("Anulada");
    expect(out).toContain("$1,334.50"); // total
    expect(out).toContain("$184.07"); // IVA
    expect(out).toContain("$200.00"); // propina
    expect(out).toContain("$1,534.50"); // total + propina
    expect(out).toContain("$500.00"); // recibido
    expect(out).toContain("$165.50"); // cambio
    expect(out).toContain("4242");
    expect(out).toContain("Gracias por su visita");
  });
  it("con reembolso parcial y propina lista el reembolso y lo devuelto", () => {
    const s = paid();
    s.refunds = [
      { id: "r1", position: 1, method: "card", amount_cents: 12345, tip_cents: 2000, tax_cents: 1700, reason: "producto frío", created_at: "2026-11-17T19:45:00Z" },
    ];
    s.refunded_cents = 12345;
    s.refunded_tip_cents = 2000;
    const out = text(buildReceipt(s, cfg, ctx));
    expect(out).toContain("$123.45");
    expect(out).toContain("$20.00");
    expect(out).toContain("producto frío");
    expect(out).toContain("Reembolso");
  });
  it("sin reembolsos ni propina no los menciona", () => {
    const s = sale([line()], { total_cents: 5000, subtotal_cents: 4310, tax_cents: 690, gross_cents: 5000 });
    const out = text(buildReceipt(s, cfg, ctx));
    expect(out).not.toContain("Reembolso");
    expect(out).not.toContain("Propina");
  });
  it("la reimpresión es idéntica (no depende de la hora actual)", () => {
    expect(buildReceipt(paid(), cfg, ctx)).toEqual(
      buildReceipt(paid(), cfg, { ...ctx, now: new Date("2027-01-01T00:00:00Z") }),
    );
  });
  it("en inglés", () => {
    const out = text(buildReceipt(paid(), cfg, { ...ctx, locale: "en" }));
    expect(out).toContain("Tip");
    expect(out).toContain("Change");
  });
  for (const cols of [32, 48]) {
    it(`toda línea cabe en ${cols} columnas (nombres, notas, referencia y motivo largos)`, () => {
      const s = paid();
      s.lines[2].name_snapshot = "Hamburguesa especial de la casa con doble carne y queso";
      s.lines[2].modifiers = [
        { id: "m", item_id: "c", modifier_id: "x", name_snapshot: "Supercalifragilisticoespialidosisimo-extra-largo", section_name_snapshot: null, price_cents: 0 },
      ];
      s.payments[0].reference = "REF-12345678901234567890123456789012345678";
      s.refunds = [
        { id: "r1", position: 1, method: "transfer", amount_cents: 12345, tip_cents: 2000, tax_cents: 0, reason: "el cliente dice que no era lo que pidió y tardó mucho", created_at: "2026-11-17T19:45:00Z" },
      ];
      s.refunded_cents = 12345;
      s.refunded_tip_cents = 2000;
      s.customer_name = "Cliente con un nombre larguísimo y apellidos";
      const c = { ...cfg, cols, header: "Restaurante con nombre muy largo para 58mm" };
      const label = "Para llevar 12 · Cliente con nombre larguísimo";
      fits(buildReceipt(s, c, { ...ctx, label }), cols);
      fits(buildAccount(order(s.lines, { total_cents: 5000 }), c, { ...ctx, label }), cols);
    });
  }
});

describe("buildReceipt: cliente", () => {
  const count = (hay: string, needle: string) => hay.split(needle).length - 1;
  it("para llevar no repite el cliente (el rótulo ya lo trae)", () => {
    const s = paid();
    s.kind = "takeout";
    s.table_id = null;
    s.takeout_number = 3;
    s.customer_name = "Ana López";
    const out = text(buildReceipt(s, cfg, { ...ctx, label: "Para llevar 3 · Ana López" }));
    expect(count(out, "Ana López")).toBe(1);
    expect(out).not.toContain("Cliente:");
  });
  it("en mesa sí imprime el cliente, sin caracteres de dirección ni invisibles", () => {
    const s = paid();
    s.customer_name = "Ana‮ López​";
    const out = text(buildReceipt(s, cfg, ctx));
    expect(out).toContain("Cliente: Ana López");
    expect(out).not.toMatch(/[​‮]/u);
  });
});

describe("buildReceipt: sellos del cliente", () => {
  const base = text(buildReceipt(paid(), cfg, ctx));
  it("con 7/10 trae la línea centrada antes del pie y no anuncia premio", () => {
    const ls = buildReceipt(paid(), cfg, { ...ctx, stamps: { count: 7, required: 10 } });
    const i = ls.findIndex((l) => l.text === "Sellos: 7/10");
    expect(i).toBeGreaterThan(-1);
    expect(ls[i].align).toBe("center");
    expect(ls.findIndex((l) => l.text === "Gracias por su visita")).toBeGreaterThan(i);
    expect(text(ls)).not.toContain("Premio disponible");
  });
  it("con 12/10 trae también el aviso de premio", () => {
    const out = text(buildReceipt(paid(), cfg, { ...ctx, stamps: { count: 12, required: 10 } }));
    expect(out).toContain("Sellos: 12/10");
    expect(out).toContain("Premio disponible");
  });
  it("con null o sin campo el texto es idéntico al de siempre", () => {
    expect(text(buildReceipt(paid(), cfg, { ...ctx, stamps: null }))).toBe(base);
    expect(base).not.toContain("Sellos");
  });
  it("en inglés usa Stamps y Reward available", () => {
    const out = text(buildReceipt(paid(), cfg, { ...ctx, locale: "en", stamps: { count: 10, required: 10 } }));
    expect(out).toContain("Stamps: 10/10");
    expect(out).toContain("Reward available");
  });
  it("la cuenta no cambia aunque llegue stamps", () => {
    const o = order([line({ name_snapshot: "Taco" })]);
    expect(text(buildAccount(o, cfg, { ...ctx, stamps: { count: 7, required: 10 } }))).toBe(text(buildAccount(o, cfg, ctx)));
  });
});
