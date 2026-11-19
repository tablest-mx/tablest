"use client";

import { useCallback, useState, type ReactNode } from "react";
import type { PeriodKind } from "@/lib/reports/periods";
import { hrefWithSeries, parseSeries, type SeriesKey } from "@/lib/reports/series";
import type { DailyPoint, SummaryReport } from "@/lib/reports/service";
import DailyChart from "./DailyChart";
import SummaryCards from "./SummaryCards";

/**
 * Tarjetas del resumen + gráfica por día, ligadas entre sí: tocar una tarjeta cambia la serie de la
 * gráfica al instante (sin volver al servidor) y la elección queda en la URL (`?s=orders`) con la
 * API nativa del historial, así que se puede compartir o recargar. Los enlaces de periodo y los
 * menús conservan esa serie.
 */
export default function SeriesExplorer({
  summary,
  previous,
  kind,
  partial,
  daily,
  initialSeries,
  sectionError,
}: {
  summary: SummaryReport;
  previous: SummaryReport | null;
  kind: PeriodKind;
  partial: boolean;
  /** `null`: la sección no cargó. */
  daily: DailyPoint[] | null;
  /** Serie que dice la URL (ya validada en el servidor). */
  initialSeries: string;
  /** Aviso (ya traducido) para lo que no cargó. */
  sectionError: ReactNode;
}) {
  const [series, setSeries] = useState<SeriesKey>(() => parseSeries(initialSeries));

  const select = useCallback((key: SeriesKey) => {
    setSeries(key);
    try {
      const { pathname, search, hash } = window.location;
      window.history.replaceState(window.history.state, "", hrefWithSeries(`${pathname}${search}${hash}`, key));
    } catch {
      // Sin historial (entornos raros): la gráfica cambia igual, solo no queda en la URL.
    }
  }, []);

  return (
    <>
      <SummaryCards summary={summary} previous={previous} kind={kind} partial={partial} selected={series} onSelect={select} />
      {!previous && sectionError}
      {daily ? <DailyChart rows={daily} series={series} /> : sectionError}
    </>
  );
}
