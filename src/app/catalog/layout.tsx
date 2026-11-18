import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import DeviceIdleLock from "@/components/DeviceIdleLock";
import PlatformFooter from "@/components/PlatformFooter";
import { createServerClient } from "@/lib/supabase/server";
import CatalogNav from "./_components/CatalogNav";

/**
 * Marco de la sección Catálogo. Aquí solo se exige sesión; el negocio y `catalog.manage`
 * se comprueban en cada página (el layout no ve `?org=`) y, de verdad, en cada acción.
 */
export default async function CatalogLayout({ children }: LayoutProps<"/catalog">) {
  const t = await getTranslations("catalog");
  const supabase = await createServerClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/login");

  return (
    <>
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-6">
      <DeviceIdleLock />
      <h1 className="text-3xl font-semibold">{t("title")}</h1>
      <Suspense fallback={null}>
        <CatalogNav />
      </Suspense>
      {children}
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-sm underline">
        {t("back")}
      </Link>
    </main>
      <PlatformFooter />
    </>
  );
}
