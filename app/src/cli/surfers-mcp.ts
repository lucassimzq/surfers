#!/usr/bin/env node
/**
 * Local MCP stdio bridge so external terminal agents (Claude Code, Codex, Cursor, Gemini CLI)
 * can query your running Surfers crew, memory, skills, PRs, and live App data stores.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import type { Snapshot } from '../shared/types.js';
import { surfersApi } from './runtime.js';

const server = new McpServer({ name: 'surfers-bridge', version: '0.1.0' });

server.registerTool(
  'surfers_status',
  {
    description: 'List Surfers crew members, groups, active tasks, and open pull requests on this computer.',
    inputSchema: {},
  },
  async () => {
    const snap = await surfersApi<Snapshot>('GET', '/api/state');
    const openTasks = snap.tasks.filter((t) => t.status !== 'done').map((t) => ({
      id: t.id,
      crew: snap.projects.find((p) => p.id === t.projectId)?.name || t.projectId,
      title: t.title,
      status: t.status,
      line: t.line,
    }));
    const openPrs = snap.prs.filter((r) => r.state === 'open' || r.state === 'untracked').map((r) => ({
      repo: r.folderName,
      number: r.number,
      title: r.title,
      checks: r.checks,
      url: r.url,
    }));
    const out = {
      crew: snap.projects.map((p) => ({ id: p.id, name: p.name, job: p.job, folders: p.folders.map((f) => f.path) })),
      groups: (snap.groups || []).map((g) => ({ id: g.id, name: g.name, about: g.about })),
      openTasks,
      openPrs,
    };
    return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }] };
  },
);

server.registerTool(
  'surfers_ask_crew',
  {
    description: 'Send a prompt or handoff message to a Surfers crew member or group on this computer.',
    inputSchema: {
      target: z.string().describe('Crew member or group name (or id)'),
      message: z.string().describe('Message to send'),
    },
  },
  async ({ target, message }) => {
    const snap = await surfersApi<Snapshot>('GET', '/api/state');
    const low = target.replace(/^@/, '').trim().toLowerCase();
    const g = (snap.groups || []).find((x) => x.id === target || x.name.toLowerCase() === low);
    if (g) {
      await surfersApi('POST', `/api/groups/${g.id}/messages`, { text: message });
      return { content: [{ type: 'text', text: `Posted message to group "${g.name}".` }] };
    }
    const p = snap.projects.find((x) => x.id === target || x.name.toLowerCase() === low);
    if (!p) return { content: [{ type: 'text', text: `No crew member or group named "${target}".` }] };
    await surfersApi('POST', `/api/projects/${p.id}/messages`, { text: message });
    return { content: [{ type: 'text', text: `Sent message to crew "${p.name}".` }] };
  },
);

server.registerTool(
  'surfers_read_memory',
  {
    description: 'Read a crew member’s saved memory markdown from Surfers.',
    inputSchema: { crew: z.string().describe('Crew member name or id') },
  },
  async ({ crew }) => {
    const snap = await surfersApi<Snapshot>('GET', '/api/state');
    const low = crew.replace(/^@/, '').trim().toLowerCase();
    const p = snap.projects.find((x) => x.id === crew || x.name.toLowerCase() === low);
    if (!p) return { content: [{ type: 'text', text: `No crew member named "${crew}".` }] };
    const md = await surfersApi<{ name: string; text: string }>('GET', `/api/projects/${p.id}/memory/markdown`);
    return { content: [{ type: 'text', text: md.text || 'No memory saved yet.' }] };
  },
);

server.registerTool(
  'surfers_read_data',
  {
    description: 'Read the live JSON data store of a Surfers crew member or group (backing its Apps).',
    inputSchema: { target: z.string().describe('Crew member or group name or id') },
  },
  async ({ target }) => {
    const snap = await surfersApi<Snapshot>('GET', '/api/state');
    const low = target.replace(/^@/, '').trim().toLowerCase();
    const g = (snap.groups || []).find((x) => x.id === target || x.name.toLowerCase() === low);
    const p = !g ? snap.projects.find((x) => x.id === target || x.name.toLowerCase() === low) : undefined;
    const id = g?.id || p?.id;
    if (!id) return { content: [{ type: 'text', text: `No crew member or group named "${target}".` }] };
    const data = await surfersApi('GET', `/api/projects/${id}/data`);
    return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
