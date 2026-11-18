import { gzipSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { LogoError, MAX_SVG_BYTES, processLogo } from "@/lib/branding/images";
import { createLimiter } from "@/lib/branding/limiter";

/**
 * Personalización (revisión, G1): un logo no puede agotar CPU ni memoria del servidor.
 * SVG comprimido (svgz), contenedores comprimidos, SVG sin '<' al inicio, SVG enormes o costosos
 * de dibujar y concurrencia limitada.
 */

async function code(input: Buffer): Promise<string> {
  const err = await processLogo(input, { maxMonoWidth: 384 }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LogoError);
  return (err as LogoError).code;
}

const svgOf = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100">${body}</svg>`;

describe("processLogo: contenedores comprimidos", () => {
  it("un SVG comprimido con gzip (svgz, bomba de 28 MB) se rechaza al instante sin descomprimir", async () => {
    const body = '<rect width="1" height="1"/>'.repeat(1_000_000);
    const gz = gzipSync(Buffer.from(svgOf(body)), { level: 9 });
    expect(gz.length).toBeLessThan(200_000);
    expect([gz[0], gz[1]]).toEqual([0x1f, 0x8b]);
    const t0 = Date.now();
    expect(await code(gz)).toBe("unsupported");
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("un svgz con entidades (billion laughs) también se rechaza", async () => {
    let ents = '<!ENTITY l0 "lollollollol">';
    for (let i = 1; i <= 9; i++) ents += `<!ENTITY l${i} "${`&l${i - 1};`.repeat(10)}">`;
    const svg = `<?xml version="1.0"?><!DOCTYPE svg [${ents}]>${svgOf('<text y="20">&l9;</text>')}`;
    expect(await code(gzipSync(Buffer.from(svg)))).toBe("unsupported");
  });

  it("zip, bzip2, xz y zstd: no admitidos", async () => {
    const tail = Buffer.from(svgOf("<rect/>"));
    for (const magic of [
      [0x50, 0x4b, 0x03, 0x04],
      [0x42, 0x5a, 0x68, 0x39],
      [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00],
      [0x28, 0xb5, 0x2f, 0xfd],
    ]) {
      expect(await code(Buffer.concat([Buffer.from(magic), tail])), magic.join(",")).toBe("unsupported");
    }
  });
});

describe("processLogo: SVG debe ser texto que empieza con '<'", () => {
  it("BOM UTF-8 y espacios antes de '<' se admiten", async () => {
    const svg = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`\n  ${svgOf('<rect width="100" height="100"/>')}`)]);
    const out = await processLogo(svg, { maxMonoWidth: 384 });
    expect((await sharp(out.color).metadata()).format).toBe("webp");
  });

  it("un SVG en UTF-16 (no empieza con '<' en bytes) se rechaza", async () => {
    const svg = svgOf('<rect width="100" height="100"/>');
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg, "utf16le")]);
    expect(["unsupported", "not_image"]).toContain(await code(utf16));
  });
});

describe("processLogo: SVG grandes o costosos", () => {
  it(`un SVG de más de ${MAX_SVG_BYTES / 1024} KB se rechaza antes de leerlo (el tope de 2 MB es para raster)`, async () => {
    expect(MAX_SVG_BYTES).toBe(512 * 1024);
    const big = Buffer.from(svgOf('<rect width="1" height="1"/>'.repeat(20_000)));
    expect(big.length).toBeGreaterThan(MAX_SVG_BYTES);
    const t0 = Date.now();
    expect(await code(big)).toBe("too_big");
    expect(Date.now() - t0).toBeLessThan(500);
  });

  it("un SVG de miles de elementos que sí cabe se procesa en tiempo razonable", async () => {
    const svg = Buffer.from(svgOf('<rect width="1" height="1"/>'.repeat(15_000)));
    expect(svg.length).toBeLessThan(MAX_SVG_BYTES);
    const t0 = Date.now();
    const out = await processLogo(svg, { maxMonoWidth: 384 });
    expect((await sharp(out.color).metadata()).format).toBe("webp");
    expect(Date.now() - t0).toBeLessThan(5000);
  }, 15_000);

  it("un SVG chico que se multiplica al dibujar (<use> anidado) se corta a los 5 s: too_big", async () => {
    let defs = `<g id="g0">${'<path d="M0 0L100 100L0 100Z" opacity="0.5"/>'.repeat(10)}</g>`;
    for (let i = 1; i <= 7; i++) defs += `<g id="g${i}">${`<use href="#g${i - 1}"/>`.repeat(10)}</g>`;
    const svg = Buffer.from(svgOf(`<defs>${defs}</defs><use href="#g7"/>`));
    expect(svg.length).toBeLessThan(5000);
    const t0 = Date.now();
    expect(await code(svg)).toBe("too_big");
    expect(Date.now() - t0).toBeLessThan(9000);
  }, 20_000);
});

describe("createLimiter: procesamiento de logos con concurrencia limitada", () => {
  it("nunca corre más de N a la vez y atiende a todos en orden", async () => {
    const run = createLimiter(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const job = (i: number) =>
      run(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
        order.push(i);
        return i * 10;
      });
    const results = await Promise.all([0, 1, 2, 3, 4, 5].map(job));
    expect(results).toEqual([0, 10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
    expect(order).toHaveLength(6);
  });

  it("un trabajo que falla libera su lugar (no se queda trabado)", async () => {
    const run = createLimiter(1);
    await expect(run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    await expect(run(async () => Promise.reject(new Error("y")))).rejects.toThrow("y");
    expect(await run(async () => 7)).toBe(7);
  });

  it("el servicio procesa el logo dentro del limitador (como mucho 2 a la vez)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/lib/branding/service.ts", "utf8");
    expect(src).toMatch(/createLimiter\(\s*2\s*\)/);
    expect(src).toMatch(/logoSlots\(\s*\(\)\s*=>\s*processLogo/);
  });
});
