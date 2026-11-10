import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicEnv } from "./env";

/**
 * Cliente de navegador: solo clave anónima; el RLS decide qué ve el usuario.
 * OJO: las cookies de sesión son httpOnly (ver `cookie-options.ts`), así que este
 * cliente NO ve la sesión del usuario: sirve solo para datos públicos. Lo que
 * necesite la sesión se hace en el servidor (Server Components y Server Actions).
 */
export function createClient(): SupabaseClient {
  const { url, anonKey } = publicEnv();
  return createBrowserClient(url, anonKey);
}
