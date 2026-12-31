import { Editor, Extension } from '@tiptap/core';
import CodeBlock from '@tiptap/extension-code-block';
import Placeholder from '@tiptap/extension-placeholder';
import StarterKit from '@tiptap/starter-kit';
import { closeHistory } from '@tiptap/pm/history';
import { Plugin, PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { docToMarkdown, looksLikeMarkdown, markdownToHtml, type DocNode } from './markdown';
import { mentionPattern, splitMentions } from './mention-marks';
import { looseEscape } from './escape';
import { reduced } from './motion';
import { fit, swaps } from '../shared/said';
import { ANTIGRAVITY_LOGO, CLAUDE_LOGO, CUSTOM_API_LOGO, GEMINI_LOGO, GROK_LOGO, OPENAI_LOGO, OPENCODE_LOGO, OPENROUTER_LOGO } from './agent-logos';
import type { AgentId } from '../shared/types';

/**
 * The message box's text field. Markdown formats as you type:
 * "1. " or "- " starts a list, ``` and Enter starts a code block, `code`, **bold** and "> " work inline.
 * Keys: Enter sends. Shift+Enter is a new line, or the next item in a list, or leaves the list on an empty item.
 * Tab and Shift+Tab nest and un-nest a list item. Inside code, Enter adds a line; two empty lines or ↓ at the end leave it.
 * The value going in and out is always plain markdown.
 */
export interface RichBoxHandle {
  focusEnd: () => void;
  /** Puts "@Name " in place of the "@na" being typed (from onMention). */
  pickMention: (name: string) => void;
  /** Words you say (talk.ts): they go in where the caret was, and only what changes is written again. */
  said: SaidHandle;
}

export interface SaidHandle {
  /** Words said from now on go where the caret is, or in place of what is selected. */
  begin: (id: number) => void;
  /** What was said so far: `done` won't change any more, the rest is still quiet. Returns what stands there, or null when its place is gone. */
  write: (id: number, text: string, done: string, names: string[]) => string | null;
  /** Said: one step to undo, however many times it was written. */
  finish: (id: number, text: string, names: string[]) => string | null;
  /** The second look. Only the words that differ change, and nothing you have edited since. `atOnce`: it is about to be sent. */
  better: (id: number, text: string, names: string[], atOnce?: boolean) => void;
  /** Takes out everything said and leaves what you typed. */
  remove: () => void;
  /** Forgets where the words are; they stay. */
  forget: (id?: number) => void;
}

/** "@na" right before the caret: what was typed after the @, where it starts and ends, and where to show the list. */
export interface MentionQuery {
  query: string;
  from: number;
  to: number;
  left: number;
  top: number;
}

/** Keys the mention list takes while it shows. */
export type MentionKey = 'ArrowUp' | 'ArrowDown' | 'Enter' | 'Tab' | 'Escape';

const MENTION_AT = /(?:^|\s)@([^\s@]{0,24}(?: [^\s@]{0,24}){0,2})$/;

/** The "@na" being typed, if the caret is right after one. Up to three words, so "@Surfers Dev" still matches mid-name. */
function mentionAt(ed: Editor, names: string[]): MentionQuery | null {
  const { selection } = ed.state;
  if (!selection.empty || ed.isActive('codeBlock') || ed.isActive('code')) return null;
  const $from = selection.$from;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const m = MENTION_AT.exec(before);
  if (!m) return null;
  // Only while some name still starts with what's typed (or with its first word), so a finished mention lets go.
  const q = m[1].toLowerCase();
  const fits = names.some((n) => n.toLowerCase().startsWith(q) || n.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)));
  if (!fits) return null;
  if (names.some((n) => n.toLowerCase() === q) && /\s$/.test(before)) return null;
  const from = $from.pos - m[1].length - 1;
  const c = ed.view.coordsAtPos(from);
  return { query: m[1], from, to: $from.pos, left: c.left, top: c.top };
}

/** The model a mentioned bot's message will run on, shown as a small button right after "@Name". */
export interface MentionTag {
  text: string;
  agent: AgentId;
  /** default: the bot's own model; tap: you picked it; words: your message names it. */
  mark: 'default' | 'tap' | 'words';
}

interface MarkHooks {
  names: string[];
  /** By the bot's name in lower case. */
  tags?: Record<string, MentionTag>;
  onTag?: (name: string, el: HTMLElement) => void;
  /** Where a block's text names a model ("on sonnet"), to highlight it. */
  spans?: (text: string) => { from: number; to: number }[];
}

/**
 * Orange tags on "@Name" for the given names while you type, like in the sent message. With tags, each mention gets
 * its model as a small button after the name (a click opens the model menu), and model words are lightly marked.
 */
function mentionMarksPlugin(hooks: () => MarkHooks) {
  const key = new PluginKey('mentionMarks');
  return new Plugin({
    key,
    props: {
      decorations(state) {
        const { names: list, tags, onTag, spans } = hooks();
        if (!list.length) return null;
        const re = mentionPattern(list);
        const decos: Decoration[] = [];
        const byLower = new Map(list.map((n) => [n.toLowerCase().replace(/[\s_-]+/g, ' '), n]));
        state.doc.descendants((node, pos) => {
          if (node.type.name === 'codeBlock') return false;
          if (node.isTextblock && spans) {
            const text = node.textContent;
            for (const r of spans(text)) decos.push(Decoration.inline(pos + 1 + r.from, pos + 1 + r.to, { class: 'model-words' }));
          }
          if (!node.isText || !node.text?.includes('@') || node.marks.some((mk) => mk.type.name === 'code')) return;
          let at = 0;
          for (const part of splitMentions(node.text, re)) {
            if (part.mention) {
              decos.push(Decoration.inline(pos + at, pos + at + part.text.length, { class: 'mention' + (part.me ? ' me' : '') }));
              const name = byLower.get(part.text.slice(1).toLowerCase().replace(/[\s_-]+/g, ' '));
              const tag = name && tags?.[name.toLowerCase()];
              if (name && tag) {
                const end = pos + at + part.text.length;
                decos.push(
                  Decoration.widget(
                    end,
                    () => {
                      const b = document.createElement('button');
                      b.type = 'button';
                      b.className = 'mtag ' + tag.mark;
                      b.contentEditable = 'false';
                      b.tabIndex = -1;
                      b.dataset.mtag = name;
                      b.setAttribute('aria-label', `${name} runs on ${tag.text}. Change`);
                      b.append(logo(tag.agent));
                      const t = document.createElement('span');
                      t.textContent = tag.text;
                      b.append(t);
                      b.addEventListener('mousedown', (e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onTag?.(name, b);
                      });
                      return b;
                    },
                    { side: 1, key: `${name}|${tag.agent}|${tag.text}|${tag.mark}`, ignoreSelection: true, stopEvent: () => true },
                  ),
                );
              }
            }
            at += part.text.length;
          }
        });
        return DecorationSet.create(state.doc, decos);
      },
    },
  });
}

/** Where the words of one press are. `live`: from here on they can still change. `was`: what was selected, and went. */
interface Span { id: number; from: number; to: number; live: number; was: string; touched?: boolean }
interface Said { spans: Span[]; fades: { from: number; to: number; cls: string }[] }

const saidKey = new PluginKey<Said>('said');
const textIn = (s: EditorState, from: number, to: number) => s.doc.textBetween(from, to, '\n', '\ufffc');

/** Keeps the places of said words through whatever you type around them. */
const saidPlugin = new Plugin<Said>({
  key: saidKey,
  state: {
    init: () => ({ spans: [], fades: [] }),
    apply(tr, now, before, after) {
      const mine = tr.getMeta(saidKey) as Partial<Said> | undefined;
      if (mine) return { ...now, ...mine };
      if (!tr.docChanged) return now;
      // Another draft altogether.
      if (tr.getMeta('preventUpdate')) return { spans: [], fades: [] };
      const spans = now.spans.flatMap((s) => {
        const [from, to] = [tr.mapping.map(s.from, 1), tr.mapping.map(s.to, -1)];
        if (from > to) return [];
        return [{ ...s, from, to, live: Math.min(to, Math.max(from, tr.mapping.map(s.live, -1))), touched: s.touched || textIn(before, s.from, s.to) !== textIn(after, from, to) }];
      });
      return { spans, fades: [] };
    },
  },
  props: {
    decorations(state) {
      const { spans, fades } = saidKey.getState(state)!;
      const list = [...spans.filter((s) => s.live < s.to).map((s) => Decoration.inline(s.live, s.to, { class: 'said-live' })), ...fades.map((f) => Decoration.inline(f.from, f.to, { class: f.cls }))];
      return list.length ? DecorationSet.create(state.doc, list) : null;
    },
  },
});

const sameStart = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

/** The words that change go (.said-out in styles.css) for this long before the right ones come. */
const FADE_OUT = 140;
const FADE_IN = 260;

function saidHandle(get: () => Editor | null, placed: { current: boolean }): SaidHandle {
  const state = () => get()?.state;
  const find = (id: number) => state() && saidKey.getState(state()!)!.spans.find((s) => s.id === id);
  const others = (id: number) => saidKey.getState(state()!)!.spans.filter((s) => s.id !== id);
  /** How it reads between what is around it. */
  const fitted = (s: Span, text: string, names: string[]) => {
    const doc = state()!.doc;
    const [a, b] = [doc.resolve(s.from), doc.resolve(s.to)];
    return fit(a.parent.textBetween(0, a.parentOffset, undefined, '\ufffc'), text, b.parent.textBetween(b.parentOffset, b.parent.content.size, undefined, '\ufffc'), names);
  };
  /** Puts `next` where the words are. The caret stays with them, unless you moved it. */
  const put = (s: Span, next: string, live: number, step?: 'silent' | 'undoable') => {
    const ed = get()!;
    const st = ed.state;
    const old = textIn(st, s.from, s.to);
    const same = sameStart(old, next);
    const tr = st.tr;
    if (old !== next) next.length > same ? tr.insertText(next.slice(same), s.from + same, s.to) : tr.delete(s.from + same, s.to);
    const to = s.from + next.length;
    const { from: a, to: b } = st.selection;
    const rides = a >= s.from && b <= s.to;
    if (rides && next) tr.setSelection(TextSelection.create(tr.doc, to));
    const span: Span = { ...s, to, live: s.from + live, touched: false };
    // What stands after these words has moved too.
    const rest = others(s.id).map((o) => (o.from >= s.to ? { ...o, from: o.from + to - s.to, to: o.to + to - s.to, live: o.live + to - s.to } : o));
    tr.setMeta(saidKey, { spans: [...rest, span], fades: [] });
    if (step === 'undoable') closeHistory(tr);
    else tr.setMeta('addToHistory', false);
    if (step === 'silent') tr.setMeta('preventUpdate', true);
    if (rides && ed.view.hasFocus()) tr.scrollIntoView();
    ed.view.dispatch(tr);
    return span;
  };
  const mark = (m: Partial<Said>) => {
    const ed = get();
    if (ed && !ed.isDestroyed) ed.view.dispatch(ed.state.tr.setMeta(saidKey, m).setMeta('addToHistory', false));
  };
  return {
    begin(id) {
      const ed = get();
      if (!ed) return;
      // A box you were never in: its caret is wherever the editor left it, so the words go after what is there.
      if (!placed.current && !ed.view.hasFocus()) ed.view.dispatch(ed.state.tr.setSelection(TextSelection.atEnd(ed.state.doc)));
      ed.view.focus();
      const { $from, $to, from, to } = ed.state.selection;
      const one = $from.sameParent($to);
      const start = one ? from : to;
      mark({ spans: [...saidKey.getState(ed.state)!.spans, { id, from: start, to, live: to, was: textIn(ed.state, start, to) }] });
    },
    write(id, text, done, names) {
      const s = find(id);
      if (!s || s.touched) return null;
      // Nothing yet: what you had selected stays until there is something to put there.
      if (!text.trim()) return s.was ? '' : textIn(state()!, s.from, s.to);
      const next = fitted(s, text, names);
      put(s, next, done.trim() ? sameStart(fitted(s, done, names), next) : 0);
      return next;
    },
    finish(id, text, names) {
      const s = find(id);
      if (!s) return null;
      if (s.touched) {
        // You changed some of it yourself, so it stays as you left it.
        mark({ spans: saidKey.getState(state()!)!.spans.map((x) => (x.id === id ? { ...x, live: x.to } : x)) });
        return null;
      }
      if (!text.trim()) return put(s, s.was, s.was.length), s.was;
      const back = put(s, s.was, s.was.length, 'silent');
      const next = fitted(back, text, names);
      put(back, next, next.length, 'undoable');
      return next;
    },
    better(id, text, names, atOnce) {
      const s = find(id);
      if (!s || s.touched) return;
      const old = textIn(state()!, s.from, s.to);
      // It ends as it does now, whatever you typed after it.
      const core = fitted(s, text, names).trimEnd().replace(/\.$/, '');
      const next = core + (/\.\s*$/.test(old) && !/[!?]$/.test(core) ? '.' : '') + /\s*$/.exec(old)![0];
      const list = swaps(old, next);
      if (!list.length) return;
      const change = () => {
        const now = find(id);
        if (!now || now.touched || textIn(state()!, now.from, now.to) !== old) return;
        const span = put(now, next, next.length, 'undoable');
        if (atOnce || reduced()) return;
        let moved = 0;
        const fades = list.flatMap((x) => {
          const from = span.from + x.at + moved;
          moved += x.now.length - x.was.length;
          return x.now ? [{ from, to: from + x.now.length, cls: 'said-in' }] : [];
        });
        mark({ fades });
        window.setTimeout(() => mark({ fades: [] }), FADE_IN);
      };
      if (atOnce || reduced()) return change();
      mark({ fades: list.filter((x) => x.was).map((x) => ({ from: s.from + x.at, to: s.from + x.at + x.was.length, cls: 'said-out' })) });
      window.setTimeout(change, FADE_OUT);
    },
    remove() {
      const ed = get();
      if (!ed) return;
      const tr = closeHistory(ed.state.tr);
      for (const s of [...saidKey.getState(ed.state)!.spans].sort((a, b) => b.from - a.from)) s.was ? tr.insertText(s.was, s.from, s.to) : tr.delete(s.from, s.to);
      ed.view.dispatch(tr.setMeta(saidKey, { spans: [], fades: [] }));
    },
    forget(id) {
      const st = state();
      if (st && saidKey.getState(st)!.spans.length) mark({ spans: id === undefined ? [] : others(id), fades: [] });
    },
  };
}

const LOGOS: Record<AgentId, { d: string; fill: string }> = {
  claude: { d: CLAUDE_LOGO, fill: '#D97757' },
  codex: { d: OPENAI_LOGO, fill: 'currentColor' },
  grok: { d: GROK_LOGO, fill: 'currentColor' },
  antigravity: { d: ANTIGRAVITY_LOGO, fill: 'currentColor' },
  gemini: { d: GEMINI_LOGO[0], fill: '#3186FF' },
  opencode: { d: OPENCODE_LOGO, fill: 'currentColor' },
  openrouter: { d: OPENROUTER_LOGO, fill: 'currentColor' },
  custom: { d: CUSTOM_API_LOGO, fill: 'currentColor' },
};

/** The AI's logo, small, for a model tag in the text (plain DOM: ProseMirror widgets aren't React). */
function logo(agent: AgentId): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  const l = LOGOS[agent] || LOGOS.claude;
  path.setAttribute('d', l.d);
  path.setAttribute('fill', l.fill);
  path.setAttribute('fill-rule', 'evenodd');
  svg.append(path);
  return svg;
}

/** A code block that shows its language (```js) in the corner. */
const LabeledCode = CodeBlock.extend({
  renderHTML({ node }) {
    const l = node.attrs.language as string | null;
    return ['pre', l ? { 'data-lang': l } : {}, ['code', l ? { class: 'language-' + l } : {}, 0]];
  },
});

function listItemText(ed: Editor): string | null {
  const { $from } = ed.state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'listItem') return $from.node(d).textContent;
  return null;
}

/** A line that is just ``` or ```lang turns into a code block on Enter or Shift+Enter. */
function fenceToCode(ed: Editor): boolean {
  const { $from } = ed.state.selection;
  if ($from.parent.type.name !== 'paragraph') return false;
  const m = /^```([\w+-]*)$/.exec($from.parent.textContent);
  if (!m) return false;
  return ed.chain().deleteRange({ from: $from.start(), to: $from.end() }).setCodeBlock(m[1] ? { language: m[1] } : undefined).run();
}

/** Next item in a list, or out of the list when the item is empty. */
function nextItem(ed: Editor): boolean {
  const t = listItemText(ed);
  if (t === null) return false;
  if (!t.trim()) return ed.commands.liftListItem('listItem');
  return ed.commands.splitListItem('listItem');
}

export const RichBox = forwardRef<
  RichBoxHandle,
  {
    id: string;
    value: string;
    placeholder: string;
    disabled?: boolean;
    onChange: (md: string) => void;
    /** The text looks different but its markdown is the same (an empty line at the end), so nothing else draws again. */
    onReshape?: () => void;
    onSend: () => void;
    /** Files on the clipboard. Return true when they were taken, so the paste stops there. */
    onPasteFiles?: (files: File[]) => boolean;
    /** Plain text on the clipboard (for turning long pastes into a .txt snippet). Return true to stop default paste. */
    onPasteText?: (text: string) => boolean;
    /** A group's bot names: "@" offers them (onMention) and "@Name" shows as an orange tag. */
    mentionNames?: string[];
    /** The "@na" being typed, or null once it's gone. */
    onMention?: (q: MentionQuery | null) => void;
    /** A key while the mention list shows. Return true when the list took it. */
    onMentionKey?: (key: MentionKey) => boolean;
    /** ↑ in an empty box. Return true when it did something (brought the last message back). */
    onEmptyUp?: () => boolean;
    /** The model by each mentioned bot's name (lower case), shown after "@Name"; a click calls onTag. */
    mentionTags?: Record<string, MentionTag>;
    onTag?: (name: string, el: HTMLElement) => void;
    /** Model words in a block's text, lightly marked. */
    modelSpans?: (text: string) => { from: number; to: number }[];
    /** Shows instead of the placeholder while the box listens; its name for a screen reader stays. */
    hint?: string;
    /** The text changed by your own hand (typing, a paste) or from outside, not by words you said. */
    onTouched?: () => void;
  }
>(function RichBox({ id, value, placeholder, hint, onTouched, disabled, onChange, onReshape, onSend, onPasteFiles, onPasteText, mentionNames, onMention, onMentionKey, onEmptyUp, mentionTags, onTag, modelSpans }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<Editor | null>(null);
  // The markdown the box last sent out. A value that differs came from outside (switching chats, Quote, a cleared or restored draft).
  const last = useRef(value);
  // Latest callbacks, so the editor (made once) always calls the current ones.
  const cb = useRef({ onChange, onReshape, onSend, onPasteFiles, onPasteText, onMention, onMentionKey, onEmptyUp, names: mentionNames || [], tags: mentionTags, onTag, spans: modelSpans, onTouched });
  cb.current = { onChange, onReshape, onSend, onPasteFiles, onPasteText, onMention, onMentionKey, onEmptyUp, names: mentionNames || [], tags: mentionTags, onTag, spans: modelSpans, onTouched };
  // You have had the caret in this draft, so it is where you put it.
  const placed = useRef(false);
  // Whether a mention list shows, so its keys go to the list first.
  const mentioning = useRef<MentionQuery | null>(null);
  const tellMention = (editor: Editor) => {
    if (!cb.current.onMention) return;
    const q = cb.current.names.length ? mentionAt(editor, cb.current.names) : null;
    const was = mentioning.current;
    mentioning.current = q;
    if (q || was) cb.current.onMention(q);
  };
  const mentionKey = (k: MentionKey) => !!mentioning.current && !!cb.current.onMentionKey?.(k);

  useEffect(() => {
    const keys = Extension.create({
      name: 'chatKeys',
      priority: 1000,
      addKeyboardShortcuts() {
        return {
          ArrowUp: ({ editor }) => mentionKey('ArrowUp') || (editor.isEmpty && !!cb.current.onEmptyUp?.()),
          ArrowDown: () => mentionKey('ArrowDown'),
          Escape: () => mentionKey('Escape'),
          Enter: ({ editor }) => {
            if (editor.view.composing) return false;
            if (mentionKey('Enter')) return true;
            if (fenceToCode(editor)) return true;
            if (editor.isActive('codeBlock')) return false;
            cb.current.onSend();
            return true;
          },
          'Shift-Enter': ({ editor }) => {
            if (editor.view.composing) return false;
            if (fenceToCode(editor)) return true;
            if (editor.isActive('codeBlock')) return editor.commands.newlineInCode();
            if (listItemText(editor) !== null) return nextItem(editor);
            return editor.commands.splitBlock();
          },
          'Mod-Enter': ({ editor }) => {
            if (editor.view.composing) return false;
            cb.current.onSend();
            return true;
          },
          Tab: ({ editor }) => {
            if (mentionKey('Tab')) return true;
            if (editor.isActive('codeBlock')) return editor.commands.insertContent('  ');
            if (listItemText(editor) !== null) {
              editor.commands.sinkListItem('listItem');
              return true; // the first item can't go deeper; keep focus in the box anyway
            }
            return false;
          },
          'Shift-Tab': ({ editor }) => (listItemText(editor) !== null ? (editor.commands.liftListItem('listItem'), true) : false),
        };
      },
    });
    const editor = new Editor({
      element: host.current!,
      editable: !disabled,
      extensions: [
        StarterKit.configure({ heading: false, horizontalRule: false, codeBlock: false }),
        LabeledCode,
        Placeholder.configure({ placeholder }),
        keys,
        Extension.create({ name: 'mentionMarks', addProseMirrorPlugins: () => [mentionMarksPlugin(() => ({ names: cb.current.names, tags: cb.current.tags, onTag: cb.current.onTag, spans: cb.current.spans })), saidPlugin] }),
      ],
      content: value ? markdownToHtml(value) : '',
      editorProps: {
        attributes: { id, role: 'textbox', 'aria-multiline': 'true', 'aria-label': placeholder, spellcheck: 'true', class: 'rich' },
        // Esc with no mention list open is the app's (leave the box, close a panel), not ProseMirror's own command.
        handleKeyDown(_view, e) {
          if (e.key !== 'Escape' || mentioning.current) return false;
          looseEscape(e);
          return true;
        },
        handlePaste(_view, e) {
          const data = e.clipboardData;
          if (!data) return false;
          const files = Array.from(data.files);
          if (files.length && cb.current.onPasteFiles?.(files)) return true;
          const text = data.getData('text/plain');
          if (text && cb.current.onPasteText?.(text)) return true;
          // Text copied from a page or the app keeps its own formatting; plain markdown is turned into formatting.
          if (!text || data.getData('text/html') || !looksLikeMarkdown(text)) return false;
          editor.commands.insertContent(markdownToHtml(text));
          return true;
        },
      },
      onUpdate: ({ editor }) => {
        const md = docToMarkdown(editor.getJSON() as DocNode);
        const same = md === last.current;
        last.current = md;
        cb.current.onChange(md);
        if (same) cb.current.onReshape?.();
        tellMention(editor);
      },
      onSelectionUpdate: ({ editor }) => tellMention(editor),
      onTransaction: ({ transaction }) => {
        if (transaction.docChanged && !transaction.getMeta(saidKey)) cb.current.onTouched?.();
      },
      onFocus: () => void (placed.current = true),
      onBlur: () => {
        // A click on the list blurs the box first; it picks on mousedown, so the list can go here.
        if (mentioning.current) (mentioning.current = null), cb.current.onMention?.(null);
      },
    });
    ed.current = editor;
    return () => {
      editor.destroy();
      ed.current = null;
    };
    // Made once per box; the effects below keep it in step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Before the paint, and before the message box measures itself for it (Composer's layout effect).
  useLayoutEffect(() => {
    const editor = ed.current;
    if (!editor || value === last.current) return;
    last.current = value;
    placed.current = editor.view.hasFocus();
    // Text ending in a blank line (a quote waiting for your reply) gets an empty line to type on.
    editor.commands.setContent(value ? markdownToHtml(value) + (/\n\s*\n\s*$/.test(value) ? '<p></p>' : '') : '', false);
  }, [value]);

  useEffect(() => {
    ed.current?.setEditable(!disabled);
  }, [disabled]);

  useEffect(() => {
    const editor = ed.current;
    if (!editor) return;
    editor.view.dom.setAttribute('aria-label', placeholder);
    editor.extensionManager.extensions.filter((e) => e.name === 'placeholder').forEach((e) => (e.options.placeholder = hint ?? placeholder));
    editor.view.dispatch(editor.state.tr); // redraw the placeholder
  }, [placeholder, hint]);

  useEffect(() => {
    // New names (a bot joined) redraw the orange tags.
    const editor = ed.current;
    if (editor) editor.view.dispatch(editor.state.tr);
  }, [mentionNames?.join('\n'), JSON.stringify(mentionTags || null)]);

  const [said] = useState(() => saidHandle(() => ed.current, placed));
  useImperativeHandle(ref, () => ({
    focusEnd: () => {
      const editor = ed.current;
      if (!editor || editor.isDestroyed) return;
      // Focus the DOM element synchronously so clicking the composer card gives instant typing focus
      // (TipTap's commands.focus defers view.focus() into requestAnimationFrame).
      editor.view.dom.focus({ preventScroll: true });
      editor.commands.focus('end');
      // The browser's own caret goes to the end now too: a letter typed as the box takes the keyboard (box-focus.ts)
      // lands where the page's caret is, before the editor puts its own in place, and must follow the draft.
      const sel = window.getSelection();
      const last = editor.view.dom.lastElementChild || editor.view.dom;
      if (sel) {
        const r = document.createRange();
        r.selectNodeContents(last);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
      }
    },
    pickMention: (name: string) => {
      const editor = ed.current;
      if (!editor) return;
      const q = mentioning.current || mentionAt(editor, cb.current.names);
      if (!q) return;
      mentioning.current = null;
      cb.current.onMention?.(null);
      editor.chain().focus().insertContentAt({ from: q.from, to: q.to }, '@' + name + ' ').run();
    },
    said,
  }));

  return <div ref={host} className="rich-host" />;
});
