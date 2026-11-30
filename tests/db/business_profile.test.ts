import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { openStaffSession } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";

/**
 * Personalización, Tarea 1: `business_profile` y el bucket `business-logos` contra Supabase
 * local con sesiones reales. Una fila por negocio: la leen sus miembros activos; solo dueño o
 * gerente activo CON CORREO la escriben, y solo por `set_business_profile`. El bucket es
 * privado: lo leen los miembros del negocio dueño de la carpeta `<org_id>/` y ningún cliente
 * escribe (solo el servidor, con la clave de servicio).
 */

const BUCKET = "business-logos";

let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let waiter: OrgMember;
let cook: OrgMember;
let outsider: TestUser;
let pinManager: SupabaseClient;
const orgIds: string[] = [];
const userIds: string[] = [];

const logoPaths = (org: string) => ({
  color: `${org}/${randomUUID()}.webp`,
  mono: `${org}/${randomUUID()}.png`,
});

type Row = {
  org_id: string;
  display_name: string | null;
  logo_path: string | null;
  logo_mono_path: string | null;
};

async function rowOf(org: string): Promise<Row | null> {
  const { data } = await adminClient()
    .from("business_profile")
    .select("org_id, display_name, logo_path, logo_mono_path")
    .eq("org_id", org)
    .maybeSingle<Row>();
  return data;
}

const setProfile = (
  client: SupabaseClient,
  org: string,
  name: string | null,
  logo: string | null = null,
  mono: string | null = null,
) =>
  client.rpc("set_business_profile", {
    p_org: org,
    p_display_name: name,
    p_logo_path: logo,
    p_logo_mono_path: mono,
  });

let webp: Buffer;
let png: Buffer;

beforeAll(async () => {
  a = await createOrgWithOwner(`Perfil A ${Date.now()}`);
  b = await createOrgWithOwner(`Perfil B ${Date.now()}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  waiter = await createOrgMember(a.orgId, "waiter");
  cook = await createOrgMember(a.orgId, "cook");
  outsider = await createUser("outsider");
  userIds.push(manager.userId, cashier.userId, waiter.userId, cook.userId, outsider.userId);

  // Cuenta interna de empleado (PIN) ascendida a gerente: no debe escribir (patrón de 0040).
  const admin = adminClient();
  const created = await createStaff(a.client, admin, {
    orgId: a.orgId,
    role: "cashier",
    displayName: "PIN gerente perfil",
    pin: "73040",
  });
  if (!created.ok) throw new Error(created.error);
  await admin.from("memberships").update({ role: "manager" }).eq("id", created.membershipId);
  const { data: m } = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single();
  userIds.push(m!.user_id as string);
  pinManager = anonClient();
  await openStaffSession(admin, pinManager, m!.user_id as string);

  const base = sharp({ create: { width: 40, height: 20, channels: 3, background: "#08B1AA" } });
  webp = await base.clone().webp().toBuffer();
  png = await base.clone().png().toBuffer();
});

afterAll(async () => {
  const st = adminClient().storage.from(BUCKET);
  for (const id of orgIds) {
    const { data: files } = await st.list(id);
    if (files?.length) await st.remove(files.map((f) => `${id}/${f.name}`));
  }
  await cleanup(orgIds, userIds);
});

describe("business_profile: lectura y escritura", () => {
  it("sin fila: nadie ve datos (todo nulo por omisión)", async () => {
    const { data, error } = await a.client.from("business_profile").select("*").eq("org_id", a.orgId);
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("el dueño guarda nombre (recortado) y logo; devuelve lo anterior; el cajero lo lee", async () => {
    const p = logoPaths(a.orgId);
    const r = await setProfile(a.client, a.orgId, "  Mary Kekas  ", p.color, p.mono);
    expect(r.error).toBeNull();
    expect(r.data).toEqual({
      display_name: "Mary Kekas",
      logo_path: p.color,
      logo_mono_path: p.mono,
      previous_display_name: null,
      previous_logo_path: null,
      previous_logo_mono_path: null,
    });
    for (const client of [a.client, cashier.client, waiter.client, cook.client, pinManager]) {
      const { data } = await client
        .from("business_profile")
        .select("org_id, display_name, logo_path, logo_mono_path")
        .eq("org_id", a.orgId);
      expect(data).toEqual([
        { org_id: a.orgId, display_name: "Mary Kekas", logo_path: p.color, logo_mono_path: p.mono },
      ]);
    }
  });

  it("el gerente reemplaza y quita el logo; recibe las rutas anteriores para borrarlas", async () => {
    const before = (await rowOf(a.orgId))!;
    const p = logoPaths(a.orgId);
    const r = await setProfile(manager.client, a.orgId, "Mary Kekas", p.color, p.mono);
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({
      logo_path: p.color,
      previous_logo_path: before.logo_path,
      previous_logo_mono_path: before.logo_mono_path,
    });
    const cleared = await setProfile(manager.client, a.orgId, null, null, null);
    expect(cleared.error).toBeNull();
    expect(cleared.data).toMatchObject({
      display_name: null,
      logo_path: null,
      logo_mono_path: null,
      previous_display_name: "Mary Kekas",
      previous_logo_path: p.color,
      previous_logo_mono_path: p.mono,
    });
    expect(await rowOf(a.orgId)).toEqual({
      org_id: a.orgId,
      display_name: null,
      logo_path: null,
      logo_mono_path: null,
    });
  });

  it("el límite exacto entra: 60 caracteres con acentos", async () => {
    const name = "á".repeat(60);
    const r = await setProfile(a.client, a.orgId, name);
    expect(r.error).toBeNull();
    expect((await rowOf(a.orgId))?.display_name).toBe(name);
  });

  it("cajero, mesero, cocina y la cuenta interna (PIN) con rol de gerente no escriben", async () => {
    const before = await rowOf(a.orgId);
    for (const [who, client] of [
      ["cajero", cashier.client],
      ["mesero", waiter.client],
      ["cocina", cook.client],
      ["PIN gerente", pinManager],
    ] as const) {
      const r = await setProfile(client, a.orgId, "Intruso");
      expect(r.error?.code, who).toBe("42501");
      expect(r.error?.message, who).toBe("forbidden");
      const upd = await client.from("business_profile").update({ display_name: "X" }).eq("org_id", a.orgId);
      expect(upd.error?.code, who).toBe("42501");
      const ins = await client.from("business_profile").insert({ org_id: a.orgId, display_name: "X" });
      expect(ins.error?.code, who).toBe("42501");
      const del = await client.from("business_profile").delete().eq("org_id", a.orgId);
      expect(del.error?.code, who).toBe("42501");
    }
    expect(await rowOf(a.orgId)).toEqual(before);
  });

  it("ni el dueño escribe directo a la tabla", async () => {
    const upd = await a.client.from("business_profile").update({ display_name: "X" }).eq("org_id", a.orgId);
    expect(upd.error?.code).toBe("42501");
  });

  it("otro negocio no lee ni cambia el perfil", async () => {
    const before = await rowOf(a.orgId);
    const rows = await b.client.from("business_profile").select("org_id").eq("org_id", a.orgId);
    expect(rows.data).toEqual([]);
    const r = await setProfile(b.client, a.orgId, "Intruso");
    expect(r.error?.message).toBe("forbidden");
    // Tampoco puede apuntar su propio perfil a los archivos de A.
    const p = logoPaths(a.orgId);
    const cross = await setProfile(b.client, b.orgId, "B", p.color, p.mono);
    expect(cross.error?.message).toBe("invalid");
    for (const client of [outsider.client, anonClient()]) {
      const read = await client.from("business_profile").select("org_id").eq("org_id", a.orgId);
      expect(read.data ?? []).toEqual([]);
      expect((await setProfile(client, a.orgId, "Intruso")).error).not.toBeNull();
    }
    expect(await rowOf(a.orgId)).toEqual(before);
  });

  it("un gerente desactivado no escribe", async () => {
    const admin = adminClient();
    await admin.from("memberships").update({ active: false }).eq("id", manager.membershipId);
    try {
      expect((await setProfile(manager.client, a.orgId, "X")).error?.message).toBe("forbidden");
    } finally {
      await admin.from("memberships").update({ active: true }).eq("id", manager.membershipId);
    }
  });

  it("nombre inválido: 61 caracteres, vacío, solo espacios o con caracteres invisibles", async () => {
    const before = await rowOf(a.orgId);
    for (const name of ["a".repeat(61), "", "   ", "Mary\nKekas", "a\u0007", "b​", "c‮", "d⁦"]) {
      const r = await setProfile(a.client, a.orgId, name);
      expect(r.error?.message, JSON.stringify(name)).toBe("invalid");
    }
    expect(await rowOf(a.orgId)).toEqual(before);
  });

  it("rutas inválidas: de otro negocio, mal formadas, en mayúsculas, de otro tipo o sin pareja", async () => {
    const before = await rowOf(a.orgId);
    const mine = logoPaths(a.orgId);
    const other = logoPaths(b.orgId);
    const cases: [string | null, string | null][] = [
      [other.color, other.mono],
      [mine.color, other.mono],
      [other.color, mine.mono],
      [`${a.orgId}/../${other.color}`, mine.mono],
      [mine.color.toUpperCase(), mine.mono],
      [mine.mono, mine.mono],
      [mine.color, mine.color],
      [`${a.orgId}/${randomUUID()}.svg`, mine.mono],
      [`${a.orgId}/x.webp`, mine.mono],
      [`/${mine.color}`, mine.mono],
      [mine.color, null],
      [null, mine.mono],
      ["", ""],
    ];
    for (const [logo, mono] of cases) {
      const r = await setProfile(a.client, a.orgId, "Mary", logo, mono);
      expect(r.error?.message, JSON.stringify([logo, mono])).toBe("invalid");
    }
    expect(await rowOf(a.orgId)).toEqual(before);
  });

  it("la tabla tiene sus propios checks (valen también para el servidor)", async () => {
    const admin = adminClient();
    const mine = logoPaths(b.orgId);
    const other = logoPaths(a.orgId);
    const rows: Record<string, unknown>[] = [
      { org_id: b.orgId, display_name: "a".repeat(61) },
      { org_id: b.orgId, display_name: "" },
      { org_id: b.orgId, display_name: "  " },
      { org_id: b.orgId, display_name: "a​b" },
      { org_id: b.orgId, logo_path: other.color, logo_mono_path: other.mono },
      { org_id: b.orgId, logo_path: mine.color, logo_mono_path: null },
      { org_id: b.orgId, logo_path: mine.mono, logo_mono_path: mine.color },
    ];
    for (const row of rows) {
      const r = await admin.from("business_profile").insert(row);
      expect(r.error?.code, JSON.stringify(row)).toBe("23514");
    }
  });

  it("la fila no cambia de negocio (ni con la clave de servicio)", async () => {
    const admin = adminClient();
    await setProfile(b.client, b.orgId, "B");
    const r = await admin.from("business_profile").update({ org_id: a.orgId }).eq("org_id", b.orgId);
    expect(r.error).not.toBeNull();
    expect((await rowOf(b.orgId))?.display_name).toBe("B");
  });
});

describe("bucket business-logos", () => {
  it("existe, es privado, de 2 MB y solo image/webp e image/png", async () => {
    const { data: bucket, error } = await adminClient().storage.getBucket(BUCKET);
    expect(error).toBeNull();
    expect(bucket?.public).toBe(false);
    expect(bucket?.file_size_limit).toBe(2 * 1024 * 1024);
    expect([...(bucket?.allowed_mime_types ?? [])].sort()).toEqual(["image/png", "image/webp"]);
  });

  it("el bucket rechaza otro tipo y más de 2 MB aunque se use la clave de servicio", async () => {
    const st = adminClient().storage.from(BUCKET);
    const svg = await st.upload(`${a.orgId}/${randomUUID()}.svg`, Buffer.from("<svg/>"), {
      contentType: "image/svg+xml",
    });
    expect(svg.error).not.toBeNull();
    const big = await st.upload(`${a.orgId}/${randomUUID()}.png`, Buffer.alloc(2 * 1024 * 1024 + 1), {
      contentType: "image/png",
    });
    expect(big.error).not.toBeNull();
  });

  it("solo los miembros activos del negocio leen su carpeta; nadie la lee por URL pública", async () => {
    const st = adminClient().storage.from(BUCKET);
    const pa = logoPaths(a.orgId);
    const pb = logoPaths(b.orgId);
    expect((await st.upload(pa.color, webp, { contentType: "image/webp" })).error).toBeNull();
    expect((await st.upload(pa.mono, png, { contentType: "image/png" })).error).toBeNull();
    expect((await st.upload(pb.color, webp, { contentType: "image/webp" })).error).toBeNull();

    // Miembros de A (también la caja con PIN): descargan y firman lo de A, no lo de B.
    for (const [who, client] of [
      ["dueño A", a.client],
      ["cajero A", cashier.client],
      ["cocina A", cook.client],
      ["PIN A", pinManager],
    ] as const) {
      const own = await client.storage.from(BUCKET).download(pa.mono);
      expect(own.error, who).toBeNull();
      const signed = await client.storage.from(BUCKET).createSignedUrl(pa.color, 60);
      expect(signed.error, who).toBeNull();
      const res = await fetch(signed.data!.signedUrl);
      expect(res.status, who).toBe(200);
      const foreign = await client.storage.from(BUCKET).download(pb.color);
      expect(foreign.data, `${who} no lee lo de B`).toBeNull();
      const foreignSigned = await client.storage.from(BUCKET).createSignedUrl(pb.color, 60);
      expect(foreignSigned.data, `${who} no firma lo de B`).toBeNull();
      const list = await client.storage.from(BUCKET).list(b.orgId);
      expect(list.data ?? [], `${who} no lista lo de B`).toEqual([]);
    }

    // Dueño de B, usuario sin negocio y anónimo: nada de A.
    for (const [who, client] of [
      ["dueño B", b.client],
      ["sin negocio", outsider.client],
      ["anon", anonClient()],
    ] as const) {
      const dl = await client.storage.from(BUCKET).download(pa.color);
      expect(dl.data, who).toBeNull();
      const signed = await client.storage.from(BUCKET).createSignedUrl(pa.color, 60);
      expect(signed.data, who).toBeNull();
      const list = await client.storage.from(BUCKET).list(a.orgId);
      expect(list.data ?? [], who).toEqual([]);
    }

    // Privado: la ruta pública no sirve aunque se conozca.
    const { data: pub } = st.getPublicUrl(pa.color);
    expect((await fetch(pub.publicUrl)).status).toBeGreaterThanOrEqual(400);

    // Un miembro desactivado deja de leer.
    const admin = adminClient();
    await admin.from("memberships").update({ active: false }).eq("id", cashier.membershipId);
    try {
      const dl = await cashier.client.storage.from(BUCKET).download(pa.color);
      expect(dl.data).toBeNull();
    } finally {
      await admin.from("memberships").update({ active: true }).eq("id", cashier.membershipId);
    }
  });

  it("solo el servidor escribe: ni el dueño (su carpeta ni la ajena) ni la caja ni anon suben, reemplazan, mueven o borran", async () => {
    const st = adminClient().storage.from(BUCKET);
    const seeded = logoPaths(a.orgId);
    const seededB = logoPaths(b.orgId);
    await st.upload(seeded.color, webp, { contentType: "image/webp" });
    await st.upload(seededB.color, webp, { contentType: "image/webp" });
    const exists = async (path: string) => (await st.download(path)).data !== null;

    for (const [who, client] of [
      ["dueño A", a.client],
      ["gerente A", manager.client],
      ["cajero A", cashier.client],
      ["PIN A", pinManager],
      ["anon", anonClient()],
    ] as const) {
      for (const org of [a.orgId, b.orgId]) {
        const path = `${org}/${randomUUID()}.webp`;
        const up = await client.storage.from(BUCKET).upload(path, webp, { contentType: "image/webp" });
        expect(up.error, `${who} no debe subir a ${org}`).not.toBeNull();
        expect(await exists(path)).toBe(false);
      }
      const over = await client.storage
        .from(BUCKET)
        .upload(seeded.color, webp, { contentType: "image/webp", upsert: true });
      expect(over.error, `${who} no debe reemplazar`).not.toBeNull();
      for (const p of [seeded.color, seededB.color]) {
        const del = await client.storage.from(BUCKET).remove([p]);
        expect(del.data ?? [], `${who} no debe borrar`).toHaveLength(0);
        expect(await exists(p)).toBe(true);
      }
      const mv = await client.storage.from(BUCKET).move(seeded.color, `${a.orgId}/${randomUUID()}.webp`);
      expect(mv.error, `${who} no debe mover`).not.toBeNull();
      const cp = await client.storage.from(BUCKET).copy(seeded.color, `${a.orgId}/${randomUUID()}.webp`);
      expect(cp.error, `${who} no debe copiar`).not.toBeNull();
    }
    expect(await exists(seeded.color)).toBe(true);
  });
});
