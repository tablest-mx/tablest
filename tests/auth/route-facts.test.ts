import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readDeviceRegistered, readStaffRole } from "@/lib/auth/route-facts";

/**
 * Datos del proxy con errores simulados: un error de LECTURA (red, base caída) no es lo mismo que
 * "no hay membresía activa". Se reintenta una vez; si sigue fallando se responde `ok: false`
 * (el proxy NO cierra la sesión global), y solo una respuesta válida sin fila cuenta como "sin puesto".
 */

const USER = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const LINK = { deviceId: "33333333-3333-4333-8333-333333333333", orgId: ORG, branchId: ORG };

type Reply = { data: unknown; error: { code?: string; message?: string } | null } | Error;

/** Cliente falso: cada lectura de `memberships` responde lo siguiente de `replies` (o lanza). */
function membershipsClient(replies: Reply[]) {
  const calls = { count: 0 };
  const next = async () => {
    const r = replies[Math.min(calls.count, replies.length - 1)];
    calls.count++;
    if (r instanceof Error) throw r;
    return r;
  };
  const chain = { select: () => chain, eq: () => chain, maybeSingle: next };
  return { client: { from: () => chain } as unknown as SupabaseClient, calls };
}

/** Cliente falso para `device_exists`. */
function rpcClient(replies: Reply[]) {
  const calls = { count: 0 };
  const rpc = async () => {
    const r = replies[Math.min(calls.count, replies.length - 1)];
    calls.count++;
    if (r instanceof Error) throw r;
    return r;
  };
  return { client: { rpc } as unknown as SupabaseClient, calls };
}

const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

describe("readStaffRole", () => {
  it("con fila: el puesto; sin fila (respuesta válida): ok con null (se confirma que no hay membresía)", async () => {
    expect(await readStaffRole(membershipsClient([{ data: { role: "cook" }, error: null }]).client, USER, ORG)).toEqual({
      ok: true,
      role: "cook",
    });
    expect(await readStaffRole(membershipsClient([{ data: null, error: null }]).client, USER, ORG)).toEqual({
      ok: true,
      role: null,
    });
  });

  it("error de lectura una vez: reintenta y usa la segunda respuesta", async () => {
    const spy = quiet();
    const fake = membershipsClient([{ data: null, error: { code: "08006" } }, { data: { role: "cashier" }, error: null }]);
    expect(await readStaffRole(fake.client, USER, ORG)).toEqual({ ok: true, role: "cashier" });
    expect(fake.calls.count).toBe(2);
    spy.mockRestore();
  });

  it("error de lectura dos veces (o excepción): ok false, NUNCA 'sin puesto'", async () => {
    const spy = quiet();
    const err = membershipsClient([{ data: null, error: { code: "57P01" } }]);
    expect(await readStaffRole(err.client, USER, ORG)).toEqual({ ok: false });
    expect(err.calls.count).toBe(2);
    const thrown = membershipsClient([new Error("fetch failed")]);
    expect(await readStaffRole(thrown.client, USER, ORG)).toEqual({ ok: false });
    spy.mockRestore();
  });

  it("un puesto desconocido en una respuesta válida cuenta como sin puesto (confirmado)", async () => {
    expect(await readStaffRole(membershipsClient([{ data: { role: "chef" }, error: null }]).client, USER, ORG)).toEqual({
      ok: true,
      role: null,
    });
  });

  it("ids mal formados: sin puesto sin consultar", async () => {
    const fake = membershipsClient([{ data: { role: "cook" }, error: null }]);
    expect(await readStaffRole(fake.client, "x", ORG)).toEqual({ ok: true, role: null });
    expect(fake.calls.count).toBe(0);
  });
});

describe("readDeviceRegistered", () => {
  it("true o false de una respuesta válida", async () => {
    expect(await readDeviceRegistered(() => rpcClient([{ data: true, error: null }]).client, LINK)).toBe(true);
    expect(await readDeviceRegistered(() => rpcClient([{ data: false, error: null }]).client, LINK)).toBe(false);
  });

  it("error una vez: reintenta; dos veces o excepción: 'error' (no 'eliminado')", async () => {
    const spy = quiet();
    const once = rpcClient([{ data: null, error: { code: "08006" } }, { data: true, error: null }]);
    expect(await readDeviceRegistered(() => once.client, LINK)).toBe(true);
    const twice = rpcClient([{ data: null, error: { code: "08006" } }]);
    expect(await readDeviceRegistered(() => twice.client, LINK)).toBe("error");
    expect(twice.calls.count).toBe(2);
    expect(await readDeviceRegistered(() => rpcClient([new Error("fetch failed")]).client, LINK)).toBe("error");
    // Sin clave de servicio (el cliente no se puede crear): también 'error'.
    expect(
      await readDeviceRegistered(() => {
        throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
      }, LINK),
    ).toBe("error");
    spy.mockRestore();
  });
});
