import { describe, expect, it } from "vitest";
import { activeGroupId, isItemActive } from "@/lib/nav/active";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import { buildNav } from "@/lib/nav/menu";

const nav = buildNav({
  role: "owner",
  permissions: [
    "order.manage", "payment.take", "shift.manage", "reports.view", "catalog.manage", "clock.view",
    "staff.manage", "settings.manage", "kitchen.manage", "inventory.view", "inventory.manage", "customer.manage",
  ],
  hasEmailSession: true,
  kitchenMode: "screen",
});
const item = (id: string) => nav.flatMap((g) => g.items).find((i) => i.id === id)!;

describe("activeGroupId", () => {
  it.each([
    ["/caja", "ventas"],
    ["/caja/cuenta/abc", "ventas"],
    ["/caja/ventas", "ventas"],
    ["/caja/turno", "ventas"],
    ["/clientes", "clientes"],
    ["/clientes/abc", "clientes"],
    ["/clientes/programa", "clientes"],
    ["/reportes", "reportes"],
    ["/catalog", "catalogo"],
    ["/catalog/products/123", "catalogo"],
    ["/inventario", "inventario"],
    ["/inventario/insumos", "inventario"],
    ["/inventario/recetas", "inventario"],
    ["/inventario/costos", "inventario"],
    ["/inventario/costos/algo", "inventario"],
    ["/inventario/existencias", "inventario"],
    ["/inventario/compras", "inventario"],
    ["/inventario/conteos", "inventario"],
    ["/equipo/presentes", "equipo"],
    ["/staff", "equipo"],
    ["/cocina", "cocina"],
    ["/settings/cocina", "ajustes"],
    ["/settings/tips", "ajustes"],
    ["/dispositivos", "ajustes"],
    ["/dashboard", null],
    ["/algo/raro", null],
    ["/", null],
  ])("%s -> %s", (path, group) => expect(activeGroupId(path)).toBe(group));

  it("tolera barra final y query", () => {
    expect(activeGroupId("/reportes/")).toBe("reportes");
    expect(activeGroupId("/reportes?org=1")).toBe("reportes");
    expect(activeGroupId("/inventario/costos/")).toBe("inventario");
    expect(activeGroupId("/inventario/costos?org=1")).toBe("inventario");
  });

  it("no confunde prefijos parecidos", () => {
    expect(activeGroupId("/cajas")).toBeNull();
    expect(activeGroupId("/reportesx")).toBeNull();
    expect(activeGroupId("/inventarios")).toBeNull();
    expect(activeGroupId("/inventarioX/costos")).toBeNull();
  });
});

describe("isItemActive", () => {
  it("Caja no se enciende con Ventas ni Turno, pero sí con una cuenta", () => {
    expect(isItemActive("/caja", item("caja"))).toBe(true);
    expect(isItemActive("/caja/cuenta/9", item("caja"))).toBe(true);
    expect(isItemActive("/caja/ventas", item("caja"))).toBe(false);
    expect(isItemActive("/caja/turno", item("caja"))).toBe(false);
    expect(isItemActive("/caja/ventas", item("ventas"))).toBe(true);
    expect(isItemActive("/caja/venta/9", item("ventas"))).toBe(true);
    expect(isItemActive("/caja/turno", item("turno"))).toBe(true);
  });
  it("rutas profundas encienden su ítem", () => {
    expect(isItemActive("/catalog/products/123", item("productos"))).toBe(true);
    expect(isItemActive("/catalog/products/123", item("categorias"))).toBe(false);
    expect(isItemActive("/settings/cocina", item("ajustes-cocina"))).toBe(true);
    expect(isItemActive("/cocina", item("ajustes-cocina"))).toBe(false);
  });
  it("cada pestaña de Inventario enciende solo la suya", () => {
    expect(isItemActive("/clientes/programa", item("clientes_programa"))).toBe(true);
    expect(isItemActive("/clientes/3f2c1b0a-0000-4000-8000-000000000001", item("clientes"))).toBe(true);
    expect(isItemActive("/clientes/3f2c1b0a-0000-4000-8000-000000000001", item("clientes_programa"))).toBe(false);
    expect(isItemActive("/clientes/programa", item("clientes"))).toBe(false);
    expect(isItemActive("/inventario/costos", item("inventario_costos"))).toBe(true);
    expect(isItemActive("/inventario/costos", item("inventario_insumos"))).toBe(false);
    expect(isItemActive("/inventario/costos", item("inventario_recetas"))).toBe(false);
    expect(isItemActive("/inventario/insumos/abc", item("inventario_insumos"))).toBe(true);
    expect(isItemActive("/inventario/recetas", item("inventario_recetas"))).toBe(true);
    expect(isItemActive("/inventario/existencias", item("inventario_existencias"))).toBe(true);
    expect(isItemActive("/inventario/compras", item("inventario_compras"))).toBe(true);
    expect(isItemActive("/inventario/conteos", item("inventario_conteos"))).toBe(true);
    expect(isItemActive("/inventario/compras", item("inventario_existencias"))).toBe(false);
    // /inventario solo redirige a /insumos: ningún enlace queda marcado en la raíz.
    for (const id of ["inventario_insumos", "inventario_recetas", "inventario_costos", "inventario_existencias", "inventario_compras", "inventario_conteos"]) {
      expect(isItemActive("/inventario", item(id)), id).toBe(false);
    }
  });
});

describe("breadcrumbsFor", () => {
  it("pantalla de ítem: grupo › ítem", () => {
    expect(breadcrumbsFor("/reportes")).toEqual([
      { labelKey: "nav.groups.reportes" },
      { labelKey: "nav.items.reportes" },
    ]);
  });
  it("ruta profunda: grupo › ítem con enlace › detalle", () => {
    expect(breadcrumbsFor("/catalog/products/123")).toEqual([
      { labelKey: "nav.groups.catalogo" },
      { labelKey: "nav.items.productos", href: "/catalog/products" },
      { labelKey: "nav.crumbs.detail" },
    ]);
    expect(breadcrumbsFor("/catalog/products/new").at(-1)).toEqual({ labelKey: "nav.crumbs.new" });
  });
  it("Inventario: grupo › pestaña, y la raíz de la sección solo el grupo", () => {
    expect(breadcrumbsFor("/inventario/costos")).toEqual([
      { labelKey: "nav.groups.inventario" },
      { labelKey: "nav.items.inventario_costos" },
    ]);
    expect(breadcrumbsFor("/inventario/insumos/abc")).toEqual([
      { labelKey: "nav.groups.inventario" },
      { labelKey: "nav.items.inventario_insumos", href: "/inventario/insumos" },
      { labelKey: "nav.crumbs.detail" },
    ]);
    expect(breadcrumbsFor("/inventario")).toEqual([{ labelKey: "nav.groups.inventario" }]);
  });
  it("inicio y desconocidas", () => {
    expect(breadcrumbsFor("/dashboard")).toEqual([{ labelKey: "nav.home" }]);
    expect(breadcrumbsFor("/algo/raro")).toEqual([]);
  });
});
