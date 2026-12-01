import "server-only";
import { redirect } from "next/navigation";
import { isStaffAccount } from "@/lib/auth/accounts";
import { requireCustomersCtx, type CustomersCtx } from "@/lib/customers/admin-context";
import { createServerClient } from "@/lib/supabase/server";

export type OrgOption = { id: string; name: string };

export type ClientesScope =
  | { ok: false }
  | {
      ok: true;
      ctx: CustomersCtx;
      orgs: OrgOption[];
      org: OrgOption;
      /** Zona de la sucursal (la primera por nombre) para fechas; sin sucursal, la del servidor. */
      timeZone: string | undefined;
      /** Quien mira puede abrir el recibo de una venta (`payment.take`). */
      canSeeSales: boolean;
      /** Quien mira tiene `loyalty.adjust`: sin él no se ofrece el ajuste de sellos. */
      canAdjust: boolean;
    };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/**
 * Sesión, negocio y permiso de las pantallas de /clientes. Solo cuentas con correo (una cuenta de
 * empleado con PIN no entra) y con `customer.manage` en el negocio; `?org=` solo elige entre los
 * propios. La base lo exige otra vez en cada lectura (`customer_access`). Sin sesión → /login.
 */
export async function resolveClientesScope(
  sp: Record<string, string | string[] | undefined>,
): Promise<ClientesScope> {
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  if (isStaffAccount(auth.user)) return { ok: false };

  const { data: rows, error } = await supabase
    .from("memberships")
    .select("org_id")
    .eq("user_id", auth.user.id)
    .eq("active", true);
  if (error || !rows) return { ok: false };
  const ids = [...new Set((rows as { org_id: string }[]).map((m) => m.org_id.toLowerCase()))];
  const allowed = (
    await Promise.all(
      ids.map(async (id) => {
        const r = await supabase.rpc("has_permission", { p_org: id, p_key: "customer.manage" });
        return !r.error && r.data === true ? id : null;
      }),
    )
  ).filter((id): id is string => id !== null);
  if (allowed.length === 0) return { ok: false };

  const { data: orgRows } = await supabase.from("orgs").select("id, name").in("id", allowed).order("name");
  const orgs = (orgRows ?? []) as OrgOption[];
  const wanted = first(sp.org)?.toLowerCase();
  const org = orgs.find((o) => o.id === wanted) ?? orgs[0];
  if (!org) return { ok: false };

  const ctx = await requireCustomersCtx(org.id);
  if (!ctx.ok) return { ok: false };

  const [branches, sales, adjust] = await Promise.all([
    supabase.from("branches").select("timezone").eq("org_id", org.id).order("name").limit(1),
    supabase.rpc("has_permission", { p_org: org.id, p_key: "payment.take" }),
    supabase.rpc("has_permission", { p_org: org.id, p_key: "loyalty.adjust" }),
  ]);
  const tz = (branches.data as { timezone: string }[] | null)?.[0]?.timezone;
  return {
    ok: true,
    ctx: ctx.data,
    orgs,
    org,
    timeZone: tz,
    canSeeSales: !sales.error && sales.data === true,
    canAdjust: !adjust.error && adjust.data === true,
  };
}
