import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decideRoute } from "@/lib/auth/routing";
import { MAX_PRINT_FOOTER, MAX_PRINT_HEADER, parsePrintConfig, printTextProblem } from "@/lib/print/config";

const ORG = "11111111-1111-4111-8111-111111111111";
const read = (p: string) => readFileSync(p, "utf8");

describe("printTextProblem (validación del formulario)", () => {
  it("el límite exacto vale y uno más no (se cuenta sin espacios al borde y por caracteres)", () => {
    expect(printTextProblem("a".repeat(MAX_PRINT_HEADER), MAX_PRINT_HEADER)).toBeNull();
    expect(printTextProblem("a".repeat(MAX_PRINT_HEADER + 1), MAX_PRINT_HEADER)).toBe("too_long");
    expect(printTextProblem(`  ${"ñ".repeat(MAX_PRINT_FOOTER)}  `, MAX_PRINT_FOOTER)).toBeNull();
    expect(printTextProblem("ñ".repeat(MAX_PRINT_FOOTER + 1), MAX_PRINT_FOOTER)).toBe("too_long");
    expect(printTextProblem("😀".repeat(60), 60)).toBeNull();
  });
  it("vacío vale; control, ancho cero y dirección de texto no", () => {
    expect(printTextProblem("", MAX_PRINT_HEADER)).toBeNull();
    expect(printTextProblem("a\nb", MAX_PRINT_HEADER)).toBe("bad_chars");
    expect(printTextProblem("a​b", MAX_PRINT_HEADER)).toBe("bad_chars");
    expect(printTextProblem("a‮b", MAX_PRINT_HEADER)).toBe("bad_chars");
  });
  it("coincide con parsePrintConfig en los valores límite", () => {
    const ok = { widthMm: 58, header: "a".repeat(60), footer: "b".repeat(120) };
    expect(parsePrintConfig(ok)).toEqual(ok);
    expect(parsePrintConfig({ ...ok, header: "a".repeat(61) })).toBeNull();
    expect(parsePrintConfig({ ...ok, footer: "b".repeat(121) })).toBeNull();
    expect(parsePrintConfig({ ...ok, widthMm: 70 })).toBeNull();
  });
});

describe("rutas de ajustes de impresión: sesión", () => {
  const PATHS = ["/settings/impresion", "/imprimir/prueba"];
  it("sin sesión van a /login; en caja vinculada y bloqueada, a la pantalla de PIN", () => {
    for (const pathname of PATHS) {
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: null })?.redirect).toBe("/login");
      expect(decideRoute({ pathname, hasUser: false, deviceOrgId: ORG })?.redirect).toBe("/caja/unlock");
    }
  });
  it("con sesión de correo pasan; una cuenta de empleado sin su caja se cierra", () => {
    for (const pathname of PATHS) {
      expect(decideRoute({ pathname, hasUser: true, deviceOrgId: null })).toBeNull();
      expect(
        decideRoute({ pathname, hasUser: true, deviceOrgId: null, staffAccount: true, staffOrgId: ORG }),
      ).toEqual({ redirect: "/login", signOut: true });
    }
  });
});

describe("ajustes de impresión: solo dueño o gerente con correo", () => {
  it("la pantalla niega a cuentas de empleado y a quien no es dueño ni gerente activo", () => {
    const page = read("src/app/settings/impresion/page.tsx");
    expect(page).toContain("isStaffAccount(auth.user)");
    expect(page).toContain('.eq("active", true)');
    expect(page).toContain('.in("role", ["owner", "manager"])');
    expect(page).toContain('redirect("/login")');
  });
  it("la acción de guardar vuelve a comprobarlo en el servidor y no recibe más que el negocio y los datos", () => {
    const actions = read("src/app/settings/impresion/actions.ts");
    expect(actions.startsWith('"use server"')).toBe(true);
    expect(actions).toContain("authorizeDeviceManager");
    expect(actions).toContain("savePrintConfig");
  });
  it("el ticket de prueba exige el mismo control (dueño/gerente con correo del negocio pedido)", () => {
    const load = read("src/lib/print/load.ts");
    expect(load).toContain("authorizeDeviceManager");
    expect(load).toMatch(/prueba/);
  });
  it("el botón de prueba usa el hook de impresión del cliente", () => {
    const form = read("src/app/settings/impresion/_components/PrintSettingsForm.tsx");
    expect(form.startsWith('"use client"')).toBe(true);
    expect(form).toContain("usePrint");
    expect(form).toContain("pruebaUrl");
  });
});
