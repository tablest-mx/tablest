import type { OrderDetail, OrderLine, SaleDetail } from "@/lib/orders/service";

export function line(over: Partial<OrderLine> = {}): OrderLine {
  return {
    id: "l1",
    product_id: "p1",
    name_snapshot: "Taco",
    base_price_cents: 5000,
    tax_rate_bps: 1600,
    tax_kind: "rate",
    qty: 1,
    note: null,
    status: "active",
    round: 1,
    sent_at: "2026-11-17T18:00:00Z",
    line_total_cents: 5000,
    discount_cents: 0,
    tax_cents: 690,
    void_reason: null,
    voided_at: null,
    created_at: "2026-11-17T17:59:00Z",
    modifiers: [],
    ...over,
  };
}

export function order(lines: OrderLine[], over: Partial<OrderDetail> = {}): OrderDetail {
  return {
    id: "o1",
    shift_id: "s1",
    kind: "dine_in",
    table_id: "t1",
    takeout_number: null,
    customer_name: null,
    customer_id: null,
    status: "open",
    version: 1,
    gross_cents: 0,
    discount_cents: 0,
    subtotal_cents: 0,
    tax_cents: 0,
    total_cents: 0,
    opened_by: "u1",
    opened_at: "2026-11-17T17:50:00Z",
    cancel_reason: null,
    lines,
    adjustments: [],
    ...over,
  };
}

export function sale(lines: OrderLine[], over: Partial<SaleDetail> = {}): SaleDetail {
  return {
    ...order(lines, { status: "closed" }),
    folio: 42,
    tip_cents: 0,
    closed_at: "2026-11-17T19:30:00Z",
    payments: [],
    refunds: [],
    refunded_cents: 0,
    refunded_tip_cents: 0,
    ...over,
  };
}
