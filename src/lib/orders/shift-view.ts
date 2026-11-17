import { parsePesosToCents } from "@/lib/catalog/money";
import type { PaymentMethod } from "./payments";
import type { ClockedMembers, ShiftClosed, ShiftSummary } from "./service";
import type { TipConfig, TipMember } from "./tips";
import { hasControlChars } from "./text";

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

/**
 * De dónde sale la propuesta de presentes: `clock` (solo quien checó en el turno), `nobody`
 * (la sucursal usa el reloj pero nadie con área checó: se marca a todos), `unread` (no se pudo
 * leer el reloj: se marca a todos) u `off` (sin reloj en la sucursal, o modo `business`).
 */
export type ProposalSource = "clock" | "nobody" | "unread" | "off";

export type PresentProposal = {
  present: string[];
  source: ProposalSource;
  /** Con `clock`: quienes están en un área activa y no checaron (salen desmarcados). */
  unclocked: string[];
};

/**
 * Presentes propuestos al abrir el corte. Vacío con `business`. Con `staff`, todos los de un
 * área activa, salvo que el reloj checador esté en uso y alguien de un área activa haya checado
 * en el turno: entonces solo ellos. Sin lectura del reloj (`null`), sin reloj o sin nadie que
 * haya checado se conserva el comportamiento de siempre (todos marcados); nunca bloquea el corte.
 */
export function proposePresent(config: TipConfig, members: TipMember[], clocked: ClockedMembers | null): PresentProposal {
  if (config.mode !== "staff") return { present: [], source: "off", unclocked: [] };
  const all = presentGroups(config, members).flatMap((g) => g.members.map((m) => m.membership_id));
  if (clocked === null) return { present: all, source: "unread", unclocked: [] };
  if (!clocked.uses_clock) return { present: all, source: "off", unclocked: [] };
  const here = new Set(clocked.membership_ids);
  const present = all.filter((id) => here.has(id));
  if (present.length === 0) return { present: all, source: "nobody", unclocked: [] };
  return { present, source: "clock", unclocked: all.filter((id) => !here.has(id)) };
}

/** Presentes por defecto (ver `proposePresent`). */
export function defaultPresent(config: TipConfig, members: TipMember[], clocked: ClockedMembers | null): string[] {
  return proposePresent(config, members, clocked).present;
}

/** Valida lo que devuelve `shift_clocked_members`; cualquier otra forma es una lectura fallida (null). */
export function parseClockedMembers(raw: unknown): ClockedMembers | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.uses_clock !== "boolean" || !Array.isArray(r.membership_ids)) return null;
  if (!r.membership_ids.every((x) => typeof x === "string")) return null;
  return { uses_clock: r.uses_clock, membership_ids: r.membership_ids as string[] };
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

// ------------------------------------------------------------------ corte: propinas y envío

/** Tope de presentes que acepta la acción de cierre. */
export const MAX_TIP_PRESENT = 200;

/** Presentes que cuentan: marcados que siguen en un área activa (solo `staff`), sin repetir. */
export function validPresentIds(present: string[], config: TipConfig | null, members: TipMember[]): string[] {
  if (!config || config.mode !== "staff") return [];
  const valid = new Set(presentGroups(config, members).flatMap((g) => g.members.map((m) => m.membership_id)));
  return [...new Set(present)].filter((id) => valid.has(id));
}

export type CloseInput = {
  shiftId: string;
  counted: CountedCents;
  note: string;
  tipMembers: string[];
};

/** La nota del corte no admite tabuladores, saltos de línea ni otros caracteres de control (igual que la base). */
export function noteError(note: string): "control" | null {
  return hasControlChars(note) ? "control" : null;
}

export type BuildCloseResult =
  | { ok: true; input: CloseInput }
  | { ok: false; reason: "counted"; invalid: PaymentMethod[] }
  | { ok: false; reason: "note" }
  | { ok: false; reason: "too_many_present" };

/**
 * Lo que se manda al cerrar: los tres importes ya validados y solo los presentes vigentes. No
 * hay envío con campos vacíos o inválidos ni con más presentes de los que acepta la acción.
 */
export function buildCloseInput(
  shiftId: string,
  text: CountedText,
  note: string,
  present: string[],
  config: TipConfig | null,
  members: TipMember[],
): BuildCloseResult {
  const amounts = countedAmounts(text);
  if (!amounts.ok) return { ok: false, reason: "counted", invalid: amounts.invalid };
  if (noteError(note) !== null) return { ok: false, reason: "note" };
  const tipMembers = validPresentIds(present, config, members);
  if (tipMembers.length > MAX_TIP_PRESENT) return { ok: false, reason: "too_many_present" };
  return { ok: true, input: { shiftId, counted: amounts.counted, note, tipMembers } };
}

/** Nombres de quienes están en un área activa pero no están marcados como presentes. */
export function absentNames(config: TipConfig | null, members: TipMember[], present: string[]): string[] {
  if (!config) return [];
  const here = new Set(present);
  return presentGroups(config, members)
    .flatMap((g) => g.members)
    .filter((m) => !here.has(m.membership_id))
    .map((m) => m.name);
}

/** Huella de lo que decide el reparto: modo y, en `staff`, áreas activas y sus empleados. */
export function tipSignature(config: TipConfig, members: TipMember[]): string {
  if (config.mode !== "staff") return "business";
  const groups = presentGroups(config, members).map((g) => [
    g.areaId,
    g.shareBps,
    g.members.map((m) => m.membership_id).sort(),
  ]);
  return JSON.stringify(["staff", groups]);
}

/**
 * Compara lo cargado con una lectura fresca: si el modo, las áreas, los empleados o la propuesta
 * del reloj checador cambiaron, devuelve los presentes reconstruidos para descartar la
 * confirmación. Se conserva la marca de quien ya estaba y cuya propuesta no cambió (el ajuste
 * manual sigue siendo decisión de quien cierra); quien aparece nuevo o a quien el reloj acaba de
 * mover entra con la propuesta fresca.
 */
export function reconcileTipContext(
  loaded: { config: TipConfig | null; members: TipMember[]; present: string[]; clocked: ClockedMembers | null },
  fresh: { config: TipConfig; members: TipMember[]; clocked: ClockedMembers | null },
): { changed: boolean; present: string[] } {
  const before = loaded.config ? proposePresent(loaded.config, loaded.members, loaded.clocked) : null;
  const after = proposePresent(fresh.config, fresh.members, fresh.clocked);
  const same =
    loaded.config !== null &&
    before !== null &&
    tipSignature(loaded.config, loaded.members) === tipSignature(fresh.config, fresh.members) &&
    before.source === after.source &&
    [...before.present].sort().join("|") === [...after.present].sort().join("|");
  if (same) return { changed: false, present: loaded.present };
  const known = new Set(
    loaded.config
      ? presentGroups(loaded.config, loaded.members).flatMap((g) => g.members.map((m) => m.membership_id))
      : [],
  );
  const wasProposed = new Set(before?.present ?? []);
  const nowProposed = new Set(after.present);
  const marked = new Set(loaded.present);
  const next = presentGroups(fresh.config, fresh.members)
    .flatMap((g) => g.members.map((m) => m.membership_id))
    .filter((id) => (known.has(id) && wasProposed.has(id) === nowProposed.has(id) ? marked.has(id) : nowProposed.has(id)));
  return { changed: true, present: next };
}

/** Guarda de orden: solo la última petición iniciada puede aplicar su respuesta. */
export function makeLatestGuard(): { next: () => number; isLatest: (n: number) => boolean } {
  let last = 0;
  return {
    next: () => ++last,
    isLatest: (n) => n === last,
  };
}

// ------------------------------------------------------------------ reparto previsto

/**
 * Reparto proporcional como `_prorate` de la base: a cada peso `floor(importe × peso / suma)` y
 * los centavos sobrantes, de uno en uno, a los de mayor residuo (empates por posición).
 */
export function prorate(amount: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const parts = weights.map((w) => ({ q: Math.floor((amount * w) / sum), r: (amount * w) % sum }));
  let left = amount - parts.reduce((a, p) => a + p.q, 0);
  const order = parts.map((_, i) => i).sort((a, b) => parts[b].r - parts[a].r || a - b);
  const out = parts.map((p) => p.q);
  for (const i of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

export type TipPreviewRow = {
  areaId: string;
  areaName: string;
  shareBps: number;
  amountCents: number;
  presentCount: number;
};

/**
 * Lo que el corte repartirá por área con las propinas del turno y los presentes marcados (solo
 * `staff`; vacío con `business`, sin áreas activas o con todas en 0 %, como la base). Es solo
 * para mostrar antes de confirmar: el reparto definitivo lo calcula y congela la base.
 */
export function previewTipShares(
  tipsCents: number,
  config: TipConfig | null,
  members: TipMember[],
  present: string[],
): TipPreviewRow[] {
  if (!config || config.mode !== "staff") return [];
  const groups = presentGroups(config, members);
  if (groups.reduce((a, g) => a + g.shareBps, 0) <= 0) return [];
  const here = new Set(validPresentIds(present, config, members));
  const parts = prorate(
    tipsCents,
    groups.map((g) => g.shareBps),
  );
  return groups.map((g, i) => ({
    areaId: g.areaId,
    areaName: g.areaName,
    shareBps: g.shareBps,
    amountCents: parts[i],
    presentCount: g.members.filter((m) => here.has(m.membership_id)).length,
  }));
}
