// Cliente de base falso y mínimo para probar lectores de servidor sin Supabase: tablas en memoria
// con filtros `eq`/`in`, `order`, `maybeSingle`, `rpc` por nombre y firma de logos. Cuenta cada
// consulta (tabla, rpc o storage) para medir cuántas hace una petición.

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { code?: string; message?: string } | null };

export type FakeDb = {
  calls: string[];
  from(table: string): unknown;
  rpc(name: string, args: Record<string, unknown>): Promise<Result>;
  storage: { from(bucket: string): { createSignedUrls(paths: string[], ttl: number): Promise<Result> } };
};

export function fakeDb(opts: {
  tables?: Record<string, Row[]>;
  rpc?: Record<string, (args: Record<string, unknown>) => unknown>;
  failTables?: string[];
}): FakeDb {
  const calls: string[] = [];
  const db: FakeDb = {
    calls,
    from(table: string) {
      calls.push(`from:${table}`);
      const filters: ((r: Row) => boolean)[] = [];
      let orderBy: string | null = null;
      const run = (): Result => {
        if (opts.failTables?.includes(table)) return { data: null, error: { code: "XX000", message: "falla" } };
        let rows = (opts.tables?.[table] ?? []).filter((r) => filters.every((f) => f(r)));
        if (orderBy) rows = [...rows].sort((a, b) => String(a[orderBy!]).localeCompare(String(b[orderBy!])));
        return { data: rows, error: null };
      };
      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => (filters.push((r) => r[col] === val), builder),
        in: (col: string, vals: unknown[]) => (filters.push((r) => vals.includes(r[col])), builder),
        order: (col: string) => ((orderBy = col), builder),
        maybeSingle: async () => {
          const r = run();
          return r.error ? r : { data: (r.data as Row[])[0] ?? null, error: null };
        },
        then: (resolve: (r: Result) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
      };
      return builder;
    },
    async rpc(name, args) {
      calls.push(`rpc:${name}`);
      const handler = opts.rpc?.[name];
      if (!handler) return { data: null, error: { code: "42883", message: "no existe" } };
      try {
        return { data: handler(args), error: null };
      } catch (e) {
        return { data: null, error: { code: "XX000", message: e instanceof Error ? e.message : "falla" } };
      }
    },
    storage: {
      from: () => ({
        async createSignedUrls(paths: string[]) {
          calls.push("storage:sign");
          return { data: paths.map((p) => ({ path: p, signedUrl: `https://firmada/${p}`, error: null })), error: null };
        },
      }),
    },
  };
  return db;
}
