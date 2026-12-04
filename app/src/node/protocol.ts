/**
 * E2E-encrypted RPC protocol between Surfers (Mac / iPhone) and a remote `surfers-node` computer
 * (running on a BYO VPS or Surfers Cloud) over the Surfers Relay room.
 */
import type { ActionResult, ComputerAction, FileInfo } from '../server/sandboxes.js';
import type { SandboxExecResult, SandboxViewport } from '../shared/types.js';

export type NodeRequest =
  | { t: 'node_req'; op: 'info' }
  | { t: 'node_req'; op: 'act'; action: ComputerAction }
  | { t: 'node_req'; op: 'exec'; command: string; timeout?: number }
  | { t: 'node_req'; op: 'frame'; quality?: number }
  | { t: 'node_req'; op: 'files' }
  | { t: 'node_req'; op: 'configure'; shell?: boolean; viewport?: SandboxViewport };

export type NodeResponse =
  | { t: 'node_res'; ok: true; data: unknown }
  | { t: 'node_res'; ok: false; error: string; status?: number };

export interface NodeInfo {
  name: string;
  os: string;
  arch: string;
  viewport: SandboxViewport;
  shell: boolean;
  hasDisplay: boolean;
}

export interface NodeFrame {
  /** JPEG, base64. */
  image: string;
  width: number;
  height: number;
}

export interface NodeDriver {
  info(): Promise<NodeInfo>;
  act(action: ComputerAction): Promise<ActionResult>;
  execShell(command: string, timeoutMs?: number): Promise<SandboxExecResult>;
  frame(quality?: number): Promise<NodeFrame>;
  files(): Promise<FileInfo[]>;
  configure(patch: { shell?: boolean; viewport?: SandboxViewport }): Promise<NodeInfo>;
  close?(): void;
}
