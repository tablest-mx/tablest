"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";

/**
 * Logo (si hay) y nombre del restaurante. Si la imagen no carga (URL caducada, archivo borrado) se
 * oculta y queda el nombre: un fallo con el logo nunca rompe la pantalla.
 */
export default function BusinessMark({
  name,
  logoUrl,
  size = "md",
  as: Tag = "p",
}: {
  name: string;
  logoUrl: string | null;
  size?: "md" | "lg";
  as?: "p" | "h1" | "h2";
}) {
  const t = useTranslations("common");
  const [broken, setBroken] = useState(false);
  const box = size === "lg" ? "size-16" : "size-12";
  return (
    <div className="flex min-w-0 max-w-full items-center gap-3">
      {logoUrl && !broken ? (
        // eslint-disable-next-line @next/next/no-img-element -- URL firmada externa del almacenamiento
        <img
          src={logoUrl}
          alt={t("businessLogoAlt", { name })}
          onError={() => setBroken(true)}
          className={`${box} shrink-0 rounded-lg object-contain`}
        />
      ) : null}
      <Tag className={`min-w-0 break-words font-semibold ${size === "lg" ? "text-2xl" : "text-lg"}`}>{name}</Tag>
    </div>
  );
}
