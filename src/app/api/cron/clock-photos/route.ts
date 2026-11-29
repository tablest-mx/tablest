import { purgeClockPhotos } from "@/lib/clock/purge";
import { checkCronAuth } from "@/lib/cron/auth";
import { createAdminClient } from "@/lib/supabase/server";

/**
 * Tarea programada: borra las fotos del checador vencidas (mes en curso + 10 días, en la zona de
 * cada sucursal) y los archivos huérfanos del bucket. La llama Vercel Cron (`vercel.json`) con
 * `Authorization: Bearer <CRON_SECRET>`; sin `CRON_SECRET` responde 503 y con otro secreto 401.
 * El proxy no corre en `/api/cron/` (no hay sesión). Responde solo conteos, nunca rutas ni ids.
 */

// Hasta 2000 fotos por corrida, en lotes de 100: margen sobrado.
export const maxDuration = 60;

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function GET(request: Request) {
  const auth = checkCronAuth(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (auth === 503) return json({ ok: false, error: "not_configured" }, 503);
  if (auth === 401) return json({ ok: false, error: "unauthorized" }, 401);

  try {
    const r = await purgeClockPhotos(createAdminClient(), {});
    if (r.failures.length > 0) {
      console.error("cron fotos: fallos parciales", r.failures.map((f) => f.step).join(","));
    }
    return json(
      {
        ok: r.failures.length === 0,
        expired: r.expired,
        orphans: r.orphans,
        skipped: r.skipped,
        skippedRecentOrphans: r.skippedRecentOrphans,
        failures: r.failures.length,
      },
      r.failures.length === 0 ? 200 : 500,
    );
  } catch (e) {
    console.error("cron fotos: falló", e instanceof Error ? e.name : "error");
    return json({ ok: false, error: "failed" }, 500);
  }
}
