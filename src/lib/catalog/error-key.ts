/** Las seis llaves de error del catálogo que tienen texto en `catalog.errors`. */
export const CATALOG_ERROR_KEYS = ["unauthenticated", "forbidden", "invalid", "not_found", "conflict", "failed"] as const;
export type CatalogErrorKey = (typeof CATALOG_ERROR_KEYS)[number];

/** Llave de mensaje para un error cualquiera: lo desconocido cae en "failed" en vez de romper la traducción. */
export function catalogErrorKey(key: unknown): CatalogErrorKey {
  return CATALOG_ERROR_KEYS.find((k) => k === key) ?? "failed";
}
