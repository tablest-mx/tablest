import { STAFF_EMAIL_DOMAIN } from "@/config/app";

interface AccountLike {
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
}

/**
 * ¿Es una cuenta interna de empleado (la que entra con PIN)? Igual que en la base
 * (`pin_attempt`, `list_pin_staff`, `revoke_staff_sessions`): correo del dominio
 * reservado Y la marca `app_metadata.staff`, que solo pone la API de administración.
 * El dominio solo no basta: alguien podría registrarse por su cuenta con él.
 */
export function isStaffAccount(user: AccountLike | null | undefined): boolean {
  const email = user?.email;
  return (
    typeof email === "string" &&
    email.toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`) &&
    user?.app_metadata?.staff === true
  );
}

/** Negocio al que pertenece una cuenta interna (lo fija el servidor al crearla). */
export function staffOrgId(user: AccountLike | null | undefined): string | null {
  const org = user?.app_metadata?.org_id;
  return isStaffAccount(user) && typeof org === "string" ? org.toLowerCase() : null;
}
