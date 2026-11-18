import { APP_NAME } from "@/config/app";
import { printTextProblem } from "@/lib/print/config";

// Nombre comercial del restaurante (Personalización). Puro, sin imports de servidor: lo usan el
// servicio, las pantallas y las pruebas. Misma regla que el encabezado del ticket y que los checks
// de `business_profile` (0046): 1..60 caracteres ya recortado, sin caracteres de control, de ancho
// cero ni de dirección de texto.

export const MAX_BUSINESS_NAME = 60;

/** Caracteres que nunca se muestran ni se imprimen en el nombre (mismos que 0038/0039/0046). */
const FORBIDDEN_CHARS = /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/gu;

/** Nombre comercial recortado y válido, o null si no es texto, queda vacío, no cabe o trae caracteres prohibidos. */
export function normalizeBusinessName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.trim();
  if (name.length === 0) return null;
  return printTextProblem(name, MAX_BUSINESS_NAME) === null ? name : null;
}

/**
 * Nombre a mostrar cuando el negocio no tiene nombre comercial: el nombre del negocio sin
 * caracteres prohibidos y recortado a 60 caracteres (puntos de código).
 */
export function fallbackBusinessName(orgName: string): string {
  return [...orgName.replace(FORBIDDEN_CHARS, "").trim()].slice(0, MAX_BUSINESS_NAME).join("").trim();
}

/** Título de la pestaña: el nombre del restaurante si hay sesión de negocio; si no, el de la plataforma. */
export function pageTitle(businessName: string | null | undefined): string {
  const name = typeof businessName === "string" ? businessName.trim() : "";
  return name !== "" ? name : APP_NAME;
}
