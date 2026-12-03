"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { btn, btnPrimary, card, errorText, field } from "@/app/caja/_components/ui";
import type { LinkableMember, StaffRow } from "@/lib/clock/service";
import { clockPinInputProps, newPinError, staffFormError, teamErrorKey } from "@/lib/clock/team-view";
import { createBusyGuard } from "@/lib/orders/account-state";
import {
  listLinkableMembersAction,
  listStaffAction,
  setStaffActiveAction,
  setStaffPinAction,
  upsertStaffAction,
} from "../../actions";

type Panel = { id: string; kind: "edit" | "pin" } | null;
type Fail = { error: string };

/**
 * Alta, edición, baja y cambio de PIN de las personas que checan. El PIN solo se escribe: nunca
 * se lee ni se muestra después de guardarlo (la base solo guarda su hash). Cada acción relee la
 * lista; una a la vez (guardia síncrona + `pending`).
 */
export default function StaffManager({
  initialStaff,
  initialMembers,
}: {
  initialStaff: StaffRow[];
  initialMembers: LinkableMember[];
}) {
  const t = useTranslations("equipo.staff");
  const tErr = useTranslations("equipo.errors");
  const [staff, setStaff] = useState(initialStaff);
  const [members, setMembers] = useState(initialMembers);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  // Fila donde se muestra el aviso (null = arriba, junto al alta): así se ve sin subir la página.
  const [msgRow, setMsgRow] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [guard] = useState(createBusyGuard);

  // formulario de alta
  const [name, setName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [pin, setPin] = useState("");
  const [memberId, setMemberId] = useState("");
  const [showPin, setShowPin] = useState(false);

  // paneles de fila
  const [editName, setEditName] = useState("");
  const [editRole, setEditRole] = useState("");
  const [editMember, setEditMember] = useState("");
  const [unlink, setUnlink] = useState(false);
  const [newPin, setNewPin] = useState("");
  const [showNewPin, setShowNewPin] = useState(false);

  const fail = (r: Fail, pinFlow: boolean) =>
    setError(pinFlow && r.error === "conflict" ? t("pinTaken") : tErr(teamErrorKey(r.error)));

  /** Una a la vez; al terminar relee personas y cuentas enlazables. Los fallos de relectura se avisan. */
  const run = (work: () => Promise<boolean>, row: string | null = null) => {
    if (!guard.tryAcquire()) return;
    setMsgRow(row);
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        if (!(await work())) return;
        const [s, m] = await Promise.all([listStaffAction(), listLinkableMembersAction()]);
        if (s.ok) setStaff(s.data);
        else setError(tErr(teamErrorKey(s.error)));
        if (m.ok) setMembers(m.data);
        else if (s.ok) setError(tErr(teamErrorKey(m.error)));
      } catch {
        setError(tErr("failed"));
      } finally {
        guard.release();
      }
    });
  };

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    const bad = staffFormError({ name, pin, creating: true });
    if (bad) {
      setMsgRow(null);
      setError(t(bad === "name" ? "nameError" : "pinError"));
      return;
    }
    const who = name.trim();
    run(async () => {
      const r = await upsertStaffAction({
        id: null,
        name,
        roleTitle: roleTitle.trim() === "" ? null : roleTitle,
        membershipId: memberId || null,
        pin,
      });
      if (!r.ok) {
        fail(r, true);
        return false;
      }
      setName("");
      setRoleTitle("");
      setPin("");
      setMemberId("");
      setShowPin(false);
      setNotice(t("pinSaved", { name: who }));
      return true;
    });
  };

  const openEdit = (p: StaffRow) => {
    setError(null);
    setNotice(null);
    setEditName(p.name);
    setEditRole(p.role_title ?? "");
    setEditMember("");
    setUnlink(false);
    setPanel({ id: p.id, kind: "edit" });
  };

  const openPin = (p: StaffRow) => {
    setError(null);
    setNotice(null);
    setNewPin("");
    setShowNewPin(false);
    setPanel({ id: p.id, kind: "pin" });
  };

  const saveEdit = (e: React.FormEvent, p: StaffRow) => {
    e.preventDefault();
    if (staffFormError({ name: editName, pin: null, creating: false })) {
      setMsgRow(p.id);
      setError(t("nameError"));
      return;
    }
    run(async () => {
      const r = await upsertStaffAction({
        id: p.id,
        name: editName,
        roleTitle: editRole.trim() === "" ? null : editRole,
        // Sin enlace nuevo se conserva el actual; quitarlo es explícito (`unlink`).
        membershipId: p.membership_id ? null : editMember || null,
        pin: null,
        unlink: Boolean(p.membership_id) && unlink,
      });
      if (!r.ok) {
        fail(r, false);
        return false;
      }
      setPanel(null);
      setNotice(t("saved"));
      return true;
    }, p.id);
  };

  const savePin = (e: React.FormEvent, p: StaffRow) => {
    e.preventDefault();
    if (newPinError(newPin)) {
      setMsgRow(p.id);
      setError(t("pinError"));
      return;
    }
    run(async () => {
      const r = await setStaffPinAction({ id: p.id, pin: newPin });
      if (!r.ok) {
        fail(r, true);
        return false;
      }
      setNewPin("");
      setShowNewPin(false);
      setPanel(null);
      setNotice(t("pinSaved", { name: p.name }));
      return true;
    }, p.id);
  };

  const toggleActive = (p: StaffRow) =>
    run(async () => {
      const r = await setStaffActiveAction({ id: p.id, active: !p.active });
      if (!r.ok) {
        fail(r, false);
        return false;
      }
      if (panel?.id === p.id) setPanel(null);
      return true;
    }, p.id);

  return (
    <div className="flex min-w-0 flex-col gap-5">
      <form onSubmit={create} className={`${card} flex flex-col gap-3`} noValidate>
        <h3 className="text-lg font-medium">{t("add.title")}</h3>
        <label className="flex flex-col gap-1 text-sm">
          {t("name")}
          <input className={field} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t("roleTitle")}
          <input className={field} value={roleTitle} maxLength={60} onChange={(e) => setRoleTitle(e.target.value)} />
        </label>
        <div className="flex flex-col gap-1 text-sm">
          <label htmlFor="new-staff-pin">{t("pin")}</label>
          <div className="flex gap-2">
            <input
              id="new-staff-pin"
              className={field}
              type={showPin ? "text" : "password"}
              inputMode="numeric"
              {...clockPinInputProps("clock-code-new")}
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value)}
            />
            <button type="button" className={btn} onClick={() => setShowPin((v) => !v)} aria-pressed={showPin}>
              {showPin ? t("hidePin") : t("showPin")}
            </button>
          </div>
          <span className="text-ink-2">{t("pinHint")}</span>
        </div>
        {members.length > 0 && (
          <label className="flex flex-col gap-1 text-sm">
            {t("account")}
            <select className={field} value={memberId} onChange={(e) => setMemberId(e.target.value)}>
              <option value="">{t("noAccount")}</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.display_name}
                </option>
              ))}
            </select>
          </label>
        )}
        <div>
          <button type="submit" className={btnPrimary} disabled={pending}>
            {pending ? t("add.adding") : t("add.submit")}
          </button>
        </div>
      </form>

      {msgRow === null && <Messages error={error} notice={notice} />}

      {staff.length === 0 ? (
        <p>{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="flex flex-col gap-2">
          {staff.map((p) => (
            <li key={p.id} className={`${card} flex min-w-0 flex-col gap-3 ${p.active ? "" : "opacity-70"}`}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="min-w-0 break-words text-lg font-medium">{p.name}</span>
                {p.role_title && <span className="min-w-0 break-words text-sm text-ink-2">{p.role_title}</span>}
                {p.membership_id && <span className="text-xs text-ink-2">{t("linked")}</span>}
                {!p.active && (
                  <span className="rounded-full border border-line px-2 py-0.5 text-xs">{t("inactiveTag")}</span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btn} disabled={pending} onClick={() => openEdit(p)}>
                  {t("edit")}
                </button>
                <button type="button" className={btn} disabled={pending} onClick={() => openPin(p)}>
                  {t("changePin")}
                </button>
                <button type="button" className={btn} disabled={pending} onClick={() => toggleActive(p)}>
                  {p.active ? t("deactivate") : t("reactivate")}
                </button>
              </div>

              {msgRow === p.id && <Messages error={error} notice={notice} />}

              {panel?.id === p.id && panel.kind === "edit" && (
                <form onSubmit={(e) => saveEdit(e, p)} className="flex flex-col gap-3" noValidate>
                  <label className="flex flex-col gap-1 text-sm">
                    {t("name")}
                    <input
                      className={field}
                      value={editName}
                      maxLength={80}
                      onChange={(e) => setEditName(e.target.value)}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    {t("roleTitle")}
                    <input
                      className={field}
                      value={editRole}
                      maxLength={60}
                      onChange={(e) => setEditRole(e.target.value)}
                    />
                  </label>
                  {p.membership_id ? (
                    <div className="flex flex-col gap-2 text-sm">
                      <span>{unlink ? t("unlinked") : t("keepLink")}</span>
                      <div>
                        <button type="button" className={btn} onClick={() => setUnlink((v) => !v)}>
                          {unlink ? t("undoUnlink") : t("unlink")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    members.length > 0 && (
                      <label className="flex flex-col gap-1 text-sm">
                        {t("account")}
                        <select className={field} value={editMember} onChange={(e) => setEditMember(e.target.value)}>
                          <option value="">{t("noAccount")}</option>
                          {members.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.display_name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className={btnPrimary} disabled={pending}>
                      {pending ? t("saving") : t("save")}
                    </button>
                    <button type="button" className={btn} onClick={() => setPanel(null)}>
                      {t("cancel")}
                    </button>
                  </div>
                </form>
              )}

              {panel?.id === p.id && panel.kind === "pin" && (
                <form onSubmit={(e) => savePin(e, p)} className="flex flex-col gap-3" noValidate>
                  <div className="flex flex-col gap-1 text-sm">
                    <label htmlFor={`pin-${p.id}`}>{t("newPin")}</label>
                    <div className="flex gap-2">
                      <input
                        id={`pin-${p.id}`}
                        className={field}
                        type={showNewPin ? "text" : "password"}
                        inputMode="numeric"
                        {...clockPinInputProps("clock-code-change")}
                        maxLength={6}
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value)}
                      />
                      <button
                        type="button"
                        className={btn}
                        onClick={() => setShowNewPin((v) => !v)}
                        aria-pressed={showNewPin}
                      >
                        {showNewPin ? t("hidePin") : t("showPin")}
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="submit" className={btnPrimary} disabled={pending}>
                      {pending ? t("saving") : t("savePin")}
                    </button>
                    <button type="button" className={btn} onClick={() => setPanel(null)}>
                      {t("cancel")}
                    </button>
                  </div>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Aviso de error o de guardado; se acerca a la vista para que se vea aunque la lista sea larga. */
function Messages({ error, notice }: { error: string | null; notice: string | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || notice) ref.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  }, [error, notice]);
  if (!error && !notice) return null;
  return (
    <div ref={ref} className="flex flex-col gap-1">
      {error && (
        <p role="alert" className={errorText}>
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm font-medium">
          {notice}
        </p>
      )}
    </div>
  );
}
