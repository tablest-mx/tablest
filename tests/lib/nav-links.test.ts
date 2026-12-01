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

describe("enlace de propinas", () => {
  it("Propinas solo con settings.manage", async () => {
    const { canSeeTipsLink } = await import("@/lib/auth/nav-links");
    expect(canSeeTipsLink(["settings.manage"])).toBe(true);
    expect(canSeeTipsLink(["staff.manage", "shift.manage"])).toBe(false);
    expect(canSeeTipsLink([])).toBe(false);
    expect(canSeeTipsLink(undefined as unknown as string[])).toBe(false);
  });
});

describe("enlace de Equipo", () => {
  it("Equipo solo con clock.view", async () => {
    const { canSeeTeamLink, CLOCK_VIEW_PERMISSION } = await import("@/lib/auth/nav-links");
    expect(CLOCK_VIEW_PERMISSION).toBe("clock.view");
    expect(canSeeTeamLink(["clock.view"])).toBe(true);
    expect(canSeeTeamLink(["staff.manage", "schedule.manage", "clock.correct"])).toBe(false);
    expect(canSeeTeamLink([])).toBe(false);
    expect(canSeeTeamLink(undefined as unknown as string[])).toBe(false);
  });
});

describe("permiso de clientes", () => {
  it("CUSTOMERS_PERMISSION es customer.manage", async () => {
    const { CUSTOMERS_PERMISSION } = await import("@/lib/auth/nav-links");
    expect(CUSTOMERS_PERMISSION).toBe("customer.manage");
  });
});
