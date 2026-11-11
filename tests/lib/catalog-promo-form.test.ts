import { describe, expect, it } from "vitest";
import {
  describePromotion,
  dayName,
  emptyPromotionForm,
  promotionFormToInput,
  promotionToForm,
  type PromotionForm,
} from "@/lib/catalog/promo-form";

const days = (...iso: number[]) => [1, 2, 3, 4, 5, 6, 7].map((d) => iso.includes(d));
const form = (o: Partial<PromotionForm>): PromotionForm => ({ ...emptyPromotionForm(), name: "Promo", ...o });

describe("promotionFormToInput", () => {
  it("3x2 en pambazos, miércoles y jueves", () => {
    const r = promotionFormToInput(
      form({ name: "3x2 pambazos", kind: "x_for_y", buyQty: "3", payQty: "2", days: days(3, 4) }),
    );
    expect(r.errors).toEqual([]);
    expect(r.input).toMatchObject({
      kind: "x_for_y",
      buyQty: 3,
      payQty: 2,
      daysOfWeek: [3, 4],
      timeFrom: null,
      validFrom: null,
      priority: 0,
      combinable: false,
    });
    expect(r.input.qty).toBeUndefined();
    expect(r.input.priceCents).toBeUndefined();
  });

  it("3 por $100 en quesadillas, martes y miércoles", () => {
    const r = promotionFormToInput(
      form({
        kind: "n_for_price",
        qty: "3",
        price: "100",
        days: days(2, 3),
        timeFrom: "12:00",
        timeTo: "16:30",
        validFrom: "2026-01-01",
        validTo: "2026-12-31",
        priority: "5",
        combinable: true,
      }),
    );
    expect(r.errors).toEqual([]);
    expect(r.input).toMatchObject({
      kind: "n_for_price",
      qty: 3,
      priceCents: 10000,
      daysOfWeek: [2, 3],
      timeFrom: "12:00",
      timeTo: "16:30",
      validFrom: "2026-01-01",
      validTo: "2026-12-31",
      priority: 5,
      combinable: true,
    });
    expect(r.input.buyQty).toBeUndefined();
  });

  it("acepta coma decimal y horas con segundos", () => {
    const r = promotionFormToInput(
      form({ kind: "n_for_price", qty: "2", price: "99,50", days: days(1), timeFrom: "10:00:00", timeTo: "11:00:00" }),
    );
    expect(r.errors).toEqual([]);
    expect(r.input.priceCents).toBe(9950);
    expect(r.input.timeFrom).toBe("10:00");
  });

  it("sin días: error days y lista vacía (nunca se aplican los siete por omisión)", () => {
    const r = promotionFormToInput(form({ buyQty: "3", payQty: "2" }));
    expect(r.errors).toContain("days");
    expect(r.input.daysOfWeek).toEqual([]);
  });

  it("nombre vacío", () => {
    expect(promotionFormToInput(form({ name: " ", buyQty: "3", payQty: "2", days: days(1) })).errors).toContain("name");
  });

  it("buyQty <= payQty, vacío, decimal o negativo: kind_fields", () => {
    for (const [b, p] of [["2", "2"], ["2", "3"], ["", "2"], ["3.5", "2"], ["3", "0"], ["-3", "2"]]) {
      expect(promotionFormToInput(form({ buyQty: b, payQty: p, days: days(1) })).errors, `${b}/${p}`).toContain(
        "kind_fields",
      );
    }
  });

  it("n por precio: qty 1 y precios inválidos", () => {
    expect(promotionFormToInput(form({ kind: "n_for_price", qty: "1", price: "100", days: days(1) })).errors).toContain(
      "kind_fields",
    );
    for (const bad of ["1e3", "-5", "", "abc", "1.234"]) {
      expect(
        promotionFormToInput(form({ kind: "n_for_price", qty: "3", price: bad, days: days(1) })).errors,
        bad,
      ).toContain("kind_fields");
    }
  });

  it("horario: invertido, una sola hora, 24:00", () => {
    const base = { buyQty: "3", payQty: "2", days: days(1) };
    expect(promotionFormToInput(form({ ...base, timeFrom: "18:00", timeTo: "12:00" })).errors).toContain("time_window");
    expect(promotionFormToInput(form({ ...base, timeFrom: "12:00" })).errors).toContain("time_window");
    expect(promotionFormToInput(form({ ...base, timeTo: "12:00" })).errors).toContain("time_window");
    expect(promotionFormToInput(form({ ...base, timeFrom: "12:00", timeTo: "24:00" })).errors).toContain("time_window");
  });

  it("fechas: invertidas o inexistentes", () => {
    const base = { buyQty: "3", payQty: "2", days: days(1) };
    expect(promotionFormToInput(form({ ...base, validFrom: "2026-05-02", validTo: "2026-05-01" })).errors).toContain(
      "validity",
    );
    expect(promotionFormToInput(form({ ...base, validFrom: "2026-02-30" })).errors).toContain("validity");
    expect(promotionFormToInput(form({ ...base, validFrom: "2026-05-01", validTo: "2026-05-01" })).errors).toEqual([]);
  });

  it("cantidades por encima de int4 o con dígitos no ASCII se rechazan", () => {
    const d = days(1);
    for (const big of ["2147483648", "99999999999", "1000000000"]) {
      expect(promotionFormToInput(form({ buyQty: big, payQty: "2", days: d })).errors, big).toContain("kind_fields");
      expect(promotionFormToInput(form({ kind: "n_for_price", qty: big, price: "10", days: d })).errors, big).toContain("kind_fields");
    }
    for (const bad of ["１２", "١٢", "1 2", "+3"]) {
      expect(promotionFormToInput(form({ buyQty: bad, payQty: "1", days: d })).errors, bad).toContain("kind_fields");
      expect(promotionFormToInput(form({ kind: "n_for_price", qty: bad, price: "10", days: d })).errors, bad).toContain("kind_fields");
      expect(promotionFormToInput(form({ buyQty: "3", payQty: "2", days: d, priority: bad })).errors, bad).toContain("priority");
    }
    expect(promotionFormToInput(form({ buyQty: "999999999", payQty: "2", days: d })).errors).toEqual([]);
  });

  it("prioridad", () => {
    const base = { buyQty: "3", payQty: "2", days: days(1) };
    expect(promotionFormToInput(form({ ...base, priority: "1.5" })).errors).toContain("priority");
    expect(promotionFormToInput(form({ ...base, priority: "-2" })).input.priority).toBe(-2);
  });
});

describe("promotionToForm", () => {
  it("regla guardada a texto del formulario", () => {
    const f = promotionToForm({
      name: "x",
      kind: "n_for_price",
      buy_qty: null,
      pay_qty: null,
      qty: 3,
      price_cents: 10000,
      days_of_week: [2, 3],
      time_from: "12:00:00",
      time_to: null,
      valid_from: null,
      valid_to: null,
      priority: 1,
      combinable: false,
    });
    expect(f.price).toBe("100.00");
    expect(f.days).toEqual(days(2, 3));
    expect(f.timeFrom).toBe("12:00");
  });
});

describe("describePromotion / dayName", () => {
  const x = {
    kind: "x_for_y" as const,
    buy_qty: 3,
    pay_qty: 2,
    qty: null,
    price_cents: null,
    days_of_week: [4, 3],
    time_from: null,
    time_to: null,
  };
  const n = {
    kind: "n_for_price" as const,
    buy_qty: null,
    pay_qty: null,
    qty: 3,
    price_cents: 10000,
    days_of_week: [2, 3],
    time_from: "12:00",
    time_to: "16:00",
  };
  it("es", () => {
    expect(describePromotion(x, "es")).toBe("3x2 · Mié y Jue");
    expect(describePromotion(n, "es")).toBe("3 por $100.00 · Mar y Mié · 12:00–16:00");
    expect(describePromotion({ ...x, days_of_week: [1, 2, 3, 4, 5, 6, 7] }, "es")).toBe("3x2 · Todos los días");
    expect(describePromotion({ ...x, days_of_week: [1, 3, 5] }, "es")).toBe("3x2 · Lun, Mié y Vie");
  });
  it("en", () => {
    expect(describePromotion(x, "en")).toBe("3x2 · Wed & Thu");
    expect(describePromotion(n, "en")).toContain("3 for MX$100.00");
  });
  it("días ISO", () => {
    expect(dayName(1, "es", "long")).toBe("Lunes");
    expect(dayName(7, "en")).toBe("Sun");
    expect(dayName(0, "es")).toBe("");
  });
});
