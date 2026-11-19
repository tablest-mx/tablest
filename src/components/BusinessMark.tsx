"use client";

import { useState } from "react";

/**
 * Logo (si hay) y nombre del restaurante. Si la imagen no carga (URL caducada, archivo borrado) se
 * oculta y queda el nombre: un fallo con el logo nunca rompe la pantalla. El logo es decorativo
 * (`alt=""`): el nombre va al lado en texto. Va sobre un fondo claro fijo (`bg-logo-bg`, blanco en
 * los dos temas) para que un logo oscuro con transparencia no desaparezca en el tema oscuro.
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
  const [broken, setBroken] = useState(false);
  const box = size === "lg" ? "size-16" : "size-12";
  return (
    <div className="flex min-w-0 max-w-full items-center gap-3">
      {logoUrl && !broken ? (
        <div className={`${box} shrink-0 rounded-lg bg-logo-bg p-1`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada externa del almacenamiento */}
          <img src={logoUrl} alt="" onError={() => setBroken(true)} className="size-full object-contain" />
        </div>
      ) : null}
      <Tag className={`min-w-0 break-words font-semibold ${size === "lg" ? "text-2xl" : "text-lg"}`}>{name}</Tag>
    </div>
  );
}
