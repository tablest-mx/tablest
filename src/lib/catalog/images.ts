import sharp from "sharp";

/**
 * Procesa una imagen subida: confía en el tipo REAL (lo que sharp decodifica), nunca en el
 * mime declarado ni en la extensión. Sin servidor: pura entrada → WebP.
 */

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 800;
/** Tope de píxeles al decodificar (defensa contra bombas de descompresión). */
const MAX_PIXELS = 40_000_000;
const ALLOWED_FORMATS = new Set(["jpeg", "png", "webp"]);

export type ImageErrorCode = "empty" | "too_large" | "unsupported" | "invalid";

export class ImageError extends Error {
  constructor(public readonly code: ImageErrorCode) {
    super(`imagen rechazada: ${code}`);
    this.name = "ImageError";
  }
}

/**
 * `mime` es solo informativo (se ignora a propósito). Rechaza vacíos, más de 5 MB (antes de
 * decodificar), no imágenes, SVG/GIF/otros formatos, animadas y bombas de píxeles. Aplica la
 * orientación EXIF, quita todos los metadatos, reduce a 800 px máximo sin ampliar y emite WebP.
 */
export async function processImage(
  input: Buffer,
  mime: string,
): Promise<{ webp: Buffer; width: number; height: number }> {
  void mime;
  if (!Buffer.isBuffer(input) || input.length === 0) throw new ImageError("empty");
  if (input.length > MAX_IMAGE_BYTES) throw new ImageError("too_large");
  try {
    const opts = { limitInputPixels: MAX_PIXELS, failOn: "error" as const };
    const meta = await sharp(input, opts).metadata();
    if (!meta.format || !ALLOWED_FORMATS.has(meta.format)) throw new ImageError("unsupported");
    // WebP animado: se rechaza (una foto de producto no se anima).
    if ((meta.pages ?? 1) > 1) throw new ImageError("unsupported");
    const { data, info } = await sharp(input, opts)
      .rotate() // aplica la orientación EXIF antes de quitar los metadatos
      .resize({
        width: MAX_IMAGE_SIDE,
        height: MAX_IMAGE_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 }) // sin .withMetadata(): se descarta EXIF/ICC/XMP
      .toBuffer({ resolveWithObject: true });
    return { webp: data, width: info.width, height: info.height };
  } catch (e) {
    if (e instanceof ImageError) throw e;
    throw new ImageError("invalid");
  }
}
