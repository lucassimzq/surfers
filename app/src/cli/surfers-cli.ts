#!/usr/bin/env node
import type { Snapshot } from '../shared/types.js';
import { surfersApi } from './runtime.js';

function help() {
  console.log(`Surfers CLI — talk to your local Surfers crew from any terminal.

Usage:
  surfers status                 Show active crew, open tasks, and open pull requests
  surfers crew                   List all crew members and groups
  surfers ask <name> <message>   Send a message to a crew member or group
  surfers prs                    List open pull requests across all crew`);
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === '-h' || cmd === '--help' || cmd === 'help') return help();

  const snap = await surfersApi<Snapshot>('GET', '/api/state');
  if (cmd === 'crew') {
    console.log('Crew:');
    for (const p of snap.projects) console.log(`  - ${p.name} (${p.id})${p.job ? ' — ' + p.job : ''}`);
    if (snap.groups?.length) {
      console.log('Groups:');
      for (const g of snap.groups) console.log(`  - ${g.name} (${g.id})${g.about ? ' — ' + g.about : ''}`);
    }
    return;
  }

  if (cmd === 'prs') {
    const open = snap.prs.filter((r) => r.state === 'open' || r.state === 'untracked');
    if (!open.length) return console.log('No open pull requests.');
    for (const r of open) {
      console.log(`  ${r.folderName}${r.number ? ' #' + r.number : ''}  [${r.checks}]  ${r.title}  ${r.url || ''}`);
    }
    return;
  }

  if (cmd === 'status') {
    const openTasks = snap.tasks.filter((t) => t.status !== 'done');
    const openPrs = snap.prs.filter((r) => r.state === 'open' || r.state === 'untracked');
    console.log(`Crew: ${snap.projects.length} · Groups: ${(snap.groups || []).length} · Open tasks: ${openTasks.length} · Open PRs: ${openPrs.length}`);
    for (const t of openTasks.slice(0, 12)) {
      const p = snap.projects.find((x) => x.id === t.projectId);
      console.log(`  [${t.status}] ${p?.name || t.projectId}: ${t.title}`);
    }
    return;
  }

  if (cmd === 'ask') {
    const target = (rest[0] || '').replace(/^@/, '').trim();
    const message = rest.slice(1).join(' ').trim();
    if (!target || !message) {
      console.error('Usage: surfers ask <crew-or-group-name> <message>');
      process.exit(1);
    }
    const low = target.toLowerCase();
    const group = (snap.groups || []).find((g) => g.id === target || g.name.toLowerCase() === low);
    if (group) {
      await surfersApi('POST', `/api/groups/${group.id}/messages`, { text: message });
      console.log(`Posted to group "${group.name}".`);
      return;
    }
    const proj = snap.projects.find((p) => p.id === target || p.name.toLowerCase() === low);
    if (!proj) {
      console.error(`No crew member or group named "${target}". Run "surfers crew" to list them.`);
      process.exit(1);
    }
    await surfersApi('POST', `/api/projects/${proj.id}/messages`, { text: message });
    console.log(`Sent to "${proj.name}".`);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  help();
  process.exit(1);
}

main().catch((e) => {
  console.error((e as Error).message || String(e));
  process.exit(1);
});
