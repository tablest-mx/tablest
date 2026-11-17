import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio, TOKENS, type TokenName } from "@/lib/design/tokens";

const PAIRS: [TokenName, TokenName, number][] = [
  ["ink", "surface", 7],
  ["ink", "surface-2", 4.5],
  ["ink-2", "surface", 4.5],
  ["ink-2", "surface-2", 4.5],
  ["ink-3", "surface", 4.5],
  ["on-accent", "accent", 4.5],
  ["accent", "surface", 4.5],
  ["danger", "surface", 4.5],
  ["danger", "surface-2", 4.5],
  ["ink-3", "surface-2", 4.5],
  ["accent", "success-bg", 4.5],
  ["warn-ink", "surface", 4.5],
  ["ink", "occupied-bg", 4.5],
  ["ink", "due-bg", 4.5],
  ["warn-ink", "due-bg", 4.5],
  ["ink", "success-bg", 4.5],
  ["danger", "danger-bg", 4.5],
  ["danger", "surface-2", 4.5],
];

describe("contraste de tokens (AA)", () => {
  it("ink sobre surface en claro llega a 7:1", () => {
    expect(contrastRatio("#15181E", "#FFFFFF")).toBeGreaterThanOrEqual(7);
  });
  for (const mode of ["light", "dark"] as const) {
    for (const [fg, bg, min] of PAIRS) {
      it(`${mode}: ${fg} sobre ${bg} >= ${min}`, () => {
        expect(
          contrastRatio(TOKENS[mode][fg], TOKENS[mode][bg]),
        ).toBeGreaterThanOrEqual(min);
      });
    }
  }
  it("globals.css repite literalmente cada valor de TOKENS", () => {
    const css = readFileSync("src/app/globals.css", "utf8").toLowerCase();
    for (const mode of ["light", "dark"] as const) {
      for (const [name, value] of Object.entries(TOKENS[mode])) {
        expect(css, `${mode} ${name}`).toContain(
          `--${name}: ${value.toLowerCase()}`,
        );
      }
    }
  });
});
