import { describe, expect, it } from "vitest";
import { checkCronAuth, MIN_CRON_SECRET_LENGTH } from "@/lib/cron/auth";

/** Autorización de las tareas programadas: `Authorization: Bearer <CRON_SECRET>`. */

const SECRET = "s".repeat(MIN_CRON_SECRET_LENGTH);

describe("checkCronAuth", () => {
  it("sin CRON_SECRET (o demasiado corto) responde 503: la tarea no está configurada", () => {
    expect(checkCronAuth(`Bearer ${SECRET}`, undefined)).toBe(503);
    expect(checkCronAuth(`Bearer ${SECRET}`, "")).toBe(503);
    expect(checkCronAuth("Bearer corto", "corto")).toBe(503);
  });

  it("cabecera ausente, mal formada o con otro secreto: 401", () => {
    expect(checkCronAuth(null, SECRET)).toBe(401);
    expect(checkCronAuth("", SECRET)).toBe(401);
    expect(checkCronAuth(SECRET, SECRET)).toBe(401); // sin "Bearer "
    expect(checkCronAuth(`Basic ${SECRET}`, SECRET)).toBe(401);
    expect(checkCronAuth(`Bearer ${SECRET}x`, SECRET)).toBe(401);
    expect(checkCronAuth(`Bearer ${SECRET.slice(1)}`, SECRET)).toBe(401);
    expect(checkCronAuth("Bearer ", SECRET)).toBe(401);
  });

  it("el secreto exacto: 200", () => {
    expect(checkCronAuth(`Bearer ${SECRET}`, SECRET)).toBe(200);
  });

  it("el esquema Bearer no distingue mayúsculas; el secreto sí", () => {
    expect(checkCronAuth(`bearer ${SECRET}`, SECRET)).toBe(200);
    expect(checkCronAuth(`Bearer ${SECRET.toUpperCase()}`, SECRET)).toBe(401);
  });
});
