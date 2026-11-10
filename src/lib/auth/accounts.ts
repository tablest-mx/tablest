import { STAFF_EMAIL_DOMAIN } from "@/config/app";

/**
 * ¿Es una cuenta interna de empleado (la que entra con PIN)? Se reconoce por el
 * dominio reservado del correo. La base impide que una cuenta con correo real se
 * mude a ese dominio y que una interna tenga contraseña (migración 0005).
 */
export function isStaffAccount(user: { email?: string | null } | null | undefined): boolean {
  const email = user?.email;
  return typeof email === "string" && email.toLowerCase().endsWith(`@${STAFF_EMAIL_DOMAIN}`);
}
