import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import es from "@/i18n/messages/es.json";
import AdminShell from "@/components/shell/AdminShell";
import TopBar from "@/components/shell/TopBar";
import { currentOrgFrom, hrefWithOrg } from "@/lib/nav/org";
import { NAV_PERMISSION_KEYS, shellOrgFrom, type ShellData } from "@/lib/nav/shell";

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

describe("el marco usa el menú del negocio que se ve (?org= propio)", () => {
  const ALL = [...NAV_PERMISSION_KEYS];
  const one = (orgId: string, role: "owner" | "cashier", permissions: string[], name: string) =>
    shellOrgFrom({
      orgId,
      role,
      permissions,
      hasEmailSession: true,
      kitchenMode: "screen",
      business: { name, logoUrl: null },
      user: { name: "Luis", roleLabel: role === "owner" ? "Dueño" : "Cajero" },
    });
  // Cajero en A (negocio por omisión) y dueño en B.
  const data: ShellData = {
    orgs: [one(A, "cashier", ["order.manage", "payment.take"], "Negocio A"), one(B, "owner", ALL, "Negocio B")],
    defaultOrgId: A,
    hasEmailSession: true,
    fallbackUser: { name: "luis@example.com", roleLabel: "" },
  };
  const render = (el: unknown, props: Record<string, unknown>) =>
    renderToString(h(NextIntlClientProvider, { locale: "es", messages: es, children: h(el as never, props) }));

  it("sin ?org= queda el menú de cajero de A", () => {
    const html = render(AdminShell, { data, children: null });
    expect(html).toContain('href="/caja"');
    expect(html).not.toContain("/reportes");
    expect(html).toContain("Negocio A");
  });

  it("con ?org=B el menú, el negocio y el puesto son los de dueño en B", () => {
    mock.search = `org=${B}`;
    const html = render(AdminShell, { data, children: null });
    expect(html).toContain(`href="/reportes?org=${B}"`);
    expect(html).toContain(`href="/catalog/categories?org=${B}"`);
    expect(html).toContain("Negocio B");
    expect(html).not.toContain(A);
  });

  it("un ?org= ajeno o falso se ignora: menú de A, sin permisos de nadie más", () => {
    for (const bad of ["33333333-3333-4333-8333-333333333333", encodeURIComponent('"><script>')]) {
      mock.search = `org=${bad}`;
      const html = render(AdminShell, { data, children: null });
      expect(html).not.toContain("/reportes");
      expect(html).not.toContain("script>");
      expect(html).not.toContain("33333333");
      expect(html).toContain("Negocio A");
    }
  });

  it("la miga de pan conserva el negocio activo", () => {
    const html = render(TopBar, {
      crumbs: [{ label: "Catálogo" }, { label: "Productos", href: "/catalog/products" }, { label: "Detalle" }],
      business: { name: "Mary Kekas", logoUrl: null },
      user: { name: "Luis", roleLabel: "Dueño" },
      orgId: B,
      menuOpen: false,
      onOpenMenu: vi.fn(),
    });
    expect(html).toContain(`href="/catalog/products?org=${B}"`);
  });
});
