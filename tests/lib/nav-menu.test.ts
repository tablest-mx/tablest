import { describe, expect, it } from "vitest";
import type { MemberRole } from "@/lib/auth/roles";
import { buildNav, MINIMAL_NAV, type NavGroup } from "@/lib/nav/menu";

const ALL = [
  "order.manage", "payment.take", "shift.manage", "reports.view", "catalog.manage", "clock.view",
  "staff.manage", "settings.manage", "kitchen.manage", "inventory.view", "inventory.manage", "customer.manage",
];
const build = (
  role: MemberRole,
  permissions: string[],
  extra: { hasEmailSession?: boolean; kitchenMode?: "printer" | "screen" } = {},
) =>
  buildNav({
    role,
    permissions,
    hasEmailSession: extra.hasEmailSession ?? true,
    kitchenMode: extra.kitchenMode ?? "screen",
  });
const ids = (nav: NavGroup[]) => nav.map((g) => g.id);
const hrefs = (nav: NavGroup[]) => nav.flatMap((g) => g.items.map((i) => i.href));

describe("buildNav", () => {
  it("dueño con todo: todos los grupos en orden", () => {
    const nav = build("owner", ALL);
    expect(ids(nav)).toEqual(["ventas", "clientes", "reportes", "catalogo", "inventario", "equipo", "cocina", "ajustes"]);
    expect(hrefs(nav)).toEqual(
      expect.arrayContaining([
        "/caja", "/caja/ventas", "/caja/turno", "/menu", "/reportes", "/catalog/products", "/catalog/tables",
        "/inventario/insumos", "/inventario/recetas", "/inventario/costos",
        "/inventario/existencias", "/inventario/compras", "/inventario/conteos",
        "/equipo/presentes", "/equipo/empleados", "/cocina", "/settings/negocio", "/settings/impresion",
        "/settings/cocina", "/dispositivos", "/settings/tips", "/settings/permissions", "/settings/authorization-pin",
      ]),
    );
  });

  it("gerente sin reports.view ni catalog.manage no ve Reportes ni Catálogo", () => {
    const nav = build("manager", ALL.filter((p) => p !== "reports.view" && p !== "catalog.manage"));
    expect(ids(nav)).not.toContain("reportes");
    expect(ids(nav)).not.toContain("catalogo");
    expect(ids(nav)).toContain("equipo");
  });

  it("sin settings.manage no hay Propinas ni Permisos, pero sí el resto de Ajustes", () => {
    const h = hrefs(build("manager", ALL.filter((p) => p !== "settings.manage")));
    expect(h).not.toContain("/settings/tips");
    expect(h).not.toContain("/settings/permissions");
    expect(h).toContain("/settings/negocio");
  });

  it("Equipo: clock.view abre las cuatro vistas y staff.manage solo Empleados", () => {
    expect(hrefs(build("manager", ["clock.view"]).filter((g) => g.id === "equipo"))).toEqual([
      "/equipo/presentes", "/equipo/checadas", "/equipo/horarios", "/equipo/resumen",
    ]);
    expect(hrefs(build("manager", ["staff.manage"]).filter((g) => g.id === "equipo"))).toEqual(["/equipo/empleados"]);
  });

  it("una cuenta sin sesión de correo no ve Reportes ni los ajustes de administración", () => {
    const h = hrefs(build("owner", ALL, { hasEmailSession: false }));
    expect(h).not.toContain("/reportes");
    expect(h).not.toContain("/settings/negocio");
    expect(h).not.toContain("/dispositivos");
    expect(h).not.toContain("/settings/authorization-pin");
  });

  it("Inventario: dueño y gerente con inventory.view ven las seis pestañas, en orden y con su clave i18n", () => {
    for (const role of ["owner", "manager"] as const) {
      const inv = build(role, ["inventory.view"]).find((g) => g.id === "inventario");
      expect(inv, role).toMatchObject({ labelKey: "nav.groups.inventario", icon: "basket" });
      expect(inv?.items.map((i) => [i.id, i.href, i.labelKey]), role).toEqual([
        ["inventario_insumos", "/inventario/insumos", "nav.items.inventario_insumos"],
        ["inventario_recetas", "/inventario/recetas", "nav.items.inventario_recetas"],
        ["inventario_costos", "/inventario/costos", "nav.items.inventario_costos"],
        ["inventario_existencias", "/inventario/existencias", "nav.items.inventario_existencias"],
        ["inventario_compras", "/inventario/compras", "nav.items.inventario_compras"],
        ["inventario_conteos", "/inventario/conteos", "nav.items.inventario_conteos"],
      ]);
    }
  });

  it("Clientes: dueño y gerente con correo y customer.manage ven Clientes y Programa de sellos, en orden y con ?org=", () => {
    const org = "0b9c2c1e-7f4a-4a54-9d1e-6a4f0c1d2e3f";
    for (const role of ["owner", "manager"] as const) {
      const nav = buildNav({ role, permissions: ["customer.manage"], hasEmailSession: true, kitchenMode: "screen", orgId: org });
      const g = nav.find((x) => x.id === "clientes");
      expect(g, role).toMatchObject({ labelKey: "nav.groups.clientes", icon: "coins" });
      expect(g?.items.map((i) => [i.id, i.href, i.labelKey, i.icon]), role).toEqual([
        ["clientes", `/clientes?org=${org}`, "nav.items.clientes", "users"],
        ["clientes_programa", `/clientes/programa?org=${org}`, "nav.items.clientes_programa", "tag"],
      ]);
    }
  });

  it("Clientes: sin customer.manage o sin correo no hay grupo; cajero, mesero y cocina no lo ven aunque tengan el permiso", () => {
    expect(ids(build("owner", ALL.filter((p) => p !== "customer.manage")))).not.toContain("clientes");
    expect(ids(build("owner", ALL, { hasEmailSession: false }))).not.toContain("clientes");
    for (const role of ["cashier", "waiter", "cook"] as const) {
      for (const hasEmailSession of [false, true]) {
        const nav = build(role, ALL, { hasEmailSession });
        expect(ids(nav), `${role} ${hasEmailSession}`).not.toContain("clientes");
        expect(hrefs(nav).some((h) => h.startsWith("/clientes")), `${role} ${hasEmailSession}`).toBe(false);
      }
    }
  });

  it("Inventario: sin inventory.view no hay grupo (inventory.manage solo no lo abre)", () => {
    expect(ids(build("owner", ALL.filter((p) => p !== "inventory.view")))).not.toContain("inventario");
    expect(ids(build("manager", ["inventory.manage"]))).not.toContain("inventario");
    expect(ids(build("manager", []))).not.toContain("inventario");
  });

  it("Inventario: una cuenta sin sesión de correo no lo ve, aunque traiga el permiso", () => {
    expect(ids(build("owner", ALL, { hasEmailSession: false }))).not.toContain("inventario");
    expect(hrefs(build("manager", ALL, { hasEmailSession: false })).some((h) => h.startsWith("/inventario"))).toBe(false);
  });

  it("Inventario: cajero, mesero y cocina no lo ven aunque tengan el permiso", () => {
    for (const role of ["cashier", "waiter", "cook"] as const) {
      for (const hasEmailSession of [false, true]) {
        const nav = build(role, ALL, { hasEmailSession });
        expect(ids(nav), `${role} ${hasEmailSession}`).not.toContain("inventario");
        expect(hrefs(nav).some((h) => h.startsWith("/inventario")), `${role} ${hasEmailSession}`).toBe(false);
      }
    }
  });

  it("modo impresora: sin pantalla de cocina (pero sí su ajuste)", () => {
    const nav = build("owner", ALL, { kitchenMode: "printer" });
    expect(ids(nav)).not.toContain("cocina");
    expect(hrefs(nav)).toContain("/settings/cocina");
  });

  it("cajero: solo Ventas con lo permitido", () => {
    const nav = build("cashier", ["order.manage", "payment.take", "shift.manage"], { hasEmailSession: false });
    expect(ids(nav)).toEqual(["ventas"]);
    expect(hrefs(nav)).toEqual(["/caja", "/caja/ventas", "/caja/turno", "/estacion", "/menu"]);
  });

  it("Estación de impresión: solo con payment.take, dentro de Ventas", () => {
    const ventas = (perms: string[]) => build("cashier", perms, { hasEmailSession: false }).find((g) => g.id === "ventas");
    expect(ventas(["order.manage", "payment.take"])?.items.find((i) => i.id === "estacion")).toMatchObject({
      href: "/estacion",
      labelKey: "nav.items.estacion",
    });
    expect(ventas(["order.manage"])?.items.map((i) => i.id)).not.toContain("estacion");
  });

  it("mesero sin payment.take ni shift.manage solo ve Caja", () => {
    expect(hrefs(build("waiter", ["order.manage"], { hasEmailSession: false }))).toEqual(["/caja", "/menu"]);
  });

  it("Menú (carta de solo lectura) está en Ventas para dueño, gerente, cajero y mesero", () => {
    for (const role of ["owner", "manager", "cashier", "waiter"] as const) {
      const ventas = build(role, ["order.manage"], { hasEmailSession: false }).find((g) => g.id === "ventas");
      expect(ventas?.items.map((i) => i.id), role).toContain("menu");
      expect(ventas?.items.find((i) => i.id === "menu")).toMatchObject({ href: "/menu", labelKey: "nav.items.menu" });
    }
  });

  it("Menú no aparece al cocinero ni a quien no tiene ningún permiso de ventas", () => {
    expect(hrefs(build("cook", ALL, { hasEmailSession: false }))).not.toContain("/menu");
    expect(hrefs(build("cashier", [], { hasEmailSession: false }))).not.toContain("/menu");
    expect(hrefs(build("cashier", ["reports.view"], { hasEmailSession: false }))).not.toContain("/menu");
  });

  it("cajero, mesero y cocina nunca reciben grupos de administración aunque tengan el permiso", () => {
    for (const role of ["cashier", "waiter", "cook"] as const) {
      const got = ids(build(role, ALL, { hasEmailSession: false }));
      for (const g of ["reportes", "catalogo", "inventario", "equipo", "ajustes"]) expect(got).not.toContain(g);
    }
  });

  it("cocina: solo /cocina", () => {
    expect(hrefs(build("cook", ["kitchen.manage"], { hasEmailSession: false }))).toEqual(["/cocina"]);
    expect(
      hrefs(build("cook", ["kitchen.manage"], { hasEmailSession: false, kitchenMode: "printer" })),
    ).toEqual(["/cocina"]);
  });

  it("sin permisos no hay grupos; permisos inválidos no rompen", () => {
    expect(build("cashier", [], { hasEmailSession: false })).toEqual([]);
    expect(build("cashier", undefined as unknown as string[], { hasEmailSession: false })).toEqual([]);
    // Un gerente sin permisos conserva solo los ajustes que sus pantallas abren por puesto.
    expect(ids(build("manager", undefined as unknown as string[]))).toEqual(["ajustes"]);
    expect(hrefs(build("manager", []))).not.toContain("/settings/tips");
  });

  it("cada grupo e ítem tiene clave i18n y los ids son únicos", () => {
    const nav = build("owner", ALL);
    const all = nav.flatMap((g) => g.items.map((i) => i.id));
    expect(new Set(all).size).toBe(all.length);
    for (const g of nav) {
      expect(g.labelKey).toBe(`nav.groups.${g.id}`);
      for (const i of g.items) expect(i.labelKey).toBe(`nav.items.${i.id}`);
    }
  });

  it("el menú mínimo no tiene grupos", () => {
    expect(MINIMAL_NAV).toEqual([]);
  });
});

describe("íconos del menú", () => {
  it("cada grupo e ítem tiene un ícono registrado", async () => {
    const { GROUPS, NAV_DEFS } = await import("@/lib/nav/menu");
    const { NAV_ICONS } = await import("@/components/ui/nav-icons");
    for (const g of GROUPS) expect(typeof NAV_ICONS[g.icon], `grupo ${g.id}`).toBe("function");
    for (const d of NAV_DEFS) expect(typeof NAV_ICONS[d.icon], `ítem ${d.id}`).toBe("function");
  });

  it("el grupo Inventario no repite el ícono de Catálogo", async () => {
    const { GROUPS } = await import("@/lib/nav/menu");
    const icon = (id: string) => GROUPS.find((g) => g.id === id)?.icon;
    expect(icon("inventario")).toBeDefined();
    expect(icon("inventario")).not.toBe(icon("catalogo"));
  });
});

describe("textos del menú", () => {
  it("cada grupo, ítem y miga tiene texto en es y en", async () => {
    const es = (await import("@/i18n/messages/es.json")).default as Record<string, unknown>;
    const en = (await import("@/i18n/messages/en.json")).default as Record<string, unknown>;
    const { GROUPS, NAV_DEFS } = await import("@/lib/nav/menu");
    const keys = [
      ...GROUPS.map((g) => `nav.groups.${g.id}`),
      ...NAV_DEFS.map((d) => `nav.items.${d.id}`),
      "nav.home", "nav.crumbs.new", "nav.crumbs.detail",
    ];
    const get = (m: Record<string, unknown>, k: string) =>
      k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], m);
    for (const k of keys) {
      expect(typeof get(es, k), `es ${k}`).toBe("string");
      expect(typeof get(en, k), `en ${k}`).toBe("string");
    }
  });
});
