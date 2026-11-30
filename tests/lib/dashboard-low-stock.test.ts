import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseLowStock } from "../../src/app/dashboard/_lib/low-stock-parse";

vi.mock("@/lib/auth/session", () => ({ readDevice: async () => null }));

const branch = { id: "b1", name: "Centro" };
const row = (o: Record<string, unknown>) => ({ name: "Masa", base_unit: "g", qty_milli: 500, buy_milli: 2500, negative: false, ...o });

describe("parseLowStock", () => {
  it("ordena faltantes primero y luego lo más escaso, y limita a 5 contando el total", () => {
    const raw = [
      row({ name: "A", qty_milli: 900 }),
      row({ name: "B", qty_milli: 100 }),
      row({ name: "C", qty_milli: -300, negative: true }),
      row({ name: "D", qty_milli: 200 }),
      row({ name: "E", qty_milli: 300 }),
      row({ name: "F", qty_milli: 400 }),
      row({ name: "G", qty_milli: 800 }),
    ];
    const card = parseLowStock(branch, raw);
    expect(card.items.map((i) => i.name)).toEqual(["C", "B", "D", "E", "F"]);
    expect(card.total).toBe(7);
    expect(card.branchName).toBe("Centro");
  });

  it("descarta renglones mal formados sin romper", () => {
    const card = parseLowStock(branch, [row({}), null, row({ base_unit: "kg" }), row({ qty_milli: "1" }), row({ buy_milli: 1.5 }), { name: 3 }]);
    expect(card.items).toHaveLength(1);
    expect(card.total).toBe(1);
  });

  it("una respuesta que no es lista da estado vacío", () => {
    expect(parseLowStock(branch, null).items).toEqual([]);
    expect(parseLowStock(branch, { x: 1 }).total).toBe(0);
  });
});

describe("loadLowStock", () => {
  const sessionDb = (branches: unknown[], rpc: () => unknown) => ({
    from: () => ({ select: () => ({ eq: () => ({ order: async () => ({ data: branches }) }) }) }),
    rpc: async () => rpc(),
  });

  it("devuelve las existencias bajas de la sucursal", async () => {
    const { loadLowStock } = await import("../../src/app/dashboard/_lib/low-stock");
    const db = sessionDb([{ id: "b1", name: "Centro", timezone: "America/Mexico_City" }], () => ({ data: [row({})], error: null }));
    const card = await loadLowStock(db as never, "o1");
    expect(card.items).toHaveLength(1);
    expect(card.branchId).toBe("b1");
  });

  it("falla en silencio: error de la RPC, excepción o sin sucursal dan estado vacío", async () => {
    const { loadLowStock } = await import("../../src/app/dashboard/_lib/low-stock");
    const b = [{ id: "b1", name: "Centro", timezone: "x" }];
    expect((await loadLowStock(sessionDb(b, () => ({ data: null, error: { message: "boom" } })) as never, "o1")).items).toEqual([]);
    expect(
      (
        await loadLowStock(
          sessionDb(b, () => {
            throw new Error("red");
          }) as never,
          "o1",
        )
      ).total,
    ).toBe(0);
    expect((await loadLowStock(sessionDb([], () => ({ data: [row({})], error: null })) as never, "o1")).total).toBe(0);
  });
});

describe("tablero: tarjeta de existencias bajas", () => {
  const page = readFileSync(join(process.cwd(), "src/app/dashboard/page.tsx"), "utf8");
  it("solo se pide con inventory.view y sesión con correo", () => {
    expect(page).toContain("LOW_STOCK_PERMISSION");
    expect(page).toMatch(/hasEmailSession && shell\.permissions\.includes\(LOW_STOCK_PERMISSION\)/);
    expect(page).toContain("loadLowStock");
  });
  it("los textos existen en es y en", () => {
    for (const l of ["es", "en"]) {
      const d = JSON.parse(readFileSync(join(process.cwd(), `src/i18n/messages/${l}.json`), "utf8")).dashboard;
      for (const k of ["lowStockTitle", "lowStockNegative", "lowStockLeft", "lowStockBuy", "lowStockMore", "lowStockLink"]) expect(d[k]).toBeTruthy();
    }
  });
});
