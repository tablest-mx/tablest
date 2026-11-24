"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { ComponentProps } from "react";
import { hrefWithSeries, parseSeries } from "@/lib/reports/series";

/** `Link` que conserva la serie elegida (`?s=`) al cambiar de periodo, para no perderla al navegar. */
export default function KeepSeriesLink({ href, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const raw = useSearchParams().get("s");
  return <Link href={raw ? hrefWithSeries(href, parseSeries(raw)) : href} {...rest} />;
}
