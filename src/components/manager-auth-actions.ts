"use server";

import {
  listAuthorizers,
  requestManagerAuthorization,
  type AuthorizationGrant,
  type Authorizer,
} from "@/lib/auth/authorize";

/**
 * Acciones del diálogo de autorización. El negocio y quién pide salen de la sesión
 * actual en el servidor; del navegador solo llegan a quién se eligió, el PIN tecleado
 * y para qué permiso, y nada de eso se da por bueno.
 */

/** Gerentes y dueños que pueden autorizar ese permiso en el negocio de la sesión. */
export async function listAuthorizersAction(permissionKey: string): Promise<Authorizer[]> {
  return listAuthorizers(permissionKey);
}

/**
 * Verifica el PIN. Si es correcto devuelve quién autorizó y un comprobante de un solo
 * uso: la acción sensible debe canjearlo en el servidor (`redeemManagerAuthorization`)
 * y tomar de ahí a quién guardar como autorizador, nunca de lo que diga el navegador.
 * Con `subjectId` el comprobante solo sirve para ese objetivo (una línea, una cuenta) y con
 * `subjectVersion`, solo mientras la cuenta siga en la versión que vio quien autoriza (la base
 * lo exige para cancelar una cuenta). `subjectReason` y `subjectAmountCents` son el motivo y el
 * importe que se le mostraron: la base los guarda y la operación que canjea el comprobante debe
 * traer exactamente los mismos. Un motivo que no es texto o pasa de 200 caracteres, o un
 * importe que no es un entero de 0 en adelante, responden `invalid`.
 */
export async function authorizeAction(
  membershipId: string,
  pin: string,
  permissionKey: string,
  subjectId?: string | null,
  subjectVersion?: number | null,
  subjectReason?: string | null,
  subjectAmountCents?: number | null,
): Promise<AuthorizationGrant> {
  return requestManagerAuthorization(
    membershipId,
    pin,
    permissionKey,
    subjectId,
    subjectVersion,
    subjectReason,
    subjectAmountCents,
  );
}
