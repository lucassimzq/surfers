import { useEffect, useState } from "react";
import {
  APP_UPDATE_MODES,
  appUpdateMode,
  type AppUpdateMode,
  type AppUpdateState,
} from "../shared/types";
import type { Ctx } from "./App";
import { api } from "./api";
import { toast } from "./menu";
import { Icon } from "./ui";
import { PickRow, SetRow } from "./set-row";
import { isMac, isWindows, keys } from "./platform";

/**
 * The gear at the bottom of the sidebar. It opens Settings. An update waiting for you is in Settings, About,
 * not a dot on this button.
 */
export function SettingsGear({
  ctx,
  onSettings,
}: {
  ctx: Ctx;
  onSettings: () => void;
}) {
  useUpdatedNote(ctx.snap.appUpdate);
  return (
    <button
      className="iconbtn side-gear"
      aria-label="Settings"
      data-tip={`Settings  ${keys("⌘,")}`}
      onClick={onSettings}
    >
      <Icon name="settings" />
    </button>
  );
}

/** A new build of this app is ready to restart. Shown in Settings, About, not on the sidebar. */
export function DaemonUpdateNotice({ ctx }: { ctx: Ctx }) {
  const daemon = ctx.snap.daemon;
  const pending = daemon?.pendingUpdate;
  const swapping = !!daemon?.swapping;
  if (!pending && !swapping) return null;
  return (
    <div className="group" data-daemon-swap={swapping ? "swapping" : "pending"} style={{ marginTop: 8 }}>
      <div className="grow">
        <span className="frow-name" style={{ whiteSpace: "normal" }}>
          <b>{swapping ? "Updating Surfers…" : "Update ready"}</b>
          <span>
            {swapping
              ? "Switching to the new build."
              : "A new build is ready. It restarts once active work finishes, or you can restart now."}
          </span>
        </span>
        {!swapping && (
          <button
            type="button"
            className="btn small"
            onClick={() => void ctx.run(() => api("POST", "/api/daemon/restart-now"))}
          >
            Restart now
          </button>
        )}
      </div>
    </div>
  );
}

/** After an update: "Surfers updated to 0.2.0" once. */
function useUpdatedNote(u: AppUpdateState | undefined) {
  const up = u?.updated;
  useEffect(() => {
    if (!up || up.seen) return;
    toast(`Surfers updated to ${up.to}`);
    void api("POST", "/api/app-update/seen").catch(() => undefined);
  }, [up?.to, up?.seen]);
}

/** One line on where updates are, for Settings, About. */
function statusLine(
  u: AppUpdateState | undefined,
  mode: AppUpdateMode,
): string {
  if (!u) return "";
  switch (u.state) {
    case "checking":
      return "Checking…";
    case "available":
      return mode === "ask"
        ? `Surfers ${u.version} is out.`
        : `Surfers ${u.version} is out. Downloading soon.`;
    case "downloading":
      return `Downloading Surfers ${u.version}…${u.progress ? ` ${Math.round(u.progress * 100)}%` : ""}`;
    case "ready":
      return mode === "auto"
        ? `Surfers ${u.version} installs when you quit.`
        : `Surfers ${u.version} is ready. Restart to use it.`;
    case "installing":
      return "Restarting…";
    case "error":
      return u.error || "Couldn’t check for updates.";
    case "none":
      return "Up to date";
    default:
      return "";
  }
}

/** Settings, About: the version, how updates come, and Check now. */
export function AboutSettings({ ctx }: { ctx: Ctx }) {
  const u = ctx.snap.appUpdate;
  const mode = appUpdateMode(ctx.snap.settings, isWindows);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (busy && u?.state !== "checking") setBusy(false);
  }, [u?.state]);
  if (!u?.shell)
    return (
      <div className="group" data-about>
        <SetRow title="Version" info="This is the browser version, built from your own copy of the code. Pull and rebuild to update it.">
          <span className="sr-v">Comes with the {isMac ? "Mac" : "Windows"} app</span>
        </SetRow>
      </div>
    );
  const pick = (m: AppUpdateMode) =>
    void ctx.run(() => api("PATCH", "/api/settings", { appUpdates: m }));
  const line = statusLine(u, mode);
  const modes = APP_UPDATE_MODES.filter((m) => m.id !== "auto" || !isWindows);
  const canInstall =
    (u.state === "available" && mode === "ask") ||
    (u.state === "ready" && mode !== "auto");
  return (
    <div className="group" data-about>
      <SetRow title={`Surfers ${u.current}`}>
        <span className={"sr-v" + (u.state === "error" ? " bad" : "")} role="status" data-update-line={u.state || ""}>{line}</span>
        {canInstall ? (
          <button className="btn small" onClick={() => void ctx.run(() => api("POST", "/api/app-update/install"))}>
            {u.state === "ready" ? "Restart now" : "Update"}
          </button>
        ) : (
          <button
            className="btn small quiet"
            disabled={busy || u.state === "checking" || u.state === "downloading" || u.state === "installing"}
            onClick={() => (setBusy(true), void ctx.run(() => api("POST", "/api/app-update/check")))}
          >
            Check for updates
          </button>
        )}
      </SetRow>
      <PickRow
        title="Install updates"
        info={modes.map((m) => <span key={m.id} className="sr-p"><b>{m.label}</b> {m.line}</span>)}
        value={mode}
        options={modes}
        onPick={(m) => pick(m as AppUpdateMode)}
      />
    </div>
  );
}
