import { describe, expect, it, vi } from "vitest";
import type { KeyboardEvent } from "react";
import { rovingKey } from "@/components/ui/roving";

const ev = (key: string) => {
  const preventDefault = vi.fn();
  return { e: { key, preventDefault, currentTarget: { parentElement: null } } as unknown as KeyboardEvent<HTMLElement>, preventDefault };
};

describe("rovingKey", () => {
  it.each([
    ["ArrowRight", 0, 3, 1],
    ["ArrowDown", 2, 3, 0],
    ["ArrowLeft", 0, 3, 2],
    ["ArrowUp", 1, 3, 0],
    ["Home", 2, 3, 0],
    ["End", 0, 3, 2],
  ])("%s desde %i de %i selecciona %i", (key, i, n, want) => {
    const { e, preventDefault } = ev(key);
    const select = vi.fn();
    rovingKey(e, i, n, select);
    expect(select).toHaveBeenCalledWith(want);
    expect(preventDefault).toHaveBeenCalled();
  });
  it("otras teclas no hacen nada", () => {
    const { e, preventDefault } = ev("a");
    const select = vi.fn();
    rovingKey(e, 0, 3, select);
    expect(select).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
