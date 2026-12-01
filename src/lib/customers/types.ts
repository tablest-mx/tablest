// Tipos del servicio de clientes (caja). Puro. El teléfono completo nunca aparece aquí:
// solo `phoneLast4` (se muestra "••••1234").
import type { TotalsChange } from "@/lib/orders/service";

export type CustomerSummary = {
  id: string;
  displayName: string | null;
  phoneLast4: string | null;
  isStaff: boolean;
  balance: number;
  stamps: number;
  stampsRequired: number;
  programActive: boolean;
};

export type OrderLoyaltyState = {
  programActive: boolean;
  stampsRequired: number;
  customer: CustomerSummary | null;
  /** null si no hay cliente, está anonimizado o el programa está apagado. */
  redeem: RedeemState | null;
};

export type RedeemOption = { itemId: string; amountCents: number };

export type RedeemState = {
  available: number;
  reserved: number;
  rewardsInOrder: number;
  maxRewardsPerOrder: number;
  canRedeem: boolean;
  options: RedeemOption[];
};

export type RewardChange = TotalsChange & { rewardId: string; amountCents: number };

export type SaleStamps = { stamps: number; required: number };
