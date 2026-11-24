import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import es from "@/i18n/messages/es.json";
import MobileDrawer from "@/components/shell/MobileDrawer";
import Sidebar from "@/components/shell/Sidebar";
import TopBar from "@/components/shell/TopBar";
import { buildNav } from "@/lib/nav/menu";
import { currentOrgFrom, hrefWithOrg } from "@/lib/nav/org";

const mock = vi.hoisted(() => ({ search: "" }));
vi.mock("@/app/login/actions", () => ({ logoutAction: vi.fn() }));
vi.mock("@/i18n/actions", () => ({ setLocale: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/catalog/products",
  useSearchParams: () => new URLSearchParams(mock.search),
}));

beforeEach(() => {
  mock.search = "";
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

describe("currentOrgFrom", () => {
  it("toma el org de la dirección solo si es un UUID", () => {
    expect(currentOrgFrom(new URLSearchParams(`org=${B}`))).toBe(B);
    expect(currentOrgFrom(new URLSearchParams(`org=${B.toUpperCase()}`))).toBe(B);
    for (const bad of ["", "org=", "org=abc", `org=${B}x`, "x=1"]) {
      expect(currentOrgFrom(new URLSearchParams(bad))).toBeNull();
    }
    expect(currentOrgFrom(null)).toBeNull();
  });
});

describe("hrefWithOrg", () => {
  it("las pantallas que eligen negocio con ?org= llevan el negocio ACTUAL, no el del menú", () => {
    expect(hrefWithOrg(`/reportes?org=${A}`, B)).toBe(`/reportes?org=${B}`);
    expect(hrefWithOrg(`/catalog/products?org=${A}`, B)).toBe(`/catalog/products?org=${B}`);
    expect(hrefWithOrg("/settings/negocio", B)).toBe(`/settings/negocio?org=${B}`);
    expect(hrefWithOrg("/cocina", B)).toBe(`/cocina?org=${B}`);
    expect(hrefWithOrg("/catalog/tables", B)).toBe(`/catalog/tables?org=${B}`);
  });

  it("lo que no usa ?org= queda igual (caja, equipo, inicio)", () => {
    for (const href of ["/caja", "/caja/ventas", "/caja/turno", "/equipo/presentes", "/dashboard", "/settings/tips"]) {
      expect(hrefWithOrg(href, B)).toBe(href);
    }
  });

  it("sin negocio en la dirección el enlace queda como llegó", () => {
    expect(hrefWithOrg(`/reportes?org=${A}`, null)).toBe(`/reportes?org=${A}`);
    expect(hrefWithOrg("/reportes", null)).toBe("/reportes");
  });

  it("conserva el resto de la consulta y una ruta con subpáginas cuenta como la pantalla", () => {
    expect(hrefWithOrg(`/reportes?x=1&org=${A}`, B)).toBe(`/reportes?x=1&org=${B}`);
    expect(hrefWithOrg("/catalog/products/abc", B)).toBe(`/catalog/products/abc?org=${B}`);
  });

  it("un org inválido nunca se escribe en el enlace", () => {
    expect(hrefWithOrg("/reportes", "no-es-uuid")).toBe("/reportes");
    expect(hrefWithOrg("/reportes", `${B}&x=1`)).toBe("/reportes");
  });
});

describe("el menú conserva el negocio actual al navegar (dueño de varios negocios)", () => {
  // El menú se armó con el negocio A (el primero), pero la pantalla abierta es del negocio B.
  const nav = buildNav({
    role: "owner",
    permissions: ["order.manage", "payment.take", "shift.manage", "reports.view", "catalog.manage", "clock.view", "staff.manage", "settings.manage", "kitchen.manage"],
    hasEmailSession: true,
    kitchenMode: "screen",
    orgId: A,
  });
  const controls = { isOpen: () => true, toggle: vi.fn() };
  const render = (el: unknown, props: Record<string, unknown>) =>
    renderToString(h(NextIntlClientProvider, { locale: "es", messages: es, children: h(el as never, props) }));

  it("sin ?org= en la dirección, el menú sigue con el negocio con el que se armó", () => {
    const html = render(Sidebar, { nav, pathname: "/catalog/products", controls, onOpenPanel: vi.fn() });
    expect(html).toContain(`href="/reportes?org=${A}"`);
    expect(html).not.toContain(B);
  });

  it("con ?org=B en la dirección, catálogo, reportes y ajustes apuntan a B", () => {
    mock.search = `org=${B}`;
    const html = render(Sidebar, { nav, pathname: "/catalog/products", controls, onOpenPanel: vi.fn() });
    expect(html).toContain(`href="/reportes?org=${B}"`);
    expect(html).toContain(`href="/catalog/categories?org=${B}"`);
    expect(html).toContain(`href="/settings/negocio?org=${B}"`);
    expect(html).not.toContain(A);
    // Lo que no depende del negocio no cambia.
    expect(html).toContain('href="/caja"');
    expect(html).toContain('href="/equipo/presentes"');
  });

  it("el panel deslizante hace lo mismo", () => {
    mock.search = `org=${B}`;
    const html = render(MobileDrawer, { open: true, nav, pathname: "/reportes", controls, onClose: vi.fn() });
    expect(html).toContain(`href="/reportes?org=${B}"`);
    expect(html).not.toContain(A);
  });

  it("la miga de pan también conserva el negocio", () => {
    mock.search = `org=${B}`;
    const html = render(TopBar, {
      crumbs: [{ label: "Catálogo" }, { label: "Productos", href: "/catalog/products" }, { label: "Detalle" }],
      business: { name: "Mary Kekas", logoUrl: null },
      user: { name: "Luis", roleLabel: "Dueño" },
      menuOpen: false,
      onOpenMenu: vi.fn(),
    });
    expect(html).toContain(`href="/catalog/products?org=${B}"`);
  });

  it("un ?org= falso en la dirección no se cuela en los enlaces", () => {
    mock.search = `org=${encodeURIComponent('"><script>')}`;
    const html = render(Sidebar, { nav, pathname: "/reportes", controls, onOpenPanel: vi.fn() });
    expect(html).not.toContain("script");
    expect(html).toContain(`href="/reportes?org=${A}"`);
  });
});
