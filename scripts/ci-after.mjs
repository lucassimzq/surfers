// What happens after a CI run ends (ci-after.yml). No packages: GitHub runs it bare, always main's copy.
//
//   - A job GitHub never found a machine for is started again, up to MAX_TRIES times. It says nothing about the code.
//   - A real fail on main is told: a comment on the pull request that brought it in, and one open issue, assigned to the
//     owner, until main passes again.
//
//   node scripts/ci-after.mjs <run id>
import { pathToFileURL } from 'node:url';
import { actionsApi, GATE_JOB } from './ios-gate.mjs';

export const MAX_TRIES = 4;
export const MARK = '<!-- surfers: main is failing -->';
const BOT = 'github-actions[bot]';
const time = (s) => Date.parse(s || '') || 0;

/** The jobs that didn't pass, but for "CI ok", which only repeats them. never: GitHub had no machine for it. */
async function notPassed(api, run) {
  const { jobs } = await api('GET', `/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  return jobs
    .filter((j) => !['success', 'skipped', 'neutral'].includes(j.conclusion))
    .map((j) => ({ name: j.name, gate: j.name === GATE_JOB, never: j.conclusion !== 'failure' && !j.runner_id && !j.steps?.length }));
}

const real = (jobs) => {
  const own = jobs.filter((j) => !j.never && !j.gate).map((j) => j.name);
  // "CI ok" by itself: a job was skipped that had to run.
  return own.length ? own : jobs.filter((j) => j.gate && !jobs.some((x) => x.never)).map((j) => j.name);
};

export async function afterRun({ api, runId, owner }) {
  const run = await api('GET', `/actions/runs/${runId}`);
  if (run.status !== 'completed') return ['The run was started again already.'];
  const onMain = run.event === 'push' && run.head_branch === 'main';
  if (run.conclusion === 'success') return onMain ? mainPasses(api, run) : ['It passed.'];
  if (run.conclusion === 'cancelled') return ['The run was stopped: a newer push, or somebody did.'];

  const jobs = await notPassed(api, run);
  const never = jobs.filter((j) => j.never);
  const failed = real(jobs);
  if (never.length && !failed.length) {
    const names = never.map((j) => j.name).join(', ');
    if (run.run_attempt < MAX_TRIES) {
      if (run.event === 'pull_request') {
        // Starting an older run would stop the newer one: they take turns by pull request (concurrency in ci.yml).
        const { workflow_runs: newest } = await api('GET', `/actions/workflows/ci.yml/runs?event=pull_request&branch=${encodeURIComponent(run.head_branch)}&per_page=1`);
        if (newest[0]?.id !== run.id) return [`No machine for ${names}, but a newer push is being checked.`];
      }
      await api('POST', `/actions/runs/${run.id}/rerun-failed-jobs`);
      return [`GitHub had no machine for ${names}. Started again (try ${run.run_attempt + 1} of ${MAX_TRIES}).`];
    }
    if (!onMain) return [`GitHub had no machine for ${names}, ${MAX_TRIES} times. Start it again later.`];
    return tellMain(api, run, owner, [], `GitHub had no machine for ${names}, ${MAX_TRIES} times in a row, so main isn't checked at`);
  }
  return onMain ? tellMain(api, run, owner, failed) : [`Failed: ${failed.join(', ') || 'nothing that is listed'}.`];
}

const mainRuns = async (api) => (await api('GET', '/actions/workflows/ci.yml/runs?branch=main&event=push&per_page=30')).workflow_runs;
const openIssue = async (api) =>
  (await api('GET', `/issues?state=open&creator=${encodeURIComponent(BOT)}&per_page=100`)).find((i) => !i.pull_request && i.user?.login === BOT && i.body?.includes(MARK));

async function tellMain(api, run, owner, failed, instead = '') {
  const runs = await mainRuns(api);
  if (runs.some((r) => time(r.created_at) > time(run.created_at) && r.conclusion === 'success')) return ['Main passed again on a newer commit.'];
  const sha = run.head_sha.slice(0, 7);
  const issue = await openIssue(api);
  if (issue) {
    const said = [issue, ...(await api('GET', `/issues/${issue.number}/comments?per_page=100`))];
    if (said.some((c) => c.body?.includes(run.html_url))) return ['This run was told already.'];
  }

  // Only what this commit broke is put on its pull request: a fail the commit before had too came from there or earlier.
  const before = runs.filter((r) => time(r.created_at) < time(run.created_at)).sort((a, b) => time(b.created_at) - time(a.created_at))[0];
  const had = before?.conclusion === 'failure' ? real(await notPassed(api, before)) : [];
  const fresh = failed.filter((n) => !had.includes(n));
  const unsure = before && before.status !== 'completed' ? ' The commit before is still being checked, so it can also have come from that one.' : '';
  const pr = (await api('GET', `/commits/${run.head_sha}/pulls`)).find((p) => p.merged_at && p.base?.ref === 'main');
  const from = pr ? `${sha}, which came from #${pr.number}` : sha;
  const what = instead ? `${instead} ${from}.` : fresh.length ? `**${fresh.join(', ')}** failed on main at ${from}.${unsure}` : `**${failed.join(', ')}** still fails on main at ${from}. The commit before failed on it too.`;
  const text = `${what}\n\n${run.html_url}\n\nNo release goes out until main passes.`;

  const done = [];
  if (pr && fresh.length) {
    await api('POST', `/issues/${pr.number}/comments`, { body: `This was merged, and then ${what}\n\n${run.html_url}\n\nFix it in a new pull request, or revert this one. No release goes out until main passes.` });
    done.push(`Told #${pr.number}.`);
  }
  if (issue) await api('POST', `/issues/${issue.number}/comments`, { body: text });
  else await api('POST', '/issues', { title: `Main is failing since ${sha}`, body: `${MARK}\n${text}\n\nThis closes by itself when main passes.`, assignees: owner ? [owner] : [] });
  done.push(issue ? `Added to issue #${issue.number}.` : 'Opened an issue.');
  return done;
}

async function mainPasses(api, run) {
  const issue = await openIssue(api);
  if (!issue) return ['Main passes.'];
  const main = await api('GET', '/branches/main');
  if (main.commit.sha !== run.head_sha) return ["This isn't main's newest commit, so the issue stays open until that one passes."];
  await api('POST', `/issues/${issue.number}/comments`, { body: `Main passes again at ${run.head_sha.slice(0, 7)}.\n\n${run.html_url}` });
  await api('PATCH', `/issues/${issue.number}`, { state: 'closed' });
  return [`Main passes again. Closed issue #${issue.number}.`];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const runId = process.argv[2];
  if (!/^\d+$/.test(runId || '')) { console.error('Usage: ci-after.mjs <run id>'); process.exit(2); }
  console.log((await afterRun({ api: actionsApi(), runId, owner: process.env.GITHUB_REPOSITORY_OWNER || '' })).join('\n'));
}
