import "server-only";
import { createServerClient as createSsrClient } from "@supabase/ssr";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { authCookieOptions } from "./cookie-options";
import { publicEnv } from "./env";

/**
 * Cliente de servidor con la sesión del usuario (cookies). Corre con la clave
 * anónima y el JWT del usuario, así que el RLS aplica igual que en el navegador.
 * Las cookies de sesión son httpOnly (ver `cookie-options.ts`).
 */
export async function createServerClient(): Promise<SupabaseClient> {
  const { url, anonKey } = publicEnv();
  const store = await cookies();
  return createSsrClient(url, anonKey, {
    cookieOptions: authCookieOptions(),
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) {
            store.set(name, value, { ...options, ...authCookieOptions() });
          }
        } catch {
          // Desde un Server Component no se pueden escribir cookies; es esperado.
        }
      },
    },
  });
}

/**
 * Cliente con la clave de servicio: SALTA el RLS. Solo servidor (`server-only`
 * rompe la compilación si algo del navegador lo importa) y la clave nunca lleva
 * prefijo NEXT_PUBLIC_. Úsalo únicamente para tareas de servidor que lo exijan.
 */
export function createAdminClient(): SupabaseClient {
  const { url } = publicEnv();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Falta SUPABASE_SERVICE_ROLE_KEY");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
