import { useEffect, useRef, useState } from "react";
import {
  APP_UPDATE_MODES,
  appUpdateCard,
  appUpdateDot,
  appUpdateMode,
  type AppUpdateCard,
  type AppUpdateMode,
  type AppUpdateState,
} from "../shared/types";
import type { Ctx } from "./App";
import { api } from "./api";
import { ClaudeGear } from "./claude-update";
import { toast } from "./menu";
import { Icon, useOutside } from "./ui";
import { usePresence } from "./motion";
import { isMac, isWindows } from "./platform";

/**
 * The gear at the bottom of the sidebar. A Surfers update waiting for you comes first: an 8px yellow dot, and a
 * click opens its card (Ask: Update or Later; Download first: Restart now or Later). Otherwise it's the Claude Code
 * gear (claude-update.tsx), which opens Settings when there's nothing to say.
 */
export function SettingsGear({
  ctx,
  onSettings,
}: {
  ctx: Ctx;
  onSettings: () => void;
}) {
  const u = ctx.snap.appUpdate;
  const mode = appUpdateMode(ctx.snap.settings, isWindows);
  useUpdatedNote(u);
  const card = appUpdateCard(u, mode);
  // The card stays once it's open (downloading, restarting, an error) even though the dot has gone.
  const [open, setOpen] = useState(false);
  if (appUpdateDot(u, mode) || (open && card))
    return <AppGear ctx={ctx} card={card} open={open} setOpen={setOpen} />;
  return <ClaudeGear ctx={ctx} onSettings={onSettings} />;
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

function AppGear({
  ctx,
  card,
  open,
  setOpen,
}: {
  ctx: Ctx;
  card: AppUpdateCard | null;
  open: boolean;
  setOpen: (v: boolean) => void;
}) {
  const close = () => setOpen(false);
  const ref = useOutside(open, close);
  const last = useRef<AppUpdateCard | null>(null);
  if (card) last.current = card;
  const [shown, leaving] = usePresence(open && !!card);
  useEffect(() => {
    if (open && !card) close();
  }, [open, card]);
  const s = card || last.current;
  const version = s && "version" in s ? s.version : undefined;
  return (
    <div className="gear-wrap" ref={ref}>
      <button
        className={"iconbtn side-gear" + (open ? " open" : "")}
        aria-label="Settings, Surfers update available"
        data-tip={open ? undefined : "Surfers update available"}
        aria-expanded={open}
        data-app-update="dot"
        onClick={() => setOpen(!open)}
      >
        <Icon name="settings" />
        <span className="gear-dot" aria-hidden="true" />
      </button>
      {shown && s && (
        <div
          className={"cc-pop" + (leaving ? " leaving" : "")}
          role="dialog"
          aria-label="Surfers update"
          data-app-card={s.kind}
        >
          <AppUpdateCardView
            s={s}
            onInstall={() =>
              void ctx.run(() => api("POST", "/api/app-update/install"))
            }
            onLater={() => (
              close(),
              void ctx.run(() =>
                api("POST", "/api/app-update/later", { version }),
              )
            )}
            onClose={close}
            onSettings={() => (close(), ctx.openSettings("about"))}
          />
        </div>
      )}
    </div>
  );
}

function AppUpdateCardView({
  s,
  onInstall,
  onLater,
  onClose,
  onSettings,
}: {
  s: AppUpdateCard;
  onInstall: () => void;
  onLater: () => void;
  onClose: () => void;
  onSettings: () => void;
}) {
  const settings = (
    <button
      className="linkbtn"
      style={{ marginRight: "auto", fontSize: 13 }}
      onClick={onSettings}
    >
      Settings
    </button>
  );
  if (s.kind === "offer")
    return (
      <>
        <h4>
          <span className="sdot" aria-hidden="true" />
          Surfers {s.version} is out
        </h4>
        <p>
          {s.current ? `You have ${s.current}. ` : ""}Surfers restarts to
          finish. Your chats stay where they are.
        </p>
        <div className="cc-actions">
          {settings}
          <button className="btn small quiet" onClick={onLater}>
            Later
          </button>
          <button className="btn small" onClick={onInstall} data-app-install>
            Update
          </button>
        </div>
      </>
    );
  if (s.kind === "ready")
    return (
      <>
        <h4>
          <span className="sdot" aria-hidden="true" />
          Surfers {s.version} is ready
        </h4>
        <p>{isWindows ? 'Restart to use it now.' : 'Restart to use it now, or it installs the next time you quit.'}</p>
        <div className="cc-actions">
          <button className="btn small quiet" onClick={onLater}>
            Later
          </button>
          <button className="btn small" onClick={onInstall} data-app-install>
            Restart now
          </button>
        </div>
      </>
    );
  if (s.kind === "downloading")
    return (
      <>
        <h4>
          Downloading Surfers {s.version}…
          {s.progress ? ` ${Math.round(s.progress * 100)}%` : ""}
        </h4>
        <ProgressBar
          value={s.progress}
          label={`Downloading Surfers ${s.version}`}
        />
        <p className="faint">Surfers restarts by itself when it’s done.</p>
      </>
    );
  if (s.kind === "installing")
    return (
      <>
        <h4>Restarting Surfers{s.version ? ` ${s.version}` : ""}…</h4>
        <span className="cc-bar" role="progressbar" aria-label="Restarting">
          <i />
        </span>
      </>
    );
  return (
    <>
      <h4>Couldn’t update Surfers</h4>
      <p>{s.error}</p>
      <div className="cc-actions">
        <button className="btn small quiet" onClick={onClose}>
          Close
        </button>
        <button className="btn small" onClick={onInstall}>
          Try again
        </button>
      </div>
    </>
  );
}

function ProgressBar({ value, label }: { value?: number; label: string }) {
  if (!value)
    return (
      <span className="cc-bar" role="progressbar" aria-label={label}>
        <i />
      </span>
    );
  return (
    <span
      className="cc-bar"
      role="progressbar"
      aria-label={label}
      aria-valuenow={Math.round(value * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <b style={{ width: `${Math.round(value * 100)}%` }} />
    </span>
  );
}

/** One line on where updates are, for Settings, About. */
function statusLine(
  u: AppUpdateState | undefined,
  mode: AppUpdateMode,
): string {
  if (!u) return "";
  switch (u.state) {
    case "checking":
      return "Checking for updates…";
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
      return "You have the latest version.";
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
        <div className="grow">
          <span className="frow-name">
            <b>Updates come with the {isMac ? 'Mac' : 'Windows'} app</b>
            <span>
              This is the browser version, built from your own copy of the code.
              Pull and rebuild to update it.
            </span>
          </span>
        </div>
      </div>
    );
  const pick = (m: AppUpdateMode) =>
    void ctx.run(() => api("PATCH", "/api/settings", { appUpdates: m }));
  const line = statusLine(u, mode);
  const canInstall =
    (u.state === "available" && mode === "ask") ||
    (u.state === "ready" && mode !== "auto");
  return (
    <>
      <div className="group" data-about>
        <div className="grow">
          <span className="frow-name">
            <b>Surfers {u.current}</b>
            <span data-update-line={u.state || ""}>{line}</span>
          </span>
          {canInstall ? (
            <button
              className="btn"
              onClick={() =>
                void ctx.run(() => api("POST", "/api/app-update/install"))
              }
            >
              {u.state === "ready" ? "Restart now" : "Update"}
            </button>
          ) : (
            <button
              className="btn quiet"
              disabled={
                busy ||
                u.state === "checking" ||
                u.state === "downloading" ||
                u.state === "installing"
              }
              onClick={() => (
                setBusy(true),
                void ctx.run(() => api("POST", "/api/app-update/check"))
              )}
            >
              Check now
            </button>
          )}
        </div>
      </div>
      <div>
        <div className="gcap">
          <span>Updates</span>
        </div>
        <div className="group" role="radiogroup" aria-label="Updates">
          {APP_UPDATE_MODES.filter((m) => m.id !== 'auto' || !isWindows).map((m) => (
            <button
              key={m.id}
              className="grow cp-choice"
              role="radio"
              aria-checked={mode === m.id}
              data-update-mode={m.id}
              onClick={() => mode !== m.id && pick(m.id)}
            >
              <span className="cm-radio" />
              <span className="frow-name cp-col">
                <b>{m.label}</b>
                <span>{m.line}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
