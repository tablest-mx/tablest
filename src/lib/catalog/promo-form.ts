import { formatCents, parsePesosToCents } from "./money";
import { validatePromotion, type PromotionError, type PromotionInput } from "./validate";

// Puro (sin imports de servidor): sirve en el formulario del cliente y en las pruebas.

/** Días ISO: 1 = lunes … 7 = domingo (no el getDay de JS). */
export const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const DAY_NAMES = {
  es: {
    short: ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"],
    long: ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"],
  },
  en: {
    short: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"],
    long: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
  },
} as const;

export function dayName(day: number, locale: "es" | "en", style: "short" | "long" = "short"): string {
  return DAY_NAMES[locale][style][day - 1] ?? "";
}

/** `priority` es el único error propio del formulario (la regla de la base no lo valida como texto). */
export type PromotionFormError = PromotionError | "priority";

export type PromotionForm = {
  name: string;
  kind: "x_for_y" | "n_for_price";
  buyQty: string;
  payQty: string;
  qty: string;
  /** Pesos, como lo escribe la persona ("100", "100.50", "100,50"). */
  price: string;
  /** Siete casillas: índice 0 = lunes … 6 = domingo. */
  days: boolean[];
  timeFrom: string;
  timeTo: string;
  validFrom: string;
  validTo: string;
  priority: string;
  combinable: boolean;
};

/** Formulario vacío; sin ningún día marcado a propósito: la persona elige los días. */
export const emptyPromotionForm = (): PromotionForm => ({
  name: "",
  kind: "x_for_y",
  buyQty: "",
  payQty: "",
  qty: "",
  price: "",
  days: ISO_DAYS.map(() => false),
  timeFrom: "",
  timeTo: "",
  validFrom: "",
  validTo: "",
  priority: "0",
  combinable: false,
});

const strictInt = (s: string): number | undefined => {
  const t = s.trim();
  return /^\d{1,9}$/.test(t) ? Number(t) : undefined;
};
const orNull = (s: string): string | null => (s.trim() === "" ? null : s.trim());
/** `HH:MM` (los inputs time pueden traer segundos). */
const hhmm = (s: string): string | null => {
  const t = s.trim();
  if (t === "") return null;
  return /^\d{2}:\d{2}:\d{2}$/.test(t) ? t.slice(0, 5) : t;
};

/**
 * Convierte el formulario en la entrada del servicio. Los errores son los de `validatePromotion`
 * más `priority`. Un texto numérico mal formado deja el campo ausente y la regla lo reporta
 * como `kind_fields`; nunca se manda una lista de días vacía "para que la base ponga los siete".
 */
export function promotionFormToInput(form: PromotionForm): { input: PromotionInput; errors: PromotionFormError[] } {
  const days = ISO_DAYS.filter((_, i) => form.days[i] === true);
  const input: PromotionInput = {
    name: form.name,
    kind: form.kind,
    daysOfWeek: [...days],
    timeFrom: hhmm(form.timeFrom),
    timeTo: hhmm(form.timeTo),
    validFrom: orNull(form.validFrom),
    validTo: orNull(form.validTo),
    combinable: form.combinable === true,
  };
  if (form.kind === "x_for_y") {
    const buy = strictInt(form.buyQty);
    const pay = strictInt(form.payQty);
    if (buy !== undefined) input.buyQty = buy;
    if (pay !== undefined) input.payQty = pay;
  } else if (form.kind === "n_for_price") {
    const qty = strictInt(form.qty);
    const cents = parsePesosToCents(form.price);
    if (qty !== undefined) input.qty = qty;
    if (cents !== null) input.priceCents = cents;
  }

  const errors: PromotionFormError[] = validatePromotion(input);
  const p = form.priority.trim() === "" ? "0" : form.priority.trim();
  if (/^-?\d{1,6}$/.test(p)) input.priority = Number(p);
  else errors.push("priority");
  return { input, errors };
}

/** Lo inverso para editar: la regla guardada (centavos, HH:MM) vuelve a texto del formulario. */
export function promotionToForm(p: {
  name: string;
  kind: "x_for_y" | "n_for_price";
  buy_qty: number | null;
  pay_qty: number | null;
  qty: number | null;
  price_cents: number | null;
  days_of_week: number[];
  time_from: string | null;
  time_to: string | null;
  valid_from: string | null;
  valid_to: string | null;
  priority: number;
  combinable: boolean;
}): PromotionForm {
  return {
    name: p.name,
    kind: p.kind,
    buyQty: p.buy_qty === null ? "" : String(p.buy_qty),
    payQty: p.pay_qty === null ? "" : String(p.pay_qty),
    qty: p.qty === null ? "" : String(p.qty),
    price: p.price_cents === null ? "" : (p.price_cents / 100).toFixed(2),
    days: ISO_DAYS.map((d) => p.days_of_week.includes(d)),
    timeFrom: p.time_from?.slice(0, 5) ?? "",
    timeTo: p.time_to?.slice(0, 5) ?? "",
    validFrom: p.valid_from ?? "",
    validTo: p.valid_to ?? "",
    priority: String(p.priority),
    combinable: p.combinable,
  };
}

export type DescribablePromotion = {
  kind: "x_for_y" | "n_for_price";
  buy_qty: number | null;
  pay_qty: number | null;
  qty: number | null;
  price_cents: number | null;
  days_of_week: number[];
  time_from: string | null;
  time_to: string | null;
};

function joinDays(days: number[], locale: "es" | "en"): string {
  if (days.length === 7) return locale === "es" ? "Todos los días" : "Every day";
  const names = [...days].sort((a, b) => a - b).map((d) => dayName(d, locale));
  if (names.length < 2) return names.join("");
  const and = locale === "es" ? "y" : "&";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}

/** Resumen de la regla: "3x2 · Mié y Jue", "3 por $100.00 · Mar y Mié" (+ horario si lo hay). */
export function describePromotion(p: DescribablePromotion, locale: "es" | "en"): string {
  const rule =
    p.kind === "x_for_y"
      ? `${p.buy_qty ?? "?"}x${p.pay_qty ?? "?"}`
      : `${p.qty ?? "?"} ${locale === "es" ? "por" : "for"} ${p.price_cents === null ? "?" : formatCents(p.price_cents, locale)}`;
  const parts = [rule, joinDays(p.days_of_week, locale)];
  if (p.time_from && p.time_to) parts.push(`${p.time_from.slice(0, 5)}–${p.time_to.slice(0, 5)}`);
  return parts.join(" · ");
}
