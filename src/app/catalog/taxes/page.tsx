import { getTranslations } from "next-intl/server";
import { listTaxes } from "@/lib/catalog/service-core";
import OrgHeader from "../_components/OrgHeader";
import TaxesManager from "../_components/TaxesManager";
import { loadCatalogPage } from "../_lib/page-context";

/** Impuestos del negocio: lista y edición (tasa en %, guardada en puntos base). */
export default async function TaxesPage({ searchParams }: PageProps<"/catalog/taxes">) {
  const t = await getTranslations("catalog");
  const { orgs, org, ctx } = await loadCatalogPage(searchParams);
  if (!org) return <p>{t("noBusiness")}</p>;
  const header = <OrgHeader orgs={orgs} org={org} path="/catalog/taxes" />;
  if (!ctx) {
    return (
      <>
        {header}
        <p role="alert">{t("noAccess")}</p>
      </>
    );
  }
  const res = await listTaxes(ctx);
  return (
    <>
      {header}
      <h2 className="text-xl font-semibold">{t("taxes.title")}</h2>
      <p className="text-sm text-ink-2">{t("taxes.hint")}</p>
      {res.ok ? (
        <TaxesManager
          key={org.id}
          orgId={org.id}
          taxes={res.data.map((x) => ({ id: x.id, name: x.name, rateBps: x.rate_bps, kind: x.kind }))}
        />
      ) : (
        <p role="alert">{t(`errors.${res.error}`)}</p>
      )}
    </>
  );
}
