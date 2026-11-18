// Lógica pura del tablero de cocina (sin React ni servidor): tipos de tarjeta, orden, tiempos,
// urgencia, acciones y la conversión del JSON de `kitchen_board` (0043) a tarjetas.
import { takeoutLabel } from "@/lib/orders/tables-view";

export type KitchenStatus = "new" | "preparing" | "ready";
export const KITCHEN_STATUSES: readonly KitchenStatus[] = ["new", "preparing", "ready"];

export type KitchenLine = {
  name: string;
  qty: number;
  note: string | null;
  /** Opciones elegidas, ya como texto ("Guisado: Rajas"). */
  options: string[];
  /** Línea anulada después de enviarse: se muestra tachada. */
  voided: boolean;
};

export type KitchenCard = {
  orderId: string;
  round: number;
  /** Mesa o "Para llevar N · Cliente", ya traducido. */
  label: string;
  sentAt: string;
  /** Hora en que se marcó lista (null si no lo está): ordena la franja de entregadas. */
  readyAt: string | null;
  status: KitchenStatus;
  version: number;
  lines: KitchenLine[];
};

/** Minutos desde el envío a partir de los cuales la tarjeta se marca "tarde" y "muy tarde". */
export const LATE_MINUTES = 10;
export const OVERDUE_MINUTES = 20;
/** Cuántas rondas listas se muestran en la franja de entregadas (las más recientes). */
export const READY_LIMIT = 20;

export type Urgency = "normal" | "late" | "overdue";

export const isKitchenStatus = (s: unknown): s is KitchenStatus =>
  typeof s === "string" && (KITCHEN_STATUSES as readonly string[]).includes(s);

const time = (iso: string | null) => {
  const t = iso === null ? Number.NaN : Date.parse(iso);
  return Number.isNaN(t) ? null : t;
};

/** La ronda más antigua primero; empate por cuenta y ronda. Devuelve una copia. */
export function sortCards(cards: readonly KitchenCard[]): KitchenCard[] {
  return [...cards].sort(
    (x, y) =>
      (time(x.sentAt) ?? 0) - (time(y.sentAt) ?? 0) ||
      (x.orderId < y.orderId ? -1 : x.orderId > y.orderId ? 1 : 0) ||
      x.round - y.round,
  );
}

/** Minutos completos desde `sentAt` hasta `now`; nunca negativo; fecha inválida = 0. */
export function elapsedMinutes(sentAt: string, now: Date | number): number {
  const sent = time(sentAt);
  const at = typeof now === "number" ? now : now.getTime();
  if (sent === null || Number.isNaN(at)) return 0;
  return Math.max(0, Math.floor((at - sent) / 60_000));
}

/** normal (< 10 min), late (10 a 19 min), overdue (20 min o más). */
export function urgency(minutes: number): Urgency {
  if (!Number.isFinite(minutes)) return "normal";
  if (minutes >= OVERDUE_MINUTES) return "overdue";
  if (minutes >= LATE_MINUTES) return "late";
  return "normal";
}

export type KitchenAction = { to: KitchenStatus; labelKey: string };

/** Botón principal de la tarjeta: Nueva → Empezar; En preparación → Lista; Lista: ninguno. */
export function nextAction(status: KitchenStatus): KitchenAction | null {
  if (status === "new") return { to: "preparing", labelKey: "start" };
  if (status === "preparing") return { to: "ready", labelKey: "ready" };
  return null;
}

/** Deshacer un paso: Lista → En preparación → Nueva; Nueva: nada que deshacer. */
export function undoAction(status: KitchenStatus): KitchenAction | null {
  if (status === "ready") return { to: "preparing", labelKey: "undo" };
  if (status === "preparing") return { to: "new", labelKey: "undo" };
  return null;
}

/**
 * Pendientes (nuevas y en preparación, la más antigua primero) y entregadas (listas, la más
 * reciente primero, solo las `READY_LIMIT` más recientes).
 */
export function splitBoard(cards: readonly KitchenCard[]): { open: KitchenCard[]; ready: KitchenCard[] } {
  const open = sortCards(cards.filter((c) => c.status !== "ready"));
  const ready = sortCards(cards.filter((c) => c.status === "ready"))
    .sort((x, y) => (time(y.readyAt) ?? -Infinity) - (time(x.readyAt) ?? -Infinity) || 0)
    .slice(0, READY_LIMIT);
  return { open, ready };
}

/** Palabras ya traducidas para la etiqueta (`caja.takeoutWord` y el respaldo de mesa). */
export type LabelWords = { takeout: string; tableFallback: string };

export type RawLabel = {
  kind: string;
  table_name: string | null;
  takeout_number: number | null;
  customer_name: string | null;
};

/** Título de la tarjeta, igual que en la cuenta: la mesa por su nombre, o "Para llevar N · Cliente". */
export function cardLabel(raw: RawLabel, words: LabelWords): string {
  if (raw.kind === "takeout") return takeoutLabel(raw, words.takeout);
  const name = raw.table_name?.trim();
  return name ? name : words.tableFallback;
}

/** Opción con su sección, como en la cuenta ("Guisado: Rajas"). */
export function optionText(m: { name: string; section_name: string | null }): string {
  return m.section_name ? `${m.section_name}: ${m.name}` : m.name;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : null);
const intOrNull = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);

function parseLine(v: unknown): KitchenLine | null {
  if (!isObj(v)) return null;
  const name = str(v.name);
  const qty = intOrNull(v.qty);
  if (name === null || qty === null) return null;
  const note = str(v.note)?.trim() || null;
  const options = Array.isArray(v.modifiers)
    ? v.modifiers.flatMap((m) =>
        isObj(m) && typeof m.name === "string" ? [optionText({ name: m.name, section_name: str(m.section_name) })] : [],
      )
    : [];
  return { name, qty, note, options, voided: v.voided === true };
}

/**
 * JSON de `kitchen_board` a tarjetas (en el orden de la base: la más antigua primero). Un
 * elemento mal formado se descarta en vez de pintarse a medias.
 */
export function parseBoard(data: unknown, words: LabelWords): KitchenCard[] {
  if (!Array.isArray(data)) return [];
  const out: KitchenCard[] = [];
  for (const v of data) {
    if (!isObj(v)) continue;
    const orderId = str(v.order_id);
    const round = intOrNull(v.round);
    const version = intOrNull(v.version);
    const sentAt = str(v.sent_at);
    if (orderId === null || round === null || version === null || sentAt === null || !isKitchenStatus(v.status)) continue;
    const label = cardLabel(
      {
        kind: str(v.kind) ?? "",
        table_name: str(v.table_name),
        takeout_number: intOrNull(v.takeout_number),
        customer_name: str(v.customer_name),
      },
      words,
    );
    const lines = Array.isArray(v.lines) ? v.lines.flatMap((l) => parseLine(l) ?? []) : [];
    out.push({ orderId, round, label, sentAt, readyAt: str(v.ready_at), status: v.status, version, lines });
  }
  return out;
}
