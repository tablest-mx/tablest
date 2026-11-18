"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { splitBoard, type KitchenCard, type KitchenStatus } from "@/lib/kitchen/board";
import type { KitchenMode } from "@/lib/kitchen/config";
import { applyStatusChange, KITCHEN_POLL_MS, nextMode, noticeKind, pollDecision } from "@/lib/kitchen/view";
import { orderErrorKey, type OrderErrorKey } from "@/lib/orders/errors";
import { useMounted } from "@/lib/orders/use-mounted";
import { usePolling } from "@/lib/orders/use-polling";
import { btn, card as panel } from "@/components/ui/classes";
import { getKitchenBoardAction, setKitchenStatusAction } from "../actions";
import type { KitchenSnapshot } from "../load";
import KitchenCardView from "./KitchenCardView";

// La hora del tablero es la del servidor: se guarda un ancla (hora del servidor y del equipo en el
// mismo instante) y se avanza con el reloj del equipo, así un reloj mal puesto no falsea los tiempos.
type Anchor = { server: number; client: number };
const CLOCK_TICK_MS = 10_000;

const subscribeNothing = () => () => {};
const subscribeFullscreen = (cb: () => void) => {
  document.addEventListener("fullscreenchange", cb);
  return () => document.removeEventListener("fullscreenchange", cb);
};

function useFullscreen() {
  const active = useSyncExternalStore(
    subscribeFullscreen,
    () => document.fullscreenElement !== null,
    () => false,
  );
  const supported = useSyncExternalStore(
    subscribeNothing,
    () => document.fullscreenEnabled === true,
    () => false,
  );
  const toggle = useCallback(() => {
    // Si el navegador lo niega (iPhone, permisos), no pasa nada: el botón solo existe donde se puede.
    const done = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    done.catch(() => {});
  }, []);
  return { active, supported, toggle };
}

/** Mantiene la pantalla encendida donde el navegador lo permite (si no, se ignora en silencio). */
function useWakeLock() {
  useEffect(() => {
    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;
    const acquire = async () => {
      try {
        if (!("wakeLock" in navigator) || document.visibilityState !== "visible") return;
        const s = await navigator.wakeLock.request("screen");
        if (cancelled) void s.release().catch(() => {});
        else sentinel = s;
      } catch {
        // Sin permiso o sin soporte: la pantalla se apaga según el equipo; el documento lo explica.
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, []);
}

type Notice = { kind: "changed" | "session" | "failed" };

/**
 * Tablero de cocina: tarjetas pendientes (la más antigua primero) y franja de entregadas. Se
 * actualiza solo con el sondeo; cada acción pasa por el servidor con la versión que vio la
 * pantalla, y si otra pantalla se adelantó (`stale`) se recarga y se avisa.
 */
export default function KitchenBoard({
  orgId,
  branchId,
  initial,
  settingsHref,
}: {
  /** Solo dueño o gerente con correo eligen negocio y sucursal; el cocinero va con `null`. */
  orgId: string | null;
  branchId: string | null;
  initial: KitchenSnapshot;
  /** Enlace a los ajustes de cocina (solo para quien puede cambiarlos). */
  settingsHref: string | null;
}) {
  const t = useTranslations("cocina");
  const mounted = useMounted();
  const [cards, setCards] = useState<KitchenCard[]>(initial.cards);
  // Sin modalidad leída al abrir no se muestra el aviso de impresora: las tarjetas mandan.
  const [mode, setMode] = useState<KitchenMode>(initial.mode ?? "screen");
  const [anchor, setAnchor] = useState<Anchor>(() => ({ server: initial.serverNow, client: Date.now() }));
  const [clientNow, setClientNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<Notice | null>(null);
  const [offline, setOffline] = useState<OrderErrorKey | null>(null);
  // Sube cuando termina una acción: un sondeo que empezó antes puede traer datos viejos y se descarta.
  const epoch = useRef(0);
  const fullscreen = useFullscreen();
  useWakeLock();

  useEffect(() => {
    const id = window.setInterval(() => setClientNow(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  const now = mounted ? anchor.server + (clientNow - anchor.client) : null;

  const { refreshNow } = usePolling(async () => {
    const started = epoch.current;
    const r = await getKitchenBoardAction(orgId, branchId);
    // Un sondeo que empezó antes de una acción trae datos viejos: no toca nada, ni el aviso.
    const decision = pollDecision(started, epoch.current, r.ok ? { ok: true } : { ok: false, error: orderErrorKey(r.error) });
    if (decision.kind === "ignore") return;
    if (decision.kind === "fail" || !r.ok) {
      const error = decision.kind === "fail" ? decision.error : "failed";
      setOffline(error);
      // Lanzar hace que el sondeo cuente el fallo y espere más antes de reintentar.
      throw new Error(error);
    }
    setOffline(null);
    setCards(r.data.cards);
    setMode((prev) => nextMode(prev, r.data.mode));
    setAnchor({ server: r.data.serverNow, client: Date.now() });
    setClientNow(Date.now());
  }, KITCHEN_POLL_MS);

  const change = (target: KitchenCard, to: KitchenStatus) => {
    const key = `${target.orderId}:${target.round}`;
    if (busy.has(key)) return;
    setBusy((s) => new Set(s).add(key));
    void (async () => {
      let r: Awaited<ReturnType<typeof setKitchenStatusAction>>;
      try {
        r = await setKitchenStatusAction(
          { orderId: target.orderId, round: target.round, status: to, expectedVersion: target.version },
          orgId,
          branchId,
        );
      } catch {
        r = { ok: false, error: "failed" };
      }
      epoch.current += 1;
      if (r.ok) {
        const { status, version } = r.data;
        setCards((cs) => applyStatusChange(cs, target, status, version, new Date().toISOString()));
        setNotice(null);
      } else {
        setNotice({ kind: noticeKind(r.error) });
      }
      setBusy((s) => {
        const next = new Set(s);
        next.delete(key);
        return next;
      });
      // Siempre se recarga: tras un éxito confirma el estado; tras un conflicto trae el de la otra pantalla.
      refreshNow();
    })();
  };

  const { open, ready } = splitBoard(cards);
  const isBusy = (c: KitchenCard) => busy.has(`${c.orderId}:${c.round}`);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="tnum text-lg font-semibold">{t("openCount", { count: open.length })}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {settingsHref && (
            <Link href={settingsHref} className={btn}>
              {t("settingsLink")}
            </Link>
          )}
          {fullscreen.supported && (
            <button type="button" className={btn} aria-pressed={fullscreen.active} onClick={fullscreen.toggle}>
              {fullscreen.active ? t("fullscreen.exit") : t("fullscreen.enter")}
            </button>
          )}
        </div>
      </div>

      {offline && (
        <p role="status" className="rounded-lg bg-danger-bg px-3 py-2 text-base font-medium text-danger">
          {noticeKind(offline) === "session" ? t("notices.session") : t("notices.offline")}{" "}
          {noticeKind(offline) === "session" && (
            <Link href="/cocina" className="inline-flex min-h-11 items-center font-semibold underline">
              {t("notices.reload")}
            </Link>
          )}
        </p>
      )}

      {notice && (
        <div
          role="alert"
          className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg bg-due-bg px-3 py-2 text-base font-medium text-warn-ink"
        >
          <p className="min-w-0 break-words">{t(`notices.${notice.kind}`)}</p>
          <button type="button" className={btn} onClick={() => setNotice(null)}>
            {t("notices.dismiss")}
          </button>
        </div>
      )}

      {mode === "printer" && (
        <div role="status" className={`${panel} flex min-w-0 flex-col items-start gap-2`}>
          <p className="break-words text-base">{t("modePrinter")}</p>
          {settingsHref && (
            <Link href={settingsHref} className="inline-flex min-h-11 items-center text-base font-semibold underline">
              {t("settingsLink")}
            </Link>
          )}
        </div>
      )}

      {open.length === 0 ? (
        <div className={`${panel} flex min-w-0 flex-col items-center gap-2 py-10 text-center`}>
          <p className="text-3xl font-semibold">{t("empty")}</p>
          <p className="text-base text-ink-2">{t("emptyHint")}</p>
        </div>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {open.map((c) => (
            <KitchenCardView key={`${c.orderId}:${c.round}`} card={c} now={now} busy={isBusy(c)} onChange={change} />
          ))}
        </ul>
      )}

      {ready.length > 0 && (
        <section aria-labelledby="kitchen-ready" className="flex min-w-0 flex-col gap-3">
          <h2 id="kitchen-ready" className="text-xl font-semibold">
            {t("readySection")}
          </h2>
          <ul className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {ready.map((c) => (
              <KitchenCardView key={`${c.orderId}:${c.round}`} card={c} now={now} busy={isBusy(c)} onChange={change} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
