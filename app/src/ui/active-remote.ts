/** The other computer's account this window shows (remote-accounts.tsx), or null for this computer. */
let activeRemoteId: string | null = null;
/** Aborted on every account switch so in-flight remote proxy fetches free browser connections immediately. */
let remoteAbort = new AbortController();

export function getActiveRemote(): string | null {
  return activeRemoteId;
}

export function getRemoteSignal(): AbortSignal {
  return remoteAbort.signal;
}

export function setActiveRemote(id: string | null): void {
  if (id === activeRemoteId) return;
  remoteAbort.abort();
  remoteAbort = new AbortController();
  activeRemoteId = id;
}
