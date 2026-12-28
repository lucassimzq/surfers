import hljs from 'highlight.js/lib/core';
export { hljs };
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import dart from 'highlight.js/lib/languages/dart';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import go from 'highlight.js/lib/languages/go';
import graphql from 'highlight.js/lib/languages/graphql';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import less from 'highlight.js/lib/languages/less';
import lua from 'highlight.js/lib/languages/lua';
import makefile from 'highlight.js/lib/languages/makefile';
import markdown from 'highlight.js/lib/languages/markdown';
import objectivec from 'highlight.js/lib/languages/objectivec';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

/* Syntax colours, shared by Review (in a worker), the file viewer and the server (for the phone's viewer).
   Six colours only: each line's HTML is our own spans with fixed sx-* classes, never markup from the file. */

export const LANGS = { bash, c, cpp, csharp, css, dart, dockerfile, go, graphql, ini, java, javascript, json, kotlin, less, lua, makefile, markdown, objectivec, php, python, ruby, rust, scss, sql, swift, typescript, xml, yaml };
for (const [name, def] of Object.entries(LANGS)) hljs.registerLanguage(name, def);

const BY_EXT: Record<string, keyof typeof LANGS> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json',
  css: 'css', scss: 'scss', less: 'less',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml', plist: 'xml', xib: 'xml', storyboard: 'xml',
  md: 'markdown', mdx: 'markdown', markdown: 'markdown',
  py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin', swift: 'swift', dart: 'dart', lua: 'lua',
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', m: 'objectivec', mm: 'objectivec', cs: 'csharp',
  php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash',
  yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', env: 'bash',
  sql: 'sql', graphql: 'graphql', gql: 'graphql', mk: 'makefile',
};
const BY_NAME: Record<string, keyof typeof LANGS> = {
  dockerfile: 'dockerfile', containerfile: 'dockerfile', makefile: 'makefile', gnumakefile: 'makefile',
  gemfile: 'ruby', rakefile: 'ruby', podfile: 'ruby', '.env': 'bash', '.zshrc': 'bash', '.bashrc': 'bash',
};

/** The language to colour a file as, or null to leave it plain (better plain than wrongly coloured). */
export function languageFor(path: string): string | null {
  const name = path.split('/').pop()!.toLowerCase();
  if (name.endsWith('.blade.php')) return 'xml';
  if (BY_NAME[name]) return BY_NAME[name];
  if (/^dockerfile\./.test(name)) return 'dockerfile';
  if (/^\.env\./.test(name)) return 'bash';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? BY_EXT[name.slice(dot + 1)] || null : null;
}

// highlight.js has dozens of scopes; Review uses six colours. Anything not listed stays ink.
const KIND: Record<string, string> = {
  keyword: 'kw', 'selector-tag': 'kw', name: 'kw', bullet: 'kw', 'template-variable': 'kw', 'meta keyword': 'kw', doctag: 'kw',
  string: 'str', regexp: 'str', symbol: 'str', 'selector-attr': 'str', 'selector-pseudo': 'str', code: 'str', link: 'str', char: 'str',
  number: 'num', literal: 'num', 'variable constant_': 'num',
  'title function_': 'fn', 'title function_ invoke__': 'fn', title: 'fn', section: 'fn',
  type: 'type', 'title class_': 'type', 'title class_ inherited__': 'type', built_in: 'type', 'selector-class': 'type', 'selector-id': 'type', attr: 'type', attribute: 'type', meta: 'type',
  comment: 'com', quote: 'com',
};

/** "hljs-title function_" → "title function_", then the most specific kind we know. */
function kindOf(cls: string): string {
  let s = cls.replace(/^hljs-/, '').replace(/ hljs-/g, ' ');
  for (;;) {
    if (KIND[s]) return KIND[s];
    const sp = s.lastIndexOf(' ');
    if (sp < 0) return '';
    s = s.slice(0, sp);
  }
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
export const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ESC[ch]);
const UNESC: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#x27': "'", '#39': "'" };
const unesc = (s: string) => s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) => UNESC[e]);

/**
 * Splits highlight.js output into one HTML string per line. Our own markup only:
 * each run of text is re-escaped and wrapped in at most one span with a fixed class, so nothing from the file is trusted.
 */
export function toLines(html: string): string[] {
  const lines: string[] = [];
  let line = '';
  const stack: string[] = [];
  const re = /<span class="([^"]*)">|<\/span>|([^<]+)/g;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[1] !== undefined) stack.push(kindOf(m[1]));
    else if (m[2] === undefined) stack.pop();
    else {
      const kind = [...stack].reverse().find(Boolean) || '';
      const parts = unesc(m[2]).split('\n');
      parts.forEach((part, i) => {
        if (i > 0) (lines.push(line), (line = ''));
        if (part) line += kind ? `<span class="sx-${kind}">${esc(part)}</span>` : esc(part);
      });
    }
  }
  lines.push(line);
  return lines;
}

// Past these, colouring costs more than it helps (lockfiles, minified bundles). Those stay plain.
export const MAX_ROWS = 5000;
export const MAX_LINE = 1000;

/** A whole file for the viewer: HTML per line, or null when it stays plain (unknown language, or too big to colour). */
export function highlightFile(path: string, text: string): string[] | null {
  const lang = languageFor(path);
  if (!lang || !hljs.getLanguage(lang)) return null;
  const lines = text.split('\n');
  if (lines.length > MAX_ROWS || lines.some((l) => l.length > MAX_LINE)) return null;
  return toLines(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
}

/** Languages whose block comments are written like this one, so a diff that starts inside one can be told. */
const STAR_COMMENTS = new Set<string>(['typescript', 'javascript', 'css', 'scss', 'less', 'swift', 'rust', 'go', 'java', 'kotlin', 'c', 'cpp', 'csharp', 'dart', 'php', 'objectivec', 'sql']);

/**
 * A diff's lines, coloured. kinds has one letter per line of text: h a hunk's heading, m git's own note, a added,
 * d removed, c unchanged. Each hunk is coloured on its own, and its old and new lines apart, since together they are no
 * file: an apostrophe in one piece would turn the code after it into a string. A hunk that starts inside a comment is
 * coloured as one. Null when the whole diff stays plain; a line that stays plain is null.
 */
export function highlightDiff(path: string, kinds: string, text: string): (string | null)[] | null {
  const lang = languageFor(path);
  if (!lang || !hljs.getLanguage(lang) || kinds.length > MAX_ROWS) return null;
  const lines = text.split('\n');
  const out: (string | null)[] = Array(kinds.length).fill(null);
  const side = (at: number[]) => {
    if (!at.length || at.some((i) => lines[i].length > MAX_LINE)) return;
    const code = at.map((i) => lines[i]).join('\n');
    const shut = code.indexOf('*/');
    const start = code.indexOf('/*');
    const inside = STAR_COMMENTS.has(lang) && ((shut >= 0 && (start < 0 || shut < start)) || /^\s+\* /.test(lines[at[0]]));
    const html = toLines(hljs.highlight((inside ? '/*\n' : '') + code, { language: lang, ignoreIllegals: true }).value);
    at.forEach((i, k) => (out[i] ??= html[k + (inside ? 1 : 0)]));
  };
  let now: number[] = [];
  let old: number[] = [];
  const flush = () => (side(now), old.some((i) => kinds[i] === 'd') && side(old), (now = []), (old = []));
  for (let i = 0; i < kinds.length; i++) {
    const k = kinds[i];
    if (k === 'h') flush();
    else if (k !== 'm') {
      if (k !== 'd') now.push(i);
      if (k !== 'a') old.push(i);
    }
  }
  flush();
  return out;
}
