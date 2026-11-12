// Ayudantes puros de la cuadrícula de mesas de /caja (sin React ni servidor).

export type BoardOrder = {
  id: string;
  kind: "dine_in" | "takeout";
  table_id: string | null;
  takeout_number: number | null;
  customer_name: string | null;
  /** Nombre de la mesa de una cuenta de mesa; puede faltar si no se conoce. */
  table_name?: string | null;
  total_cents: number;
};

export type BoardTable = { id: string; name: string };
export type TableStatus = "free" | "busy";

/** Una mesa está ocupada si tiene una cuenta abierta. */
export function tableStatus(_table: { id: string }, openOrder: unknown): TableStatus {
  return openOrder ? "busy" : "free";
}

const TAKEOUT_WORD = { es: "Para llevar", en: "Takeout" } as const;

/** "Para llevar 3 · Rodrigo" (o "Takeout 3 · Rodrigo"); sin nombre o sin número se omiten. */
export function takeoutLabel(
  order: Pick<BoardOrder, "takeout_number" | "customer_name">,
  locale: "es" | "en",
): string {
  const word = TAKEOUT_WORD[locale] ?? TAKEOUT_WORD.es;
  const head = order.takeout_number == null ? word : `${word} ${order.takeout_number}`;
  const name = order.customer_name?.trim();
  return name ? `${head} · ${name}` : head;
}

export type BoardCell<T extends BoardTable, O extends BoardOrder> = {
  table: T;
  status: TableStatus;
  order: O | null;
};

/**
 * Cruza las mesas activas con las cuentas abiertas. `takeouts`: cuentas para llevar. `orphans`:
 * cuentas de mesa cuya mesa ya no está entre las activas (se desactivó con la cuenta abierta):
 * se muestran igual para que no se pierdan.
 */
export function boardTables<T extends BoardTable, O extends BoardOrder>(
  tables: readonly T[],
  orders: readonly O[],
): { tables: BoardCell<T, O>[]; takeouts: O[]; orphans: O[] } {
  const byTable = new Map<string, O>();
  const takeouts: O[] = [];
  const dineIn: O[] = [];
  for (const o of orders) {
    if (o.kind === "takeout" || o.table_id === null) takeouts.push(o);
    else {
      dineIn.push(o);
      if (!byTable.has(o.table_id)) byTable.set(o.table_id, o);
    }
  }
  const known = new Set(tables.map((t) => t.id));
  return {
    tables: tables.map((table) => {
      const order = byTable.get(table.id) ?? null;
      return { table, order, status: tableStatus(table, order) };
    }),
    takeouts,
    orphans: dineIn.filter((o) => o.table_id !== null && !known.has(o.table_id)),
  };
}
