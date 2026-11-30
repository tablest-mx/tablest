import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement as h, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";

// Estructura de /inventario: marco con pestañas, aviso de acceso, redirección y pantallas base.

const ORG = "11111111-1111-4111-8111-111111111111";
const BRANCH = "22222222-2222-4222-8222-222222222222";

const m = vi.hoisted(() => ({
  pathname: "/inventario/insumos",
  search: "",
  state: { canView: true, canManage: true },
  locale: "es" as "es" | "en",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => m.pathname,
  useSearchParams: () => new URLSearchParams(m.search),
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { redirectTo: to });
  },
}));
vi.mock("next-intl/server", async () => {
  const lookup = (root: unknown, key: string) =>
    key.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), root);
  return {
    getTranslations: async (ns: string) => {
      const messages = (await import(m.locale === "es" ? "@/i18n/messages/es.json" : "@/i18n/messages/en.json")).default;
      return (key: string) => String(lookup(messages, `${ns}.${key}`));
    },
  };
});
vi.mock("@/components/shell/AdminFrame", () => ({
  default: ({ children }: { children: ReactNode }) => h("div", { "data-frame": "admin" }, children),
}));
vi.mock("@/components/DeviceIdleLock", () => ({ default: () => h("i", { "data-idle-lock": "" }) }));
vi.mock("@/app/inventario/_lib/access", () => ({
  loadInventoryLayoutState: async () => m.state,
  loadInventoryAccess: vi.fn(),
}));

import InventarioNav from "@/app/inventario/_components/InventarioNav";
import AccessNotice from "@/app/inventario/_components/AccessNotice";
import InventarioLayout from "@/app/inventario/layout";
import Loading from "@/app/inventario/loading";
import InventarioIndex from "@/app/inventario/page";
import CostosPage from "@/app/inventario/costos/page";
import InsumosPage from "@/app/inventario/insumos/page";
import RecetasPage from "@/app/inventario/recetas/page";
import { inventoryTabs } from "@/lib/inventory/tabs";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const provide = (node: ReactNode, locale: "es" | "en" = "es") =>
  renderToString(h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: node }));

beforeEach(() => {
  m.pathname = "/inventario/insumos";
  m.search = "";
  m.state = { canView: true, canManage: true };
  m.locale = "es";
});

describe("pestañas (InventarioNav)", () => {
  it("pinta las tres pestañas con su texto y solo la ruta actual lleva aria-current", () => {
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }));
    expect(html).toContain('<nav aria-label="Secciones de Inventario"');
    for (const name of ["Insumos y precios", "Recetas", "Costos y márgenes"]) expect(html).toContain(name);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    const current = html.match(/<a\b[^>]*aria-current="page"[^>]*>/)![0];
    expect(current).toContain('href="/inventario/insumos"');
  });

  it("una subruta de la pestaña también la marca como actual", () => {
    m.pathname = "/inventario/costos/detalle";
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }));
    expect(html.match(/<a\b[^>]*aria-current="page"[^>]*>/)![0]).toContain('href="/inventario/costos"');
  });

  it("conserva el negocio y la sucursal de la dirección en cada pestaña", () => {
    m.search = `org=${ORG}&branch=${BRANCH}&x=1`;
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }));
    const hrefs = [...html.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((x) => x[1].replaceAll("&amp;", "&"));
    expect(hrefs).toEqual([
      `/inventario/insumos?org=${ORG}&branch=${BRANCH}`,
      `/inventario/recetas?org=${ORG}&branch=${BRANCH}`,
      `/inventario/costos?org=${ORG}&branch=${BRANCH}`,
    ]);
  });

  it("con un org que no es UUID no copia nada a los enlaces", () => {
    m.search = "org=%22%3E%3Cscript%3E";
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }));
    expect(html).not.toContain("script");
    expect(html).toContain('href="/inventario/insumos"');
  });

  it("los enlaces son objetivos táctiles de 44 px", () => {
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }));
    expect(html.match(/min-h-11/g)!.length).toBeGreaterThanOrEqual(3);
  });

  it("también en inglés", () => {
    const html = provide(h(InventarioNav, { items: inventoryTabs(true) }), "en");
    for (const name of ["Items and prices", "Recipes", "Costs and margins"]) expect(html).toContain(name);
  });
});

describe("marco (layout)", () => {
  const render = async (locale: "es" | "en" = "es") => {
    m.locale = locale;
    const el = await InventarioLayout({ children: h("p", { "data-child": "" }, "hijo") });
    return provide(el, locale);
  };

  it("con acceso: usa AdminFrame, un h1 'Inventario', las pestañas y la pantalla hija", async () => {
    const html = await render();
    expect(html).toContain('data-frame="admin"');
    expect(html).toContain("<h1");
    expect(html).toMatch(/<h1[^>]*>Inventario<\/h1>/);
    expect(html).toContain("Insumos y precios");
    expect(html).toContain('data-child=""');
    expect(html).not.toContain('role="alert"');
    expect(html.match(/<main\b/g)).toHaveLength(1);
  });

  it("quien solo puede ver recibe el aviso de solo lectura y las mismas pestañas", async () => {
    m.state = { canView: true, canManage: false };
    const html = await render();
    expect(html).toContain(es.inventario.readOnly);
    expect(html).toContain("Costos y márgenes");
    expect(html).toContain('data-child=""');
  });

  it("quien puede administrar no ve el aviso de solo lectura", async () => {
    expect(await render()).not.toContain(es.inventario.readOnly);
  });

  it("sin permiso: muestra 'sin permiso' en lugar de las pestañas y de la pantalla", async () => {
    m.state = { canView: false, canManage: false };
    const html = await render();
    expect(html).toContain('role="alert"');
    expect(html).toContain(es.inventario.noAccess);
    expect(html).not.toContain("Insumos y precios");
    expect(html).not.toContain('data-child=""');
  });

  it("en inglés usa los textos de en.json", async () => {
    const html = await render("en");
    expect(html).toMatch(/<h1[^>]*>Inventory<\/h1>/);
  });
});

describe("aviso de acceso (AccessNotice)", () => {
  const text = async (state: Parameters<typeof AccessNotice>[0]["state"], locale: "es" | "en" = "es") => {
    m.locale = locale;
    return provide(await AccessNotice({ state }), locale).replaceAll("&#x27;", "'");
  };

  it("sin permiso: alerta con el texto de noAccess", async () => {
    const html = await text({ state: "noAccess" });
    expect(html).toContain('role="alert"');
    expect(html).toContain(es.inventario.noAccess);
  });

  it("sin sucursal elegible: un estado claro (no un error) con el texto de noBranch", async () => {
    const html = await text({ state: "noBranch", ctx: { db: {} as never, orgId: ORG, branchId: null }, canManage: true });
    expect(html).toContain('role="status"');
    expect(html).toContain(es.inventario.noBranch);
    expect(html).not.toContain('role="alert"');
  });

  it("errores: el texto de errors.<llave>, en español y en inglés", async () => {
    for (const error of ["unauthenticated", "forbidden", "invalid", "not_found", "conflict", "failed"] as const) {
      expect(await text({ state: "error", error })).toContain((es.inventario.errors as Record<string, string>)[error]);
      expect(await text({ state: "error", error }, "en")).toContain((en.inventario.errors as Record<string, string>)[error]);
    }
  });
});

describe("redirección desde /inventario", () => {
  const go = async (searchParams: Record<string, string | string[] | undefined>) => {
    try {
      await InventarioIndex({ searchParams: Promise.resolve(searchParams) });
    } catch (e) {
      return (e as { redirectTo?: string }).redirectTo;
    }
    return undefined;
  };

  it("lleva a /inventario/insumos", async () => {
    expect(await go({})).toBe("/inventario/insumos");
  });

  it("conserva el negocio y la sucursal elegidos", async () => {
    expect(await go({ org: ORG, branch: BRANCH })).toBe(`/inventario/insumos?org=${ORG}&branch=${BRANCH}`);
    expect(await go({ org: [ORG, "otro"] })).toBe(`/inventario/insumos?org=${ORG}`);
  });

  it("no copia a la dirección nada que no sea un UUID", async () => {
    expect(await go({ org: "https://malo.example", branch: "x&y=1", otro: "z" })).toBe("/inventario/insumos");
  });
});

describe("pantallas base (stubs)", () => {
  it("cada una muestra su título y el texto 'próximamente', y nada más", async () => {
    const cases: [() => Promise<ReactNode>, string][] = [
      [InsumosPage, "Insumos y precios"],
      [RecetasPage, "Recetas"],
      [CostosPage, "Costos y márgenes"],
    ];
    for (const [page, title] of cases) {
      const html = renderToString((await page()) as never);
      expect(html).toContain(`>${title}</h2>`);
      expect(html).toContain(es.inventario.comingSoon);
    }
  });

  it("cada pantalla vive en su propio archivo y no importa servicio ni acciones (otro agente la reemplaza entera)", () => {
    for (const f of ["insumos", "recetas", "costos"]) {
      const code = src(`src/app/inventario/${f}/page.tsx`);
      expect(code, f).not.toMatch(/^import .*(inventory\/service|inventario\/actions|_lib\/access)/m);
      expect(code, f).toContain("export default");
    }
  });
});

describe("esqueleto de carga", () => {
  it("existe y es un componente por defecto", async () => {
    expect(typeof Loading).toBe("function");
    expect(src("src/app/inventario/loading.tsx")).toContain("PageSkeleton");
  });
});

describe("el layout usa AdminFrame y no repite pie ni <main> anidado", () => {
  it("fuente del layout", () => {
    const code = src("src/app/inventario/layout.tsx");
    expect(code).toContain("AdminFrame");
    expect(code).not.toContain("PlatformFooter");
    expect(code).not.toMatch(/href="\/dashboard"/);
  });
});
