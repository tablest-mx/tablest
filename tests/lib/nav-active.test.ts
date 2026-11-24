import { describe, expect, it } from "vitest";
import { activeGroupId, isItemActive } from "@/lib/nav/active";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import { buildNav } from "@/lib/nav/menu";

const nav = buildNav({
  role: "owner",
  permissions: [
    "order.manage", "payment.take", "shift.manage", "reports.view", "catalog.manage", "clock.view",
    "staff.manage", "settings.manage", "kitchen.manage",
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
    ["/reportes", "reportes"],
    ["/catalog", "catalogo"],
    ["/catalog/products/123", "catalogo"],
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
  });

  it("no confunde prefijos parecidos", () => {
    expect(activeGroupId("/cajas")).toBeNull();
    expect(activeGroupId("/reportesx")).toBeNull();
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
  it("inicio y desconocidas", () => {
    expect(breadcrumbsFor("/dashboard")).toEqual([{ labelKey: "nav.home" }]);
    expect(breadcrumbsFor("/algo/raro")).toEqual([]);
  });
});
