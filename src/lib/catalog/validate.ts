// Validaciones que reflejan los CHECK de la base (0012_catalog_promotions.sql). Sin imports de servidor.

export function validateName(name: string): string | null {
  const t = name.trim();
  // Un nombre hecho solo de caracteres de formato (p. ej. U+200B) se ve vacío: se rechaza.
  if (t.replace(/\p{Cf}/gu, "").trim() === "") return null;
  return t.length >= 1 && t.length <= 120 ? t : null;
}

export function validateGroup(g: { minSelect: number; maxSelect: number }): boolean {
  return (
    Number.isInteger(g.minSelect) &&
    Number.isInteger(g.maxSelect) &&
    g.minSelect >= 0 &&
    g.maxSelect >= 1 &&
    g.minSelect <= g.maxSelect
  );
}

/** Secciones requeridas sin precio, en el orden de `sectionIdsRequired` y sin repetidos. */
export function missingSectionPrices(sectionIdsRequired: string[], priced: string[]): string[] {
  const have = new Set(priced);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of sectionIdsRequired) {
    if (have.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export type PromotionInput = {
  name: string;
  kind: "x_for_y" | "n_for_price";
  buyQty?: number;
  payQty?: number;
  qty?: number;
  priceCents?: number;
  daysOfWeek: number[];
  timeFrom?: string | null;
  timeTo?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  priority?: number;
  combinable?: boolean;
};

export type PromotionError = "name" | "kind" | "kind_fields" | "days" | "time_window" | "validity";

const isInt = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n);
const absent = (v: unknown) => v === undefined || v === null;

function minutes(t: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function dateKey(d: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return null;
  const [y, mo, da] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, da));
  const ok = dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === da;
  return ok ? d : null; // ISO con ceros: el orden lexicográfico es el cronológico
}

export function validatePromotion(p: PromotionInput): PromotionError[] {
  const errors: PromotionError[] = [];

  if (validateName(p.name) === null) errors.push("name");

  if (p.kind === "x_for_y") {
    const ok =
      isInt(p.buyQty) && isInt(p.payQty) && p.payQty >= 1 && p.buyQty > p.payQty &&
      absent(p.qty) && absent(p.priceCents);
    if (!ok) errors.push("kind_fields");
  } else if (p.kind === "n_for_price") {
    const ok =
      isInt(p.qty) && isInt(p.priceCents) && p.qty >= 2 && p.priceCents >= 0 &&
      absent(p.buyQty) && absent(p.payQty);
    if (!ok) errors.push("kind_fields");
  } else {
    errors.push("kind");
  }

  const d = p.daysOfWeek;
  const daysOk =
    Array.isArray(d) && d.length >= 1 && d.every((x) => isInt(x) && x >= 1 && x <= 7) &&
    new Set(d).size === d.length;
  if (!daysOk) errors.push("days");

  const from = p.timeFrom ?? null;
  const to = p.timeTo ?? null;
  if (from !== null || to !== null) {
    const a = from === null ? null : minutes(from);
    const b = to === null ? null : minutes(to);
    if (a === null || b === null || a >= b) errors.push("time_window");
  }

  const vf = p.validFrom ?? null;
  const vt = p.validTo ?? null;
  const f = vf === null ? null : dateKey(vf);
  const t = vt === null ? null : dateKey(vt);
  if ((vf !== null && f === null) || (vt !== null && t === null) || (f !== null && t !== null && f > t)) {
    errors.push("validity");
  }

  return errors;
}
