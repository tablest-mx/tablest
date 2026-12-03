import { describe, expect, it } from "vitest";
import { pinKeyAction } from "@/lib/design/pin-keys";

const base = { ctrlKey: false, metaKey: false, altKey: false, repeat: false };

describe("pinKeyAction (teclado físico en las pantallas de PIN)", () => {
  it("dígitos de la fila superior y del teclado numérico", () => {
    for (const d of "0123456789") {
      expect(pinKeyAction({ ...base, key: d }, "body")).toEqual({ type: "digit", digit: d });
    }
  });

  it("Backspace borra uno y Delete limpia todo", () => {
    expect(pinKeyAction({ ...base, key: "Backspace" }, "body")).toEqual({ type: "back" });
    expect(pinKeyAction({ ...base, key: "Delete" }, "body")).toEqual({ type: "clear" });
  });

  it("Enter envía desde el cuerpo de la página o desde un botón", () => {
    expect(pinKeyAction({ ...base, key: "Enter" }, "body")).toEqual({ type: "submit" });
    expect(pinKeyAction({ ...base, key: "Enter" }, "button")).toEqual({ type: "submit" });
  });

  it("no hace nada si el foco está en un campo de texto (ese campo ya lo maneja)", () => {
    for (const where of ["input", "textarea", "select", "editable"] as const) {
      expect(pinKeyAction({ ...base, key: "5" }, where)).toBeNull();
      expect(pinKeyAction({ ...base, key: "Enter" }, where)).toBeNull();
    }
  });

  it("ignora atajos con Ctrl, Meta o Alt", () => {
    expect(pinKeyAction({ ...base, key: "5", ctrlKey: true }, "body")).toBeNull();
    expect(pinKeyAction({ ...base, key: "5", metaKey: true }, "body")).toBeNull();
    expect(pinKeyAction({ ...base, key: "5", altKey: true }, "body")).toBeNull();
  });

  it("un dígito mantenido (repeat) no se repite, pero Backspace sí", () => {
    expect(pinKeyAction({ ...base, key: "5", repeat: true }, "body")).toBeNull();
    expect(pinKeyAction({ ...base, key: "Enter", repeat: true }, "body")).toBeNull();
    expect(pinKeyAction({ ...base, key: "Backspace", repeat: true }, "body")).toEqual({ type: "back" });
  });

  it("ignora letras, Escape y Tab (Escape cierra diálogos, Tab mueve el foco)", () => {
    for (const k of ["a", "Escape", "Tab", " ", "-", "."]) {
      expect(pinKeyAction({ ...base, key: k }, "body")).toBeNull();
    }
  });
});
