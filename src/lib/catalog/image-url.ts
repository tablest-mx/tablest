import { publicEnv } from "@/lib/supabase/env";

const BUCKET = "catalog";
const PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$/;

/** Ruta relativa válida de una imagen del catálogo: `<org uuid>/<uuid>.webp`, en minúsculas. */
export const isCatalogImagePath = (v: unknown): v is string => typeof v === "string" && PATH.test(v);

/** URL pública de una imagen (sin secretos). Null si no hay ruta o no es una ruta válida. */
export function catalogImageUrl(path: string | null): string | null {
  if (!isCatalogImagePath(path)) return null;
  const { url } = publicEnv();
  return `${url.replace(/\/+$/, "")}/storage/v1/object/public/${BUCKET}/${path}`;
}
