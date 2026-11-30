import { describe, expect, it } from "vitest";
import { inventoryScopeQuery, inventoryTabs } from "@/lib/inventory/tabs";

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

describe("inventoryTabs", () => {
  it("quien puede administrar ve las seis pestañas, en orden y para editar", () => {
    expect(inventoryTabs(true)).toEqual([
      { key: "insumos", href: "/inventario/insumos", readOnly: false },
      { key: "recetas", href: "/inventario/recetas", readOnly: false },
      { key: "costos", href: "/inventario/costos", readOnly: false },
      { key: "existencias", href: "/inventario/existencias", readOnly: false },
      { key: "compras", href: "/inventario/compras", readOnly: false },
      { key: "conteos", href: "/inventario/conteos", readOnly: false },
    ]);
  });

  it("quien solo puede ver conserva las seis pestañas, pero en solo lectura", () => {
    expect(inventoryTabs(false)).toEqual([
      { key: "insumos", href: "/inventario/insumos", readOnly: true },
      { key: "recetas", href: "/inventario/recetas", readOnly: true },
      { key: "costos", href: "/inventario/costos", readOnly: true },
      { key: "existencias", href: "/inventario/existencias", readOnly: true },
      { key: "compras", href: "/inventario/compras", readOnly: true },
      { key: "conteos", href: "/inventario/conteos", readOnly: true },
    ]);
  });

  it("solo un true estricto concede escritura (un valor dudoso se trata como solo lectura)", () => {
    for (const weird of ["true", 1, null, undefined, {}]) {
      expect(inventoryTabs(weird as unknown as boolean).every((t) => t.readOnly)).toBe(true);
    }
  });

  it("cada llamada devuelve una lista nueva (nadie puede alterar la de otro)", () => {
    const a = inventoryTabs(true);
    a.pop();
    expect(inventoryTabs(true)).toHaveLength(6);
  });
});

describe("inventoryScopeQuery (negocio y sucursal que viajan en las pestañas)", () => {
  it("sin nada elegido no agrega query", () => {
    expect(inventoryScopeQuery({})).toBe("");
    expect(inventoryScopeQuery({ org: null, branch: null })).toBe("");
    expect(inventoryScopeQuery(null)).toBe("");
  });

  it("conserva el negocio y la sucursal, en minúsculas y en ese orden", () => {
    expect(inventoryScopeQuery({ org: ORG })).toBe(`?org=${ORG}`);
    expect(inventoryScopeQuery({ branch: BRANCH })).toBe(`?branch=${BRANCH}`);
    expect(inventoryScopeQuery({ org: ORG.toUpperCase(), branch: BRANCH.toUpperCase() })).toBe(`?org=${ORG}&branch=${BRANCH}`);
  });

  it("descarta lo que no es un UUID (nunca se copia texto libre a la dirección)", () => {
    expect(inventoryScopeQuery({ org: "no-es-uuid", branch: `${BRANCH}&x=1` })).toBe("");
    expect(inventoryScopeQuery({ org: `${ORG}&x=1`, branch: BRANCH })).toBe(`?branch=${BRANCH}`);
    expect(inventoryScopeQuery({ org: "", branch: "" })).toBe("");
  });
});
