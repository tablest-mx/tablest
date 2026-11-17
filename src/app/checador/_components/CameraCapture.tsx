"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { CameraState } from "@/lib/clock/pad-state";

/** Lo que el teclado necesita de la cámara en el momento de checar. */
export type CameraHandle = {
  state: () => CameraState;
  /** Una foto JPEG de 640 px de ancho, o null si no hay cámara o no se pudo capturar. */
  capture: () => Promise<Blob | null>;
};

const CAPTURE_WIDTH = 640;

type Phase = "starting" | CameraState;

/**
 * Cámara opcional del checador. Solo se pide tras montar (`getUserMedia` no existe en el
 * servidor ni fuera de un contexto seguro): si no hay API, no se concede o falla, la checada
 * sigue sin foto. El flujo vive solo en este componente y se detiene al desmontar.
 */
export default function CameraCapture({ handleRef }: { handleRef: RefObject<CameraHandle | null> }) {
  const t = useTranslations("checador.camera");
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const phaseRef = useRef<Phase>("starting");
  const [phase, setPhase] = useState<Phase>("starting");

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    const set = (next: Phase) => {
      phaseRef.current = next;
      if (!cancelled) setPhase(next);
    };

    handleRef.current = {
      state: () => (phaseRef.current === "starting" ? "off" : phaseRef.current),
      capture: async () => {
        const video = videoRef.current;
        if (phaseRef.current !== "ready" || !video || video.videoWidth === 0) return null;
        const width = Math.min(CAPTURE_WIDTH, video.videoWidth);
        const height = Math.round((video.videoHeight / video.videoWidth) * width);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, width, height);
        return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));
      },
    };

    async function start() {
      // Sin API (p. ej. HTTP que no es localhost): se sigue sin cámara y sin avisar de error.
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        set("off");
        return;
      }
      try {
        const s = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: CAPTURE_WIDTH } },
          audio: false,
        });
        if (cancelled) {
          s.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = s;
        const video = videoRef.current;
        if (video) {
          video.srcObject = s;
          await video.play().catch(() => undefined);
        }
        set("ready");
      } catch (e) {
        const name = e instanceof DOMException ? e.name : "";
        set(name === "NotAllowedError" || name === "SecurityError" ? "denied" : "error");
      }
    }
    void start();

    return () => {
      cancelled = true;
      stream?.getTracks().forEach((track) => track.stop());
      handleRef.current = null;
    };
  }, [handleRef]);

  const message =
    phase === "starting" ? t("starting") : phase === "ready" ? t("ready") : phase === "off" ? null : t(phase);

  return (
    <div className="flex w-full items-center justify-center gap-3">
      <video
        ref={videoRef}
        muted
        playsInline
        aria-label={t("preview")}
        className={`h-20 w-28 rounded border border-foreground/30 bg-foreground/10 object-cover [transform:scaleX(-1)] ${
          phase === "ready" ? "" : "hidden"
        }`}
      />
      {message && <p className="text-xs opacity-80">{message}</p>}
    </div>
  );
}
