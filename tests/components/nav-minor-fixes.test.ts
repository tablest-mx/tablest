import { readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import KeepSeriesInput from "@/app/reportes/_components/KeepSeriesInput";
import PeriodBar from "@/app/reportes/_components/PeriodBar";
import MobileDrawer from "@/components/shell/MobileDrawer";
import Sidebar from "@/components/shell/Sidebar";
import { breadcrumbsFor } from "@/lib/nav/breadcrumbs";
import { buildNav } from "@/lib/nav/menu";

// Hallazgos menores de la revisión del bloque Navegación.

const nav = vi.hoisted(() => ({ search: "" }));
vi.mock("@/app/login/actions", () => ({ logoutAction: vi.fn() }));
vi.mock("@/i18n/actions", () => ({ setLocale: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/reportes",
  useSearchParams: () => new URLSearchParams(nav.search),
}));
beforeEach(() => {
  nav.search = "";
});

const render = (el: unknown, props: Record<string, unknown>, locale: "es" | "en" = "es") =>
  renderToString(
    h(NextIntlClientProvider, { locale, messages: locale === "es" ? es : en, children: h(el as never, props) }),
  );
const src = (p: string) => readFileSync(p, "utf8");

describe("rango libre conserva la serie (?s=)", () => {
  const custom = {
    orgId: "o1",
    branchId: "b1",
    params: { kind: "custom", anchor: "2026-11-08", custom: { from: "2026-11-02", to: "2026-11-08" } },
    period: { fromDate: "2026-11-02", toDate: "2026-11-08", previous: { fromDate: "2026-10-26", toDate: "2026-11-01" } },
    today: "2026-11-18",
    timezone: "America/Mexico_City",
  };

  it("con ?s= en la dirección el formulario lleva <input type=hidden name=s>", () => {
    nav.search = "s=tips";
    const html = render(PeriodBar, custom);
    expect(html).toMatch(/<input type="hidden" name="s" value="tips"\/>/);
  });

  it("sin ?s= (o con uno inválido) no agrega nada", () => {
    expect(render(KeepSeriesInput, {})).toBe("");
    nav.search = "s=<script>";
    expect(render(KeepSeriesInput, {})).toBe("");
  });
});

describe("migas de pan en raíces de sección y /staff", () => {
  it("/catalog, /equipo y /staff ya no quedan vacías", () => {
    expect(breadcrumbsFor("/catalog")).toEqual([{ labelKey: "nav.groups.catalogo" }]);
    expect(breadcrumbsFor("/equipo")).toEqual([{ labelKey: "nav.groups.equipo" }]);
    expect(breadcrumbsFor("/staff")).toEqual([{ labelKey: "nav.groups.equipo" }, { labelKey: "nav.crumbs.staff" }]);
    expect(breadcrumbsFor("/desconocida")).toEqual([]);
  });

  it("el texto de /staff existe en es y en", () => {
    expect(es.nav.crumbs.staff).toBe("Cuentas y PIN");
    expect(en.nav.crumbs.staff).toBe("Accounts and PINs");
  });
});

describe("ids únicos entre la franja de iconos y el panel", () => {
  const all = buildNav({
    role: "owner",
    permissions: ["order.manage", "reports.view", "catalog.manage"],
    hasEmailSession: true,
    kitchenMode: "printer",
  });
  const controls = { isOpen: () => true, toggle: vi.fn() };

  it("la barra y el panel abiertos a la vez no repiten id nav-group-*", () => {
    const html =
      render(Sidebar, { nav: all, pathname: "/reportes", controls, onOpenPanel: vi.fn() }) +
      render(MobileDrawer, { open: true, nav: all, pathname: "/reportes", controls, onClose: vi.fn() });
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    // Cada aria-controls apunta a un id que existe.
    for (const m of html.matchAll(/aria-controls="([^"]+)"/g)) expect(ids).toContain(m[1]);
  });
});

describe("menú de usuario, panel y conteo", () => {
  it("el menú de usuario se cierra cuando el foco sale (Tab)", () => {
    const s = src("src/components/shell/UserMenu.tsx");
    expect(s).toContain("onBlur");
    expect(s).toContain("relatedTarget");
  });

  it("el panel móvil se cierra (y suelta el bloqueo del body) al ensanchar a ≥ 1280 px", () => {
    const s = src("src/components/shell/AdminShell.tsx");
    expect(s).toContain('useMediaQuery("(min-width: 80rem)")');
    expect(s).toMatch(/if \(wide[^\n]*setPanelOpen\(false\)/);
  });

  it("CountUp no parpadea X→0→X al hidratar: arranca del valor del servidor", () => {
    const s = src("src/components/motion/CountUp.tsx");
    expect(s).toContain("useSyncExternalStore");
    expect(s).toMatch(/useRef\(fromServer \? target : 0\)/);
  });
});
