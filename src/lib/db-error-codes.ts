// Códigos SQLSTATE de Postgres compartidos por las capas de catálogo y de cuentas. Puro.

/**
 * Entrada mala del usuario, no falla del servidor: fuera de rango (22003), texto inválido
 * (22P02), carácter nulo (22021), demasiado largo (22001) y literal con bytes inválidos (22P05).
 */
export function isBadInputCode(code: string | undefined | null): boolean {
  return (
    code === "22003" || code === "22P02" || code === "22021" || code === "22001" || code === "22P05"
  );
}
