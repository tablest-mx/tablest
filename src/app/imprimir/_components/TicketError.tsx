"use client";

import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { notifyParent } from "./TicketView";

/** El ticket no se puede leer (sin permiso, no existe, falló la lectura): avisa al marco y lo dice. */
export default function TicketError({ errorKey }: { errorKey: string }) {
  const t = useTranslations("caja.errors");
  useEffect(() => {
    notifyParent("error");
  }, []);
  return (
    <p role="alert" data-ticket-error="" className="p-4 text-sm font-medium text-danger">
      {t(errorKey)}
    </p>
  );
}
