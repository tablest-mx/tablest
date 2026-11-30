import { getTranslations } from "next-intl/server";
import { PageSkeleton } from "@/components/motion/Skeleton";

/** Esqueleto mientras carga la pantalla (el marco de administración y las pestañas se quedan en su lugar). */
export default async function Loading() {
  const t = await getTranslations("common");
  return <PageSkeleton label={t("loading")} cards={0} rows={5} />;
}
