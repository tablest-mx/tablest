// Cálculos puros de la pantalla "Insumos y precios" (sin imports de servidor: sirve en cliente).
// Costos en centésimas de centavo (cc) por unidad base; dinero a mostrar en centavos.

import { validateName } from "../catalog/validate";
import { parsePesosToCents } from "../catalog/money";
import { roundHalfUp } from "./int";
import { formatQty, parseQty } from "./units";

const MAX_LABEL = 60;
const MAX_FACTOR = 1_000_000;
const MAX_YIELD_BPS = 100000;

/**
 * Costo de UNA presentación de compra en centavos: costo por unidad base (cc) × factor ÷ 100,
 * mitades hacia arriba. Null sin costo, o si no cabe en un entero seguro (nunca un número falso).
 */
export function purchaseCostCents(costCc: number | null, purchaseFactor: number): number | null {
  if (costCc === null || !Number.isSafeInteger(costCc) || costCc < 0) return null;
  if (!Number.isSafeInteger(purchaseFactor) || purchaseFactor < 1) return null;
  const cents = roundHalfUp(BigInt(costCc) * BigInt(purchaseFactor), BigInt(100));
  const n = Number(cents);
  return Number.isSafeInteger(n) ? n : null;
}

/** Valor absoluto de la variación en %, sin signo: entero desde 10 %, un decimal por debajo ("18", "5.3"). */
export function formatVariationPct(bps: number, locale: "es" | "en"): string {
  const abs = Math.abs(bps);
  const digits = abs >= 1000 ? 0 : 1;
  return new Intl.NumberFormat(locale === "es" ? "es-MX" : "en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(abs / 100);
}

/** Fecha corta de una marca de tiempo ISO; "—" si no es una fecha válida. */
export function formatDay(iso: string, locale: "es" | "en"): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return new Intl.DateTimeFormat(locale === "es" ? "es-MX" : "en-US", { dateStyle: "medium" }).format(d);
}

export type QuoteCheck =
  | { ok: true; purchaseCostCents: number; purchaseQty: string }
  | { ok: false; totalInvalid: boolean; qtyInvalid: boolean };

/** Precio total (en pesos, texto) y cantidad de presentaciones: ambos deben ser mayores a cero. */
export function validateQuote(total: string, qty: string): QuoteCheck {
  const cents = parsePesosToCents(total);
  const milli = parseQty(qty);
  const totalInvalid = cents === null || cents < 1;
  const qtyInvalid = milli === null;
  if (totalInvalid || qtyInvalid) return { ok: false, totalInvalid, qtyInvalid };
  return { ok: true, purchaseCostCents: cents, purchaseQty: formatQty(milli) };
}

/** Rendimiento en % (texto) → bps. Vacío = sin merma (null). Acepta hasta 2 decimales, de 0.01 a 1000 %. */
export function parseYieldPct(text: string): { ok: true; bps: number | null } | { ok: false } {
  const s = text.trim();
  if (s === "") return { ok: true, bps: null };
  const m = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(s);
  if (!m) return { ok: false };
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps >= 1 && bps <= MAX_YIELD_BPS ? { ok: true, bps } : { ok: false };
}

export type ItemFormCheck =
  | { ok: true; name: string; purchaseLabel: string; purchaseFactor: number; yieldBps: number | null }
  | { ok: false; nameInvalid: boolean; labelInvalid: boolean; factorInvalid: boolean; yieldInvalid: boolean };

export function validateItemForm(v: { name: string; purchaseLabel: string; purchaseFactor: string; yieldPct: string }): ItemFormCheck {
  const name = validateName(v.name);
  const label = v.purchaseLabel.trim();
  const labelOk = label.length >= 1 && label.length <= MAX_LABEL && !/\p{Cc}/u.test(label);
  const factor = /^\d{1,7}$/.test(v.purchaseFactor.trim()) ? Number(v.purchaseFactor.trim()) : 0;
  const factorOk = factor >= 1 && factor <= MAX_FACTOR;
  const y = parseYieldPct(v.yieldPct);
  if (name === null || !labelOk || !factorOk || !y.ok) {
    return { ok: false, nameInvalid: name === null, labelInvalid: !labelOk, factorInvalid: !factorOk, yieldInvalid: !y.ok };
  }
  return { ok: true, name, purchaseLabel: label, purchaseFactor: factor, yieldBps: y.bps };
}

/** bps → texto de % para el campo ("8000" → "80", "9250" → "92.5"). */
export function yieldBpsToText(bps: number | null): string {
  if (bps === null) return "";
  return formatQty(bps * 10); // bps/100 con hasta 2 decimales: reutiliza el formato de milésimas
}
