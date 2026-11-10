import { describe, expect, it } from "vitest";
import { classifySignUp, validateRegistration, mapRegisterOrgError } from "@/app/register/logic";

const ok = { email: "a@b.co", password: "12345678", orgName: "N", displayName: "D" };

describe("validateRegistration", () => {
  it("modo completo exige correo, contraseña no vacía y nombres", () => {
    expect(validateRegistration(ok, "full")).toBeNull();
    expect(validateRegistration({ ...ok, email: "x" }, "full")).toBe("invalidEmail");
    expect(validateRegistration({ ...ok, password: "" }, "full")).toBe("weakPassword");
    expect(validateRegistration({ ...ok, orgName: " " }, "full")).toBe("invalidFields");
    expect(validateRegistration({ ...ok, displayName: "x".repeat(121) }, "full")).toBe("invalidFields");
    expect(validateRegistration({ ...ok, displayName: "x".repeat(120) }, "full")).toBeNull();
  });
  it("no rechaza una contraseña corta (7): decide el servidor o el inicio de sesión", () => {
    expect(validateRegistration({ ...ok, password: "1234567" }, "full")).toBeNull();
  });
  it("modo solo negocio ignora correo y contraseña", () => {
    expect(validateRegistration({ ...ok, email: "", password: "" }, "orgOnly")).toBeNull();
    expect(validateRegistration({ ...ok, orgName: "" }, "orgOnly")).toBe("invalidFields");
  });
});

describe("classifySignUp", () => {
  it("con sesión sigue", () => {
    expect(classifySignUp({ errorCode: undefined, hasUser: true, hasSession: true })).toEqual({ kind: "proceed" });
  });
  it("usuario sin sesión significa confirmar correo", () => {
    expect(classifySignUp({ errorCode: undefined, hasUser: true, hasSession: false })).toEqual({ kind: "confirmEmail" });
  });
  it("correo existente intenta iniciar sesión; si falla, signInFailed", () => {
    expect(classifySignUp({ errorCode: "user_already_exists", hasUser: false, hasSession: false })).toEqual({
      kind: "trySignIn",
      onFail: "signInFailed",
    });
  });
  it("contraseña débil intenta iniciar sesión (podría ser cuenta existente); si falla, weakPassword", () => {
    expect(classifySignUp({ errorCode: "weak_password", hasUser: false, hasSession: false })).toEqual({
      kind: "trySignIn",
      onFail: "weakPassword",
    });
  });
  it("otro error es genérico", () => {
    expect(classifySignUp({ errorCode: "boom", hasUser: false, hasSession: false })).toEqual({
      kind: "error",
      error: "generic",
    });
  });
});

describe("mapRegisterOrgError", () => {
  it("distingue el tope de negocios", () => {
    expect(mapRegisterOrgError({ code: "P0001", message: "org_limit_reached" })).toBe("orgLimit");
    expect(mapRegisterOrgError({ code: "22023", message: "x" })).toBe("registerFailed");
  });
});
