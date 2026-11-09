import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import en from "@/i18n/messages/en.json";

function flatten(obj: Record<string, unknown>, prefix = ""): string[] {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object"
      ? flatten(v as Record<string, unknown>, `${prefix}${k}.`)
      : [`${prefix}${k}`],
  );
}

describe("mensajes", () => {
  it("es y en tienen las mismas claves", () => {
    expect(flatten(es).sort()).toEqual(flatten(en).sort());
  });

  it("incluye las claves iniciales", () => {
    expect(flatten(es)).toEqual(
      expect.arrayContaining([
        "common.login",
        "common.logout",
        "common.theme",
        "common.language",
      ]),
    );
  });
});
