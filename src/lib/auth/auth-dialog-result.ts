import type { AuthorizationGrant, AuthorizeFailure } from "./authorize";

export type AuthDialogOutcome =
  | { kind: "authorized"; authorization: { authorizedBy: string; authorizationId: string } }
  | { kind: "error"; reason: AuthorizeFailure }
  | { kind: "discard" };

/**
 * Qué hace el diálogo del gerente con la respuesta del servidor. `cancelled`: el diálogo se cerró o
 * se desmontó mientras se verificaba el PIN; entonces el resultado se descarta (no se llama a
 * `onAuthorized` ni se pinta un error). `result` null = la llamada lanzó.
 */
export function authDialogOutcome(cancelled: boolean, result: AuthorizationGrant | null): AuthDialogOutcome {
  if (cancelled) return { kind: "discard" };
  if (result === null) return { kind: "error", reason: "invalid" };
  if (result.ok) {
    return {
      kind: "authorized",
      authorization: { authorizedBy: result.authorizedBy, authorizationId: result.authorizationId },
    };
  }
  return { kind: "error", reason: result.reason };
}
