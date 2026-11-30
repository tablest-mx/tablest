import { getTranslations } from "next-intl/server";
import { errorText } from "@/components/ui/classes";
import { accessNoticeKey, type InventoryNotice } from "@/lib/inventory/access-state";

/**
 * Lo que una pantalla de /inventario muestra cuando no puede trabajar: sin permiso, sin sucursal
 * elegible (un estado vacío con instrucciones, no un error) o un fallo con llave cerrada. Cada
 * pantalla lo usa así:
 *
 *   const access = await loadInventoryAccess(await searchParams);
 *   if (access.state !== "ok") return <AccessNotice state={access} />;
 */
export default async function AccessNotice({ state }: { state: InventoryNotice }) {
  const t = await getTranslations("inventario");
  if (state.state === "noBranch") {
    return (
      <p role="status" className="rounded-lg border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-sm text-ink-2">
        {t(accessNoticeKey(state))}
      </p>
    );
  }
  return (
    <p role="alert" className={errorText}>
      {t(accessNoticeKey(state))}
    </p>
  );
}
