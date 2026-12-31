import { useEffect, useState } from "react";
import {
  APP_UPDATE_MODES,
  appUpdateMode,
  type AppUpdateMode,
  type AppUpdateState,
} from "../shared/types";
import { cutWords, jobsWord, onQuit } from "../shared/updates";
import type { Ctx } from "./App";
import { api } from "./api";
import { toast } from "./menu";
import { beforeRestart } from "./restart";
import { PickRow, SetRow } from "./set-row";
import { isMac, isWindows } from "./platform";

/** After a restart with work going on: the background server moves to the new version when that work is done. */
export function DaemonUpdateNotice({ ctx }: { ctx: Ctx }) {
  const daemon = ctx.snap.daemon;
  const pending = daemon?.pendingUpdate;
  const swapping = !!daemon?.swapping;
  if (!pending && !swapping) return null;
  return (
    <div className="group" data-daemon-swap={swapping ? "swapping" : "pending"} style={{ marginTop: 8 }}>
      <div className="grow">
        <span className="frow-name" style={{ whiteSpace: "normal" }}>
          <b>{swapping ? "Updating Surfers…" : "Almost done"}</b>
          <span>
            {swapping
              ? "Switching to the new build."
              : `The last part goes in when ${pending?.activeCount ? jobsWord(pending.activeCount) + (pending.activeCount === 1 ? " finishes" : " finish") : "the work going on finishes"}. Finishing now stops that work partway, and it picks up again after.`}
          </span>
        </span>
        {!swapping && (
          <button
            type="button"
            className="btn small"
            onClick={() => void ctx.run(() => api("POST", "/api/daemon/restart-now"))}
          >
            Finish anyway
          </button>
        )}
      </div>
    </div>
  );
}

/** After an update: "Surfers updated to 0.2.0" once. */
export function useUpdatedNote(u: AppUpdateState | undefined) {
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
  if (u.hold === "wait") return `Restarts when ${jobsWord(u.jobs || 1)} ${u.jobs === 1 ? "finishes" : "finish"}`;
  if (u.hold) return `${jobsWord(u.jobs || 1)} ${u.jobs === 1 ? "is" : "are"} working`;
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
      return `${u.version} is ready. ${onQuit(isWindows)}`.trim();
    case "installing":
      return "Restarting…";
    case "error":
      return u.version ? `Couldn’t update to ${u.version}` : "Couldn’t check for updates";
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
  const [going, setGoing] = useState(false);
  useEffect(() => {
    if (busy && u?.state !== "checking") setBusy(false);
  }, [u?.state]);
  const go = async (anyway = false) => {
    if (going) return;
    setGoing(true);
    await beforeRestart();
    await ctx.run(() => api("POST", "/api/app-update/install", { anyway }));
    setGoing(false);
  };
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
    u.state === "ready" ||
    (u.state === "error" && !!u.version);
  return (
    <div className="group" data-about>
      <SetRow
        title={`Surfers ${u.current}`}
        help={u.hold === "ask" ? cutWords(u.jobs || 1) : u.state === "error" ? u.error : undefined}
      >
        <span className={"sr-v" + (u.state === "error" ? " bad" : "")} role="status" data-update-line={u.state || ""}>{line}</span>
        {u.hold === "wait" ? (
          <button className="btn small quiet" onClick={() => void ctx.run(() => api("POST", "/api/app-update/cancel"))}>
            Cancel
          </button>
        ) : u.hold ? (
          <>
            <button className="btn small quiet" disabled={going} onClick={() => void go(true)}>
              Restart anyway
            </button>
            <button className="btn small" disabled={going} onClick={() => void go()}>
              When done
            </button>
          </>
        ) : canInstall ? (
          <button className="btn small" disabled={going} onClick={() => void go()} data-restart-now>
            {u.state === "ready" ? (going ? "Restarting…" : "Restart now") : u.state === "error" ? "Try again" : "Update"}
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
