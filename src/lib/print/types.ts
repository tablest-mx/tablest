// Tipos y etiquetas de los tickets (Impresión, Tarea 2). Puro: las etiquetas es/en viven aquí, sin
// next-intl, para que los tickets se armen igual en servidor, cliente y pruebas.

export type TicketLine = {
  text: string;
  style?: "bold" | "big";
  align?: "left" | "center" | "right";
};

export type TicketLocale = "es" | "en";

/** Datos de contexto que arma quien llama (la mesa ya traducida, la hora y el idioma). */
export type TicketCtx = {
  /** "Mesa 5", "Para llevar 3 · Ana": ya traducido por quien llama. */
  label: string;
  locale: TicketLocale;
  now: Date;
  /** Quién tomó la cuenta, si se conoce. */
  waiter?: string | null;
  /** Zona horaria de las fechas; sin ella, la del equipo que imprime. */
  timeZone?: string;
  /** Sellos del cliente ligado a la venta (solo el recibo); sin cliente o sin programa, null. */
  stamps?: { count: number; required: number } | null;
};

/** `reprint`: la pide un botón de reimprimir (no el envío ni el cobro): se marca REIMPRESA. */
export type ComandaCtx = TicketCtx & { cols: number; reprint?: boolean };

type Labels = {
  round: (n: number) => string;
  reprint: string;
  waiter: string;
  note: string;
  account: string;
  folio: string;
  customer: string;
  gross: string;
  discount: string;
  subtotal: string;
  tax: string;
  total: string;
  tip: string;
  grandTotal: string;
  payments: string;
  received: string;
  change: string;
  reference: string;
  refunds: string;
  refunded: string;
  refundedTip: string;
  reason: string;
  reward: string;
  stamps: (count: number, required: number) => string;
  rewardReady: string;
  methods: { cash: string; card: string; transfer: string };
  testTitle: string;
  testWidth: (mm: number, cols: number) => string;
  testItem: string;
  testHint: string;
};

export const LABELS: Record<TicketLocale, Labels> = {
  es: {
    round: (n) => `Ronda ${n}`,
    reprint: "REIMPRESA",
    waiter: "Atendió",
    note: "Nota",
    account: "CUENTA",
    folio: "Folio",
    customer: "Cliente",
    gross: "Importe",
    discount: "Descuento",
    subtotal: "Subtotal",
    tax: "IVA incluido",
    total: "Total",
    tip: "Propina",
    grandTotal: "Total con propina",
    payments: "Pagos",
    received: "Recibido",
    change: "Cambio",
    reference: "Ref",
    refunds: "Reembolsos",
    refunded: "Reembolsado",
    refundedTip: "Propina reembolsada",
    reason: "Motivo",
    reward: "Recompensa",
    stamps: (c, n) => `Sellos: ${c}/${n}`,
    rewardReady: "Premio disponible",
    methods: { cash: "Efectivo", card: "Tarjeta", transfer: "Transferencia" },
    testTitle: "TICKET DE PRUEBA",
    testWidth: (mm, cols) => `Papel ${mm} mm, ${cols} columnas`,
    testItem: "Producto de ejemplo",
    testHint: "Si ves completos los dos bordes < >, el papel y los márgenes están bien.",
  },
  en: {
    round: (n) => `Round ${n}`,
    reprint: "REPRINT",
    waiter: "Server",
    note: "Note",
    account: "CHECK",
    folio: "Receipt",
    customer: "Customer",
    gross: "Amount",
    discount: "Discount",
    subtotal: "Subtotal",
    tax: "Tax included",
    total: "Total",
    tip: "Tip",
    grandTotal: "Total with tip",
    payments: "Payments",
    received: "Received",
    change: "Change",
    reference: "Ref",
    refunds: "Refunds",
    refunded: "Refunded",
    refundedTip: "Tip refunded",
    reason: "Reason",
    reward: "Reward",
    stamps: (c, n) => `Stamps: ${c}/${n}`,
    rewardReady: "Reward available",
    methods: { cash: "Cash", card: "Card", transfer: "Transfer" },
    testTitle: "TEST TICKET",
    testWidth: (mm, cols) => `Paper ${mm} mm, ${cols} columns`,
    testItem: "Sample item",
    testHint: "If both < > edges are fully visible, the paper and margins are right.",
  },
};
