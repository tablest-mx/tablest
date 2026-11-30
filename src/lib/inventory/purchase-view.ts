// Cálculos puros de la pantalla "Compras" (sin imports de servidor: sirve en cliente).
// Costos en centésimas de centavo (cc) por unidad base; dinero en centavos.

import { parsePesosToCents } from "../catalog/money";
import { changeBps } from "./price-change";
import { costPerBaseCcFromMilli, formatQty, parseQty } from "./units";
import type { ItemRow, PurchaseLineInput } from "./types";

export const MAX_REFERENCE = 60;
export const MAX_SUPPLIER = 80;

/** Un renglón en edición: textos tal como los escribe la persona. */
export type PurchaseDraftLine = { key: string; itemId: string; qty: string; total: string };

/** Total de la entrada: suma de los renglones con importe válido (los demás aún no cuentan). */
export function purchaseTotalCents(lines: readonly PurchaseDraftLine[]): number {
  let sum = 0;
  for (const l of lines) {
    const cents = parsePesosToCents(l.total);
    if (cents !== null && cents >= 1) sum += cents;
  }
  return sum;
}

export type LineOutcome = { costCc: number; prevCostCc: number | null; bps: number | null };

/**
 * Lo que dejó un renglón: costo por unidad base de esta compra y su variación contra el último
 * costo conocido del insumo (la misma cuenta que hace la base). Null si la cantidad o el costo no
 * dan un resultado válido.
 */
export function lineOutcome(item: ItemRow, qtyText: string, totalCostCents: number): LineOutcome | null {
  const milli = parseQty(qtyText);
  if (milli === null || !Number.isSafeInteger(totalCostCents) || totalCostCents < 1) return null;
  try {
    const costCc = costPerBaseCcFromMilli(totalCostCents, milli, item.purchaseFactor);
    if (costCc < 1) return null;
    return { costCc, prevCostCc: item.lastCostCc, bps: changeBps(item.lastCostCc, costCc) };
  } catch {
    return null;
  }
}

export type LineFlags = { itemInvalid: boolean; qtyInvalid: boolean; totalInvalid: boolean };

export type PurchaseFormCheck =
  | { ok: true; supplier: string | null; reference: string | null; lines: PurchaseLineInput[] }
  | { ok: false; noLines: boolean; supplierInvalid: boolean; referenceInvalid: boolean; lines: Record<string, LineFlags> };

const optText = (v: string, max: number): string | null | undefined => {
  const t = v.trim();
  if (t === "") return null;
  return t.length <= max && !/\p{Cc}/u.test(t) ? t : undefined;
};

/** Valida la entrada completa; marca por renglón qué campo falla. Un insumo no puede repetirse. */
export function validatePurchaseForm(v: {
  lines: readonly PurchaseDraftLine[];
  supplier: string;
  reference: string;
  items: readonly ItemRow[];
}): PurchaseFormCheck {
  const supplier = optText(v.supplier, MAX_SUPPLIER);
  const reference = optText(v.reference, MAX_REFERENCE);
  const known = new Set(v.items.map((i) => i.id));
  const seen = new Set<string>();
  const flags: Record<string, LineFlags> = {};
  const clean: PurchaseLineInput[] = [];
  let bad = false;
  for (const l of v.lines) {
    const milli = parseQty(l.qty);
    const cents = parsePesosToCents(l.total);
    const itemInvalid = !known.has(l.itemId) || seen.has(l.itemId);
    const f: LineFlags = { itemInvalid, qtyInvalid: milli === null, totalInvalid: cents === null || cents < 1 };
    seen.add(l.itemId);
    flags[l.key] = f;
    if (f.itemInvalid || f.qtyInvalid || f.totalInvalid) bad = true;
    else clean.push({ itemId: l.itemId, purchaseQty: formatQty(milli as number), totalCostCents: cents as number });
  }
  const noLines = v.lines.length === 0;
  if (noLines || bad || supplier === undefined || reference === undefined) {
    return { ok: false, noLines, supplierInvalid: supplier === undefined, referenceInvalid: reference === undefined, lines: flags };
  }
  return { ok: true, supplier, reference, lines: clean };
}
