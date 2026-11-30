"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getPrintQueue } from "@/app/imprimir/_components/print-manager";
import { pruebaUrl } from "@/lib/print/frame";
import { printAndWait } from "@/lib/print/queue-wait";
import {
  createStationRunner,
  HEARTBEAT_MS,
  POLL_MS,
  type RunnerState,
  type StationRunner as Runner,
} from "@/lib/print/station-runner";
import { claimJobsAction, heartbeatAction, markDoneAction, markFailedAction, retryJobAction } from "../actions";
import StationStatus from "./StationStatus";

const INITIAL: RunnerState = {
  busy: false,
  paused: false,
  connection: "ok",
  lastPrinted: null,
  errors: [],
  printedCount: 0,
};

/**
 * Monta el ciclo de la estación: reclama de uno en uno cada 5 s, late cada 15 s y manda cada
 * trabajo reclamado a la cola local de impresión de esta pestaña (la misma de la caja). La lógica
 * vive en `station-runner.ts`; aquí solo están los relojes, la visibilidad de la pestaña y la vista.
 */
export default function StationRunner(props: {
  stationId: string;
  stationName: string;
  orgId: string;
  canTest: boolean;
}) {
  const { stationId, orgId } = props;
  const [state, setState] = useState<RunnerState>(INITIAL);
  const runnerRef = useRef<Runner | null>(null);

  useEffect(() => {
    const runner = createStationRunner({
      claim: () => claimJobsAction(stationId, 1),
      print: (url) => {
        const queue = getPrintQueue();
        return queue ? printAndWait(queue, url) : Promise.resolve("error" as const);
      },
      markDone: (id) => markDoneAction(id),
      markFailed: (id, error) => markFailedAction(id, error),
      retry: (id) => retryJobAction(id),
      heartbeat: () => heartbeatAction(stationId),
      now: () => Date.now(),
    });
    runnerRef.current = runner;
    const off = runner.subscribe(() => setState(runner.getState()));
    const onVisibility = () => runner.setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    onVisibility();

    void runner.beat().then(() => runner.poll());
    const beat = setInterval(() => void runner.beat(), HEARTBEAT_MS);
    const poll = setInterval(() => void runner.poll(), POLL_MS);
    return () => {
      clearInterval(beat);
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisibility);
      off();
      runner.stop();
      runnerRef.current = null;
    };
  }, [stationId]);

  const onRetry = useCallback((jobId: string) => {
    const runner = runnerRef.current;
    if (runner) void runner.retryError(jobId).then(() => runner.poll());
  }, []);
  const onTest = useCallback(() => {
    getPrintQueue()?.enqueue(pruebaUrl(orgId));
  }, [orgId]);

  return (
    <StationStatus
      stationName={props.stationName}
      connection={state.connection}
      paused={state.paused}
      busy={state.busy}
      pendingCount={state.busy ? 1 : 0}
      printedCount={state.printedCount}
      lastPrinted={state.lastPrinted}
      errors={state.errors}
      canTest={props.canTest}
      onRetry={onRetry}
      onTest={onTest}
    />
  );
}
