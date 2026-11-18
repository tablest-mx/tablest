import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/**
 * Rasteriza un SVG en un PROCESO HIJO de Node con tiempo límite duro (Personalización, revisión G1).
 *
 * Por qué un proceso aparte: librsvg (dentro de sharp) dibuja en bloques grandes y no revisa el
 * `timeout` de sharp mientras dibuja; un SVG de pocos KB con `<use>` anidados o filtros repetidos
 * tarda minutos (medido: con `.timeout({ seconds: 2 })` siguió 23 s; con `<use>` anidados, sin
 * fin). Un hilo (`worker_threads`) no sirve: terminarlo no detiene el trabajo nativo de libvips.
 * Matar el proceso hijo sí lo detiene y devuelve su memoria al sistema.
 *
 * Entrada por stdin, PNG por stdout. El hijo carga `sharp` desde el `node_modules` del directorio de
 * trabajo (el mismo que usa la app). Nunca lanza otra cosa que `SvgRasterError`.
 */

export type SvgRasterFailure = "timeout" | "invalid";

export class SvgRasterError extends Error {
  constructor(public readonly reason: SvgRasterFailure) {
    super(`svg: ${reason}`);
    this.name = "SvgRasterError";
  }
}

/** Tope de la salida (PNG de a lo sumo `side`×`side`): de sobra; más es señal de algo raro. */
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

// Código del hijo: lee el SVG, mide a 72 ppp y lo dibuja con el lado mayor en LOGO_SVG_SIDE.
const CHILD = `
const sharp = require("sharp");
sharp.concurrency(1);
const side = Number(process.env.LOGO_SVG_SIDE) || 512;
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", async () => {
  try {
    const input = Buffer.concat(chunks);
    const meta = await sharp(input, { limitInputPixels: false, failOn: "error" }).metadata();
    if (meta.format !== "svg" || !(meta.width > 0) || !(meta.height > 0)) process.exit(3);
    const density = Math.min(100000, Math.max(1, (72 * side) / Math.max(meta.width, meta.height)));
    const out = await sharp(input, { density, limitInputPixels: 25000000, failOn: "error" })
      .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 1 })
      .toBuffer();
    process.stdout.write(out, () => process.exit(0));
  } catch {
    process.exit(2);
  }
});
`;

export function rasterizeSvg(svg: Buffer, opts: { side: number; timeoutMs: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err: SvgRasterError | null, out?: Buffer) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        child.kill("SIGKILL");
        reject(err);
      } else resolve(out!);
    };

    const child: ChildProcessByStdio<Writable, Readable, null> = spawn(process.execPath, ["-e", CHILD], {
      cwd: process.cwd(),
      // Entorno mínimo: el hijo no necesita (ni recibe) secretos de la app.
      env: {
        NODE_ENV: "production",
        PATH: process.env.PATH ?? "",
        SYSTEMROOT: process.env.SYSTEMROOT ?? "",
        LOGO_SVG_SIDE: String(opts.side),
      },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const timer = setTimeout(() => finish(new SvgRasterError("timeout")), opts.timeoutMs);

    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_OUTPUT_BYTES) return finish(new SvgRasterError("invalid"));
      chunks.push(c);
    });
    child.on("error", () => finish(new SvgRasterError("invalid")));
    child.on("close", (exitCode: number | null) => {
      if (exitCode === 0 && size > 0) finish(null, Buffer.concat(chunks));
      else finish(new SvgRasterError("invalid"));
    });
    child.stdin.on("error", () => {}); // el hijo puede salir antes de leer todo
    child.stdin.end(svg);
  });
}
