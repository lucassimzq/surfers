import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The words on screen are crew / crew member for the AIs and Captain for you (docs/decisions.md). Code, ids, API
 * fields and comments keep the old names (bot, project, lead), so this only looks at text in quotes or between JSX
 * tags, for phrases that can only be words on screen.
 */
const UI = path.resolve(__dirname, '../src/ui');
const OLD = [/\b(a|an|this|the|that|every|all|each|any|new|one|your|other|\d+) bots?\b/i, /\bbots? (settings|chat|in the group)\b/i, /\b[Tt]he lead\b/, /\bLead only\b/, /\bBrief from the lead\b/, /\bMention a bot\b/];

function onScreen(src: string): string[] {
  const out: string[] = [];
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('{/*')) continue;
    // Text in quotes, in template strings, and between JSX tags.
    for (const m of line.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`|>([^<>{}\n]+)</g)) out.push(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

describe('words on screen', () => {
  it('say crew and crew member, not bot or lead', () => {
    const found: string[] = [];
    for (const f of fs.readdirSync(UI).filter((x) => x.endsWith('.tsx'))) {
      for (const s of onScreen(fs.readFileSync(path.join(UI, f), 'utf8'))) if (OLD.some((re) => re.test(s))) found.push(`${f}: ${s.trim().slice(0, 100)}`);
    }
    expect(found).toEqual([]);
  });
});
