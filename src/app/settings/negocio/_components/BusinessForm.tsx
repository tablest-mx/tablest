"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { btn, btnPrimary, card, errorText, field, fieldBad } from "@/components/ui/classes";
import { MAX_LOGO_BYTES } from "@/lib/branding/limits";
import { fallbackBusinessName, MAX_BUSINESS_NAME } from "@/lib/branding/names";
import type { BusinessProfile } from "@/lib/branding/types";
import { printTextLength, printTextProblem } from "@/lib/print/config";
import { removeBusinessLogoAction, saveBusinessNameAction, uploadBusinessLogoAction } from "../actions";

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");
const MB = MAX_LOGO_BYTES / (1024 * 1024);
const LOGO_REASONS = ["too_big", "not_image", "unsupported", "empty"] as const;
type Failure = "invalid" | "forbidden" | "unauthenticated" | "failed" | (typeof LOGO_REASONS)[number];
type Result = { ok: true; data: BusinessProfile } | { ok: false; error: string };
type Done = "saved" | "uploaded" | "removed";

/** El error de una acción a una llave con texto; lo desconocido cae en "failed". */
function failureKey(error: string): Failure {
  const known: string[] = ["invalid", "forbidden", "unauthenticated", ...LOGO_REASONS];
  return known.includes(error) ? (error as Failure) : "failed";
}

/**
 * Nombre comercial y logo del negocio. Las escrituras vuelven con el perfil ya leído de nuevo (URLs
 * firmadas nuevas), que es lo que se muestra. Que un botón se apague es comodidad: el servidor y la
 * base validan todo otra vez. Un fallo con la imagen nunca rompe la pantalla: se avisa en texto.
 */
export default function BusinessForm({
  orgId,
  orgName,
  initial,
}: {
  orgId: string;
  orgName: string;
  initial: BusinessProfile;
}) {
  const t = useTranslations("settings.negocio");
  const uid = useId();
  const fallback = fallbackBusinessName(orgName);
  const nameOf = (p: BusinessProfile) => p.commercialName ?? "";

  const [profile, setProfile] = useState(initial);
  const [name, setName] = useState(nameOf(initial));
  const [message, setMessage] = useState<Done | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const [busy, setBusy] = useState<"name" | "upload" | "remove" | null>(null);
  const [broken, setBroken] = useState({ color: false, mono: false });
  const [, startTransition] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const problem = printTextProblem(name, MAX_BUSINESS_NAME);
  const dirty = name.trim() !== nameOf(profile);
  const canSave = dirty && problem === null && busy === null;

  const run = (kind: "name" | "upload" | "remove", call: () => Promise<Result>, done: Done) => {
    if (busy !== null) return;
    setBusy(kind);
    setMessage(null);
    setError(null);
    startTransition(async () => {
      let r: Result;
      try {
        r = await call();
      } catch {
        r = { ok: false, error: "failed" };
      }
      if (r.ok) {
        setProfile(r.data);
        setBroken({ color: false, mono: false });
        if (kind === "name") setName(nameOf(r.data));
        setMessage(done);
      } else {
        setError(failureKey(r.error));
      }
      setBusy(null);
    });
  };

  const saveName = () => {
    if (canSave) run("name", () => saveBusinessNameAction(orgId, name), "saved");
  };

  const reject = (reason: Failure) => {
    setError(reason);
    setMessage(null);
  };

  const onFile = (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = ""; // permite elegir el mismo archivo otra vez
    if (!file) return;
    if (file.size <= 0) return reject("empty");
    if (file.size > MAX_LOGO_BYTES) return reject("too_big");
    const form = new FormData();
    form.set("orgId", orgId);
    form.set("file", file);
    run("upload", () => uploadBusinessLogoAction(form), "uploaded");
  };

  const shownName = name.trim() || fallback;
  const nameId = `${uid}-name`;
  const length = printTextLength(name);
  const logoAlt = t("logoAlt", { name: shownName });

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={nameId} className="text-sm font-semibold">
          {t("nameLabel")}
        </label>
        <p className="text-sm text-ink-2">{t("nameHint")}</p>
        <input
          id={nameId}
          type="text"
          value={name}
          placeholder={fallback}
          autoComplete="off"
          aria-invalid={problem !== null}
          aria-describedby={`${nameId}-count${problem ? ` ${nameId}-error` : ""}`}
          className={problem ? fieldBad : field}
          onChange={(e) => {
            setName(oneLine(e.target.value));
            setMessage(null);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              saveName();
            }
          }}
        />
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          {problem ? (
            <p id={`${nameId}-error`} role="alert" className={`${errorText} min-w-0 break-words`}>
              {t(`errors.name.${problem}`, { max: MAX_BUSINESS_NAME })}
            </p>
          ) : (
            <span />
          )}
          <p
            id={`${nameId}-count`}
            className={`tnum text-sm ${length > MAX_BUSINESS_NAME ? "font-semibold text-danger" : "text-ink-2"}`}
          >
            {t("counter", { count: length, max: MAX_BUSINESS_NAME })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button type="button" className={btnPrimary} disabled={!canSave} onClick={saveName}>
            {busy === "name" ? t("saving") : t("save")}
          </button>
          {message === "saved" && !dirty && (
            <p role="status" className="text-sm font-medium text-ink">
              {t("saved")}
            </p>
          )}
        </div>
      </div>

      <section aria-labelledby={`${uid}-logo`} className={`${card} flex min-w-0 flex-col gap-3`}>
        <h2 id={`${uid}-logo`} className="text-lg font-semibold">
          {t("logoTitle")}
        </h2>
        <p className="text-sm text-ink-2">{t("logoHint", { mb: MB })}</p>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
          className="sr-only"
          tabIndex={-1}
          aria-label={t("logoChoose")}
          disabled={busy !== null}
          onChange={(e) => onFile(e.target.files?.[0])}
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={btnPrimary}
            disabled={busy !== null}
            onClick={() => fileRef.current?.click()}
          >
            {busy === "upload" ? t("logoUploading") : profile.hasLogo ? t("logoReplace") : t("logoChoose")}
          </button>
          {profile.hasLogo && (
            <button
              type="button"
              className={btn}
              disabled={busy !== null}
              onClick={() => run("remove", () => removeBusinessLogoAction(orgId), "removed")}
            >
              {busy === "remove" ? t("logoRemoving") : t("logoRemove")}
            </button>
          )}
        </div>
        <div aria-live="polite" className="min-w-0">
          {message === "uploaded" && <p className="text-sm font-medium text-ink">{t("logoUploaded")}</p>}
          {message === "removed" && <p className="text-sm font-medium text-ink">{t("logoRemoved")}</p>}
        </div>
        {error && (
          <p role="alert" className={`${errorText} min-w-0 break-words`}>
            {(LOGO_REASONS as readonly string[]).includes(error)
              ? t(`errors.logo.${error}`, { mb: MB })
              : t(`errors.${error}`)}
          </p>
        )}
      </section>

      <section aria-labelledby={`${uid}-preview`} className={`${card} flex min-w-0 flex-col gap-4`}>
        <h2 id={`${uid}-preview`} className="text-lg font-semibold">
          {t("previewTitle")}
        </h2>

        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("screenPreview")}</h3>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            {profile.logoUrl && !broken.color ? (
              // Fondo claro fijo, como en las pantallas: un logo oscuro transparente no desaparece.
              <div className="size-16 shrink-0 rounded-lg bg-logo-bg p-1">
                {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada externa del almacenamiento */}
                <img
                  src={profile.logoUrl}
                  alt={logoAlt}
                  onError={() => setBroken((b) => ({ ...b, color: true }))}
                  className="size-full object-contain"
                />
              </div>
            ) : null}
            <p className="min-w-0 break-words text-xl font-semibold">{shownName}</p>
          </div>
          {!profile.hasLogo && <p className="text-sm text-ink-2">{t("noLogo")}</p>}
          {profile.hasLogo && (broken.color || !profile.logoUrl) && (
            <p role="alert" className={errorText}>
              {t("logoMissing")}
            </p>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-semibold">{t("ticketPreview")}</h3>
          <p className="text-sm text-ink-2">{t("ticketHint")}</p>
          {/* Papel: siempre blanco con tinta negra, como el ticket real, también en tema oscuro. */}
          <div
            role="region"
            aria-label={t("ticketPreview")}
            tabIndex={0}
            className="min-w-0 overflow-x-auto rounded-lg border border-line p-3"
            style={{ backgroundColor: "#fff", color: "#000" }}
          >
            <div className="mx-auto flex w-fit max-w-full flex-col items-center gap-1 text-center font-mono text-xs leading-snug">
              {profile.logoMonoUrl && !broken.mono ? (
                // eslint-disable-next-line @next/next/no-img-element -- URL firmada externa del almacenamiento
                <img
                  src={profile.logoMonoUrl}
                  alt={logoAlt}
                  onError={() => setBroken((b) => ({ ...b, mono: true }))}
                  style={{ imageRendering: "pixelated" }}
                  className="h-auto max-w-full"
                />
              ) : null}
              <div className="break-words font-bold">{shownName}</div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
