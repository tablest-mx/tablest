// Ayudas puras de la pantalla "Existencias" (sin imports de servidor: sirven en cliente).

import { suggestedBuyMilli } from "./stock";
import type { ShoppingRow, StockRow } from "./types";
import { formatQty } from "./units";
import { parseQtyOrZero } from "./validate";

export type LevelsCheck =
  | { ok: true; minQty: string | null; parQty: string | null }
  | { ok: false; minInvalid: boolean; parInvalid: boolean; orderInvalid: boolean };

/** Mínimo y par escritos a mano: vacío = sin nivel; 0 vale; el par no baja del mínimo. */
export function validateLevels(min: string, par: string): LevelsCheck {
  const read = (s: string): { text: string | null; milli: number | null; bad: boolean } => {
    const text = s.trim();
    if (text === "") return { text: null, milli: null, bad: false };
    const milli = parQtyOrBad(text);
    return milli === null ? { text, milli: null, bad: true } : { text, milli, bad: false };
  };
  const a = read(min);
  const b = read(par);
  const orderInvalid = !a.bad && !b.bad && a.milli !== null && b.milli !== null && b.milli < a.milli;
  if (a.bad || b.bad || orderInvalid) return { ok: false, minInvalid: a.bad, parInvalid: b.bad, orderInvalid };
  return { ok: true, minQty: a.text, parQty: b.text };
}

const parQtyOrBad = (text: string) => parseQtyOrZero(text);

/** Renglones de la lista de compras sugerida: par - existencia de lo que está bajo el mínimo. */
export function shoppingRowsOf(rows: readonly StockRow[]): ShoppingRow[] {
  const out: ShoppingRow[] = [];
  for (const s of rows) {
    const buyMilli = suggestedBuyMilli(s.qtyMilli, s.minQtyMilli, s.parQtyMilli);
    if (buyMilli > 0) out.push({ itemId: s.itemId, name: s.name, buyMilli, unitLabel: s.baseUnit });
  }
  return out;
}

/** Texto plano para copiar (WhatsApp), con el encabezado y las unidades en el idioma de la pantalla. */
export function stockText(title: string, rows: readonly ShoppingRow[], unit: (u: string) => string): string {
  if (rows.length === 0) return "";
  return [title, ...rows.map((r) => `- ${r.name}: ${formatQty(r.buyMilli)} ${unit(r.unitLabel)}`)].join("\n");
}
