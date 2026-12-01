import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isItemActive } from "@/lib/nav/active";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import { buildNav, MINIMAL_NAV, type NavInput } from "@/lib/nav/menu";
import { NAV_PERMISSION_KEYS, buildNavSafe, quickLinksFor, todayRange } from "@/lib/nav/shell";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const es = JSON.parse(read("src/i18n/messages/es.json"));
const en = JSON.parse(read("src/i18n/messages/en.json"));

const ORG = "11111111-1111-4111-8111-111111111111";
const ALL = [...NAV_PERMISSION_KEYS];
const base = (over: Partial<NavInput> = {}): NavInput => ({
  role: "owner",
  permissions: ALL,
  hasEmailSession: true,
  kitchenMode: "screen",
  ...over,
});
const hrefs = (nav: ReturnType<typeof buildNav>) => nav.flatMap((g) => g.items.map((i) => i.href));

describe("negocio en los enlaces (?org=)", () => {
  it("con negocio, catálogo, reportes y cocina llevan ?org= y lo demás no", () => {
    const all = buildNav({ ...base(), orgId: ORG });
    const byId = Object.fromEntries(all.flatMap((g) => g.items).map((i) => [i.id, i.href]));
    expect(byId.productos).toBe(`/catalog/products?org=${ORG}`);
    expect(byId.mesas).toBe(`/catalog/tables?org=${ORG}`);
    expect(byId.reportes).toBe(`/reportes?org=${ORG}`);
    expect(byId.cocina).toBe(`/cocina?org=${ORG}`);
    expect(byId.negocio).toBe(`/settings/negocio?org=${ORG}`);
    expect(byId.inventario_insumos).toBe(`/inventario/insumos?org=${ORG}`);
    expect(byId.inventario_recetas).toBe(`/inventario/recetas?org=${ORG}`);
    expect(byId.inventario_costos).toBe(`/inventario/costos?org=${ORG}`);
    expect(byId.inventario_existencias).toBe(`/inventario/existencias?org=${ORG}`);
    expect(byId.inventario_compras).toBe(`/inventario/compras?org=${ORG}`);
    expect(byId.inventario_conteos).toBe(`/inventario/conteos?org=${ORG}`);
    expect(byId.caja).toBe("/caja");
    expect(byId.presentes).toBe("/equipo/presentes");
  });

  it("sin negocio o con un id inválido los enlaces quedan sin query", () => {
    for (const orgId of [undefined, null, "", "no-es-uuid", `${ORG}&x=1`]) {
      expect(hrefs(buildNav({ ...base(), orgId })).some((h) => h.includes("?"))).toBe(false);
    }
  });

  it("el enlace activo y la miga de pan siguen funcionando con ?org= en el href", () => {
    const items = buildNav({ ...base(), orgId: ORG }).flatMap((g) => g.items);
    const productos = items.find((i) => i.id === "productos")!;
    expect(isItemActive("/catalog/products", productos)).toBe(true);
    expect(isItemActive("/catalog/products/abc", productos)).toBe(true);
    expect(isItemActive("/catalog/categories", productos)).toBe(false);
    const costos = items.find((i) => i.id === "inventario_costos")!;
    expect(isItemActive("/inventario/costos", costos)).toBe(true);
    expect(isItemActive("/inventario/recetas", costos)).toBe(false);
    expect(breadcrumbsFor("/inventario/costos")).toHaveLength(2);
    const caja = items.find((i) => i.id === "caja")!;
    expect(isItemActive("/caja/cuenta/1", caja)).toBe(true);
    expect(breadcrumbsFor("/catalog/products/abc")).toHaveLength(3);
  });
});

describe("permisos que se leen para el menú", () => {
  it("incluyen inventory.view (el menú de Inventario depende de él; inventory.manage lo exigen las pantallas)", () => {
    expect(NAV_PERMISSION_KEYS).toContain("inventory.view");
  });

  it("incluyen customer.manage (el menú de Clientes depende de él)", () => {
    expect(NAV_PERMISSION_KEYS).toContain("customer.manage");
  });

  it("con todos los permisos leídos, dueño y gerente ven Inventario; sin inventory.view, no", () => {
    for (const role of ["owner", "manager"] as const) {
      expect(buildNavSafe(base({ role }), ORG).map((g) => g.id), role).toContain("inventario");
      const sin = ALL.filter((k) => k !== "inventory.view");
      expect(buildNavSafe(base({ role, permissions: sin }), ORG).map((g) => g.id), role).not.toContain("inventario");
    }
  });
});

describe("menú seguro", () => {
  it("sin datos o si la construcción falla, queda el menú mínimo", () => {
    expect(buildNavSafe(null)).toEqual(MINIMAL_NAV);
    const broken = { get role(): never { throw new Error("falla"); } } as unknown as NavInput;
    expect(buildNavSafe(broken)).toEqual(MINIMAL_NAV);
  });

  it("con datos válidos devuelve lo mismo que buildNav", () => {
    expect(buildNavSafe(base(), ORG)).toEqual(buildNav({ ...base(), orgId: ORG }));
  });

  it("cajero, mesero y cocina nunca reciben grupos de administración, aunque tengan todos los permisos", () => {
    for (const role of ["cashier", "waiter", "cook"] as const) {
      const nav = buildNavSafe(base({ role, hasEmailSession: false }), ORG);
      const ids = nav.map((g) => g.id);
      for (const admin of ["reportes", "catalogo", "inventario", "equipo", "ajustes"]) expect(ids).not.toContain(admin);
      expect(hrefs(nav).some((h) => /^\/(catalog|reportes|inventario|settings|dispositivos|equipo|staff)/.test(h))).toBe(false);
    }
  });

  it("un cajero solo ve las pantallas de caja y un cocinero solo la cocina", () => {
    const cashier = buildNavSafe(base({ role: "cashier", hasEmailSession: false, permissions: ["order.manage", "payment.take"] }));
    expect(hrefs(cashier)).toEqual(["/caja", "/caja/ventas", "/estacion", "/menu"]);
    const cook = buildNavSafe(base({ role: "cook", hasEmailSession: false, permissions: ["kitchen.manage"] }), ORG);
    expect(hrefs(cook)).toEqual([`/cocina?org=${ORG}`]);
  });

  it("gerente sin reports.view ni catalog.manage no ve esos grupos", () => {
    const perms = ALL.filter((k) => k !== "reports.view" && k !== "catalog.manage");
    const ids = buildNavSafe(base({ role: "manager", permissions: perms })).map((g) => g.id);
    expect(ids).not.toContain("reportes");
    expect(ids).not.toContain("catalogo");
    expect(ids).toContain("equipo");
  });
});

describe("accesos rápidos y cifras del día", () => {
  it("los accesos rápidos salen del menú permitido, en orden fijo y sin duplicados", () => {
    const quick = quickLinksFor(buildNavSafe(base(), ORG));
    expect(quick.map((q) => q.id)).toEqual(["caja", "ventas", "turno", "reportes", "productos", "presentes", "cocina", "negocio"]);
    expect(quickLinksFor(buildNavSafe(base({ role: "cashier", hasEmailSession: false, permissions: ["order.manage"] })))).toEqual([
      expect.objectContaining({ id: "caja" }),
    ]);
    expect(quickLinksFor(MINIMAL_NAV)).toEqual([]);
  });

  it("hoy va de la medianoche local de la sucursal a ahora", () => {
    const now = new Date("2026-11-20T03:30:00Z"); // 19 nov, 21:30 en Ciudad de México (UTC-6)
    const r = todayRange(now, "America/Mexico_City")!;
    expect(r.from.toISOString()).toBe("2026-11-19T06:00:00.000Z");
    expect(r.to.toISOString()).toBe(now.toISOString());
    expect(todayRange(now, "zona/falsa")).toBeNull();
  });
});

function walk(dir: string): string[] {
  return readdirSync(join(process.cwd(), dir)).flatMap((n) => {
    const rel = `${dir}/${n}`;
    return statSync(join(process.cwd(), rel)).isDirectory() ? walk(rel) : [rel];
  });
}

describe("integración del shell en el código", () => {
  const sections = ["dashboard", "catalog", "equipo", "reportes", "inventario", "settings", "dispositivos", "staff", "clientes"];

  it("cada sección de administración tiene un layout que usa AdminFrame", () => {
    for (const s of sections) expect(read(`src/app/${s}/layout.tsx`), s).toContain("AdminFrame");
  });

  it("AdminFrame lee la sesión una sola vez, cae al menú mínimo y no pone <main>", () => {
    const frame = read("src/components/shell/AdminFrame.tsx");
    expect(frame).toContain("loadShell");
    expect(frame).not.toMatch(/<main\b/);
    const loader = read("src/lib/nav/load-shell.ts");
    expect(loader).toContain("cache(");
    expect(loader).toContain("orgs: []");
    expect(loader).toMatch(/catch/);
    expect(loader).toContain("redirect(\"/login\")");
    expect(read("src/components/shell/AdminShell.tsx")).not.toMatch(/<main\b/);
  });

  it("las secciones no repiten el pie, ni botones 'Volver al inicio', ni un segundo <main> anidado", () => {
    for (const s of sections) {
      for (const file of walk(`src/app/${s}`).filter((f) => f.endsWith(".tsx"))) {
        const src = read(file);
        if (file.endsWith("/layout.tsx") && s !== "dashboard") {
          // el layout solo envuelve; el pie lo pone AdminFrame
          expect(src, file).not.toContain("<PlatformFooter");
        } else {
          expect(src, file).not.toContain("<PlatformFooter");
        }
        expect(src, file).not.toMatch(/href="\/dashboard"/);
        expect((src.match(/<main\b/g) ?? []).length, file).toBeLessThanOrEqual(2); // varias ramas de la misma página
      }
    }
  });

  it("caja conserva su diseño sin barra lateral y solo añade el botón de menú", () => {
    for (const f of ["src/app/caja/page.tsx", "src/app/caja/ventas/page.tsx", "src/app/caja/turno/page.tsx"]) {
      expect(read(f), f).toContain("CajaMenu");
    }
    for (const f of walk("src/app/caja").filter((x) => x.endsWith(".tsx"))) {
      expect(read(f), f).not.toContain("AdminShell");
      expect(read(f), f).not.toContain("AdminFrame");
    }
    expect(existsLayout("src/app/caja")).toBe(false);
    for (const dir of ["cocina", "checador", "login"]) {
      for (const f of walk(`src/app/${dir}`).filter((x) => x.endsWith(".tsx"))) {
        expect(read(f), f).not.toContain("AdminFrame");
      }
    }
    const button = read("src/components/shell/CajaMenuButton.tsx");
    expect(button).toContain("MobileDrawer");
    expect(button).toContain("btnSquare");
  });

  it("el tablero de inicio muestra accesos rápidos y cifras solo con reports.view y sesión con correo", () => {
    const page = read("src/app/dashboard/page.tsx");
    expect(page).toContain("dashboardLinks");
    expect(page).toContain("activeShell");
    expect(page).toContain("searchParams");
    expect(page).toContain("loadTodayFigures");
    expect(page).toContain("showFigures");
    expect(read("src/app/dashboard/_lib/today.ts")).toContain("todayRange");
    expect(page).toContain("hasEmailSession");
    expect(page).not.toContain("PlatformFooter");
  });
});

function existsLayout(dir: string): boolean {
  try {
    readFileSync(join(process.cwd(), dir, "layout.tsx"));
    return true;
  } catch {
    return false;
  }
}

describe("textos nuevos en es y en", () => {
  it("el tablero y el menú de caja tienen texto en los dos idiomas", () => {
    for (const m of [es, en]) {
      for (const key of ["quickTitle", "todayTitle", "todaySales", "todayOrders", "openAccounts", "figuresUnavailable", "noAccessYet"]) {
        expect(typeof m.dashboard[key], key).toBe("string");
      }
    }
  });
});
