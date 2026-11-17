import type { SupabaseClient } from "@supabase/supabase-js";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { catalogSetupSteps, setupComplete } from "@/lib/catalog/setup-steps";
import OrgHeader from "./_components/OrgHeader";
import { loadCatalogPage } from "./_lib/page-context";

async function count(db: SupabaseClient, table: string, orgId: string) {
  const { count: n } = await db
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("active", true);
  return n ?? 0;
}

/** Inicio del catálogo: pasos guiados con su estado (hecho/pendiente) según lo que ya existe. */
export default async function CatalogHomePage({ searchParams }: PageProps<"/catalog">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  if (!ctx) {
    return (
      <>
        <OrgHeader orgs={orgs} org={org} path="/catalog" />
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const [categories, groups, products, promotions] = await Promise.all(
    ["categories", "modifier_groups", "products", "promotions"].map((tb) => count(ctx.db, tb, ctx.orgId)),
  );
  const steps = catalogSetupSteps({ categories, groups, products, promotions });
  const q = `?org=${org.id}`;

  return (
    <>
      <OrgHeader orgs={orgs} org={org} path="/catalog" />
      <p className="text-sm opacity-80">{t("home.intro")}</p>
      {setupComplete(steps) && (
        <section className="rounded-md border border-line p-4">
          <h2 className="font-semibold">{t("home.readyTitle")}</h2>
          <p className="text-sm">{t("home.readyBody")}</p>
        </section>
      )}
      <section aria-labelledby="steps-title" className="flex flex-col gap-3">
        <h2 id="steps-title" className="text-xl font-semibold">
          {t("home.stepsTitle")}
        </h2>
        <ol className="flex flex-col gap-3">
          {steps.map((s) => (
            <li
              key={s.key}
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-line p-4"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {t(`home.steps.${s.key}.title`)}
                  {s.optional && <span className="ml-2 text-xs opacity-70">({t("home.optional")})</span>}
                </p>
                <p className="text-sm opacity-80">{t(`home.steps.${s.key}.hint`)}</p>
              </div>
              <span className={`text-sm ${s.done ? "font-semibold" : "opacity-70"}`}>
                {s.done ? `✓ ${t("home.done")}` : t("home.pending")}
              </span>
              {s.ready ? (
                <Link
                  href={`${s.href}${q}`}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm underline"
                >
                  {t("home.open")}
                </Link>
              ) : (
                <span aria-disabled="true" className="text-xs opacity-60">
                  {t("nav.soon")}
                </span>
              )}
            </li>
          ))}
        </ol>
      </section>
      <section className="text-sm">
        <h2 className="font-semibold">{t("home.taxesTitle")}</h2>
        <p className="opacity-80">{t("home.taxesHint")}</p>
        <Link href={`/catalog/taxes${q}`} className="inline-flex min-h-11 items-center underline">
          {t("nav.taxes")}
        </Link>
      </section>
    </>
  );
}
