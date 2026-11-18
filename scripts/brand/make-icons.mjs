// Genera los íconos de la pestaña a partir del logo de la plataforma:
//   node scripts/brand/make-icons.mjs
// Recorta la mesa con la tablet (parte superior del logo, sin el texto), la centra en un cuadrado
// con el fondo del logo y escribe src/app/icon.png (512) y src/app/favicon.ico (16/32/48, PNG dentro).
import { writeFileSync } from "node:fs";
import sharp from "sharp";

const SRC = "public/brand/table-st-logo.webp";
// Región de la mesa con la tablet y la señal en el logo de 1536x1024 (sin "Table St.").
const CROP = { left: 440, top: 80, width: 670, height: 460 };

const bg = await sharp(SRC)
  .extract({ left: 4, top: 4, width: 1, height: 1 })
  .raw()
  .toBuffer();
const background = { r: bg[0], g: bg[1], b: bg[2], alpha: 1 };

const square = async (size) =>
  sharp(SRC)
    .extract(CROP)
    .resize(size, size, { fit: "contain", background })
    .png({ compressionLevel: 9 })
    .toBuffer();

writeFileSync("src/app/icon.png", await square(512));

// ICO con imágenes PNG (admitido desde Windows Vista y por todos los navegadores).
const sizes = [16, 32, 48];
const rgba = async (size) => sharp(await square(size)).ensureAlpha().png({ compressionLevel: 9 }).toBuffer();
const images = await Promise.all(sizes.map(rgba));
const head = Buffer.alloc(6);
head.writeUInt16LE(0, 0);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(images.length, 4);
let offset = 6 + 16 * images.length;
const entries = images.map((img, i) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(sizes[i], 0);
  e.writeUInt8(sizes[i], 1);
  e.writeUInt16LE(1, 4);
  e.writeUInt16LE(32, 6);
  e.writeUInt32LE(img.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += img.length;
  return e;
});
writeFileSync("src/app/favicon.ico", Buffer.concat([head, ...entries, ...images]));
console.log("íconos generados");
