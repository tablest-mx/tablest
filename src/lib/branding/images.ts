import sharp from "sharp";
import { MAX_LOGO_BYTES } from "./limits";

/**
 * Logo del restaurante (Personalización, Tarea 2): valida y normaliza lo que sube el dueño en dos
 * versiones. Puro (sin servidor ni base): entrada → { color, mono }.
 *
 * - Confía en el tipo REAL (lo que sharp decodifica), nunca en el mime declarado ni en la extensión.
 * - Admite PNG, JPG, WebP y SVG. El SVG se RASTERIZA con sharp (librsvg): nunca se guarda ni se
 *   sirve SVG del cliente. librsvg no ejecuta scripts ni manejadores (`<script>`, `onload`) y, con
 *   la entrada en memoria (sin archivo base), no carga recursos externos (http, file, @import);
 *   las pruebas lo comprueban con un servidor local. Un SVG con declaraciones `<!ENTITY>` (bomba
 *   de entidades o XXE) se rechaza antes de llegar al parser.
 * - Defensa contra bombas: tope de bytes antes de decodificar y tope de píxeles (`limitInputPixels`)
 *   leído del encabezado, sin decodificar la imagen. Un SVG de dimensiones nominales absurdas se
 *   rasteriza a tamaño normal (densidad calculada), no a su tamaño nominal.
 * - Color: WebP de a lo sumo 512 px de lado, con transparencia, sin metadatos (EXIF aplicado).
 * - Mono: PNG de 1 bit (paleta blanco/negro) para la impresora térmica: transparencia → blanco,
 *   escala de grises y tramado de Atkinson (umbral 128). Cabe en el ancho del papel (384 puntos a
 *   58 mm, 576 a 80 mm) y en `MAX_MONO_HEIGHT` de alto; nunca se amplía.
 */

export { MAX_LOGO_BYTES };
export const MAX_LOGO_SIDE = 512;
/** Alto máximo de la versión de ticket, en puntos (≈ 32 mm a 203 ppp). */
export const MAX_MONO_HEIGHT = 256;
/** Tope de píxeles al decodificar (5000 × 5000): de sobra para un logo, lejos de agotar memoria. */
const MAX_PIXELS = 25_000_000;
/** Lado mayor al que se rasteriza un SVG (alcanza para 512 de color y 576 de ticket). */
const SVG_RENDER_SIDE = 1024;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp", "svg"]);

export type MonoWidth = 384 | 576;
export type LogoErrorCode = "too_big" | "not_image" | "unsupported" | "empty";

export class LogoError extends Error {
  constructor(public readonly code: LogoErrorCode) {
    super(`logo rechazado: ${code}`);
    this.name = "LogoError";
  }
}

/** Ancho máximo de la versión monocroma según el papel: 58 mm → 384 puntos, 80 mm → 576. */
export function monoWidthFor(widthMm: 58 | 80): MonoWidth {
  return widthMm === 58 ? 384 : 576;
}

/** ¿Parece XML/SVG con declaraciones de entidades? (se mira solo si empieza con `<`). */
function hasXmlEntities(input: Buffer): boolean {
  const head = input.subarray(0, 64).toString("utf8").replace(/^﻿/, "").trimStart();
  if (!head.startsWith("<")) return false;
  return /<!ENTITY/i.test(input.toString("utf8"));
}

/** Tramado de Atkinson sobre gris de 8 bits (1 canal): devuelve solo 0 y 255. */
function atkinson(gray: Buffer, width: number, height: number): Buffer {
  const px = Float32Array.from(gray);
  const out = Buffer.alloc(width * height);
  const spread = (x: number, y: number, err: number) => {
    if (x >= 0 && x < width && y < height) px[y * width + x] += err;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const value = px[i] < 128 ? 0 : 255;
      out[i] = value;
      const err = (px[i] - value) / 8; // Atkinson reparte 6/8 del error (más contraste)
      spread(x + 1, y, err);
      spread(x + 2, y, err);
      spread(x - 1, y + 1, err);
      spread(x, y + 1, err);
      spread(x + 1, y + 1, err);
      spread(x, y + 2, err);
    }
  }
  return out;
}

/**
 * Valida y convierte el logo. Lanza `LogoError`: `empty` (vacío o no es Buffer), `too_big` (más de
 * 2 MB o más píxeles que el tope), `unsupported` (GIF, TIFF, animado, SVG con entidades…),
 * `not_image` (no se puede decodificar: archivo corrupto, cortado o que no es imagen).
 */
export async function processLogo(
  input: Buffer,
  opts: { maxMonoWidth: MonoWidth },
): Promise<{ color: Buffer; mono: Buffer }> {
  if (!Buffer.isBuffer(input) || input.length === 0) throw new LogoError("empty");
  if (input.length > MAX_LOGO_BYTES) throw new LogoError("too_big");
  if (hasXmlEntities(input)) throw new LogoError("unsupported");
  const maxMonoWidth: MonoWidth = opts.maxMonoWidth === 384 ? 384 : 576;

  try {
    // Solo el encabezado (sin decodificar): sin tope de píxeles aquí para poder reducir un SVG de
    // tamaño nominal enorme; los rasters se comprueban a mano y otra vez al decodificar.
    const meta = await sharp(input, { limitInputPixels: false, failOn: "error" }).metadata();
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new LogoError("unsupported");
    if ((meta.pages ?? 1) > 1) throw new LogoError("unsupported");
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width <= 0 || height <= 0) throw new LogoError("not_image");

    let density: number | undefined;
    if (meta.format === "svg") {
      // `meta` mide a 72 ppp: la densidad que deja el lado mayor en SVG_RENDER_SIDE.
      density = Math.min(100_000, Math.max(1, (72 * SVG_RENDER_SIDE) / Math.max(width, height)));
    } else if (width * height > MAX_PIXELS) {
      throw new LogoError("too_big");
    }
    const load = () =>
      sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error", ...(density ? { density } : {}) }).rotate();

    const color = await load()
      .resize({ width: MAX_LOGO_SIDE, height: MAX_LOGO_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 }) // sin .withMetadata(): se descarta EXIF/ICC/XMP
      .toBuffer();

    const gray = await load()
      .flatten({ background: "#ffffff" }) // transparencia → papel blanco
      .resize({ width: maxMonoWidth, height: MAX_MONO_HEIGHT, fit: "inside", withoutEnlargement: true })
      .toColourspace("b-w")
      .extractChannel(0)
      .raw()
      .toBuffer({ resolveWithObject: true });
    const bw = atkinson(gray.data, gray.info.width, gray.info.height);
    const mono = await sharp(bw, { raw: { width: gray.info.width, height: gray.info.height, channels: 1 } })
      .png({ palette: true, colours: 2, dither: 0, compressionLevel: 9 })
      .toBuffer();

    return { color, mono };
  } catch (e) {
    if (e instanceof LogoError) throw e;
    const message = e instanceof Error ? e.message : "";
    throw new LogoError(/pixel limit/i.test(message) ? "too_big" : "not_image");
  }
}
