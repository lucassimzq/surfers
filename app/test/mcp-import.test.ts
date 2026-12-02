import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { findToolServers, foundView, mcpTables } from '../src/server/mcp-import';
import { planLimit } from '../src/server/orchestrator';

describe('reading MCP servers from other AI tools', () => {
  it('reads [mcp_servers.*] tables the way Codex and Grok Build write them', () => {
    const t = mcpTables(`
model = "gpt-6"
[mcp_servers.github]
command = "npx" # comment
args = ["-y",
  "@modelcontextprotocol/server-github"]
env = { GITHUB_TOKEN = "ghp_x", HOME_DIR = "\${HOME}" }

[mcp_servers.linear]
url = 'https://mcp.linear.app/mcp'
[mcp_servers.linear.http_headers]
Authorization = "Bearer t"

[mcp_servers.off]
command = "x"
enabled = false
[profiles.x]
command = "nope"
mcp_servers.dotted.command = "uvx"
`);
    expect(t.github).toEqual({ command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'ghp_x', HOME_DIR: '${HOME}' } });
    expect(t.linear).toEqual({ url: 'https://mcp.linear.app/mcp', http_headers: { Authorization: 'Bearer t' } });
    expect(t.off.enabled).toBe(false);
    expect(Object.keys(t)).toEqual(['github', 'linear', 'off']);
  });

  it('finds servers in all four tools, skips shell references, and marks ones you have', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'surfers-mcpimp-'));
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'gh'], env: { GITHUB_TOKEN: 'ghp_1', OTHER: '${OTHER}' } } }, projects: { '/x': { mcpServers: { notion: { type: 'http', url: 'https://mcp.notion.com/mcp' } } } } }));
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '[mcp_servers.github]\ncommand = "npx"\nargs = ["-y", "gh"]\n[mcp_servers.sentry]\nurl = "https://mcp.sentry.dev/mcp"\n');
    fs.mkdirSync(path.join(home, '.grok'));
    fs.writeFileSync(path.join(home, '.grok', 'config.toml'), '[mcp_servers.fs]\ncommand = "npx"\nargs = ["fs"]\n');
    fs.mkdirSync(path.join(home, '.gemini'));
    fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: { slack: { url: 'https://x.dev/sse' }, figma: { httpUrl: 'https://f.dev/mcp' } } }));
    const found = findToolServers(home, {});
    expect(found.map((t) => t.tool)).toEqual(['claude-code', 'codex', 'grok', 'gemini']);
    expect(found[0].servers[0].secrets).toEqual({ GITHUB_TOKEN: 'ghp_1' });
    expect(found[3].servers.map((s) => s.transport)).toEqual(['sse', 'http']);
    const v = foundView([{ name: 'Sentry', url: 'https://other', kind: 'remote' } as any], home, {});
    // github shows twice (Claude Code and Codex) but counts once; Sentry you already have by name.
    expect(v.tools[1].servers).toMatchObject([{ name: 'github', have: true }, { name: 'sentry', have: true }]);
    expect(v.count).toBe(5);
    expect(JSON.stringify(v)).not.toContain('ghp_1');
    fs.rmSync(home, { recursive: true, force: true });
  });
});

describe('plan limits', () => {
  const now = 1_700_000_000_000;
  it('reads when the limit ends, when the agent says', () => {
    expect(planLimit('Claude AI usage limit reached|1700003600', now)).toEqual({ resetAt: 1_700_003_600_000 });
    expect(planLimit("You've hit your usage limit. Sign in again or try again in 2 days 3 hours.", now)).toEqual({ resetAt: now + 51 * 3600_000 });
    expect(planLimit('429 RESOURCE_EXHAUSTED: Quota exceeded', now)).toEqual({});
    expect(planLimit('The command failed: npm test', now)).toBeNull();
  });
});
