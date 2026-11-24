import { describe, expect, it } from "vitest";
import { readShellData } from "@/lib/nav/shell-data";
import { NAV_PERMISSION_KEYS, activeShell } from "@/lib/nav/shell";
import { fakeDb } from "./fake-db";

// Lector del shell: arma un renglón por negocio de quien mira con SU puesto y SUS permisos en ese
// negocio. Un negocio en el que no tiene membresía activa nunca aparece.

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const USER = "99999999-9999-4999-8999-999999999999";
const ALL = [...NAV_PERMISSION_KEYS];
const CAJERO = ["order.manage", "payment.take", "shift.manage"];

const emailUser = { id: USER, email: "luis@example.com", app_metadata: {} };
const staffUser = { id: USER, email: `x@staff.invalid`, app_metadata: { staff: true, org_id: A } };
const label = (role: string) => `rol:${role}`;

/** Permisos por negocio (lo que respondería la base) y membresías de quien mira. */
function world(memberships: { org_id: string; role: string; display_name?: string; active?: boolean }[], perms: Record<string, string[]>) {
  return fakeDb({
    tables: {
      orgs: [
        { id: A, name: "Negocio A", created_at: "2026-01-01" },
        { id: B, name: "Negocio B", created_at: "2026-02-01" },
        // C existe pero quien mira no es miembro (si el RLS lo dejara pasar, igual se descarta).
        { id: C, name: "Negocio C", created_at: "2026-03-01" },
      ],
      memberships: memberships.map((m) => ({ user_id: USER, active: true, display_name: "Luis", ...m })),
      business_profile: [],
      kitchen_settings: [{ org_id: B, mode: "screen" }],
    },
    rpc: {
      has_permission: (a) => (perms[a.p_org as string] ?? []).includes(a.p_key as string),
      nav_context: (a) =>
        memberships
          .filter((m) => m.active !== false)
          .map((m) => ({
            org_id: m.org_id,
            org_name: m.org_id === A ? "Negocio A" : m.org_id === B ? "Negocio B" : "Negocio C",
            role: m.role,
            display_name: "Luis",
            permissions: (perms[m.org_id] ?? []).filter((k) => (a.p_keys as string[]).includes(k)),
            kitchen_mode: m.org_id === B ? "screen" : null,
            brand_name: null,
            logo_path: null,
            logo_mono_path: null,
          })),
    },
  });
}

describe("readShellData", () => {
  it("cajero en A y dueño en B (con correo): dos renglones, cada uno con lo suyo; por omisión la caja vinculada", async () => {
    const db = world([{ org_id: A, role: "cashier" }, { org_id: B, role: "owner" }], { [A]: CAJERO, [B]: ALL });
    const data = await readShellData(db as never, emailUser, { orgId: B, branchId: "x", deviceId: "d" } as never, label);
    expect(data.orgs.map((o) => [o.orgId, o.role])).toEqual([[A, "cashier"], [B, "owner"]]);
    expect(data.orgs[0].permissions).not.toContain("reports.view");
    expect(data.orgs[1].permissions).toContain("reports.view");
    expect(data.orgs[1].kitchenMode).toBe("screen");
    expect(data.defaultOrgId).toBe(B);
    expect(data.hasEmailSession).toBe(true);
    expect(activeShell(data, A).role).toBe("cashier");
    expect(activeShell(data, null).role).toBe("owner");
  });

  it("sin caja vinculada, el primer negocio; un negocio sin membresía nunca aparece", async () => {
    const db = world([{ org_id: B, role: "manager" }], { [B]: ["reports.view"], [C]: ALL });
    const data = await readShellData(db as never, emailUser, null, label);
    expect(data.orgs.map((o) => o.orgId)).toEqual([B]);
    expect(data.defaultOrgId).toBe(B);
    const s = activeShell(data, C);
    expect(s.orgId).toBe(B);
    expect(s.role).toBe("manager");
  });

  it("cuenta de PIN: solo el negocio de su caja vinculada", async () => {
    const db = world([{ org_id: A, role: "cashier" }, { org_id: B, role: "owner" }], { [A]: CAJERO, [B]: ALL });
    const data = await readShellData(db as never, staffUser, { orgId: A, branchId: "x", deviceId: "d" } as never, label);
    expect(data.orgs.map((o) => o.orgId)).toEqual([A]);
    expect(data.hasEmailSession).toBe(false);
    expect(activeShell(data, B).orgId).toBe(A);
  });

  it("cuenta de PIN en una caja de otro negocio: sin negocios (menú mínimo)", async () => {
    const db = world([{ org_id: A, role: "cashier" }], { [A]: CAJERO });
    const data = await readShellData(db as never, staffUser, { orgId: B, branchId: "x", deviceId: "d" } as never, label);
    expect(data.orgs).toEqual([]);
    expect(activeShell(data, null).nav).toEqual([]);
  });

  it("costo: UNA consulta a la base (nav_context) para todos los negocios y permisos", async () => {
    const db = world([{ org_id: A, role: "cashier" }, { org_id: B, role: "owner" }], { [A]: CAJERO, [B]: ALL });
    await readShellData(db as never, emailUser, null, label);
    expect(db.calls).toEqual(["rpc:nav_context"]);
  });

  it("los logos se firman en UNA sola llamada y la marca cae al nombre del negocio", async () => {
    const db = fakeDb({
      rpc: {
        nav_context: () => [
          { org_id: A, org_name: "Negocio A", role: "owner", display_name: "", permissions: ALL, kitchen_mode: "screen", brand_name: "Marca A", logo_path: `${A}/l.webp`, logo_mono_path: `${A}/l.png` },
          { org_id: B, org_name: "Negocio B", role: "cook", display_name: "Ana", permissions: ["kitchen.manage"], kitchen_mode: "screen", brand_name: null, logo_path: `${B}/l.webp`, logo_mono_path: `${B}/l.png` },
          { org_id: C, org_name: "Negocio C", role: "manager", display_name: "Luis", permissions: [], kitchen_mode: "screen", brand_name: null, logo_path: null, logo_mono_path: null },
        ],
      },
    });
    const data = await readShellData(db as never, emailUser, null, label);
    expect(db.calls).toEqual(["rpc:nav_context", "storage:sign"]);
    expect(data.orgs.map((o) => o.business)).toEqual([
      { name: "Marca A", logoUrl: `https://firmada/${A}/l.webp` },
      { name: "Negocio B", logoUrl: `https://firmada/${B}/l.webp` },
      { name: "Negocio C", logoUrl: null },
    ]);
    // Nombre de quien mira: el de la membresía o, vacío, el correo.
    expect(data.orgs[0].user).toEqual({ name: "luis@example.com", roleLabel: "rol:owner" });
    // Modalidad de cocina: solo cuenta con kitchen.manage y fuera del puesto de cocina.
    expect(data.orgs.map((o) => o.kitchenMode)).toEqual(["screen", "printer", "printer"]);
  });

  it("si la base falla, lanza (quien llama deja el menú mínimo)", async () => {
    const db = fakeDb({ rpc: {} });
    await expect(readShellData(db as never, emailUser, null, label)).rejects.toThrow();
  });

  it("puesto desconocido se descarta", async () => {
    const db = world([{ org_id: A, role: "superuser" }], { [A]: ALL });
    const data = await readShellData(db as never, emailUser, null, label);
    expect(data.orgs).toEqual([]);
  });
});
