"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { groupsNotice, noticeForActive } from "@/lib/catalog/product-ui";
import { setProductGroupsAction } from "../../actions";
import { btn, errorText, warnText } from "./ui";

export type GroupChoice = { id: string; name: string; active: boolean };

/** Grupos de opciones del producto: casillas + orden. Al guardar avisa si el producto se desactivó. */
export default function ProductGroups({
  orgId,
  productId,
  groups,
  attachedIds,
  active,
}: {
  orgId: string;
  productId: string;
  groups: GroupChoice[];
  attachedIds: string[];
  active: boolean;
}) {
  const t = useTranslations("catalog.products.groups");
  const tErr = useTranslations("catalog.errors");
  const [attached, setAttached] = useState(attachedIds);
  // Tras guardar, la página se vuelve a pedir al servidor: se sincroniza con lo guardado SIN
  // remontar el componente (así el aviso de "desactivado" no se pierde).
  const sig = attachedIds.join();
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) {
    setSeen(sig);
    setAttached(attachedIds);
  }
  const [error, setError] = useState<string | null>(null);
  const [rawNotice, setNotice] = useState<"saved" | "deactivated" | null>(null);
  // El aviso de "desactivado" deja de valer al reactivar el producto.
  const notice = noticeForActive(rawNotice, active);
  const root = useRef<HTMLDivElement>(null);
  // Cualquier otra acción de la ficha (clic o envío fuera de este bloque) quita el aviso.
  useEffect(() => {
    const away = (e: Event) => {
      if (root.current && e.target instanceof Node && !root.current.contains(e.target)) setNotice(null);
    };
    document.addEventListener("click", away);
    document.addEventListener("submit", away);
    return () => {
      document.removeEventListener("click", away);
      document.removeEventListener("submit", away);
    };
  }, []);
  const [pending, startTransition] = useTransition();

  const byId = new Map(groups.map((g) => [g.id, g]));
  const rest = groups.filter((g) => !attached.includes(g.id));
  const dirty = attached.join() !== attachedIds.join();

  const toggle = (id: string, on: boolean) => {
    setNotice(null);
    setAttached((a) => (on ? [...a, id] : a.filter((x) => x !== id)));
  };
  const move = (i: number, d: -1 | 1) => {
    setNotice(null);
    setAttached((a) => {
      const n = [...a];
      [n[i], n[i + d]] = [n[i + d], n[i]];
      return n;
    });
  };

  const save = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const res = await setProductGroupsAction(productId, attached, orgId);
      if (!res.ok) {
        setError(tErr(catalogErrorKey(res.error)));
        return;
      }
      setNotice(groupsNotice(res.data));
    });
  };

  const row = (id: string, i: number | null) => {
    const g = byId.get(id);
    if (!g) return null;
    return (
      <li key={id} className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 basis-40 items-center gap-2 text-sm">
          <input type="checkbox" checked={i !== null} disabled={pending} onChange={(e) => toggle(id, e.target.checked)} />
          <span className="break-words">
            {g.name}
            {!g.active && <span className="text-ink-3"> ({t("hidden")})</span>}
          </span>
        </label>
        {i !== null && (
          <>
            <button type="button" className={btn} disabled={pending || i === 0} aria-label={t("up", { name: g.name })} onClick={() => move(i, -1)}>
              ↑
            </button>
            <button
              type="button"
              className={btn}
              disabled={pending || i === attached.length - 1}
              aria-label={t("down", { name: g.name })}
              onClick={() => move(i, 1)}
            >
              ↓
            </button>
          </>
        )}
      </li>
    );
  };

  return (
    <div ref={root} className="flex flex-col gap-3">
      {groups.length === 0 ? (
        <p className="text-sm text-ink-2">{t("none")}</p>
      ) : (
        <ul aria-label={t("title")} className="flex flex-col gap-2">
          {attached.map((id, i) => row(id, i))}
          {rest.map((g) => row(g.id, null))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={btn} disabled={pending || !dirty} onClick={save}>
          {pending ? t("saving") : t("save")}
        </button>
        {notice === "saved" && <span role="status" className="text-sm">{t("saved")}</span>}
      </div>
      {notice === "deactivated" && (
        <p role="alert" className={warnText}>
          {t("deactivated")}
        </p>
      )}
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
    </div>
  );
}
