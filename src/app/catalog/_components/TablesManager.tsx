"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import {
  createTableAction,
  moveTableAction,
  setTableActiveAction,
  updateTableAction,
} from "../actions";

export type TableRow = { id: string; name: string; active: boolean };

const btn =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-4 py-2 text-sm font-semibold text-ink disabled:opacity-50";
// Las flechas de orden son solo un símbolo: sin `min-w-11` quedan angostas para un dedo.
const arrowBtn = `${btn} min-w-11`;
const input = "min-h-11 min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-base";

/**
 * Mesas de una sucursal: crear, renombrar, ordenar y activar/desactivar. Nunca se borran (las
 * cuentas las referencian). Los datos vienen del servidor; cada acción revalida la página.
 */
export default function TablesManager({
  orgId,
  branchId,
  tables,
}: {
  orgId: string;
  branchId: string;
  tables: TableRow[];
}) {
  const t = useTranslations("catalog.tables");
  const tErr = useTranslations("catalog.errors");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [newName, setNewName] = useState("");
  const [pending, startTransition] = useTransition();

  const show = (res: { ok: boolean; error?: string }) => {
    if (res.ok) {
      setError(null);
      return true;
    }
    setError(tErr(catalogErrorKey(res.error)));
    return false;
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      if (show(await createTableAction(branchId, { name: newName }, orgId))) setNewName("");
    });
  };

  const rename = (id: string) => {
    setError(null);
    startTransition(async () => {
      if (show(await updateTableAction(branchId, id, { name: draft }, orgId))) setEditing(null);
    });
  };

  const move = (id: string, dir: "up" | "down") => {
    setError(null);
    startTransition(async () => {
      show(await moveTableAction(branchId, id, dir, orgId));
    });
  };

  const toggle = (row: TableRow) => {
    setError(null);
    startTransition(async () => {
      show(await setTableActiveAction(branchId, row.id, !row.active, orgId));
    });
  };

  return (
    <section className="flex flex-col gap-4">
      <form onSubmit={create} className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          {t("name")}
          <input
            className={input}
            value={newName}
            maxLength={120}
            required
            onChange={(e) => setNewName(e.target.value)}
          />
        </label>
        <button type="submit" disabled={pending} className={btn}>
          {pending ? t("adding") : t("add")}
        </button>
      </form>

      {error && (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}

      {tables.length === 0 ? (
        <p className="text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {tables.map((row, i) => (
            <li
              key={row.id}
              className={`flex flex-wrap items-center gap-2 rounded-xl border border-line p-3 ${row.active ? "" : "opacity-60"}`}
            >
              {editing === row.id ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    rename(row.id);
                  }}
                >
                  <input
                    className={`${input} min-w-0 flex-1`}
                    aria-label={t("newName", { name: row.name })}
                    value={draft}
                    maxLength={120}
                    required
                    autoFocus
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <button type="submit" disabled={pending} className={btn}>
                    {pending ? t("saving") : t("save")}
                  </button>
                  <button type="button" className={btn} onClick={() => setEditing(null)}>
                    {t("cancel")}
                  </button>
                </form>
              ) : (
                <>
                  <span className="min-w-0 flex-1 break-words font-medium">{row.name}</span>
                  {!row.active && (
                    <span className="rounded-full border border-line px-2 py-0.5 text-xs">{t("hidden")}</span>
                  )}
                  <button
                    type="button"
                    className={btn}
                    aria-label={t("editLabel", { name: row.name })}
                    onClick={() => {
                      setError(null);
                      setEditing(row.id);
                      setDraft(row.name);
                    }}
                  >
                    {t("edit")}
                  </button>
                </>
              )}
              <button
                type="button"
                className={arrowBtn}
                disabled={pending || i === 0}
                aria-label={t("moveUp", { name: row.name })}
                onClick={() => move(row.id, "up")}
              >
                ↑
              </button>
              <button
                type="button"
                className={arrowBtn}
                disabled={pending || i === tables.length - 1}
                aria-label={t("moveDown", { name: row.name })}
                onClick={() => move(row.id, "down")}
              >
                ↓
              </button>
              <button
                type="button"
                className={btn}
                disabled={pending}
                aria-label={t(row.active ? "hideLabel" : "showLabel", { name: row.name })}
                onClick={() => toggle(row)}
              >
                {row.active ? t("hide") : t("show")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
