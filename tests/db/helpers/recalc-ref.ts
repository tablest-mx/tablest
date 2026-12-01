import { readFileSync } from "node:fs";
import path from "node:path";
import type { Client } from "pg";

/**
 * Referencia para la prueba diferencial de `_recalc_order` (Clientes, Etapa 2, 0059 sección 2):
 * una copia LITERAL del `_recalc_order` de la 0026, leída del archivo de la migración, creada en
 * un esquema aparte. Sin filas `reward` la función nueva debe dejar exactamente el mismo dinero.
 */

const MIGRATION = path.resolve(__dirname, "../../../supabase/migrations/0026_automatic_promotions.sql");
const HEADER = "create or replace function public._recalc_order(";

/** El texto de `create or replace function public._recalc_order(` … `$$;` de la 0026. */
export function recalc0026Source(): string {
  const sql = readFileSync(MIGRATION, "utf8").replace(/\r\n/g, "\n");
  const start = sql.indexOf(HEADER);
  if (start < 0 || sql.indexOf(HEADER, start + 1) >= 0) {
    throw new Error("0026 debe definir _recalc_order exactamente una vez");
  }
  const end = sql.indexOf("$$;", start);
  if (end < 0) throw new Error("no se encontró el fin de _recalc_order en la 0026");
  return sql.slice(start, end + 3);
}

/**
 * Crea `<schema>._recalc_order_0026` (por omisión `test_ref`): el cuerpo de la 0026 byte a byte,
 * solo con otro nombre. Sigue llamando a `public._promotion_eval`, `public._prorate` y
 * `public._line_tax`, como la original. Cada archivo de pruebas usa su propio esquema para que
 * los archivos que corren en paralelo no se borren la referencia entre sí.
 */
export async function installRecalc0026(pg: Client, schema = "test_ref"): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`esquema inválido: ${schema}`);
  const source = recalc0026Source().replace(HEADER, `create or replace function ${schema}._recalc_order_0026(`);
  await pg.query(`create schema if not exists ${schema}`);
  await pg.query(`revoke all on schema ${schema} from public`);
  await pg.query(source);
  await pg.query(`revoke all on function ${schema}._recalc_order_0026(uuid, uuid, integer) from public`);
}

export async function dropRecalc0026(pg: Client, schema = "test_ref"): Promise<void> {
  if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`esquema inválido: ${schema}`);
  await pg.query(`drop schema if exists ${schema} cascade`);
}

/**
 * El dinero de una cuenta, comparable entre dos recálculos: cuenta (dinero y versión), líneas
 * `(id, status, discount_cents, tax_cents)` por id, y filas `promotion`/`discount`
 * `(kind, promotion_id, amount_cents)` ordenadas.
 */
export async function moneySnapshot(pg: Client, org: string, order: string): Promise<unknown> {
  const o = await pg.query(
    `select version, gross_cents, discount_cents, total_cents, tax_cents, subtotal_cents
       from public.orders where org_id = $1 and id = $2`,
    [org, order],
  );
  const items = await pg.query(
    `select id, status, discount_cents, tax_cents
       from public.order_items where org_id = $1 and order_id = $2 order by id`,
    [org, order],
  );
  const adjustments = await pg.query(
    `select kind, promotion_id, amount_cents
       from public.order_adjustments
      where org_id = $1 and order_id = $2 and kind in ('promotion', 'discount')
      order by kind, promotion_id nulls first, amount_cents`,
    [org, order],
  );
  return { order: o.rows[0] ?? null, items: items.rows, adjustments: adjustments.rows };
}
