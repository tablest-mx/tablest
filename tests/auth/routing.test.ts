import { describe, expect, it } from "vitest";
import { isStaffAccount } from "@/lib/auth/accounts";
import { decideRoute } from "@/lib/auth/routing";

const route = (pathname: string, hasUser: boolean, deviceLinked: boolean) =>
  decideRoute({ pathname, hasUser, deviceLinked });

describe("rutas del proxy", () => {
  it("sin sesión y sin vinculación: lo protegido va a /login; lo público pasa", () => {
    for (const path of ["/dashboard", "/staff", "/caja", "/caja/link", "/algo/nuevo"]) {
      expect(route(path, false, false), path).toBe("/login");
    }
    for (const path of ["/", "/login", "/register"]) {
      expect(route(path, false, false), path).toBeNull();
    }
  });

  it("computadora de caja vinculada y bloqueada: todo va a la pantalla de PIN, menos login y registro", () => {
    for (const path of ["/", "/dashboard", "/staff", "/caja", "/caja/link", "/algo/nuevo"]) {
      expect(route(path, false, true), path).toBe("/caja/unlock");
    }
    expect(route("/caja/unlock", false, true)).toBeNull();
    // El dueño o gerente debe poder entrar con correo desde la caja.
    expect(route("/login", false, true)).toBeNull();
    expect(route("/register", false, true)).toBeNull();
  });

  it("la pantalla de PIN no existe sin vinculación", () => {
    expect(route("/caja/unlock", false, false)).toBe("/login");
  });

  it("con sesión: pasa todo, y la pantalla de PIN manda a la caja", () => {
    for (const linked of [true, false]) {
      for (const path of ["/", "/dashboard", "/staff", "/caja", "/caja/link", "/login", "/register"]) {
        expect(route(path, true, linked), path).toBeNull();
      }
      expect(route("/caja/unlock", true, linked)).toBe("/caja");
    }
  });

  it("una ruta que solo empieza parecido a una pública no es pública", () => {
    for (const path of ["/loginx", "/login-admin", "/registerx", "/caja/unlockx"]) {
      expect(route(path, false, false), path).toBe("/login");
      expect(route(path, false, true), path).toBe("/caja/unlock");
    }
    // Subrutas de las públicas sí lo son.
    expect(route("/login/algo", false, false)).toBeNull();
  });
});

describe("isStaffAccount", () => {
  it("reconoce la cuenta interna por el dominio reservado, sin importar mayúsculas", () => {
    expect(isStaffAccount({ email: "0b1c2d3e-0000-4000-8000-000000000000@staff.invalid" })).toBe(true);
    expect(isStaffAccount({ email: "X@STAFF.INVALID" })).toBe(true);
  });

  it("una cuenta con correo real, sin correo o inexistente no es interna", () => {
    expect(isStaffAccount({ email: "ana@ejemplo.mx" })).toBe(false);
    expect(isStaffAccount({ email: "ana@staff.invalid.mx" })).toBe(false);
    expect(isStaffAccount({ email: "staff.invalid@ejemplo.mx" })).toBe(false);
    expect(isStaffAccount({ email: null })).toBe(false);
    expect(isStaffAccount({})).toBe(false);
    expect(isStaffAccount(null)).toBe(false);
  });
});
