import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  createUser,
  type OrgMember,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Bloque 3A, Tarea 2 (migración 0015): turnos de caja y movimientos de efectivo.
 * Sesiones reales (PostgREST + RLS); el administrador solo prepara y verifica.
 * Los clientes solo LEEN las tablas: toda escritura pasa por `open_shift` y
 * `add_cash_movement`.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
let stranger: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

const db = () => adminClient();

/** Una sucursal nueva en `orgId`: cada prueba usa la suya para no depender del orden. */
async function newBranch(orgId: string): Promise<string> {
  const { data, error } = await db()
    .from("branches")
    .insert({ org_id: orgId, name: `Sucursal ${randomUUID().slice(0, 6)}` })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) throw new Error(error?.message ?? "sin sucursal");
  return data.id;
}

/** Turno cerrado sembrado con el administrador (INSERT directo; close_shift llega en la Tarea 3). */
async function closedShift(org: OrgWithOwner, branchId: string): Promise<string> {
  const { data, error } = await db()
    .from("shifts")
    .insert({
      org_id: org.orgId,
      branch_id: branchId,
      opened_by: org.membershipId,
      opening_cash_cents: 1000,
      status: "closed",
      closed_by: org.membershipId,
      closed_at: new Date().toISOString(),
      expected_cash_cents: 1000,
      counted_cash_cents: 1000,
      difference_cents: 0,
      // Bloque 3B (0029): un turno cerrado lleva también terminal, transferencia y propinas.
      expected_card_cents: 0,
      counted_card_cents: 0,
      difference_card_cents: 0,
      expected_transfer_cents: 0,
      counted_transfer_cents: 0,
      difference_transfer_cents: 0,
      tips_cents: 0,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) throw new Error(error?.message ?? "sin turno");
  return data.id;
}

function open(client: SupabaseClient, org: string, branch: string, fund: number | null = 50000) {
  return client.rpc("open_shift", { p_org: org, p_branch: branch, p_opening_cash_cents: fund });
}

/** Abre un turno y devuelve su id (la apertura debe tener éxito). */
async function openOk(client: SupabaseClient, org: string, branch: string, fund = 50000): Promise<string> {
  const res = await open(client, org, branch, fund);
  if (res.error) throw new Error(`open_shift: ${res.error.message}`);
  return (res.data as { shift_id: string }).shift_id;
}

function move(
  client: SupabaseClient,
  org: string,
  shift: string,
  kind: string,
  amount: number,
  reason: string,
) {
  return client.rpc("add_cash_movement", {
    p_org: org,
    p_shift: shift,
    p_kind: kind,
    p_amount_cents: amount,
    p_reason: reason,
  });
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Turnos A ${run}`);
  b = await createOrgWithOwner(`Turnos B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  stranger = await createUser("sin-membresia");
  userIds.push(cashier.userId, waiter.userId, stranger.userId);
});

afterAll(async () => {
  await cleanup(orgIds, userIds);
});

describe("open_shift", () => {
  it("un cajero abre turno con fondo y queda abierto", async () => {
    const branch = await newBranch(a.orgId);
    const res = await open(cashier.client, a.orgId, branch, 50000);
    expect(res.error).toBeNull();
    const shiftId = (res.data as { shift_id: string }).shift_id;
    const { data } = await db().from("shifts").select("*").eq("id", shiftId).single();
    expect(data).toMatchObject({
      org_id: a.orgId,
      branch_id: branch,
      opened_by: cashier.membershipId,
      opening_cash_cents: 50000,
      status: "open",
      closed_by: null,
      closed_at: null,
      expected_cash_cents: null,
      counted_cash_cents: null,
      difference_cents: null,
    });
    expect(data?.opened_at).toBeTruthy();
    // El cajero (miembro del negocio) lo lee por la API.
    const read = await cashier.client.from("shifts").select("id").eq("id", shiftId);
    expect(read.data).toEqual([{ id: shiftId }]);
  });

  it("el dueño también puede abrir turno; el fondo 0 es válido", async () => {
    const branch = await newBranch(a.orgId);
    const res = await open(a.client, a.orgId, branch, 0);
    expect(res.error).toBeNull();
  });

  it("un mesero no puede abrir turno (forbidden 42501)", async () => {
    const branch = await newBranch(a.orgId);
    const res = await open(waiter.client, a.orgId, branch);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    const { count } = await db()
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", branch);
    expect(count).toBe(0);
  });

  it("un segundo turno abierto en la misma sucursal falla con shift_already_open; en otra sucursal no", async () => {
    const branch = await newBranch(a.orgId);
    const other = await newBranch(a.orgId);
    expect((await open(cashier.client, a.orgId, branch)).error).toBeNull();
    const second = await open(a.client, a.orgId, branch);
    expect(second.error?.message).toBe("shift_already_open");
    expect(second.error?.code).toBe("P0001");
    expect((await open(cashier.client, a.orgId, other)).error).toBeNull();
    // Con el turno cerrado se puede abrir otro (el índice único solo cuenta los abiertos).
    const closedBranch = await newBranch(a.orgId);
    await closedShift(a, closedBranch);
    expect((await open(cashier.client, a.orgId, closedBranch)).error).toBeNull();
  });

  it("dos aperturas simultáneas en la misma sucursal: solo una gana y la otra recibe shift_already_open", async () => {
    const branch = await newBranch(a.orgId);
    const other = await createOrgMember(a.orgId, "cashier");
    userIds.push(other.userId);
    const results = await Promise.all([
      open(cashier.client, a.orgId, branch),
      open(other.client, a.orgId, branch),
    ]);
    const failed = results.filter((r) => r.error);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
    expect(failed).toHaveLength(1);
    expect(failed[0].error?.message).toBe("shift_already_open");
    expect(failed[0].error?.code).toBe("P0001");
    const { count } = await db()
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", branch)
      .eq("status", "open");
    expect(count).toBe(1);
  });

  it("el índice único parcial impide dos turnos abiertos aun por inserción directa", async () => {
    const branch = await newBranch(a.orgId);
    expect((await open(cashier.client, a.orgId, branch)).error).toBeNull();
    const dup = await db().from("shifts").insert({
      org_id: a.orgId,
      branch_id: branch,
      opened_by: a.membershipId,
      opening_cash_cents: 0,
    });
    expect(dup.error?.code).toBe("23505");
  });

  it("un fondo negativo o vacío se rechaza con invalid", async () => {
    const branch = await newBranch(a.orgId);
    for (const fund of [-1, null]) {
      const res = await open(cashier.client, a.orgId, branch, fund);
      expect(res.error?.message, String(fund)).toBe("invalid");
      expect(res.error?.code).toBe("P0001");
    }
  });

  it("p_org de otro negocio y p_branch ajena devuelven forbidden", async () => {
    // El cajero de A usa el negocio B (con la sucursal de B).
    const foreignOrg = await open(cashier.client, b.orgId, b.branchId);
    expect(foreignOrg.error?.message).toBe("forbidden");
    expect(foreignOrg.error?.code).toBe("42501");
    // Mi negocio, pero la sucursal es de B.
    const foreignBranch = await open(cashier.client, a.orgId, b.branchId);
    expect(foreignBranch.error?.message).toBe("forbidden");
    expect(foreignBranch.error?.code).toBe("42501");
    // Sucursal inexistente.
    const missing = await open(cashier.client, a.orgId, randomUUID());
    expect(missing.error?.message).toBe("forbidden");
    const { count } = await db()
      .from("shifts")
      .select("id", { count: "exact", head: true })
      .eq("branch_id", b.branchId);
    expect(count).toBe(0);
  });

  it("un usuario sin membresía recibe forbidden", async () => {
    const res = await open(stranger.client, a.orgId, a.branchId);
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
  });

  it("una membresía desactivada recibe forbidden", async () => {
    const extra = await createOrgMember(a.orgId, "cashier");
    userIds.push(extra.userId);
    await db().from("memberships").update({ active: false }).eq("id", extra.membershipId);
    const branch = await newBranch(a.orgId);
    const res = await open(extra.client, a.orgId, branch);
    expect(res.error?.message).toBe("forbidden");
  });

  it("sin sesión (anon) no se puede ejecutar", async () => {
    const res = await open(anonClient(), a.orgId, a.branchId);
    expect(res.error).not.toBeNull();
    expect(res.error?.code).toBe("42501");
  });

  it("si el dueño le quita shift.manage al cajero, deja de poder abrir turno", async () => {
    const org = await createOrgWithOwner(`Turnos permisos ${randomUUID().slice(0, 6)}`);
    orgIds.push(org.orgId);
    userIds.push(org.userId);
    const member = await createOrgMember(org.orgId, "cashier");
    userIds.push(member.userId);
    expect((await open(member.client, org.orgId, org.branchId)).error).toBeNull();
    await db()
      .from("role_permissions")
      .delete()
      .eq("org_id", org.orgId)
      .eq("role", "cashier")
      .eq("permission_key", "shift.manage");
    const branch = await newBranch(org.orgId);
    const res = await open(member.client, org.orgId, branch);
    expect(res.error?.message).toBe("forbidden");
  });
});

describe("add_cash_movement", () => {
  it("un movimiento de salida con motivo se guarda", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const res = await move(cashier.client, a.orgId, shiftId, "out", 15000, "  Pago a proveedor de tortillas  ");
    expect(res.error).toBeNull();
    const movementId = (res.data as { movement_id: string }).movement_id;
    const { data } = await db().from("cash_movements").select("*").eq("id", movementId).single();
    expect(data).toMatchObject({
      org_id: a.orgId,
      branch_id: branch,
      shift_id: shiftId,
      kind: "out",
      amount_cents: 15000,
      reason: "Pago a proveedor de tortillas",
      created_by: cashier.membershipId,
    });
    const entry = await move(a.client, a.orgId, shiftId, "in", 2000, "Cambio extra");
    expect(entry.error).toBeNull();
    const read = await cashier.client.from("cash_movements").select("id").eq("shift_id", shiftId);
    expect(read.data).toHaveLength(2);
  });

  it("monto 0 o negativo, motivo vacío o demasiado largo, o tipo desconocido se rechazan con invalid", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const cases: Array<[string, string, number, string]> = [
      ["monto 0", "out", 0, "Motivo"],
      ["monto negativo", "out", -5, "Motivo"],
      ["motivo vacío", "out", 100, ""],
      ["motivo solo espacios", "in", 100, "   "],
      ["motivo largo", "in", 100, "x".repeat(201)],
      ["tipo desconocido", "refund", 100, "Motivo"],
    ];
    for (const [label, kind, amount, reason] of cases) {
      const res = await move(cashier.client, a.orgId, shiftId, kind, amount, reason);
      expect(res.error?.message, label).toBe("invalid");
      expect(res.error?.code, label).toBe("P0001");
    }
    const { count } = await db()
      .from("cash_movements")
      .select("id", { count: "exact", head: true })
      .eq("shift_id", shiftId);
    expect(count).toBe(0);
  });

  it("un movimiento en turno cerrado falla con no_open_shift", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await closedShift(a, branch);
    const res = await move(cashier.client, a.orgId, shiftId, "out", 100, "Tarde");
    expect(res.error?.message).toBe("no_open_shift");
    expect(res.error?.code).toBe("P0001");
  });

  it("un cajero desactivado no puede registrar movimientos (forbidden)", async () => {
    const branch = await newBranch(a.orgId);
    const gone = await createOrgMember(a.orgId, "cashier");
    userIds.push(gone.userId);
    const shiftId = await openOk(gone.client, a.orgId, branch);
    expect((await move(gone.client, a.orgId, shiftId, "in", 500, "Antes")).error).toBeNull();
    const off = await db().from("memberships").update({ active: false }).eq("id", gone.membershipId);
    expect(off.error).toBeNull();
    const res = await move(gone.client, a.orgId, shiftId, "in", 500, "Después");
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
    const { count } = await db()
      .from("cash_movements")
      .select("id", { count: "exact", head: true })
      .eq("shift_id", shiftId);
    expect(count).toBe(1);
  });

  it("un mesero no puede registrar movimientos (forbidden)", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const res = await move(waiter.client, a.orgId, shiftId, "out", 100, "Motivo");
    expect(res.error?.message).toBe("forbidden");
    expect(res.error?.code).toBe("42501");
  });

  it("un turno de otro negocio no existe para quien llama (not_found) y p_org ajeno es forbidden", async () => {
    const foreignShift = await openOk(b.client, b.orgId, b.branchId);
    const viaMyOrg = await move(cashier.client, a.orgId, foreignShift, "out", 100, "Motivo");
    expect(viaMyOrg.error?.message).toBe("not_found");
    expect(viaMyOrg.error?.code).toBe("P0001");
    const viaTheirOrg = await move(cashier.client, b.orgId, foreignShift, "out", 100, "Motivo");
    expect(viaTheirOrg.error?.message).toBe("forbidden");
    expect(viaTheirOrg.error?.code).toBe("42501");
    const { count } = await db()
      .from("cash_movements")
      .select("id", { count: "exact", head: true })
      .eq("shift_id", foreignShift);
    expect(count).toBe(0);
  });

  it("un usuario sin membresía recibe forbidden", async () => {
    const res = await move(stranger.client, a.orgId, randomUUID(), "out", 100, "Motivo");
    expect(res.error?.message).toBe("forbidden");
  });
});

describe("escritura directa: ningún cliente inserta, actualiza ni borra", () => {
  it("ni el dueño ni un cajero pueden insertar, actualizar ni borrar shifts o cash_movements (42501)", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const mv = await move(cashier.client, a.orgId, shiftId, "in", 100, "Motivo");
    const movementId = (mv.data as { movement_id: string }).movement_id;
    const otherBranch = await newBranch(a.orgId);
    for (const [who, client, membershipId] of [
      ["dueño", a.client, a.membershipId],
      ["cajero", cashier.client, cashier.membershipId],
    ] as const) {
      const attempts = {
        "insert shifts": await client.from("shifts").insert({
          org_id: a.orgId,
          branch_id: otherBranch,
          opened_by: membershipId,
          opening_cash_cents: 0,
        }),
        "update shifts": await client.from("shifts").update({ opening_cash_cents: 1 }).eq("id", shiftId),
        "delete shifts": await client.from("shifts").delete().eq("id", shiftId),
        "insert cash_movements": await client.from("cash_movements").insert({
          org_id: a.orgId,
          branch_id: branch,
          shift_id: shiftId,
          kind: "in",
          amount_cents: 1,
          reason: "x",
          created_by: membershipId,
        }),
        "update cash_movements": await client
          .from("cash_movements")
          .update({ amount_cents: 1 })
          .eq("id", movementId),
        "delete cash_movements": await client.from("cash_movements").delete().eq("id", movementId),
      };
      for (const [what, res] of Object.entries(attempts)) {
        expect(res.error?.code, `${who}: ${what}`).toBe("42501");
      }
    }
    // Nada cambió.
    const { data } = await db().from("shifts").select("opening_cash_cents").eq("id", shiftId).single();
    expect(data?.opening_cash_cents).toBe(50000);
    const after = await db().from("cash_movements").select("amount_cents").eq("id", movementId).single();
    expect(after.data?.amount_cents).toBe(100);
  });

  it("un miembro de otro negocio no lee los turnos ni movimientos de este", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    await move(cashier.client, a.orgId, shiftId, "in", 100, "Motivo");
    const s = await b.client.from("shifts").select("id").eq("id", shiftId);
    expect(s.data).toEqual([]);
    const m = await b.client.from("cash_movements").select("id").eq("shift_id", shiftId);
    expect(m.data).toEqual([]);
  });
});

describe("inmutabilidad (disparadores, incluso para el servidor)", () => {
  it("cash_movements no se actualiza ni se borra, ni con la clave de servicio", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const mv = await move(cashier.client, a.orgId, shiftId, "out", 700, "Gas");
    const movementId = (mv.data as { movement_id: string }).movement_id;
    const upd = await db().from("cash_movements").update({ amount_cents: 1 }).eq("id", movementId);
    expect(upd.error?.message).toBe("conflict");
    const del = await db().from("cash_movements").delete().eq("id", movementId);
    expect(del.error?.message).toBe("conflict");
    const { data } = await db().from("cash_movements").select("amount_cents").eq("id", movementId).single();
    expect(data?.amount_cents).toBe(700);
  });

  it("no se inserta un movimiento en turno cerrado ni con la clave de servicio", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await closedShift(a, branch);
    const ins = await db().from("cash_movements").insert({
      org_id: a.orgId,
      branch_id: branch,
      shift_id: shiftId,
      kind: "in",
      amount_cents: 100,
      reason: "x",
      created_by: a.membershipId,
    });
    expect(ins.error?.message).toBe("no_open_shift");
  });

  it("un movimiento no puede declarar una sucursal distinta a la de su turno", async () => {
    const branch = await newBranch(a.orgId);
    const other = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch);
    const ins = await db().from("cash_movements").insert({
      org_id: a.orgId,
      branch_id: other,
      shift_id: shiftId,
      kind: "in",
      amount_cents: 100,
      reason: "x",
      created_by: a.membershipId,
    });
    expect(ins.error?.message).toBe("invalid");
  });

  it("un turno cerrado no se modifica, no vuelve a abrirse ni se borra", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await closedShift(a, branch);
    const note = await db().from("shifts").update({ note: "cambio" }).eq("id", shiftId);
    expect(note.error?.message).toBe("conflict");
    const reopen = await db()
      .from("shifts")
      .update({
        status: "open",
        closed_by: null,
        closed_at: null,
        expected_cash_cents: null,
        counted_cash_cents: null,
        difference_cents: null,
      })
      .eq("id", shiftId);
    expect(reopen.error?.message).toBe("conflict");
    const del = await db().from("shifts").delete().eq("id", shiftId);
    expect(del.error?.message).toBe("conflict");
    const { data } = await db().from("shifts").select("status").eq("id", shiftId).single();
    expect(data?.status).toBe("closed");
  });

  it("un turno abierto puede cerrarse (la Tarea 3 lo hará) pero su fondo y quién lo abrió no cambian", async () => {
    const branch = await newBranch(a.orgId);
    const shiftId = await openOk(cashier.client, a.orgId, branch, 1000);
    const fund = await db().from("shifts").update({ opening_cash_cents: 2 }).eq("id", shiftId);
    expect(fund.error?.message).toBe("conflict");
    const who = await db().from("shifts").update({ opened_by: a.membershipId }).eq("id", shiftId);
    expect(who.error?.message).toBe("conflict");
    const close = await db()
      .from("shifts")
      .update({
        status: "closed",
        closed_by: a.membershipId,
        closed_at: new Date().toISOString(),
        expected_cash_cents: 1000,
        counted_cash_cents: 900,
        difference_cents: -100,
        expected_card_cents: 0,
        counted_card_cents: 0,
        difference_card_cents: 0,
        expected_transfer_cents: 0,
        counted_transfer_cents: 0,
        difference_transfer_cents: 0,
        tips_cents: 0,
      })
      .eq("id", shiftId);
    expect(close.error).toBeNull();
  });

  it("un turno cerrado sin sus datos de cierre (o uno abierto con ellos) viola el check", async () => {
    const branch = await newBranch(a.orgId);
    const closedNoData = await db().from("shifts").insert({
      org_id: a.orgId,
      branch_id: branch,
      opened_by: a.membershipId,
      opening_cash_cents: 0,
      status: "closed",
    });
    expect(closedNoData.error?.code).toBe("23514");
    const openWithData = await db().from("shifts").insert({
      org_id: a.orgId,
      branch_id: branch,
      opened_by: a.membershipId,
      opening_cash_cents: 0,
      closed_by: a.membershipId,
    });
    expect(openWithData.error?.code).toBe("23514");
  });

  it("borrar el negocio arrastra turnos y movimientos (la cascada no la frena el disparador)", async () => {
    const org = await createOrgWithOwner(`Turnos cascada ${randomUUID().slice(0, 6)}`);
    userIds.push(org.userId);
    const shiftId = await openOk(org.client, org.orgId, org.branchId);
    const mv = await move(org.client, org.orgId, shiftId, "in", 500, "Fondo extra");
    expect(mv.error).toBeNull();
    const closedId = await closedShift(org, await newBranch(org.orgId));
    // Mientras el negocio existe, la sucursal con turnos no se puede borrar.
    const branchDel = await db().from("branches").delete().eq("id", org.branchId);
    expect(branchDel.error?.code).toBe("23503");
    const del = await db().from("orgs").delete().eq("id", org.orgId);
    expect(del.error).toBeNull();
    for (const [table, col, id] of [
      ["shifts", "id", shiftId],
      ["shifts", "id", closedId],
      ["cash_movements", "shift_id", shiftId],
    ] as const) {
      const { count } = await db().from(table).select("id", { count: "exact", head: true }).eq(col, id);
      expect(count, `${table} ${id}`).toBe(0);
    }
  });
});
