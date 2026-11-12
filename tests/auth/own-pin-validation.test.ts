import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setOwnAuthorizationPin } from "@/lib/auth/authorize";

// Sin base: un PIN mal formado se rechaza antes de tocar la sesión, la contraseña o la base.
const untouched = () => {
  const fail = vi.fn(() => {
    throw new Error("no debía llamarse");
  });
  return new Proxy({}, { get: () => fail }) as unknown as SupabaseClient;
};
const ORG = "11111111-1111-4111-8111-111111111111";

describe("setOwnAuthorizationPin: PIN mal formado", () => {
  it.each(["", "12345", "1234567", "abcdef", "12 456", "contraseña-larga"])(
    "%j devuelve invalid sin verificar la contraseña",
    async (pin) => {
      const verify = vi.fn(async () => true);
      const r = await setOwnAuthorizationPin(untouched(), untouched(), { orgId: ORG, pin, password: "x" }, verify);
      expect(r).toEqual({ ok: false, error: "invalid" });
      expect(verify).not.toHaveBeenCalled();
    },
  );
});
