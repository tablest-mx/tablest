import sharp from "sharp";
import { MAX_LOGO_BYTES } from "./limits";
import { rasterizeSvg, SvgRasterError } from "./svg-raster";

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
 * - Defensa contra bombas: tope de bytes antes de decodificar (2 MB; 512 KB si es SVG) y tope de
 *   píxeles (`limitInputPixels`) leído del encabezado, sin decodificar la imagen. Un SVG de
 *   dimensiones nominales absurdas se rasteriza a tamaño normal (densidad calculada).
 * - Contenedores comprimidos (gzip/svgz, zip, bzip2, xz, zstd, 7z) se rechazan sin abrirlos: un svgz
 *   de 68 KB se expande a decenas de MB y saltaría la revisión de entidades. Un SVG debe ser texto
 *   que empieza con `<` (tras BOM UTF-8 y espacios); cualquier otra cosa que sharp lea como SVG
 *   (UTF-16, etc.) se rechaza.
 * - El SVG se dibuja en un proceso hijo con corte duro a los 5 s (`svg-raster.ts`); los raster usan
 *   `timeout` de sharp. La concurrencia la limita el servicio (`createLimiter`).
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
/** Peso máximo de un SVG (512 KB): un logo vectorial cabe de sobra; acota el trabajo de librsvg. */
export const MAX_SVG_BYTES = 512 * 1024;
/** Tiempo máximo de cada paso del procesamiento (y corte duro del proceso que dibuja el SVG). */
export const PROCESS_TIMEOUT_SECONDS = 5;
/** Formatos raster admitidos; el SVG llega aquí ya rasterizado a PNG. */
const RASTER_FORMATS = new Set(["jpeg", "png", "webp"]);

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

/** Firmas de contenedores comprimidos: gzip (svgz), zip, bzip2, xz, zstd y 7z. Nunca se abren. */
const COMPRESSED_MAGIC: number[][] = [
  [0x1f, 0x8b],
  [0x50, 0x4b, 0x03, 0x04],
  [0x42, 0x5a, 0x68],
  [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00],
  [0x28, 0xb5, 0x2f, 0xfd],
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
];

function isCompressed(input: Buffer): boolean {
  return COMPRESSED_MAGIC.some((m) => input.length >= m.length && m.every((b, i) => input[i] === b));
}

/** ¿Es texto que empieza con `<` (tras BOM UTF-8 y espacios)? Solo eso se trata como SVG. */
function startsAsMarkup(input: Buffer): boolean {
  let i = input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf ? 3 : 0;
  while (i < input.length && i < 4096 && (input[i] === 0x20 || input[i] === 0x09 || input[i] === 0x0a || input[i] === 0x0d)) i++;
  return input[i] === 0x3c;
}

function isTimeout(e: unknown): boolean {
  return e instanceof Error && /timeout/i.test(e.message);
}

/**
 * Valida y convierte el logo. Lanza `LogoError`: `empty` (vacío o no es Buffer), `too_big` (más de
 * 2 MB, SVG de más de 512 KB, más píxeles que el tope o más de 5 s de proceso), `unsupported` (GIF,
 * TIFF, animado, SVG con entidades, comprimido o que no empieza con `<`…), `not_image` (no se puede
 * decodificar: archivo corrupto, cortado o que no es imagen).
 *
 * Una sola decodificación: la imagen se lee una vez a lo sumo a 512 px (orientación EXIF aplicada)
 * y de ese mapa de píxeles salen la versión de color y la monocroma.
 */
export async function processLogo(
  input: Buffer,
  opts: { maxMonoWidth: MonoWidth },
): Promise<{ color: Buffer; mono: Buffer }> {
  if (!Buffer.isBuffer(input) || input.length === 0) throw new LogoError("empty");
  if (input.length > MAX_LOGO_BYTES) throw new LogoError("too_big");
  if (isCompressed(input)) throw new LogoError("unsupported");
  const maxMonoWidth: MonoWidth = opts.maxMonoWidth === 384 ? 384 : 576;

  // Lado al que se decodifica una sola vez: alcanza para el color (512) y para el ticket.
  const decodeSide = Math.max(MAX_LOGO_SIDE, maxMonoWidth);
  let source = input;
  if (startsAsMarkup(input)) {
    if (input.length > MAX_SVG_BYTES) throw new LogoError("too_big");
    if (hasXmlEntities(input)) throw new LogoError("unsupported");
    try {
      // Proceso aparte con corte duro: librsvg no respeta el timeout de sharp mientras dibuja.
      source = await rasterizeSvg(input, { side: decodeSide, timeoutMs: PROCESS_TIMEOUT_SECONDS * 1000 });
    } catch (e) {
      throw new LogoError(e instanceof SvgRasterError && e.reason === "timeout" ? "too_big" : "not_image");
    }
  }

  try {
    // Solo el encabezado (sin decodificar). Un SVG que no empezó con `<` (UTF-16, etc.) no se admite.
    const meta = await sharp(source, { limitInputPixels: false, failOn: "error" }).metadata();
    if (!meta.format || !RASTER_FORMATS.has(meta.format)) throw new LogoError("unsupported");
    if ((meta.pages ?? 1) > 1) throw new LogoError("unsupported");
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (width <= 0 || height <= 0) throw new LogoError("not_image");
    if (width * height > MAX_PIXELS) throw new LogoError("too_big");

    const decoded = await sharp(source, { limitInputPixels: MAX_PIXELS, failOn: "error" })
      .timeout({ seconds: PROCESS_TIMEOUT_SECONDS })
      .rotate()
      .resize({ width: decodeSide, height: decodeSide, fit: "inside", withoutEnlargement: true })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const raw = {
      raw: {
        width: decoded.info.width,
        height: decoded.info.height,
        channels: decoded.info.channels as 1 | 2 | 3 | 4,
      },
    };

    const color = await sharp(decoded.data, raw)
      .timeout({ seconds: PROCESS_TIMEOUT_SECONDS })
      .resize({ width: MAX_LOGO_SIDE, height: MAX_LOGO_SIDE, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90 }) // de píxeles crudos: sin EXIF/ICC/XMP
      .toBuffer();

    const gray = await sharp(decoded.data, raw)
      .timeout({ seconds: PROCESS_TIMEOUT_SECONDS })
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
    throw new LogoError(/pixel limit/i.test(message) || isTimeout(e) ? "too_big" : "not_image");
  }
}
