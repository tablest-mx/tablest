import { describe, expect, it } from "vitest";
import { authDialogOutcome } from "@/lib/auth/auth-dialog-result";

const granted = { ok: true as const, authorizedBy: "m1", authorizationId: "a1" };

describe("authDialogOutcome", () => {
  it("aplica el comprobante si el diálogo sigue abierto", () => {
    expect(authDialogOutcome(false, granted)).toEqual({
      kind: "authorized",
      authorization: { authorizedBy: "m1", authorizationId: "a1" },
    });
  });

  it("muestra el error si el diálogo sigue abierto", () => {
    expect(authDialogOutcome(false, { ok: false, reason: "locked" })).toEqual({ kind: "error", reason: "locked" });
  });

  it("una excepción del servidor se muestra como PIN inválido", () => {
    expect(authDialogOutcome(false, null)).toEqual({ kind: "error", reason: "invalid" });
  });

  it("descarta el comprobante si el diálogo se canceló o desmontó mientras se verificaba", () => {
    expect(authDialogOutcome(true, granted)).toEqual({ kind: "discard" });
  });

  it("descarta también errores y excepciones tras cancelar", () => {
    expect(authDialogOutcome(true, { ok: false, reason: "invalid" })).toEqual({ kind: "discard" });
    expect(authDialogOutcome(true, null)).toEqual({ kind: "discard" });
  });
});
