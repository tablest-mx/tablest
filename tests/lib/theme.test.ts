import { describe, expect, it } from "vitest";
import { isDarkActive, themeValue } from "@/lib/theme";

describe("tema", () => {
  it("themeValue guarda dark o light", () => {
    expect(themeValue(true)).toBe("dark");
    expect(themeValue(false)).toBe("light");
  });

  it("isDarkActive lee la clase dark de <html>", () => {
    const root = (cls: string[]) => ({ classList: { contains: (c: string) => cls.includes(c) } });
    expect(isDarkActive(root(["dark"]))).toBe(true);
    expect(isDarkActive(root([]))).toBe(false);
  });
});
