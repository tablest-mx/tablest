"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { btn, card, errorText } from "../../../_components/ui";
import type { Notice } from "./types";

type Props = {
  notice: Notice;
  /** Dueño o gerente con correo: puede vincular esta computadora. */
  canLink: boolean;
  onDismiss: () => void;
};

/**
 * Aviso del último intento. Se usa en la página y DENTRO del configurador (su capa tapa la
 * página): el mismo aviso, con `role="alert"` o `role="status"` según su gravedad.
 */
export default function NoticeView({ notice, ...rest }: Omit<Props, "notice"> & { notice: Notice | null }) {
  const ref = useRef<HTMLDivElement>(null);

  // Un aviso nuevo se acerca a la vista: dentro del configurador (que se desplaza) quedaría
  // fuera de pantalla, junto al botón que se acaba de tocar.
  useEffect(() => {
    if (notice) ref.current?.scrollIntoView({ block: "nearest" });
  }, [notice]);

  if (!notice) return null;
  return (
    <div ref={ref}>
      <NoticeBody notice={notice} {...rest} />
    </div>
  );
}

function NoticeBody({ notice, canLink, onDismiss }: Props) {
  const t = useTranslations("caja.account");
  const tErr = useTranslations("caja.errors");

  switch (notice.kind) {
    case "stale":
      return (
        <div
          role="alert"
          className={`${card} flex flex-wrap items-center justify-between gap-3 border border-warn`}
        >
          <p className="min-w-0 flex-1 font-medium">{t("staleNotice")}</p>
          <button type="button" className={btn} onClick={onDismiss}>
            {t("dismiss")}
          </button>
        </div>
      );
    case "authGone":
      return (
        <div
          role="alert"
          className={`${card} flex flex-wrap items-center justify-between gap-3 border border-warn`}
        >
          <p className="min-w-0 flex-1 font-medium">{t(`authGone.${notice.subject}`)}</p>
          <button type="button" className={btn} onClick={onDismiss}>
            {t("dismiss")}
          </button>
        </div>
      );
    case "error":
      return (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className={errorText}>{tErr(notice.key)}</p>
          {notice.key === "no_device" && canLink && (
            <Link href="/caja/link" className={`${btn} underline`}>
              {t("linkComputer")}
            </Link>
          )}
        </div>
      );
    case "rewardError":
      return (
        <p role="alert" className={errorText}>
          {t(`rewardErrors.${notice.key}`)}
        </p>
      );
    case "gone":
      return (
        <p role="alert" className={errorText}>
          {t("productGone")}
        </p>
      );
    case "busy":
      return (
        <p role="status" className="text-sm font-medium">
          {t("busyNotice")}
        </p>
      );
    case "sent":
      return (
        <p role="status" className="rounded-xl border border-line p-3 font-medium">
          {t("sentOk", { round: notice.round })}
        </p>
      );
  }
}
