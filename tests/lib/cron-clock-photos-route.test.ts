import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Ruta de la tarea programada `/api/cron/clock-photos`: secreto, respuesta y que no filtre datos. */

const purge = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/clock/purge", () => ({ purgeClockPhotos: purge.fn }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => ({ admin: true }) }));

import { GET } from "@/app/api/cron/clock-photos/route";

const SECRET = "c".repeat(40);
const call = (auth?: string) =>
  GET(new Request("http://localhost/api/cron/clock-photos", { headers: auth ? { authorization: auth } : {} }));

const OK = { branches: 2, expired: 3, skipped: 0, orphans: 1, skippedRecentOrphans: 0, failures: [] };

beforeEach(() => {
  purge.fn.mockReset();
  purge.fn.mockResolvedValue(OK);
});
afterEach(() => {
  delete process.env.CRON_SECRET;
});

describe("GET /api/cron/clock-photos", () => {
  it("sin CRON_SECRET: 503 y no borra nada", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(503);
    expect(purge.fn).not.toHaveBeenCalled();
  });

  it("sin cabecera o con otro secreto: 401 y no borra nada", async () => {
    process.env.CRON_SECRET = SECRET;
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    expect(purge.fn).not.toHaveBeenCalled();
  });

  it("con el secreto: corre el borrado para todos los negocios y devuelve solo conteos", async () => {
    process.env.CRON_SECRET = SECRET;
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(purge.fn).toHaveBeenCalledTimes(1);
    expect(purge.fn.mock.calls[0][1]).toEqual({}); // sin alcance: todos los negocios
    expect(await res.json()).toEqual({ ok: true, expired: 3, orphans: 1, skipped: 0, skippedRecentOrphans: 0, failures: 0 });
  });

  it("con fallos parciales responde 500 (el registro del programador lo muestra) sin detalles", async () => {
    process.env.CRON_SECRET = SECRET;
    purge.fn.mockResolvedValue({ ...OK, failures: [{ step: "storage_remove", branchId: "x" }] });
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, failures: 1 });
    expect(JSON.stringify(body)).not.toContain("branchId");
  });

  it("si el borrado lanza: 500 genérico", async () => {
    process.env.CRON_SECRET = SECRET;
    purge.fn.mockRejectedValue(new Error("detalle interno"));
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("detalle interno");
  });
});
