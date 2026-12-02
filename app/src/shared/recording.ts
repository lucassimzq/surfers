import type { RecordedCall } from './types.js';

/** One piece of a request or reply, and whether the chat ever showed it. */
export interface Part {
  title: string;
  meta?: string;
  text: string;
  hidden: boolean;
}

export interface Usage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface CallView {
  /** "Call 2" (one round trip to the model within the turn), or what a side call seems to be for. */
  name: string;
  /** A call the chat and the SDK never see: no tools offered, like naming the session. */
  side: boolean;
  model: string;
  settings: [string, string][];
  system: Part[];
  tools: Part[];
  messages: Part[];
  reply: Part[];
  stop?: string;
  usage: Usage;
  requestId?: string;
  error?: string;
}

const ZERO: Usage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

function json(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

function chars(n: number) {
  return n.toLocaleString('en-US') + ' characters';
}

function usageOf(u: any): Usage {
  if (!u) return { ...ZERO };
  return { input: u.input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, output: u.output_tokens || 0 };
}

/** Text a content block holds, for showing. */
function blockText(b: any): string {
  if (typeof b === 'string') return b;
  if (b.type === 'text') return b.text || '';
  if (b.type === 'thinking') return b.thinking || '(thinking hidden, signature only)';
  if (b.type === 'redacted_thinking') return '(redacted thinking)';
  if (b.type === 'tool_use' || b.type === 'server_tool_use') return JSON.stringify(b.input ?? {}, null, 2);
  if (b.type === 'tool_result') return typeof b.content === 'string' ? b.content : (b.content || []).map(blockText).join('\n');
  if (b.type === 'image') return '(image)';
  return JSON.stringify(b, null, 2);
}

function blockTitle(role: string, b: any): string {
  if (typeof b === 'string') return role + ' · text';
  if (b.type === 'tool_use' || b.type === 'server_tool_use') return `${role} · tool call · ${b.name}`;
  if (b.type === 'tool_result') return `${role} · tool result${b.is_error ? ' (error)' : ''}`;
  return `${role} · ${b.type}`;
}

/**
 * Whether the chat showed a block. A guess from its kind: your messages, Claude's text and
 * its summarized thinking show; tool calls show only as a one-line step; tool results,
 * system reminders and the system role never show.
 */
function shown(role: string, b: any): boolean {
  if (role === 'system') return false;
  if (typeof b === 'string') return !b.includes('<system-reminder>');
  if (b.type === 'text') return !(b.text || '').includes('<system-reminder>');
  return b.type === 'thinking';
}

/** Rebuilds a reply from its server-sent events, or reads it as JSON when it was not streamed. */
export function parseReply(body: string): { content: any[]; stop?: string; usage: Usage; error?: string } {
  const whole = json(body);
  if (whole) {
    if (whole.type === 'error') return { content: [], usage: { ...ZERO }, error: whole.error?.message || 'Error' };
    return { content: whole.content || [], stop: whole.stop_reason || undefined, usage: usageOf(whole.usage) };
  }
  const content: any[] = [];
  let usage = { ...ZERO };
  let stop: string | undefined;
  let error: string | undefined;
  for (const line of body.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const e = json(line.slice(5).trim());
    if (!e) continue;
    if (e.type === 'message_start') usage = usageOf(e.message?.usage);
    else if (e.type === 'content_block_start') content[e.index] = { ...e.content_block, _json: '' };
    else if (e.type === 'content_block_delta') {
      const b = content[e.index];
      if (!b) continue;
      const d = e.delta || {};
      if (d.type === 'text_delta') b.text = (b.text || '') + d.text;
      else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
      else if (d.type === 'input_json_delta') b._json += d.partial_json;
    } else if (e.type === 'content_block_stop') {
      const b = content[e.index];
      if (b?._json) b.input = json(b._json) ?? b._json;
    } else if (e.type === 'message_delta') {
      stop = e.delta?.stop_reason || stop;
      // message_delta carries the final output count, and sometimes the input counts again.
      const u = e.usage || {};
      usage = { input: u.input_tokens ?? usage.input, cacheWrite: u.cache_creation_input_tokens ?? usage.cacheWrite, cacheRead: u.cache_read_input_tokens ?? usage.cacheRead, output: u.output_tokens ?? usage.output };
    } else if (e.type === 'error') error = e.error?.message || 'Error';
  }
  for (const b of content) if (b) delete b._json;
  return { content: content.filter(Boolean), stop, usage, error };
}

/** What a side call is for, from its system prompt. A guess: the Claude Code process does not label them. */
function sideName(system: string): string {
  if (/title/i.test(system.slice(0, 2000))) return 'Name the session';
  if (/memor/i.test(system.slice(0, 2000))) return 'Pick memories';
  if (/summar/i.test(system.slice(0, 2000))) return 'Summary';
  return 'Side call';
}

/** Turns recorded calls into what the Inspector shows. Calls that are not to /v1/messages are left out. */
export function viewCalls(calls: RecordedCall[]): CallView[] {
  let turn = 0;
  return calls
    .filter((c) => /^\/v1\/messages(\?|$)/.test(c.path))
    .map((c): CallView => {
      const req = json(c.reqBody) || {};
      const sys: any[] = typeof req.system === 'string' ? [{ type: 'text', text: req.system }] : req.system || [];
      const tools: any[] = req.tools || [];
      const side = !tools.length;
      const sysText = sys.map((s) => s.text || '').join('\n');
      const reply = parseReply(c.resBody);
      const settings: [string, string][] = [];
      for (const k of ['model', 'max_tokens', 'stream', 'thinking', 'output_config', 'context_management', 'tool_choice', 'temperature']) {
        if (req[k] !== undefined) settings.push([k, typeof req[k] === 'object' ? JSON.stringify(req[k]) : String(req[k])]);
      }
      const messages: Part[] = [];
      for (const m of req.messages || []) {
        const blocks = typeof m.content === 'string' ? [m.content] : m.content || [];
        for (const b of blocks) {
          const text = blockText(b);
          messages.push({ title: blockTitle(m.role, b), meta: chars(text.length), text, hidden: !shown(m.role, b) });
        }
      }
      return {
        name: side ? sideName(sysText) : 'Call ' + ++turn,
        side,
        model: req.model || '',
        settings,
        system: sys.map((s, i) => ({ title: sys.length > 1 ? `Part ${i + 1} of ${sys.length}` : 'System prompt', meta: chars((s.text || '').length) + (s.cache_control ? ' · cached' : ''), text: s.text || '', hidden: true })),
        tools: tools.map((t) => ({ title: t.name || t.type || 'tool', meta: t.defer_loading ? 'loaded later' : undefined, text: (t.description ? t.description + '\n\n' : '') + JSON.stringify(t.input_schema ?? t, null, 2), hidden: true })),
        messages,
        reply: reply.content.map((b) => ({ title: blockTitle('Claude', b), text: blockText(b), hidden: side || !shown('assistant', b) })),
        stop: reply.stop,
        usage: reply.usage,
        requestId: c.resHeaders['request-id'],
        error: c.error || reply.error || (c.status && c.status >= 400 ? `HTTP ${c.status}` : undefined),
      };
    });
}

export function addUsage(list: Usage[]): Usage {
  return list.reduce((a, u) => ({ input: a.input + u.input, cacheWrite: a.cacheWrite + u.cacheWrite, cacheRead: a.cacheRead + u.cacheRead, output: a.output + u.output }), { ...ZERO });
}
