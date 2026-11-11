// Lectura paginada. PostgREST limita cada respuesta a `max_rows = 1000` (supabase/config.toml),
// así que `.limit(10000)` no sirve: hay que pedir por rangos con un orden estable.
// Sin imports de servidor: la usan el servicio, las pantallas y el seed.

export const PAGE_SIZE = 1000;

/** Lee todas las filas por páginas de `size`; se detiene en la primera página incompleta. */
export async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  size = PAGE_SIZE,
): Promise<{ ok: true; data: T[] } | { ok: false; error?: unknown }> {
  const all: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error || !data) return { ok: false, error };
    all.push(...data);
    if (data.length < size) return { ok: true, data: all };
  }
}
