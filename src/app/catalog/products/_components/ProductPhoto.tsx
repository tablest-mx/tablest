"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { fileInput } from "@/components/ui/classes";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { removeProductImage, setProductImage } from "../../image-actions";
import { btn, errorText, type Res } from "./ui";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Foto del producto: subir (JPEG/PNG/WebP, 5 MB) o quitar. */
export default function ProductPhoto({
  orgId,
  productId,
  name,
  imageUrl,
}: {
  orgId: string;
  productId: string;
  name: string;
  imageUrl: string | null;
}) {
  const t = useTranslations("catalog.products.photo");
  const tErr = useTranslations("catalog.errors");
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const show = (res: Res, rejected?: boolean) => {
    if (res.ok) setError(null);
    else setError(rejected && res.error === "invalid" ? t("rejected") : tErr(catalogErrorKey(res.error)));
  };

  const upload = (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setError(t("tooLarge"));
      return;
    }
    setError(null);
    const fd = new FormData();
    fd.set("file", file);
    startTransition(async () => {
      show(await setProductImage(productId, fd, orgId), true);
      if (fileRef.current) fileRef.current.value = "";
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      {imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={imageUrl} alt={t("alt", { name })} className="h-24 w-24 rounded-lg object-cover" />
      ) : (
        <span className="flex h-24 w-24 items-center justify-center rounded-lg border border-dashed border-line text-center text-xs text-ink-3">
          {t("none")}
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          aria-label={t("choose")}
          disabled={pending}
          className={fileInput}
          onChange={(e) => upload(e.target.files?.[0])}
        />
        <span className="text-xs text-ink-3" role={pending ? "status" : undefined}>
          {pending ? t("uploading") : t("hint")}
        </span>
      </div>
      {imageUrl && (
        <button
          type="button"
          className={btn}
          disabled={pending}
          onClick={() => {
            setError(null);
            startTransition(async () => show(await removeProductImage(productId, orgId)));
          }}
        >
          {t("remove")}
        </button>
      )}
      {error && (
        <p role="alert" className={`basis-full ${errorText}`}>
          {error}
        </p>
      )}
    </div>
  );
}
