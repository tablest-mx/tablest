/**
 * Cabeceras HTTP de seguridad (hallazgo M1 de la auditoría).
 *
 * Funciones puras: `next.config.ts` aplica las estáticas (`staticSecurityHeaders`) y el proxy
 * añade la Content-Security-Policy con un nonce nuevo por petición (`buildCsp`). Con nonce la
 * página es dinámica (el layout ya lo es: lee `headers()`).
 */

export type CspOptions = {
  /** Nonce único por petición (base64). Next lo lee de la CSP de la petición y lo pone en sus scripts. */
  nonce: string;
  /** `next dev` necesita `unsafe-eval` (React reconstruye pilas de error); producción NUNCA. */
  isDev: boolean;
  /** NEXT_PUBLIC_SUPABASE_URL: origen de la API, Realtime (wss) y las fotos del catálogo. */
  supabaseUrl: string | undefined;
};

/** Origen http(s) de la URL de Supabase y su equivalente websocket; vacío si falta o no es válida. */
export function supabaseOrigins(supabaseUrl: string | undefined): { http: string[]; ws: string[] } {
  if (!supabaseUrl) return { http: [], ws: [] };
  try {
    const u = new URL(supabaseUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return { http: [], ws: [] };
    return { http: [u.origin], ws: [`${u.protocol === "https:" ? "wss:" : "ws:"}//${u.host}`] };
  } catch {
    return { http: [], ws: [] };
  }
}

/** Valor de la Content-Security-Policy. Cada directiva dice qué cubre. */
export function buildCsp({ nonce, isDev, supabaseUrl }: CspOptions): string {
  const sb = supabaseOrigins(supabaseUrl);
  const directives: string[][] = [
    // Todo lo no listado abajo solo puede venir del propio origen.
    ["default-src", "'self'"],
    // Scripts: propios o con el nonce de la petición (los inline de Next y el del tema en layout.tsx);
    // 'strict-dynamic' deja cargar los fragmentos que esos scripts piden. Sin 'unsafe-inline'.
    // 'unsafe-eval' solo en desarrollo.
    ["script-src", "'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    // Estilos: Tailwind sale en archivos propios, pero React y Next emiten atributos `style=""`
    // (que el nonce no cubre), de ahí 'unsafe-inline'. El riesgo de los estilos es bajo frente a los scripts.
    ["style-src", "'self'", "'unsafe-inline'"],
    // Imágenes: propias, data:/blob: (vista previa de la foto antes de subirla, fotos del checador)
    // y el bucket público del catálogo en Supabase Storage.
    ["img-src", "'self'", "data:", "blob:", ...sb.http],
    // Fuentes: next/font las sirve desde el propio origen.
    ["font-src", "'self'"],
    // Fetch/XHR/WebSocket: el propio origen (Server Actions), la API de Supabase y Realtime (wss).
    ["connect-src", "'self'", ...sb.http, ...sb.ws],
    // Cámara del checador (getUserMedia -> srcObject; blob: por compatibilidad).
    ["media-src", "'self'", "blob:"],
    // Sin plugins ni <object>/<embed>.
    ["object-src", "'none'"],
    // Impide inyectar un <base> que redirija las URL relativas.
    ["base-uri", "'self'"],
    // Los formularios solo envían al propio origen.
    ["form-action", "'self'"],
    // Marcos: el ticket se imprime en un iframe del mismo origen (print-manager.ts), así que 'self' y no 'none'.
    ["frame-src", "'self'"],
    // Quién puede incrustar la app: solo ella misma (anticlickjacking; ver también X-Frame-Options).
    // Se ignora en modo Report-Only; X-Frame-Options lo cubre mientras tanto.
    ["frame-ancestors", "'self'"],
    ["worker-src", "'self'", "blob:"],
    ["manifest-src", "'self'"],
    // Pendiente al pasar a modo activo: `upgrade-insecure-requests` (el navegador lo ignora en Report-Only
    // y avisa en consola; HSTS cubre mientras tanto el mismo riesgo).
  ];
  return directives.map((d) => d.join(" ")).join("; ");
}

/**
 * Nombre de la cabecera CSP. En Report-Only el navegador solo avisa en consola, no bloquea.
 * Se queda así hasta probar en tableta real cámara, impresión y fotos del catálogo (ver auditoría M1).
 */
export const CSP_HEADER = "Content-Security-Policy-Report-Only";

/** Nonce de una CSP (para el script inline del layout, que Next no marca por su cuenta). */
export function nonceFromCsp(csp: string | null | undefined): string | undefined {
  return csp?.match(/'nonce-([^']+)'/)?.[1];
}

export type HeaderEntry = { key: string; value: string };

/** Cabeceras que no dependen de la petición: se aplican a todas las rutas desde `next.config.ts`. */
export function staticSecurityHeaders({ isDev }: { isDev: boolean }): HeaderEntry[] {
  const list: HeaderEntry[] = [
    // El navegador no adivina el tipo MIME (evita ejecutar como script lo que no lo es).
    { key: "X-Content-Type-Options", value: "nosniff" },
    // Anticlickjacking. SAMEORIGIN y no DENY: la impresión de tickets usa un iframe del mismo origen.
    { key: "X-Frame-Options", value: "SAMEORIGIN" },
    // A otros sitios solo se manda el origen; en el mismo sitio, la URL completa.
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // La cámara solo para la propia app (checador); micrófono y ubicación apagados.
    { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
  ];
  // HSTS solo en producción: en desarrollo (http://localhost) fijaría HTTPS en el navegador.
  if (!isDev) {
    list.push({ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" });
  }
  return list;
}
