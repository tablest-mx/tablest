"use client";

import { useLocale, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { describeSelection } from "@/lib/catalog/describe";
import { catalogErrorKey } from "@/lib/catalog/error-key";
import { formatCents } from "@/lib/catalog/money";
import {
  createGroupAction,
  createModifierAction,
  createSectionAction,
  moveModifierAction,
  moveSectionAction,
  renameSectionAction,
  setModifierActiveAction,
  updateGroupAction,
  updateModifierAction,
} from "../../actions";
import GroupForm from "./GroupForm";
import ModifierForm from "./ModifierForm";
import { btn, field, hiddenBadge, type Res } from "./ui";

export type SectionRow = { id: string; name: string };
export type ModifierRow = { id: string; name: string; priceCents: number; sectionId: string | null; active: boolean };
export type GroupRow = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  active: boolean;
  sections: SectionRow[];
  modifiers: ModifierRow[];
};

/** Grupos de opciones: crear/editar grupos, secciones y opciones. Cada acción revalida la página. */
export default function OptionsManager({ orgId, groups }: { orgId: string; groups: GroupRow[] }) {
  const t = useTranslations("catalog.options");
  const tErr = useTranslations("catalog.errors");
  const locale = useLocale() === "en" ? "en" : "es";
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // "g:<id>" | "s:<id>" | "m:<id>"
  const [draft, setDraft] = useState("");
  const [newSection, setNewSection] = useState<Record<string, string>>({});
  const [addingOption, setAddingOption] = useState<string | null>(null); // "<groupId>:<sectionId|none>"
  const [formKey, setFormKey] = useState(0);
  const [pending, startTransition] = useTransition();

  const finish = (res: Res) => {
    if (res.ok) {
      setError(null);
      return true;
    }
    setError(tErr(catalogErrorKey(res.error)));
    return false;
  };
  const begin = () => {
    setError(null);
    setNotice(null);
  };
  const run = (fn: () => Promise<Res>, onOk?: () => void) => {
    begin();
    startTransition(async () => {
      if (finish(await fn())) onOk?.();
    });
  };
  const edit = (key: string, text = "") => {
    begin();
    setEditing(key);
    setDraft(text);
  };

  /** Mueve una opción hasta superar a su vecina de la misma sección (el orden es del grupo entero). */
  const moveOption = (g: GroupRow, m: ModifierRow, dir: "up" | "down") => {
    const bucket = g.modifiers.filter((x) => x.sectionId === m.sectionId);
    const neighbor = bucket[bucket.indexOf(m) + (dir === "up" ? -1 : 1)];
    if (!neighbor) return;
    const steps = Math.abs(g.modifiers.indexOf(neighbor) - g.modifiers.indexOf(m));
    begin();
    startTransition(async () => {
      for (let i = 0; i < steps; i++) if (!finish(await moveModifierAction(m.id, dir, orgId))) return;
    });
  };

  const optionRow = (g: GroupRow, m: ModifierRow, bucket: ModifierRow[]) => {
    const i = bucket.indexOf(m);
    return (
      <li key={m.id} className={`flex flex-col gap-2 rounded-md border border-foreground/20 p-2 ${m.active ? "" : "opacity-60"}`}>
        {editing === `m:${m.id}` ? (
          <ModifierForm
            idPrefix={`m-${m.id}`}
            sections={g.sections}
            initial={{ name: m.name, sectionId: m.sectionId, priceCents: m.priceCents }}
            submitLabel={t("save")}
            pendingLabel={t("saving")}
            pending={pending}
            onCancel={() => setEditing(null)}
            onSubmit={(v) =>
              run(
                () =>
                  updateModifierAction(
                    m.id,
                    {
                      name: v.name,
                      ...(v.sectionId !== m.sectionId ? { sectionId: v.sectionId } : {}),
                      ...(v.sectionId === null ? { priceCents: v.priceCents } : {}),
                    },
                    orgId,
                  ),
                () => setEditing(null),
              )
            }
          />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{m.name}</span>
            {m.sectionId === null && <span className="text-sm">{formatCents(m.priceCents, locale)}</span>}
            {!m.active && <span className={hiddenBadge}>{t("hidden")}</span>}
            <button type="button" className={btn} aria-label={t("editOptionLabel", { name: m.name })} onClick={() => edit(`m:${m.id}`)}>
              {t("editOption")}
            </button>
            <button type="button" className={btn} disabled={pending || i === 0} aria-label={t("moveOptionUp", { name: m.name })} onClick={() => moveOption(g, m, "up")}>
              ↑
            </button>
            <button type="button" className={btn} disabled={pending || i === bucket.length - 1} aria-label={t("moveOptionDown", { name: m.name })} onClick={() => moveOption(g, m, "down")}>
              ↓
            </button>
            <button
              type="button"
              className={btn}
              disabled={pending}
              aria-label={t(m.active ? "hideOptionLabel" : "showOptionLabel", { name: m.name })}
              onClick={() => run(() => setModifierActiveAction(m.id, !m.active, orgId))}
            >
              {m.active ? t("hide") : t("show")}
            </button>
          </div>
        )}
      </li>
    );
  };

  const optionsBlock = (g: GroupRow, section: SectionRow | null) => {
    const bucket = g.modifiers.filter((m) => m.sectionId === (section?.id ?? null));
    const key = `${g.id}:${section?.id ?? "none"}`;
    return (
      <div className="flex flex-col gap-2">
        {bucket.length === 0 ? (
          <p className="text-sm opacity-80">{t("noOptions")}</p>
        ) : (
          <ul className="flex flex-col gap-2">{bucket.map((m) => optionRow(g, m, bucket))}</ul>
        )}
        {addingOption === key ? (
          <ModifierForm
            key={formKey}
            idPrefix={`new-${key}`}
            sections={g.sections}
            fixedSectionId={section?.id ?? null}
            initial={{ name: "", sectionId: section?.id ?? null, priceCents: null }}
            submitLabel={t("addOption")}
            pendingLabel={t("adding")}
            pending={pending}
            onCancel={() => setAddingOption(null)}
            onSubmit={(v) =>
              run(
                () =>
                  createModifierAction(
                    { groupId: g.id, sectionId: section?.id ?? null, name: v.name, priceCents: section ? 0 : v.priceCents },
                    orgId,
                  ),
                () => setFormKey((k) => k + 1),
              )
            }
          />
        ) : (
          <button
            type="button"
            className={`${btn} self-start`}
            aria-label={t("addOptionLabel", { name: section?.name ?? g.name })}
            onClick={() => {
              begin();
              setAddingOption(key);
            }}
          >
            {t("addOption")}
          </button>
        )}
      </div>
    );
  };

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-2 rounded-md border border-foreground/30 p-3">
        <h3 className="font-semibold">{t("addGroupTitle")}</h3>
        <GroupForm
          key={formKey}
          idPrefix="new-group"
          initial={{ name: "", min: "0", max: "1" }}
          submitLabel={t("addGroup")}
          pendingLabel={t("adding")}
          pending={pending}
          onSubmit={(v) => run(() => createGroupAction(v, orgId), () => setFormKey((k) => k + 1))}
        />
      </div>

      {error && (
        <p role="alert" className="text-sm font-medium text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm font-medium text-amber-800 dark:text-amber-300">
          {notice}
        </p>
      )}

      {groups.length === 0 ? (
        <p className="text-sm opacity-80">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-4">
          {groups.map((g) => (
            <li key={g.id} className={`flex flex-col gap-3 rounded-md border border-foreground/30 p-3 ${g.active ? "" : "opacity-60"}`}>
              {editing === `g:${g.id}` ? (
                <GroupForm
                  idPrefix={`group-${g.id}`}
                  initial={{ name: g.name, min: String(g.minSelect), max: String(g.maxSelect) }}
                  submitLabel={t("save")}
                  pendingLabel={t("saving")}
                  pending={pending}
                  onCancel={() => setEditing(null)}
                  onSubmit={(v) => run(() => updateGroupAction(g.id, v, orgId), () => setEditing(null))}
                />
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="min-w-0 flex-1 break-words text-lg font-semibold">{g.name}</h3>
                  <span className="text-sm">{describeSelection(g.minSelect, g.maxSelect, locale)}</span>
                  {!g.active && <span className={hiddenBadge}>{t("hidden")}</span>}
                  <button type="button" className={btn} aria-label={t("editGroupLabel", { name: g.name })} onClick={() => edit(`g:${g.id}`)}>
                    {t("editGroup")}
                  </button>
                  <button
                    type="button"
                    className={btn}
                    disabled={pending}
                    aria-label={t(g.active ? "hideGroupLabel" : "showGroupLabel", { name: g.name })}
                    onClick={() => run(() => updateGroupAction(g.id, { active: !g.active }, orgId))}
                  >
                    {g.active ? t("hide") : t("show")}
                  </button>
                </div>
              )}

              <div className="flex flex-col gap-3">
                <h4 className="text-sm font-semibold">{t("sectionsTitle")}</h4>
                {g.sections.length === 0 && <p className="text-sm opacity-80">{t("noSections")}</p>}
                {g.sections.map((s, i) => (
                  <div key={s.id} className="flex flex-col gap-2 rounded-md border border-foreground/20 p-2">
                    {editing === `s:${s.id}` ? (
                      <form
                        className="flex flex-wrap items-center gap-2"
                        onSubmit={(e) => {
                          e.preventDefault();
                          run(() => renameSectionAction(s.id, draft, orgId), () => setEditing(null));
                        }}
                      >
                        <input
                          className={`${field} min-w-0 flex-1`}
                          aria-label={t("sectionNewName", { name: s.name })}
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
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="min-w-0 flex-1 break-words font-medium">{s.name}</span>
                        <button type="button" className={btn} aria-label={t("renameSectionLabel", { name: s.name })} onClick={() => edit(`s:${s.id}`, s.name)}>
                          {t("renameSection")}
                        </button>
                        <button type="button" className={btn} disabled={pending || i === 0} aria-label={t("moveSectionUp", { name: s.name })} onClick={() => run(() => moveSectionAction(s.id, "up", orgId))}>
                          ↑
                        </button>
                        <button type="button" className={btn} disabled={pending || i === g.sections.length - 1} aria-label={t("moveSectionDown", { name: s.name })} onClick={() => run(() => moveSectionAction(s.id, "down", orgId))}>
                          ↓
                        </button>
                      </div>
                    )}
                    <p className="text-xs opacity-70">{t("priceNote")}</p>
                    {optionsBlock(g, s)}
                  </div>
                ))}
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    begin();
                    startTransition(async () => {
                      const res = await createSectionAction({ groupId: g.id, name: newSection[g.id] ?? "" }, orgId);
                      if (!finish(res)) return;
                      setNewSection((p) => ({ ...p, [g.id]: "" }));
                      const data = (res as { data?: { deactivatedProducts?: number } }).data;
                      const n = data?.deactivatedProducts ?? 0;
                      if (n > 0) setNotice(t("deactivatedProducts", { count: n }));
                    });
                  }}
                >
                  <label className="flex min-w-0 flex-1 basis-40 flex-col gap-1 text-sm">
                    {t("sectionName")}
                    <input
                      className={field}
                      aria-label={t("newSectionLabel", { name: g.name })}
                      value={newSection[g.id] ?? ""}
                      maxLength={120}
                      required
                      onChange={(e) => setNewSection((p) => ({ ...p, [g.id]: e.target.value }))}
                    />
                  </label>
                  <button type="submit" disabled={pending} className={btn}>
                    {pending ? t("adding") : t("addSection")}
                  </button>
                </form>
              </div>

              <div className="flex flex-col gap-2">
                <h4 className="text-sm font-semibold">{t("optionsTitle")}</h4>
                <p className="text-xs opacity-70">{t("withoutSection")}</p>
                {optionsBlock(g, null)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
