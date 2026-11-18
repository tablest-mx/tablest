import { describe, expect, it } from "vitest";
import { deviceLockMode } from "@/lib/auth/device-lock-mode";

describe("deviceLockMode (qué monta DeviceIdleLock)", () => {
  it("equipo vinculado y registrado: bloqueo por inactividad, sea empleado o no", () => {
    for (const staff of [true, false]) {
      expect(deviceLockMode({ registered: true, signed: true, staff })).toBe("idle");
    }
  });

  it("empleado con firma válida pero equipo eliminado: el bloqueo sigue montado y cierra ya", () => {
    expect(deviceLockMode({ registered: false, signed: true, staff: true })).toBe("now");
  });

  it("empleado sin firma válida: también se cierra ya (nunca queda una sesión de empleado sin bloqueo)", () => {
    expect(deviceLockMode({ registered: false, signed: false, staff: true })).toBe("now");
  });

  it("pantalla de cocina (keepAwake): el equipo registrado no se bloquea por inactividad", () => {
    expect(deviceLockMode({ registered: true, signed: true, staff: true, keepAwake: true })).toBe("none");
  });

  it("keepAwake no salva una sesión de empleado en un equipo eliminado: se cierra ya", () => {
    expect(deviceLockMode({ registered: false, signed: true, staff: true, keepAwake: true })).toBe("now");
    expect(deviceLockMode({ registered: false, signed: false, staff: true, keepAwake: true })).toBe("now");
  });

  it("dueño o gerente con correo fuera de una caja vinculada: sin bloqueo (no depende del equipo)", () => {
    expect(deviceLockMode({ registered: false, signed: true, staff: false })).toBe("none");
    expect(deviceLockMode({ registered: false, signed: false, staff: false })).toBe("none");
  });
});
