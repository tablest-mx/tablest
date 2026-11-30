// Ayudas puras de la pantalla "Conteos y mermas" (sin textos: la pantalla traduce).

import { WASTE_REASONS, type WasteReason } from "./stock";
import type { StockRow } from "./types";
import { formatQty, parseQty } from "./units";
import { uuidOf } from "./validate";

/** Tamaño de la lista corta semanal. */
export const WEEKLY_LIST_SIZE = 15;
export const MAX_NOTE_LENGTH = 200;
export const MAX_REASON_LENGTH = 200;

/** Línea anulada que descontó insumos y aún no se revierte. */
export type VoidedLine = { id: string; name: string; qty: number; voidedAt: string | null };

const CONTROL = /[\u0000-\u001f\u007f]/;

export type CountQty = { state: "blank" } | { state: "ok"; milli: number } | { state: "invalid" };

/** Lo que se escribió al contar: vacío = sin contar; "0" vale (se acabó). */
export function parseCountQty(text: string): CountQty {
  if (typeof text !== "string" || text.trim() === "") return { state: "blank" };
  if (/^0+(?:[.,]0{1,3})?$/.test(text.trim())) return { state: "ok", milli: 0 };
  const milli = parseQty(text);
  return milli === null ? { state: "invalid" } : { state: "ok", milli };
}

export type CountLine = {
  itemId: string;
  name: string;
  countedQty: string;
  countedMilli: number;
  expectedMilli: number;
  diffMilli: number;
};

/** Renglones contados (contado − calculado) y los insumos con captura inválida. Lo vacío no se cuenta. */
export function buildCountLines(
  rows: readonly StockRow[],
  entries: Readonly<Record<string, string>>,
): { lines: CountLine[]; invalid: string[] } {
  const lines: CountLine[] = [];
  const invalid: string[] = [];
  for (const r of rows) {
    const text = entries[r.itemId] ?? "";
    const q = parseCountQty(text);
    if (q.state === "blank") continue;
    if (q.state === "invalid") {
      invalid.push(r.itemId);
      continue;
    }
    lines.push({
      itemId: r.itemId,
      name: r.name,
      countedQty: text.trim(),
      countedMilli: q.milli,
      expectedMilli: r.qtyMilli,
      diffMilli: q.milli - r.qtyMilli,
    });
  }
  return { lines, invalid };
}

/** Diferencia con signo: "+1.5", "-2", "0". */
export function formatDiff(diffMilli: number): string {
  return diffMilli > 0 ? `+${formatQty(diffMilli)}` : formatQty(diffMilli);
}

/** Lista corta sugerida: los ~15 insumos de más valor (los sin costo no entran). */
export function defaultShortList(rows: readonly StockRow[]): string[] {
  return rows
    .filter((r) => r.valueCc !== null)
    .sort((a, b) => (b.valueCc ?? 0) - (a.valueCc ?? 0) || a.name.localeCompare(b.name, "es"))
    .slice(0, WEEKLY_LIST_SIZE)
    .map((r) => r.itemId);
}

export type WasteCheck =
  | { ok: true; qty: string; reason: WasteReason; note: string | null }
  | { ok: false; qtyInvalid: boolean; reasonInvalid: boolean; noteInvalid: boolean };

export function validateWaste(qty: string, reason: string, note: string): WasteCheck {
  const qtyInvalid = parseQty(qty) === null;
  const reasonInvalid = !WASTE_REASONS.includes(reason as WasteReason);
  const cleanNote = note.trim();
  const noteInvalid = cleanNote.length > MAX_NOTE_LENGTH || CONTROL.test(cleanNote);
  if (qtyInvalid || reasonInvalid || noteInvalid) return { ok: false, qtyInvalid, reasonInvalid, noteInvalid };
  return { ok: true, qty: qty.trim(), reason: reason as WasteReason, note: cleanNote === "" ? null : cleanNote };
}

export type ReverseCheck =
  | { ok: true; orderItemId: string; reason: string }
  | { ok: false; lineInvalid: boolean; reasonInvalid: boolean };

export function validateReverse(line: string, reason: string): ReverseCheck {
  const orderItemId = uuidOf(line.trim());
  const cleanReason = reason.trim();
  const reasonInvalid = cleanReason === "" || cleanReason.length > MAX_REASON_LENGTH || CONTROL.test(cleanReason);
  if (orderItemId === null || reasonInvalid) return { ok: false, lineInvalid: orderItemId === null, reasonInvalid };
  return { ok: true, orderItemId, reason: cleanReason };
}
