import { useLocale, useTranslations } from "next-intl";
import { formatCents } from "@/lib/catalog/money";
import { PAYMENT_METHODS, type ShiftCut } from "@/lib/reports/service";
import { instantLabel } from "@/lib/reports/view";

/**
 * Cortes de turno del periodo: por cada turno cerrado, esperado, contado y diferencia por forma de
 * pago (lo que congeló `close_shift`). La diferencia lleva signo en texto: +$20.00 sobra, −$20.00 falta.
 * Los renglones van apilados (etiqueta e importe), así que no hay tabla ancha que desborde a 320 px.
 */
export default function ShiftCuts({ shifts, timezone }: { shifts: ShiftCut[]; timezone: string }) {
  const t = useTranslations("reportes.shifts");
  const tm = useTranslations("reportes.methods");
  const locale = useLocale() === "en" ? "en" : "es";
  const money = (c: number) => formatCents(c, locale);
  const signed = (c: number) => (c > 0 ? `+${money(c)}` : money(c));

  return (
    <section aria-labelledby="rep-shifts" className="flex min-w-0 flex-col gap-3">
      <h2 id="rep-shifts" className="text-xl font-semibold">
        {t("title")}
      </h2>
      {shifts.length === 0 ? (
        <p className="text-base text-ink-2">{t("none")}</p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
          {shifts.map((s) => (
            <li key={s.shiftId} className="flex min-w-0 flex-col gap-3 rounded-xl bg-surface-2 p-4">
              <div className="flex min-w-0 flex-col gap-1">
                <p className="break-words text-base font-semibold">
                  {t("closedAt")} {instantLabel(s.closedAt, timezone, locale)}
                  {s.closedByName ? ` · ${t("by", { name: s.closedByName })}` : ""}
                </p>
                <p className="break-words text-sm text-ink-2">
                  {t("openedAt")} {instantLabel(s.openedAt, timezone, locale)}
                  {s.openedByName ? ` · ${t("by", { name: s.openedByName })}` : ""}
                </p>
                <p className="tnum break-words text-sm text-ink-2">
                  {t("sales", { count: s.salesCount })} · {t("refundsCount", { count: s.refundsCount })} ·{" "}
                  {t("opening")} {money(s.openingCashCents)}
                </p>
                {s.tipsCents !== 0 && (
                  <p className="tnum break-words text-sm text-ink-2">{t("tips", { amount: money(s.tipsCents) })}</p>
                )}
                {s.note && <p className="break-words text-sm text-ink-2">{t("note", { note: s.note })}</p>}
              </div>
              {PAYMENT_METHODS.map((m) => {
                const c = s.methods[m];
                return (
                  <div key={m} className="flex min-w-0 flex-col gap-1 border-t border-line pt-3 text-sm">
                    <h3 className="font-semibold">{tm(m)}</h3>
                    <dl className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 justify-between gap-3">
                      <dt className="text-ink-2">{t("expected")}</dt>
                      <dd className="tnum text-right">{money(c.expectedCents)}</dd>
                    </div>
                    <div className="flex min-w-0 justify-between gap-3">
                      <dt className="text-ink-2">{t("counted")}</dt>
                      <dd className="tnum text-right">
                        {c.countedCents === null ? t("uncounted") : money(c.countedCents)}
                      </dd>
                    </div>
                    <div className="flex min-w-0 justify-between gap-3">
                      <dt className="text-ink-2">{t("difference")}</dt>
                      <dd
                        className={`tnum text-right font-semibold ${
                          c.differenceCents !== null && c.differenceCents !== 0 ? "text-danger" : ""
                        }`}
                      >
                        {c.differenceCents === null ? "—" : signed(c.differenceCents)}
                      </dd>
                    </div>
                  </dl>
                  </div>
                );
              })}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
