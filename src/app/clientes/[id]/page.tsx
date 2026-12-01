import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { btn, errorText } from "@/components/ui/classes";
import { formatCents } from "@/lib/catalog/money";
import { isUuid } from "@/lib/catalog/service-core";
import { getCustomerDetail, getProgram } from "@/lib/customers/admin-service";
import { formatDateTime, formatPhone, signedDelta } from "@/lib/customers/admin-view";
import ClientesShell from "../_components/ClientesShell";
import CustomerDetail from "../_components/CustomerDetail";
import { resolveClientesScope } from "../_lib/scope";

/**
 * Ficha de un cliente: datos, constancia del aviso, sellos, edición, ajuste (dueño o gerente sin
 * PIN), historial del libro y compras. El id de la URL solo filtra: la base exige que el cliente sea
 * del negocio elegido (`not_found` si no) y anota la consulta en la bitácora.
 */
export default async function CustomerPage({ params, searchParams }: PageProps<"/clientes/[id]">) {
  const t = await getTranslations("clientes");
  const locale = (await getLocale()) === "en" ? "en" : "es";
  const { id } = await params;
  const sp = await searchParams;
  const scope = await resolveClientesScope(sp);
  if (!scope.ok) {
    return (
      <ClientesShell title={t("detail.title")}>
        <p role="alert" className={errorText}>
          {t("noAccess")}
        </p>
      </ClientesShell>
    );
  }

  const backHref = `/clientes?org=${scope.org.id}`;
  const back = (
    <Link href={backHref} className={`${btn} self-start`}>
      {t("back")}
    </Link>
  );
  const problem = (message: string) => (
    <ClientesShell title={t("detail.title")}>
      {back}
      <p role="alert" className={errorText}>
        {message}
      </p>
    </ClientesShell>
  );

  if (!isUuid(id)) return problem(t("errors.not_found"));
  const [detail, program] = await Promise.all([getCustomerDetail(scope.ctx, id), getProgram(scope.ctx)]);
  if (!detail.ok) return problem(t(`errors.${detail.error}`));

  const d = detail.data;
  const c = d.customer;
  const tz = scope.timeZone;
  const when = (iso: string | null) => (iso ? formatDateTime(iso, locale, tz) : t("never"));
  const by = (a: string | null, b: string | null) =>
    a && b ? t("detail.byAuthorized", { by: a, auth: b }) : (a ?? b ?? "");

  return (
    <ClientesShell title={c.displayName ?? t("noName")}>
      {back}
      <CustomerDetail
        orgId={scope.org.id}
        canSeeSales={scope.canSeeSales}
        customer={{
          id: c.id,
          displayName: c.displayName,
          phoneText: formatPhone(c.phoneE164),
          isStaff: c.isStaff,
          consentText: when(c.consentAt),
          consentNoticeVersion: c.consentNoticeVersion,
          createdText: when(c.createdAt),
          lastVisitText: when(c.lastVisitAt),
          stamps: c.stamps,
          // Sin programa legible, el número por omisión; los sellos se muestran igual.
          stampsRequired: program.ok ? program.data.config.stampsRequired : 10,
        }}
        ledger={d.ledger.map((l) => ({
          id: l.id,
          kind: l.kind,
          deltaText: signedDelta(l.delta),
          orderId: l.orderId,
          folio: l.folio,
          reason: l.reason,
          whenText: when(l.createdAt),
          byText: by(l.createdByName, l.authorizedByName),
        }))}
        sales={d.sales.map((s) => ({
          orderId: s.orderId,
          folio: s.folio,
          whenText: when(s.closedAt),
          totalText: formatCents(s.totalCents, locale),
        }))}
      />
    </ClientesShell>
  );
}
