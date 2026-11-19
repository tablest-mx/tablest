import { requireReportsCtx } from "@/lib/reports/context";
import { handleExportRequest } from "@/lib/reports/export";

// Descarga CSV de los reportes de ventas. Toda la lógica vive en `lib/reports/export` (se prueba
// sin servidor); aquí solo se conecta la sesión real. Nunca se guarda en caché.
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleExportRequest(new URL(request.url), requireReportsCtx);
}
