import Image from "next/image";
import { APP_NAME, APP_TAGLINE } from "@/config/app";

/**
 * Logo de la plataforma. El archivo ya trae el eslogan; el texto alternativo lo dice
 * completo para lectores de pantalla. Fondo opaco claro: se recorta en un contenedor redondeado
 * para que se vea bien también en el tema oscuro. `lg` para entrada/acceso, `sm` para rincones.
 */
export default function BrandLogo({ size = "lg", priority = false }: { size?: "sm" | "lg"; priority?: boolean }) {
  return (
    <div className={`${size === "lg" ? "w-full max-w-[260px]" : "w-28 max-w-full"} overflow-hidden rounded-xl`}>
      <Image
        src="/brand/table-st-logo.webp"
        width={1536}
        height={1024}
        alt={`${APP_NAME} — ${APP_TAGLINE}`}
        priority={priority}
        sizes={size === "lg" ? "260px" : "112px"}
        className="h-auto w-full"
      />
    </div>
  );
}
