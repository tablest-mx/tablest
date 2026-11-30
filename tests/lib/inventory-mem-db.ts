// Base falsa en memoria para probar el servicio y el contexto de inventario sin Supabase:
// tablas con select/insert/update/delete, filtros eq/in, order, range, limit, maybeSingle/single,
// llaves únicas (23505), fallas inyectadas por (tabla, operación), `rpc` por nombre y una sesión
// mínima (`auth.getUser`). Registra cada escritura y cada llamada a `rpc` para afirmar el orden.

export type Row = Record<string, unknown>;
export type DbError = { code?: string; message?: string };
type Result = { data: unknown; error: DbError | null };
export type Op = "select" | "insert" | "update" | "delete";

export type Write = { op: Exclude<Op, "select">; table: string; payload: unknown; where: Record<string, unknown> };

export type MemDbOptions = {
  tables?: Record<string, Row[]>;
  /** Llaves únicas por tabla: cada una es un conjunto de columnas. */
  unique?: Record<string, string[][]>;
  /** Falla inyectada: la primera operación de esa tabla (y `times` veces, por omisión siempre). */
  fail?: { table: string; op: Op; error: DbError; times?: number }[];
  rpc?: Record<string, (args: Record<string, unknown>) => { data?: unknown; error?: DbError | null }>;
  user?: { id: string; email?: string | null; app_metadata?: Record<string, unknown> } | null;
};

export function memDb(opts: MemDbOptions = {}) {
  const tables: Record<string, Row[]> = {};
  for (const [name, rows] of Object.entries(opts.tables ?? {})) tables[name] = rows.map((r) => ({ ...r }));
  const writes: Write[] = [];
  const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const failures = (opts.fail ?? []).map((f) => ({ ...f, left: f.times ?? Infinity }));

  const injected = (table: string, op: Op): DbError | null => {
    const f = failures.find((x) => x.table === table && x.op === op && x.left > 0);
    if (!f) return null;
    f.left -= 1;
    return f.error;
  };
  const cmp = (a: unknown, b: unknown) => (a === b ? 0 : (a as never) < (b as never) ? -1 : 1);

  const db = {
    tables,
    writes,
    rpcCalls,
    reads,
    from(table: string) {
      let mode: Op = "select";
      let payload: unknown = null;
      let returning = false;
      const filters: ((r: Row) => boolean)[] = [];
      const where: Record<string, unknown> = {};
      const orders: { col: string; asc: boolean }[] = [];
      let range: [number, number] | null = null;
      let max: number | null = null;

      const matching = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      const run = (): Result => {
        const err = injected(table, mode);
        if (mode === "select") reads.push(table);
        else writes.push({ op: mode, table, payload, where: { ...where } });
        if (err) return { data: null, error: err };
        tables[table] ??= [];
        if (mode === "insert") {
          const rows = (Array.isArray(payload) ? payload : [payload]) as Row[];
          for (const row of rows) {
            for (const cols of opts.unique?.[table] ?? []) {
              if (tables[table].some((r) => cols.every((c) => r[c] === row[c]))) {
                return { data: null, error: { code: "23505", message: "duplicate key value" } };
              }
            }
            tables[table].push({ ...row });
          }
          return { data: returning ? rows : null, error: null };
        }
        if (mode === "update") {
          const hit = matching();
          for (const r of hit) Object.assign(r, payload as Row);
          return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
        }
        if (mode === "delete") {
          const hit = matching();
          tables[table] = tables[table].filter((r) => !hit.includes(r));
          return { data: returning ? hit : null, error: null };
        }
        let rows = matching().map((r) => ({ ...r }));
        for (let i = orders.length - 1; i >= 0; i--) {
          const { col, asc } = orders[i];
          rows = [...rows].sort((a, b) => (asc ? 1 : -1) * cmp(a[col], b[col]));
        }
        if (range) rows = rows.slice(range[0], range[1] + 1);
        if (max !== null) rows = rows.slice(0, max);
        return { data: rows, error: null };
      };

      const builder = {
        select: () => {
          if (mode !== "select") returning = true;
          return builder;
        },
        insert: (rows: unknown) => ((mode = "insert"), (payload = rows), builder),
        update: (patch: unknown) => ((mode = "update"), (payload = patch), builder),
        delete: () => ((mode = "delete"), builder),
        eq: (col: string, val: unknown) => ((where[col] = val), filters.push((r) => r[col] === val), builder),
        in: (col: string, vals: unknown[]) => ((where[col] = vals), filters.push((r) => vals.includes(r[col])), builder),
        order: (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), builder),
        range: (from: number, to: number) => ((range = [from, to]), builder),
        limit: (n: number) => ((max = n), builder),
        maybeSingle: async () => {
          const r = run();
          return r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null };
        },
        single: async () => {
          const r = run();
          if (r.error) return r;
          const row = (r.data as Row[])[0];
          return row ? { data: row, error: null } : { data: null, error: { code: "PGRST116", message: "0 rows" } };
        },
        then: (resolve: (r: Result) => unknown, reject?: (e: unknown) => unknown) =>
          Promise.resolve(run()).then(resolve, reject),
      };
      return builder;
    },
    async rpc(name: string, args: Record<string, unknown>): Promise<Result> {
      rpcCalls.push({ name, args });
      const handler = opts.rpc?.[name];
      if (!handler) return { data: null, error: { code: "42883", message: "no existe" } };
      const r = handler(args);
      return { data: r.data ?? null, error: r.error ?? null };
    },
    auth: {
      async getUser() {
        return opts.user ? { data: { user: opts.user }, error: null } : { data: { user: null }, error: { message: "sin sesión" } };
      },
    },
  };
  return db;
}

export type MemDb = ReturnType<typeof memDb>;

type RpcHandler = (args: Record<string, unknown>) => { data?: unknown; error?: DbError | null };

/**
 * Envuelve una RPC con la idempotencia por `p_request_id` de las RPC de existencias: el mismo id con
 * los mismos datos devuelve el resultado anterior sin ejecutar otra vez; con datos distintos,
 * `conflict` (P0001). `calls` cuenta las ejecuciones reales.
 */
export function idempotentRpc(handler: RpcHandler): RpcHandler & { calls: () => number } {
  const seen = new Map<string, { sig: string; result: ReturnType<RpcHandler> }>();
  let calls = 0;
  const wrapped = ((args: Record<string, unknown>) => {
    const id = String(args.p_request_id);
    const sig = JSON.stringify(Object.entries(args).filter(([k]) => k !== "p_request_id").sort());
    const prev = seen.get(id);
    if (prev) return prev.sig === sig ? prev.result : { error: { code: "P0001", message: "conflict" } };
    calls += 1;
    const result = handler(args);
    if (!result.error) seen.set(id, { sig, result });
    return result;
  }) as RpcHandler & { calls: () => number };
  wrapped.calls = () => calls;
  return wrapped;
}
