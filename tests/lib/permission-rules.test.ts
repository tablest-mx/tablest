import { describe, expect, it } from "vitest";
import { EMAIL_ONLY_PERMISSIONS, isGrantable } from "@/lib/auth/permission-rules";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

describe("permisos que solo se dan a cuentas con correo (reports.view)", () => {
  it("reports.view no se puede dar a cajero, mesero ni cocina; sí a gerente", () => {
    expect(EMAIL_ONLY_PERMISSIONS).toContain("reports.view");
    for (const role of ["cashier", "waiter", "cook"] as const) expect(isGrantable(role, "reports.view")).toBe(false);
    expect(isGrantable("manager", "reports.view")).toBe(true);
    expect(isGrantable("owner", "reports.view")).toBe(true);
  });
  it("los demás permisos no cambian", () => {
    expect(isGrantable("cashier", "order.manage")).toBe(true);
    expect(isGrantable("cook", "kitchen.manage")).toBe(true);
  });
  it("nombre del permiso, error y explicación en es y en", () => {
    expect(es.settings.permissions.names.reports.view).toBe("Ver reportes de ventas");
    expect(en.settings.permissions.names.reports.view).toBe("View sales reports");
    for (const m of [es, en]) {
      expect(typeof m.settings.permissions.errors.not_allowed).toBe("string");
      expect(typeof m.settings.permissions.emailOnly).toBe("string");
    }
  });
});
