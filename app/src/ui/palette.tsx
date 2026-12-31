import { isSaid } from '../shared/app-sent';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { backdropRef } from './backdrop';
import type { AgentId, Group as GroupChat, Message, Project } from '../shared/types';
import { AGENT_IDS, agentLabel } from '../shared/types';
import { latestFirst } from '../shared/order';
import type { Ctx } from './App';
import { api } from './api';
import { useEscape } from './escape';
import { panelTabs, type PanelTab } from './frame';
import { chatShape } from '../shared/crew-chat';
import { GroupFace } from './groups';
import { AgentMark, connectAgent, useAgents } from './agents';
import { Icon, JobMark, when } from './ui';
import { ProjectAvatar } from './avatar';
import { toast } from './menu';
import { useTalk } from './talk';
import { YOU_NAME } from './threads';
import { MAC, cmdKey, keys } from './platform';

type Group = 'Pinned' | 'Groups' | 'Crew' | 'Tasks' | 'Messages' | 'This crew member' | 'Settings' | 'Go to' | 'New' | 'Keyboard';

interface Item {
  id: string;
  group: Group;
  label: string;
  /** Extra words it answers to, like "switch" or "model". */
  words?: string;
  /** For things you made (projects, tasks, messages): match this text only, not the group's name. */
  hay?: string;
  hint?: string;
  icon?: ReactNode;
  /** A second line under the label, like the words around a match in a message. */
  sub?: ReactNode;
  /** Left out until something is typed. */
  quiet?: boolean;
  run: () => void;
}

/** Where a picked result opens: a task's chat, and the message to show. */
export type OpenAt = { taskId?: string; messageId?: string };

/** Runs once search has closed, so a key it sends acts on the chat, not on search (⌘F would find in search itself). */
const afterClose = (fn: () => void) => window.setTimeout(() => requestAnimationFrame(fn), 0);

/** How many messages a search lists, newest first. */
const MAX_MESSAGES = 40;

/**
 * ⌘K, or the search button at the top of the sidebar: one box to find a project, bot, task or anything said
 * in a chat, or a setting or an action, so nothing needs hunting through menus.
 * Typing "switch" lists moving this project to another AI.
 */
export function Palette({ ctx, project, onClose, onNew, onView, onOpen, onOpenGroup, onNav }: { ctx: Ctx; project: Project | null; onClose: () => void; onNew: (k: 'newbot' | 'newproject' | 'newgroup') => void; onView: (v: 'chat' | 'computer' | PanelTab) => void; onOpen: (p: Project, at?: OpenAt) => void; onOpenGroup: (g: GroupChat) => void; onNav: (k: 'prev' | 'next' | 'needs' | 'pin') => void }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const { view } = useAgents();
  const talks = useTalk().can;
  const list = useRef<HTMLDivElement>(null);
  useEscape(true, onClose);
  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    if (project) {
      const cur = project.agent || 'claude';
      // Connected AIs first: those switch in one step.
      const isReady = (a: AgentId) => !!view?.agents.find((x) => x.id === a)?.ready;
      for (const a of [...AGENT_IDS].sort((x, y) => Number(isReady(y)) - Number(isReady(x)))) {
        if (a === cur) continue;
        const v = view?.agents.find((x) => x.id === a);
        const ready = !!v?.ready;
        out.push({
          id: 'run-' + a,
          group: 'This crew member',
          label: `Run ${project.name} on ${agentLabel(a)}`,
          words: 'switch agent ai model change move',
          hint: !v ? '' : ready ? 'Connected' : 'Connect first',
          // An AI that isn't connected can't be switched to in one step, so it shows only once you type for it:
          // four "Connect first" rows used to fill the first screen and push Go to and New out of sight.
          quiet: !ready,
          icon: <AgentMark id={a} />,
          run: () => (ready ? switchTo(ctx, project, a) : connectAgent(a)),
        });
      }
      const goTab: Record<PanelTab, { label: string; words: string; icon: string }> = {
        work: { label: 'Work', words: 'open view panel tasks jobs board list', icon: 'tasks' },
        details: { label: project && chatShape(project) === 'work' ? 'Project settings' : 'Crew member settings', words: 'open view panel setup details settings folders memory usage', icon: 'settings' },
      };
      out.push({ id: 'view-chat', group: 'Go to', label: 'Chat', words: 'open view tab', icon: <Icon name="chat" size={16} />, run: () => onView('chat') });
      for (const t of panelTabs(project || undefined)) {
        const g = goTab[t];
        out.push({ id: 'view-' + t, group: 'Go to', label: g.label, words: g.words, icon: <Icon name={g.icon} size={16} />, run: () => onView(t) });
      }
      out.push({ id: 'view-computer', group: 'Go to', label: 'Computer', words: 'open view panel sandbox browser screen', icon: <Icon name="screen" size={16} />, run: () => onView('computer') });
      // Memory isn't a tab any more (it's a row in Details), so this opens it in the chat's place.
      out.push({ id: 'view-memory', group: 'Go to', label: 'Memory', words: 'open view notes remember', icon: <Icon name="memory" size={16} />, run: () => ctx.openMemory() });
    }
    const set = (id: string, label: string, words: string, section: Parameters<Ctx['openSettings']>[0]) => out.push({ id, group: 'Settings', label, words, hint: 'Settings', icon: <Icon name="settings" size={16} />, run: () => ctx.openSettings(section) });
    // The pages, then the settings on them, so one is found by its own name too.
    set('general', 'General', 'preferences', 'general');
    set('your-account', 'Account', 'google sign in sign out devices iphone phone', 'accounts');
    set('default-ai', 'AI', 'agent model claude chatgpt grok gemini antigravity', 'models');
    set('usage', 'Usage', 'plan limits tokens cost spend quota reset claude chatgpt antigravity', 'usage');
    set('git', 'Git', 'github bitbucket sign in pull requests pr', 'git');
    set('mcp', 'Apps', 'mcp servers tools import connectors apps', 'mcp');
    set('advanced', 'Computers', 'sandbox browser docker orbstack server vps ego chrome advanced', 'computers');
    set('routines', 'Routines', 'schedule routines recurring', 'routines');
    set('storage', 'Storage', 'disk space data', 'storage');
    set('connect', 'Connect an AI', 'agent plan api key sign in claude chatgpt grok gemini', 'models');
    set('set-theme', 'Theme', 'dark light mode appearance', 'general');
    set('set-notify', 'Notifications', 'notify mute needs you ready replies', 'general');
    set('set-awake', `Keep this ${MAC} awake`, 'sleep plugged in reachable', 'general');
    if (talks) set('set-talk', 'Talk instead of type: language, names, send it', 'dictation microphone voice speech whisper', 'general');
    set('set-version', 'Surfers version and updates', 'about check for updates', 'about');
    set('set-ai-updates', 'Check AI tools for updates', 'version claude code codex grok gemini antigravity cli', 'models');
    set('set-autofix', 'Fix failing checks automatically', 'ci autofix pull request', 'git');
    set('set-devices', 'Devices', 'iphone phone remove allow', 'devices');
    set('set-copies', 'Task copies', 'worktrees leftover disk', 'storage');
    set('set-export', 'Export everything', 'backup data json', 'storage');
    out.push({ id: 'new-bot', group: 'New', label: 'New crew member', words: 'create bot job', hint: keys('⌘N'), icon: <Icon name="plus" size={16} />, run: () => onNew('newbot') });
    out.push({ id: 'new-project', group: 'New', label: 'New project', words: 'create bot job repo code folder', icon: <Icon name="plus" size={16} />, run: () => onNew('newproject') });
    out.push({ id: 'new-group', group: 'New', label: 'New group', words: 'create team channel bots together', hint: keys('⇧⌘N'), icon: <Icon name="plus" size={16} />, run: () => onNew('newgroup') });
    // The shortcuts worth knowing, each one runnable from here too. The rest show next to their item above.
    const key = (id: string, label: string, hint: string, words: string, run: () => void) => out.push({ id: 'key-' + id, group: 'Keyboard', label, hint, words: 'keyboard shortcut keys ' + words, run });
    key('prev', 'Chat above in the sidebar', keys('⌥⌘↑'), 'previous up crew group', () => onNav('prev'));
    key('next', 'Chat below in the sidebar', keys('⌥⌘↓'), 'next down crew group', () => onNav('next'));
    key('needs', 'Next that needs you', keys('⌥⌘N'), 'waiting question answer', () => onNav('needs'));
    key('pins', 'Open a pinned chat, in order', `${keys('⌘1')} – ${keys('⌘9')}`, 'pin pinned favourite jump switch crew group', () => onNav('pin'));
    key('find', 'Find in this chat', keys('⌘F'), 'search text page', () => afterClose(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', [cmdKey]: true, bubbles: true }))));
    key('back', 'Back to the chat', keys('⌘['), 'close task thread', () => afterClose(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', code: 'BracketLeft', [cmdKey]: true, bubbles: true }))));
    key('side', 'Close or open the sidebar', keys('⌘\\'), 'fold collapse hide show full width', () => afterClose(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', code: 'Backslash', [cmdKey]: true, bubbles: true }))));
    key('settings', 'Settings', keys('⌘,'), 'preferences', () => ctx.openSettings());
    // Sent to the page, not the window: ⌘I is caught on the way down and must not also be heard on the way back up.
    const press = (k: string, code: string, to: EventTarget = window) => afterClose(() => to.dispatchEvent(new KeyboardEvent('keydown', { key: k, code, [cmdKey]: true, bubbles: true })));
    key('details', 'Open or close Details', keys('⌘I'), 'side panel crew member group settings info', () => press('i', 'KeyI', document.body));
    if (project) {
      const n = panelTabs(project).length;
      key('tabs', n > 1 ? 'Beside the chat: Work, then Details' : 'Beside the chat: Details', n > 1 ? `${keys('⌥⌘1')} – ${keys('⌥⌘' + n)}` : keys('⌥⌘1'), 'details work tasks panel switch', () => afterClose(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', altKey: true, [cmdKey]: true, bubbles: true }))));
    }
    key('attach', 'Attach files', keys('⌘U'), 'upload file image paperclip', () => press('u', 'KeyU'));
    if (talks) key('talk', 'Talk instead of type', keys('⌘D'), 'microphone dictation speak voice listen', () => press('d', 'KeyD'));
    key('again', 'Open Find, then step to the next or previous match', `${keys('⌘G')} · ${keys('⇧⌘G')}`, 'search step result', () => press('f', 'KeyF'));
    key('undo', 'Undo the last removal', keys('⌘Z'), 'take back restore', () => press('z', 'KeyZ'));
    key('delete', 'Delete the sidebar row you have selected (shown here as a reminder)', keys('⌘⌫'), 'remove confirm', () => undefined);
    return out;
  }, [project, view, talks]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = useMemo(() => findThings(ctx, words, onOpen, onOpenGroup), [ctx.snap, q]);
  const matches = (i: Item) => words.every((w) => (i.hay ?? i.label + ' ' + (i.words || '') + ' ' + i.group).toLowerCase().includes(w));
  const shown = rank([...found, ...items.filter((i) => matches(i) && (words.length > 0 || !i.quiet))], q);
  const pick = Math.min(at, Math.max(0, shown.length - 1));
  useEffect(() => setAt(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [pick]);
  const go = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.run();
  };
  let last = '';
  return (
    <div ref={backdropRef} className="backdrop pal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pal" role="dialog" aria-modal="true" aria-label="Search">
        <div className="pal-in">
          <Icon name="search" size={16} />
          <input
            autoFocus
            placeholder="Search your crew, messages and settings"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setAt(Math.min(pick + 1, shown.length - 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setAt(Math.max(pick - 1, 0)));
              else if (e.key === 'Enter') (e.preventDefault(), go(shown[pick]));
            }}
            role="combobox"
            aria-expanded="true"
            aria-controls="pal-list"
          />
          <kbd className="side-kbd">Esc</kbd>
        </div>
        <div className="pal-list" id="pal-list" role="listbox" ref={list}>
          {shown.length === 0 && <p className="faint pal-none">Nothing matches “{q}”.</p>}
          {shown.map((i, n) => {
            const cap = i.group !== last ? <div className="pal-cap" key={'cap-' + i.group}>{i.group}</div> : null;
            last = i.group;
            return [
              cap,
              <button key={i.id} role="option" aria-selected={n === pick} className={'pal-item' + (i.sub ? ' two' : '')} onMouseMove={() => setAt(n)} onClick={() => go(i)}>
                <span className="pal-ic">{i.icon}</span>
                {i.sub ? (
                  <span className="pal-two">
                    <span className="pal-top">
                      <span className="pal-label">{i.label}</span>
                      {i.hint && <em>{i.hint}</em>}
                    </span>
                    <span className="pal-sub">{i.sub}</span>
                  </span>
                ) : (
                  <>
                    <span className="pal-label">{i.label}</span>
                    {i.hint && <em>{i.hint}</em>}
                  </>
                )}
              </button>,
            ];
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Closest names first, so "chat" picks Chat before "Run on ChatGPT". Groups stay together:
 * a group moves up by its best match, and keeps its own order otherwise.
 */
function rank(list: Item[], q: string): Item[] {
  const s = q.trim().toLowerCase();
  if (!s) return list;
  const score = (i: Item) => {
    // A message matched on what was said, not on its label, so it ranks under a name that matches.
    if (i.group === 'Messages') return 4;
    const l = i.label.toLowerCase();
    return l === s ? 0 : l.startsWith(s) ? 1 : l.split(/\s+/).includes(s) ? 2 : l.split(/\s+/).some((w) => w.startsWith(s)) ? 3 : 4;
  };
  const best = new Map<string, number>();
  for (const i of list) best.set(i.group, Math.min(best.get(i.group) ?? 9, score(i)));
  const at = new Map(list.map((i, n) => [i, n]));
  return [...list].sort((a, b) => (best.get(a.group)! - best.get(b.group)!) || (a.group === b.group ? score(a) - score(b) || at.get(a)! - at.get(b)! : at.get(a)! - at.get(b)!));
}

/** Moves a project to another AI. Its next turn starts with the conversation so far; memory and tasks stay. */
export function switchTo(ctx: Ctx, project: Project, a: AgentId) {
  void ctx.run(async () => {
    await api('PATCH', `/api/projects/${project.id}`, { agent: a });
    toast(`${project.name} runs on ${agentLabel(a)} now`);
  });
}

/**
 * Projects, bots, tasks and chat messages that match every word typed. With nothing typed, the projects and bots
 * you used last, so the box also works as a quick switcher.
 */
function findThings(ctx: Ctx, words: string[], onOpen: (p: Project, at?: OpenAt) => void, onOpenGroup: (g: GroupChat) => void): Item[] {
  const { projects, tasks, messages } = ctx.snap;
  const groups = ctx.snap.groups || [];
  const has = (text: string) => {
    const t = text.toLowerCase();
    return words.every((w) => t.includes(w));
  };
  const byId = new Map(projects.map((p) => [p.id, p]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const out: Item[] = [];
  // Before you type: your pinned chats first, in pin order (as the sidebar has them), then the latest of the rest.
  const pinned = words.length ? [] : latestFirst<Project | GroupChat>(groups, projects).filter((x) => x.pinnedAt);
  for (const x of pinned) {
    const g = groups.find((y) => y.id === x.id);
    const p = byId.get(x.id);
    if (g) out.push({ id: 'g-' + g.id, group: 'Pinned', label: g.name, hay: '', hint: `${g.members.length} crew`, icon: <GroupFace ctx={ctx} group={g} size={20} />, run: () => onOpenGroup(g) });
    else if (p) out.push({ id: 'p-' + p.id, group: 'Pinned', label: p.name, hay: '', hint: chatShape(p) === 'work' ? 'Project' : 'Direct chat', icon: <ProjectAvatar project={p} size={20} />, run: () => onOpen(p) });
  }
  const unpinned = <T extends { pinnedAt?: number }>(list: T[]) => (words.length ? list : list.filter((x) => !x.pinnedAt));
  const recentGroups = unpinned([...groups].sort((a, b) => b.lastActivity - a.lastActivity));
  for (const g of words.length ? recentGroups.filter((g) => has(g.name + ' ' + (g.about || ''))) : recentGroups.slice(0, 4)) {
    out.push({
      id: 'g-' + g.id,
      group: 'Groups',
      label: g.name,
      hay: '',
      hint: `${g.members.length} crew`,
      icon: <GroupFace ctx={ctx} group={g} size={20} />,
      run: () => onOpenGroup(g),
    });
  }
  const recent = unpinned([...projects].sort((a, b) => b.lastActivity - a.lastActivity));
  for (const p of words.length ? recent.filter((p) => has(p.name + ' ' + (p.job || ''))) : recent.slice(0, 6)) {
    const inGroup = groups.find((g) => g.members.includes(p.id));
    // A crew with a repo is a project (the sidebar's Projects list); the rest are chats with a crew member.
    const hint = chatShape(p) === 'work' ? 'Project' : inGroup ? `DM · in ${inGroup.name}` : 'Direct chat';
    out.push({ id: 'p-' + p.id, group: 'Crew', label: p.name, hay: '', hint, icon: <ProjectAvatar project={p} size={20} />, run: () => onOpen(p) });
  }
  if (!words.length) return out;
  for (const t of tasks) {
    const p = byId.get(t.projectId);
    if (!p || !has(t.title)) continue;
    out.push({ id: 't-' + t.id, group: 'Tasks', label: t.title, hay: '', hint: p.name, icon: <JobMark t={t} usage={ctx.snap.usage} />, run: () => onOpen(p, { taskId: t.id }) });
  }
  let n = 0;
  for (let i = messages.length - 1; i >= 0 && n < MAX_MESSAGES; i--) {
    const m = messages[i];
    if (!isSaid(m) || m.react || !m.text || !has(m.text)) continue;
    const p = byId.get(m.projectId);
    if (!p) continue;
    const t = m.taskId ? taskById.get(m.taskId) : undefined;
    if (m.taskId && !t) continue;
    n++;
    const where = t ? `${p.name} · ${t.title}` : p.name;
    out.push({
      id: 'm-' + m.id,
      group: 'Messages',
      label: where,
      hay: '',
      hint: when(m.at),
      icon: <ProjectAvatar project={p} size={20} />,
      sub: <Snippet m={m} words={words} />,
      run: () => onOpen(p, { taskId: t?.id, messageId: m.id }),
    });
  }
  return out;
}

/** The words around the first match in a message, with every match in bold. */
export function Snippet({ m, words }: { m: Message; words: string[] }) {
  const flat = plain(m.text);
  const low = flat.toLowerCase();
  const hits = words.map((w) => low.indexOf(w)).filter((x) => x >= 0);
  const first = hits.length ? Math.min(...hits) : 0;
  let start = Math.max(0, first - 36);
  if (start > 0) start = flat.indexOf(' ', start) + 1 || start;
  const text = (start > 0 ? '…' : '') + flat.slice(start, start + 160);
  const re = new RegExp('(' + words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  return (
    <>
      {m.role === 'user' && <span className="pal-who">{YOU_NAME}: </span>}
      {text.split(re).map((part, k) => (k % 2 ? <b key={k}>{part}</b> : part))}
    </>
  );
}

/** A message as one line of plain words: no markdown marks, no line breaks. */
export function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*`#>~|]+/g, '')
    .replace(/(^|[^\w])_+|_+(?=[^\w]|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * After a search opens a chat, scrolls to the message you picked and makes it glow for a moment.
 * The chat may still be opening, so it looks for the message for a little while.
 */
export function flashMessage(id: string) {
  let tries = 0;
  const look = () => {
    const el = document.querySelector<HTMLElement>(`[data-msg="${CSS.escape(id)}"]`);
    if (!el) {
      // A long chat draws only its newest part: ask it to draw this message too (useShownFrom in views.tsx).
      if (tries === 0) window.dispatchEvent(new CustomEvent('surfers-reveal', { detail: { id } }));
      if (++tries < 40) window.setTimeout(look, 50);
      return;
    }
    el.dispatchEvent(new CustomEvent('surfers-unpin', { bubbles: true }));
    // Put it in the middle at once, and again each frame until it stops moving (pictures above may still be
    // loading), then flash it. A smooth scroll would be cut short by the chat keeping your place.
    const sc = el.closest<HTMLElement>('.scroll');
    let still = 0;
    let frames = 0;
    const settle = () => {
      if (!el.isConnected) return;
      if (sc) {
        const b = sc.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const d = r.top - b.top - Math.max(0, (b.height - r.height) / 2);
        if (Math.abs(d) > 1) (sc.scrollTop += d), (still = 0);
        else still++;
      } else el.scrollIntoView({ block: 'center' });
      if (sc && still < 3 && ++frames < 60) return void requestAnimationFrame(settle);
      el.classList.remove('found');
      void el.offsetWidth;
      el.classList.add('found');
      window.setTimeout(() => el.classList.remove('found'), 2400);
    };
    settle();
  };
  // After the chat has opened and scrolled itself to the end.
  window.setTimeout(look, 120);
}
