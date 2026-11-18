import type { SupabaseClient } from "@supabase/supabase-js";
import { fail, mapRpcError, ok, type OrderResult } from "@/lib/orders/errors";

// Configuración de impresión por negocio (Impresión, Tarea 1). Sin imports de servidor: la usan
// las vistas de ticket, la pantalla de ajustes, las acciones y las pruebas. La escritura llama
// SOLO a `set_print_config` (dueño o gerente activo; la base lo exige); la lectura depende del RLS
// (cualquier miembro activo del negocio).

export type PrintCtx = { db: SupabaseClient; orgId: string };

export type PrintWidth = 58 | 80;
export type PrintConfig = { widthMm: PrintWidth; header: string; footer: string };

export const PRINT_WIDTHS: readonly PrintWidth[] = [58, 80];
export const DEFAULT_PRINT_WIDTH: PrintWidth = 80;
export const MAX_PRINT_HEADER = 60;
export const MAX_PRINT_FOOTER = 120;

/**
 * Caracteres que no pueden ir en encabezado ni pie (igual que los checks de 0039 y que los
 * nombres de equipo de 0038): de control (incluido el salto de línea), de ancho cero, marcas e
 * incrustación/aislamiento de dirección de texto.
 */
const FORBIDDEN_CHARS = /[\u0000-\u001F\u007F​-‏‪-‮⁦-⁩]/u;

/** Largo en caracteres (puntos de código), como `char_length` de Postgres. */
const charLength = (s: string) => [...s].length;

/** Por qué un texto del ticket no vale: no cabe, o trae caracteres prohibidos. */
export type PrintTextProblem = "too_long" | "bad_chars";

/** Problema de un texto del ticket (juzgado ya recortado, como lo guarda el servidor); null si vale. */
export function printTextProblem(raw: string, max: number): PrintTextProblem | null {
  const text = raw.trim();
  if (FORBIDDEN_CHARS.test(text)) return "bad_chars";
  return charLength(text) > max ? "too_long" : null;
}

/** Largo en caracteres de un texto del ticket, ya recortado (lo que cuenta el límite). */
export const printTextLength = (raw: string) => charLength(raw.trim());

/** Recorta y valida un texto del ticket; null si no es texto, no cabe o trae caracteres prohibidos. */
function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== "string") return null;
  return printTextProblem(raw, max) === null ? raw.trim() : null;
}

/** Entrada del formulario a configuración limpia, o null si algo no vale (la base lo vuelve a exigir). */
export function parsePrintConfig(input: unknown): PrintConfig | null {
  if (typeof input !== "object" || input === null) return null;
  const { widthMm, header, footer } = input as Record<string, unknown>;
  if (widthMm !== 58 && widthMm !== 80) return null;
  const h = cleanText(header, MAX_PRINT_HEADER);
  const f = cleanText(footer, MAX_PRINT_FOOTER);
  if (h === null || f === null) return null;
  return { widthMm, header: h, footer: f };
}

/** Primeros `max` caracteres (puntos de código) de un texto ya recortado. */
const clip = (s: string, max: number) => [...s.trim()].slice(0, max).join("").trim();

function logFailure(where: string, error: { code?: string; message?: string }) {
  const key = mapRpcError(error);
  if (key === "failed") console.error("impresion: error de base", where, error.code || "sin codigo");
  return fail(key);
}

/**
 * Configuración del negocio. Sin fila: 80 mm, encabezado = nombre del negocio (recortado a 60,
 * sin caracteres prohibidos) y pie vacío. Si el negocio no es visible para la sesión (otro
 * negocio, sin sesión o membresía inactiva): `forbidden`.
 */
export async function getPrintConfig(ctx: PrintCtx): Promise<OrderResult<PrintConfig>> {
  const state = await getPrintConfigState(ctx);
  return state.ok ? ok(state.data.config) : state;
}

/**
 * Igual que `getPrintConfig`, y dice si el negocio ya tiene configuración guardada (`stored`). Sin
 * fila, el encabezado que se devuelve es solo el predeterminado (el nombre del negocio): quien arma
 * el ticket puede preferir entonces el nombre comercial.
 */
export async function getPrintConfigState(
  ctx: PrintCtx,
): Promise<OrderResult<{ config: PrintConfig; stored: boolean }>> {
  const settings = await ctx.db
    .from("print_settings")
    .select("width_mm, header, footer")
    .eq("org_id", ctx.orgId)
    .maybeSingle<{ width_mm: number; header: string; footer: string }>();
  if (settings.error) return logFailure("print_settings", settings.error);

  const org = await ctx.db
    .from("orgs")
    .select("name")
    .eq("id", ctx.orgId)
    .maybeSingle<{ name: string }>();
  if (org.error) return logFailure("orgs", org.error);
  if (!org.data) return fail("forbidden");

  const row = settings.data;
  if (row) {
    return ok({
      config: { widthMm: row.width_mm === 58 ? 58 : 80, header: row.header, footer: row.footer },
      stored: true,
    });
  }
  const name = clip(org.data.name.replace(new RegExp(FORBIDDEN_CHARS, "gu"), ""), MAX_PRINT_HEADER);
  return ok({ config: { widthMm: DEFAULT_PRINT_WIDTH, header: name, footer: "" }, stored: false });
}

/**
 * Guarda la configuración (recortada). Entrada mal formada: `invalid` sin llegar a la base.
 * Solo dueño o gerente activo; los demás reciben `forbidden` de la base.
 */
export async function savePrintConfig(
  ctx: PrintCtx,
  input: unknown,
): Promise<OrderResult<PrintConfig>> {
  const cfg = parsePrintConfig(input);
  if (!cfg) return fail("invalid");
  const { data, error } = await ctx.db.rpc("set_print_config", {
    p_org: ctx.orgId,
    p_width_mm: cfg.widthMm,
    p_header: cfg.header,
    p_footer: cfg.footer,
  });
  if (error) return logFailure("set_print_config", error);
  const saved = data as { width_mm?: unknown; header?: unknown; footer?: unknown } | null;
  if (!saved || (saved.width_mm !== 58 && saved.width_mm !== 80)) return fail("failed");
  return ok({
    widthMm: saved.width_mm,
    header: String(saved.header ?? ""),
    footer: String(saved.footer ?? ""),
  });
}
