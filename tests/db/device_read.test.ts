import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import { cleanup, createOrgWithOwner, type OrgWithOwner } from "./helpers";

/**
 * `readDevice` (src/lib/auth/session.ts): además de la firma de la cookie, confirma en la
 * base que el equipo existe y es de ese negocio y sucursal. Si no, o si la consulta falla,
 * la computadora se trata como no vinculada (sin lanzar). Lo único simulado es de dónde
 * sale la cookie (`next/headers`) y, en los casos de falla, el cliente de servicio.
 */

const state = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  /** null: cliente de servicio real; si no, lo que devuelve `createAdminClient`. */
  admin: null as null | (() => unknown),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "caja_device" && state.cookie !== undefined ? { name, value: state.cookie } : undefined),
    getAll: () => [],
  }),
}));

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient } = await import("./helpers");
  return {
    createServerClient: async () => {
      throw new Error("no se usa en esta prueba");
    },
    createAdminClient: () => (state.admin ? state.admin() : adminClient()),
  };
});

import { signDevice } from "@/lib/auth/device";
import { readDevice, touchDevice } from "@/lib/auth/session";

const env = loadLocalEnv();
let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let branchA2: string;

async function insertDevice(orgId: string, branchId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.devices (org_id, branch_id, name) values ($1, $2, 'Caja') returning id",
    [orgId, branchId],
  );
  return rows[0].id;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Lectura A ${run}`);
  b = await createOrgWithOwner(`Lectura B ${run}`);
  const { rows } = await db.query<{ id: string }>(
    "insert into public.branches (org_id, name) values ($1, 'Sucursal 2') returning id",
    [a.orgId],
  );
  branchA2 = rows[0].id;
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(
      [a, b].filter(Boolean).map((o) => o.orgId),
      [a, b].filter(Boolean).map((o) => o.userId),
    );
  } finally {
    await db?.end();
  }
}, 60_000);

beforeEach(() => {
  state.cookie = undefined;
  state.admin = null;
});

describe("readDevice comprueba el equipo en la base", () => {
  it("cookie válida con su fila: devuelve el vínculo", async () => {
    const deviceId = await insertDevice(a.orgId, a.branchId);
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId });
    expect(await readDevice()).toEqual({ orgId: a.orgId, branchId: a.branchId, deviceId });
  });

  it("sin cookie o con cookie inválida: null", async () => {
    expect(await readDevice()).toBeNull();
    state.cookie = "basura.firmada";
    expect(await readDevice()).toBeNull();
  });

  it("fila borrada (equipo eliminado): null", async () => {
    const deviceId = await insertDevice(a.orgId, a.branchId);
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId });
    expect(await readDevice()).not.toBeNull();
    await db.query("delete from public.devices where id = $1", [deviceId]);
    expect(await readDevice()).toBeNull();
  });

  it("equipo que nunca existió: null", async () => {
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: randomUUID() });
    expect(await readDevice()).toBeNull();
  });

  it("id de un equipo de otro negocio u otra sucursal: null", async () => {
    const deviceOfB = await insertDevice(b.orgId, b.branchId);
    // Cookie que dice "negocio A" pero con el equipo de B.
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: deviceOfB });
    expect(await readDevice()).toBeNull();
    // Equipo de A en la sucursal 2, cookie que dice sucursal principal.
    const deviceA2 = await insertDevice(a.orgId, branchA2);
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId: deviceA2 });
    expect(await readDevice()).toBeNull();
    // Negocio B con sucursal de A (mezcla).
    state.cookie = signDevice({ orgId: b.orgId, branchId: branchA2, deviceId: deviceA2 });
    expect(await readDevice()).toBeNull();
  });

  it("si la consulta falla (error, excepción o sin cliente), null y sin lanzar", async () => {
    const deviceId = await insertDevice(a.orgId, a.branchId);
    state.cookie = signDevice({ orgId: a.orgId, branchId: a.branchId, deviceId });

    state.admin = () => ({ rpc: async () => ({ data: null, error: { message: "caída", code: "XX000" } }) });
    await expect(readDevice()).resolves.toBeNull();

    state.admin = () => ({
      rpc: async () => {
        throw new Error("red caída");
      },
    });
    await expect(readDevice()).resolves.toBeNull();

    state.admin = () => {
      throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
    };
    await expect(readDevice()).resolves.toBeNull();

    // Una respuesta que no es exactamente `true` tampoco abre acceso.
    for (const data of [null, "true", 1, {}, [true]]) {
      state.admin = () => ({ rpc: async () => ({ data, error: null }) });
      await expect(readDevice(), JSON.stringify(data)).resolves.toBeNull();
    }

    // Con el cliente real vuelve a valer.
    state.admin = null;
    expect(await readDevice()).toEqual({ orgId: a.orgId, branchId: a.branchId, deviceId });
  });
});

describe("touchDevice", () => {
  it("anota la última vez en uso y no lanza si falla", async () => {
    const deviceId = await insertDevice(a.orgId, a.branchId);
    await touchDevice(deviceId);
    const { rows } = await db.query<{ last_seen_at: Date | null }>(
      "select last_seen_at from public.devices where id = $1",
      [deviceId],
    );
    expect(rows[0].last_seen_at).toBeInstanceOf(Date);

    state.admin = () => ({
      rpc: async () => {
        throw new Error("red caída");
      },
    });
    await expect(touchDevice(deviceId)).resolves.toBeUndefined();
    state.admin = () => ({ rpc: async () => ({ data: null, error: { message: "caída" } }) });
    await expect(touchDevice(deviceId)).resolves.toBeUndefined();
    state.admin = () => {
      throw new Error("sin clave");
    };
    await expect(touchDevice(deviceId)).resolves.toBeUndefined();
    state.admin = null;
    await expect(touchDevice("no-es-uuid")).resolves.toBeUndefined();
  });
});
