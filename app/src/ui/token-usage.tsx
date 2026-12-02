import type { Project, Task, TokenUse } from '../shared/types';
import { costLabel, sessionWindow, tokensLabel, totalTokens } from '../shared/token-use';

/*
 * Usage in the side panel's Details (decisions.md, "Token use: where usage shows"): one row, and this page behind it.
 * Not the plan's limit bars: those are usage.tsx, and the session meter here borrows their bar.
 * What the open task used when a task is open, else the lead or the bot. Only what the agent's program reported
 * (Claude Code does), so there is no row before the first turn that reports any.
 */

export interface UsageOf {
  /** "this task", "the lead" or "this bot". */
  who: string;
  tokens: TokenUse;
  /** How many tokens its session holds now, and the size it is kept under. */
  context?: number;
  window: number;
}

/** Whose usage Details shows: the task open in the chat, else the project's lead or the bot itself. Null when nothing was reported yet. */
export function usageOf(project: Project, task: Task | undefined): UsageOf | null {
  if (task) return task.tokens ? { who: 'this task', tokens: task.tokens, context: task.context, window: sessionWindow('task', task.modelWindow) } : null;
  if (!project.leadTokens) return null;
  return { who: 'this crew member', tokens: project.leadTokens, context: project.leadContext, window: sessionWindow('lead', project.leadModelWindow) };
}

export function UsagePage({ use }: { use: UsageOf }) {
  const t = use.tokens;
  const over = !!use.context && use.context > use.window;
  return (
    <div className="us" data-usage>
      <div>
        <div className="us-big">{t.cost ? costLabel(t.cost) : tokensLabel(totalTokens(t)) + ' tokens'}</div>
        <p className="us-note">{t.cost ? `What ${use.who} has used so far, at API prices. Your plan counts usage its own way.` : `What ${use.who} has used so far.`}</p>
      </div>
      <div className="group us-kinds">
        <div className="grow"><span>Read again from its session</span><span className="us-n">{tokensLabel(t.cacheRead)} tokens</span></div>
        <div className="grow"><span>Added to its session</span><span className="us-n">{tokensLabel(t.cacheWrite + t.input)} tokens</span></div>
        <div className="grow"><span>Written by the agent</span><span className="us-n">{tokensLabel(t.output)} tokens</span></div>
      </div>
      {!!use.context && (
        <div>
          <div className="gcap"><span>Session</span></div>
          <div className="ubar us-meter" role="meter" aria-label="How full the session is" aria-valuemin={0} aria-valuemax={use.window} aria-valuenow={Math.min(use.context, use.window)} aria-valuetext={`${tokensLabel(use.context)} of ${tokensLabel(use.window)} tokens`}>
            <i style={{ width: Math.max(2, Math.min(100, (100 * use.context) / use.window)) + '%' }} />
          </div>
          <p className="us-note">
            Holds {tokensLabel(use.context)} tokens now.{' '}
            {over
              ? 'It summarises its older work on its next turn, to stay quick and cheap.'
              : `It summarises its older work before it reaches ${tokensLabel(use.window)}, to stay quick and cheap.`}
          </p>
        </div>
      )}
    </div>
  );
}
