export type RegisterErrorKey =
  | "invalidFields"
  | "weakPassword"
  | "invalidEmail"
  | "signInFailed"
  | "registerFailed"
  | "orgLimit"
  | "generic";

export const MAX_NAME = 120;

export interface RegistrationInput {
  email: string;
  password: string;
  orgName: string;
  displayName: string;
}

/**
 * Validación previa. En modo "full" NO se impone longitud mínima de contraseña:
 * la impone el servidor de Auth (config.toml) al crear la cuenta, y una cuenta
 * existente con contraseña corta debe poder iniciar sesión.
 */
export function validateRegistration(
  input: RegistrationInput,
  mode: "full" | "orgOnly",
): RegisterErrorKey | null {
  if (mode === "full") {
    if (!input.email || !input.email.includes("@")) return "invalidEmail";
    if (!input.password) return "weakPassword";
  }
  const bad = (s: string) => !s.trim() || s.trim().length > MAX_NAME;
  if (bad(input.orgName) || bad(input.displayName)) return "invalidFields";
  return null;
}

export type SignUpOutcome =
  | { kind: "proceed" }
  | { kind: "confirmEmail" }
  | { kind: "trySignIn"; onFail: "signInFailed" | "weakPassword" }
  | { kind: "error"; error: RegisterErrorKey };

export function classifySignUp(r: {
  errorCode: string | undefined;
  hasUser: boolean;
  hasSession: boolean;
}): SignUpOutcome {
  if (!r.errorCode) {
    if (r.hasSession) return { kind: "proceed" };
    return r.hasUser ? { kind: "confirmEmail" } : { kind: "error", error: "generic" };
  }
  if (r.errorCode === "user_already_exists") return { kind: "trySignIn", onFail: "signInFailed" };
  if (r.errorCode === "weak_password") return { kind: "trySignIn", onFail: "weakPassword" };
  return { kind: "error", error: "generic" };
}

export function mapRegisterOrgError(e: { code?: string; message?: string }): RegisterErrorKey {
  return e.code === "P0001" && e.message === "org_limit_reached" ? "orgLimit" : "registerFailed";
}
