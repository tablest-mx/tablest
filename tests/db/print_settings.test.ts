import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { openStaffSession } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import { getPrintConfig, savePrintConfig, type PrintCtx } from "@/lib/print/config";

/**
 * Configuración de impresión (Impresión, Tarea 1) contra Supabase local con sesiones reales.
 * Una fila por negocio: la leen todos sus miembros activos; solo dueño o gerente activo la
 * escriben, y solo por `set_print_config` (sin escritura directa a la tabla).
 */

const ORG_NAME = `Impresión ${Date.now()}`;

let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
const orgIds: string[] = [];
const userIds: string[] = [];

const ctx = (db: PrintCtx["db"], orgId = a.orgId): PrintCtx => ({ db, orgId });

beforeAll(async () => {
  a = await createOrgWithOwner(ORG_NAME);
  b = await createOrgWithOwner(`Impresión otro ${Date.now()}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  userIds.push(manager.userId, cashier.userId);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("configuración de impresión", () => {
  it("sin fila: 80 mm, encabezado = nombre del negocio, pie vacío (también para el cajero)", async () => {
    for (const db of [a.client, cashier.client]) {
      expect(await getPrintConfig(ctx(db))).toEqual({
        ok: true,
        data: { widthMm: 80, header: ORG_NAME, footer: "" },
      });
    }
  });

  it("el dueño guarda (recortado) y relee; el cajero lee lo mismo", async () => {
    const saved = await savePrintConfig(ctx(a.client), {
      widthMm: 58,
      header: "  Mary Kekas  ",
      footer: " Gracias por su visita ",
    });
    const expected = { widthMm: 58, header: "Mary Kekas", footer: "Gracias por su visita" };
    expect(saved).toEqual({ ok: true, data: expected });
    expect(await getPrintConfig(ctx(a.client))).toEqual({ ok: true, data: expected });
    expect(await getPrintConfig(ctx(cashier.client))).toEqual({ ok: true, data: expected });
  });

  it("el gerente guarda; encabezado y pie vacíos se respetan (no vuelve al nombre)", async () => {
    const r = await savePrintConfig(ctx(manager.client), { widthMm: 80, header: "", footer: "" });
    expect(r).toEqual({ ok: true, data: { widthMm: 80, header: "", footer: "" } });
    expect(await getPrintConfig(ctx(cashier.client))).toEqual(r);
  });

  it("los límites exactos entran: encabezado de 60 y pie de 120 (con acentos)", async () => {
    const header = "á".repeat(60);
    const footer = "ñ".repeat(120);
    const r = await savePrintConfig(ctx(a.client), { widthMm: 58, header, footer });
    expect(r).toEqual({ ok: true, data: { widthMm: 58, header, footer } });
  });

  it("el cajero no guarda (ni por la función ni directo a la tabla)", async () => {
    const before = await getPrintConfig(ctx(a.client));
    expect(await savePrintConfig(ctx(cashier.client), { widthMm: 80, header: "X", footer: "" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const upd = await cashier.client.from("print_settings").update({ header: "X" }).eq("org_id", a.orgId);
    expect(upd.error?.code).toBe("42501");
    const ins = await cashier.client.from("print_settings").insert({ org_id: a.orgId, header: "X" });
    expect(ins.error?.code).toBe("42501");
    expect(await getPrintConfig(ctx(a.client))).toEqual(before);
  });

  it("otro negocio no ve ni cambia la configuración", async () => {
    const before = await getPrintConfig(ctx(a.client));
    // Lectura: ni la fila ni el nombre del negocio ajeno.
    const read = await getPrintConfig(ctx(b.client));
    expect(read).toEqual({ ok: false, error: "forbidden" });
    const rows = await b.client.from("print_settings").select("org_id, header").eq("org_id", a.orgId);
    expect(rows.data).toEqual([]);
    // Escritura por la función y directa.
    expect(await savePrintConfig(ctx(b.client), { widthMm: 80, header: "Intruso", footer: "" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    const upd = await b.client.from("print_settings").update({ header: "Intruso" }).eq("org_id", a.orgId);
    expect(upd.error?.code).toBe("42501");
    expect(await getPrintConfig(ctx(a.client))).toEqual(before);
    // Y lo suyo sigue siendo suyo: B sin fila ve sus valores por defecto.
    expect((await getPrintConfig(ctx(b.client, b.orgId))).ok).toBe(true);
  });

  it("una cuenta interna de empleado (PIN) con rol de gerente no guarda (0040)", async () => {
    const admin = adminClient();
    const created = await createStaff(a.client, admin, {
      orgId: a.orgId,
      role: "cashier",
      displayName: "PIN gerente impresión",
      pin: "73020",
    });
    if (!created.ok) throw new Error(created.error);
    await admin.from("memberships").update({ role: "manager" }).eq("id", created.membershipId);
    const { data: m } = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single();
    userIds.push(m!.user_id as string);
    const session = anonClient();
    await openStaffSession(admin, session, m!.user_id as string);

    const before = await getPrintConfig(ctx(a.client));
    // Lee como cualquier miembro activo (la caja imprime), pero no cambia los ajustes.
    expect(await getPrintConfig(ctx(session))).toEqual(before);
    expect(await savePrintConfig(ctx(session), { widthMm: 58, header: "PIN", footer: "" })).toEqual({
      ok: false,
      error: "forbidden",
    });
    expect(await getPrintConfig(ctx(a.client))).toEqual(before);
  });

  it("un gerente desactivado no guarda", async () => {
    const admin = adminClient();
    await admin.from("memberships").update({ active: false }).eq("id", manager.membershipId);
    try {
      expect(await savePrintConfig(ctx(manager.client), { widthMm: 80, header: "X", footer: "" })).toEqual({
        ok: false,
        error: "forbidden",
      });
    } finally {
      await admin.from("memberships").update({ active: true }).eq("id", manager.membershipId);
    }
  });

  it("sin sesión no lee ni guarda", async () => {
    const anon = anonClient();
    expect((await getPrintConfig(ctx(anon))).ok).toBe(false);
    expect((await savePrintConfig(ctx(anon), { widthMm: 80, header: "", footer: "" })).ok).toBe(false);
  });

  it("entradas inválidas: invalid sin llegar a la base", async () => {
    const bad: unknown[] = [
      null,
      "x",
      {},
      { widthMm: 70, header: "", footer: "" },
      { widthMm: "80", header: "", footer: "" },
      { widthMm: 80, header: "a".repeat(61), footer: "" },
      { widthMm: 80, header: "", footer: "a".repeat(121) },
      { widthMm: 80, header: 5, footer: "" },
      { widthMm: 80, header: "" },
      { widthMm: 80, header: "Mary\nKekas", footer: "" },
      { widthMm: 80, header: "", footer: "Gracias‮" },
    ];
    const calls: string[] = [];
    const spy = new Proxy(a.client, {
      get(target, prop, receiver) {
        if (prop === "rpc" || prop === "from") calls.push(String(prop));
        return Reflect.get(target, prop, receiver);
      },
    });
    for (const input of bad) {
      expect(await savePrintConfig(ctx(spy), input), JSON.stringify(input)).toEqual({
        ok: false,
        error: "invalid",
      });
    }
    expect(calls).toEqual([]);
  });

  it("la base rechaza por su cuenta ancho 70, encabezado de 61, pie de 121 y caracteres invisibles", async () => {
    const call = (w: number, h: string, f: string) =>
      a.client.rpc("set_print_config", { p_org: a.orgId, p_width_mm: w, p_header: h, p_footer: f });
    for (const [w, h, f] of [
      [70, "", ""],
      [80, "a".repeat(61), ""],
      [80, "", "a".repeat(121)],
      [80, "a\u0007", ""],
      [80, "", "b​"],
      [80, null, ""],
    ] as [number, string, string][]) {
      const r = await call(w, h, f);
      expect(r.error?.message, JSON.stringify([w, h, f])).toBe("invalid");
    }
    // Y la tabla tiene sus propios checks (vale también para el servidor).
    const admin = adminClient();
    const rows: Record<string, unknown>[] = [
      { org_id: b.orgId, width_mm: 70 },
      { org_id: b.orgId, header: "a".repeat(61) },
      { org_id: b.orgId, footer: "a".repeat(121) },
      { org_id: b.orgId, footer: "a‮b" },
    ];
    for (const row of rows) {
      const r = await admin.from("print_settings").insert(row);
      expect(r.error?.code, JSON.stringify(row)).toBe("23514");
    }
  });
});
