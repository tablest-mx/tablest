import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import { isStaffAccount } from "@/lib/auth/accounts";
import { isUuid } from "@/lib/catalog/service-core";
import { requireOrderCtx } from "@/lib/orders/context";
import { boardErrorKey } from "@/lib/orders/errors";
import { getSale } from "@/lib/orders/service";
import { createServerClient } from "@/lib/supabase/server";
import { btn, btnPrimary, errorText } from "../../_components/ui";
import SaleReceipt from "./_components/SaleReceipt";

/**
 * Recibo en pantalla de una venta cobrada (sin impresión) con su reembolso. La carga inicial se
 * hace aquí (servidor); `SaleReceipt` la mantiene al día. Leer y reembolsar exigen `payment.take`;
 * sin `sale.refund`, el reembolso lo autoriza un gerente (la base lo exige de nuevo). El id viene
 * de la URL y solo se usa como filtro: la sucursal sale de la caja vinculada.
 */
export default async function SalePage({ params }: PageProps<"/caja/venta/[id]">) {
  const t = await getTranslations("caja.sale");
  const tCaja = await getTranslations("caja");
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
          {tCaja("board.linkComputer")}
        </Link>
      )}
    </div>
  );

  let body: React.ReactNode;
  let screen = false;
  const ctx = await requireOrderCtx("payment.take");
  if (!ctx.ok) {
    body = problem(boardErrorKey(ctx.error));
  } else if (!isUuid(id)) {
    body = problem("not_found");
  } else {
    const [sale, canRefund] = await Promise.all([
      getSale(ctx.data, id),
      ctx.data.db.rpc("has_permission", { p_org: ctx.data.orgId, p_key: "sale.refund" }),
    ]);
    if (!sale.ok) {
      body = problem(boardErrorKey(sale.error));
    } else {
      let tableName: string | null = null;
      if (sale.data.table_id) {
        const { data: table } = await ctx.data.db
          .from("dining_tables")
          .select("name")
          .eq("org_id", ctx.data.orgId)
          .eq("branch_id", ctx.data.branchId)
          .eq("id", sale.data.table_id)
          .maybeSingle<{ name: string }>();
        tableName = table?.name ?? null;
      }
      screen = true;
      body = <SaleReceipt initialSale={sale.data} tableName={tableName} canRefundDirect={canRefund.data === true} />;
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4">
      <DeviceIdleLock />
      {body}
      {!screen && (
        <Link href="/caja" className={`${btn} self-start`}>
          {t("back")}
        </Link>
      )}
    </main>
  );
}
