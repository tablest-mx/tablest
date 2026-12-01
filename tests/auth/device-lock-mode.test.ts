import { describe, expect, it } from "vitest";
import { IDLE_LOCK_MS, KITCHEN_IDLE_LOCK_MS } from "@/config/app";
import { deviceLockMode, idleTimeoutFor } from "@/lib/auth/device-lock-mode";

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

  it("pantalla de cocina (keepAwake): el equipo registrado se bloquea solo tras una inactividad LARGA", () => {
    // Nunca 'none' para una sesión de empleado: una tablet olvidada no queda abierta para siempre.
    expect(deviceLockMode({ registered: true, signed: true, staff: true, keepAwake: true })).toBe("long");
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

describe("idleTimeoutFor (cuánto espera IdleLock)", () => {
  it("idle: los 15 minutos de la caja; long: 10 horas de cocina; now: inmediato; none: sin bloqueo", () => {
    expect(idleTimeoutFor("idle")).toBe(IDLE_LOCK_MS);
    expect(idleTimeoutFor("long")).toBe(KITCHEN_IDLE_LOCK_MS);
    expect(idleTimeoutFor("now")).toBe(0);
    expect(idleTimeoutFor("none")).toBeNull();
  });

  it("la inactividad de cocina es de 10 horas y cabe en un temporizador del navegador", () => {
    expect(KITCHEN_IDLE_LOCK_MS).toBe(10 * 60 * 60 * 1000);
    expect(KITCHEN_IDLE_LOCK_MS).toBeGreaterThan(IDLE_LOCK_MS);
    expect(KITCHEN_IDLE_LOCK_MS).toBeLessThan(2 ** 31 - 1);
  });
});
