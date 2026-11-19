import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_NAME, APP_TAGLINE } from "@/config/app";
import { decideRoute } from "@/lib/auth/routing";
import en from "@/i18n/messages/en.json";
import es from "@/i18n/messages/es.json";
import { LogoError, type LogoErrorCode } from "@/lib/branding/images";
import { MAX_LOGO_BYTES } from "@/lib/branding/limits";

const ORG = "11111111-1111-4111-8111-111111111111";
const read = (p: string) => readFileSync(p, "utf8");

describe("marca de la plataforma", () => {
  it("nombre y eslogan", () => {
    expect(APP_NAME).toBe("Table St.");
    expect(APP_TAGLINE).toBe("Tu restaurante, bajo control.");
  });
  it("el logo y los íconos existen", () => {
    for (const f of ["public/brand/table-st-logo.webp", "src/app/icon.png", "src/app/favicon.ico"]) {
      expect(existsSync(f), f).toBe(true);
    }
  });
  it("login, registro y entrada muestran el logo", () => {
    for (const f of ["src/app/login/page.tsx", "src/app/register/page.tsx", "src/app/page.tsx"]) {
      expect(read(f), f).toContain("<BrandLogo");
    }
  });
  it("el pie discreto está en administración (ajustes, catálogo, equipo, tablero)", () => {
    for (const f of [
      "src/app/settings/layout.tsx",
      "src/app/catalog/layout.tsx",
      "src/app/equipo/layout.tsx",
      "src/app/dashboard/layout.tsx",
    ]) {
      // El pie lo pone el marco compartido (AdminFrame), una sola vez por sección.
      expect(read(f), f).toContain("<AdminFrame");
    }
    expect(read("src/components/shell/AdminFrame.tsx")).toContain("<PlatformFooter");
    expect(read("src/components/PlatformFooter.tsx")).toContain("APP_TAGLINE");
  });
  it("el logo grande no se pinta con clases de color de marca sueltas", () => {
    expect(read("src/components/BrandLogo.tsx")).not.toMatch(/08B1AA/i);
  });
  it("el límite de tamaño del logo se comparte entre cliente y servidor", () => {
    expect(MAX_LOGO_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe("/settings/negocio: sesión y acceso", () => {
  it("sin sesión va a /login; en caja bloqueada, a la pantalla de PIN; con sesión de correo pasa", () => {
    const pathname = "/settings/negocio";
    expect(decideRoute({ pathname, hasUser: false, deviceOrgId: null })?.redirect).toBe("/login");
    expect(decideRoute({ pathname, hasUser: false, deviceOrgId: ORG })?.redirect).toBe("/caja/unlock");
    expect(decideRoute({ pathname, hasUser: true, deviceOrgId: null })).toBeNull();
    expect(
      decideRoute({ pathname, hasUser: true, deviceOrgId: null, staffAccount: true, staffOrgId: ORG }),
    ).toEqual({ redirect: "/login", signOut: true });
  });
  it("la pantalla solo deja entrar a dueño o gerente con correo", () => {
    const page = read("src/app/settings/negocio/page.tsx");
    expect(page).toContain("isStaffAccount(auth.user)");
    expect(page).toContain('.eq("active", true)');
    expect(page).toContain('.in("role", ["owner", "manager"])');
    expect(page).toContain('redirect("/login")');
    expect(page).toContain("getBusinessProfile");
  });
  it("las acciones son de servidor, vuelven a comprobar permisos (servicio) y devuelven el perfil", () => {
    const actions = read("src/app/settings/negocio/actions.ts");
    expect(actions.startsWith('"use server"')).toBe(true);
    for (const fn of ["saveBusinessName", "uploadBusinessLogo", "removeBusinessLogo", "getBusinessProfile"]) {
      expect(actions).toContain(fn);
    }
  });
  it("el formulario de cliente no importa sharp ni el procesador de imágenes", () => {
    const form = read("src/app/settings/negocio/_components/BusinessForm.tsx");
    expect(form.startsWith('"use client"')).toBe(true);
    expect(form).not.toContain("branding/images");
    expect(form).not.toContain("branding/service");
    expect(form).toContain('accept="');
  });
  it("el tablero enlaza a la pantalla", () => {
    // Desde el menú por rol (y como acceso rápido del tablero).
    expect(read("src/lib/nav/menu.ts")).toContain("/settings/negocio");
  });
  it("las acciones con archivos caben en el límite de Server Actions", () => {
    expect(read("next.config.ts")).toMatch(/bodySizeLimit:\s*"(?:[3-9]|\d\d+)mb"/);
  });
});

describe("textos es/en de la pantalla del negocio", () => {
  const LOGO_CODES: LogoErrorCode[] = ["too_big", "not_image", "unsupported", "empty"];
  it("cada motivo de rechazo del logo y cada error de guardar tiene texto en es y en", () => {
    for (const m of [es, en] as Record<string, unknown>[]) {
      const s = (m.settings as { negocio: { errors: { logo: Record<string, string>; name: Record<string, string> } & Record<string, unknown> } }).negocio;
      for (const code of LOGO_CODES) expect(typeof s.errors.logo[code], code).toBe("string");
      for (const code of ["too_long", "bad_chars"]) expect(typeof s.errors.name[code], code).toBe("string");
      for (const key of ["invalid", "forbidden", "unauthenticated", "failed"]) expect(typeof s.errors[key], key).toBe("string");
    }
  });
  it("LogoError usa solo motivos con texto", () => {
    expect(new LogoError("too_big").code).toBe("too_big");
  });
});
