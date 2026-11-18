"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { usePrint } from "@/app/imprimir/_components/usePrint";
import { btn, btnOn, btnPrimary, card, errorText, field, fieldBad } from "@/components/ui/classes";
import { useMounted } from "@/lib/orders/use-mounted";
import {
  MAX_PRINT_FOOTER,
  MAX_PRINT_HEADER,
  PRINT_WIDTHS,
  printTextLength,
  printTextProblem,
  type PrintConfig,
  type PrintTextProblem,
  type PrintWidth,
} from "@/lib/print/config";
import { ticketHeader } from "@/lib/print/branding";
import { pruebaUrl } from "@/lib/print/frame";
import { buildTestTicket } from "@/lib/print/test-ticket";
import { colsFor } from "@/lib/print/ticket";
import { savePrintConfigAction } from "../actions";

/** Una sola línea: el salto de línea no vale en el ticket, así que al escribir o pegar pasa a espacio. */
const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");

type SaveError = "invalid" | "forbidden" | "unauthenticated" | "failed";

/**
 * Ajustes de impresión: ancho del papel (58/80 mm), encabezado (hasta 60) y pie (hasta 120) con
 * contador y errores a la vista, vista previa con las mismas funciones (y la misma precedencia de
 * encabezado: nombre comercial > encabezado > nombre del negocio) que arman el ticket y botón
 * de prueba (abre `/imprimir/prueba` en el marco oculto de `usePrint`). Que el botón de guardar se
 * apague es comodidad: el servidor y la base validan todo otra vez.
 */
export default function PrintSettingsForm({
  orgId,
  initial,
  commercialName,
  fallbackName,
}: {
  orgId: string;
  initial: PrintConfig;
  /** Nombre comercial guardado (Ajustes > Negocio), o null. Si existe, manda sobre el encabezado. */
  commercialName: string | null;
  /** Nombre del negocio (limpio): sale cuando no hay nombre comercial ni encabezado. */
  fallbackName: string;
}) {
  const t = useTranslations("settings.impresion");
  const locale = useLocale() === "en" ? "en" : "es";
  const mounted = useMounted();
  const [now] = useState(() => new Date());
  const uid = useId();

  const [saved, setSaved] = useState(initial);
  const [widthMm, setWidthMm] = useState<PrintWidth>(initial.widthMm);
  const [header, setHeader] = useState(initial.header);
  const [footer, setFooter] = useState(initial.footer);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const [pending, startTransition] = useTransition();
  const { print } = usePrint();

  const headerProblem = printTextProblem(header, MAX_PRINT_HEADER);
  const footerProblem = printTextProblem(footer, MAX_PRINT_FOOTER);
  const valid = headerProblem === null && footerProblem === null;
  const dirty = widthMm !== saved.widthMm || header.trim() !== saved.header || footer.trim() !== saved.footer;
  const canSave = dirty && valid && !pending;

  const edit = (fn: () => void) => {
    fn();
    setJustSaved(false);
    setError(null);
  };

  const save = () => {
    if (!canSave) return;
    startTransition(async () => {
      // Si la acción rechaza (red caída), se avisa aquí en vez de perder la pantalla.
      let r: Awaited<ReturnType<typeof savePrintConfigAction>>;
      try {
        r = await savePrintConfigAction(orgId, { widthMm, header, footer });
      } catch {
        r = { ok: false, error: "failed" };
      }
      if (!r.ok) {
        const e = r.error;
        setError(e === "invalid" || e === "forbidden" || e === "unauthenticated" ? e : "failed");
        setJustSaved(false);
        return;
      }
      setSaved(r.data);
      setWidthMm(r.data.widthMm);
      setHeader(r.data.header);
      setFooter(r.data.footer);
      setJustSaved(true);
      setError(null);
    });
  };

  const cols = colsFor(widthMm);
  // Antes de montar no se pinta: la hora sale en la zona del equipo, no en la del servidor.
  const lines = mounted
    ? buildTestTicket(
        { widthMm, header: ticketHeader(commercialName, header, fallbackName), footer: footer.trim(), cols },
        { locale, now },
      )
    : [];

  const textField = (
    key: "header" | "footer",
    value: string,
    set: (v: string) => void,
    max: number,
    problem: PrintTextProblem | null,
  ) => {
    const id = `${uid}-${key}`;
    const length = printTextLength(value);
    const common = {
      id,
      value,
      "aria-invalid": problem !== null,
      "aria-describedby": `${id}-count${problem ? ` ${id}-error` : ""}`,
      className: problem ? fieldBad : field,
      autoComplete: "off",
      onChange: (e: { target: { value: string } }) => edit(() => set(oneLine(e.target.value))),
    };
    return (
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={id} className="text-sm font-semibold">
          {t(`${key}Label`)}
        </label>
        <p className="text-sm text-ink-2">{t(`${key}Hint`)}</p>
        {key === "footer" ? (
          <textarea
            {...common}
            rows={3}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.preventDefault();
            }}
          />
        ) : (
          <input {...common} type="text" />
        )}
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          {problem ? (
            <p id={`${id}-error`} role="alert" className={`${errorText} min-w-0 break-words`}>
              {t(`errors.${key}.${problem}`, { max })}
            </p>
          ) : (
            <span />
          )}
          <p id={`${id}-count`} className={`tnum text-sm ${length > max ? "font-semibold text-danger" : "text-ink-2"}`}>
            {t("counter", { count: length, max })}
          </p>
        </div>
      </div>
    );
  };

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="text-sm font-semibold">{t("widthLabel")}</legend>
        <p className="text-sm text-ink-2">{t("widthHint")}</p>
        <div role="radiogroup" aria-label={t("widthLabel")} className="flex flex-wrap gap-2">
          {PRINT_WIDTHS.map((w) => (
            <label
              key={w}
              className={`${w === widthMm ? btnOn : btn} min-w-0 cursor-pointer gap-2 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent`}
            >
              <input
                type="radio"
                name={`${uid}-width`}
                value={w}
                checked={w === widthMm}
                onChange={() => edit(() => setWidthMm(w))}
                className="size-5 accent-accent"
              />
              <span>{t("widthOption", { mm: w, cols: colsFor(w) })}</span>
            </label>
          ))}
        </div>
      </fieldset>

      {textField("header", header, setHeader, MAX_PRINT_HEADER, headerProblem)}
      {textField("footer", footer, setFooter, MAX_PRINT_FOOTER, footerProblem)}

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btnPrimary} disabled={!canSave} onClick={save}>
          {pending ? t("saving") : t("save")}
        </button>
        {justSaved && !dirty && (
          <p role="status" className="text-sm font-medium text-ink">
            {t("saved")}
          </p>
        )}
        {error && (
          <p role="alert" className={`${errorText} min-w-0 break-words`}>
            {t(`errors.${error}`)}
          </p>
        )}
      </div>

      <section aria-labelledby={`${uid}-preview`} className={`${card} flex min-w-0 flex-col gap-3`}>
        <h2 id={`${uid}-preview`} className="text-lg font-semibold">
          {t("previewTitle")}
        </h2>
        <p className="text-sm text-ink-2">{t("previewHint")}</p>
        {/* Si el ticket es más ancho que la pantalla, se desliza aquí dentro: la página no se desborda. */}
        <div
          role="region"
          aria-label={t("previewTitle")}
          tabIndex={0}
          className="min-w-0 overflow-x-auto rounded-lg border border-line bg-surface p-3"
        >
          <div data-preview="" className="mx-auto font-mono text-xs leading-snug text-ink" style={{ width: `${cols}ch` }}>
            {lines.map((l, i) => (
              <div
                key={i}
                className={[
                  "min-h-[1.25em] whitespace-pre",
                  l.style === "bold" || l.style === "big" ? "font-bold" : "",
                  l.align === "center" ? "text-center" : l.align === "right" ? "text-right" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                style={l.style === "big" ? { fontSize: "2em", lineHeight: 1.1 } : undefined}
              >
                {l.text}
              </div>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={btn} disabled={dirty || !valid} onClick={() => print(pruebaUrl(orgId))}>
            {t("testButton")}
          </button>
          {dirty && <p className="min-w-0 text-sm text-ink-2">{t("testNeedsSave")}</p>}
        </div>
        <p className="text-sm text-ink-2">{t("guide")}</p>
      </section>
    </div>
  );
}
