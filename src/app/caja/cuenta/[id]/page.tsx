import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffAccount } from "@/lib/auth/accounts";
import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx } from "@/lib/orders/context";
import { getAccountKitchen } from "@/lib/kitchen/account";
import { getOrderLoyalty } from "@/lib/customers/service";
import { boardErrorKey } from "@/lib/orders/errors";
import { getMenu, getOrder } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import { btn, btnPrimary, errorText } from "../../_components/ui";
import AccountScreen from "./_components/AccountScreen";

/** Permisos que cambian lo que la pantalla de la cuenta ofrece (la base los exige de nuevo). */
const ACCOUNT_PERMISSIONS = [
  "sale.cancel",
  "discount.apply",
  "promotion.remove",
  "payment.take",
  "loyalty.adjust",
  "reward.redeem",
] as const;

/**
 * Cuenta de una mesa o para llevar: productos, configurador, líneas y envío a cocina. La carga
 * inicial se hace aquí (servidor); `AccountScreen` la mantiene al día. El id viene de la URL y
 * solo se usa como filtro: la sucursal sale de la caja vinculada y la cuenta se lee con el RLS
 * de quien atiende.
 */
export default async function AccountPage({ params }: PageProps<"/caja/cuenta/[id]">) {
  const t = await getTranslations("caja");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");
  const staff = isStaffAccount(auth.user);
  const { id } = await params;

  const problem = (key: ReturnType<typeof boardErrorKey>) => (
    <div className="flex flex-col items-start gap-3">
      <p role="alert" className={errorText}>
        {t(`errors.${key}`)}
      </p>
      {key === "no_device" && !staff && (
        <Link href="/caja/link" className={btnPrimary}>
          {t("board.linkComputer")}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  let screen = false;
  const ctx = await requireOrderCtx("order.manage");
  if (!ctx.ok) {
    body = problem(boardErrorKey(ctx.error));
  } else if (!isUuid(id)) {
    body = problem("not_found");
  } else {
    // Solo deciden qué se ofrece y si se pide a un gerente; la base vuelve a exigir cada permiso.
    const checkPermission = (key: string) =>
      ctx.data.db.rpc("has_permission", { p_org: ctx.data.orgId, p_key: key });
    const [order, menu, kitchen, loyalty, ...granted] = await Promise.all([
      getOrder(ctx.data, id),
      getMenu(ctx.data),
      getAccountKitchen(ctx.data, id),
      getOrderLoyalty(ctx.data, id),
      ...ACCOUNT_PERMISSIONS.map(checkPermission),
    ]);
    const permissions = ACCOUNT_PERMISSIONS.filter((_, i) => granted[i].data === true);
    if (!order.ok) {
      body = problem(boardErrorKey(order.error));
    } else if (!menu.ok) {
      body = problem(boardErrorKey(menu.error));
    } else {
      let tableName: string | null = null;
      if (order.data.table_id) {
        // La mesa pudo ocultarse con la cuenta abierta: se lee por id, no solo entre las activas.
        const { data: table } = await ctx.data.db
          .from("dining_tables")
          .select("name")
          .eq("org_id", ctx.data.orgId)
          .eq("branch_id", ctx.data.branchId)
          .eq("id", order.data.table_id)
          .maybeSingle<{ name: string }>();
        tableName = table?.name ?? null;
      }
      // Solo decide si se ofrece "Cobrar"; si la lectura falla se ofrece y la base lo exige de
      // nuevo (`no_open_shift`).
      const { data: shift, error: shiftError } = await ctx.data.db
        .from("shifts")
        .select("status")
        .eq("org_id", ctx.data.orgId)
        .eq("id", order.data.shift_id)
        .maybeSingle<{ status: string }>();
      const shiftOpen = shiftError ? true : shift?.status === "open";
      screen = true;
      body = (
        <AccountScreen
          initialOrder={order.data}
          initialMenu={menu.data}
          // Si la lectura de cocina falla, la cuenta funciona igual: sin estados y con la impresión de siempre.
          initialKitchen={kitchen.ok ? kitchen.data : null}
          tableName={tableName}
          canVoid={permissions.includes("sale.cancel")}
          permissions={permissions}
          canLink={!staff}
          shiftOpen={shiftOpen}
          // Si la lectura del programa falla, la cuenta funciona igual (sin panel de cliente).
          initialLoyalty={loyalty.ok ? loyalty.data : null}
        />
      );
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4">
      <DeviceIdleLock />
      {body}
      {!screen && (
        <Link href="/caja" className={`${btn} self-start`}>
          {t("account.back")}
        </Link>
      )}
    </main>
  );
}
