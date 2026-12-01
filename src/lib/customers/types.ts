// Tipos del servicio de clientes (caja). Puro. El teléfono completo nunca aparece aquí:
// solo `phoneLast4` (se muestra "••••1234").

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
};

export type SaleStamps = { stamps: number; required: number };
