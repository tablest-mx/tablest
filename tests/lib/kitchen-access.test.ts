import { describe, expect, it } from "vitest";
import { EDITABLE_ROLES, ROLES, STAFF_ROLES, isMemberRole, isStaffRole } from "@/lib/auth/roles";
import { KITCHEN_PATH, kitchenHome } from "@/lib/auth/routing";

describe("puesto de cocina (cook)", () => {
  it("es un puesto del negocio, con permisos editables", () => {
    expect(ROLES).toEqual(["owner", "manager", "cashier", "waiter", "cook"]);
    expect(EDITABLE_ROLES).toEqual(["manager", "cashier", "waiter", "cook"]);
    expect(EDITABLE_ROLES).not.toContain("owner");
  });

  it("entra con PIN como cajero y mesero; gerente y dueño no", () => {
    expect(STAFF_ROLES).toEqual(["cashier", "waiter", "cook"]);
    for (const role of ["cashier", "waiter", "cook"]) expect(isStaffRole(role), role).toBe(true);
    for (const role of ["owner", "manager", "Cook", "chef", "", null, undefined, 3]) {
      expect(isStaffRole(role), String(role)).toBe(false);
    }
  });

  it("isMemberRole solo acepta los puestos conocidos", () => {
    for (const role of ROLES) expect(isMemberRole(role)).toBe(true);
    for (const role of ["admin", "COOK", "", null, {}]) expect(isMemberRole(role), String(role)).toBe(false);
  });

  it("la casa del cocinero es /cocina; la de los demás, la caja", () => {
    expect(KITCHEN_PATH).toBe("/cocina");
    expect(kitchenHome("cook")).toBe("/cocina");
    expect(kitchenHome("cashier")).toBe("/caja");
    expect(kitchenHome("waiter")).toBe("/caja");
  });
});
