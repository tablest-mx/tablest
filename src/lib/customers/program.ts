// Configuración del programa de sellos (lado TS). Puro: lo usan el servicio de administración,
// las acciones y las pantallas. Los rangos son los mismos que los `check` de `loyalty_programs`
// y de `loyalty_program_save` (0058); la base vuelve a validar.
import { isUuid } from "@/lib/catalog/service-core";

export type TargetSet = { products: string[]; categories: string[] };

export type ProgramConfig = {
  active: boolean;
  stampsRequired: number;
  rewardCapCents: number | null;
  maxRewardsPerOrder: number;
  maxStampsPerOrder: number;
  stampsExpireDays: number | null;
  promoItemsEarn: boolean;
  rewardItemsEarn: boolean;
  sameSaleRedeem: boolean;
  earn: TargetSet;
  reward: TargetSet;
};

/** Los valores por omisión de la tabla: sin fila, el programa está apagado con estos números. */
export const DEFAULT_PROGRAM: ProgramConfig = {
  active: false,
  stampsRequired: 10,
  rewardCapCents: null,
  maxRewardsPerOrder: 1,
  maxStampsPerOrder: 10,
  stampsExpireDays: null,
  promoItemsEarn: true,
  rewardItemsEarn: false,
  sameSaleRedeem: false,
  earn: { products: [], categories: [] },
  reward: { products: [], categories: [] },
};

const MAX_TARGETS = 500;

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

const intIn = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;

/** Entero opcional: null es válido (sin tope / sin vencimiento); fuera de rango, `undefined`. */
const optInt = (v: unknown, min: number, max: number): number | null | undefined =>
  v === null ? null : (intIn(v, min, max) ?? undefined);

/** Lista de UUID en minúsculas sin repetidos (≤ 500), o null si algo no es un UUID. */
function idList(v: unknown): string[] | null {
  if (!Array.isArray(v) || v.length > MAX_TARGETS) return null;
  const out = new Set<string>();
  for (const x of v) {
    if (!isUuid(x)) return null;
    out.add(x.toLowerCase());
  }
  return [...out];
}

function targetSet(v: unknown): TargetSet | null {
  const o = obj(v);
  if (!o) return null;
  const products = idList(o.products);
  const categories = idList(o.categories);
  return products && categories ? { products, categories } : null;
}

/** Forma y rangos de lo que llega de una pantalla; null si algo no cuadra. */
export function parseProgramInput(raw: unknown): ProgramConfig | null {
  const o = obj(raw);
  if (!o) return null;
  const stampsRequired = intIn(o.stampsRequired, 1, 100);
  const maxRewardsPerOrder = intIn(o.maxRewardsPerOrder, 1, 10);
  const maxStampsPerOrder = intIn(o.maxStampsPerOrder, 1, 100);
  const rewardCapCents = optInt(o.rewardCapCents, 1, 10_000_000);
  const stampsExpireDays = optInt(o.stampsExpireDays, 1, 3650);
  const earn = targetSet(o.earn);
  const reward = targetSet(o.reward);
  if (
    typeof o.active !== "boolean" ||
    typeof o.promoItemsEarn !== "boolean" ||
    typeof o.rewardItemsEarn !== "boolean" ||
    typeof o.sameSaleRedeem !== "boolean" ||
    stampsRequired === null ||
    maxRewardsPerOrder === null ||
    maxStampsPerOrder === null ||
    rewardCapCents === undefined ||
    stampsExpireDays === undefined ||
    !earn ||
    !reward
  ) {
    return null;
  }
  if (o.active && earn.products.length + earn.categories.length === 0) return null;
  return {
    active: o.active,
    stampsRequired,
    rewardCapCents,
    maxRewardsPerOrder,
    maxStampsPerOrder,
    stampsExpireDays,
    promoItemsEarn: o.promoItemsEarn,
    rewardItemsEarn: o.rewardItemsEarn,
    sameSaleRedeem: o.sameSaleRedeem,
    earn,
    reward,
  };
}

/** La configuración con las llaves en snake_case que espera `loyalty_program_save`. */
export function toRpcConfig(c: ProgramConfig): Record<string, unknown> {
  return {
    active: c.active,
    stamps_required: c.stampsRequired,
    reward_cap_cents: c.rewardCapCents,
    max_rewards_per_order: c.maxRewardsPerOrder,
    max_stamps_per_order: c.maxStampsPerOrder,
    stamps_expire_days: c.stampsExpireDays,
    promo_items_earn: c.promoItemsEarn,
    reward_items_earn: c.rewardItemsEarn,
    same_sale_redeem: c.sameSaleRedeem,
    earn: { products: c.earn.products, categories: c.earn.categories },
    reward: { products: c.reward.products, categories: c.reward.categories },
  };
}
