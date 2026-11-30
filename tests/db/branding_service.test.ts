import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  adminClient,
  anonClient,
  cleanup,
  createOrgMember,
  createOrgWithOwner,
  type OrgMember,
  type OrgWithOwner,
} from "./helpers";

/**
 * Personalización, Tarea 2: servicio del perfil y del logo contra Supabase local con sesiones
 * reales. El servidor sube y borra con la clave de servicio (aquí, el cliente de administrador
 * de las pruebas); todo lo demás va con la sesión de quien llama.
 */

vi.mock("@/lib/supabase/server", async () => {
  const { adminClient } = await import("./helpers");
  return { createServerClient: async () => null, createAdminClient: () => adminClient() };
});

import { openStaffSession } from "@/lib/auth/pin-access";
import { createStaff } from "@/lib/auth/staff";
import {
  BUSINESS_LOGO_BUCKET,
  LOGO_URL_TTL_SECONDS,
  DEVICE_LOGO_URL_TTL_SECONDS,
  getBusinessDisplayName,
  getBusinessProfile,
  getDeviceBrand,
  removeBusinessLogo,
  saveBusinessName,
  uploadBusinessLogo,
  type BrandingCtx,
} from "@/lib/branding/service";
import { savePrintConfig } from "@/lib/print/config";

const ORG_A = `Tacos Servicio ${Date.now()}`;

let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: OrgMember;
let cashier: OrgMember;
let pinManager: SupabaseClient;
const orgIds: string[] = [];
const userIds: string[] = [];

const ctx = (db: SupabaseClient, orgId = a.orgId): BrandingCtx => ({ db, orgId });
const st = () => adminClient().storage.from(BUCKET);
const BUCKET = BUSINESS_LOGO_BUCKET;

function data<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`esperaba ok, llegó ${r.error}`);
  return r.data;
}

async function names(orgId: string): Promise<string[]> {
  const { data: files } = await st().list(orgId);
  return (files ?? []).map((f) => `${orgId}/${f.name}`).sort();
}

async function row(orgId = a.orgId) {
  const { data: r } = await adminClient()
    .from("business_profile")
    .select("display_name, logo_path, logo_mono_path")
    .eq("org_id", orgId)
    .maybeSingle<{ display_name: string | null; logo_path: string | null; logo_mono_path: string | null }>();
  return r;
}

const fileOf = (buf: Buffer, name = "logo.png", type = "image/png") =>
  new File([new Uint8Array(buf)], name, { type });

const pngLogo = async (w = 1200, h = 300, bg = "#08B1AA") =>
  fileOf(await sharp({ create: { width: w, height: h, channels: 4, background: bg } }).png().toBuffer());

beforeAll(async () => {
  a = await createOrgWithOwner(ORG_A);
  b = await createOrgWithOwner(`Otro Servicio ${Date.now()}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await createOrgMember(a.orgId, "manager");
  cashier = await createOrgMember(a.orgId, "cashier");
  userIds.push(manager.userId, cashier.userId);

  const admin = adminClient();
  const created = await createStaff(a.client, admin, {
    orgId: a.orgId,
    role: "cashier",
    displayName: "PIN gerente marca",
    pin: "73050",
  });
  if (!created.ok) throw new Error(created.error);
  await admin.from("memberships").update({ role: "manager" }).eq("id", created.membershipId);
  const { data: m } = await admin.from("memberships").select("user_id").eq("id", created.membershipId).single();
  userIds.push(m!.user_id as string);
  pinManager = anonClient();
  await openStaffSession(admin, pinManager, m!.user_id as string);
});

afterAll(async () => {
  for (const id of orgIds) {
    const files = await names(id);
    if (files.length) await st().remove(files);
  }
  await cleanup(orgIds, userIds);
});

describe("getBusinessProfile", () => {
  it("sin fila: nombre del negocio y sin logo (también para el cajero y la caja con PIN)", async () => {
    for (const db of [a.client, cashier.client, pinManager]) {
      expect(await getBusinessProfile(ctx(db))).toEqual({
        ok: true,
        data: { displayName: ORG_A, commercialName: null, hasLogo: false, logoUrl: null, logoMonoUrl: null },
      });
    }
  });

  it("otro negocio, sin negocio o sin sesión: forbidden (no ve ni el nombre)", async () => {
    expect(await getBusinessProfile(ctx(b.client))).toEqual({ ok: false, error: "forbidden" });
    expect((await getBusinessProfile(ctx(anonClient()))).ok).toBe(false);
  });

  it("un logo roto (archivo inexistente) no rompe: hay logo pero sin URL", async () => {
    const color = `${b.orgId}/${randomUUID()}.webp`;
    const mono = `${b.orgId}/${randomUUID()}.png`;
    await adminClient().from("business_profile").insert({ org_id: b.orgId, logo_path: color, logo_mono_path: mono });
    try {
      const r = data(await getBusinessProfile(ctx(b.client, b.orgId)));
      expect(r).toMatchObject({ hasLogo: true, logoUrl: null, logoMonoUrl: null });
      expect(r.displayName).toMatch(/^Otro Servicio/);
    } finally {
      await adminClient().from("business_profile").delete().eq("org_id", b.orgId);
    }
  });
});

describe("saveBusinessName", () => {
  it("el dueño guarda (recortado); vacío vuelve al nombre del negocio", async () => {
    expect(await saveBusinessName(ctx(a.client), "  Mary Kekas  ")).toEqual({ ok: true, data: null });
    expect(data(await getBusinessProfile(ctx(cashier.client))).displayName).toBe("Mary Kekas");
    expect(await saveBusinessName(ctx(manager.client), "   ")).toEqual({ ok: true, data: null });
    expect((await row())?.display_name).toBeNull();
    expect(data(await getBusinessProfile(ctx(a.client))).displayName).toBe(ORG_A);
    expect(await saveBusinessName(ctx(a.client), null)).toEqual({ ok: true, data: null });
  });

  it("entrada inválida: invalid sin llegar a la base", async () => {
    const calls: string[] = [];
    const spy = new Proxy(a.client, {
      get(target, prop, receiver) {
        if (prop === "rpc" || prop === "from") calls.push(String(prop));
        return Reflect.get(target, prop, receiver);
      },
    });
    for (const raw of ["a".repeat(61), "Mary\nKekas", "b​", 5, {}, undefined]) {
      expect(await saveBusinessName(ctx(spy), raw), JSON.stringify(raw)).toEqual({ ok: false, error: "invalid" });
    }
    expect(calls).toEqual([]);
  });

  it("cajero, cuenta interna con PIN y otro negocio: forbidden; nada cambia", async () => {
    await saveBusinessName(ctx(a.client), "Original");
    for (const db of [cashier.client, pinManager, b.client]) {
      expect(await saveBusinessName(ctx(db), "Intruso")).toEqual({ ok: false, error: "forbidden" });
    }
    expect((await saveBusinessName(ctx(anonClient()), "Intruso")).ok).toBe(false);
    expect((await row())?.display_name).toBe("Original");
  });
});

describe("uploadBusinessLogo / removeBusinessLogo", () => {
  it("sube las dos versiones, las sirve con URL firmada de corta duración; mono ≤ 384 aun con 80 mm", async () => {
    expect(LOGO_URL_TTL_SECONDS).toBeLessThanOrEqual(3600);
    expect(await uploadBusinessLogo(ctx(a.client), await pngLogo())).toEqual({ ok: true, data: null });
    const r = await row();
    expect(r?.logo_path).toMatch(new RegExp(`^${a.orgId}/[0-9a-f-]{36}\\.webp$`));
    expect(r?.logo_mono_path).toMatch(new RegExp(`^${a.orgId}/[0-9a-f-]{36}\\.png$`));
    expect(await names(a.orgId)).toEqual([r!.logo_mono_path!, r!.logo_path!].sort());

    // El nombre guardado antes no se pierde.
    const profile = data(await getBusinessProfile(ctx(cashier.client)));
    expect(profile).toMatchObject({ displayName: "Original", hasLogo: true });
    expect(profile.logoUrl).toContain("token=");
    const color = await fetch(profile.logoUrl!);
    expect(color.status).toBe(200);
    expect((await sharp(Buffer.from(await color.arrayBuffer())).metadata()).format).toBe("webp");
    const mono = await fetch(profile.logoMonoUrl!);
    const meta = await sharp(Buffer.from(await mono.arrayBuffer())).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(384); // 1200×300 → 384×96, aunque el papel sea de 80 mm
  });

  it("cambiar el papel no cambia la versión monocroma (siempre ≤ 384 puntos)", async () => {
    data(await savePrintConfig({ db: a.client, orgId: a.orgId }, { widthMm: 58, header: "", footer: "" }));
    expect((await uploadBusinessLogo(ctx(manager.client), await pngLogo(3000, 300))).ok).toBe(true);
    const profile = data(await getBusinessProfile(ctx(a.client)));
    const mono = await fetch(profile.logoMonoUrl!);
    expect((await sharp(Buffer.from(await mono.arrayBuffer())).metadata()).width).toBe(384);
  });

  it("reemplazar borra los dos archivos anteriores (sin huérfanos); quitar borra los dos", async () => {
    const before = await row();
    expect((await uploadBusinessLogo(ctx(a.client), await pngLogo(400, 400, "#20272B"))).ok).toBe(true);
    const after = await row();
    expect(after?.logo_path).not.toBe(before?.logo_path);
    expect(await names(a.orgId)).toEqual([after!.logo_mono_path!, after!.logo_path!].sort());

    expect(await removeBusinessLogo(ctx(a.client))).toEqual({ ok: true, data: null });
    expect(await row()).toEqual({ display_name: "Original", logo_path: null, logo_mono_path: null });
    expect(await names(a.orgId)).toEqual([]);
    expect(data(await getBusinessProfile(ctx(a.client)))).toMatchObject({ hasLogo: false, logoUrl: null });
    // Quitar sin logo no falla.
    expect(await removeBusinessLogo(ctx(a.client))).toEqual({ ok: true, data: null });
  });

  it("archivos inválidos: error específico y nada cambia (ni la fila ni los archivos)", async () => {
    expect((await uploadBusinessLogo(ctx(a.client), await pngLogo())).ok).toBe(true);
    const before = await row();
    const files = await names(a.orgId);
    const svgBomb =
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg xmlns="http://www.w3.org/2000/svg">&a;</svg>';
    const cases: [unknown, string][] = [
      [fileOf(Buffer.from("no soy imagen"), "x.png"), "not_image"],
      [fileOf(Buffer.from(svgBomb), "x.svg", "image/svg+xml"), "unsupported"],
      [fileOf(Buffer.alloc(0)), "empty"],
      [fileOf(Buffer.alloc(2 * 1024 * 1024 + 1)), "too_big"],
      ["no soy un archivo", "invalid"],
      [null, "invalid"],
    ];
    for (const [file, error] of cases) {
      expect(await uploadBusinessLogo(ctx(a.client), file as File), error).toEqual({ ok: false, error });
    }
    expect(await row()).toEqual(before);
    expect(await names(a.orgId)).toEqual(files);
  });

  it("un SVG se acepta y se guarda rasterizado (nunca SVG en el bucket)", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 10" onload="alert(1)"><script>alert(2)</script><rect width="40" height="10"/></svg>';
    expect((await uploadBusinessLogo(ctx(a.client), fileOf(Buffer.from(svg), "l.svg", "image/svg+xml"))).ok).toBe(true);
    for (const p of await names(a.orgId)) {
      const { data: blob } = await st().download(p);
      expect(["image/webp", "image/png"]).toContain(blob?.type);
      expect(p).toMatch(/\.(webp|png)$/);
    }
  });

  it("cajero, cuenta interna con PIN y otro negocio no suben ni quitan; no se sube nada", async () => {
    const before = await row();
    const files = await names(a.orgId);
    const filesB = await names(b.orgId);
    for (const db of [cashier.client, pinManager, b.client]) {
      expect(await uploadBusinessLogo(ctx(db), await pngLogo())).toEqual({ ok: false, error: "forbidden" });
      expect(await removeBusinessLogo(ctx(db))).toEqual({ ok: false, error: "forbidden" });
    }
    expect((await uploadBusinessLogo(ctx(anonClient()), await pngLogo())).ok).toBe(false);
    expect(await row()).toEqual(before);
    expect(await names(a.orgId)).toEqual(files);
    expect(await names(b.orgId)).toEqual(filesB);
  });

  it("si la base rechaza la escritura, se borran los archivos nuevos y el logo anterior se queda", async () => {
    const before = await row();
    const files = await names(a.orgId);
    const failing = new Proxy(a.client, {
      get: (t, p, r) =>
        p === "rpc" ? async () => ({ data: null, error: { code: "XX000", message: "boom" } }) : Reflect.get(t, p, r),
    });
    expect(await uploadBusinessLogo(ctx(failing), await pngLogo())).toEqual({ ok: false, error: "failed" });
    expect(await row()).toEqual(before);
    expect(await names(a.orgId)).toEqual(files);
  });

  it("guardar el nombre mientras otro sube un logo no revierte el logo ni deja huérfanos", async () => {
    // Justo antes de que `saveBusinessName` escriba, el gerente sube otro logo (carrera).
    let raced = false;
    const racing = new Proxy(a.client, {
      get: (t, p, r) =>
        p === "rpc"
          ? async (...args: unknown[]) => {
              if (!raced) {
                raced = true;
                expect((await uploadBusinessLogo(ctx(manager.client), await pngLogo(500, 100))).ok).toBe(true);
              }
              return (t.rpc as (...x: unknown[]) => unknown).apply(t, args);
            }
          : Reflect.get(t, p, r),
    });
    expect(await saveBusinessName(ctx(racing), "Nombre nuevo")).toEqual({ ok: true, data: null });
    const final = await row();
    expect(final?.display_name).toBe("Nombre nuevo");
    // El logo es el que subió el gerente, y sus archivos existen; no hay otros.
    expect(await names(a.orgId)).toEqual([final!.logo_mono_path!, final!.logo_path!].sort());
  });
});

/** Segundos de vida que dice el token de una URL firmada de Storage (exp - iat del JWT). */
function signedTtl(url: string): number {
  const token = new URL(url).searchParams.get("token")!;
  const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp: number; iat: number };
  return payload.exp - payload.iat;
}

describe("getBusinessDisplayName (título de la pestaña)", () => {
  it("devuelve solo el nombre, sin tocar Storage; otro negocio o sin sesión: null", async () => {
    let storage = 0;
    const spy = new Proxy(a.client, {
      get: (t, p, r) => (p === "storage" && storage++, Reflect.get(t, p, r)),
    });
    const { data: r } = await adminClient().from("business_profile").select("display_name").eq("org_id", a.orgId).single();
    expect(await getBusinessDisplayName(ctx(spy))).toBe(r!.display_name ?? ORG_A);
    expect(storage).toBe(0);
    expect(await getBusinessDisplayName(ctx(b.client))).toBeNull();
    expect(await getBusinessDisplayName(ctx(anonClient()))).toBeNull();
  });
});

describe("getDeviceBrand (pantalla de PIN, sin sesión: clave de servicio)", () => {
  it("lee solo nombre y logo de color; firma SOLO el color y con vida corta (120 s)", async () => {
    expect(DEVICE_LOGO_URL_TTL_SECONDS).toBe(120);
    expect((await uploadBusinessLogo(ctx(a.client), await pngLogo())).ok).toBe(true);
    const r = await row();

    const signed: string[][] = [];
    const queried: string[] = [];
    const admin = adminClient();
    const spy = new Proxy(admin, {
      get(t, p, rcv) {
        if (p === "from") {
          return (table: string) => {
            const q = t.from(table);
            return new Proxy(q, {
              get(qt, qp, qr) {
                if (qp === "select") return (cols: string) => (queried.push(`${table}:${cols}`), qt.select(cols));
                return Reflect.get(qt, qp, qr);
              },
            });
          };
        }
        if (p === "storage") {
          return new Proxy(t.storage, {
            get(st0, sp, sr) {
              if (sp !== "from") return Reflect.get(st0, sp, sr);
              return (bucket: string) => {
                const api = st0.from(bucket);
                return new Proxy(api, {
                  get(at, ap, ar) {
                    if (ap === "createSignedUrl")
                      return (path: string, ttl: number) => (signed.push([path, String(ttl)]), at.createSignedUrl(path, ttl));
                    if (ap === "createSignedUrls")
                      return (paths: string[], ttl: number) => (signed.push([...paths, String(ttl)]), at.createSignedUrls(paths, ttl));
                    return Reflect.get(at, ap, ar);
                  },
                });
              };
            },
          });
        }
        return Reflect.get(t, p, rcv);
      },
    });

    const brand = await getDeviceBrand(spy as SupabaseClient, a.orgId);
    expect(brand).not.toBeNull();
    expect(Object.keys(brand!).sort()).toEqual(["displayName", "logoUrl"]);
    expect(brand!.displayName).toBe("Nombre nuevo");
    expect(signed).toEqual([[r!.logo_path!, "120"]]);
    expect(queried.some((q) => q.includes("logo_mono_path"))).toBe(false);
    expect(new URL(brand!.logoUrl!).pathname).toContain(r!.logo_path!);
    expect(new URL(brand!.logoUrl!).pathname).not.toContain(".png");
    expect(signedTtl(brand!.logoUrl!)).toBe(120);
    expect((await fetch(brand!.logoUrl!)).status).toBe(200);
  });

  it("sin logo o con un negocio inexistente no rompe", async () => {
    const other = await getDeviceBrand(adminClient(), b.orgId);
    expect(other).toMatchObject({ logoUrl: null });
    expect(other!.displayName).toMatch(/^Otro Servicio/);
    expect(await getDeviceBrand(adminClient(), randomUUID())).toBeNull();
  });

  it("la pantalla de PIN usa getDeviceBrand (no el perfil completo con la versión de ticket)", () => {
    const src = readFileSync("src/app/caja/unlock/page.tsx", "utf8");
    expect(src).toContain("getDeviceBrand(");
    expect(src).not.toContain("getBusinessProfile");
  });
});
