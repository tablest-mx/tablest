import { describe, expect, it } from "vitest";
import { buildCsp, nonceFromCsp, staticSecurityHeaders, supabaseOrigins } from "@/lib/security/headers";

const SB = "https://abcd.supabase.co";
const get = (list: { key: string; value: string }[], key: string) => list.find((h) => h.key === key)?.value;

describe("buildCsp", () => {
  const prod = buildCsp({ nonce: "N0NC3", isDev: false, supabaseUrl: SB });
  const dev = buildCsp({ nonce: "N0NC3", isDev: true, supabaseUrl: "http://127.0.0.1:54321" });

  it("producción: nonce, sin unsafe-eval ni unsafe-inline en scripts", () => {
    const script = prod.split("; ").find((d) => d.startsWith("script-src"))!;
    expect(script).toContain("'nonce-N0NC3'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("unsafe-inline");
    expect(prod).not.toContain("unsafe-eval");
  });

  it("producción: Supabase en connect-src (https y wss) e img-src", () => {
    expect(prod).toContain(`connect-src 'self' ${SB} wss://abcd.supabase.co`);
    expect(prod).toContain(`img-src 'self' data: blob: ${SB}`);
  });

  it("desarrollo: unsafe-eval y ws:// para Supabase local", () => {
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws://127.0.0.1:54321");
  });

  it("directivas de endurecimiento", () => {
    for (const d of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'", "frame-src 'self'"]) {
      expect(prod).toContain(d);
    }
  });

  it("sin URL de Supabase no añade orígenes externos", () => {
    const csp = buildCsp({ nonce: "x", isDev: false, supabaseUrl: undefined });
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toMatch(/https?:\/\/|wss?:\/\//);
  });

  it("una URL inválida se ignora", () => {
    expect(supabaseOrigins("no es url")).toEqual({ http: [], ws: [] });
    expect(supabaseOrigins("ftp://x.test")).toEqual({ http: [], ws: [] });
  });
});

it("nonceFromCsp extrae el nonce", () => {
  expect(nonceFromCsp(buildCsp({ nonce: "abc+/=", isDev: false, supabaseUrl: SB }))).toBe("abc+/=");
  expect(nonceFromCsp(null)).toBeUndefined();
});

describe("staticSecurityHeaders", () => {
  it("producción incluye HSTS y el resto del set", () => {
    const h = staticSecurityHeaders({ isDev: false });
    expect(get(h, "Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
    expect(get(h, "X-Content-Type-Options")).toBe("nosniff");
    expect(get(h, "X-Frame-Options")).toBe("SAMEORIGIN");
    expect(get(h, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(get(h, "Permissions-Policy")).toBe("camera=(self), microphone=(), geolocation=()");
  });

  it("desarrollo no manda HSTS", () => {
    expect(get(staticSecurityHeaders({ isDev: true }), "Strict-Transport-Security")).toBeUndefined();
  });

  it("ningún set de producción contiene unsafe-eval", () => {
    const all = JSON.stringify(staticSecurityHeaders({ isDev: false })) + buildCsp({ nonce: "x", isDev: false, supabaseUrl: SB });
    expect(all).not.toContain("unsafe-eval");
  });
});
