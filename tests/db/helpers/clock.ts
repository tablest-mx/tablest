import type { Client as PgClient } from "pg";
import { randomUUID } from "node:crypto";
import { hashClockPin } from "@/lib/auth/pin";
import { adminClient, type OrgWithOwner } from "../helpers";
import { receipt } from "./orders";

/**
 * Utilidades de las pruebas del reloj checador (Bloque 4). Todo con el rol de servicio,
 * como lo hará el servidor: el checador no tiene sesión de empleado.
 */

type OrgBranch = Pick<OrgWithOwner, "orgId" | "branchId">;

export type PhotoStatus = "taken" | "none" | "declined" | "failed";

/** Ruta de la foto que exige `clock_punch` para `taken`. */
export const photoPathFor = (org: OrgBranch, requestId: string) =>
  `${org.orgId}/${org.branchId}/${requestId}.webp`;

/**
 * Da de alta (inserción directa) a una persona que checa con su PIN de checada. Por omisión
 * en la sucursal principal del negocio y sin cuenta. Devuelve su id.
 */
export async function seedStaff(
  org: OrgBranch,
  input: { name: string; pin: string; branchId?: string; membershipId?: string | null },
): Promise<string> {
  const { data, error } = await adminClient()
    .from("staff_members")
    .insert({
      org_id: org.orgId,
      branch_id: input.branchId ?? org.branchId,
      name: input.name,
      clock_pin_hash: await hashClockPin(org.orgId, input.pin),
      membership_id: input.membershipId ?? null,
    })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) throw new Error(`seedStaff: ${error?.message ?? "sin datos"}`);
  return data.id;
}

/**
 * `clock_punch` con el rol de servicio en la sucursal de `org` (pasar `{ orgId, branchId }`
 * para checar en otra). Sin foto por omisión. Devuelve la respuesta cruda de la API.
 */
export async function punch(
  org: OrgBranch,
  pin: string,
  requestId: string = randomUUID(),
  photo: { status: PhotoStatus; path: string | null } = { status: "none", path: null },
) {
  return adminClient().rpc("clock_punch", {
    p_org: org.orgId,
    p_branch: org.branchId,
    p_pin_hash: await hashClockPin(org.orgId, pin),
    p_request_id: requestId,
    p_photo_status: photo.status,
    p_photo_path: photo.path,
  });
}

/**
 * SOLO PARA PRUEBAS: cambia columnas inmutables (para todos, también el rol de servicio)
 * apagando el disparador de guardia dentro de UNA transacción, como `setItemsCreatedAt`.
 */
async function withGuardOff(pg: PgClient, table: string, trigger: string, sql: string, params: unknown[]) {
  await pg.query("begin");
  try {
    await pg.query(`alter table public.${table} disable trigger ${trigger}`);
    await pg.query(sql, params);
    await pg.query(`alter table public.${table} enable trigger ${trigger}`);
    await pg.query("commit");
  } catch (e) {
    await pg.query("rollback");
    throw e;
  }
}

/** Fija `occurred_at` de una checada (simula el paso del tiempo). */
export function setEntryOccurredAt(pg: PgClient, entryId: string, iso: string) {
  return withGuardOff(
    pg,
    "time_entries",
    "time_entries_guard",
    "update public.time_entries set occurred_at = $2::timestamptz where id = $1",
    [entryId, iso],
  );
}

/** Código del tipo de corrección que ata el comprobante (`subject_version`). */
export const CORRECTION_KIND_CODE = { in: 1, out: 2, void: 3 } as const;

/** Minuto Unix de una hora (importe atado al comprobante de corrección). */
export const unixMinute = (iso: string) => Math.floor(Date.parse(iso) / 60_000);

/**
 * Comprobante de gerente de `clock.correct` (sobre `receipt()`): lo firma el dueño de `org`
 * y lo pide `requester` (por omisión el propio dueño). Atado al sujeto, al tipo (versión),
 * al motivo y al minuto Unix de la hora (nulo para `void`).
 *
 * `subjectId` es la checada que se corrige (`p_entry`, al reemplazar o anular) o, al
 * agregar una checada (`p_entry` nulo), la persona (`p_staff`). Así un comprobante de una
 * checada no sirve para otra, ni uno de "agregar" para reemplazar.
 */
export function correctionReceipt(
  org: OrgWithOwner,
  subjectId: string,
  kind: "in" | "out" | "void",
  atIso: string | null,
  reason: string,
  requester: string = org.membershipId,
): Promise<string> {
  return receipt(
    org,
    "clock.correct",
    subjectId,
    CORRECTION_KIND_CODE[kind],
    reason,
    atIso === null ? null : unixMinute(atIso),
    requester,
  );
}

/** Envejece `minutes` minutos los fallos de PIN de checada de una sucursal. */
export function ageClockFailures(pg: PgClient, orgId: string, branchId: string, minutes: number) {
  return withGuardOff(
    pg,
    "clock_pin_failures",
    "clock_pin_failures_guard",
    `update public.clock_pin_failures
        set created_at = created_at - make_interval(mins => $3)
      where org_id = $1 and branch_id = $2`,
    [orgId, branchId, minutes],
  );
}
