import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { publicEnv } from "./env";

/** Cliente de navegador: solo clave anónima; el RLS decide qué ve el usuario. */
export function createClient(): SupabaseClient {
  const { url, anonKey } = publicEnv();
  return createBrowserClient(url, anonKey);
}
