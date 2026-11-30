import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import es from "@/i18n/messages/es.json";
import MobileDrawer from "@/components/shell/MobileDrawer";
import Sidebar from "@/components/shell/Sidebar";
import TopBar from "@/components/shell/TopBar";
import UserMenu from "@/components/shell/UserMenu";
import { buildNav } from "@/lib/nav/menu";

vi.mock("@/app/login/actions", () => ({ logoutAction: vi.fn() }));
vi.mock("@/i18n/actions", () => ({ setLocale: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/reportes",
  useSearchParams: () => new URLSearchParams(),
}));

const nav = buildNav({
  role: "owner",
  permissions: [
    "order.manage", "payment.take", "shift.manage", "reports.view", "catalog.manage", "clock.view",
    "staff.manage", "settings.manage", "kitchen.manage",
  ],
  hasEmailSession: true,
  kitchenMode: "screen",
});
const controls = { isOpen: (id: string) => id === "reportes", toggle: vi.fn() };

function render(el: unknown, props: Record<string, unknown>) {
  return renderToString(
    h(NextIntlClientProvider, { locale: "es", messages: es, children: h(el as never, props) }),
  );
}

describe("Sidebar", () => {
  const html = render(Sidebar, { nav, pathname: "/reportes", controls, onOpenPanel: vi.fn() });

  it("es un nav con aria-label y aria-current solo en la ruta activa", () => {
    expect(html).toContain('<nav aria-label="Navegación principal"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    const current = html.match(/<a\b[^>]*aria-current="page"[^>]*>/)![0];
    expect(current).toContain('href="/reportes"');
  });

  it("en inicio solo Inicio es la página actual", () => {
    const home = render(Sidebar, { nav, pathname: "/dashboard", controls, onOpenPanel: vi.fn() });
    expect(home.match(/aria-current="page"/g)).toHaveLength(1);
    expect(home.match(/<a\b[^>]*aria-current="page"[^>]*>/)![0]).toContain('href="/dashboard"');
  });

  it("los grupos son botones con aria-expanded que reflejan el estado", () => {
    const buttons = [...html.matchAll(/<button\b[^>]*aria-expanded="(?:true|false)"[^>]*>/g)];
    expect(buttons).toHaveLength(nav.length);
    expect(html).toMatch(/<button\b[^>]*aria-expanded="true"[^>]*aria-controls="nav-group-reportes"/);
    expect(html).toMatch(/<button\b[^>]*aria-expanded="false"[^>]*aria-controls="nav-group-ventas"/);
  });

  it("la franja de iconos conserva el nombre para lectores y tooltips", () => {
    expect(html).toContain('title="Ventas"');
    expect(html).toContain("sr-only");
  });

  it("enlaces y botones de 44 px (min-h-11)", () => {
    const found = [...html.matchAll(/<(?:a|button)\b[^>]*class="([^"]*)"/g)];
    expect(found.length).toBeGreaterThan(0);
    for (const m of found) expect(m[1]).toMatch(/min-h-11/);
  });

  it("solo muestra lo que lleva el menú (cajero: sin Reportes ni Ajustes)", () => {
    const cashier = buildNav({ role: "cashier", permissions: ["order.manage"], hasEmailSession: false, kitchenMode: "printer" });
    const out = render(Sidebar, { nav: cashier, pathname: "/caja", controls, onOpenPanel: vi.fn() });
    expect(out).toContain('href="/caja"');
    expect(out).not.toContain("/reportes");
    expect(out).not.toContain("/settings");
  });

  it("menú mínimo: solo Inicio", () => {
    const out = render(Sidebar, { nav: [], pathname: "/dashboard", controls, onOpenPanel: vi.fn() });
    expect(out).toContain('href="/dashboard"');
    expect(out).not.toContain("aria-expanded");
  });

  describe("Inventario", () => {
    const invNav = buildNav({
      role: "owner",
      permissions: ["inventory.view", "inventory.manage"],
      hasEmailSession: true,
      kitchenMode: "screen",
    });
    const invControls = { isOpen: (id: string) => id === "inventario", toggle: vi.fn() };
    const inv = render(Sidebar, { nav: invNav, pathname: "/inventario/costos", controls: invControls, onOpenPanel: vi.fn() });

    it("el grupo se llama Inventario y lista sus tres pestañas con texto en español", () => {
      expect(inv).toContain('title="Inventario"');
      expect(inv).toMatch(/<button\b[^>]*aria-expanded="true"[^>]*aria-controls="nav-group-inventario"/);
      for (const [href, label] of [
        ["/inventario/insumos", "Insumos y precios"],
        ["/inventario/recetas", "Recetas"],
        ["/inventario/costos", "Costos y márgenes"],
      ]) {
        expect(inv).toMatch(new RegExp(`<a\\b[^>]*href="${href}"[^>]*>[\\s\\S]*?${label}`));
      }
    });

    it("en /inventario/costos solo esa pestaña es la página actual", () => {
      expect(inv.match(/aria-current="page"/g)).toHaveLength(1);
      expect(inv.match(/<a\b[^>]*aria-current="page"[^>]*>/)![0]).toContain('href="/inventario/costos"');
    });

    it("un cajero no ve el enlace a /inventario", () => {
      const cashier = buildNav({ role: "cashier", permissions: ["order.manage", "inventory.view"], hasEmailSession: false, kitchenMode: "printer" });
      const out = render(Sidebar, { nav: cashier, pathname: "/caja", controls, onOpenPanel: vi.fn() });
      expect(out).not.toContain("/inventario");
    });
  });
});

describe("MobileDrawer", () => {
  it("cerrado no existe", () => {
    expect(render(MobileDrawer, { open: false, nav, pathname: "/caja", controls, onClose: vi.fn() })).toBe("");
  });

  it("abierto es un diálogo modal con nombre, botón de cerrar de 44 px y el nav", () => {
    const html = render(MobileDrawer, { open: true, nav, pathname: "/caja", controls, onClose: vi.fn() });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Menú"');
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-label="Cerrar menú"');
    expect(html).toContain("w-11");
    expect(html).toContain('aria-label="Navegación principal"');
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
  });
});

describe("TopBar", () => {
  const html = render(TopBar, {
    crumbs: [{ label: "Catálogo" }, { label: "Productos", href: "/catalog/products" }, { label: "Detalle" }],
    business: { name: "Mary Kekas", logoUrl: null },
    user: { name: "Luis", roleLabel: "Dueño" },
    menuOpen: false,
    onOpenMenu: vi.fn(),
  });

  it("trae botón de menú, miga de pan, negocio, idioma, tema y usuario", () => {
    expect(html).toContain('aria-label="Abrir menú"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('<nav aria-label="Ubicación"');
    expect(html).toContain("Mary Kekas");
    expect(html).toContain('aria-label="Idioma"');
    expect(html).toContain("Cambiar entre tema claro y oscuro");
    expect(html).toContain('aria-label="Menú de usuario"');
    expect(html).toContain('href="/catalog/products"');
  });

  it("el botón de menú mide 44 px", () => {
    const btn = html.match(/<button\b[^>]*aria-label="Abrir menú"[^>]*>/)![0];
    expect(btn).toMatch(/w-11/);
    expect(btn).toMatch(/min-h-11/);
  });
});

describe("UserMenu", () => {
  it("cerrado muestra el botón con aria-expanded y sin la acción de cerrar sesión", () => {
    const html = render(UserMenu, { name: "Luis", roleLabel: "Dueño" });
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Cerrar sesión");
  });
});

describe("estilo y movimiento", () => {
  const sources = ["AdminShell", "Sidebar", "SidebarGroup", "TopBar", "UserMenu", "MobileDrawer"].map((f) =>
    readFileSync(`src/components/shell/${f}.tsx`, "utf8"),
  );

  it("sin sombras, esquinas fuera de la escala ni colores sueltos", () => {
    for (const s of sources) {
      expect(s).not.toMatch(/(?<![\w-])shadow-(?!\[inset_)/);
      expect(s).not.toMatch(/(?<![\w-])rounded(?:-md|-sm)?(?![\w-])/);
      expect(s).not.toMatch(/\b(?:bg|text|border)-(?:white|black|gray|zinc|slate|red|blue|green)\b(?!\/50)/);
      expect(s).not.toMatch(/(?<![:\w-])opacity-(?:70|80)\b/);
    }
  });

  it("las animaciones viven solo bajo prefers-reduced-motion: no-preference y duran ≤ 250 ms", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    const start = css.indexOf("@media (prefers-reduced-motion: no-preference)");
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(0, start)).not.toMatch(/animation|transition|@keyframes/);
    const block = css.slice(start);
    const ms = [...block.matchAll(/(\d+)ms/g)].map((m) => Number(m[1]));
    expect(ms.length).toBeGreaterThan(0);
    for (const d of ms) expect(d).toBeLessThanOrEqual(250);
    // Solo transform y opacity se mueven.
    expect([...block.matchAll(/transition:\s*([\w-]+)/g)].map((m) => m[1])).toEqual(["transform"]);
  });
});
