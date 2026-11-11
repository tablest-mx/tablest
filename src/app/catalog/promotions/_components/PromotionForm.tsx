"use client";

import { useLocale, useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import {
  dayName,
  ISO_DAYS,
  promotionFormToInput,
  type PromotionForm as FormState,
  type PromotionFormError,
} from "@/lib/catalog/promo-form";
import { filterProducts } from "@/lib/catalog/product-ui";
import {
  createPromotionAction,
  setPromotionTargetsAction,
  updatePromotionAction,
} from "../../actions";
import { btn, errorText, field } from "../../products/_components/ui";
import type { ProductChoice } from "../_lib/choices";

export type TargetRow = { productId: string; sectionId: string | null };

const LIMIT = 8;

/** Crea (sin `promotionId`) o edita una promoción con sus productos objetivo. */
export default function PromotionForm({
  orgId,
  promotionId,
  initial,
  initialTargets,
  products,
}: {
  orgId: string;
  promotionId?: string;
  initial: FormState;
  initialTargets: TargetRow[];
  products: ProductChoice[];
}) {
  const t = useTranslations("catalog.promotions.form");
  const tErr = useTranslations("catalog.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const router = useRouter();
  const org = useSearchParams().get("org");
  const [v, setV] = useState<FormState>(initial);
  const [targets, setTargets] = useState<TargetRow[]>(initialTargets);
  const [query, setQuery] = useState("");
  const [errors, setErrors] = useState<PromotionFormError[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const byId = new Map(products.map((p) => [p.id, p]));
  const touch = () => {
    setSaved(false);
    setErrors([]);
  };
  const set = <K extends keyof FormState>(k: K, value: FormState[K]) => {
    touch();
    setV((p) => ({ ...p, [k]: value }));
  };
  const text = (k: keyof FormState) => (e: { target: { value: string } }) => set(k, e.target.value as never);
  const has = (code: PromotionFormError) => errors.includes(code);
  const msg = (code: PromotionFormError) =>
    has(code) && (
      <p id={`promo-err-${code}`} role="alert" className={errorText}>
        {t(`errors.${code}`)}
      </p>
    );

  const dupTarget = targets.some(
    (a, i) => targets.findIndex((b) => b.productId === a.productId && b.sectionId === a.sectionId) !== i,
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setSaved(false);
    setError(null);
    const { input, errors: found } = promotionFormToInput(v);
    if (found.length > 0) {
      setErrors(found);
      return;
    }
    if (dupTarget) {
      setError(tErr("conflict"));
      return;
    }
    setErrors([]);
    startTransition(async () => {
      if (!promotionId) {
        const res = await createPromotionAction(input, targets, orgId);
        if (!res.ok) {
          setError(tErr(catalogErrorKey(res.error)));
          return;
        }
        const created = res.data as { id: string };
        router.push(`/catalog/promotions/${created.id}${org ? `?org=${encodeURIComponent(org)}` : ""}`);
        return;
      }
      const upd = await updatePromotionAction(promotionId, input, orgId);
      if (!upd.ok) {
        setError(tErr(catalogErrorKey(upd.error)));
        return;
      }
      const tg = await setPromotionTargetsAction(promotionId, targets, orgId);
      if (!tg.ok) {
        setError(tErr(catalogErrorKey(tg.error)));
        return;
      }
      setSaved(true);
      router.refresh();
    });
  };

  const addTarget = (productId: string) => {
    touch();
    if (!targets.some((x) => x.productId === productId && x.sectionId === null)) {
      setTargets((p) => [...p, { productId, sectionId: null }]);
    }
  };

  const matches = filterProducts(products, query).slice(0, LIMIT);

  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <label htmlFor="pr-name" className="flex flex-col gap-1 text-sm">
        {t("name")}
        <input
          id="pr-name"
          className={field}
          value={v.name}
          maxLength={120}
          required
          aria-invalid={has("name")}
          aria-describedby={has("name") ? "promo-err-name" : undefined}
          onChange={text("name")}
        />
      </label>
      {msg("name")}

      <label htmlFor="pr-kind" className="flex flex-col gap-1 text-sm">
        {t("kind")}
        <select id="pr-kind" className={field} value={v.kind} onChange={text("kind")}>
          <option value="x_for_y">{t("kinds.x_for_y")}</option>
          <option value="n_for_price">{t("kinds.n_for_price")}</option>
        </select>
      </label>
      {promotionId && <p className="text-xs opacity-70">{t("kindChangeHint")}</p>}

      {v.kind === "x_for_y" ? (
        <div className="flex flex-wrap gap-3">
          <label htmlFor="pr-buy" className="flex w-40 flex-col gap-1 text-sm">
            {t("buyQty")}
            <input id="pr-buy" className={field} inputMode="numeric" value={v.buyQty} aria-invalid={has("kind_fields")} onChange={text("buyQty")} />
          </label>
          <label htmlFor="pr-pay" className="flex w-40 flex-col gap-1 text-sm">
            {t("payQty")}
            <input id="pr-pay" className={field} inputMode="numeric" value={v.payQty} aria-invalid={has("kind_fields")} onChange={text("payQty")} />
          </label>
        </div>
      ) : (
        <div className="flex flex-wrap gap-3">
          <label htmlFor="pr-qty" className="flex w-40 flex-col gap-1 text-sm">
            {t("qty")}
            <input id="pr-qty" className={field} inputMode="numeric" value={v.qty} aria-invalid={has("kind_fields")} onChange={text("qty")} />
          </label>
          <label htmlFor="pr-price" className="flex w-40 flex-col gap-1 text-sm">
            {t("price")}
            <input id="pr-price" className={field} inputMode="decimal" value={v.price} aria-invalid={has("kind_fields")} onChange={text("price")} />
          </label>
        </div>
      )}
      <p className="text-xs opacity-70">{t(v.kind === "x_for_y" ? "xHint" : "nHint")}</p>
      {msg("kind_fields")}
      {msg("kind")}

      <fieldset className="flex flex-col gap-2" aria-describedby={has("days") ? "promo-err-days" : undefined}>
        <legend className="text-sm font-medium">{t("days")}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {ISO_DAYS.map((d, i) => (
            <label key={d} htmlFor={`pr-day-${d}`} className="flex items-center gap-2 text-sm">
              <input
                id={`pr-day-${d}`}
                type="checkbox"
                className="h-5 w-5"
                checked={v.days[i] === true}
                onChange={(e) => set("days", v.days.map((x, j) => (j === i ? e.target.checked : x)))}
              />
              <span title={dayName(d, locale, "long")}>{dayName(d, locale, "short")}</span>
            </label>
          ))}
        </div>
        <div className="flex gap-2">
          <button type="button" className={btn} onClick={() => set("days", ISO_DAYS.map(() => true))}>
            {t("allDays")}
          </button>
          <button type="button" className={btn} onClick={() => set("days", ISO_DAYS.map(() => false))}>
            {t("noDays")}
          </button>
        </div>
        <p className="text-xs opacity-70">{t("daysHint")}</p>
      </fieldset>
      {msg("days")}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("time")}</legend>
        <div className="flex flex-wrap gap-3">
          <label htmlFor="pr-tfrom" className="flex w-40 flex-col gap-1 text-sm">
            {t("timeFrom")}
            <input id="pr-tfrom" type="time" max="23:59" className={field} value={v.timeFrom} aria-invalid={has("time_window")} onChange={text("timeFrom")} />
          </label>
          <label htmlFor="pr-tto" className="flex w-40 flex-col gap-1 text-sm">
            {t("timeTo")}
            <input id="pr-tto" type="time" max="23:59" className={field} value={v.timeTo} aria-invalid={has("time_window")} onChange={text("timeTo")} />
          </label>
        </div>
        <p className="text-xs opacity-70">{t("timeHint")}</p>
      </fieldset>
      {msg("time_window")}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t("dates")}</legend>
        <div className="flex flex-wrap gap-3">
          <label htmlFor="pr-vfrom" className="flex w-44 flex-col gap-1 text-sm">
            {t("validFrom")}
            <input id="pr-vfrom" type="date" className={field} value={v.validFrom} aria-invalid={has("validity")} onChange={text("validFrom")} />
          </label>
          <label htmlFor="pr-vto" className="flex w-44 flex-col gap-1 text-sm">
            {t("validTo")}
            <input id="pr-vto" type="date" className={field} value={v.validTo} aria-invalid={has("validity")} onChange={text("validTo")} />
          </label>
        </div>
        <p className="text-xs opacity-70">{t("datesHint")}</p>
      </fieldset>
      {msg("validity")}

      <div className="flex flex-wrap items-end gap-4">
        <label htmlFor="pr-priority" className="flex w-40 flex-col gap-1 text-sm">
          {t("priority")}
          <input id="pr-priority" className={field} inputMode="numeric" value={v.priority} aria-invalid={has("priority")} onChange={text("priority")} />
        </label>
        <label htmlFor="pr-comb" className="flex items-center gap-2 pb-2 text-sm">
          <input id="pr-comb" type="checkbox" className="h-5 w-5" checked={v.combinable} onChange={(e) => set("combinable", e.target.checked)} />
          {t("combinable")}
        </label>
      </div>
      <p className="text-xs opacity-70">{t("priorityHint")}</p>
      {msg("priority")}

      <section aria-labelledby="pr-targets" className="flex flex-col gap-3">
        <h3 id="pr-targets" className="font-semibold">
          {t("targets.title")}
        </h3>
        <p className="text-xs opacity-70">{t("targets.hint")}</p>
        <label htmlFor="pr-search" className="flex flex-col gap-1 text-sm">
          {t("targets.search")}
          <input id="pr-search" type="search" className={field} value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {products.length === 0 ? (
          <p className="text-sm opacity-80">{t("targets.noProducts")}</p>
        ) : matches.length === 0 ? (
          <p className="text-sm opacity-80">{t("targets.noResults")}</p>
        ) : (
          <ul className="flex flex-wrap gap-2" aria-label={t("targets.results")}>
            {matches.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className={btn}
                  aria-label={t("targets.addLabel", { name: p.name })}
                  disabled={targets.some((x) => x.productId === p.id && x.sectionId === null)}
                  onClick={() => addTarget(p.id)}
                >
                  + {p.name}
                </button>
              </li>
            ))}
          </ul>
        )}

        {targets.length === 0 ? (
          <p className="text-sm opacity-80">{t("targets.none")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {targets.map((row, i) => {
              const product = byId.get(row.productId);
              const name = product?.name ?? "?";
              return (
                <li key={`${row.productId}-${row.sectionId ?? ""}-${i}`} className="flex flex-wrap items-end gap-3 rounded-md border border-foreground/30 p-3">
                  <span className="min-w-0 flex-1 basis-40 break-words font-medium">{name}</span>
                  <label htmlFor={`pr-sec-${i}`} className="flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm">
                    {t("targets.section", { name })}
                    <select
                      id={`pr-sec-${i}`}
                      className={field}
                      value={row.sectionId ?? ""}
                      disabled={!product || product.sections.length === 0}
                      onChange={(e) => {
                        touch();
                        setTargets((p) => p.map((x, j) => (j === i ? { ...x, sectionId: e.target.value || null } : x)));
                      }}
                    >
                      <option value="">{t("targets.anySection")}</option>
                      {product?.sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.groupName ? `${s.groupName} · ${s.name}` : s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={btn}
                    aria-label={t("targets.removeLabel", { name })}
                    onClick={() => {
                      touch();
                      setTargets((p) => p.filter((_, j) => j !== i));
                    }}
                  >
                    {t("targets.remove")}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {dupTarget && (
          <p role="alert" className={errorText}>
            {t("targets.duplicate")}
          </p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className={btn}>
          {pending ? t(promotionId ? "saving" : "creating") : t(promotionId ? "save" : "create")}
        </button>
        {saved && (
          <span role="status" className="text-sm">
            {t("saved")}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </form>
  );
}
