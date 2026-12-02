#!/usr/bin/env node
/**
 * CLI entrypoint for surfers-node (runs on a BYO VPS or Surfers Cloud container).
 *
 * Usage:
 *   surfers-node --pair 849-201 [--name "Hetzner EU"] [--relay https://relay.heysurfers.com] [--data /data]
 *   surfers-node [--data /data]   # reconnects using saved credentials in <data>/node.json
 */
import os from 'node:os';
import path from 'node:path';
import { SurfersNode } from './daemon.js';

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
}

const pairCode = arg('--pair') || process.env.SURFERS_PAIR_CODE;
const relayUrl = arg('--relay') || process.env.SURFERS_RELAY_URL || 'https://relay.heysurfers.com';
const dataDir = arg('--data') || process.env.SURFERS_NODE_DIR || path.join(os.homedir(), '.surfers-node');
const name = arg('--name') || process.env.SURFERS_NODE_NAME;
const noShell = process.argv.includes('--no-shell') || process.env.SURFERS_NODE_SHELL === '0';

const node = new SurfersNode({ relayUrl, dataDir, name, shell: !noShell });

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
