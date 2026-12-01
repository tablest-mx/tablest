import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import AdjustmentsPanel from "@/app/caja/cuenta/[id]/_components/AdjustmentsPanel";
import { order } from "../lib/print/fixtures";
import type { OrderAdjustment } from "@/lib/orders/service";

const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

const rw = (id: string, amount: number): OrderAdjustment => ({
  id,
  kind: "reward",
  promotion_id: null,
  name: "Pambazo",
  amount_cents: amount,
  percent_bps: null,
  value_cents: null,
  reason: null,
  item_id: "l1",
  stamps_cost: 10,
});
const noop = async () => true;
const props = (o: ReturnType<typeof order>, extra: Record<string, unknown> = {}) => ({
  order: o,
  busyKind: null,
  canRemovePromotion: true,
  onRemovePromotion: noop,
  onOpenDiscount: () => {},
  onRemoveDiscount: noop,
  ...extra,
});

describe("AdjustmentsPanel: recompensas", () => {
  const o = order([], { gross_cents: 7000, adjustments: [rw("r1", 7000), rw("r2", 0)] });
  it("muestra el canje y el canje sin efecto en es", () => {
    const html = provide(h(AdjustmentsPanel, props(o)));
    expect(html).toContain("Recompensa: Pambazo");
    expect(html).toContain("Canje sin efecto");
    expect(html).toContain("Promociones, recompensas y descuento");
  });
  it("sin onRemoveReward no hay botón; con él, sí", () => {
    expect(provide(h(AdjustmentsPanel, props(o)))).not.toContain("Quitar canje");
    expect(provide(h(AdjustmentsPanel, props(o, { onRemoveReward: noop })))).toContain("Quitar canje");
  });
  it("no ofrece quitar si la cuenta no está abierta", () => {
    const closed = { ...o, status: "closed" as const };
    expect(provide(h(AdjustmentsPanel, props(closed, { onRemoveReward: noop })))).not.toContain("Quitar canje");
  });
  it("en inglés", () => {
    const html = provide(h(AdjustmentsPanel, props(o, { onRemoveReward: noop })), "en");
    expect(html).toContain("Reward: Pambazo");
    expect(html).toContain("Reward without effect");
    expect(html).toContain("Remove reward");
  });
});
