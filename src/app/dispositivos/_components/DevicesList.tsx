"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { btn, btnPrimary, errorBox, errorText, field } from "@/components/ui/classes";
import { useDialogFocus } from "@/components/useDialogFocus";
import { removeDeviceAction, renameDeviceAction } from "../actions";

export interface DeviceItem {
  id: string;
  name: string;
  branchName: string;
  linkedByName: string | null;
  /** Ya formateados en el servidor con la zona de la sucursal (sin desajuste al hidratar). */
  linkedAtText: string;
  lastSeenText: string;
}

const NAME_MAX = 60;

export default function DevicesList({ orgId, devices }: { orgId: string; devices: DeviceItem[] }) {
  const [removing, setRemoving] = useState<DeviceItem | null>(null);
  return (
    <>
      <ul className="flex flex-col gap-3">
        {devices.map((d) => (
          <DeviceCard key={d.id} orgId={orgId} device={d} onRemove={() => setRemoving(d)} />
        ))}
      </ul>
      {removing && <RemoveDialog orgId={orgId} device={removing} onClose={() => setRemoving(null)} />}
    </>
  );
}

function DeviceCard({ orgId, device, onRemove }: { orgId: string; device: DeviceItem; onRemove: () => void }) {
  const t = useTranslations("dispositivos");
  const router = useRouter();
  const inputId = useId();
  const errId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(device.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);

  const start = () => {
    setDraft(device.name);
    setError(null);
    setEditing(true);
  };
  const cancel = () => {
    if (busy.current) return;
    setEditing(false);
    setError(null);
  };
  const save = async () => {
    if (busy.current) return;
    const clean = draft.trim();
    const length = [...clean].length;
    if (length < 1 || length > NAME_MAX) {
      setError(t("errors.name"));
      return;
    }
    if (clean === device.name) {
      setEditing(false);
      return;
    }
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await renameDeviceAction(orgId, device.id, clean);
      if (res.ok || res.error === "not_found") {
        setEditing(false);
        router.refresh();
      } else {
        setError(t(`errors.${res.error === "invalid" ? "name" : res.error}`));
      }
    } catch {
      setError(t("errors.failed"));
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };

  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl bg-surface-2 p-4">
      {editing ? (
        <form
          className="flex min-w-0 flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor={inputId} className="text-sm font-medium">
            {t("nameLabel")}
          </label>
          <input
            id={inputId}
            value={draft}
            autoFocus
            autoComplete="off"
            disabled={saving}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errId : undefined}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancel();
            }}
            className={field}
          />
          {error && (
            <p id={errId} role="alert" className={errorText}>
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? t("saving") : t("save")}
            </button>
            <button type="button" disabled={saving} onClick={cancel} className={btn}>
              {t("cancel")}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <h2 className="min-w-0 flex-1 break-words text-lg font-semibold">{device.name}</h2>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={start} className={btn} aria-label={t("renameAria", { name: device.name })}>
              {t("rename")}
            </button>
            <button type="button" onClick={onRemove} className={btn} aria-label={t("removeAria", { name: device.name })}>
              {t("remove")}
            </button>
          </div>
        </div>
      )}
      <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="text-ink-2">{t("branch")}</dt>
        <dd className="min-w-0 break-words">{device.branchName || "—"}</dd>
        <dt className="text-ink-2">{t("linkedBy")}</dt>
        <dd className="tnum min-w-0 break-words">
          {device.linkedByName
            ? t("linkedByValue", { name: device.linkedByName, when: device.linkedAtText })
            : device.linkedAtText}
        </dd>
        <dt className="text-ink-2">{t("lastSeen")}</dt>
        <dd className="tnum min-w-0 break-words">{device.lastSeenText}</dd>
      </dl>
    </li>
  );
}

function RemoveDialog({ orgId, device, onClose }: { orgId: string; device: DeviceItem; onClose: () => void }) {
  const t = useTranslations("dispositivos");
  const router = useRouter();
  const dialogRef = useDialogFocus<HTMLDivElement>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const confirm = async () => {
    // Doble toque: el segundo llega antes de que React pinte el botón desactivado.
    if (busy.current) return;
    busy.current = true;
    setWorking(true);
    setError(null);
    try {
      const res = await removeDeviceAction(orgId, device.id);
      if (res.ok || res.error === "not_found") {
        // Ya no está (lo quitamos o lo había quitado otra persona): se recarga la lista.
        busy.current = false;
        router.refresh();
        onClose();
        return;
      }
      setError(t(`errors.${res.error === "invalid" ? "failed" : res.error}`));
    } catch {
      setError(t("errors.failed"));
    }
    busy.current = false;
    setWorking(false);
  };

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4">
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="remove-device-title"
        aria-describedby="remove-device-body"
        className="flex max-h-[95dvh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-t-xl bg-surface p-4 text-ink outline-none sm:rounded-xl"
      >
        <h2 id="remove-device-title" className="break-words text-xl font-semibold">
          {t("removeTitle", { name: device.name })}
        </h2>
        <p id="remove-device-body">{t("removeBody")}</p>
        {error && (
          <p role="alert" className={errorBox}>
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" disabled={working} onClick={onClose} className={btn}>
            {t("cancel")}
          </button>
          <button type="button" disabled={working} onClick={() => void confirm()} className={btnPrimary}>
            {working ? t("removing") : t("removeConfirm")}
          </button>
        </div>
      </div>
    </div>
  );
}
