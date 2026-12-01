import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { loadLocalEnv } from "./helpers/local-env";
import {
  adminClient,
  cleanup,
  createOrgWithOwner,
  createUser,
  type OrgWithOwner,
  type TestUser,
} from "./helpers";

/**
 * Esquema base del catálogo (migración 0010): permiso `catalog.manage`, impuestos,
 * categorías y productos. Se prueba con sesiones reales (PostgREST + RLS) y, donde
 * hace falta, con conexión de administrador.
 */

const env = loadLocalEnv();

let db: Client;
let a: OrgWithOwner;
let b: OrgWithOwner;
let manager: TestUser;
let cashier: TestUser;
let waiter: TestUser;
const orgIds: string[] = [];
const userIds: string[] = [];

type Taxes = { name: string; rate_bps: number; kind: string }[];

async function taxesOf(orgId: string): Promise<Taxes> {
  const { data, error } = await adminClient()
    .from("taxes")
    .select("name, rate_bps, kind")
    .eq("org_id", orgId)
    .order("name");
  if (error) throw new Error(error.message);
  return data as Taxes;
}

async function permsOf(orgId: string, role: string): Promise<string[]> {
  const { data, error } = await adminClient()
    .from("role_permissions")
    .select("permission_key")
    .eq("org_id", orgId)
    .eq("role", role);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => r.permission_key as string).sort();
}

async function addMember(org: OrgWithOwner, role: "manager" | "cashier" | "waiter"): Promise<TestUser> {
  const user = await createUser(role);
  userIds.push(user.userId);
  const { error } = await adminClient()
    .from("memberships")
    .insert({ org_id: org.orgId, user_id: user.userId, role, display_name: `${role} de prueba` });
  if (error) throw new Error(error.message);
  return user;
}

async function category(orgId: string, name = "Antojitos") {
  const { data, error } = await adminClient()
    .from("categories")
    .insert({ org_id: orgId, name })
    .select("id")
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

async function firstTax(orgId: string) {
  const { data, error } = await adminClient()
    .from("taxes")
    .select("id")
    .eq("org_id", orgId)
    .eq("name", "IVA 16 %")
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

beforeAll(async () => {
  db = new Client({ connectionString: env.dbUrl });
  await db.connect();
  const run = randomUUID().slice(0, 8);
  a = await createOrgWithOwner(`Catálogo A ${run}`);
  b = await createOrgWithOwner(`Catálogo B ${run}`);
  orgIds.push(a.orgId, b.orgId);
  userIds.push(a.userId, b.userId);
  manager = await addMember(a, "manager");
  cashier = await addMember(a, "cashier");
  waiter = await addMember(a, "waiter");
}, 60_000);

afterAll(async () => {
  try {
    await cleanup(orgIds, userIds);
  } finally {
    await db?.end();
  }
}, 60_000);

describe("impuestos por defecto y permiso catalog.manage", () => {
  it("un negocio nuevo nace con IVA 16 %, IVA 0 % y Exento", async () => {
    expect(await taxesOf(a.orgId)).toEqual([
      { name: "Exento", rate_bps: 0, kind: "exempt" },
      { name: "IVA 0 %", rate_bps: 0, kind: "rate" },
      { name: "IVA 16 %", rate_bps: 1600, kind: "rate" },
    ]);
  });

  it("dueño y gerente tienen catalog.manage, cajero y mesero no", async () => {
    expect(await permsOf(a.orgId, "owner")).toContain("catalog.manage");
    expect(await permsOf(a.orgId, "manager")).toContain("catalog.manage");
    expect(await permsOf(a.orgId, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await permsOf(a.orgId, "waiter")).toEqual(["order.manage"]);
    const has = async (u: TestUser) =>
      (await u.client.rpc("has_permission", { p_org: a.orgId, p_key: "catalog.manage" })).data;
    expect(await has(a)).toBe(true);
    expect(await has(manager)).toBe(true);
    expect(await has(cashier)).toBe(false);
    expect(await has(waiter)).toBe(false);
  });

  it("un negocio existente antes de la migración recibe el permiso y los impuestos", async () => {
    const admin = adminClient();
    const created = await admin.from("orgs").insert({ name: `Antiguo ${randomUUID()}` }).select("id").single<{ id: string }>();
    expect(created.error).toBeNull();
    const old = created.data!.id;
    orgIds.push(old);
    // Estado de un negocio anterior a la migración: sin el permiso y sin impuestos.
    await db.query("delete from public.role_permissions where org_id = $1 and permission_key = 'catalog.manage'", [old]);
    await db.query("delete from public.taxes where org_id = $1", [old]);
    expect(await permsOf(old, "owner")).not.toContain("catalog.manage");
    expect(await taxesOf(old)).toEqual([]);

    await db.query("select public.seed_catalog_for_org($1)", [old]);
    expect(await permsOf(old, "owner")).toContain("catalog.manage");
    expect(await permsOf(old, "manager")).toContain("catalog.manage");
    // El relleno del catálogo no toca cajero ni mesero: conservan lo que ya tenían.
    expect(await permsOf(old, "cashier")).toEqual(["order.manage", "payment.take", "reward.redeem", "shift.manage"]);
    expect(await taxesOf(old)).toHaveLength(3);

    // Idempotente: volver a correrlo no duplica nada.
    await db.query("select public.seed_catalog_for_org($1)", [old]);
    expect(await taxesOf(old)).toHaveLength(3);
    expect((await permsOf(old, "owner")).filter((k) => k === "catalog.manage")).toHaveLength(1);
  });

  it("el relleno no toca los impuestos de un negocio que ya los configuró", async () => {
    const created = await adminClient().from("orgs").insert({ name: `Propio ${randomUUID()}` }).select("id").single<{ id: string }>();
    const org = created.data!.id;
    orgIds.push(org);
    await db.query("delete from public.taxes where org_id = $1", [org]);
    await db.query("insert into public.taxes (org_id, name, rate_bps, kind) values ($1, 'IEPS', 800, 'rate')", [org]);
    await db.query("select public.seed_catalog_for_org($1)", [org]);
    expect(await taxesOf(org)).toEqual([{ name: "IEPS", rate_bps: 800, kind: "rate" }]);
  });

  it("las funciones de siembra no son ejecutables por anon ni authenticated", async () => {
    const { rows } = await db.query<{ fn: string; anon: boolean; auth: boolean }>(
      `select p.proname as fn,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth
         from pg_proc p
        where p.pronamespace = 'public'::regnamespace
          and p.proname in ('seed_catalog_defaults', 'seed_catalog_for_org', 'seed_default_taxes')
        order by 1`,
    );
    expect(rows).toEqual([
      { fn: "seed_catalog_defaults", anon: false, auth: false },
      { fn: "seed_catalog_for_org", anon: false, auth: false },
      { fn: "seed_default_taxes", anon: false, auth: false },
    ]);
  });
});

describe("lectura y escritura por RLS", () => {
  it("un miembro lee el catálogo de su negocio y no el de otro", async () => {
    const catId = await category(a.orgId, "Bebidas");
    await category(b.orgId, "Postres B");
    for (const user of [a, manager, cashier, waiter]) {
      const cats = await user.client.from("categories").select("org_id, name").eq("id", catId);
      expect(cats.error).toBeNull();
      expect(cats.data).toEqual([{ org_id: a.orgId, name: "Bebidas" }]);
      const taxes = await user.client.from("taxes").select("org_id, name");
      expect(new Set((taxes.data ?? []).map((r) => r.org_id))).toEqual(new Set([a.orgId]));
      // Ve todos los impuestos de su negocio, sin depender de cuántos hayan creado
      // otras pruebas del archivo: los tres por defecto y exactamente los que ve el
      // administrador en ese negocio.
      const visible = (taxes.data ?? []).map((r) => r.name as string).sort();
      expect(visible).toEqual(expect.arrayContaining(["Exento", "IVA 0 %", "IVA 16 %"]));
      expect(visible).toEqual((await taxesOf(a.orgId)).map((t) => t.name).sort());
    }
    // El dueño de A no ve nada de B, ni filtrando por su id.
    const other = await a.client.from("categories").select("id").eq("org_id", b.orgId);
    expect(other.data).toEqual([]);
    const otherTaxes = await a.client.from("taxes").select("id").eq("org_id", b.orgId);
    expect(otherTaxes.data).toEqual([]);
  });

  it("dueño y gerente escriben; un cajero no puede insertar categorías, impuestos ni productos", async () => {
    const cat = await category(a.orgId, "Para el cajero");
    const tax = await firstTax(a.orgId);

    for (const user of [a, manager]) {
      const c = await user.client
        .from("categories")
        .insert({ org_id: a.orgId, name: `Cat ${randomUUID().slice(0, 6)}` })
        .select("id")
        .single();
      expect(c.error).toBeNull();
      const t = await user.client
        .from("taxes")
        .insert({ org_id: a.orgId, name: `Imp ${randomUUID().slice(0, 6)}`, rate_bps: 800, kind: "rate" });
      expect(t.error).toBeNull();
      const p = await user.client.from("products").insert({
        org_id: a.orgId,
        category_id: cat,
        tax_id: tax,
        name: `Prod ${randomUUID().slice(0, 6)}`,
        base_price_cents: 3500,
      });
      expect(p.error).toBeNull();
    }

    for (const user of [cashier, waiter]) {
      const c = await user.client.from("categories").insert({ org_id: a.orgId, name: "Intruso" });
      expect(c.error?.code).toBe("42501");
      const t = await user.client.from("taxes").insert({ org_id: a.orgId, name: "Intruso", rate_bps: 1, kind: "rate" });
      expect(t.error?.code).toBe("42501");
      const p = await user.client.from("products").insert({
        org_id: a.orgId,
        category_id: cat,
        tax_id: tax,
        name: "Intruso",
        base_price_cents: 1,
      });
      expect(p.error?.code).toBe("42501");
    }
  });

  it("un cajero no modifica ni borra; un producto no se borra ni siquiera el dueño", async () => {
    const cat = await category(a.orgId, "Editable");
    const tax = await firstTax(a.orgId);
    const prod = await a.client
      .from("products")
      .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Taco", base_price_cents: 1000 })
      .select("id")
      .single<{ id: string }>();
    expect(prod.error).toBeNull();
    const id = prod.data!.id;

    const upd = await cashier.client.from("products").update({ name: "Hackeado" }, { count: "exact" }).eq("id", id);
    expect(upd.count).toBe(0);
    const del = await cashier.client.from("categories").delete({ count: "exact" }).eq("id", cat);
    expect(del.count).toBe(0);

    const ownerUpd = await a.client.from("products").update({ active: false }, { count: "exact" }).eq("id", id);
    expect(ownerUpd.error).toBeNull();
    expect(ownerUpd.count).toBe(1);

    // Sin privilegio de DELETE sobre products (se desactiva, no se borra): ni el dueño ni el gerente.
    for (const user of [a, manager]) {
      const del = await user.client.from("products").delete({ count: "exact" }).eq("id", id);
      expect(del.error?.code).toBe("42501");
    }
    const still = await adminClient().from("products").select("id").eq("id", id);
    expect(still.data).toHaveLength(1);

    // org_id no es actualizable desde el cliente.
    const move = await a.client.from("categories").update({ org_id: b.orgId }).eq("id", cat);
    expect(move.error?.code).toBe("42501");
  });

  it("un cajero o mesero del mismo negocio no modifica categorías ni modifica o borra impuestos", async () => {
    const cat = await category(a.orgId, "Intocable");
    const created = await adminClient()
      .from("taxes")
      .insert({ org_id: a.orgId, name: "Intocable 5 %", rate_bps: 500, kind: "rate" })
      .select("id")
      .single<{ id: string }>();
    expect(created.error).toBeNull();
    const tax = created.data!.id;

    for (const user of [cashier, waiter]) {
      // El RLS les oculta la fila a la escritura: 0 filas afectadas y sin error.
      const updCat = await user.client.from("categories").update({ name: "Hackeada", active: false }, { count: "exact" }).eq("id", cat);
      expect(updCat.error).toBeNull();
      expect(updCat.count).toBe(0);
      const updTax = await user.client.from("taxes").update({ rate_bps: 1, name: "Hackeado" }, { count: "exact" }).eq("id", tax);
      expect(updTax.error).toBeNull();
      expect(updTax.count).toBe(0);
      const delTax = await user.client.from("taxes").delete({ count: "exact" }).eq("id", tax);
      expect(delTax.error).toBeNull();
      expect(delTax.count).toBe(0);
      const delCat = await user.client.from("categories").delete({ count: "exact" }).eq("id", cat);
      expect(delCat.error).toBeNull();
      expect(delCat.count).toBe(0);
    }

    // Nada cambió, ni existiendo todavía las dos filas.
    const catRow = await adminClient().from("categories").select("name, active").eq("id", cat).single();
    expect(catRow.data).toEqual({ name: "Intocable", active: true });
    const taxRow = await adminClient().from("taxes").select("name, rate_bps").eq("id", tax).single();
    expect(taxRow.data).toEqual({ name: "Intocable 5 %", rate_bps: 500 });

    // Control: el gerente sí puede modificar y borrar un impuesto sin uso.
    const mgrUpd = await manager.client.from("taxes").update({ rate_bps: 600 }, { count: "exact" }).eq("id", tax);
    expect(mgrUpd.error).toBeNull();
    expect(mgrUpd.count).toBe(1);
    const mgrDel = await manager.client.from("taxes").delete({ count: "exact" }).eq("id", tax);
    expect(mgrDel.error).toBeNull();
    expect(mgrDel.count).toBe(1);
  });
});

describe("integridad entre negocios y validaciones", () => {
  it("un producto no puede apuntar a una categoría o impuesto de otro negocio", async () => {
    const catA = await category(a.orgId);
    const taxA = await firstTax(a.orgId);
    const catB = await category(b.orgId);
    const taxB = await firstTax(b.orgId);
    const base = { org_id: a.orgId, name: "Cruzado", base_price_cents: 100 };

    // Con clave de servicio (sin RLS): solo las claves foráneas compuestas lo impiden.
    const admin = adminClient();
    const crossCat = await admin.from("products").insert({ ...base, category_id: catB, tax_id: taxA });
    expect(crossCat.error?.code).toBe("23503");
    const crossTax = await admin.from("products").insert({ ...base, category_id: catA, tax_id: taxB });
    expect(crossTax.error?.code).toBe("23503");
    // Y también con la sesión del dueño, que sí puede escribir en su negocio: el RLS
    // deja pasar la fila y quien la rechaza es la clave foránea compuesta (23503), no
    // un error de otra cosa (columna obligatoria, permiso...).
    const viaOwnerCat = await a.client.from("products").insert({ ...base, category_id: catB, tax_id: taxA });
    expect(viaOwnerCat.error?.code).toBe("23503");
    const viaOwnerTax = await a.client.from("products").insert({ ...base, category_id: catA, tax_id: taxB });
    expect(viaOwnerTax.error?.code).toBe("23503");
    // Control: la misma fila con referencias propias sí entra, también por la sesión del dueño.
    const ok = await admin.from("products").insert({ ...base, category_id: catA, tax_id: taxA });
    expect(ok.error).toBeNull();
    const okOwner = await a.client.from("products").insert({ ...base, name: "Propio", category_id: catA, tax_id: taxA });
    expect(okOwner.error).toBeNull();
  });

  it("al editar un producto tampoco puede pasarse a la categoría o impuesto de otro negocio", async () => {
    const catA = await category(a.orgId, "Editable cruzada");
    const taxA = await firstTax(a.orgId);
    const catB = await category(b.orgId, "Ajena");
    const taxB = await firstTax(b.orgId);
    const created = await a.client
      .from("products")
      .insert({ org_id: a.orgId, category_id: catA, tax_id: taxA, name: "No se muda", base_price_cents: 500 })
      .select("id")
      .single<{ id: string }>();
    expect(created.error).toBeNull();
    const id = created.data!.id;

    const toCatB = await a.client.from("products").update({ category_id: catB }).eq("id", id);
    expect(toCatB.error?.code).toBe("23503");
    const toTaxB = await a.client.from("products").update({ tax_id: taxB }).eq("id", id);
    expect(toTaxB.error?.code).toBe("23503");
    const both = await a.client.from("products").update({ category_id: catB, tax_id: taxB }).eq("id", id);
    expect(both.error?.code).toBe("23503");
    const row = await adminClient().from("products").select("category_id, tax_id").eq("id", id).single();
    expect(row.data).toEqual({ category_id: catA, tax_id: taxA });

    // Control: a una categoría propia sí.
    const catA2 = await category(a.orgId, "Editable cruzada 2");
    const ok = await a.client.from("products").update({ category_id: catA2 }, { count: "exact" }).eq("id", id);
    expect(ok.error).toBeNull();
    expect(ok.count).toBe(1);
  });

  it("image_path solo admite <org_id>/<uuid en minúsculas>.webp, en categorías y en productos", async () => {
    const admin = adminClient();
    const cat = await category(a.orgId);
    const tax = await firstTax(a.orgId);
    const uuid = randomUUID();
    const bad: Record<string, string> = {
      "carpeta de otro negocio": `${b.orgId}/${uuid}.webp`,
      "salida con .. en medio": `${a.orgId}/../${b.orgId}/${uuid}.webp`,
      ".. al inicio": `../${a.orgId}/${uuid}.webp`,
      "extensión png": `${a.orgId}/${uuid}.png`,
      "extensión jpg": `${a.orgId}/${uuid}.jpg`,
      "sin extensión": `${a.orgId}/${uuid}`,
      "extensión doble": `${a.orgId}/${uuid}.webp.exe`,
      "subcarpeta": `${a.orgId}/sub/${uuid}.webp`,
      "uuid en mayúsculas": `${a.orgId}/ABCDEFAB-ABCD-4BCD-8BCD-ABCDEFABCDEF.webp`,
      "carpeta en mayúsculas": `${a.orgId.toUpperCase()}/${uuid}.webp`,
      "sin carpeta": `${uuid}.webp`,
      "con salto de línea al final": `${a.orgId}/${uuid}.webp\n`,
      "vacía": "",
    };
    for (const [what, image_path] of Object.entries(bad)) {
      const c = await admin.from("categories").insert({ org_id: a.orgId, name: "Con imagen", image_path });
      expect(c.error?.code, `categoría: ${what}`).toBe("23514");
      const p = await admin
        .from("products")
        .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Con imagen", image_path });
      expect(p.error?.code, `producto: ${what}`).toBe("23514");
    }

    // Lo válido entra, y sin imagen (null) también.
    const good = `${a.orgId}/${randomUUID()}.webp`;
    const okCat = await admin.from("categories").insert({ org_id: a.orgId, name: "Con imagen", image_path: good });
    expect(okCat.error).toBeNull();
    const okProd = await admin
      .from("products")
      .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Con imagen", image_path: good });
    expect(okProd.error).toBeNull();
    const none = await admin
      .from("products")
      .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Sin imagen", image_path: null });
    expect(none.error).toBeNull();

    // Al editar también se valida (sesión del dueño), y se puede quitar la imagen.
    const toOther = await a.client.from("categories").update({ image_path: `${b.orgId}/${uuid}.webp` }).eq("name", "Con imagen").eq("org_id", a.orgId);
    expect(toOther.error?.code).toBe("23514");
    const remove = await a.client.from("categories").update({ image_path: null }, { count: "exact" }).eq("image_path", good);
    expect(remove.error).toBeNull();
    expect(remove.count).toBeGreaterThan(0);
  });

  it("descripción de más de 2000 caracteres y claves SAT vacías o de más de 20 se rechazan", async () => {
    const admin = adminClient();
    const cat = await category(a.orgId);
    const tax = await firstTax(a.orgId);
    const base = { org_id: a.orgId, category_id: cat, tax_id: tax, base_price_cents: 0 };

    const longDesc = await admin.from("products").insert({ ...base, name: "Descripción larga", description: "x".repeat(2001) });
    expect(longDesc.error?.code).toBe("23514");
    const maxDesc = await admin.from("products").insert({ ...base, name: "Descripción justa", description: "x".repeat(2000) });
    expect(maxDesc.error).toBeNull();

    for (const column of ["sat_product_key", "sat_unit_key"]) {
      for (const [what, value] of [["vacía", ""], ["de 21 caracteres", "x".repeat(21)]] as const) {
        const bad = await admin.from("products").insert({ ...base, name: `SAT ${what}`, [column]: value });
        expect(bad.error?.code, `${column} ${what}`).toBe("23514");
      }
      const ok = await admin.from("products").insert({ ...base, name: `SAT ${column}`, [column]: "x".repeat(20) });
      expect(ok.error, `${column} de 20 caracteres`).toBeNull();
    }
    // Al editar también.
    const created = await a.client
      .from("products")
      .insert({ ...base, name: "Editable SAT" })
      .select("id")
      .single<{ id: string }>();
    expect(created.error).toBeNull();
    for (const change of [{ description: "x".repeat(2001) }, { sat_product_key: "" }, { sat_unit_key: "x".repeat(21) }]) {
      const res = await a.client.from("products").update(change).eq("id", created.data!.id);
      expect(res.error?.code, JSON.stringify(Object.keys(change))).toBe("23514");
    }
  });

  it("una categoría o impuesto en uso por un producto no se puede borrar", async () => {
    const cat = await category(a.orgId, "En uso");
    const tax = await firstTax(a.orgId);
    const p = await adminClient()
      .from("products")
      .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Usa categoría", base_price_cents: 0 });
    expect(p.error).toBeNull();
    const delCat = await a.client.from("categories").delete().eq("id", cat);
    expect(delCat.error?.code).toBe("23503");
    const delTax = await a.client.from("taxes").delete().eq("id", tax);
    expect(delTax.error?.code).toBe("23503");
  });

  it("rate_bps y base_price_cents negativos se rechazan (y rate_bps más de 100 %)", async () => {
    const admin = adminClient();
    const cat = await category(a.orgId);
    const tax = await firstTax(a.orgId);
    const negRate = await admin.from("taxes").insert({ org_id: a.orgId, name: "Neg", rate_bps: -1, kind: "rate" });
    expect(negRate.error?.code).toBe("23514");
    const hugeRate = await admin.from("taxes").insert({ org_id: a.orgId, name: "Enorme", rate_bps: 10001, kind: "rate" });
    expect(hugeRate.error?.code).toBe("23514");
    const negPrice = await admin
      .from("products")
      .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name: "Neg", base_price_cents: -1 });
    expect(negPrice.error?.code).toBe("23514");
    const badKind = await admin.from("taxes").insert({ org_id: a.orgId, name: "Raro", rate_bps: 0, kind: "otro" });
    expect(badKind.error?.code).toBe("23514");
  });

  it("exempt exige rate_bps = 0", async () => {
    const admin = adminClient();
    const bad = await admin.from("taxes").insert({ org_id: a.orgId, name: "Exento falso", rate_bps: 1600, kind: "exempt" });
    expect(bad.error?.code).toBe("23514");
    const ok = await admin.from("taxes").insert({ org_id: a.orgId, name: "Exento bueno", rate_bps: 0, kind: "exempt" });
    expect(ok.error).toBeNull();
  });

  it("nombre vacío, con espacios sobrantes o de más de 120 caracteres se rechaza", async () => {
    const admin = adminClient();
    const cat = await category(a.orgId);
    const tax = await firstTax(a.orgId);
    const longName = "x".repeat(121);
    for (const name of ["", "   ", " con espacios ", longName]) {
      const c = await admin.from("categories").insert({ org_id: a.orgId, name });
      expect(c.error?.code, `categoría "${name.slice(0, 10)}"`).toBe("23514");
      const t = await admin.from("taxes").insert({ org_id: a.orgId, name, rate_bps: 0, kind: "rate" });
      expect(t.error?.code, `impuesto "${name.slice(0, 10)}"`).toBe("23514");
      const p = await admin
        .from("products")
        .insert({ org_id: a.orgId, category_id: cat, tax_id: tax, name, base_price_cents: 0 });
      expect(p.error?.code, `producto "${name.slice(0, 10)}"`).toBe("23514");
    }
    const ok = await admin.from("categories").insert({ org_id: a.orgId, name: "x".repeat(120) });
    expect(ok.error).toBeNull();
  });

  it("al borrar el negocio se borra en cascada todo su catálogo", async () => {
    const tmp = await createOrgWithOwner(`Efímero ${randomUUID()}`);
    userIds.push(tmp.userId);
    const cat = await category(tmp.orgId);
    const tax = await firstTax(tmp.orgId);
    const p = await adminClient()
      .from("products")
      .insert({ org_id: tmp.orgId, category_id: cat, tax_id: tax, name: "Se va", base_price_cents: 0 });
    expect(p.error).toBeNull();
    const del = await adminClient().from("orgs").delete().eq("id", tmp.orgId);
    expect(del.error).toBeNull();
    for (const table of ["products", "categories", "taxes"]) {
      const { rows } = await db.query(`select 1 from public.${table} where org_id = $1`, [tmp.orgId]);
      expect(rows, table).toHaveLength(0);
    }
  });
});
