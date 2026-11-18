import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  LogoError,
  MAX_LOGO_BYTES,
  MAX_LOGO_SIDE,
  MAX_MONO_HEIGHT,
  monoWidthFor,
  processLogo,
} from "@/lib/branding/images";
import { MAX_BUSINESS_NAME, normalizeBusinessName } from "@/lib/branding/names";

/** Personalización, Tarea 2: validación y conversión del logo (puro, sin base). */

const rgb = (w: number, h: number, background: string) =>
  sharp({ create: { width: w, height: h, channels: 3, background } });
const rgba = (w: number, h: number, alpha: number) =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r: 0, g: 0, b: 0, alpha } } });

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** PNG real de w×h (1 bit, todo ceros): pocos KB comprimido, enorme al decodificar. */
function pixelBombPng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 1;
  ihdr[9] = 0;
  const rows = Buffer.alloc((1 + Math.ceil(w / 8)) * h);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Valores distintos de los píxeles de la versión monocroma (en gris). */
async function monoValues(mono: Buffer): Promise<Set<number>> {
  const raw = await sharp(mono).toColourspace("b-w").raw().toBuffer();
  return new Set(raw);
}

async function rejects(input: Buffer, maxMonoWidth: 384 | 576 = 576): Promise<string> {
  const err = await processLogo(input, { maxMonoWidth }).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LogoError);
  return (err as LogoError).code;
}

/** La versión monocroma es PNG de 1 bit y solo blanco/negro. */
async function expectMono(mono: Buffer, maxWidth: number) {
  const meta = await sharp(mono).metadata();
  expect(meta.format).toBe("png");
  expect(meta.width).toBeLessThanOrEqual(maxWidth);
  expect(meta.height).toBeLessThanOrEqual(MAX_MONO_HEIGHT);
  // Encabezado IHDR: profundidad de 1 bit.
  expect(mono.readUInt32BE(12)).toBe(0x49484452);
  expect(mono[24]).toBe(1);
  for (const v of await monoValues(mono)) expect([0, 255]).toContain(v);
  return meta;
}

describe("processLogo: formatos válidos", () => {
  it("PNG grande: color WebP ≤ 512 px y mono PNG 1 bit ≤ 576", async () => {
    const out = await processLogo(await rgb(1200, 600, "#08B1AA").png().toBuffer(), { maxMonoWidth: 576 });
    const color = await sharp(out.color).metadata();
    expect([color.format, color.width, color.height]).toEqual(["webp", MAX_LOGO_SIDE, 256]);
    const mono = await expectMono(out.mono, 576);
    expect(mono.width).toBe(512); // 576 de ancho haría 288 de alto: el tope de alto manda
  });

  it("JPG y WebP también", async () => {
    for (const buf of [
      await rgb(300, 200, "#20272B").jpeg().toBuffer(),
      await rgb(300, 200, "#20272B").webp().toBuffer(),
    ]) {
      const out = await processLogo(buf, { maxMonoWidth: 384 });
      expect((await sharp(out.color).metadata()).format).toBe("webp");
      await expectMono(out.mono, 384);
    }
  });

  it("el ancho de la versión monocroma respeta 58 mm (384) y 80 mm (576)", async () => {
    const wide = await rgb(3000, 300, "#000000").png().toBuffer();
    expect((await expectMono((await processLogo(wide, { maxMonoWidth: 384 })).mono, 384)).width).toBe(384);
    expect((await expectMono((await processLogo(wide, { maxMonoWidth: 576 })).mono, 576)).width).toBe(576);
  });

  it("un logo muy alto no pasa del alto máximo del ticket", async () => {
    const tall = await rgb(200, 4000, "#000000").png().toBuffer();
    const meta = await expectMono((await processLogo(tall, { maxMonoWidth: 576 })).mono, 576);
    expect(meta.height).toBe(MAX_MONO_HEIGHT);
  });

  it("un logo pequeño no se amplía", async () => {
    const out = await processLogo(await rgb(64, 32, "#000000").png().toBuffer(), { maxMonoWidth: 576 });
    expect((await sharp(out.color).metadata()).width).toBe(64);
    expect((await sharp(out.mono).metadata()).width).toBe(64);
  });

  it("transparencia → fondo blanco en la versión monocroma; la de color conserva el canal alfa", async () => {
    const clear = await processLogo(await rgba(100, 100, 0).png().toBuffer(), { maxMonoWidth: 384 });
    expect(await monoValues(clear.mono)).toEqual(new Set([255]));
    expect((await sharp(clear.color).metadata()).hasAlpha).toBe(true);

    // Cuadro negro opaco al centro de un lienzo transparente: centro negro, bordes blancos.
    const logo = await rgba(100, 100, 0)
      .composite([{ input: await rgb(50, 50, "#000000").png().toBuffer(), left: 25, top: 25 }])
      .png()
      .toBuffer();
    const out = await processLogo(logo, { maxMonoWidth: 384 });
    const { data, info } = await sharp(out.mono).toColourspace("b-w").raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(100);
    expect(data[0]).toBe(255);
    expect(data[50 * 100 + 50]).toBe(0);
    expect(data[99 * 100 + 99]).toBe(255);
  });

  it("blanco y negro puros se conservan; un gris intermedio se trama (mezcla de 0 y 255)", async () => {
    const black = await processLogo(await rgb(40, 40, "#000000").png().toBuffer(), { maxMonoWidth: 384 });
    expect(await monoValues(black.mono)).toEqual(new Set([0]));
    const white = await processLogo(await rgb(40, 40, "#ffffff").png().toBuffer(), { maxMonoWidth: 384 });
    expect(await monoValues(white.mono)).toEqual(new Set([255]));
    const gray = await processLogo(await rgb(40, 40, "#555555").png().toBuffer(), { maxMonoWidth: 384 });
    expect(await monoValues(gray.mono)).toEqual(new Set([0, 255]));
  });

  it("aplica la orientación EXIF y quita los metadatos", async () => {
    const rotated = await rgb(200, 100, "#000000").jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const out = await processLogo(rotated, { maxMonoWidth: 576 });
    const meta = await sharp(out.color).metadata();
    expect([meta.width, meta.height]).toEqual([100, 200]);
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
  });
});

describe("processLogo: SVG", () => {
  let server: http.Server;
  let hits = 0;
  let base = "";
  let dir = "";
  let fileUrl = "";

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      hits++;
      res.setHeader("content-type", "image/png");
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    dir = mkdtempSync(path.join(tmpdir(), "logo-svg-"));
    const black = path.join(dir, "negro.png");
    writeFileSync(black, await rgb(50, 50, "#000000").png().toBuffer());
    fileUrl = pathToFileURL(black).href;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  it("se rasteriza: nunca sale SVG, el lado mayor queda en 512 aunque el SVG sea chico", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>';
    const out = await processLogo(Buffer.from(svg), { maxMonoWidth: 384 });
    const color = await sharp(out.color).metadata();
    expect([color.format, color.width, color.height]).toEqual(["webp", 512, 256]);
    const mono = await expectMono(out.mono, 384);
    expect(mono.width).toBe(384);
    expect(await monoValues(out.mono)).toEqual(new Set([0]));
  });

  it("un SVG con dimensiones absurdas se rasteriza a tamaño normal (no agota memoria)", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="200000" height="100000"><rect width="200000" height="100000"/></svg>';
    const out = await processLogo(Buffer.from(svg), { maxMonoWidth: 576 });
    expect((await sharp(out.color).metadata()).width).toBe(512);
  });

  it("scripts, onload, @import y referencias externas (http y file) no se ejecutan ni se cargan", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
        width="50" height="50" onload="fetch('${base}/onload')">
      <style>@import url(${base}/css); rect { fill: url(${base}/fill); }</style>
      <script>fetch('${base}/script')</script>
      <script xlink:href="${base}/script.js"/>
      <image href="${base}/img.png" x="0" y="0" width="50" height="50"/>
      <image xlink:href="${fileUrl}" x="0" y="0" width="50" height="50"/>
      <use href="${base}/sprite.svg#a"/>
      <foreignObject width="50" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${base}/frame"/></foreignObject>
    </svg>`;
    const out = await processLogo(Buffer.from(svg), { maxMonoWidth: 384 });
    await new Promise((r) => setTimeout(r, 200));
    expect(hits).toBe(0);
    // Nada se dibujó: ni la imagen local en negro (file:) ni la remota.
    expect(await monoValues(out.mono)).toEqual(new Set([255]));
  });

  it("un SVG con entidades (billion laughs / XXE) se rechaza", async () => {
    const lol =
      '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">' +
      '<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;"><!ENTITY d "&c;&c;&c;&c;&c;&c;&c;&c;&c;&c;">]>' +
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>&d;</text></svg>';
    expect(await rejects(Buffer.from(lol))).toBe("unsupported");
    const xxe =
      `<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "${fileUrl}">]>` +
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>&x;</text></svg>';
    expect(await rejects(Buffer.from(xxe))).toBe("unsupported");
  });

  it("un DOCTYPE sin entidades (como lo exportan los editores) sí entra", async () => {
    const svg =
      '<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">' +
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    const out = await processLogo(Buffer.from(svg), { maxMonoWidth: 384 });
    expect((await sharp(out.color).metadata()).format).toBe("webp");
    expect(hits).toBe(0);
  });
});

describe("processLogo: rechazos", () => {
  it("vacío", async () => {
    expect(await rejects(Buffer.alloc(0))).toBe("empty");
    const err = await processLogo("no soy un buffer" as unknown as Buffer, { maxMonoWidth: 384 }).catch((e) => e);
    expect((err as LogoError).code).toBe("empty");
  });

  it("más de 2 MB, antes de decodificar", async () => {
    expect(MAX_LOGO_BYTES).toBe(2 * 1024 * 1024);
    expect(await rejects(Buffer.alloc(MAX_LOGO_BYTES + 1))).toBe("too_big");
  });

  it("archivo que no es imagen, PNG falso y PNG cortado", async () => {
    expect(await rejects(Buffer.from("hola, no soy una imagen"))).toBe("not_image");
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("basura")]);
    expect(await rejects(fake)).toBe("not_image");
    const good = await rgb(300, 300, "#08B1AA").png({ compressionLevel: 0 }).toBuffer();
    expect(await rejects(good.subarray(0, Math.floor(good.length / 2)))).toBe("not_image");
    expect(await rejects(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><rect"))).toBe("not_image");
  });

  it("GIF, TIFF y WebP animado: formato no admitido", async () => {
    expect(await rejects(await rgb(20, 20, "#000").gif().toBuffer())).toBe("unsupported");
    expect(await rejects(await rgb(20, 20, "#000").tiff().toBuffer())).toBe("unsupported");
    // Dos cuadros distintos (los iguales se fusionan y la imagen deja de ser animada).
    const frames = [await rgb(20, 20, "#000").png().toBuffer(), await rgb(20, 20, "#fff").png().toBuffer()];
    const animated = await sharp(frames, { join: { animated: true } })
      .webp({ loop: 0, delay: [100, 100] })
      .toBuffer();
    expect((await sharp(animated).metadata()).pages).toBe(2);
    expect(await rejects(animated)).toBe("unsupported");
  });

  it("dimensiones absurdas (20000×20000) se rechazan sin decodificar ni agotar memoria", async () => {
    const bomb = pixelBombPng(20000, 20000);
    expect(bomb.length).toBeLessThan(MAX_LOGO_BYTES);
    const t0 = Date.now();
    expect(await rejects(bomb)).toBe("too_big");
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("monoWidthFor", () => {
  it("58 mm → 384 puntos, 80 mm → 576", () => {
    expect(monoWidthFor(58)).toBe(384);
    expect(monoWidthFor(80)).toBe(576);
  });
});

describe("normalizeBusinessName", () => {
  it("recorta y acepta hasta 60 caracteres (con acentos)", () => {
    expect(MAX_BUSINESS_NAME).toBe(60);
    expect(normalizeBusinessName("  Mary Kekas  ")).toBe("Mary Kekas");
    expect(normalizeBusinessName("á".repeat(60))).toBe("á".repeat(60));
    expect(normalizeBusinessName(` ${"ñ".repeat(60)} `)).toBe("ñ".repeat(60));
  });

  it("rechaza (null) lo que no es texto, vacío, largo o con caracteres invisibles", () => {
    for (const raw of [
      null,
      undefined,
      5,
      {},
      ["Mary"],
      "",
      "   ",
      "a".repeat(61),
      "Mary\nKekas",
      "a\u0007",
      "b​",
      "c‮",
      "d⁦",
      "e\u0000",
    ]) {
      expect(normalizeBusinessName(raw), JSON.stringify(raw)).toBeNull();
    }
  });
});
