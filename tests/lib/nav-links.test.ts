import { describe, expect, it } from "vitest";
import { canSeeShiftLink, canSeeStaffLink } from "@/lib/auth/nav-links";

describe("enlaces por permiso", () => {
  it("Empleados solo con staff.manage", () => {
    expect(canSeeStaffLink(["staff.manage"])).toBe(true);
    expect(canSeeStaffLink(["order.manage", "shift.manage"])).toBe(false);
    expect(canSeeStaffLink([])).toBe(false);
  });

  it("Turno de caja solo con shift.manage", () => {
    expect(canSeeShiftLink(["order.manage", "shift.manage"])).toBe(true);
    expect(canSeeShiftLink(["order.manage"])).toBe(false);
    expect(canSeeShiftLink([])).toBe(false);
  });

  it("un valor que no es lista no concede nada", () => {
    expect(canSeeStaffLink(undefined as unknown as string[])).toBe(false);
    expect(canSeeShiftLink(null as unknown as string[])).toBe(false);
  });
});
