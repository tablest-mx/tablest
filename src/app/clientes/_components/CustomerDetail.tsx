import { useTranslations } from "next-intl";
import Link from "next/link";
import { badge, card } from "@/components/ui/classes";
import { ledgerKindKey } from "@/lib/customers/admin-view";
import AdminStampsForm from "./AdminStampsForm";
import CustomerEditForm from "./CustomerEditForm";

export type CustomerDetailView = {
  orgId: string;
  /** Ventas cuyo recibo puede abrir quien mira (`payment.take` y caja vinculada a su sucursal). */
  linkableOrderIds: string[];
  /** Quien mira tiene `loyalty.adjust`; sin él no se ofrece el ajuste de sellos. */
  canAdjust: boolean;
  customer: {
    id: string;
    displayName: string | null;
    phoneText: string;
    isStaff: boolean;
    consentText: string;
    consentNoticeVersion: string | null;
    createdText: string;
    lastVisitText: string;
    stamps: number;
    stampsRequired: number;
  };
  ledger: {
    id: string;
    kind: string;
    deltaText: string;
    orderId: string | null;
    folio: number | null;
    reason: string | null;
    whenText: string;
    byText: string;
  }[];
  sales: { orderId: string; folio: number | null; whenText: string; totalText: string }[];
};

/** Ficha del cliente: datos, constancia, sellos, edición, ajuste, historial del libro y compras. */
export default function CustomerDetail(v: CustomerDetailView) {
  const t = useTranslations("clientes");
  const c = v.customer;
  const stamps = Math.max(0, c.stamps);
  const ready = c.stampsRequired > 0 && stamps >= c.stampsRequired;
  const folio = (orderId: string | null, n: number | null) => {
    if (n === null || orderId === null) return t("detail.noFolio");
    const text = t("detail.folioValue", { folio: n });
    return v.linkableOrderIds.includes(orderId) ? (
      <Link href={`/caja/venta/${orderId}`} className="inline-flex min-h-11 items-center underline">
        {text}
      </Link>
    ) : (
      text
    );
  };
  const th = "py-2 pr-3 font-medium";

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <dl className={`${card} grid grid-cols-1 gap-3 sm:grid-cols-2`}>
        <div className="flex flex-col">
          <dt className="text-sm text-ink-2">{t("detail.phone")}</dt>
          <dd className="tnum text-lg font-semibold break-words">{c.phoneText}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-sm text-ink-2">{t("detail.stamps")}</dt>
          <dd className="flex flex-wrap items-center gap-2">
            <span className="tnum text-lg font-semibold">
              {t("detail.stampsValue", { stamps, required: c.stampsRequired })}
            </span>
            {ready && <span className={badge}>{t("detail.rewardReady")}</span>}
            {c.isStaff && <span className={badge}>{t("staff")}</span>}
          </dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-sm text-ink-2">{t("detail.consent")}</dt>
          <dd>{t("detail.consentValue", { date: c.consentText, version: c.consentNoticeVersion ?? "—" })}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-sm text-ink-2">{t("detail.created")}</dt>
          <dd>{c.createdText}</dd>
        </div>
        <div className="flex flex-col">
          <dt className="text-sm text-ink-2">{t("detail.lastVisit")}</dt>
          <dd>{c.lastVisitText}</dd>
        </div>
      </dl>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <CustomerEditForm orgId={v.orgId} customerId={c.id} displayName={c.displayName} isStaff={c.isStaff} />
        {v.canAdjust ? (
          <AdminStampsForm orgId={v.orgId} customerId={c.id} />
        ) : (
          <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
            <h2 className="text-xl font-semibold">{t("adjust.title")}</h2>
            <p role="status" className="text-sm text-ink-2">
              {t("adjust.noPermission")}
            </p>
          </section>
        )}
      </div>

      <section aria-labelledby="cd-ledger" className="flex min-w-0 flex-col gap-2">
        <h2 id="cd-ledger" className="text-xl font-semibold">
          {t("detail.ledgerTitle")}
        </h2>
        {v.ledger.length === 0 ? (
          <p className="text-base text-ink-2">{t("detail.ledgerEmpty")}</p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line text-ink-2">
                  <th scope="col" className={th}>{t("detail.when")}</th>
                  <th scope="col" className={th}>{t("detail.kind")}</th>
                  <th scope="col" className={`${th} text-right`}>{t("detail.delta")}</th>
                  <th scope="col" className={th}>{t("detail.folio")}</th>
                  <th scope="col" className={th}>{t("detail.reason")}</th>
                  <th scope="col" className={th}>{t("detail.by")}</th>
                </tr>
              </thead>
              <tbody>
                {v.ledger.map((l) => (
                  <tr key={l.id} className="border-b border-line align-top">
                    <td className="py-2 pr-3 whitespace-nowrap">{l.whenText}</td>
                    <td className="py-2 pr-3">{t(`kinds.${ledgerKindKey(l.kind)}`)}</td>
                    <td className="tnum py-2 pr-3 text-right font-semibold">{l.deltaText}</td>
                    <td className="py-0 pr-3">{folio(l.orderId, l.folio)}</td>
                    <td className="py-2 pr-3 break-words">{l.reason ?? ""}</td>
                    <td className="py-2 break-words">{l.byText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="cd-sales" className="flex min-w-0 flex-col gap-2">
        <h2 id="cd-sales" className="text-xl font-semibold">
          {t("detail.salesTitle")}
        </h2>
        {v.sales.length === 0 ? (
          <p className="text-base text-ink-2">{t("detail.salesEmpty")}</p>
        ) : (
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-line text-ink-2">
                  <th scope="col" className={th}>{t("detail.when")}</th>
                  <th scope="col" className={th}>{t("detail.folio")}</th>
                  <th scope="col" className={`${th} text-right`}>{t("detail.total")}</th>
                </tr>
              </thead>
              <tbody>
                {v.sales.map((s) => (
                  <tr key={s.orderId} className="border-b border-line">
                    <td className="py-2 pr-3 whitespace-nowrap">{s.whenText}</td>
                    <td className="py-0 pr-3">{folio(s.orderId, s.folio)}</td>
                    <td className="tnum py-2 pr-3 text-right">{s.totalText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
