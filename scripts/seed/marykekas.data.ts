/**
 * Menú de Mary Kekas para datos de prueba.
 * Fuente: https://marykekas.com (menú y fotos) — datos al 2026-11-10.
 * Precios en centavos (MXN). Ver el apéndice del spec del Bloque 2.
 */

export const ORG_NAME = "Mary Kekas (prueba)";
export const BRANCH_NAME = "Matriz";
export const OWNER_DISPLAY_NAME = "Mary Kekas (dueña de prueba)";
export const SOURCE_URL = "https://marykekas.com";
export const DATA_DATE = "2026-11-10";

/** Mesas de ejemplo de la sucursal (se crean por nombre; nunca se borran). */
export const TABLE_NAMES = ["Mesa 1", "Mesa 2", "Mesa 3", "Mesa 4", "Mesa 5", "Mesa 6", "Barra"] as const;

export type Section = "Negra" | "Roja" | "Naranja" | "Verde";
export const SECTIONS: readonly Section[] = ["Negra", "Roja", "Naranja", "Verde"];

/** Los 15 guisados, por sección (el orden es el del menú). */
export const GUISADOS: Record<Section, readonly string[]> = {
  Negra: ["Carne asada", "Champiñones"],
  Roja: ["Rajas", "Puerco asado", "Tinga de res"],
  Naranja: ["Pollo asado", "Carne molida", "Tinga de pollo"],
  Verde: [
    "Quesillo",
    "Espinacas",
    "Chorizo",
    "Chicharrón prensado",
    "Papa con chorizo",
    "Chicharrón en salsa verde",
    "Nopales",
  ],
};

export const COMPLEMENTOS = ["Crema", "Lechuga", "Queso fresco", "Aguacate", "Jitomate"] as const;
export const COMPLEMENTO_PRICE_CENTS = 800;

export const GROUPS = {
  guisado: { name: "Guisado", minSelect: 1, maxSelect: 1 },
  guisadoExtra: { name: "Guisado extra", minSelect: 0, maxSelect: 10 },
  complementos: { name: "Complementos extra", minSelect: 0, maxSelect: 5 },
} as const;

export type Family = "ligera" | "pesada";

/** Precio por sección (orden Negra/Roja/Naranja/Verde) según la familia del producto. */
export const FAMILY_PRICES: Record<Family, { guisado: number[]; guisadoExtra: number[] }> = {
  // quesarina, tostada, sope, quesadilla
  ligera: { guisado: [5500, 5000, 4500, 4000], guisadoExtra: [2500, 2000, 1500, 1000] },
  // pambazo, huarache
  pesada: { guisado: [7500, 7000, 6000, 5000], guisadoExtra: [3000, 2500, 2000, 1500] },
};

const IMG = "https://marykekas.com/img";

export const CATEGORIES = [
  { name: "Quesarinas y Tostadas", imageUrl: `${IMG}/tostadas-quesarinas.jpg` },
  { name: "Pambazos y Huaraches", imageUrl: `${IMG}/huaraches-pambazos.jpg` },
  { name: "Sopes y Quesadillas", imageUrl: `${IMG}/sopes-quesadillas.jpg` },
  { name: "Bebidas", imageUrl: `${IMG}/bebidas.jpg` },
] as const;

export const FOOD_PRODUCTS: readonly {
  name: string;
  category: string;
  family: Family;
  imageUrl: string;
}[] = [
  { name: "Quesarina", category: "Quesarinas y Tostadas", family: "ligera", imageUrl: `${IMG}/platillos/quesarina.jpg` },
  { name: "Tostada", category: "Quesarinas y Tostadas", family: "ligera", imageUrl: `${IMG}/platillos/tostada.jpg` },
  { name: "Pambazo", category: "Pambazos y Huaraches", family: "pesada", imageUrl: `${IMG}/platillos/pambazo.jpg` },
  { name: "Huarache", category: "Pambazos y Huaraches", family: "pesada", imageUrl: `${IMG}/platillos/huarache.jpg` },
  { name: "Sope", category: "Sopes y Quesadillas", family: "ligera", imageUrl: `${IMG}/platillos/sope.jpg` },
  { name: "Quesadilla", category: "Sopes y Quesadillas", family: "ligera", imageUrl: `${IMG}/platillos/quesadilla.jpg` },
];

export const DRINK_PRICE_CENTS = 3500;
export const DRINKS = ["Jugos Boing!", "Refrescos Coca", "Aguas de sabor"] as const;

/** Días ISO: 1 = lunes … 7 = domingo. */
export const PROMOTIONS = [
  {
    name: "3x2 en pambazos tradicionales",
    input: { kind: "x_for_y", buyQty: 3, payQty: 2, daysOfWeek: [3, 4] },
    targets: [{ product: "Pambazo", section: null }],
  },
  {
    name: "3x$100 en quesadillas sección verde",
    input: { kind: "n_for_price", qty: 3, priceCents: 10000, daysOfWeek: [2, 3] },
    targets: [{ product: "Quesadilla", section: "Verde" }],
  },
] as const;

/**
 * Empleados de PRUEBA (Bloque 3B). Los PIN son valores de ejemplo para el entorno local, no reales.
 * Cajero y mesero entran con PIN de 4 a 6 dígitos; el gerente y el dueño tienen cuenta con correo
 * y su PIN de AUTORIZACIÓN (exactamente 6 dígitos) firma descuentos y reembolsos de un cajero.
 */
export const STAFF = [
  { role: "cashier", displayName: "Cajero Uno", pin: "1111", tipArea: "Caja" },
  { role: "waiter", displayName: "Mesero Uno", pin: "2222", tipArea: "Servicio" },
  { role: "cook", displayName: "Cocinero Uno", pin: "3333", tipArea: "Cocina" },
] as const;
export const MANAGER_DISPLAY_NAME = "Gerente Uno";
export const MANAGER_AUTH_PIN = "654321";
export const OWNER_AUTH_PIN = "123456";

/** Propinas por defecto: modo `staff`, áreas que suman 100 % (puntos base). */
export const TIP_MODE = "staff" as const;
export const TIP_AREAS = [
  { name: "Servicio", shareBps: 6000 },
  { name: "Cocina", shareBps: 3000 },
  { name: "Caja", shareBps: 1000 },
] as const;

/**
 * Personas que CHECAN en el reloj checador (Bloque 4). El PIN de checada es propio, distinto del
 * PIN de caja (valores de ejemplo para el entorno local, no reales). Ana no tiene cuenta en el
 * sistema; Cajero Uno se enlaza a su membresía. Turnos de lunes a viernes de la semana actual.
 */
export const CLOCK_STAFF = [
  { name: "Ana", roleTitle: "Cocina", clockPin: "4321", linkedTo: null },
  { name: "Cajero Uno", roleTitle: "Caja", clockPin: "5111", linkedTo: "Cajero Uno" },
] as const;
export const CLOCK_SHIFT = { startsAt: "09:00", endsAt: "17:00", days: 5 } as const;
