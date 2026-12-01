"use server";

import { revalidatePath } from "next/cache";
import { isUuid } from "@/lib/catalog/service-core";
import { requireCustomersCtx, type CustomersCtx } from "@/lib/customers/admin-context";
import { reconcile, saveProgram, updateCustomer } from "@/lib/customers/admin-service";
import type { CustomerResult } from "@/lib/customers/errors";
import { parseProgramInput, type ProgramConfig } from "@/lib/customers/program";
import { adjustStamps } from "@/lib/customers/service";
import { displayNameOf, reasonOf, stampDeltaOf } from "@/lib/customers/validate";

/**
 * Acciones de servidor de administración de clientes. Puntos de entrada PÚBLICOS: todo argumento
 * es no confiable. La forma se valida aquí ANTES de pedir el contexto (la base valida de nuevo);
 * `requireCustomersCtx` exige `customer.manage` y una cuenta con correo. `orgId` solo elige entre
 * los negocios propios y nunca da acceso a uno ajeno. Devuelven llaves de error cerradas.
 */

const INVALID = { ok: false, error: "invalid" } as const;

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

async function run<T>(
  label: string,
  orgId: unknown,
  fn: (ctx: CustomersCtx) => Promise<CustomerResult<T>>,
): Promise<CustomerResult<T>> {
  try {
    if (orgId !== undefined && orgId !== null && typeof orgId !== "string") return INVALID;
    const ctx = await requireCustomersCtx(orgId ?? null);
    if (!ctx.ok) return ctx;
    const result = await fn(ctx.data);
    if (result.ok) revalidatePath("/clientes", "layout");
    return result;
  } catch (e) {
    console.error(`${label} falló`, e instanceof Error ? e.message : "error");
    return { ok: false, error: "failed" };
  }
}

export async function saveProgramAction(orgId: unknown, raw: unknown): Promise<CustomerResult<ProgramConfig>> {
  const config = parseProgramInput(raw);
  if (!config) return INVALID;
  return run("saveProgramAction", orgId, (ctx) => saveProgram(ctx, config));
}

export async function updateCustomerAction(orgId: unknown, raw: unknown): Promise<CustomerResult<null>> {
  const b = obj(raw);
  const name = displayNameOf(b.displayName);
  if (!isUuid(b.id) || name === undefined || typeof b.isStaff !== "boolean") return INVALID;
  const id = b.id;
  const isStaff = b.isStaff;
  return run("updateCustomerAction", orgId, (ctx) => updateCustomer(ctx, id, { displayName: name, isStaff }));
}

export async function adjustCustomerStampsAction(
  orgId: unknown,
  raw: unknown,
): Promise<CustomerResult<{ ledgerId: string; balance: number; stamps: number }>> {
  const b = obj(raw);
  const delta = stampDeltaOf(b.delta);
  const reason = reasonOf(b.reason);
  const auth = b.authorizationId ?? null;
  if (
    !isUuid(b.customerId) ||
    !isUuid(b.requestId) ||
    delta === null ||
    reason === null ||
    (auth !== null && !isUuid(auth))
  ) {
    return INVALID;
  }
  const customerId = b.customerId;
  const requestId = b.requestId;
  return run("adjustCustomerStampsAction", orgId, (ctx) =>
    adjustStamps(ctx, { customerId, delta, reason, requestId, authorizationId: auth }),
  );
}

export async function reconcileAction(orgId?: unknown): Promise<CustomerResult<{ earned: number; reversed: number }>> {
  return run("reconcileAction", orgId, (ctx) => reconcile(ctx));
}
