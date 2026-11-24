import { existsSync, readFileSync } from "node:fs";
import { createElement as h } from "react";
import { renderToString } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it } from "vitest";
import es from "@/i18n/messages/es.json";
import CountUp from "@/components/motion/CountUp";
import Reveal from "@/components/motion/Reveal";
import Skeleton, { PageSkeleton } from "@/components/motion/Skeleton";
import { COUNT_UP_MS, countUpValue } from "@/lib/motion/count-up";
import { prefersReducedMotion, REDUCED_MOTION_QUERY } from "@/lib/motion/reduced";

const render = (el: unknown, props: Record<string, unknown>) =>
  renderToString(h(NextIntlClientProvider, { locale: "es", messages: es, children: h(el as never, props) }));

describe("countUpValue", () => {
  it("empieza en el valor de origen y termina exactamente en el final", () => {
    expect(countUpValue(0, 123456, 0)).toBe(0);
    expect(countUpValue(0, 123456, 1)).toBe(123456);
    expect(countUpValue(500, 1500, 1)).toBe(1500);
    expect(countUpValue(500, 1500, 0)).toBe(500);
  });

  it("sube de forma monótona y desacelera (sale rápido, llega suave)", () => {
    const samples = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1].map((t) => countUpValue(0, 100000, t));
    for (let i = 1; i < samples.length; i++) expect(samples[i]).toBeGreaterThanOrEqual(samples[i - 1]);
    expect(countUpValue(0, 100000, 0.5)).toBeGreaterThan(50000);
  });

  it("siempre devuelve enteros (centavos) sin pasarse del final", () => {
    for (const t of [0.013, 0.333, 0.777, 0.999]) {
      const v = countUpValue(0, 9_999_999, t);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeLessThanOrEqual(9_999_999);
      expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it("cuenta hacia abajo y con negativos sin salirse del rango", () => {
    for (const t of [0.2, 0.6]) {
      const down = countUpValue(1000, 200, t);
      expect(down).toBeLessThanOrEqual(1000);
      expect(down).toBeGreaterThanOrEqual(200);
      const neg = countUpValue(0, -5000, t);
      expect(neg).toBeLessThanOrEqual(0);
      expect(neg).toBeGreaterThanOrEqual(-5000);
      expect(Number.isInteger(neg)).toBe(true);
    }
  });

  it("t fuera de [0, 1] se recorta y los valores raros caen al final", () => {
    expect(countUpValue(0, 800, -3)).toBe(0);
    expect(countUpValue(0, 800, 9)).toBe(800);
    expect(countUpValue(0, 800, Number.NaN)).toBe(800);
    expect(countUpValue(Number.NaN, 800, 0.5)).toBe(800);
    expect(countUpValue(0, Number.MAX_SAFE_INTEGER, 0.5)).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
    expect(countUpValue(0, 2 ** 60, 0.5)).toBe(2 ** 60);
  });

  it("dura como mucho 250 ms", () => {
    expect(COUNT_UP_MS).toBeGreaterThan(0);
    expect(COUNT_UP_MS).toBeLessThanOrEqual(250);
  });
});

describe("prefersReducedMotion", () => {
  it("consulta la preferencia del sistema (inyectable)", () => {
    const asked: string[] = [];
    const yes = (q: string) => (asked.push(q), { matches: true });
    const no = () => ({ matches: false });
    expect(prefersReducedMotion(yes)).toBe(true);
    expect(asked).toEqual([REDUCED_MOTION_QUERY]);
    expect(prefersReducedMotion(no)).toBe(false);
  });

  it("sin forma de saberlo, se asume que no hay animación (lado seguro)", () => {
    expect(prefersReducedMotion(null)).toBe(true);
    expect(
      prefersReducedMotion(() => {
        throw new Error("sin matchMedia");
      }),
    ).toBe(true);
  });
});

describe("CountUp", () => {
  it("deja el valor final en texto (importe y entero) para lectores y sin JavaScript", () => {
    const money = render(CountUp, { value: 123456, kind: "money" });
    expect(money).toContain("1,234.56");
    expect(money).toContain("tnum");
    const count = render(CountUp, { value: 42, kind: "count" });
    expect(count).toContain(">42<");
  });

  it("la parte que cuenta va oculta a lectores y el valor final queda en sr-only", () => {
    const html = render(CountUp, { value: 4200, kind: "count" });
    expect(html).toMatch(/<span[^>]*aria-hidden="true"[^>]*>4200<\/span>/);
    expect(html).toMatch(/<span[^>]*class="sr-only"[^>]*>4200<\/span>/);
  });
});

describe("Reveal", () => {
  it("lleva la clase de entrada y el orden del escalonado, con tope", () => {
    expect(render(Reveal, { index: 2, children: "x" })).toMatch(/class="reveal"[^>]*style="--reveal-i:2"/);
    expect(render(Reveal, { index: 99, children: "x" })).toContain("--reveal-i:6");
    expect(render(Reveal, { as: "li", children: "x" })).toMatch(/^<li\b/);
    expect(render(Reveal, { className: "grid", children: "x" })).toContain('class="reveal grid"');
  });
});

describe("Skeleton", () => {
  it("es un estado de carga anunciado: role status, aria-busy y texto para lectores", () => {
    const html = render(Skeleton, { label: "Cargando…" });
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toMatch(/<span class="sr-only">Cargando…<\/span>/);
    expect(html).toContain("skeleton");
  });

  it("PageSkeleton trae título, tarjetas y renglones con el mismo marco que las pantallas", () => {
    const html = render(PageSkeleton, { label: "Cargando…", cards: 4, rows: 3 });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain("max-w-5xl");
    expect((html.match(/data-skeleton="card"/g) ?? []).length).toBe(4);
    expect((html.match(/data-skeleton="row"/g) ?? []).length).toBe(3);
  });
});

describe("loading.tsx de las secciones principales", () => {
  for (const section of ["dashboard", "catalog", "equipo", "reportes", "settings"]) {
    it(`${section} muestra el esqueleto`, () => {
      const file = `src/app/${section}/loading.tsx`;
      expect(existsSync(file)).toBe(true);
      const src = readFileSync(file, "utf8");
      expect(src).toContain("PageSkeleton");
      expect(src).toContain("export default");
    });
  }
});

// ---------------------------------------------------------------- CSS

/** Bloques de primer nivel de la hoja: `{ head, body }` por profundidad de llaves. */
function topBlocks(css: string) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const blocks: { head: string; body: string }[] = [];
  let depth = 0;
  let head = "";
  let bodyStart = 0;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === "{") {
      if (depth === 0) {
        head = clean.slice(headStart(clean, i), i).trim();
        bodyStart = i + 1;
      }
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) blocks.push({ head, body: clean.slice(bodyStart, i) });
    }
  }
  return blocks;
}
function headStart(s: string, brace: number) {
  let i = brace - 1;
  while (i >= 0 && s[i] !== "}" && s[i] !== ";" && s[i] !== "{") i--;
  return i + 1;
}

describe("movimiento en globals.css", () => {
  const css = readFileSync("src/app/globals.css", "utf8");
  const blocks = topBlocks(css);
  const motion = blocks.filter((b) => b.head === "@media (prefers-reduced-motion: no-preference)");

  it("hay un bloque de movimiento y nada animado fuera de él", () => {
    expect(motion.length).toBeGreaterThan(0);
    for (const b of blocks.filter((x) => !motion.includes(x))) {
      expect(`${b.head}{${b.body}}`).not.toMatch(/animation|transition|@keyframes/);
    }
  });

  it("existen las clases de entrada de pantalla, de lista y de esqueleto, solo bajo ese bloque", () => {
    const inside = motion.map((b) => b.body).join("\n");
    for (const cls of [".page-enter", ".reveal", ".skeleton"]) expect(inside).toContain(cls);
    const outside = blocks.filter((b) => !motion.includes(b)).map((b) => b.head).join("\n");
    for (const cls of [".page-enter", ".reveal"]) expect(outside).not.toContain(cls);
  });

  it("toda duración y retardo es ≤ 250 ms", () => {
    const inside = motion.map((b) => b.body).join("\n");
    const decls = [...inside.matchAll(/(?:animation|transition)[\w-]*:\s*([^;]+);/g)].map((m) => m[1]);
    expect(decls.length).toBeGreaterThan(0);
    for (const d of decls) {
      for (const m of d.matchAll(/(\d+)ms/g)) expect(Number(m[1])).toBeLessThanOrEqual(250);
      expect(d).not.toMatch(/\d+(?:\.\d+)?s\b(?!\w)/);
    }
    // El mayor retardo posible del escalonado (índice tope × paso) también cabe en 250 ms.
    const step = inside.match(/--reveal-i[^;]*\*\s*(\d+)ms/);
    expect(step).not.toBeNull();
    expect(Number(step![1]) * 6).toBeLessThanOrEqual(250);
  });

  it("los keyframes solo mueven transform y opacity", () => {
    const inside = motion.map((b) => b.body).join("\n");
    const frames = [...inside.matchAll(/@keyframes\s+[\w-]+\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g)];
    expect(frames.length).toBeGreaterThan(0);
    for (const f of frames) {
      const props = [...f[1].matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
      for (const p of props) expect(["transform", "opacity"]).toContain(p);
    }
  });

  it("las transiciones solo animan transform", () => {
    const inside = motion.map((b) => b.body).join("\n");
    expect([...inside.matchAll(/transition:\s*([\w-]+)/g)].map((m) => m[1]).every((p) => p === "transform")).toBe(true);
  });
});

describe("integración del movimiento", () => {
  it("los números de reportes y del tablero cuentan hacia arriba con CountUp", () => {
    expect(readFileSync("src/app/reportes/_components/SummaryCards.tsx", "utf8")).toContain("CountUp");
    expect(readFileSync("src/app/dashboard/page.tsx", "utf8")).toContain("CountUp");
  });

  it("el marco de administración anima la entrada de cada pantalla", () => {
    expect(readFileSync("src/components/shell/AdminShell.tsx", "utf8")).toContain("page-enter");
  });

  it("CountUp respeta reducir movimiento", () => {
    const src = readFileSync("src/components/motion/CountUp.tsx", "utf8");
    expect(src).toContain("prefersReducedMotion");
  });

  it("es y en tienen la misma cadena de carga", () => {
    const en = JSON.parse(readFileSync("src/i18n/messages/en.json", "utf8"));
    expect(typeof es.common.loading).toBe("string");
    expect(typeof en.common.loading).toBe("string");
  });
});
