// Formulario del programa de sellos (pantalla /clientes/programa). Puro: lo que la persona teclea
// (texto) ↔ `ProgramConfig`. Los rangos son los de `parseProgramInput` y de la base (0058).
import { parsePesosToCents } from "@/lib/catalog/money";
import type { ProgramConfig, TargetSet } from "./program";

export type ProgramFormState = {
  active: boolean;
  stampsRequired: string;
  /** Tope de la pieza gratis en pesos; vacío = sin tope. */
  rewardCap: string;
  maxRewardsPerOrder: string;
  maxStampsPerOrder: string;
  /** Vigencia en días; vacío = sin vencimiento. */
  stampsExpireDays: string;
  promoItemsEarn: boolean;
  rewardItemsEarn: boolean;
  sameSaleRedeem: boolean;
  earn: TargetSet;
  reward: TargetSet;
};

export type ProgramFormError =
  | "stampsRequired"
  | "rewardCap"
  | "maxRewards"
  | "maxStamps"
  | "expireDays"
  | "earnRequired"
  | "tooMany";

const MAX_TARGETS = 500;
const MAX_CAP_CENTS = 10_000_000;

const centsToPesos = (cents: number): string =>
  cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);

export function programFormFrom(c: ProgramConfig): ProgramFormState {
  return {
    active: c.active,
    stampsRequired: String(c.stampsRequired),
    rewardCap: c.rewardCapCents === null ? "" : centsToPesos(c.rewardCapCents),
    maxRewardsPerOrder: String(c.maxRewardsPerOrder),
    maxStampsPerOrder: String(c.maxStampsPerOrder),
    stampsExpireDays: c.stampsExpireDays === null ? "" : String(c.stampsExpireDays),
    promoItemsEarn: c.promoItemsEarn,
    rewardItemsEarn: c.rewardItemsEarn,
    sameSaleRedeem: c.sameSaleRedeem,
    earn: { products: [...c.earn.products], categories: [...c.earn.categories] },
    reward: { products: [...c.reward.products], categories: [...c.reward.categories] },
  };
}

/** Entero escrito con cifras dentro del rango, o null. */
function intText(s: string, min: number, max: number): number | null {
  const t = s.trim();
  if (!/^\d{1,5}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}

export function programFormToConfig(
  f: ProgramFormState,
): { ok: true; config: ProgramConfig } | { ok: false; errors: ProgramFormError[] } {
  const errors: ProgramFormError[] = [];
  const stampsRequired = intText(f.stampsRequired, 1, 100);
  if (stampsRequired === null) errors.push("stampsRequired");
  const maxRewardsPerOrder = intText(f.maxRewardsPerOrder, 1, 10);
  if (maxRewardsPerOrder === null) errors.push("maxRewards");
  const maxStampsPerOrder = intText(f.maxStampsPerOrder, 1, 100);
  if (maxStampsPerOrder === null) errors.push("maxStamps");

  let rewardCapCents: number | null = null;
  if (f.rewardCap.trim() !== "") {
    const cents = parsePesosToCents(f.rewardCap);
    if (cents === null || cents < 1 || cents > MAX_CAP_CENTS) errors.push("rewardCap");
    else rewardCapCents = cents;
  }
  let stampsExpireDays: number | null = null;
  if (f.stampsExpireDays.trim() !== "") {
    stampsExpireDays = intText(f.stampsExpireDays, 1, 3650);
    if (stampsExpireDays === null) errors.push("expireDays");
  }

  const lists = [f.earn.products, f.earn.categories, f.reward.products, f.reward.categories];
  if (lists.some((l) => l.length > MAX_TARGETS)) errors.push("tooMany");
  if (f.active && f.earn.products.length + f.earn.categories.length === 0) errors.push("earnRequired");

  if (errors.length > 0 || stampsRequired === null || maxRewardsPerOrder === null || maxStampsPerOrder === null) {
    return { ok: false, errors };
  }
  const uniq = (l: string[]) => [...new Set(l)];
  return {
    ok: true,
    config: {
      active: f.active,
      stampsRequired,
      rewardCapCents,
      maxRewardsPerOrder,
      maxStampsPerOrder,
      stampsExpireDays,
      promoItemsEarn: f.promoItemsEarn,
      rewardItemsEarn: f.rewardItemsEarn,
      sameSaleRedeem: f.sameSaleRedeem,
      earn: { products: uniq(f.earn.products), categories: uniq(f.earn.categories) },
      reward: { products: uniq(f.reward.products), categories: uniq(f.reward.categories) },
    },
  };
}
