import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useT, type MessageKey } from "../i18n";
import { SettingsGroup } from "./SettingsParts";
import "../styles/claude-profile-settings.css";

interface Profile {
  id: string;
  name: string;
  provider: string;
  configDir: string;
  command: string;
  args: string[];
  enabled: boolean;
  loaded: boolean;
  hooksInstalled: boolean | null;
}

const base = "/api/claude-profiles";

function ProfileForm({ profile, busy, onSave, onCancel }: {
  profile: Profile | null;
  busy: boolean;
  onSave: (id: string, args: string[]) => void;
  onCancel: () => void;
}) {
  const t = useT();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name")).trim();
    const command = String(data.get("command")).trim();
    const argv = String(data.get("args") ?? "").split(/\r?\n/).filter(arg => arg.trim() !== "");
    if (profile) onSave(profile.id, [name, command, ...argv]);
    else onSave(String(data.get("id")).trim(), [name, String(data.get("provider")).trim(), String(data.get("root")).trim(), command, ...argv]);
  }

  return <form data-setting="claude-profile-add" onSubmit={submit}>
    <div className="claude-profile-fields">
      {!profile && <label>{t("settings.claudeProfiles.id")}<input name="id" required maxLength={32} pattern="[a-z][a-z0-9-]{0,31}" /></label>}
      <label>{t("settings.claudeProfiles.name")}<input name="name" required maxLength={80} defaultValue={profile?.name} /></label>
      {!profile && <>
        <label>{t("settings.claudeProfiles.provider")}<input name="provider" required maxLength={32} pattern="[a-z][a-z0-9-]{0,31}" /></label>
        <label>{t("settings.claudeProfiles.root")}<input name="root" required maxLength={1024} placeholder="~/.claude" /></label>
      </>}
      <label>{t("settings.claudeProfiles.command")}<input name="command" required maxLength={1024} defaultValue={profile?.command} /></label>
      <label>{t("settings.claudeProfiles.args")}<textarea name="args" rows={3} maxLength={16_384} defaultValue={profile?.args.join("\n")} /></label>
    </div>
    <div className="ig-form-actions">
      <button type="submit" className="btn" aria-disabled={busy || undefined}>{t("settings.claudeProfiles.save")}</button>
      <button type="button" className="btn" onClick={onCancel}>{t("integrations.cancel")}</button>
    </div>
  </form>;
}

export default function ClaudeProfileSettings({ startAdding = false }: { startAdding?: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(startAdding);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [editing, setEditing] = useState<Profile | "new" | null>(startAdding ? "new" : null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [note, setNote] = useState<MessageKey | null>(null);
  const [error, setError] = useState(false);

  const run = useCallback(async (action?: string, id?: string, args: string[] = []) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(false);
    setNote(null);
    try {
      if (action) {
        const response = await fetch(base, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, id, args }),
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        setEditing(null);
        setNote(data.restartRequired ? "settings.claudeProfiles.restart" : "settings.claudeProfiles.hooksChanged");
      }
      const response = await fetch(base);
      if (!response.ok) throw new Error();
      const data = await response.json();
      setProfiles(data.profiles);
    } catch {
      setError(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  useEffect(() => { if (startAdding) void run(); }, [startAdding, run]);

  return <SettingsGroup id="settings-claude-profiles" title={t("settings.claudeProfiles.title")} list={false}>
    <button type="button" className="btn" aria-expanded={open} onClick={() => {
      setOpen(!open);
      if (!open) void run();
    }}>{t("settings.claudeProfiles.manage")}</button>
    {open && <div className="claude-profile-options" aria-busy={busy}>
      <p>{t("settings.claudeProfiles.note")}</p>
      {error && <p role="alert">{t("settings.claudeProfiles.error")}</p>}
      {note && <p role="status">{t(note)}</p>}
      <div className="ig-form-actions">
        <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => void run()}>{t("integrations.retry")}</button>
        <button type="button" className="btn" onClick={() => setEditing("new")}>{t("settings.claudeProfiles.add")}</button>
      </div>
      {editing && <ProfileForm key={editing === "new" ? "new" : editing.id}
        profile={editing === "new" ? null : editing} busy={busy}
        onCancel={() => setEditing(null)}
        onSave={(id, args) => void run(editing === "new" ? "add" : "update", id, args)} />}
      {profiles.map(profile => <section className="settings-list" key={profile.id} aria-label={profile.name}>
        <strong>{profile.name}</strong> · {profile.provider}
        <p>{t(profile.enabled ? "settings.claudeProfiles.enabled" : "settings.claudeProfiles.disabled")}
          {" · "}{t(profile.hooksInstalled === null ? "settings.claudeProfiles.hooksUnknown"
            : profile.hooksInstalled ? "settings.claudeProfiles.hooksReady" : "settings.claudeProfiles.hooksMissing")}
          {" · "}{t(profile.loaded ? "settings.claudeProfiles.loaded" : "settings.claudeProfiles.notLoaded")}
        </p>
        <div className="ig-form-actions">
          <button type="button" className="btn" onClick={() => setEditing(profile)}>{t("settings.claudeProfiles.edit")}</button>
          <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => void run(profile.enabled ? "disable" : "enable", profile.id)}>
            {t(profile.enabled ? "settings.claudeProfiles.disable" : "settings.claudeProfiles.enable")}
          </button>
          <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => void run("install", profile.id)}>{t("settings.claudeProfiles.install")}</button>
          <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => void run("remove", profile.id)}>{t("settings.claudeProfiles.remove")}</button>
          <button type="button" className="btn" aria-disabled={busy || undefined} onClick={() => {
            if (!inFlight.current && window.confirm(t("settings.claudeProfiles.confirmForget"))) void run("forget", profile.id);
          }}>{t("settings.claudeProfiles.forget")}</button>
        </div>
      </section>)}
    </div>}
  </SettingsGroup>;
}
