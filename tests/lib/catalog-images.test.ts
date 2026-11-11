import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { catalogImageUrl, isCatalogImagePath } from "@/lib/catalog/image-url";
import { ImageError, processImage } from "@/lib/catalog/images";

const solid = (w: number, h: number) => ({
  create: { width: w, height: h, channels: 3 as const, background: { r: 200, g: 30, b: 30 } },
});

const jpeg = (w: number, h: number) => sharp(solid(w, h)).jpeg().toBuffer();
const png = (w: number, h: number) => sharp(solid(w, h)).png().toBuffer();

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function pixelBombPng(w: number, h: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 1; // 1 bit
  ihdr[9] = 0; // gris
  const row = Buffer.alloc(1 + Math.ceil(w / 8)); // filtro 0 + ceros
  const rows = Buffer.alloc(row.length * h);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function rejects(input: Buffer, mime = "image/jpeg") {
  const err = await processImage(input, mime).then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ImageError);
  return err as ImageError;
}

describe("processImage", () => {
  it("una imagen de 2000x1000 queda en 800x400 y es WebP", async () => {
    const out = await processImage(await jpeg(2000, 1000), "image/jpeg");
    expect([out.width, out.height]).toEqual([800, 400]);
    const meta = await sharp(out.webp).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([800, 400]);
  });

  it("una imagen de 300x200 no se amplía", async () => {
    const out = await processImage(await png(300, 200), "image/png");
    expect([out.width, out.height]).toEqual([300, 200]);
  });

  it("aplica la orientación EXIF y quita los metadatos", async () => {
    // 200x100 con orientación 6 (girar 90°): debe quedar 100x200.
    const src = await sharp(solid(200, 100))
      .jpeg()
      .withExif({ IFD0: { Orientation: "6", Copyright: "secreto", Make: "Cam" } })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(src).metadata()).orientation).toBe(6);
    const out = await processImage(src, "image/jpeg");
    expect([out.width, out.height]).toEqual([100, 200]);
    const meta = await sharp(out.webp).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.icc).toBeUndefined();
    expect(meta.xmp).toBeUndefined();
    expect(out.webp.includes(Buffer.from("secreto"))).toBe(false);
  });

  it("un PNG con mime declarado image/jpeg se acepta por su tipo real", async () => {
    const out = await processImage(await png(100, 100), "image/jpeg");
    expect(out.width).toBe(100);
  });

  it("acepta WebP", async () => {
    const webp = await sharp(solid(50, 50)).webp().toBuffer();
    expect((await processImage(webp, "image/webp")).width).toBe(50);
  });

  it("un archivo de texto renombrado .jpg se rechaza", async () => {
    await rejects(Buffer.from("esto no es una imagen, solo texto"));
  });

  it("un SVG se rechaza (aunque diga ser PNG)", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
    );
    await rejects(svg, "image/png");
    await rejects(svg, "image/svg+xml");
  });

  it("un archivo vacío se rechaza", async () => {
    expect((await rejects(Buffer.alloc(0))).code).toBe("empty");
  });

  it("más de 5 MB se rechaza antes de decodificar", async () => {
    const big = Buffer.concat([await jpeg(10, 10), Buffer.alloc(6 * 1024 * 1024)]);
    expect((await rejects(big)).code).toBe("too_large");
  });

  it("una bomba de píxeles se rechaza rápido", async () => {
    // PNG válido de 20000x20000 (400 MP) a 1 bit: pesa pocos KB, decodificarlo agotaría la memoria.
    const bomb = pixelBombPng(20000, 20000);
    expect(bomb.length).toBeLessThan(5 * 1024 * 1024);
    const t = Date.now();
    await rejects(bomb, "image/png");
    expect(Date.now() - t).toBeLessThan(2000);
  });

  const frames = async () => [
    await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 10, g: 2, b: 3 } } }).png().toBuffer(),
    await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 200, g: 2, b: 3 } } }).png().toBuffer(),
  ];

  it("un GIF (animado o no) se rechaza", async () => {
    await rejects(await sharp(solid(20, 20)).gif().toBuffer(), "image/gif");
    const anim = await sharp(await frames(), { join: { animated: true } }).gif().toBuffer();
    expect((await sharp(anim).metadata()).pages).toBe(2);
    await rejects(anim, "image/gif");
  });

  it("un WebP animado se rechaza", async () => {
    const anim = await sharp(await frames(), { join: { animated: true } }).webp().toBuffer();
    expect((await sharp(anim).metadata()).pages).toBe(2);
    await rejects(anim, "image/webp");
  });

  it("un JPEG truncado se rechaza sin filtrar el mensaje de sharp", async () => {
    const full = await jpeg(400, 400);
    const err = await rejects(full.subarray(0, Math.floor(full.length / 2)));
    expect(err.message).toBe(`imagen rechazada: ${err.code}`);
  });
});

describe("catalogImageUrl", () => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321/");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-secret");

  const org = "11111111-1111-4111-8111-111111111111";
  const file = "22222222-2222-4222-8222-222222222222";

  it("construye la URL pública con la URL de Supabase y nada secreto", () => {
    const url = catalogImageUrl(`${org}/${file}.webp`)!;
    expect(url).toBe(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL!.replace(/\/+$/, "")}/storage/v1/object/public/catalog/${org}/${file}.webp`,
    );
    expect(url).not.toContain("service-secret");
  });

  it("null o ruta mal formada da null", () => {
    expect(catalogImageUrl(null)).toBeNull();
    expect(catalogImageUrl("../x.webp")).toBeNull();
    expect(catalogImageUrl(`https://evil/${org}/${file}.webp`)).toBeNull();
    expect(isCatalogImagePath(`${org}/${file}.WEBP`)).toBe(false);
  });
});
