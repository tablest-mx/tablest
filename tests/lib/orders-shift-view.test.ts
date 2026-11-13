import { describe, expect, it } from "vitest";
import {
  COUNTED_MAX_CENTS,
  countedAmounts,
  defaultPresent,
  differences,
  parseCounted,
  presentGroups,
  sharesByArea,
  summaryRows,
  togglePresent,
} from "@/lib/orders/shift-view";
import type { ShiftClosed, ShiftSummary } from "@/lib/orders/service";
import type { TipConfig, TipMember } from "@/lib/orders/tips";

const summary: ShiftSummary = {
  shift_id: "s1",
  status: "open",
  opening_cash_cents: 50000,
  cash_in_cents: 1000,
  cash_out_cents: 500,
  methods: {
    cash: { sales_cents: 10575, tips_cents: 1000, refunds_cents: 2000, expected_cents: 59075 },
    card: { sales_cents: 10575, tips_cents: 1500, refunds_cents: 0, expected_cents: 12075 },
    transfer: { sales_cents: 0, tips_cents: 0, refunds_cents: 0, expected_cents: 0 },
  },
  tips_cents: 2500,
  sales_count: 2,
  refunds_count: 1,
};

const member = (id: string, name: string, area: string | null): TipMember => ({
  membership_id: id,
  name,
  role: "waiter",
  tip_area_id: area,
});
const config: TipConfig = {
  mode: "staff",
  areas: [
    { id: "a1", name: "Servicio", share_bps: 6000, sort_order: 1, active: true },
    { id: "a2", name: "Cocina", share_bps: 4000, sort_order: 2, active: true },
    { id: "a3", name: "Vieja", share_bps: 0, sort_order: 3, active: false },
  ],
};
const members = [
  member("m1", "Ana", "a1"),
  member("m2", "Beto", "a1"),
  member("m3", "Carla", "a2"),
  member("m4", "Dani", null),
  member("m5", "Eva", "a3"),
];

describe("summaryRows", () => {
  it("va en orden efectivo, terminal, transferencia", () => {
    const rows = summaryRows(summary);
    expect(rows.map((r) => r.method)).toEqual(["cash", "card", "transfer"]);
    expect(rows[0]).toEqual({
      method: "cash",
      salesCents: 10575,
      tipsCents: 1000,
      refundsCents: 2000,
      expectedCents: 59075,
    });
    expect(rows[1].expectedCents).toBe(12075);
  });
});

describe("differences", () => {
  it("contado menos esperado, con sobrante y faltante", () => {
    expect(differences(summary, { cashCents: 60000, cardCents: 12000, transferCents: 0 })).toEqual({
      cashCents: 925,
      cardCents: -75,
      transferCents: 0,
    });
  });
});

describe("parseCounted y countedAmounts", () => {
  it("acepta pesos y rechaza vacío, negativo y más del tope", () => {
    expect(parseCounted("0")).toBe(0);
    expect(parseCounted("500.50")).toBe(50050);
    expect(parseCounted("1000000")).toBe(COUNTED_MAX_CENTS);
    expect(parseCounted("1000000.01")).toBeNull();
    expect(parseCounted("")).toBeNull();
    expect(parseCounted("-1")).toBeNull();
    expect(parseCounted("abc")).toBeNull();
  });
  it("marca cada método inválido y no deja enviar", () => {
    expect(countedAmounts({ cash: "10", card: "", transfer: "x" })).toEqual({
      ok: false,
      invalid: ["card", "transfer"],
    });
    expect(countedAmounts({ cash: "10", card: "0", transfer: "1.5" })).toEqual({
      ok: true,
      counted: { cashCents: 1000, cardCents: 0, transferCents: 150 },
    });
  });
});

describe("defaultPresent", () => {
  it("vacío en business", () => {
    expect(defaultPresent({ mode: "business", areas: config.areas }, members)).toEqual([]);
  });
  it("en staff, solo quienes tienen área activa", () => {
    expect(defaultPresent(config, members)).toEqual(["m1", "m2", "m3"]);
  });
});

describe("presentGroups y togglePresent", () => {
  it("agrupa por área activa en su orden", () => {
    const g = presentGroups(config, members);
    expect(g.map((x) => [x.areaName, x.members.map((m) => m.membership_id)])).toEqual([
      ["Servicio", ["m1", "m2"]],
      ["Cocina", ["m3"]],
    ]);
  });
  it("marca y desmarca sin repetir", () => {
    expect(togglePresent(["m1"], "m2", true)).toEqual(["m1", "m2"]);
    expect(togglePresent(["m1", "m2"], "m2", true)).toEqual(["m1", "m2"]);
    expect(togglePresent(["m1", "m2"], "m1", false)).toEqual(["m2"]);
  });
});

describe("sharesByArea", () => {
  const shares: ShiftClosed["tip_shares"] = [
    { area_id: "a1", area_name: "Servicio", share_bps: 6000, membership_id: "m1", amount_cents: 751 },
    { area_id: "a1", area_name: "Servicio", share_bps: 6000, membership_id: "m2", amount_cents: 750 },
    { area_id: "a2", area_name: "Cocina", share_bps: 4000, membership_id: null, amount_cents: 1000 },
  ];
  it("agrupa, suma y muestra el área sin presentes con nombre nulo", () => {
    expect(sharesByArea(shares, members)).toEqual([
      {
        areaName: "Servicio",
        shareBps: 6000,
        totalCents: 1501,
        people: [
          { name: "Ana", amountCents: 751 },
          { name: "Beto", amountCents: 750 },
        ],
      },
      { areaName: "Cocina", shareBps: 4000, totalCents: 1000, people: [{ name: null, amountCents: 1000 }] },
    ]);
  });
  it("vacío sin reparto", () => {
    expect(sharesByArea([], members)).toEqual([]);
  });
});
