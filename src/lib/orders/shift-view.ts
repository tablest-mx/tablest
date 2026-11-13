import { parsePesosToCents } from "@/lib/catalog/money";
import type { PaymentMethod } from "./payments";
import type { ShiftClosed, ShiftSummary } from "./service";
import type { TipConfig, TipMember } from "./tips";

// Lógica pura de la pantalla de turno (Bloque 3B, Tarea 13): pre-corte, contado por forma de
// pago, diferencias y reparto de propinas. Sin imports de servidor ni de React.

export const METHOD_ORDER: PaymentMethod[] = ["cash", "card", "transfer"];

/** Tope por importe contado: el mismo que exige la base. */
export const COUNTED_MAX_CENTS = 100_000_000;

export type SummaryRow = {
  method: PaymentMethod;
  salesCents: number;
  tipsCents: number;
  refundsCents: number;
  expectedCents: number;
};

export type CountedCents = { cashCents: number; cardCents: number; transferCents: number };

const KEY: Record<PaymentMethod, keyof CountedCents> = {
  cash: "cashCents",
  card: "cardCents",
  transfer: "transferCents",
};

/** Una fila por forma de pago, en orden efectivo, terminal, transferencia. */
export function summaryRows(summary: ShiftSummary): SummaryRow[] {
  return METHOD_ORDER.map((method) => {
    const m = summary.methods[method];
    return {
      method,
      salesCents: m.sales_cents,
      tipsCents: m.tips_cents,
      refundsCents: m.refunds_cents,
      expectedCents: m.expected_cents,
    };
  });
}

/** Contado menos esperado por forma de pago: positivo sobra, negativo falta. */
export function differences(summary: ShiftSummary, counted: CountedCents): CountedCents {
  return {
    cashCents: counted.cashCents - summary.methods.cash.expected_cents,
    cardCents: counted.cardCents - summary.methods.card.expected_cents,
    transferCents: counted.transferCents - summary.methods.transfer.expected_cents,
  };
}

/** Pesos escritos a centavos; null si está vacío, es inválido o pasa del tope de la base. */
export function parseCounted(text: string): number | null {
  const cents = parsePesosToCents(text);
  return cents === null || cents > COUNTED_MAX_CENTS ? null : cents;
}

export type CountedText = Record<PaymentMethod, string>;

/** Los tres importes contados, o qué formas de pago tienen un importe inválido. */
export function countedAmounts(
  text: CountedText,
): { ok: true; counted: CountedCents } | { ok: false; invalid: PaymentMethod[] } {
  const out: Partial<CountedCents> = {};
  const invalid: PaymentMethod[] = [];
  for (const method of METHOD_ORDER) {
    const cents = parseCounted(text[method]);
    if (cents === null) invalid.push(method);
    else out[KEY[method]] = cents;
  }
  if (invalid.length > 0) return { ok: false, invalid };
  return { ok: true, counted: out as CountedCents };
}

export type PresentGroup = { areaId: string; areaName: string; shareBps: number; members: TipMember[] };

/** Áreas activas (en su orden) con los empleados que tienen asignada cada una; vacío si no es `staff`. */
export function presentGroups(config: TipConfig, members: TipMember[]): PresentGroup[] {
  if (config.mode !== "staff") return [];
  return config.areas
    .filter((a) => a.active)
    .map((a) => ({
      areaId: a.id,
      areaName: a.name,
      shareBps: a.share_bps,
      members: members.filter((m) => m.tip_area_id === a.id),
    }));
}

/** Presentes por defecto: vacío con `business`; con `staff`, todos los de un área activa. */
export function defaultPresent(config: TipConfig, members: TipMember[]): string[] {
  return presentGroups(config, members).flatMap((g) => g.members.map((m) => m.membership_id));
}

export function togglePresent(present: string[], id: string, on: boolean): string[] {
  const without = present.filter((p) => p !== id);
  if (!on) return without;
  return present.includes(id) ? present : [...present, id];
}

export type AreaShare = {
  areaName: string;
  shareBps: number;
  totalCents: number;
  people: { name: string | null; amountCents: number }[];
};

/** Reparto congelado al cerrar, agrupado por área; `name` nulo = área sin presentes. */
export function sharesByArea(shares: ShiftClosed["tip_shares"], members: TipMember[]): AreaShare[] {
  const names = new Map(members.map((m) => [m.membership_id, m.name]));
  const out: AreaShare[] = [];
  const byArea = new Map<string, AreaShare>();
  for (const s of shares) {
    let area = byArea.get(s.area_id);
    if (!area) {
      area = { areaName: s.area_name, shareBps: s.share_bps, totalCents: 0, people: [] };
      byArea.set(s.area_id, area);
      out.push(area);
    }
    area.totalCents += s.amount_cents;
    area.people.push({
      name: s.membership_id === null ? null : (names.get(s.membership_id) ?? "—"),
      amountCents: s.amount_cents,
    });
  }
  return out;
}
