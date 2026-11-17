import { describe, expect, it } from "vitest";
import {
  COUNTED_MAX_CENTS,
  MAX_TIP_PRESENT,
  absentNames,
  buildCloseInput,
  countedAmounts,
  defaultPresent,
  parseClockedMembers,
  proposePresent,
  differences,
  makeLatestGuard,
  parseCounted,
  presentGroups,
  reconcileTipContext,
  sharesByArea,
  summaryRows,
  tipSignature,
  togglePresent,
  validPresentIds,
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
    cash: { sales_cents: 10575, tips_cents: 1000, refunds_cents: 2000, expected_cents: 60075 },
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
      expectedCents: 60075,
    });
    expect(rows[1].expectedCents).toBe(12075);
  });
});

describe("differences", () => {
  it("contado menos esperado, con sobrante y faltante", () => {
    expect(differences(summary, { cashCents: 61000, cardCents: 12000, transferCents: 0 })).toEqual({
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
    expect(defaultPresent({ mode: "business", areas: config.areas }, members, null)).toEqual([]);
  });
  it("en staff, solo quienes tienen área activa", () => {
    expect(defaultPresent(config, members, null)).toEqual(["m1", "m2", "m3"]);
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

describe("fixture de efectivo", () => {
  it("el esperado coincide con fondo + entradas - salidas + ventas + propinas - reembolsos", () => {
    expect(50000 + 1000 - 500 + 10575 + 1000 - 2000).toBe(summary.methods.cash.expected_cents);
  });
});

describe("casos límite de sharesByArea y defaultPresent", () => {
  it("un empleado que ya no está en la lista sale como raya", () => {
    const s: ShiftClosed["tip_shares"] = [
      { area_id: "a1", area_name: "Servicio", share_bps: 6000, membership_id: "ya-no", amount_cents: 5 },
    ];
    expect(sharesByArea(s, members)[0].people).toEqual([{ name: "—", amountCents: 5 }]);
  });
  it("staff sin miembros: nadie marcado", () => {
    expect(defaultPresent(config, [], null)).toEqual([]);
  });
});

describe("buildCloseInput", () => {
  const text = { cash: "10", card: "0", transfer: "1.5" };
  it("manda solo los presentes vigentes, sin repetir", () => {
    const r = buildCloseInput("s1", text, "nota", ["m1", "m4", "m5", "zz", "m1", "m3"], config, members);
    expect(r).toEqual({
      ok: true,
      input: {
        shiftId: "s1",
        counted: { cashCents: 1000, cardCents: 0, transferCents: 150 },
        note: "nota",
        tipMembers: ["m1", "m3"],
      },
    });
  });
  it("en business no manda presentes aunque haya marcados", () => {
    const biz: TipConfig = { mode: "business", areas: config.areas };
    const r = buildCloseInput("s1", text, "", ["m1"], biz, members);
    expect(r.ok && r.input.tipMembers).toEqual([]);
  });
  it("no se envía con campos vacíos o inválidos", () => {
    expect(buildCloseInput("s1", { cash: "", card: "0", transfer: "x" }, "", ["m1"], config, members)).toEqual({
      ok: false,
      reason: "counted",
      invalid: ["cash", "transfer"],
    });
  });
  it("más de 200 presentes: no se envía", () => {
    const many = Array.from({ length: MAX_TIP_PRESENT + 1 }, (_, i) => member(`u${i}`, `U${i}`, "a1"));
    const ids = many.map((m) => m.membership_id);
    expect(buildCloseInput("s1", text, "", ids, config, many)).toEqual({ ok: false, reason: "too_many_present" });
    expect(buildCloseInput("s1", text, "", ids.slice(1), config, many).ok).toBe(true);
  });
});

describe("validPresentIds y absentNames", () => {
  it("descarta marcados fuera de un área activa", () => {
    expect(validPresentIds(["m1", "m4", "m5"], config, members)).toEqual(["m1"]);
    expect(validPresentIds(["m1"], null, members)).toEqual([]);
  });
  it("nombra a los ausentes de áreas activas", () => {
    expect(absentNames(config, members, ["m1"])).toEqual(["Beto", "Carla"]);
    expect(absentNames(config, members, ["m1", "m2", "m3"])).toEqual([]);
    expect(absentNames({ mode: "business", areas: config.areas }, members, [])).toEqual([]);
  });
});

describe("reconcileTipContext", () => {
  const loaded = { config, members, present: ["m1", "m3"], clocked: null };
  it("sin cambios conserva los presentes", () => {
    expect(reconcileTipContext(loaded, { config, members: [...members], clocked: null })).toEqual({
      changed: false,
      present: ["m1", "m3"],
    });
  });
  it("de business a staff avisa y marca a todos", () => {
    const biz: TipConfig = { mode: "business", areas: config.areas };
    const r = reconcileTipContext({ config: biz, members, present: [], clocked: null }, { config, members, clocked: null });
    expect(r).toEqual({ changed: true, present: ["m1", "m2", "m3"] });
  });
  it("de staff a business avisa y no deja presentes", () => {
    const r = reconcileTipContext(loaded, { config: { mode: "business", areas: config.areas }, members, clocked: null });
    expect(r).toEqual({ changed: true, present: [] });
  });
  it("el desactivado sale, el nuevo entra marcado y el desmarcado sigue desmarcado", () => {
    const fresh = [member("m1", "Ana", "a1"), member("m3", "Carla", "a2"), member("m6", "Fer", "a2")];
    const r = reconcileTipContext({ config, members, present: ["m1"], clocked: null }, { config, members: fresh, clocked: null });
    expect(r).toEqual({ changed: true, present: ["m1", "m6"] });
  });
  it("un cambio de porcentaje de un área también cuenta", () => {
    const cfg2: TipConfig = { ...config, areas: [{ ...config.areas[0], share_bps: 5000 }, ...config.areas.slice(1)] };
    expect(tipSignature(cfg2, members)).not.toBe(tipSignature(config, members));
    expect(reconcileTipContext(loaded, { config: cfg2, members, clocked: null }).changed).toBe(true);
  });
  it("sin configuración cargada siempre es cambio", () => {
    expect(reconcileTipContext({ config: null, members: [], present: [], clocked: null }, { config, members, clocked: null }).changed).toBe(true);
  });
});

describe("makeLatestGuard", () => {
  it("solo la última petición es vigente", () => {
    const g = makeLatestGuard();
    const a = g.next();
    const b = g.next();
    expect(g.isLatest(a)).toBe(false);
    expect(g.isLatest(b)).toBe(true);
  });
});

// ------------------------------------------------------------------ Bloque 4, Tarea 11

describe("defaultPresent y proposePresent con el reloj checador", () => {
  const clock = (ids: string[], uses = true) => ({ uses_clock: uses, membership_ids: ids });

  it("sin checador (null o uses_clock falso) marca a todos con área, como antes", () => {
    expect(defaultPresent(config, members, null)).toEqual(["m1", "m2", "m3"]);
    expect(defaultPresent(config, members, clock([], false))).toEqual(["m1", "m2", "m3"]);
    expect(proposePresent(config, members, null).source).toBe("unread");
    expect(proposePresent(config, members, clock([], false)).source).toBe("off");
  });
  it("con checador marca solo a quien checó y sigue sin marcar a quien no tiene área", () => {
    // m4 checó pero no tiene área; m5 está en un área inactiva; m9 ya no existe.
    expect(defaultPresent(config, members, clock(["m1", "m3", "m4", "m5", "m9"]))).toEqual(["m1", "m3"]);
    const p = proposePresent(config, members, clock(["m1", "m3"]));
    expect(p).toEqual({ present: ["m1", "m3"], source: "clock", unclocked: ["m2"] });
  });
  it("si nadie con área checó, cae a todos marcados con aviso propio", () => {
    const p = proposePresent(config, members, clock(["m4", "m5"]));
    expect(p.present).toEqual(["m1", "m2", "m3"]);
    expect(p.source).toBe("nobody");
    expect(p.unclocked).toEqual([]);
    expect(proposePresent(config, members, clock([])).source).toBe("nobody");
  });
  it("con modo business no propone a nadie, haya o no checadas", () => {
    const biz: TipConfig = { mode: "business", areas: config.areas };
    expect(defaultPresent(biz, members, clock(["m1"]))).toEqual([]);
    expect(proposePresent(biz, members, clock(["m1"])).source).toBe("off");
  });
  it("sin empleados en áreas activas no hay nada que proponer", () => {
    expect(proposePresent(config, [], clock(["m1"])).present).toEqual([]);
  });
});

describe("parseClockedMembers", () => {
  it("acepta la forma de la base y descarta lo demás", () => {
    expect(parseClockedMembers({ uses_clock: true, membership_ids: ["a", "b"] })).toEqual({
      uses_clock: true,
      membership_ids: ["a", "b"],
    });
    expect(parseClockedMembers({ uses_clock: false, membership_ids: [] })).toEqual({ uses_clock: false, membership_ids: [] });
    expect(parseClockedMembers(null)).toBeNull();
    expect(parseClockedMembers("x")).toBeNull();
    expect(parseClockedMembers({ uses_clock: "yes", membership_ids: [] })).toBeNull();
    expect(parseClockedMembers({ uses_clock: true, membership_ids: [1] })).toBeNull();
    expect(parseClockedMembers({ uses_clock: true })).toBeNull();
  });
});

describe("reconcileTipContext con el reloj checador", () => {
  const clock = (ids: string[]) => ({ uses_clock: true, membership_ids: ids });
  it("detecta que alguien checó después de abrir la pantalla y lo marca", () => {
    const loaded = { config, members, present: ["m1"], clocked: clock(["m1"]) };
    const r = reconcileTipContext(loaded, { config, members, clocked: clock(["m1", "m3"]) });
    expect(r).toEqual({ changed: true, present: ["m1", "m3"] });
  });
  it("conserva el ajuste manual de quien no cambió de propuesta", () => {
    // Quien cierra marcó a Beto a mano (no checó) y luego Carla checó: Beto sigue marcado.
    const loaded = { config, members, present: ["m1", "m2"], clocked: clock(["m1"]) };
    const r = reconcileTipContext(loaded, { config, members, clocked: clock(["m1", "m3"]) });
    expect(r).toEqual({ changed: true, present: ["m1", "m2", "m3"] });
    // Y desmarcar a quien sí checó también se respeta si nada cambió para él.
    const loaded2 = { config, members, present: ["m3"], clocked: clock(["m1", "m3"]) };
    const r2 = reconcileTipContext(loaded2, { config, members, clocked: clock(["m1", "m2", "m3"]) });
    expect(r2).toEqual({ changed: true, present: ["m2", "m3"] });
  });
  it("la lectura que falla (null) tras haber leído cuenta como cambio y cae a todos marcados", () => {
    const loaded = { config, members, present: ["m1"], clocked: clock(["m1"]) };
    const r = reconcileTipContext(loaded, { config, members, clocked: null });
    expect(r.changed).toBe(true);
    expect(r.present).toEqual(["m1", "m2", "m3"]);
  });
  it("el mismo reloj no cuenta como cambio aunque lleguen en otro orden", () => {
    const loaded = { config, members, present: ["m1"], clocked: clock(["m1", "m3"]) };
    expect(reconcileTipContext(loaded, { config, members, clocked: clock(["m3", "m1"]) })).toEqual({
      changed: false,
      present: ["m1"],
    });
  });
});
