// Fecha y hora cortas para las pantallas de caja (sin React ni servidor).

/**
 * "11/11/26, 17:14" (es-MX) o "11/11/26, 5:14 PM" (en-US). Sin `timeZone` usa la zona de quien
 * ejecuta el código: por eso las pantallas la llaman solo en el navegador, tras montar (el
 * servidor puede estar en otra zona y mostraría la hora equivocada). Una fecha inválida da "".
 */
export function formatWhen(iso: string, locale: "es" | "en", timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "es-MX", {
    dateStyle: "short",
    timeStyle: "short",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}
