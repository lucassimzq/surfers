/** The other computer's account this window shows (remote-accounts.tsx), or null for this computer. */
let activeRemoteId: string | null = null;

export function getActiveRemote(): string | null {
  return activeRemoteId;
}

export function setActiveRemote(id: string | null): void {
  activeRemoteId = id;
}
