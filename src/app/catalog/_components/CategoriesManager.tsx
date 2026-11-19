"use client";

import { useTranslations } from "next-intl";
import { fileInput } from "@/components/ui/classes";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { useRef, useState, useTransition } from "react";
import {
  createCategoryAction,
  moveCategoryAction,
  setCategoryActiveAction,
  updateCategoryAction,
} from "../actions";
import { removeCategoryImage, setCategoryImage } from "../image-actions";

export type CategoryRow = {
  id: string;
  name: string;
  active: boolean;
  imageUrl: string | null;
};

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const btn = "inline-flex min-h-11 items-center justify-center rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm disabled:opacity-50";
const input = "min-h-11 rounded-lg border border-line-strong bg-surface px-3 py-2 text-base";

/** Lista editable de categorías. Los datos vienen del servidor; cada acción revalida la página. */
export default function CategoriesManager({ orgId, categories }: { orgId: string; categories: CategoryRow[] }) {
  const t = useTranslations("catalog.categories");
  const tErr = useTranslations("catalog.errors");
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [newName, setNewName] = useState("");
  const [pending, startTransition] = useTransition();
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const show = (res: { ok: boolean; error?: string }, invalidKey?: "image.rejected") => {
    if (res.ok) {
      setError(null);
      return true;
    }
    setError(invalidKey && res.error === "invalid" ? t(invalidKey) : tErr(catalogErrorKey(res.error)));
    return false;
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      if (show(await createCategoryAction({ name: newName }, orgId))) setNewName("");
    });
  };

  const rename = (id: string) => {
    setError(null);
    startTransition(async () => {
      if (show(await updateCategoryAction(id, { name: draft }, orgId))) setEditing(null);
    });
  };

  const move = (id: string, dir: "up" | "down") => {
    setError(null);
    startTransition(async () => {
      show(await moveCategoryAction(id, dir, orgId));
    });
  };

  const toggle = (c: CategoryRow) => {
    setError(null);
    startTransition(async () => {
      show(await setCategoryActiveAction(c.id, !c.active, orgId));
    });
  };

  const upload = (c: CategoryRow, file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setError(t("image.tooLarge"));
      return;
    }
    setError(null);
    const fd = new FormData();
    fd.set("file", file);
    startTransition(async () => {
      show(await setCategoryImage(c.id, fd, orgId), "image.rejected");
      const el = fileRefs.current[c.id];
      if (el) el.value = "";
    });
  };

  const removeImage = (c: CategoryRow) => {
    setError(null);
    startTransition(async () => {
      show(await removeCategoryImage(c.id, orgId));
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

      {categories.length === 0 ? (
        <p className="text-sm text-ink-2">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-3">
          {categories.map((c, i) => (
            <li
              key={c.id}
              className={`flex flex-col gap-3 rounded-xl border border-line p-3 ${c.active ? "" : "opacity-60"}`}
            >
              <div className="flex flex-wrap items-center gap-2">
                {editing === c.id ? (
                  <form
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      rename(c.id);
                    }}
                  >
                    <input
                      className={`${input} min-w-0 flex-1`}
                      aria-label={t("newName", { name: c.name })}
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
                    <span className="min-w-0 flex-1 break-words font-medium">{c.name}</span>
                    {!c.active && (
                      <span className="rounded-full border border-line px-2 py-0.5 text-xs">{t("hidden")}</span>
                    )}
                    <button
                      type="button"
                      className={btn}
                      aria-label={t("editLabel", { name: c.name })}
                      onClick={() => {
                        setError(null);
                        setEditing(c.id);
                        setDraft(c.name);
                      }}
                    >
                      {t("edit")}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className={btn}
                  disabled={pending || i === 0}
                  aria-label={t("moveUp", { name: c.name })}
                  onClick={() => move(c.id, "up")}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={pending || i === categories.length - 1}
                  aria-label={t("moveDown", { name: c.name })}
                  onClick={() => move(c.id, "down")}
                >
                  ↓
                </button>
                <button
                  type="button"
                  className={btn}
                  disabled={pending}
                  aria-label={t(c.active ? "hideLabel" : "showLabel", { name: c.name })}
                  onClick={() => toggle(c)}
                >
                  {c.active ? t("hide") : t("show")}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {c.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={c.imageUrl} alt={t("image.alt", { name: c.name })} className="h-16 w-16 rounded-lg object-cover" />
                ) : (
                  <span className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-line text-center text-xs text-ink-3">
                    {t("image.none")}
                  </span>
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
                  <input
                    ref={(el) => {
                      fileRefs.current[c.id] = el;
                    }}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    aria-label={t("image.choose", { name: c.name })}
                    disabled={pending}
                    className={fileInput}
                    onChange={(e) => upload(c, e.target.files?.[0])}
                  />
                  <span className="text-xs text-ink-3" role={pending ? "status" : undefined}>
                    {pending ? t("image.uploading") : t("image.hint")}
                  </span>
                </div>
                {c.imageUrl && (
                  <button type="button" className={btn} disabled={pending} onClick={() => removeImage(c)}>
                    {t("image.remove", { name: c.name })}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
