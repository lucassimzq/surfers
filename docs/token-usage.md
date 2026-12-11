# Where the tokens go

Measured 22 Nov 2026 on the owner's Mac, before any change. Since then two things from the plan are built: a smaller auto-compact window, and usage recorded per turn (see "Built so far").

**Per call and per session, Surfers is not heavier than Claude Code. It spends more because it runs many full sessions at once, lets every session grow without limit, and pays to write a whole session again each time you come back after an hour.**

Memory and the app's own tools are a small part: about 2% and 1%.

## How this was measured

- **Real history, no new tokens.** The app's own recordings were empty (recording was off, and it never records runs on the Claude Code sign-in). Claude Code keeps its own file per session under `~/.claude/projects/`, with the usage the API reported for every call. Leads, bots and tasks are such sessions, and so are the sessions you ran in the Claude desktop app. A script read them (since removed). Nothing leaves the Mac.
- **Window.** 30 days up to 22 Nov 10:58, just before this task started. Surfers has run since 17 Nov, so its numbers cover six days.
- **Cost.** Tokens are not equal: on Opus 5.5 a cached token costs $0.20 per million to read, $8 to write (1-hour cache), fresh input $4 and output $20. So everything is added up at API list prices. Claude Code logs its own cost per session, and this report's total matches it to 100.0% over 33 task sessions.
- **Fixed sizes** are exact: one-call probes through `claude -p` that differ by one piece, counted on Haiku 5.5. The total agrees with real Opus sessions (27.4k predicted for a task's first call before the brief, 28.1k seen with it).
- **Estimates are marked.** How a Claude plan counts each kind of token toward its limits is not published, so "cost" here stands in for plan usage. That mapping is an estimate.

## Where the tokens go

| | Lead | Bot | Task | Claude Code, your own app |
|---|---|---|---|---|
| Sessions | 5 | 1 | 46 | 78 |
| Turns | 66 | 15 | 130 | 478 |
| Model calls | 199 | 130 | 3,245 | 4,849 |
| Cache read | 35.5M | 18.9M | 580M | 1,170M |
| Cache write | 2.7M | 1.4M | 11.5M | 25.5M |
| Fresh input | 498 | 276 | 8.6k | 9.8k |
| Output | 221k | 50k | 2.8M | 2.8M |
| Cost | $32.51 | $14.49 | $256.03 | $492.06 |
| Share of Surfers | 11% | 5% | 84% | |
| Cost per call | $0.16 | $0.11 | $0.06 | $0.10 |
| Cost per turn | $0.49 | $0.97 | $1.75 | $0.78 |
| Calls per turn | 3 | 9 | 25 | 10 |
| Context of the middle call | 188k | 152k | 137k | 206k |
| Biggest context | 403k | 305k | 583k | 690k |
| First call of a new session | 11.8k | 7.9k | 28.1k | 117.8k |

Surfers spent $303 in six days. Your own Claude Code sessions spent $492 in thirty.

Per unit of work the two are close: a task session cost $5.57 on average (71 calls), a session in your own app $6.20 (61 calls). By lines changed (Claude Code's own count) tasks cost $1.46 per 100 lines against $5.74.

What changed is volume. On 21 Nov tasks cost $149 and the lead $20 in one day. Your own Claude Code days in the same month ran from $6 to $76.

### Cost by kind of token

| | Lead | Bot | Task | Claude Code, your own app |
|---|---|---|---|---|
| Cache read | 22% | 26% | 45% | 47% |
| Cache write | 65% | 67% | 33% | 41% |
| Output | 14% | 7% | 22% | 11% |
| Of output, thinking | 14% | 18% | 27% | 23% |

Fresh input is under 0.1% everywhere: almost everything is cached.

### Cost by what filled the context

Each call pays again for everything already in the session. This table shares each call's input cost over what its context held.

**Task ($256)**

| What | Cost | Share |
|---|---|---|
| Reading files and searching through the shell (`cat`, `sed`, `grep`) | $44.80 | 17% |
| Output: replies, edits, tool calls | $33.88 | 13% |
| Helpers (subagents) | $28.73 | 11% |
| Its own earlier replies, carried along | $27.82 | 11% |
| Reading files with Read | $22.46 | 9% |
| Starting prompt, tools and brief | $21.28 | 8% |
| Writing the context again after an idle hour | $17.75 | 7% |
| Output: thinking | $14.10 | 6% |
| Sandbox screenshots | $10.88 | 4% |
| git diff, show, log | $8.84 | 3% |
| Builds and tests | $5.91 | 2% |
| Reading its own screenshots | $5.74 | 2% |
| Loading the app's tool definitions | $2.48 | 1% |
| Your messages and the brief | $2.20 | 1% |
| The rest | $9.16 | 4% |

**Lead ($32.51)**

| What | Cost | Share |
|---|---|---|
| Writing the context again after an idle hour | $16.78 | 52% |
| Output | $4.42 | 14% |
| Its own earlier replies and briefs, carried along | $3.22 | 10% |
| Reading and searching files | $3.72 | 11% |
| The app's tools (start_task, show_artifact and the rest) | $1.92 | 6% |
| Your messages and [updates] | $1.39 | 4% |
| Starting prompt and tools | $0.79 | 2% |

**Bot ($14.49)**

| What | Cost | Share |
|---|---|---|
| Writing the context again after an idle pause | $7.90 | 54% |
| Sandbox screenshots | $3.47 | 24% |
| Output | $1.01 | 7% |
| Web pages and searches | $0.80 | 6% |
| The rest | $1.31 | 9% |

## What every call carries

Exact token counts from the probes.

| Part | Task | Lead or bot, new today |
|---|---|---|
| Claude Code's own prompt and built-in tools | 18,768 | 7,417 (five read-only tools) |
| The app's tools | 321 up front (names only) | 5,448 (17 tools, all loaded) |
| The app's prompt: role, folders, rules | 2,080 | 1,668 |
| The app's prompt: reply layout | 553 | 553 |
| Memory: intro and index of 8 files | 255 | 255 |
| Memory: 85 older notes, in full | 4,849 | 4,849 |
| Sandbox rules | 525 | about 525 |
| Sandbox tools | fetched when needed | about 1,930 |
| **Before the first message** | **27,351** | **about 22,600** |

Notes on the table:

- **Tasks fetch the app's tools on demand.** Claude Code only lists their names and the task loads the ones it uses with ToolSearch, usually 7 to 9 of 27 (about 2 to 3k tokens, and one extra round trip). All 16 app tools would be 5,384 tokens, the 11 sandbox tools 1,931.
- **Leads and bots load every app tool up front,** because they run with five built-in tools and no ToolSearch. `ask_form` alone is about 1,440 tokens. (Since then they get ToolSearch too, so new lead and bot sessions fetch the app's tools on demand like tasks. A session that already ran without it keeps loading them up front until it is summarised or cleared: that is Claude Code's own rule.)
- **Inside the task rules,** the artifact rule is 270 tokens and the memory rule 291.
- **The older notes are the biggest piece of the app's prompt:** 4,849 of 8,262 tokens. Each note's id costs about ten tokens.
- **Real leads carry less than this table** (11.8k on their first call) because they started before memory had notes, and a session keeps its first prompt. See "The prompt is frozen" below.

Compared with Claude Code on the same Mac:

| Start of a session | Tokens |
|---|---|
| Plain `claude`, repo settings only | 18,768 |
| A lead today (estimate from the parts above) | about 22,600 |
| A task | 27,351 |
| Plain `claude` with your own settings, plugins and MCP servers | 62,212 |
| Your Claude desktop app sessions (middle one) | 117,800 |

The app starts Claude Code without your global settings and MCP servers, so a task starts with less than half of what plain `claude` carries on this Mac, and a quarter of what the desktop app carries.

## The benchmark

Three small jobs, each run once on Sonnet 5.5 at medium effort, on copies of this repo. Nine runs, $1.35 in all at API prices.

| Job | Way | Calls | First call | Cost |
|---|---|---|---|---|
| Answer a question about the code | Surfers (the lead answered itself) | 4 | 15.6k | $0.107 |
| | Claude Code, your settings | 7 | 64.1k | $0.396 |
| | Claude Code, repo settings only | 6 | 20.6k | $0.105 |
| Add a make target and a README line | Surfers (lead 2 calls, task 8) | 10 | 22.8k | $0.156 |
| | Claude Code, your settings | 5 | 64.1k | $0.166 |
| | Claude Code, repo settings only | 5 | 20.6k | $0.066 |
| Fix a small bug with a test | Surfers (lead 2 calls, task 6) | 8 | 22.9k | $0.139 |
| | Claude Code, your settings | 3 | 64.2k | $0.145 |
| | Claude Code, repo settings only | 3 | 20.7k | $0.073 |

"Your settings" is plain `claude -p` as you run it, with your plugins and MCP servers. "Repo settings only" is `claude -p --setting-sources project --strict-mcp-config`, which is what the app starts from. The benchmark project had no memory and no sandbox, so its task started at 22.8k tokens, not 28.1k.

What it shows:

- **Against plain Claude Code as you run it, Surfers cost the same or less:** $0.156 against $0.166, $0.139 against $0.145, and $0.107 against $0.396 for the question. Plain Claude Code on this Mac starts every session at 64k tokens.
- **Against bare Claude Code, Surfers cost about twice as much on these tiny jobs:** $0.156 against $0.066 and $0.139 against $0.073. Three things make the gap:
  - The lead's turn: 2 calls, $0.03, a fifth of the total. It read AGENTS.md and wrote a brief.
  - More round trips in the task: 8 against 5, and 6 against 3. One is ToolSearch, one is `finish`, and the rest is the task running the whole of `make check` because the brief repeated AGENTS.md. Bare Claude Code ran only what it was asked to. The task also took two minutes, against 12 to 19 seconds.
  - A slightly bigger start: 22.8k tokens against 20.6k.
- **The gap is a fixed few cents per job, not a multiplier.** On a real task of 71 calls it is a few percent. The question never became a task: the lead answered it itself in 4 calls.

One run each, so differences under about 20% are noise.

## What was checked

Each suspect from the brief, in the code and in the data.

| Suspect | Finding |
|---|---|
| A new `claude` process per turn breaks the cache | No. In 3,574 calls by leads, bots and tasks there was not one cache miss without a cause. All 30 misses were idle time longer than the cache lasts |
| The prompt changes between turns (memory index, timestamps, tool order) | No, and it cannot: see "The prompt is frozen" |
| The lead wakes for every [updates] batch | No. 0 of 66 lead turns were updates alone. Updates wait in `p.pending` and ride on your next message (23 turns, 41,544 characters in all). Pull request polling makes no model call |
| `set_plan` and `update_checklist` round trips | 218 calls, nearly always next to other tools. Alone in 21 replies: $0.58 in all |
| ToolSearch | 98 calls, one extra round trip at the start of each task: $2.48 with the definitions it loads |
| Tasks re-reading the docs | Yes. About 10.7k tokens per task on AGENTS.md, DESIGN.md, decisions.md and the rest: 5.4% of task cost. `docs/decisions.md` is about 22k tokens by itself |
| Tasks re-reading code | `orchestrator.ts` was read 28 times in 6 sessions, `views.tsx` 17 times in 7 |
| Screenshots | Every sandbox action returns a 1440 x 900 screenshot, about 1,900 tokens, which stays in the session: 4% of task cost and 24% of the bot's. Tasks reading their own screenshots add 2% |
| Big tool results | Claude Code already cuts them: shell output over about 30k characters is saved to a file with a 2 KB preview, and Read stops at 2,000 lines. The biggest single results were whole-file reads of 15k to 25k tokens |
| Model and effort | The same as your own Claude Code: Opus 5.5, medium, adaptive thinking. 30% of task calls ran at high effort. Thinking is 6% of task cost |
| Helpers (subagents) | 22 launches, $28.73, all on Opus 5.5: 11% of task cost |
| Auto-compaction | Never happened. Claude Code compacts a 1M-window model at about 967k tokens by default, and the app sets no smaller window. Sessions reached 583k (task) and 403k (lead) |
| Memory | 4,849 tokens of older notes plus 255 of index in every new session, and 61 read_memory calls (36.6k tokens in all): about 2% together |
| Background model calls | None. Every one of the 3,701 requests was a turn's own call. The only call the app starts by itself is "Sort into files", which you press |
| The API key route | Sessions run through the Agent SDK with an API key used the 5-minute cache, so any pause over five minutes wrote the context again: $6.24 in the few such sessions |

### The prompt is frozen

Claude Code builds the system prompt once, on a session's first request, and keeps using it after `--resume` until the session is compacted. This is in its CLI reference, and the session files show it: the main lead has sent the same prompt since 18 Nov.

Two things follow:

- **Good for cost.** Nothing the app rebuilds per turn can break the cache.
- **Bad for behaviour.** The prompt the app rebuilds on every turn (`leadSystem`, `taskSystem`) only counts on a session's first turn. A lead that started before memory had files still has no memory index and none of the later rule changes. It only gets them when its session is compacted or replaced.

## Top causes, ranked

Share of the $303 spent by leads, bots and tasks.

| # | Cause | Cost | Share |
|---|---|---|---|
| 1 | Sessions grow without limit and every call re-reads all of it. Part above 150k tokens of context | $51.67 | 17% |
| 2 | Writing the whole session again after an idle hour (lead $16.78, bot $7.90, tasks $17.75) | $42.43 | 14% |
| 3 | Helpers running on Opus 5.5 | $28.73 | 9% |
| 4 | A model turn for merge, open pull request and update from main (29 turns, $0.72 each) | $21.02 | 7% |
| 5 | Screenshots: sandbox ($14.35) and tasks reading their own ($5.74) | $20.09 | 7% |
| 6 | Every task reading the same docs | $12.51 | 4% |
| 7 | The app's own prompt in tasks, of which older notes are 59% | about $6 | 2% |
| 8 | Built-in tools the app never uses (4,898 tokens on every task call) | about $3 | 1% |
| 9 | The app's tool definitions and ToolSearch | $2.48 | 1% |

Rows 1, 2 and 4 overlap: $9.06 of row 4 is idle rewriting, and a smaller session makes every rewrite cheaper. Row 1 is an upper estimate (see the plan).

The rest, about half, is the work itself: output, reading code, and carrying a working context. That part is the same in Claude Code. The levers there are the model (Sonnet 5.5 costs half of Opus 5.5 per token), the effort, and how many tasks you start.

## Plan

Savings are shares of total spend by leads, bots and tasks, from the six days measured. All are estimates.

### Quick wins

| Change | Saves | Risk | Do you see it? |
|---|---|---|---|
| **1. Give every session a smaller auto-compact window.** Built: `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, 150k for leads and bots and 500k for tasks (200k until 2026-11-24) | Up to 17% at 150k for all, 13% with tasks at 200k. Likely about half of that, because a summary costs a call and the agent reads some things again | Medium. The agent keeps a summary of older work, not the detail | No. Long sessions may pause once while summarising. A compacted session also picks up the current prompt and memory index |
| ~~2. Do tapped Merge, Open pull request and Update from main in the app~~ | Dropped by the owner | | See "Looked at and not recommended" |
| **3. Run helpers on Sonnet 5.5.** Set `CLAUDE_CODE_SUBAGENT_MODEL` in the environment the app gives Claude Code | About 5% | Low to medium: searches and summaries by a lighter model | No |
| **4. Smaller or fewer screenshots.** Return a screenshot from `computer_screenshot`, `computer_open_url` and clicks, and only text after typing, keys and scrolling (half of all sandbox calls). Or scale to 1024 x 640, which halves the tokens. JPEG quality does not change the token count, only the pixel size does | 2 to 3%, and 10 to 15% of a sandbox bot | Medium: the agent sees less between steps | No |
| **5. Sort the older notes into files.** Press Sort into files on Memory. No code. New sessions then carry a 255-token index, not 4,849 tokens of notes | 1 to 1.5% | Low | Memory shows files |
| **6. Drop built-in tools the app does not use.** Kept for now by the owner (22 Nov). `disallowedTools`: AskUserQuestion (the app cannot answer it), ScheduleWakeup, Workflow, ReportFindings, ListAgents. None was called in 3,245 task calls except AskUserQuestion once. Measured: 4,898 tokens less on every task call | About 1% | Low | No |
| **7. Slim the docs every agent is told to read.** AGENTS.md sends each agent through spec, screens, DESIGN and all of decisions.md. Point it at the spec and tell it to search decisions.md for its area, or split decisions.md by area | 2 to 4% | Low to medium: an agent misses a decision | No |
| **8. With an API key, ask for the 1-hour cache.** Set `ENABLE_PROMPT_CACHING_1H=1` for the Agent SDK engine | Only on the API key route: there it removes most rewrites between 5 and 60 minutes | Low. 1-hour writes cost 2x fresh input, 5-minute ones 1.25x. On this history the 1-hour cache is cheaper for leads and tasks | No |

### Bigger changes

| Change | Saves | Risk | Do you see it? |
|---|---|---|---|
| **A. Start a fresh lead or bot session when the old one is big and has gone cold.** When a turn starts more than an hour after the last and the session is over about 60k tokens, start a new session from the recap the app already builds (`recap`, `freshFrom`) plus memory and the task list. A rewrite then costs cents, not $2 to $3, and the lead gets the current prompt | About 7%, half of lead and bot cost | Medium: the lead forgets chat detail that is not in the recap, memory or the task list | Maybe a quiet "New session" line |
| **B. The same for a finished task that gets a message hours later.** Resume from a recap (brief, summary, checklist, changed files) through `resumeRecap`, not the whole history | 3 to 5% | Medium: it loses its working detail | No |
| **C. Record usage per turn.** Built: recorded per turn, shown as a Usage row in Details. The size can later trigger A and B | None by itself. It makes A and B possible and makes cost visible | Low | Yes: a token count per task, if you want one |
| **D. Read pages as text first in the sandbox.** A page-text or outline tool, with screenshots only when the layout matters | Most of the screenshot cost: up to 5% | Medium to high: a new tool to build and test | No |
| **E. Trim what the lead loads.** `ask_form` is 1,440 tokens and the sandbox tools 1,930, on every lead call. Shorter descriptions, or sandbox tools only for projects that use one | Under 1% | Low | No |

Together the quick wins that remain come to roughly a fifth to a quarter of spend. That total is an estimate, and the parts overlap.

### Looked at and not recommended

- **Doing tapped Merge and Open pull request in the app, without a model turn.** Dropped by the owner on 22 Nov: the app must be good for any kind of work (videos, Figma, Excel), not only git, so suggested steps stay with the agent and are not replaced by hardcoded actions.
- **A 5-minute cache.** Replaying this history with a 5-minute cache costs more for leads ($39.72 against $33.01) and tasks ($240.71 against $231.97). The 1-hour cache Claude Code picks on a plan is right.
- **Keeping sessions warm with a ping.** It needs a real model turn through Claude Code, adds noise to the session and spends plan usage while you are away. A smaller session does the same job.
- **Rebuilding the prompt every turn** (`--system-prompt-snapshot off`). It would deliver memory changes to running sessions, and write the whole session again each time memory changes.
- **Fewer `set_plan` and `update_checklist` calls, debouncing [updates].** They cost almost nothing.

### Not checked

- Claude Code has an idle compaction setting (`idleCompaction`, from 200k tokens by default). It never fired in these sessions, where leads came back at 300k to 400k after hours away. Whether it applies to `-p` runs was not tested. If it does, switching it on is the cheapest form of change A.
- Plan limits: the report prices tokens at API rates. How the plan weighs cache reads against writes is not published.

## Built so far

**A smaller auto-compact window (quick win 1).** Every Claude turn now runs with `CLAUDE_CODE_AUTO_COMPACT_WINDOW`: 150,000 tokens for leads and bots, 500,000 for tasks (`COMPACT_WINDOW` in `app/src/shared/token-use.ts`). A window you set yourself wins.

Tasks went from 200,000 to 500,000 on 2026-11-24, at the owner's ask: a task that summarised every 140k to 160k lost the detail it was working on and paid for each summary. Today's Claude models hold 1,000,000 by default (no `[1m]` suffix), so a task now summarises at about 350k to 400k. Claude Code caps the window at the model's own, so a model that holds less (or `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`) summarises at its own limit and never fails for it. The app does not add `[1m]` to older models (Opus 4.6, Sonnet 4.6), which on Pro plans would bill usage credits. The Session meter in Usage shows the smaller of 500k and the window Claude Code reports for the model (`contextWindow` in the result's `modelUsage`, kept as `Task.modelWindow`).

Cost: on the API key the 1M window has no long-context premium (except Haiku 5.5 above 100k), but every call of a bigger session reads more from the cache, so a long task costs more per call and less in summaries. Plan users see the same in their limits.

Codex and Antigravity get no window from the app: they summarise at their own limit (Codex at about 90% of the model's window), so they never compacted at 200k.

**Same brain on every AI (`app/src/server/same-brain.ts`).** The other AIs read the app's rules only when a session starts, and the app can't set when they summarise. So:

- Rules: the app keeps a short hash of the rules each saved session last got (`Task.sessionRules`, `Project.leadSessionRules`, `Thread.coordSessionRules`). A resumed Codex, Grok, Gemini or Antigravity session whose rules changed since gets the whole block again before the prompt. Unchanged rules send nothing extra. The data store's revision and row counts don't count as a change.
- Size: before a turn, a session of another AI that holds 80% of its window (the same 150k / 500k as Claude, or the model's own when smaller) isn't resumed. A new session starts from the app's handover (brief, last summary, Fixed and left list, changed files, recent messages; the recent chat for a lead), and the run shows the step "Started a new session from a recap to keep it small". Only when the AI reported how full its session is.
- Meter: Codex reports the thread's token totals, how full it is and the model's window (`thread/tokenUsage/updated`), and its own summaries show as the same step as Claude's. ACP agents fill the meter when they send ACP's `usage_update` (how full, window) and a turn's `usage` in their prompt answer (a draft in ACP, read as that turn's use). An agent that sends none shows none.

It was tried on a real session first, on Haiku 5.5 with a 100,000 window, run the way the app runs Claude Code (`claude -p`, then `--resume`):

- Claude Code summarised at 78,227 tokens, down to 17,116, in 9.7 seconds. On the resumed turn it summarised again at 67,917, down to 4,743. So it acts at about 70 to 80% of the window: roughly 105k to 120k for a lead and 140k to 160k for a task.
- After both summaries the session still answered with the facts it had read before them.
- Claude Code reports each summary as a `compact_boundary` message. The run shows it as the step "Summarised its earlier work to keep the session small".
- A summarised session also takes the app's current prompt, so a long-lived lead gets today's memory index and rules at its next summary.

Not measured yet: what it saves on real work. A week of real use will show it: smaller "context of the middle call", and a number under "compactions".

**Usage recorded per turn (bigger change C, first half).** Claude Code's result message carries the session's token totals, with the calls the main loop never shows (summaries, helpers). After a resume the totals carry on from the earlier turns, so the app keeps the last totals and takes the difference (`turnUse`). It stores:

- `Run.tokens`: what one turn used.
- `Task.tokens` and `Project.leadTokens`: the total so far.
- `Task.context` and `Project.leadContext`: how many tokens the session holds now.

Checked against this report on a real lead turn: the app recorded 125,838 cache read, 32,194 cache write, 1,999 output and $0.0087, the same as the token report script counted from the session file. 
**Usage in Details (bigger change C, second half).** The owner picked "Details only" from the mock. Details has one Usage row, with a page behind it: the cost at API prices, the tokens by kind in plain words, and how full the session is against its window. It is about the task open in the chat, else the lead or the bot. The chat shows nothing new. `make usage-e2e` checks it on the demo engine, which reports made-up totals the way Claude Code does.

## Run it yourself

| Command | What it does |
|---|---|

Both scripts are in `scripts/`. The report reads `~/.claude/projects` and, for names only, the app's `state.json`. It prints session ids, not titles, unless you pass `--names`.
