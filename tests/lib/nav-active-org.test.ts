import { describe, expect, it } from "vitest";
import { NAV_PERMISSION_KEYS, activeShell, dashboardLinks, shellOrgFrom, type ShellData } from "@/lib/nav/shell";

// Negocio activo del shell: el menú, el rol y los permisos son SIEMPRE los del negocio que se ve
// (`?org=` válido y propio) y, si no, los del negocio por omisión. Nunca los de otro negocio.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const AJENO = "33333333-3333-4333-8333-333333333333";
const ALL = [...NAV_PERMISSION_KEYS];
const CAJERO = ["order.manage", "payment.take", "shift.manage"];

function data(orgs: Parameters<typeof shellOrgFrom>[0][], defaultOrgId: string | null = orgs[0]?.orgId ?? null): ShellData {
  return {
    orgs: orgs.map(shellOrgFrom),
    defaultOrgId,
    hasEmailSession: true,
    fallbackUser: { name: "luis@example.com", roleLabel: "" },
  };
}
const org = (orgId: string, role: "owner" | "manager" | "cashier", permissions: string[], name: string) => ({
  orgId,
  role,
  permissions,
  hasEmailSession: true,
  kitchenMode: "screen" as const,
  business: { name, logoUrl: null },
  user: { name: "Luis", roleLabel: role },
});
const ids = (nav: { items: { id: string; href: string }[] }[]) => nav.flatMap((g) => g.items.map((i) => i.id));
const hrefs = (nav: { items: { id: string; href: string }[] }[]) => nav.flatMap((g) => g.items.map((i) => i.href));

describe("cajero en A y dueño en B", () => {
  const shell = data([org(A, "cashier", CAJERO, "Negocio A"), org(B, "owner", ALL, "Negocio B")]);

  it("en /reportes?org=B recibe el menú y los permisos de dueño de B", () => {
    const s = activeShell(shell, B);
    expect(s.orgId).toBe(B);
    expect(s.role).toBe("owner");
    expect(s.permissions).toContain("reports.view");
    expect(ids(s.nav)).toContain("reportes");
    expect(hrefs(s.nav)).toContain(`/reportes?org=${B}`);
    expect(hrefs(s.nav).join(" ")).not.toContain(A);
    expect(s.business.name).toBe("Negocio B");
  });

  it("sin ?org= queda el negocio por omisión (A) con su menú de cajero", () => {
    const s = activeShell(shell, null);
    expect(s.orgId).toBe(A);
    expect(s.role).toBe("cashier");
    expect(ids(s.nav)).not.toContain("reportes");
  });

  it("el org de la dirección se compara sin importar mayúsculas", () => {
    expect(activeShell(shell, B.toUpperCase()).orgId).toBe(B);
  });

  it("org inválido o ajeno se ignora: queda A, nunca permisos de otro negocio", () => {
    for (const bad of ["no-es-uuid", "", `${B}x`, AJENO, undefined]) {
      const s = activeShell(shell, bad);
      expect(s.orgId, String(bad)).toBe(A);
      expect(s.role).toBe("cashier");
      expect(s.permissions).not.toContain("reports.view");
    }
  });
});

describe("gerente sin reports.view en B (dueño en A)", () => {
  const shell = data([
    org(A, "owner", ALL, "Negocio A"),
    org(B, "manager", ALL.filter((k) => k !== "reports.view"), "Negocio B"),
  ]);

  it("en ?org=B no ve Reportes aunque en A sí los tenga", () => {
    const s = activeShell(shell, B);
    expect(s.role).toBe("manager");
    expect(s.permissions).not.toContain("reports.view");
    expect(ids(s.nav)).not.toContain("reportes");
    expect(hrefs(s.nav).join(" ")).not.toContain(A);
  });

  it("el tablero de B ofrece Reportes de A, marcado con el nombre de A y con ?org=A", () => {
    const links = dashboardLinks(shell, activeShell(shell, B));
    const rep = links.quick.find((q) => q.id === "reportes")!;
    expect(rep.href).toBe(`/reportes?org=${A}`);
    expect(rep.business).toBe("Negocio A");
    // Lo que B sí permite sale de B, sin nombre de negocio.
    const prod = links.quick.find((q) => q.id === "productos")!;
    expect(prod.href).toBe(`/catalog/products?org=${B}`);
    expect(prod.business).toBeNull();
    // Las cifras del día siguen siendo solo del negocio activo (B), que no tiene reports.view.
    expect(links.showFigures).toBe(false);
  });
});

describe("tablero: accesos por negocio sin fugas", () => {
  it("cajero en A y dueño en B: en A ve sus accesos de caja y Reportes/Productos de B con el nombre de B", () => {
    const shell = data([org(A, "cashier", CAJERO, "Negocio A"), org(B, "owner", ALL, "Negocio B")]);
    const links = dashboardLinks(shell, activeShell(shell, null));
    const byId = Object.fromEntries(links.quick.map((q) => [q.id, q]));
    expect(byId.caja.business).toBeNull();
    expect(byId.reportes.href).toBe(`/reportes?org=${B}`);
    expect(byId.reportes.business).toBe("Negocio B");
    expect(byId.productos.href).toBe(`/catalog/products?org=${B}`);
    expect(links.showFigures).toBe(false);
    // Empleados: el de B (dueño con staff.manage), con su nombre.
    expect(links.staff).toEqual({ href: `/staff?org=${B}`, business: "Negocio B" });
  });

  it("de otro negocio solo llegan pantallas que eligen negocio con ?org= (nunca caja ni equipo de otro)", () => {
    const shell = data([org(A, "owner", ["reports.view"], "Negocio A"), org(B, "owner", ALL, "Negocio B")]);
    const links = dashboardLinks(shell, activeShell(shell, A));
    const ids = links.quick.map((q) => q.id);
    expect(ids).not.toContain("caja");
    expect(ids).not.toContain("presentes");
    expect(ids).toContain("productos");
    expect(links.quick.find((q) => q.id === "reportes")!.business).toBeNull();
    expect(links.showFigures).toBe(true);
  });

  it("una sesión sin correo (PIN) nunca recibe accesos de otro negocio", () => {
    const shell: ShellData = { ...data([org(A, "cashier", CAJERO, "A"), org(B, "owner", ALL, "B")]), hasEmailSession: false };
    const links = dashboardLinks(shell, activeShell(shell, null));
    expect(links.quick.every((q) => q.business === null)).toBe(true);
    expect(links.staff).toBeNull();
  });

  it("sin negocios: menú mínimo, sin accesos", () => {
    const shell = data([], null);
    const s = activeShell(shell, B);
    expect(s.orgId).toBeNull();
    expect(s.nav).toEqual([]);
    expect(s.user.name).toBe("luis@example.com");
    expect(dashboardLinks(shell, s)).toEqual({ quick: [], staff: null, showFigures: false });
  });
});
