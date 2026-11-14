"use server";

import { isUuid } from "@/lib/catalog/service-core";
import { fail, type OrderResult } from "@/lib/orders/errors";
import { requireTipCtx } from "@/lib/orders/tip-context";
import {
  MAX_TIP_AREAS,
  setMemberTipArea,
  setTipConfig,
  tipConfigError,
  type TipAreaInput,
  type TipConfig,
  type TipMode,
} from "@/lib/orders/tips";

/**
 * Acciones de la configuración de propinas. Puntos de entrada PÚBLICOS: la entrada no es de
 * fiar y se valida aquí antes de pedir el contexto (la base la valida de nuevo). Ninguna recibe
 * `orgId` (el negocio sale de la sesión) ni revalida rutas: la pantalla se queda con lo que la
 * acción devuelve.
 */

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

function parseAreas(v: unknown): TipAreaInput[] | null {
  if (!Array.isArray(v) || v.length > MAX_TIP_AREAS) return null;
  const out: TipAreaInput[] = [];
  for (const raw of v) {
    const a = obj(raw);
    if (a.id !== null && !isUuid(a.id)) return null;
    if (typeof a.name !== "string" || a.name.length > 200) return null;
    if (
      typeof a.shareBps !== "number" ||
      !Number.isInteger(a.shareBps) ||
      a.shareBps < 0 ||
      a.shareBps > 10000
    ) {
      return null;
    }
    if (typeof a.active !== "boolean") return null;
    out.push({
      id: a.id as string | null,
      name: a.name,
      shareBps: a.shareBps,
      active: a.active,
    });
  }
  return out;
}

export async function setTipConfigAction(
  input: unknown,
): Promise<OrderResult<TipConfig>> {
  try {
    const i = obj(input);
    const mode: TipMode | null =
      i.mode === "business" || i.mode === "staff" ? i.mode : null;
    const areas = parseAreas(i.areas);
    if (!mode || !areas || tipConfigError(mode, areas) !== null)
      return fail("invalid");
    const ctx = await requireTipCtx();
    if (!ctx.ok) return ctx;
    return await setTipConfig(ctx.data, mode, areas);
  } catch (e) {
    console.error(
      "setTipConfigAction falló",
      e instanceof Error ? e.message : "error",
    );
    return fail("failed");
  }
}

export async function setMemberTipAreaAction(
  input: unknown,
): Promise<OrderResult<{ membership_id: string; tip_area_id: string | null }>> {
  try {
    const i = obj(input);
    if (!isUuid(i.membershipId)) return fail("invalid");
    if (i.areaId !== null && !isUuid(i.areaId)) return fail("invalid");
    const ctx = await requireTipCtx();
    if (!ctx.ok) return ctx;
    return await setMemberTipArea(
      ctx.data,
      i.membershipId,
      i.areaId as string | null,
    );
  } catch (e) {
    console.error(
      "setMemberTipAreaAction falló",
      e instanceof Error ? e.message : "error",
    );
    return fail("failed");
  }
}
