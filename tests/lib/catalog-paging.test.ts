import { describe, expect, it } from "vitest";
import { fetchAllPages } from "@/lib/catalog/paging";

describe("fetchAllPages", () => {
  it("1000 + 1000 + 3 filas devuelven las 2003 (sin truncar a 1000)", async () => {
    const rows = Array.from({ length: 2003 }, (_, i) => i);
    const calls: [number, number][] = [];
    const r = await fetchAllPages(async (from, to) => {
      calls.push([from, to]);
      return { data: rows.slice(from, Math.min(to, from + 999) + 1), error: null };
    });
    expect(r.ok && r.data.length).toBe(2003);
    expect(r.ok && new Set(r.data).size).toBe(2003);
    expect(calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });
  it("un múltiplo exacto de la página pide una más y termina", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => i);
    const r = await fetchAllPages(async (from, to) => ({ data: rows.slice(from, to + 1), error: null }));
    expect(r.ok && r.data.length).toBe(2000);
  });
  it("propaga el error de cualquier página", async () => {
    let n = 0;
    const r = await fetchAllPages(async () =>
      n++ === 0 ? { data: Array(1000).fill(1), error: null } : { data: null, error: { code: "42501" } },
    );
    expect(r).toEqual({ ok: false, error: { code: "42501" } });
  });
});
