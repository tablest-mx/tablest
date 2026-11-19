import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";
import { addOk, payCash, seedKitchenCatalog, type KitchenCatalog } from "./helpers/orders";
import { reportsCtxFrom } from "@/lib/reports/context";
import { handleExportRequest } from "@/lib/reports/export";

/**
 * Descarga CSV de reportes (Tarea 4) contra la base real: el manejador completo con el contexto de
 * reportes de verdad (sesión + permiso + sucursal) y las funciones de la base. Dos ventas de
 * 7000 (2 × 3500) cobradas ahora.
 */

let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let cat: KitchenCatalog;
let branch: string;

const url = (qs: string) => new URL(`http://localhost/reportes/export?${qs}`);
const get = (client: SupabaseClient, qs: string, opts: { maxRows?: number } = {}) =>
  handleExportRequest(url(qs), (org, br) => reportsCtxFrom(client, null, org, br), opts);
const q = (kind: string, extra = "") => `kind=${kind}&org=${a.orgId}&branch=${branch}${extra}`;

async function sale(): Promise<void> {
  const open = await a.client.rpc("open_order", {
    p_org: a.orgId,
    p_branch: branch,
    p_kind: "takeout",
    p_table: null,
    p_customer_name: "=cmd|calc",
  });
  if (open.error) throw new Error(open.error.message);
  const o = open.data as { order_id: string; version: number };
  const order = { orderId: o.order_id, version: o.version, branch };
  await addOk(a.orgId, a.client, order, cat.bebida, 2, []);
  await payCash(a, order);
}

beforeAll(async () => {
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Export A ${run}`);
  b = await createOrgWithOwner(`Export B ${run}`);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  cat = await seedKitchenCatalog(a.orgId);
  branch = a.branchId;
  const shift = await a.client.rpc("open_shift", { p_org: a.orgId, p_branch: branch, p_opening_cash_cents: 10000 });
  if (shift.error) throw new Error(shift.error.message);
  await sale();
  await sale();
}, 90_000);

afterAll(async () => {
  await cleanup([a.orgId, b.orgId], [a.userId, b.userId, manager.userId, cashier.userId]);
});

describe("ruta de descarga contra la base", () => {
  it("dueño y gerente: CSV de cuentas con BOM, importes y nombre de archivo", async () => {
    for (const client of [a.client, manager.client]) {
      const res = await get(client, q("ordenes"));
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="ventas-ordenes-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv"$/);
      expect(res.headers.get("Cache-Control")).toBe("no-store");
      const bytes = new Uint8Array(await res.clone().arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const lines = (await res.text()).split("\r\n");
      expect(lines).toHaveLength(3);
      expect(lines[1]).toContain("70.00");
      // El nombre del cliente que empieza con "=" sale a salvo de fórmulas.
      expect(lines[1]).toContain(`"'=cmd|calc"`);
    }
  });
  it("días, productos, pagos y reembolsos responden con su encabezado", async () => {
    const pagos = await (await get(a.client, q("pagos", "&lang=en"))).text();
    expect(pagos).toContain('"Payment method"');
    expect(pagos).toContain('"Cash",2,140.00');
    const dias = (await (await get(a.client, q("dias"))).text()).split("\r\n");
    // Semana en curso: se lee hasta ahora (G5), así que van del lunes a hoy (1 a 7 días).
    expect(dias.length).toBeGreaterThanOrEqual(2);
    expect(dias.length).toBeLessThanOrEqual(8);
    expect(dias.join("\n")).toContain("140.00");
    const productos = await (await get(a.client, q("productos"))).text();
    expect(productos).toContain('"Producto"');
    const reembolsos = (await (await get(a.client, q("reembolsos"))).text()).split("\r\n");
    expect(reembolsos).toHaveLength(1);
  });
  it("el tope de filas corta y avisa", async () => {
    const res = await get(a.client, q("ordenes"), { maxRows: 1 });
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Truncated")).toBe("1");
    const lines = (await res.text()).split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("AVISO"); // primera línea del archivo
    expect(lines[1]).toContain('"Folio"');
  });
  it("sin sesión, cajero, y otro negocio: nada de datos", async () => {
    const anon = await get(anonClient(), q("ordenes"));
    expect(anon.status).toBe(401);
    expect(await anon.text()).toBe("unauthenticated");
    for (const client of [cashier.client, b.client]) {
      const res = await get(client, q("ordenes"));
      expect([401, 403]).toContain(res.status);
      expect(res.headers.get("Content-Disposition")).toBeNull();
      expect(["unauthenticated", "forbidden"]).toContain(await res.text());
    }
  });
  it("sucursal de otro negocio: sin datos", async () => {
    const res = await get(a.client, `kind=ordenes&org=${a.orgId}&branch=${b.branchId}`);
    expect(res.status).not.toBe(200);
    expect(res.headers.get("Content-Disposition")).toBeNull();
  });
  it("rango fuera de límite y periodo inválido: 400", async () => {
    expect((await get(a.client, q("ordenes", "&p=custom&from=2020-01-01&to=2026-11-01"))).status).toBe(400);
    expect((await get(a.client, q("ordenes", "&d=2026-02-30"))).status).toBe(400);
  });
});
