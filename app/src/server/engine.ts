import { LIVE_AGENTS } from '../shared/live.js';
import zlib from 'node:zlib';
import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ZodRawShape } from 'zod';
import type { AgentId, ClaudeVia, Effort, TokenUse } from '../shared/types.js';
import { AGENTS } from '../shared/types.js';
import type { McpRunConfig } from './mcp.js';
import type { FolderPrograms } from './folder-programs.js';
import { outside } from './outside.js';
import { inlineImage, sizeLabel, type AttachedFile } from './attachments.js';
import { contextOf, totalsOf, windowOf } from './token-use.js';
import { fakeSignIn, signInLine } from './sign-in-errors.js';
import { ownToolName } from './tools-server.js';

/** The step shown when Claude Code summarised the older part of a long session to keep it small. */
export const COMPACTED = 'Summarised its earlier work to keep the session small';

export interface ToolSpec {
  name: string;
  description: string;
  shape: ZodRawShape;
  /** Text, or text with a screenshot (JPEG, base64) for tools that look at a screen. */
  run(args: any): Promise<string | { text: string; image?: string; mime?: string }>;
  /** Claude Code looks most tools up before it first uses them. This one it has at hand from the start. */
  atHand?: boolean;
}

export type Permission = { allow: true } | { allow: false; message: string };
/** What the app's own rules say before Claude Code's: allow, deny, ask you, or nothing (Claude Code decides, or auto mode's check model). */
export type PreCheck = { decision: 'allow' } | { decision: 'deny'; message: string } | { decision: 'ask' } | undefined;

/** Tools that run something. */
const RUNS = /^(Bash|Monitor|PowerShell|mcp__.+)$/;

/**
 * The app's rules for a Claude turn, asked before Claude Code's own in every mode (a hook on each tool call, a
 * helper's calls included). Asked only after them, a skill or helper that comes with a repo could allow itself more.
 * What runs something and no rule decides is yours to decide, except in auto mode, whose check model does.
 */
export function rulesFirst(req: Pick<TurnRequest, 'preCheck' | 'permissionMode'>): TurnRequest['preCheck'] {
  const check = req.preCheck;
  if (!check || req.permissionMode === 'auto') return check;
  return (name, input) => check(name, input) || (RUNS.test(name) ? { decision: 'ask' } : undefined);
}

export interface TurnRequest {
  role: 'lead' | 'task';
  /** Give a lead turn the full built-in tool set (plain chats without repos run directly instead of hopping to a task). */
  fullTools?: boolean;
  /** Who runs the turn. Missing means Claude. */
  agent?: AgentId;
  /** The API key for a non-Claude agent (OpenAI, xAI or Gemini), when you saved one. Plan sign-ins stay inside the agent's own program. */
  agentKey?: string;
  /** Folders the turn may change. Agents with their own sandbox (Codex) are limited to these. */
  writeRoots?: string[];
  /** Nothing follows this turn in its conversation, so its program isn't left open for a next message. */
  oneOff?: boolean;
  prompt: string;
  /** Files attached to this message. The prompt already lists their paths; images small enough are also sent inline. */
  attachments?: AttachedFile[];
  sessionId?: string;
  /**
   * When sessionId can't be opened any more (the agent program lost or never kept it), a new session starts with
   * this before the prompt: a short recap of the earlier conversation. Engines that resume truly never use it.
   */
  fallback?: string;
  cwd: string;
  /** Added to the agent program's environment, so every command it runs gets them too: a task's TMPDIR, TMP and TEMP (scratch.ts). */
  env?: Record<string, string>;
  extraDirs: string[];
  model: string;
  effort: Effort;
  system: string;
  tools: ToolSpec[];
  /** Built-in tools to turn off. */
  disallowedTools?: string[];
  /** MCP servers from Settings this session gets, by key, with secrets filled in. */
  mcpServers?: Record<string, McpRunConfig>;
  apiKey?: string;
  /**
   * How Claude is paid for: your API key through the Agent SDK (the default), or your own
   * Claude Code sign-in (Pro or Max plan) by running the `claude` you installed. Set from Settings.
   */
  claudeVia?: ClaudeVia;
  /** Developer mode: where the Claude Code process sends API calls, so they can be recorded. */
  baseUrl?: string;
  canUseTool(name: string, input: Record<string, unknown>): Promise<Permission>;
  /** Whether this turn's AI may start the programs a folder it opens brings along (folder-programs.ts). Without an answer it may not. */
  mayStart?(own: FolderPrograms): Promise<Permission>;
  /**
   * 'auto' turns on the Agent SDK's auto mode: a check model approves calls and canUseTool only hears about the ones it is unsure of.
   */
  permissionMode?: 'default' | 'auto';
  /** The app's own rules (blocked tools, "ask each time", files outside the worktree), asked first in every mode: see rulesFirst. */
  preCheck?(name: string, input: Record<string, unknown>): PreCheck;
  onText(text: string): void;
  /**
   * More words of the text block being written, as they stream (M06): only from engines that get them. onText still
   * comes with the whole block when it ends. Thinking never comes here.
   */
  onTextDelta?(chunk: string): void;
  /** A tool call's input as it is written, in pieces of JSON: first the tool's name with no text, then the pieces. Only from engines that get them. */
  onToolInput?(chunk: string, tool?: string): void;
  /** A tool step in plain words, and the tool's name. */
  onStep(summary: string, tool?: string): void;
  /** Every top-level tool call with its input, before it runs (bg-checkins.ts looks for background work). */
  onToolUse?(name: string, input: Record<string, unknown>): void;
  /** A call to one of the app's own tools ended without its result: the CLI closed the connection while it waited. */
  onToolDropped?(name: string): void;
  /** Claude's summarized thinking, as it arrives. */
  onThinking?(text: string): void;
  /** Claude Code's result: the session's token totals so far (token-use.ts turns them into this turn's use). */
  onTokens?(sessionId: string | undefined, total: TokenUse): void;
  /** How many tokens the session carries now, after each call and after Claude Code summarised it. */
  onContext?(tokens: number): void;
  /** The context window of the session's model, as Claude Code reports it with each result. */
  onWindow?(tokens: number): void;
  /** Claude Code's rate_limit_event: your Claude plan's limit status changed (plan-usage.ts). */
  onRateLimit?(info: any): void;
  /** Codex's account/rateLimits/updated: your ChatGPT plan's limits changed (plan-usage.ts). */
  onCodexLimits?(params: any): void;
  /** Any liveness signal from the provider (streaming text chunk, thought chunk, heartbeat) so the watchdog knows it is alive. */
  onActivity?(detail?: string): void;
  /** The provider itself is retrying a transient error (e.g. Codex willRetry: true). */
  onRetry?(info: { attempt?: number; max?: number; waitMs?: number; reason?: string }): void;
  /** The turn can be talked to from now on, or (undefined) no longer. Engines that can't never call it. */
  onLive?(live: LiveTurn | undefined): void;
  /** The AI has read a message given with LiveTurn.say. */
  onHeard?(id: string): void;
  /** A command goes on beside the turn. The turn lasts until it has ended (onMovedEnd) and the AI has its result. */
  onMoved?(c: MovedCommand): void;
  onMovedEnd?(id: string, end: MovedEnd): void;
  signal: AbortSignal;
}

/** A message for a turn that is running. */
export interface SaidMidTurn {
  /** The app's id for it (onHeard says it back). */
  id: string;
  text: string;
  /** Only a word from the app: it waits for the step the AI is in, and never moves a command aside. */
  quiet?: boolean;
  files?: AttachedFile[];
}

/** A turn that can be talked to while it runs (onLive). */
export interface LiveTurn {
  /**
   * Gives the running turn a message, without stopping it or the command it is in: that goes on beside it where the AI
   * can do that. False: this turn doesn't take it any more, so it is for the next one.
   */
  say(m: SaidMidTurn): Promise<boolean>;
}

/** A command that goes on beside the turn, because you wrote while it ran. */
export interface MovedCommand {
  id: string;
  command: string;
  startedAt?: number;
  stop?(): void;
}

export interface MovedEnd {
  exitCode: number | null;
  stopped?: boolean;
  tail?: string;
}

/** What an AI that doesn't hear by itself is told when a command that went on beside its turn has ended. */
export const movedResult = (command: string, e: MovedEnd): string =>
  `[The command \`${command.slice(0, 300)}\`, which went on in the background, has ${e.stopped ? 'been stopped' : e.exitCode === null ? 'ended' : `ended with exit code ${e.exitCode}`}. ${e.exitCode === null ? 'What it printed is below; go by any exit code you were given.' : 'This is its real result, whatever was said before.'}]\n\nLast lines of output:\n${outside('the command’s output', e.tail?.slice(-4000) || '(no output)')}\n\nCarry on from here.`;

export interface TurnResult {
  sessionId?: string;
  error?: string;
  /** The error says the AI's sign-in (or API key) stopped working: the chat offers Sign in (sign-in-errors.ts). */
  signIn?: boolean;
  /** The earlier session couldn't be found, so nothing ran: the engine starts a new one from req.fallback. */
  lost?: boolean;
}

/** Claude Code's result when --resume names a session it doesn't have: errors ["No conversation found with session ID: …"]. */
export const lostSession = (m: any) => Array.isArray(m?.errors) && m.errors.some((e: unknown) => /no conversation found/i.test(String(e)));

/** A turn with a new session after the earlier one was lost: the recap goes before the prompt. */
export const freshFrom = (req: TurnRequest): TurnRequest => ({ ...req, sessionId: undefined, fallback: undefined, prompt: (req.fallback || '') + req.prompt });

export interface Engine {
  kind: 'sdk' | 'fake';
  run(req: TurnRequest): Promise<TurnResult>;
  /** Stops a program left open for this conversation's next message: the folders it works in are about to go. */
  release?(sessionId: string): void;
  /** Its running turn takes messages (TurnRequest.onLive). */
  takesMidTurn?(agent: AgentId): boolean;
}

/** Sends each turn to its agent's engine. Claude is the fallback for anything not listed. */
export class AgentRouter implements Engine {
  kind = 'sdk' as const;
  constructor(private engines: { claude: Engine } & Partial<Record<AgentId, Engine>>) {}
  run(req: TurnRequest): Promise<TurnResult> {
    return (this.engines[req.agent || 'claude'] || this.engines.claude).run(req);
  }
  takesMidTurn(agent: AgentId): boolean {
    return LIVE_AGENTS.has(agent);
  }
  release(sessionId: string): void {
    for (const e of Object.values(this.engines)) e.release?.(sessionId);
  }
}

/**
 * Claude 5.5 and 5.6 models give back what they write to you before a tool call, when it is longer than a sentence or
 * two, as a thinking block of its own: after the block with the reasoning, right before the call (Anthropic's docs,
 * "progress updates"). Taken for thinking, it never reached the chat, and that was most answers to a question asked in
 * the middle of work. So the second of two thinking blocks in a row that a tool call follows is a text. One alone can
 * be either, and stays thinking: for those there is tell_owner (orchestrator.ts).
 */
const lastBlock = new WeakMap<TurnRequest, { id?: string; thinking: boolean; held?: string }>();
/** What stands in such a block when the reply was cut off. */
const CUT_OFF = 'This part of the response was interrupted before it finished.';

function settleHeld(req: TurnRequest) {
  const b = lastBlock.get(req);
  if (!b?.held) return;
  const words = b.held;
  b.held = undefined;
  if (words !== CUT_OFF) req.onThinking?.(words);
}

/**
 * Passes one Claude Code message (the same shape from the Agent SDK and from `claude -p --output-format stream-json`)
 * on to the turn: replies, summarized thinking and one plain step per tool call. Subagents' messages are skipped.
 */
export function forwardMessage(m: any, req: TurnRequest) {
  req.onActivity?.();
  // Anything but the next block of the same reply: what was held back was thinking after all.
  if (m?.type === 'result' || (m?.type === 'assistant' && !m.parent_tool_use_id && m.message?.id !== lastBlock.get(req)?.id)) settleHeld(req);
  if (m?.type === 'result') {
    const total = totalsOf(m);
    if (total) req.onTokens?.(typeof m.session_id === 'string' ? m.session_id : undefined, total);
    const window = windowOf(m);
    if (window) req.onWindow?.(window);
    return;
  }
  // Claude Code summarised the older part of a long session (the window in token-use.ts): say so as a step.
  if (m?.type === 'system' && m.subtype === 'compact_boundary') {
    req.onStep(COMPACTED, 'Compact');
    const after = m.compact_metadata?.post_tokens;
    if (typeof after === 'number' && after > 0) req.onContext?.(after);
    return;
  }
  // Words as they are written (includePartialMessages / --include-partial-messages): the main conversation's text, and
  // what goes into a tool call (a page is drawn while it is written, page-writing.ts), never thinking. The whole block
  // still comes as an assistant message.
  if (m?.type === 'stream_event') {
    const ev = m.event;
    if (!m.parent_tool_use_id && ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && typeof ev.delta.text === 'string') req.onTextDelta?.(ev.delta.text);
    if (!m.parent_tool_use_id && ev?.type === 'content_block_start' && ev.content_block?.type === 'tool_use') req.onToolInput?.('', String(ev.content_block.name || ''));
    if (!m.parent_tool_use_id && ev?.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') req.onToolInput?.(ev.delta.partial_json);
    return;
  }
  if (m?.type !== 'assistant' || m.parent_tool_use_id) return;
  const context = contextOf(m.message?.usage);
  if (context) req.onContext?.(context);
  // Claude Code sends each block of a reply as a message of its own, with the reply's id.
  const id = m.message?.id;
  for (const block of (m.message?.content || []) as any[]) {
    const before = lastBlock.get(req);
    if (block.type === 'thinking') {
      const words = typeof block.thinking === 'string' ? block.thinking.trim() : '';
      // The second thinking block in a row may be words for you: what comes next tells.
      const second = !!id && before?.id === id && before?.thinking;
      settleHeld(req);
      if (words && !second) req.onThinking?.(block.thinking);
      lastBlock.set(req, { id, thinking: true, ...(words && second ? { held: words } : {}) });
      continue;
    }
    if (block.type === 'tool_use' && before?.held && before.held !== CUT_OFF) {
      const words = before.held;
      before.held = undefined;
      req.onText(words);
    } else settleHeld(req);
    lastBlock.set(req, { id, thinking: false });
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) req.onText(block.text);
    if (block.type === 'tool_use') {
      req.onToolUse?.(block.name, block.input || {});
      const s = stepFor(block.name, block.input || {});
      if (s) req.onStep(s, block.name);
    }
  }
}

/** "design/rules.md", or "shared design/rules.md" for the shared library, as a step names a memory file. */
function memRef(input: Record<string, any>): string {
  return (input.library === 'shared' ? 'shared ' : '') + String(input.path || '').slice(0, 60);
}

function lowerFirst(s: string): string {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

/** One plain line for the task's step list, from a tool call. */
export function stepFor(name: string, input: Record<string, any>): string | null {
  const base = (p: unknown) => (typeof p === 'string' ? path.basename(p) : '');
  const host = (u: unknown) => {
    try {
      return new URL(String(u)).host || String(u).slice(0, 40);
    } catch {
      return String(u || '').slice(0, 40);
    }
  };
  switch (ownToolName(name)) {
    case 'set_plan':
    case 'update_checklist':
    // Its words show in the chat themselves.
    case 'tell_owner':
    // Memory looks after itself: a note saved or removed is no step, and shows on the Memory screen only.
    case 'remember':
    case 'forget':
      return null;
    case 'close_task':
      return 'Closed a task';
    case 'ask_user':
      return 'Asked you a question';
    case 'ask_form':
      return 'Asked you to fill in a form';
    case 'read_memory':
      return 'Read memory ' + memRef(input);
    case 'search_memory':
      return 'Searched memory for “' + String(input.words || '').slice(0, 40) + '”';
    case 'finish':
      return 'Wrapped up';
    case 'start_task':
      return 'Started a task: ' + String(input.title || '').slice(0, 60);
    case 'Agent':
    case 'Task':
      return 'Asked a helper to ' + lowerFirst(String(input.description || 'look into something')).slice(0, 60);
    case 'Skill':
      return 'Used the ' + String(input.skill || input.name || '').slice(0, 40) + ' skill';
    case 'make_image':
      return 'Making an image';
    case 'show_artifact':
      return 'Made ' + (input.title ? '“' + String(input.title).slice(0, 50) + '”' : 'a page');
    case 'data_read':
      return input.collection ? `Checked ${String(input.collection).slice(0, 40)} data` : 'Checked saved data';
    case 'data_write':
      return input.summary ? String(input.summary).slice(0, 60) : input.collection ? `Updated ${String(input.collection).slice(0, 40)} data` : 'Updated saved data';
    case 'ask_crew':
      return input.bot ? `Asked ${String(input.bot).slice(0, 40)}` : 'Checked with crew';
    case 'run_background':
      return input.label ? String(input.label).slice(0, 60) : 'Started a background command';
    case 'check_job':
      return 'Checked a background command';
    case 'read_skill':
    case 'save_skill':
      return 'Checked playbooks';
    case 'list_prs':
      return 'Checked pull requests';
    case 'open_pr':
      return 'Opened a pull request';
    case 'merge':
      return 'Merged changes';
    case 'computer_screenshot':
      return 'Looked at the sandbox screen';
    case 'computer_click':
      return `Clicked the sandbox at ${input.x}, ${input.y}`;
    case 'computer_type':
      return 'Typed on the sandbox';
    case 'computer_key':
      return 'Pressed ' + String(input.keys || '').slice(0, 30) + ' on the sandbox';
    case 'computer_scroll':
      return 'Scrolled the sandbox';
    case 'computer_scroll_to_text':
      return 'Found “' + String(input.text || '').slice(0, 40) + '” on the sandbox';
    case 'computer_open_url':
      return 'Opened ' + host(input.url) + ' on the sandbox';
    case 'computer_read_page':
      return input.all ? 'Read the whole page on the sandbox' : 'Read the page on the sandbox';
    case 'computer_click_item':
      return `Clicked item ${input.item} on the sandbox`;
    case 'computer_fill_item':
      return `Filled item ${input.item} on the sandbox`;
    case 'computer_batch':
      return `Did ${Array.isArray(input.steps) ? input.steps.length : 'several'} steps on the sandbox`;
    case 'computer_files':
      return "Checked the sandbox's downloads";
    case 'computer_open_file':
      return 'Opened ' + String(input.name || '').slice(0, 50) + ' on the sandbox';
    case 'computer_save_file':
      return 'Copied ' + String(input.name || '').slice(0, 50) + ' from the sandbox';
    case 'Read':
      return 'Read ' + base(input.file_path);
    case 'Edit':
    case 'MultiEdit':
      return 'Edited ' + base(input.file_path);
    case 'Write':
      return 'Wrote ' + base(input.file_path);
    case 'Bash': {
      const desc = typeof input.description === 'string' ? input.description.trim() : typeof input.toolSummary === 'string' ? input.toolSummary.trim() : '';
      if (desc && desc.length <= 70 && !/[|&;`]/.test(desc) && !/\bcmd=/.test(desc)) return desc;
      return 'Ran ' + String(input.command || '').split('\n')[0].slice(0, 70);
    }
    case 'Grep':
      return 'Searched for ' + String(input.pattern || '').slice(0, 40);
    case 'Glob':
      return 'Looked for ' + String(input.pattern || '').slice(0, 40);
    case 'WebSearch':
      return 'Searched the web for ' + String(input.query || '').slice(0, 50);
    case 'WebFetch':
      return 'Read ' + String(input.url || '').slice(0, 60);
    default: {
      const m = name.match(/^mcp__(.+?)__(.+)$/);
      return m ? `Used ${m[2].replace(/_/g, ' ')} (${m[1]})` : null;
    }
  }
}

const FAKE_CHOOSE = `There are three ways to close the sheet. This is the fake engine, so they are placeholders.

> [!CHOOSE] Which way should I go?
> - A · Drag only: Only a drag up closes. A tap just bounces the handle.
> - B · Close at the top: A button in the top right. The handle goes.
> - B and C · Close at the top and keep the chat: Both together. (recommended)`;
/** Two cards in one reply: each takes its own pick, sent together. */
const FAKE_CHOOSE_TWO = `Two things to settle before I build. This is the fake engine, so they are placeholders.

> [!CHOOSE] 1 · Open task?
> - C1 · Sidebar rail + avatar on Back: The task's row gets a rail, and Back shows the crew's face. (recommended)
> - C2 · C1 plus a sheet line: A 2px line down the left edge of the task sheet.

> [!CHOOSE] 2 · Crew reply bubbles?
> - D · Cool tint: A faint blue-grey fill on the warm sheet. (recommended)
> - E · White bubble on a deeper sheet: The chat steps down and bubbles turn white.
> - F · Messages style: A pure white sheet with grey bubbles.`;
const FAKE_CODE = `Run this in the app folder to build and start it:

\`\`\`sh
cd app
npm ci && npm run build
\`\`\`

Then open the page it prints.`;
const ARTIFACT_ASK = /\b(artifact|mock ?up|mock page|html page|web page)\b/i;
const PDF_ASK = /\b(make|create|generate|export) (a|the) pdf\b/i;

/** A three-page PDF report for the fake engine: a title, a coloured bar per page and some lines of text. */
export function fakePdf(title: string): Buffer {
  const esc = (t: string) => t.replace(/[\\()]/g, (c) => '\\' + c).replace(/[^\x20-\x7e]/g, '?');
  const pages = [1, 2, 3].map((n) => {
    const lines = ['This is the fake engine, so this report is a placeholder.', `Page ${n} of 3.`, 'Agents can make PDFs and show them right in the chat.'];
    const colour = ['0.18 0.45 0.9', '0.13 0.65 0.45', '0.92 0.5 0.15'][n - 1];
    return [
      `${colour} rg 56 700 500 36 re f`,
      'BT /F1 22 Tf 1 1 1 rg 68 711 Td (' + esc(title) + ') Tj ET',
      ...lines.map((l, i) => `BT /F1 13 Tf 0.1 0.1 0.12 rg 56 ${660 - i * 22} Td (${esc(l)}) Tj ET`),
      `0.9 0.9 0.92 rg 56 ${360} 500 200 re f`,
      `BT /F1 40 Tf 0.55 0.55 0.6 rg 250 450 Td (${n}) Tj ET`,
    ].join('\n');
  });
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  pages.forEach((c, i) => {
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objs.push(`<< /Length ${Buffer.byteLength(c, 'latin1')} >>\nstream\n${c}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const at: number[] = [];
  objs.forEach((o, i) => (at.push(Buffer.byteLength(out, 'latin1')), (out += `${i + 1} 0 obj\n${o}\nendobj\n`)));
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + at.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** "make a PDF called "X"": writes the report where the agent may (a task's TMPDIR, else its folder) and shows it by path. */
async function fakePdfTurn(req: TurnRequest, tool: (name: string) => ToolSpec, say: (req: TurnRequest, text: string) => Promise<void>): Promise<boolean> {
  if (!PDF_ASK.test(req.prompt) || /\btask\b/i.test(req.prompt) && req.role === 'lead' || !req.tools.some((t) => t.name === 'show_artifact')) return false;
  const title = req.prompt.match(/\bcalled "([^"]+)"/i)?.[1] || 'Quarterly report';
  const dir = req.env?.TMPDIR || req.cwd;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '.pdf');
  fs.writeFileSync(file, fakePdf(title));
  req.onStep(stepFor('show_artifact', { title }) || '', 'mcp__surfers__show_artifact');
  const out = textOf(await tool('show_artifact').run({ title, path: file }).catch((e: Error) => 'Failed: ' + e.message));
  await say(req, out.startsWith('Failed') ? out : 'Here is the PDF. This is the fake engine, so it is a three-page placeholder.');
  if (req.role === 'task' && !out.startsWith('Failed')) await tool('finish').run({ summary: 'Made a PDF report.', nothing_to_merge: true });
  return true;
}

/** A small PNG for the fake engine's document: a blue card with three bars, drawn by hand (no image library). */
export function fakePng(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const bars = [[24, 0.45], [64, 0.75], [104, 0.6]] as const;
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const bar = bars.some(([x0, f]) => x >= x0 && x < x0 + 28 && y >= h - 14 - (h - 28) * f && y < h - 14);
      const [r, g, b] = bar ? [255, 255, 255] : [59, 130, 246];
      raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const DOC_ASK = /\b(make|create|write) (a|the) (markdown|md) (doc|document|report|artifact)\b/i;

/** "make a picture called "X"": shows an image by path, tall enough to scroll beside the chat. */
async function fakePictureTurn(req: TurnRequest, tool: (name: string) => ToolSpec, say: (req: TurnRequest, text: string) => Promise<void>): Promise<boolean> {
  const title = req.prompt.match(/\bmake a picture called "([^"]+)"/i)?.[1];
  if (!title || !req.tools.some((t) => t.name === 'show_artifact')) return false;
  const dir = req.env?.TMPDIR || req.cwd;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, title.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '.png');
  fs.writeFileSync(file, fakePng(600, 1600));
  const out = textOf(await tool('show_artifact').run({ title, path: file }).catch((e: Error) => 'Failed: ' + e.message));
  await say(req, out.startsWith('Failed') ? out : 'Here is the picture. This is the fake engine, so it is a placeholder.');
  return true;
}

/** A Markdown document with every kind of block, so the artifact viewer's formatting can be checked. */
export const FAKE_DOC = `# Launch plan

A short plan with **bold**, *italic*, \`inline code\` and a [link to the docs](https://example.com/docs).

## Steps

1. Build the release
2. Run the checks
   - Mac tests
   - iPhone tests
3. Ship it

- [x] Write the notes
- [ ] Tell the team

## Numbers

| Area | Owner | Status |
| --- | --- | ---: |
| Mac app | Ana | 92% |
| iPhone app | Ben | 80% |

> Quotes stand out from the text around them.

### Code

\`\`\`ts
export function greet(name: string): string {
  // Say hello
  return \`Hello, \${name}!\`;
}
\`\`\`

---

![Chart](data:image/png;base64,${fakePng(320, 90).toString('base64')})
`;

/** "make a Markdown doc called "X"": shows a Markdown document with headings, lists, a table, code and a picture. */
async function fakeDocTurn(req: TurnRequest, tool: (name: string) => ToolSpec, say: (req: TurnRequest, text: string) => Promise<void>): Promise<boolean> {
  if (!DOC_ASK.test(req.prompt) || !req.tools.some((t) => t.name === 'show_artifact')) return false;
  const title = req.prompt.match(/\bcalled "([^"]+)"/i)?.[1] || 'Launch plan';
  req.onStep(stepFor('show_artifact', { title }) || '', 'mcp__surfers__show_artifact');
  const out = textOf(await tool('show_artifact').run({ title, content: FAKE_DOC, format: 'markdown' }).catch((e: Error) => 'Failed: ' + e.message));
  await say(req, out.startsWith('Failed') ? out : 'Here is the document.');
  if (req.role === 'task' && !out.startsWith('Failed')) await tool('finish').run({ summary: 'Wrote a document.', nothing_to_merge: true });
  return true;
}

/** The page the fake engine shows: some layout, a script that runs, a web link and a #link. */
const FAKE_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Server routing</title>
<style>
  :root { color-scheme: light dark; --bg: #fff; --ink: #1d1d1f; --ink2: #6e6e73; --line: #e5e5ea; --card: #f5f5f7; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1c1c1e; --ink: #f5f5f7; --ink2: #a1a1a6; --line: #38383a; --card: #2c2c2e; } }
  body { margin: 0; font: 15px/1.5 -apple-system, system-ui, sans-serif; background: var(--bg); color: var(--ink); }
  main { max-width: 720px; margin: 0 auto; padding: 32px 20px 64px; }
  h1 { font-size: 24px; margin: 0 0 4px; } p.sub { color: var(--ink2); margin: 0 0 24px; }
  .row { display: flex; align-items: center; gap: 16px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; margin-bottom: 10px; background: var(--card); }
  .row b { flex: 1; } .row output { width: 44px; text-align: right; font-variant-numeric: tabular-nums; }
  input[type=range] { width: 160px; }
  button { font: inherit; padding: 8px 16px; border-radius: 9px; border: 0; background: var(--ink); color: var(--bg); cursor: pointer; }
  #saved { color: var(--ink2); margin-left: 12px; }
  a { color: inherit; }
</style></head>
<body><main>
  <h1>Server routing</h1>
  <p class="sub">Weights for each server in the Production tier. <a href="#notes">Notes</a> · <a href="https://example.com/docs">Docs</a></p>
  <div class="row"><b>gpu-sg-1</b><input type="range" min="0" max="100" value="50"><output>50%</output></div>
  <div class="row"><b>gpu-sg-2</b><input type="range" min="0" max="100" value="30"><output>30%</output></div>
  <div class="row"><b>gpu-my-1</b><input type="range" min="0" max="100" value="20"><output>20%</output></div>
  <p><button id="save">Save</button><span id="saved"></span></p>
  <h2 id="notes" style="margin-top: 480px">Notes</h2>
  <p>Weights share traffic inside a tier. A server at 0% gets no new requests.</p>
</main>
<script>
  document.querySelectorAll('.row').forEach(function (r) {
    var i = r.querySelector('input'), o = r.querySelector('output');
    i.addEventListener('input', function () { o.textContent = i.value + '%'; });
  });
  document.getElementById('save').addEventListener('click', function () { document.getElementById('saved').textContent = 'Saved just now'; });
</script>
</body></html>`;

/**
 * Stand-in engine for tests and for trying the UI without an API key.
 * Lead: answers questions, starts a task when the message asks for work.
 * Task: writes one file per repo, asks you when the brief says "ask", asks to run a shell
 * command when it says "shell", then finishes.
 */
/** SURFERS_FAKE_UPDATES=needed: Claude's turns fail as too old until it's updated (update-tools.ts). */
export const fakeTooOld = { agents: new Set(process.env.SURFERS_FAKE_UPDATES === 'needed' ? ['claude'] : []) };

export class FakeEngine implements Engine {
  kind = 'fake' as const;
  /** Made-up totals per session, growing turn by turn as Claude Code's do, so the demo has usage to show. */
  private used = new Map<string, { total: TokenUse; turns: number }>();

  /** SURFERS_FAKE_LIVE=1: takes messages in the middle of a turn, as the real ones that can. */
  takesMidTurn(): boolean {
    return process.env.SURFERS_FAKE_LIVE === '1';
  }

  async run(req: TurnRequest): Promise<TurnResult> {
    const res = await this.turn(req);
    if (res.sessionId && !res.error && (req.agent || 'claude') === 'claude' && !req.tools.some((t) => t.name === 'propose_memory_files' || t.name === 'tidy_memory')) {
      const task = req.role === 'task';
      const was = this.used.get(res.sessionId) || { total: { input: 0, cacheWrite: 0, cacheRead: 0, output: 0, cost: 0 }, turns: 0 };
      const add = { input: 14, cacheWrite: task ? 96_000 : 21_000, cacheRead: task ? 4_100_000 : 310_000, output: task ? 21_000 : 1_900 };
      // Opus 5.5's list prices: fresh input $4, cache writes $8, cache reads $0.20, output $20 per million tokens.
      const cost = (add.input * 4 + add.cacheWrite * 8 + add.cacheRead * 0.2 + add.output * 20) / 1e6;
      const now = { turns: was.turns + 1, total: { input: was.total.input + add.input, cacheWrite: was.total.cacheWrite + add.cacheWrite, cacheRead: was.total.cacheRead + add.cacheRead, output: was.total.output + add.output, cost: (was.total.cost || 0) + cost } };
      this.used.set(res.sessionId, now);
      req.onContext?.(Math.min(task ? 137_000 : 96_000, (task ? 61_000 : 24_000) * now.turns));
      req.onTokens?.(res.sessionId, now.total);
    }
    return res;
  }

  private async turn(req: TurnRequest): Promise<TurnResult> {
    // A reopened task's note from the app goes first; the fake reads the owner's words after it.
    req = { ...req, prompt: req.prompt.replace(/^\[The owner reopened this task[\s\S]*?call finish again when it is all done\.\]\n\n/, '') };
    const sessionId = req.sessionId || crypto.randomUUID();
    const tool = (n: string) => req.tools.find((t) => t.name === n)!;
    await tick();
    // SURFERS_FAKE_SIGNIN_EXPIRED: this AI's sign-in has expired, the way Claude Code says it.
    const agent = req.agent || 'claude';
    if (fakeTooOld.agents.has(agent)) return { sessionId: req.sessionId, error: 'It looks like your version of Claude Code (2.1.353) needs an update. A newer version (2.1.354 or higher) is required to continue.' };
    if (fakeSignIn.expired.has(agent)) return { sessionId: req.sessionId, error: signInLine(AGENTS[agent].label), signIn: true };
    if (/\blong check\b/i.test(req.prompt) && this.takesMidTurn()) return fakeLongCheck(req, sessionId);
    // "just react" and "react, then reply": an emoji instead of a reply, and one that promises a reply in 3 seconds.
    if (/\bjust react\b/i.test(req.prompt)) return req.onText('👍'), { sessionId };
    if (/\breact, then reply\b/i.test(req.prompt)) {
      const out = String(await tool('schedule_prompt').run({ text: 'Look at the made-up checks and say how they went.', in_minutes: 0.05 }));
      req.onText('👀 later: ' + (out.match(/\((\w+)\)/)?.[1] || ''));
      return { sessionId };
    }
    // "long answer": a long Markdown reply written slowly, word by word, after a thought, for the live bubble's tests
    // (M06). Stopped partway, nothing is saved, as with Claude.
    if (/\blong answer\b/i.test(req.prompt) && !req.tools.some((t) => t.name === 'make_plan' || t.name === 'propose_memory_files')) {
      req.onThinking?.('This is the fake engine. It thinks for a moment, then writes a long answer slowly.');
      await wait(300);
      await say(req, FAKE_LONG, 45);
      return req.signal.aborted ? { sessionId, error: 'Stopped' } : { sessionId };
    }
    // "long note": a long text written live, then a tool call, so the text folds into a progress note; then a short
    // reply. For the live bubble's tests: the fold must not move the chat.
    if (/\blong note\b/i.test(req.prompt) && !req.tools.some((t) => t.name === 'make_plan' || t.name === 'propose_memory_files')) {
      await say(req, FAKE_NOTE, 45);
      if (req.signal.aborted) return { sessionId, error: 'Stopped' };
      req.onStep('Read the notes', 'Read');
      await wait(900);
      await say(req, 'Read them. This is the fake engine, so that is the end of the note.');
      return { sessionId };
    }
    // The weekly clean-up of memory: nothing to do.
    if (req.tools.some((t) => t.name === 'tidy_memory')) {
      await tool('tidy_memory').run({ changes: [] });
      return { sessionId };
    }
    // "Sort into files" on Memory: groups the notes by a few words they use.
    if (req.tools.some((t) => t.name === 'propose_memory_files')) {
      await wait(600);
      await tool('propose_memory_files').run({ files: fakeSort(req.prompt) });
      return { sessionId };
    }
    // A group's router: it never speaks. A greeting goes to every bot, a follow-up to the first bot, a new request
    // becomes one step per bot (each after the one before).
    if (req.tools.some((t) => t.name === 'make_plan')) {
      const bots = [...req.system.matchAll(/^- ([^:\n]+): /gm)].map((m) => m[1]);
      const words = req.prompt.replace(/^\[(new request|owner)\]\s*/, '').replace(/\n\n\(Crew already on this thread:[\s\S]*$/, '');
      if (!bots.length || /\bnobody\b/i.test(words)) return { sessionId };
      if (/\b(hi|hello|everyone)\b/i.test(words)) {
        await tool('tell_bots').run({ bots: ['all'], text: words });
      } else if (/^\[owner\]/.test(req.prompt)) {
        await tool('tell_bots').run({ bots: [bots[0]], text: words });
      } else {
        const ask = words.split(/[.\n]/)[0].slice(0, 60);
        const steps = bots.slice(0, 3).map((b, i) => ({ bot: b, step: i === 0 ? cap(ask) : `Follow up on step ${i}`, ...(i ? { after: [i] } : {}) }));
        req.onStep('Planned the steps', 'mcp__surfers__make_plan');
        await tool('make_plan').run({ steps });
      }
      return { sessionId };
    }
    // Another bot asked this one a question (ask_crew): a made-up answer.
    const crewAsk = req.prompt.match(/^\[question from ([^\]]+)\] ([\s\S]*)$/);
    if (crewAsk) {
      await wait(300);
      await say(req, `This is the fake engine, so this is a made-up answer for ${crewAsk[1]}: the owner is a Senior iOS Engineer with 7 years of experience.`);
      return { sessionId };
    }
    // A bot's quiet look (go-first.ts): a made-up message, or nothing when what it watches says "quiet".
    if (req.prompt.startsWith('[a quiet look]')) {
      req.onText(/\bquiet\b/i.test(req.prompt.slice(14)) ? 'NOTHING' : `${/^- ([^:\n]+):/m.exec(req.prompt)?.[1] || 'Something'} is close. This is the fake engine, so it is made up.\n\n> [!NEXT]\n> - Take care of it`);
      return { sessionId };
    }
    // "@<crew member> …" in a bot's chat or task: asks that bot first (ask_crew), then answers with what it said.
    const crewMate = req.tools.some((t) => t.name === 'ask_crew') ? fakeCrewMention(req) : undefined;
    if (crewMate) {
      const out = textOf(await tool('ask_crew').run({ bot: crewMate, question: 'What do you know that helps with this? ' + req.prompt.replace(/\s+/g, ' ').slice(0, 200) }));
      await say(req, `From ${crewMate}: ${out.replace(/^[^\n]*says:\n/, '')}`);
      if (req.role === 'task') await tool('finish').run({ summary: 'Asked ' + crewMate + ' and answered.', nothing_to_merge: true });
      return { sessionId };
    }
    if (req.role === 'lead') {
      // The owner answered an access card.
      if (/^\[access\]/.test(req.prompt)) {
        await say(req, /gave you/.test(req.prompt) ? 'Thanks. This is the fake engine, so I will pretend to start on it now.' : 'No problem. I will do what I can without it.');
        return { sessionId };
      }
      // "… in my Finance folder": asks for the folder with a card (ask_access).
      if (/\b(my|the) [\w ]*folder\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'ask_access') && !/\[updates\]/.test(req.prompt)) {
        await tool('ask_access').run({ kind: 'folder', why: 'To read the files you mentioned.' });
        if (/\bsheets?\b/i.test(req.prompt)) await tool('ask_access').run({ kind: 'app', app: 'Google Sheets', why: 'To update your sheet.' });
        await say(req, 'Sure. I need access first:');
        return { sessionId };
      }
      // "pretend you hit the limit" on any AI but Claude shows the plan-limit screens without a real plan.
      if ((req.agent || 'claude') !== 'claude' && /\bpretend (you|we) hit (the|your|a) limit\b/i.test(req.prompt)) return { error: "You've hit your usage limit. Try again in 2 hours." };
      // A request a task passed on: a question gets an answer in the chat, anything else a new task.
      const passed = req.prompt.match(/\[from task "([^"]*)" \([^)]*\)\] The owner asked the task: ([\s\S]*?)(?: Task's note: [\s\S]*)?$/);
      if (passed) {
        const ask = passed[2].trim().replace(/[.!]$/, '');
        if (/\?$/.test(ask)) {
          await say(req, `"${passed[1]}" passed on your question. This is the fake engine, so here is a placeholder answer.`);
          return { sessionId };
        }
        const title = cap(ask.replace(/^(please\s+|can you\s+|could you\s+|also\s+)/i, '').replace(/\s+(in|on) the (other|mac|iphone) (repo|app)\b.*$/i, '')).slice(0, 60);
        const res = await tool('start_task').run({ title, brief: ask, folders: [], model: '', effort: '' });
        await say(req, /^Started /.test(textOf(res)) ? `Started a task to ${title.charAt(0).toLowerCase() + title.slice(1)}.` : 'I couldn’t start a task: ' + textOf(res));
        return { sessionId };
      }
      const work = /\b(build|add|fix|implement|change|make|create|design|refactor|write|task)\b/i.test(req.prompt) && !/^\s*\[updates\]/i.test(req.prompt);
      // "go to <url> in <sandbox name>": the lead opens it on the project's sandbox.
      const goTo = req.prompt.match(/\bgo to (https?:\/\/\S+)/i);
      if (goTo && req.tools.some((t) => t.name === 'computer_open_url') && /sandbox computer called/.test(req.system)) {
        const out = textOf(await tool('computer_open_url').run({ url: goTo[1] }));
        req.onStep(stepFor('computer_open_url', { url: goTo[1] }) || '');
        await say(req, out.startsWith('Failed') ? out : 'Opened ' + goTo[1] + ' on the sandbox.');
        return { sessionId };
      }
      // "questionnaire" or "form": asks with ask_form; the answers come back as the next message.
      const formReply = work ? null : fakeFormTurn(req, tool);
      if (formReply) {
        await formReply;
        return { sessionId };
      }
      if (await fakePdfTurn(req, tool, say)) return { sessionId };
      if (await fakeDocTurn(req, tool, say)) return { sessionId };
      if (await fakePictureTurn(req, tool, say)) return { sessionId };
      // "make an artifact", "a mock page": the lead shows a page with show_artifact. "in a task" hands it to a task instead.
      if (ARTIFACT_ASK.test(req.prompt) && !/\btask\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'show_artifact')) {
        // "… called "Plan"" names it, so one chat can hold more than one.
        const title = req.prompt.match(/\bcalled "([^"]+)"/i)?.[1] || 'Server routing mock';
        // "… as an App with 🏄": keeps it as an App, with that icon.
        const app = /\bas an app\b/i.test(req.prompt) ? { kind: 'app', ...(req.prompt.match(/\bwith (\p{Extended_Pictographic})/u) ? { icon: req.prompt.match(/\bwith (\p{Extended_Pictographic})/u)![1] } : {}) } : {};
        await writePage(req, { title, content: FAKE_PAGE, ...app });
        if (req.signal.aborted) return { sessionId };
        req.onStep(stepFor('show_artifact', { title }) || '', 'mcp__surfers__show_artifact');
        const out = textOf(await tool('show_artifact').run({ title, content: FAKE_PAGE, ...app }).catch((e: Error) => 'Failed: ' + e.message));
        // "… then explain it": two more replies after the page, so the card has to move to the end of the turn.
        if (/\bthen explain\b/i.test(req.prompt) && !out.startsWith('Failed')) {
          await wait(900);
          await say(req, 'The page is up. It lists each server with its region and a weight from 0 to 100.');
          req.onStep('Looked over the routing rules', 'Read');
          await wait(900);
          await say(req, '**The weights decide where new traffic goes.** Drag a slider and press Save; this is the fake engine, so nothing really changes.');
          return { sessionId };
        }
        await say(req, out.startsWith('Failed') ? out : 'This is the fake engine, so the mock is a placeholder: a list of servers with a weight slider and a Save button that works. Want a different layout?');
        return { sessionId };
      }
      // "show a command": a reply with a fenced code block (the copy button on code blocks).
      if (/\bshow a command\b/i.test(req.prompt) && !work) {
        await say(req, FAKE_CODE);
        return { sessionId };
      }
      // "two questions": a reply with two choice cards, picked one by one and sent together.
      if (/\btwo questions\b/i.test(req.prompt) && !work) {
        await say(req, FAKE_CHOOSE_TWO);
        return { sessionId };
      }
      // "which way", "choose": a reply that ends on options the owner taps (> [!CHOOSE]).
      if (/\b(which way|choose)\b/i.test(req.prompt) && !work) {
        await say(req, FAKE_CHOOSE);
        return { sessionId };
      }
      const keep = req.prompt.match(/^\s*remember\s+(?:that\s+)?(.+)/i);
      if (keep) {
        await say(req, await fakeRemember(tool, cap(keep[1].trim())));
        return { sessionId };
      }
      // "read memory design/rules.md": opens a memory file, shown as a quiet step.
      const read = req.prompt.match(/\b(?:read|open) memory\s+(\S+)/i);
      if (read && req.tools.some((t) => t.name === 'read_memory')) {
        req.onStep(stepFor('read_memory', { path: read[1] }) || '', 'mcp__surfers__read_memory');
        const out = textOf(await tool('read_memory').run({ path: read[1] }));
        await say(req, 'This is the fake engine. Here is what that file says:\n\n' + out.replace(/\[n_[\w]+\] /g, ''));
        return { sessionId };
      }
      // "draw …", "an image of …": the lead calls make_image when the project has images on.
      if (/\b(draw|image|picture|icon|illustration|logo)\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'make_image')) {
        req.onStep(stepFor('make_image', {}) || '', 'mcp__surfers__make_image');
        const out = textOf(await tool('make_image').run({ prompt: req.prompt.trim() }).catch((e: Error) => 'Failed: ' + e.message));
        await say(req, out.startsWith('Failed') ? out : 'Here it is. This is the fake engine, so the picture is a placeholder. Want a different colour or shape?');
        return { sessionId };
      }
      if (req.attachments?.length && !work) {
        // Shows that the files arrived and where; the fake engine does not look inside them.
        const inline = req.attachments.filter(inlineImage).length;
        req.onStep('Read ' + req.attachments[0].name, 'Read');
        await say(req, 
          `This is the fake engine, so I did not open them, but I got ${req.attachments.length} file(s):\n\n` +
            req.attachments.map((f) => `- **${f.name}** (${sizeLabel(f.size)})`).join('\n') +
            (inline ? `\n\nThe real engine would see ${inline === 1 ? 'the image' : inline + ' images'} directly; the rest it opens by path.` : '\n\nThe real engine would open them by path.'),
        );
        return { sessionId };
      }
      // "long job": it says what it does first and as its plan moves on, with set_plan (server/telling.ts).
      if (/\blong job\b/i.test(req.prompt) && !work) {
        await fakeLongJob(req);
        if (req.signal.aborted) return { sessionId, error: 'Stopped' };
        await say(req, 'Done: three calmer directions, each on its own page.');
        return { sessionId };
      }
      // "progress notes": a short note before each step, then the answer, so notes fold into the run (shared/progress.ts).
      if (/\bprogress notes?\b/i.test(req.prompt) && !work) {
        await fakeNotes(req);
        await say(req, '**Fixed: the screen heals itself now.** This is the fake engine, so the fix is made up: the sandbox had a stale display lock after a restart, and every failed browser start left a file behind.');
        return { sessionId };
      }
      if (/\bplan\b/i.test(req.prompt) && !work && req.tools.some((t) => t.name === 'set_plan')) {
        // A slower turn with named phases, so the live phase list can be seen growing in the chat.
        const phases = ['Reading your message', 'Looking for examples', 'Writing it up'];
        req.onStep('Read the project notes', 'Read');
        await wait(900);
        // A line mid-turn, then a pause with no step: the chat still shows it is working, below that line.
        await say(req, 'Got it. First I will look for a few examples.');
        await wait(1500);
        for (let i = 0; i < phases.length; i++) {
          await tool('set_plan').run({ phases, current: i });
          req.onStep(['Read the brief', 'Searched for examples', 'Drafted the answer'][i], i === 1 ? 'WebSearch' : 'Read');
          await wait(1500);
        }
        await say(req, 'This is the fake engine, so this plan is made up. It walked through ' + phases.length + ' phases.');
        return { sessionId };
      }
      if (/\b(find|source|search)\b[^.]*\bjobs?\b/i.test(req.prompt) && !work && req.tools.some((t) => t.name === 'data_write')) {
        // Keeps made-up jobs in the bot's live data, for a tracker App. Running it again refreshes the same rows.
        req.onStep('Searching for ' + req.prompt.slice(0, 40), 'WebSearch');
        await wait(900);
        req.onStep('Read jobs.example.com', 'WebFetch');
        await tool('data_write').run({ collection: 'jobs', op: 'upsert', items: fakeJobRows(), summary: `${FAKE_JOBS.length} made-up jobs` });
        await say(req, `This is the fake engine, so these jobs are **made up**. I kept ${FAKE_JOBS.length} in this bot's data. Best fit is **${FAKE_JOBS[0][0]}** at ${FAKE_JOBS[0][1]}: the pay is listed.`);
        return { sessionId };
      }
      if (/\b(search|find|look up)\b/i.test(req.prompt) && !work) {
        // Shows the lead's live status and a Markdown reply, without a network.
        req.onThinking?.('This is the fake engine. It pretends to search a job site, then answers with made-up results.');
        req.onStep('Searching for ' + req.prompt.slice(0, 40), 'WebSearch');
        await wait(1200);
        req.onStep('Read jobs.example.com', 'WebFetch');
        await wait(1200);
        await say(req, 
          'This is the fake engine, so these are **made-up** results.\n\n| # | Role | Company | Location |\n|---|---|---|---|\n| 1 | [Software Engineer](https://jobs.example.com/1) | Example Ltd | Auckland |\n| 2 | [Frontend Engineer](https://jobs.example.com/2) | Sample Co | Wellington |\n\n### Notes\n- Both were listed this week.\n- Salary is not stated.',
        );
        return { sessionId };
      }
      if (work) {
        const title = req.prompt.replace(/^\s*(please\s+)?/i, '').split(/[.\n]/)[0].slice(0, 60);
        const res = await tool('start_task').run({ title: cap(title), brief: req.prompt, folders: [], model: '', effort: '' });
        // The card shows the task, so the reply doesn't repeat its id or model.
        await say(req, /^Started /.test(textOf(res)) ? 'That changes code, so I started a task for it.' : 'I couldn’t start a task: ' + textOf(res));
      } else {
        await say(req, 'This is the fake engine, so here is a placeholder answer. I can see ' + (req.extraDirs.length + 1) + ' folder(s), starting with ' + path.basename(req.cwd) + '.');
      }
      return { sessionId };
    }
    // task
    // "ask the other bot": a thread task hands part of the work to another bot in its group.
    if (/\bask the other bot\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'ask_bot')) {
      const other = req.system.match(/Others in this group:\n- ([^:\n]+):/)?.[1];
      if (other) {
        const out = textOf(await tool('ask_bot').run({ bot: other, ask: 'Please check my part.' }));
        await say(req, `Asked ${other} to check it. ${out.startsWith('Held') ? '(Held.)' : ''}`.trim());
        await tool('finish').run({ summary: 'Did my part and asked ' + other + ' to check it.' });
        return { sessionId };
      }
    }
    const keepIt = req.prompt.match(/^\s*remember\s+(?:that\s+)?(.+)/i);
    if (keepIt && req.tools.some((t) => t.name === 'remember')) {
      await say(req, await fakeRemember(tool, cap(keepIt[1].trim())));
      return { sessionId };
    }
    if (/\b(find|source|search)\b[^.]*\bjobs?\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'data_write')) {
      // A bot's task keeps jobs in the same live data as its lead, without adding twice.
      req.onStep('Read jobs.example.com', 'WebFetch');
      await tool('data_write').run({ collection: 'jobs', op: 'upsert', items: fakeJobRows(), summary: `${FAKE_JOBS.length} made-up jobs` });
      await tool('data_write').run({ collection: 'jobs', op: 'patch', id: 'job-1', patch: { status: 'Applied' }, summary: `${FAKE_JOBS[0][0]} → Applied` });
      await say(req, `This is the fake engine, so these jobs are made up. I kept ${FAKE_JOBS.length} in this bot's data and marked the first one Applied.`);
      await tool('finish').run({ summary: 'Kept made-up jobs in the bot\'s live data.' });
      return { sessionId };
    }
    // "… in the other repo" or "hand it to the lead", written to a task after its brief: outside this task, so it goes to the lead.
    if (req.sessionId && /\b(other|another) repo\b|\bhand (it |this )?to the lead\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'hand_to_lead')) {
      req.onStep('Passed it to the lead', 'mcp__surfers__hand_to_lead');
      await tool('hand_to_lead').run({ request: req.prompt.trim(), context: 'That is another repo; this task only has its own folders.' });
      await say(req, 'That’s outside this task, so I passed it to the lead.');
      return { sessionId };
    }
    // "Mark it done" (the step on a task kept Ready for its files or your changes): closes it, changing nothing.
    if (req.sessionId && /\bmark it done\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'finish')) {
      await say(req, 'Done. Your files stay in the task’s folder.');
      await tool('finish').run({ summary: 'Closed at your word.', resolve: true });
      return { sessionId };
    }
    if (!req.sessionId && /\b(mock|plan|design) (it )?first\b/i.test(req.prompt)) {
      // "mock first": shows the mock (or a plan), ends on a choice and waits for the owner's pick; the pick builds it.
      if (/\bmock\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'show_artifact')) {
        req.onStep(stepFor('show_artifact', { title: 'Server routing mock' }) || '', 'mcp__surfers__show_artifact');
        await tool('show_artifact').run({ title: 'Server routing mock', content: FAKE_PAGE });
      }
      await say(req, FAKE_CHOOSE);
      return { sessionId };
    }
    if (await fakePdfTurn(req, tool, say)) return { sessionId };
    if (await fakeDocTurn(req, tool, say)) return { sessionId };
    if (ARTIFACT_ASK.test(req.prompt) && req.tools.some((t) => t.name === 'show_artifact')) {
      // A task asked for a page: shows it without writing anything into the repo, then finishes. "called "X"" names it,
      // "as an App with 🗓️" keeps it as an App (in a group thread, the group's App).
      const title = req.prompt.match(/\bcalled "([^"]+)"/i)?.[1] || 'Server routing mock';
      const app = /\bas an app\b/i.test(req.prompt) ? { kind: 'app', ...(req.prompt.match(/\bwith (\p{Extended_Pictographic})/u) ? { icon: req.prompt.match(/\bwith (\p{Extended_Pictographic})/u)![1] } : {}) } : {};
      await writePage(req, { title, content: FAKE_PAGE, ...app });
      if (req.signal.aborted) return { sessionId };
      req.onStep(stepFor('show_artifact', { title }) || '', 'mcp__surfers__show_artifact');
      await tool('show_artifact').run({ title, content: FAKE_PAGE, ...app });
      await say(req, 'This is the fake engine, so the mock is a placeholder. It shows a list of servers with a weight slider.');
      await tool('finish').run({ summary: 'Made a mock page of the server list. Nothing in the repo changed.' });
      return { sessionId };
    }
    if (/\?\s*$/.test(req.prompt)) {
      // A question: answer it, change nothing, don't call finish.
      await say(req, 'Run this:\n\n```bash\nphp artisan permission:add --name=report --group=report\n```\n\n- **`--group`**: the group it belongs to.');
      return { sessionId };
    }
    const formReply = fakeFormTurn(req, tool);
    if (formReply) {
      await formReply;
      return { sessionId };
    }
    const plan = req.tools.find((t) => t.name === 'set_plan');
    const phases = ['Reading the brief', 'Making the change', 'Checking the result'];
    if (plan) await plan.run({ phases, current: 0 });
    // Fixed and left: written from the brief at the start, ticked off as it goes.
    const list = req.tools.find((t) => t.name === 'update_checklist');
    const items = ['Read the brief', 'Make the change', 'Check the result'];
    const tickOff = (n: number) => list?.run({ items: items.map((text, i) => ({ text, done: i < n })) });
    await tickOff(0);
    req.onThinking?.('This is the fake engine. It plans three phases, writes one file per repo, then finishes.');
    if (/\bask\b/i.test(req.prompt) && !/^Answer:/i.test(req.prompt)) {
      // "ask long": the long answers real agents write, to check the choices wrap instead of running off the side.
      const long = /\blong\b/i.test(req.prompt);
      const answer = await tool('ask_user').run(
        long
          ? {
              question: 'Q15/17 – How do you use AI at work? (The form asks 4 multiple-choice questions on this; I will pick the closest options and show you.) Pick the best fit or type your own description.',
              options: [
                'AI-first: I build AI into team workflows (MCP, guardrails) and set standards for others to follow across the whole engineering group',
                'Daily user: I use coding agents for most tasks, with reusable prompts/context',
                'Selective: I start tasks myself and use AI where it helps',
                'https://example.com/a/very/long/link/with-no-spaces-at-all/that-keeps-going-and-going/until-it-is-wider-than-the-card',
              ],
            }
          : { question: 'One card per line, or one card that lists both?', options: ['One per line', 'One card, both lines'] },
      );
      req.onStep('Got your answer: ' + answer);
      await wait(1200);
    }
    // "sandbox <url>": downloads a file on the project's sandbox computer, opens it there, and copies it out.
    if (/\bsandbox\b/i.test(req.prompt) && req.tools.some((t) => t.name === 'computer_open_url') && !/^Answer:/i.test(req.prompt)) {
      const url = req.prompt.match(/https?:\/\/\S+/)?.[0];
      if (url) {
        await tool('computer_open_url').run({ url });
        req.onStep('Opened ' + url + ' on the sandbox');
        let files = '';
        for (let i = 0; i < 20 && !/\(/.test(files); i++) {
          await wait(500);
          files = textOf(await tool('computer_files').run({}));
        }
        const name = files.split('\n')[0].replace(/ \([^)]*\)$/, '');
        if (/\(/.test(files)) {
          await tool('computer_open_file').run({ name });
          req.onStep('Opened ' + name + ' on the sandbox');
          const shot = await tool('computer_screenshot').run({});
          const saved = textOf(await tool('computer_save_file').run({ name }));
          await say(req, `Downloaded ${name} on the sandbox and opened it there. ${saved} Screenshot: ${typeof shot === 'string' ? 'none' : shot.image ? Math.round(shot.image.length * 0.75 / 1024) + ' KB' : 'none'}.`);
        } else await say(req, 'Nothing downloaded on the sandbox.');
      }
    }
    if (plan) await plan.run({ phases, current: 1 });
    await tickOff(1);
    if (/\bprogress notes?\b/i.test(req.prompt) && !/^Answer:/i.test(req.prompt)) await fakeNotes(req);
    if (/\blong job\b/i.test(req.prompt) && !/^Answer:/i.test(req.prompt)) await fakeLongJob(req);
    const repos = fs.readdirSync(req.cwd).filter((d) => fs.existsSync(path.join(req.cwd, d, '.git')));
    if (/\bmock\b/i.test(req.prompt) && repos.length && !/^Answer:/i.test(req.prompt)) {
      // "mock": makes a page to look at, saved inside the repo the way real agents sometimes do, and says there's nothing to merge.
      const dir = path.join(req.cwd, repos[0], 'docs', 'mocks');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'mock.html'), '<!doctype html><title>Mock</title><h1>Fake mock</h1>\n');
      fs.writeFileSync(path.join(dir, 'mock.md'), '# Fake mock\n\nThe short summary.\n');
      req.onStep('Wrote docs/mocks/mock.html and mock.md in ' + repos[0], 'Write');
      await tickOff(3);
      await tool('finish').run({ summary: 'Made a mock page and a short summary. No application code changed.', nothing_to_merge: true });
      await say(req, 'Done. The mock is ready to look at.');
      return { sessionId };
    }
    for (const r of repos) {
      const file = path.join(req.cwd, r, 'FAKE_CHANGE.md');
      const ok = await req.canUseTool('Write', { file_path: file });
      if (!ok.allow) {
        await say(req, ok.message);
        continue;
      }
      req.onStep('Wrote FAKE_CHANGE.md in ' + r, 'Write');
      fs.appendFileSync(file, '# Fake change\n\n' + req.prompt.slice(0, 200) + '\n');
      await tick();
    }
    if (!repos.length) {
      // With no repo, the work is a file in the task's own folder, like a research task's results.md.
      fs.writeFileSync(path.join(req.cwd, 'results.md'), '# Fake results\n\n' + req.prompt.slice(0, 200) + '\n');
      req.onStep('Wrote results.md', 'Write');
    }
    if (plan) await plan.run({ phases, current: 2 });
    if (/\bshell\b/i.test(req.prompt)) {
      const ok = await req.canUseTool('Bash', { command: 'npm test', timeout: 60_000 });
      req.onStep(ok.allow ? 'Ran npm test, 3 pass' : 'Did not run npm test', 'Bash');
    }
    if (req.signal.aborted) return { sessionId, error: 'Stopped' };
    // Following a workflow: hands in each step with made-up proof. "stuck" in the brief gets stuck on the first screenshot step.
    if (req.tools.some((t) => t.name === 'finish_step')) {
      const out = await fakeWorkflow(req, tool);
      if (out === 'stopped') return { sessionId };
    }
    await tickOff(3);
    await say(req, repos.length ? 'Made the fake change. It is on its own branch, so your folder is untouched.' : 'Wrote results.md with what I found.');
    await tool('finish').run({
      summary: 'Made the fake change in ' + (repos.length || 'no') + ' repo(s).',
      notes: [{ text: 'Fake engine runs leave a FAKE_CHANGE.md file.', path: 'testing/notes.md' }],
      next_steps: repos.length
        ? [
            { label: 'Open a pull request', line: 'Pushes the branch and opens one for review.', action: 'open_pr' },
            { label: 'Merge it', line: 'Merges the change. The task is Resolved after.', action: 'merge' },
            { label: 'Take screenshots', line: 'Light and dark, to check it.', action: 'screenshots' },
          ]
        : [{ label: 'Turn it into a short list', line: 'The three points that matter most.', action: 'other' }],
    });
    return { sessionId };
  }
}

/** Walks the task's workflow with fake proof. Returns 'stopped' when it gave up and the owner should decide. */
async function fakeWorkflow(req: TurnRequest, tool: (n: string) => ToolSpec): Promise<'done' | 'stopped'> {
  for (let i = 0; i < 25; i++) {
    const live = req.system.match(/^(\d+)\. (.+) \(you are here\)\n?((?:   .*\n?)*)/m);
    if (!live) return 'done';
    const block = live[3] || '';
    const proof = block.match(/Proof: (.+)/)?.[1] || '';
    const args: Record<string, unknown> = {};
    if (/screenshots/.test(proof)) {
      if (/\bstuck\b/i.test(req.prompt)) {
        req.onStep('Tried to start the app for screenshots');
        await wait(600);
        const ans = textOf(await tool('stuck_on_step').run({ reason: "I can't take screenshots: make dev stops with EADDRINUSE, address already in use :::3000. Close whatever uses port 3000 and I'll try again, or skip this step." }));
        req.onStep(ans.split('.')[0]);
        if (!/skipped/.test(ans)) return 'stopped';
        req.system = req.system.replace(/ \(you are here\)/, ' (skipped by the owner)').replace(new RegExp('^' + (Number(live[1]) + 1) + '\\. (.+)$', 'm'), (l) => l + ' (you are here)');
        continue;
      }
      const shots = [0, 1].map((n) => {
        const f = path.join(req.cwd, `screen-${live[1]}-${n + 1}.png`);
        fs.writeFileSync(f, fakeScreen(n === 1));
        return f;
      });
      req.onStep('Took 2 screenshots');
      args.screenshots = shots;
    }
    if (/a link/.test(proof)) args.link = 'https://example.com/fake/pull/1';
    const custom = proof.split(', ').find((x) => !/^(screenshots|a link|`.*` passing)$/.test(x));
    if (custom) args.note = 'This is the fake engine, so this is made up: I did "' + custom + '".';
    if (/`.*` passing/.test(proof)) req.onStep('Asked the app to run ' + proof.match(/`(.*)`/)![1], 'Bash');
    await wait(700);
    const out = textOf(await tool('finish_step').run(args));
    req.onStep(out.startsWith('Not yet') ? 'Sent back: ' + out.split('. ')[1] : 'Finished ' + live[2]);
    if (out.startsWith('Not yet')) {
      await say(req, out);
      return 'stopped';
    }
    // The app moved it on: mark the next step as here, the way the real prompt would next turn.
    req.system = req.system.replace(/ \(you are here\)/, ' (done)').replace(new RegExp('^' + (Number(live[1]) + 1) + '\\. (.+)$', 'm'), (l) => l + ' (you are here)');
  }
  return 'done';
}

/** A small made-up screenshot: a page with a title bar, a few lines and a switch, light or dark. */
function fakeScreen(dark: boolean): Buffer {
  const w = 320, h = 200;
  const bg = dark ? [29, 31, 35] : [250, 250, 249], bar = dark ? [58, 61, 67] : [226, 226, 222], ink = dark ? [242, 243, 245] : [20, 21, 24];
  const px = (x: number, y: number) => {
    if (y > 14 && y < 26 && x > 16 && x < 130) return ink;
    if (((y > 44 && y < 52) || (y > 64 && y < 72) || (y > 84 && y < 92)) && x > 16 && x < (y < 60 ? 260 : y < 80 ? 200 : 230)) return bar;
    if (y > 150 && y < 172 && x > 256 && x < 300) return ink;
    return bg;
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const c = px(x, y);
      raw.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function crc32(b: Buffer): number {
  let c = ~0;
  for (const x of b) {
    c ^= x;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

/** The fake engine's form: a short version of a job-application questionnaire. */
export const FAKE_FORM = {
  title: 'A few details before I fill the forms',
  sections: [
    {
      title: 'Contact and identity',
      questions: [
        { id: 'name', label: 'Name on forms', type: 'choice', help: 'Used on all four forms.', options: ['Tan Wei Ming, preferred name Alex', 'Alex Tan everywhere'], other: true, guess: 'Tan Wei Ming, preferred name Alex', guess_source: 'from your CV' },
        { id: 'pronouns', label: 'Pronouns', type: 'choice', help: 'Xero requires this.', options: ['he/him', 'she/her', 'they/them'], other: true, prefer_not: true },
        { id: 'phone', label: 'Phone number', type: 'phone', help: 'With country code.' },
        { id: 'address', label: 'Full address', type: 'address', help: 'Kami needs all four parts.', guess: { city: 'Kuala Lumpur' }, guess_source: 'city from your LinkedIn' },
      ],
    },
    {
      title: 'Pay and timing',
      questions: [
        { id: 'nzd', label: 'Desired salary', type: 'money', currency: 'NZD', per: 'year', help: 'A number or a range.', suggestions: [{ label: 'Tracksuit band: 150K to 190K', value: { min: 150000, max: 190000 } }] },
        { id: 'current', label: 'Current salary', type: 'money', currency: 'MYR', per: 'either', help: 'Serko requires it.', prefer_not: true },
        { id: 'notice', label: 'Notice period', type: 'duration' },
        { id: 'start', label: 'Earliest start date', type: 'choice', help: 'Visa processing usually adds a few months.', options: ['After visa approval, about 3 months', 'A specific date'], recommended: 'After visa approval, about 3 months' },
      ],
    },
    {
      title: 'Preferences',
      questions: [
        { id: 'arrangement', label: 'Work arrangement', type: 'multi', help: 'Pick all you would take.', options: ['Office', 'Hybrid', 'Fully remote'] },
        { id: 'bgcheck', label: 'Background-check consent', type: 'yesno', help: 'Can I tick "Yes" on declarations like Xero\'s?' },
        { id: 'referrals', label: 'Do you know anyone at these companies?', type: 'yesno', followup: 'Who, and at which company?' },
      ],
    },
    {
      title: 'Content',
      questions: [
        { id: 'ai', label: 'How you use AI at work', type: 'long', help: 'A sentence or two.' },
        { id: 'incident', label: 'A production incident you handled', type: 'long', optional: true },
      ],
    },
  ],
};

function fakeFormTurn(req: TurnRequest, tool: (n: string) => ToolSpec): Promise<void> | null {
  if (!req.tools.some((t) => t.name === 'ask_form')) return null;
  if (/^The owner (answered|changed)/.test(req.prompt)) {
    return (async () => {
      const n = (req.prompt.match(/^\d+\. /gm) || []).length;
      req.onStep('Read your answers', 'Read');
      await say(req, `Thanks. This is the fake engine, so I only counted them: ${n} ${n === 1 ? 'answer' : 'answers'} came back by question.`);
    })();
  }
  if (!/\b(questionnaire|form)\b/i.test(req.prompt)) return null;
  return (async () => {
    await say(req, 'Answer what you can and skip the rest. Where I had a good guess I filled it in, so check those.');
    await tool('ask_form').run(FAKE_FORM);
  })();
}

const FAKE_JOBS: [string, string, string, string, string][] = [
  ['Senior Frontend Engineer', 'Example Labs', 'Kuala Lumpur', 'RM 14–18k', 'React and TypeScript, hybrid 3 days.'],
  ['Product Engineer', 'Sample & Co', 'Remote (APAC)', 'Not stated', 'Small team that ships weekly.'],
  ['Full-stack Developer', 'Demo Pay', 'Petaling Jaya', 'RM 10–13k', 'Node and Postgres, payments.'],
  ['Frontend Lead', 'Placeholder Health', 'Singapore', 'SGD 9–11k', 'Leads four people.'],
  ['Software Engineer, Web', 'Test Paper', 'Kuala Lumpur', 'RM 9–12k', 'Design system work.'],
  ['UI Engineer', 'Mock Games', 'Remote', 'Not stated', 'Game launcher UI.'],
  ['React Native Developer', 'Fake Basket', 'Cyberjaya', 'RM 8–11k', 'Grocery app.'],
  ['Staff Engineer, Frontend', 'Example Way', 'Remote (MY)', 'RM 20–25k', 'Owns the web platform.'],
  ['Web Developer', 'Sample Freight', 'Shah Alam', 'RM 7–9k', 'Internal tools.'],
  ['Frontend Engineer', 'Demo Docs', 'Kuala Lumpur', 'RM 11–14k', 'Editor and collaboration.'],
];

function textOf(o: string | { text: string }) {
  return typeof o === 'string' ? o : o.text;
}

/** The made-up jobs as live data rows, with ids from their place so a later run refreshes them. */
/** The crew member the owner @tagged, from the "Your crew" list in the prompt. */
function fakeCrewMention(req: TurnRequest): string | undefined {
  const list = req.system.match(/\nYour crew \([^\n]*\n((?:- [^\n]*\n?)+)/)?.[1] || '';
  const names = [...list.matchAll(/^- ([^:\n]+):/gm)].map((m) => m[1]).filter((n) => !/^When |^One /.test(n));
  const text = req.prompt.toLowerCase();
  return names.sort((a, b) => b.length - a.length).find((n) => text.includes('@' + n.toLowerCase()));
}

function fakeJobRows() {
  return FAKE_JOBS.map(([title, company, location, pay, note], i) => ({ id: 'job-' + (i + 1), title, link: 'https://jobs.example.com/' + (i + 1), company, location, pay, note, status: 'Sourced' }));
}

/**
 * "long check" with SURFERS_FAKE_LIVE=1: a command that takes SURFERS_FAKE_CHECK_MS. What you write meanwhile moves it
 * aside and is answered at once, or a few seconds later when it says "slowly".
 */
async function fakeLongCheck(req: TurnRequest, sessionId: string): Promise<TurnResult> {
  const ms = Number(process.env.SURFERS_FAKE_CHECK_MS || 45_000);
  const startedAt = Date.now();
  let moved = false;
  let stop = () => {};
  let talk = Promise.resolve();
  const stopped = new Promise<true>((r) => (stop = () => r(true)));
  req.onStep('Ran npm test', 'Bash');
  req.onLive?.({
    say: async (m) => {
      talk = talk.then(async () => {
        await wait(/\bslowly\b/i.test(m.text) ? 5000 : 300);
        if (req.signal.aborted) return;
        if (!moved) req.onMoved?.({ id: 'check', command: 'npm test', startedAt, stop });
        moved = true;
        if (m.id) req.onHeard?.(m.id);
        await wait(300);
        const tell = req.tools.find((t) => t.name === 'tell_owner');
        if (m.id && /\bprogress\b/i.test(m.text.split('\n').pop() || '') && tell) await tell.run({ text: 'The change is built. The unit tests are running now, and after them only the summary is left.' });
        else if (m.id) await say(req, 'It covers the unit tests. The check keeps running while we talk.');
      });
      return true;
    },
  });
  const out = await Promise.race([wait(ms).then(() => false), stopped, new Promise<undefined>((r) => req.signal.addEventListener('abort', () => r(undefined)))]);
  if (out === undefined) return { sessionId, error: 'Stopped' };
  if (moved) req.onMovedEnd?.('check', out ? { exitCode: null, stopped: true } : { exitCode: 0, tail: 'Tests  1214 passed' });
  await talk;
  req.onLive?.(undefined);
  await say(req, out ? 'Stopped the check. Nothing has checked the changes yet.' : 'The check passed.');
  if (req.role === 'task') await req.tools.find((t) => t.name === 'finish')?.run({ summary: 'The check passed.', nothing_to_merge: true });
  return { sessionId };
}

/** "progress notes": the agent says what it's doing before each step, the way real agents write between tool calls. */
async function fakeNotes(req: TurnRequest) {
  const ms = Number(process.env.SURFERS_FAKE_NOTE_MS || 1600);
  const notes: [string, string, string][] = [
    ['Still diagnosing: the container restarted with a leftover display lock, so the screen refuses to start.', 'Ran docker exec sandbox ls /tmp/.X11-unix', 'Bash'],
    ['Found the cause and read the code; now building the fix.', 'Read sandboxes.ts', 'Read'],
    ['Now writing the server side.', 'Edited sandboxes.ts', 'Edit'],
    ['Now the pane UI.', 'Edited computers.tsx', 'Edit'],
    ['Unit tests pass. Now trying it on real containers.', 'Ran npm test', 'Bash'],
  ];
  for (const [note, step, tool] of notes) {
    if (req.signal.aborted) return;
    await say(req, note);
    await wait(ms / 2);
    req.onStep(step, tool);
    await wait(ms);
  }
}

/** "long job": the plan's own words to you, at the start and when a phase ends, with steps named as real agents name them. */
async function fakeLongJob(req: TurnRequest) {
  const ms = Number(process.env.SURFERS_FAKE_NOTE_MS || 1600);
  const phases = ['Looking at the app', 'Drawing the directions'];
  const plan = (current: number, words: string) => req.tools.find((t) => t.name === 'set_plan')?.run({ phases, current, say: words });
  const step = async (words: string, tool: string) => {
    if (req.signal.aborted) return;
    req.onStep(words, tool);
    await wait(ms);
  };
  await plan(0, 'You want Surfers to feel calmer. I’ll go through it on Mac and iPhone first, then draw three directions. You’ll see the first one here.');
  await step('Read DESIGN.md', 'Read');
  await step('Inspect exact cat-svg and job-look fur shapes on origin/main', 'Bash');
  await step('read_file', 'Read');
  if (req.signal.aborted) return;
  await plan(1, 'I’ve been through both apps. Most of the noise is the same thing said in three places, so I’m drawing directions around that.');
  await step('Wrote direction-a.html', 'Write');
  await step('Check the first page at phone size', 'Bash');
}

function tick() {
  return new Promise((r) => setTimeout(r, 120));
}
function cap(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** How long the fake engine waits between two words it writes (M06); 0 sends each reply whole, as unit tests want. */
const STREAM_MS = Number(process.env.SURFERS_FAKE_STREAM_MS ?? (process.env.VITEST ? 0 : 12));

/**
 * The fake engine says something: word by word (two at a time) through onTextDelta, then the whole block through
 * onText, as Claude does with partial messages on. Stopped partway, the block is never saved.
 */
async function say(req: TurnRequest, text: string, ms = STREAM_MS) {
  if (ms > 0 && req.onTextDelta) {
    const words = text.match(/\s*\S+/g) || [];
    for (let i = 0; i < words.length; i += 2) {
      if (req.signal.aborted) return;
      req.onTextDelta(words.slice(i, i + 2).join(''));
      await wait(ms);
    }
    if (req.signal.aborted) return;
  }
  req.onText(text);
}

/** The fake engine writes a page piece by piece, as Claude does, before the call that shows it. SURFERS_FAKE_PAGE_MS: how long that takes. */
async function writePage(req: TurnRequest, input: Record<string, unknown>) {
  const ms = Number(process.env.SURFERS_FAKE_PAGE_MS ?? (process.env.VITEST ? 0 : 900));
  if (!(ms > 0) || !req.onToolInput) return;
  const json = JSON.stringify(input);
  const pieces = 45;
  const size = Math.ceil(json.length / pieces);
  req.onToolInput('', 'mcp__surfers__show_artifact');
  for (let i = 0; i < json.length && !req.signal.aborted; i += size) {
    req.onToolInput(json.slice(i, i + size));
    await wait(ms / pieces);
  }
}

const FAKE_NOTE = `First I will look over the notes you keep for this project, so the answer fits what is already there. This is the fake engine, so the notes are made up. The text is long enough to show as a bubble while it is written, and it goes on for a while, so a test can scroll up before the tool call comes. When the tool call comes, this text folds into the working line as a progress note, and the chat must not move when it does.`;

const FAKE_LONG = `This is the fake engine, so this long answer is made up. It is written slowly, a few words at a time, so you can watch it arrive.

## What changes

The window shows the words as they come. When the block is finished, the saved message takes the place of the live one without a jump.

\`\`\`ts
// A code block, written line by line.
export function wave(height: number): string {
  return height > 2 ? 'Paddle out' : 'Wait for the next set';
}
\`\`\`

- **Stop** leaves the chat as it was before the reply.
- Thinking never shows as the reply.
- Two chats can be written at once.

That is all for now.`;

/** Where the fake engine files a note, from a few words in it. */
function fakeMemoryPath(text: string): { path: string; summary: string } {
  if (/\b(branch|push|commit|pull request|pr|merge|git)\b/i.test(text)) return { path: 'git/rules.md', summary: 'Branch names and what to check before a push.' };
  if (/\b(colou?r|yellow|design|ui|font|token|button|screen|mock)\b/i.test(text)) return { path: 'design/rules.md', summary: 'Tokens, colours and words the UI uses.' };
  if (/\b(test|check|e2e|fail)/i.test(text)) return { path: 'testing/notes.md', summary: 'How to run the tests and which ones fail on their own.' };
  return { path: 'notes.md', summary: 'Other things worth knowing about this project.' };
}

/** Saves it as an agent does: quietly, then a confirmation in its own words, or word that it didn't work. */
async function fakeRemember(tool: (n: string) => ToolSpec, text: string): Promise<string> {
  try {
    await tool('remember').run({ text, ...fakeMemoryPath(text), asked: true });
    return `Got it, I'll remember that: ${text}`;
  } catch {
    return 'I couldn’t save that.';
  }
}

/** The fake "Sort into files": notes about the owner go to a shared file, the rest by topic. */
function fakeSort(prompt: string) {
  const notes = [...prompt.matchAll(/^- \[([\w]+)\] (.+)$/gm)].map((m) => ({ id: m[1], text: m[2] }));
  const files = new Map<string, { path: string; summary: string; shared: boolean; notes: string[] }>();
  for (const n of notes) {
    const owner = /\b(i|owner|prefers?|likes?|wants?|always|never)\b/i.test(n.text) && !/\b(branch|test|colou?r)\b/i.test(n.text);
    const at = owner ? { path: 'about-you.md', summary: 'How the owner likes to work, in every project.' } : fakeMemoryPath(n.text);
    const f = files.get(at.path) || { ...at, shared: owner, notes: [] };
    f.notes.push(n.id);
    files.set(at.path, f);
  }
  return [...files.values()];
}
