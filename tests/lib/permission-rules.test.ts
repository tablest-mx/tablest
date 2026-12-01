import { describe, expect, it } from "vitest";
import { EMAIL_ONLY_PERMISSIONS, isGrantable } from "@/lib/auth/permission-rules";
import { INVENTORY_PERMISSION } from "@/lib/auth/nav-links";
import { NAV_PERMISSION_KEYS } from "@/lib/nav/shell";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

describe("permisos que solo se dan a cuentas con correo (reports.view)", () => {
  it("reports.view no se puede dar a cajero, mesero ni cocina; sí a gerente", () => {
    expect(EMAIL_ONLY_PERMISSIONS).toContain("reports.view");
    for (const role of ["cashier", "waiter", "cook"] as const) expect(isGrantable(role, "reports.view")).toBe(false);
    expect(isGrantable("manager", "reports.view")).toBe(true);
    expect(isGrantable("owner", "reports.view")).toBe(true);
  });
  it("inventory.view e inventory.manage: solo dueño y gerente (cuentas con correo)", () => {
    for (const key of ["inventory.view", "inventory.manage"]) {
      expect(EMAIL_ONLY_PERMISSIONS).toContain(key);
      for (const role of ["cashier", "waiter", "cook"] as const) expect(isGrantable(role, key), `${role} ${key}`).toBe(false);
      expect(isGrantable("manager", key)).toBe(true);
      expect(isGrantable("owner", key)).toBe(true);
    }
  });
  it("customer.manage: solo dueño y gerente; reward.redeem y loyalty.adjust no son solo-correo", () => {
    expect(EMAIL_ONLY_PERMISSIONS).toContain("customer.manage");
    for (const role of ["cashier", "waiter", "cook"] as const) {
      expect(isGrantable(role, "customer.manage"), role).toBe(false);
    }
    expect(isGrantable("manager", "customer.manage")).toBe(true);
    expect(isGrantable("owner", "customer.manage")).toBe(true);
    expect(isGrantable("cashier", "reward.redeem")).toBe(true);
    expect(isGrantable("cashier", "loyalty.adjust")).toBe(true);
  });
  it("el menú consulta inventory.view", () => {
    expect(NAV_PERMISSION_KEYS).toContain(INVENTORY_PERMISSION);
    expect(INVENTORY_PERMISSION).toBe("inventory.view");
  });
  it("la pantalla de permisos tiene nombre legible para inventory.* en es y en", () => {
    expect(es.settings.permissions.names.inventory.view).toBe("Ver costos e inventario");
    expect(es.settings.permissions.names.inventory.manage).toBe("Capturar insumos, precios y recetas");
    expect(en.settings.permissions.names.inventory.view).toBe("View costs and inventory");
    expect(en.settings.permissions.names.inventory.manage).toBe("Enter supplies, prices and recipes");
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
