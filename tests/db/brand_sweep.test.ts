import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adminClient, cleanup, createOrgMember, createOrgWithOwner, type OrgMember, type OrgWithOwner } from "./helpers";
import { sweep } from "../../scripts/brand/sweep-orphans.mjs";

/**
 * Personalización (revisión, G6): barrido de huérfanos contra Supabase local, y lectura del logo
 * por cajero y mesero (la política de lectura de 0046 se mantiene para todo miembro activo).
 */

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient } = await import("./helpers");
  return { createServerClient: async () => null, createAdminClient: () => adminClient() };
});

import { BUSINESS_LOGO_BUCKET, getBusinessProfile, uploadBusinessLogo } from "@/lib/branding/service";

let a: OrgWithOwner;
let b: OrgWithOwner;
let cashier: OrgMember;
let waiter: OrgMember;
const st = () => adminClient().storage.from(BUSINESS_LOGO_BUCKET);

async function names(orgId: string): Promise<string[]> {
  const { data } = await st().list(orgId);
  return (data ?? []).map((f) => `${orgId}/${f.name}`).sort();
}

beforeAll(async () => {
  a = await createOrgWithOwner(`Barrido ${Date.now()}`);
  b = await createOrgWithOwner(`Barrido otro ${Date.now()}`);
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  const png = await sharp({ create: { width: 300, height: 100, channels: 4, background: "#000" } }).png().toBuffer();
  const file = new File([new Uint8Array(png)], "logo.png", { type: "image/png" });
  const up = await uploadBusinessLogo({ db: a.client, orgId: a.orgId }, file);
  if (!up.ok) throw new Error(up.error);
});

afterAll(async () => {
  for (const id of [a.orgId, b.orgId]) {
    const files = await names(id);
    if (files.length) await st().remove(files);
  }
  await cleanup([a.orgId, b.orgId], [a.userId, b.userId, cashier.userId, waiter.userId]);
});

describe("lectura del logo por el personal", () => {
  it("cajero y mesero obtienen las URLs firmadas y las descargan; otro negocio no lista la carpeta", async () => {
    for (const m of [cashier, waiter]) {
      const r = await getBusinessProfile({ db: m.client, orgId: a.orgId });
      if (!r.ok) throw new Error(r.error);
      expect((await fetch(r.data.logoUrl!)).status).toBe(200);
      expect((await fetch(r.data.logoMonoUrl!)).status).toBe(200);
    }
    const { data } = await b.client.storage.from(BUSINESS_LOGO_BUCKET).list(a.orgId);
    expect(data ?? []).toEqual([]);
  });
});

describe("sweep (scripts/brand/sweep-orphans.mjs)", () => {
  it("sin --delete solo lista; con --delete borra solo los huérfanos del negocio indicado", async () => {
    const inUse = await names(a.orgId);
    expect(inUse).toHaveLength(2);
    const orphanA = `${a.orgId}/${randomUUID()}.webp`;
    const orphanB = `${b.orgId}/${randomUUID()}.webp`;
    for (const p of [orphanA, orphanB]) {
      const { error } = await st().upload(p, Buffer.from("x"), { contentType: "image/webp" });
      expect(error).toBeNull();
    }

    const dry = await sweep(adminClient(), { delete: false, minAgeMinutes: 0, org: a.orgId });
    expect(dry.orphans.map((o: { path: string }) => o.path)).toEqual([orphanA]);
    expect(dry.deleted).toEqual([]);
    expect(await names(a.orgId)).toEqual([...inUse, orphanA].sort());

    // Con la antigüedad mínima por defecto (60 min) un archivo recién subido no se toca.
    const recent = await sweep(adminClient(), { delete: true, minAgeMinutes: 60, org: a.orgId });
    expect(recent.deleted).toEqual([]);
    expect(recent.skippedRecent).toContain(orphanA);

    const done = await sweep(adminClient(), { delete: true, minAgeMinutes: 0, org: a.orgId });
    expect(done.deleted).toEqual([orphanA]);
    expect(await names(a.orgId)).toEqual(inUse);
    expect(await names(b.orgId)).toEqual([orphanB]); // otro negocio: intacto
  });
});
