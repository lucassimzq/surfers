#!/usr/bin/env node
/**
 * CLI entrypoint for surfers-node (runs on a Linux VPS, container, or Windows PC).
 *
 * Usage:
 *   surfers-node --pair <code from the Mac> [--name "Windows Test PC"] [--relay https://relay.heysurfers.com] [--data /data]
 *   surfers-node [--data /data] [--cdp-ports 9222,9333] [--downloads <dir>]   # reconnects using saved credentials
 *
 * --no-shell (or SURFERS_NODE_SHELL=0) keeps shell commands off for this run, whatever was saved at pairing and
 * whatever a paired device asks for. The pairing code is one long word (older ones were 6 digits, "849-201").
 */
import os from 'node:os';
import path from 'node:path';
import { SurfersNode } from './daemon.js';
import { parseCdpPorts } from './win-driver.js';

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
}

const pairCode = arg('--pair') || process.env.SURFERS_PAIR_CODE;
const relayUrl = arg('--relay') || process.env.SURFERS_RELAY_URL || 'https://relay.heysurfers.com';
const dataDir = arg('--data') || process.env.SURFERS_NODE_DIR || path.join(os.homedir(), '.surfers-node');
const name = arg('--name') || process.env.SURFERS_NODE_NAME;
const downloadsDir = arg('--downloads') || process.env.SURFERS_NODE_DOWNLOADS;
const cdpPortsRaw = arg('--cdp-ports') || process.env.SURFERS_CDP_PORTS;
const cdpPorts = cdpPortsRaw ? parseCdpPorts(cdpPortsRaw) : undefined;
const noShell = process.argv.includes('--no-shell') || process.env.SURFERS_NODE_SHELL === '0';

const node = new SurfersNode({ relayUrl, dataDir, name, shell: !noShell, downloadsDir, cdpPorts });

async function main() {
  if (pairCode) {
    await node.pair(pairCode, { name, shell: !noShell });
  }
  await node.start();
  process.on('SIGINT', () => {
    node.stop();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    node.stop();
    process.exit(0);
  });
}

main().catch((e) => {
  console.error('[surfers-node]', (e as Error).message);
  process.exit(1);
});
