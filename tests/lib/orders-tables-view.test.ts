import { describe, expect, it } from "vitest";
import { boardTables, takeoutLabel, tableStatus, type BoardOrder } from "@/lib/orders/tables-view";

const order = (p: Partial<BoardOrder>): BoardOrder => ({
  id: "o1",
  kind: "dine_in",
  table_id: null,
  takeout_number: null,
  customer_name: null,
  total_cents: 0,
  ...p,
});

describe("tableStatus", () => {
  it("libre sin cuenta abierta, ocupada con ella", () => {
    expect(tableStatus({ id: "t1" }, null)).toBe("free");
    expect(tableStatus({ id: "t1" }, undefined)).toBe("free");
    expect(tableStatus({ id: "t1" }, order({ table_id: "t1" }))).toBe("busy");
  });
});

describe("takeoutLabel", () => {
  it("con nombre y sin nombre, en español e inglés", () => {
    const o = order({ kind: "takeout", takeout_number: 3, customer_name: "Rodrigo" });
    expect(takeoutLabel(o, "Para llevar")).toBe("Para llevar 3 · Rodrigo");
    expect(takeoutLabel(o, "Takeout")).toBe("Takeout 3 · Rodrigo");
    const anon = order({ kind: "takeout", takeout_number: 12, customer_name: null });
    expect(takeoutLabel(anon, "Para llevar")).toBe("Para llevar 12");
    expect(takeoutLabel({ ...anon, customer_name: "   " }, "Takeout")).toBe("Takeout 12");
  });
  it("sin número no inventa uno", () => {
    expect(takeoutLabel(order({ kind: "takeout", customer_name: "Ana" }), "Para llevar")).toBe("Para llevar · Ana");
  });
});

describe("boardTables", () => {
  it("cruza mesas con cuentas abiertas y separa las de para llevar", () => {
    const tables = [
      { id: "t1", name: "Mesa 1" },
      { id: "t2", name: "Mesa 2" },
    ];
    const orders = [
      order({ id: "o1", table_id: "t2", total_cents: 500 }),
      order({ id: "o2", kind: "takeout", takeout_number: 1 }),
    ];
    const b = boardTables(tables, orders);
    expect(b.tables.map((x) => [x.table.id, x.status, x.order?.id ?? null])).toEqual([
      ["t1", "free", null],
      ["t2", "busy", "o1"],
    ]);
    expect(b.takeouts.map((o) => o.id)).toEqual(["o2"]);
  });
  it("una cuenta de una mesa que ya no está activa no se pierde", () => {
    const b = boardTables([], [order({ id: "o9", table_id: "gone" })]);
    expect(b.tables).toEqual([]);
    expect(b.orphans.map((o) => o.id)).toEqual(["o9"]);
  });
});
