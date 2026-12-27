import { Editor, Extension } from '@tiptap/core';
import CodeBlock from '@tiptap/extension-code-block';
import Placeholder from '@tiptap/extension-placeholder';
import StarterKit from '@tiptap/starter-kit';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { docToMarkdown, looksLikeMarkdown, markdownToHtml, type DocNode } from './markdown';
import { mentionPattern, splitMentions } from './mention-marks';
import { looseEscape } from './escape';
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
  }
>(function RichBox({ id, value, placeholder, disabled, onChange, onReshape, onSend, onPasteFiles, onPasteText, mentionNames, onMention, onMentionKey, onEmptyUp, mentionTags, onTag, modelSpans }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const ed = useRef<Editor | null>(null);
  // The markdown the box last sent out. A value that differs came from outside (switching chats, Quote, a cleared or restored draft).
  const last = useRef(value);
  // Latest callbacks, so the editor (made once) always calls the current ones.
  const cb = useRef({ onChange, onReshape, onSend, onPasteFiles, onPasteText, onMention, onMentionKey, onEmptyUp, names: mentionNames || [], tags: mentionTags, onTag, spans: modelSpans });
  cb.current = { onChange, onReshape, onSend, onPasteFiles, onPasteText, onMention, onMentionKey, onEmptyUp, names: mentionNames || [], tags: mentionTags, onTag, spans: modelSpans };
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
        Extension.create({ name: 'mentionMarks', addProseMirrorPlugins: () => [mentionMarksPlugin(() => ({ names: cb.current.names, tags: cb.current.tags, onTag: cb.current.onTag, spans: cb.current.spans }))] }),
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
    editor.extensionManager.extensions.filter((e) => e.name === 'placeholder').forEach((e) => (e.options.placeholder = placeholder));
    editor.view.dispatch(editor.state.tr); // redraw the placeholder
  }, [placeholder]);

  useEffect(() => {
    // New names (a bot joined) redraw the orange tags.
    const editor = ed.current;
    if (editor) editor.view.dispatch(editor.state.tr);
  }, [mentionNames?.join('\n'), JSON.stringify(mentionTags || null)]);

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
  }));

  return <div ref={host} className="rich-host" />;
});
