// The iPhone half of the merge gate. `make ios-check` tests the iPhone app on a Mac and posts the result on the commit
// as a GitHub commit status; this decides what that result means for a pull request. No packages: CI runs it bare.
//
//   node scripts/ios-gate.mjs wait <sha>   "CI ok" (ci.yml): passes once <sha> has a pass, fails on a fail, and gives a
//                                          Mac that is still testing some time (WAIT_MINUTES) before it fails
//   node scripts/ios-gate.mjs late <sha>   ios-result.yml: the result changed after "CI ok" ended, so run that job again
import { pathToFileURL } from 'node:url';

export const CONTEXT = 'iPhone tests (Mac)';
export const GATE_JOB = 'CI ok';
const WRITERS = ['admin', 'maintain', 'write'];
const time = (s) => Date.parse(s || '') || 0;

/**
 * The newest result on exactly this commit from a person who can write to the repo, or null. Results from anyone else,
 * and from workflows (a bot), are passed over, so a pull request can't post its own.
 * api: (method, path under the repo) => parsed JSON, throwing on an error.
 */
export async function resultFor(api, sha, owner = '') {
  const all = [];
  for (let page = 1; ; page++) {
    const list = await api('GET', `/commits/${sha}/statuses?per_page=100&page=${page}`);
    all.push(...list);
    if (list.length < 100) break;
  }
  const ours = all.filter((s) => s.context === CONTEXT && s.state !== 'pending').sort((a, b) => time(b.created_at) - time(a.created_at) || b.id - a.id);
  const may = new Map();
  for (const s of ours) {
    const who = s.creator?.login;
    if (!who || s.creator.type !== 'User') continue;
    if (!may.has(who)) may.set(who, who === owner || (await canWrite(api, who)));
    if (may.get(who)) return { pass: s.state === 'success', by: who, at: s.created_at, say: s.description || '' };
  }
  return null;
}

async function canWrite(api, login) {
  try {
    const p = await api('GET', `/collaborators/${encodeURIComponent(login)}/permission`);
    return WRITERS.includes(p.permission) || WRITERS.includes(p.role_name);
  } catch (e) {
    if (e.status === 404) return false;
    throw e;
  }
}

export const HOW = (sha) => `Nobody has tested the iPhone app at ${sha.slice(0, 7)} yet. On a Mac, in a copy of this branch with everything pushed, run: make ios-check
It posts the result here and this check runs again by itself. A new push needs a new run.`;

/** Waits for the result. Returns { ok, say }. A hiccup on GitHub's side is tried again until the time is up. */
export async function waitForResult({ api, sha, owner, minutes = 30, every = 20_000, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  const end = now() + minutes * 60_000;
  for (let first = true; ; first = false) {
    let trouble = '';
    try {
      const r = await resultFor(api, sha, owner);
      if (r) return { ok: r.pass, say: `The iPhone tests ${r.pass ? 'passed' : 'failed'} at ${sha.slice(0, 7)}, posted by ${r.by}. ${r.say}` };
    } catch (e) {
      trouble = `GitHub didn't answer: ${e.message}`;
      log(trouble);
    }
    if (now() >= end) return { ok: false, say: trouble || HOW(sha) };
    if (first) log(`No iPhone result for ${sha.slice(0, 7)} yet. Waiting up to ${minutes} minutes for one.`);
    await sleep(every);
  }
}

/**
 * Runs "CI ok" again for a commit when the newest result says something else than it did. It is called when a result is
 * posted and when CI ends red, so a result that lands while CI is ending isn't missed. Only a result newer than the
 * job's start counts as news: the second look then finds nothing new, and this can't go round in circles.
 */
export async function rerunLate({ api, sha, owner }) {
  const r = await resultFor(api, sha, owner);
  if (!r) return ['No result that counts on this commit.'];
  const { workflow_runs: runs } = await api('GET', `/actions/workflows/ci.yml/runs?head_sha=${sha}&event=pull_request&per_page=100`);
  if (!runs.length) return ['CI has not run on this commit.'];
  const said = [];
  for (const run of runs) {
    if (run.status !== 'completed') { said.push(`Run ${run.id} is still going and reads the result itself.`); continue; }
    const { jobs } = await api('GET', `/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const gate = jobs.find((j) => j.name === GATE_JOB);
    if (!gate || !['success', 'failure'].includes(gate.conclusion)) { said.push(`Run ${run.id} has no finished "${GATE_JOB}".`); continue; }
    if ((gate.conclusion === 'success') === r.pass) { said.push(`Run ${run.id} already agrees.`); continue; }
    if (time(r.at) < time(gate.started_at)) { said.push(`Run ${run.id} has seen this result.`); continue; }
    const broken = jobs.filter((j) => j !== gate && ['failure', 'cancelled', 'timed_out'].includes(j.conclusion)).map((j) => j.name);
    if (r.pass && broken.length) { said.push(`Run ${run.id} also failed on ${broken.join(', ')}.`); continue; }
    try {
      await api('POST', `/actions/jobs/${gate.id}/rerun`);
      said.push(`Running "${GATE_JOB}" again in run ${run.id}.`);
    } catch (e) {
      // Somebody started the run again a moment ago: it reads the result itself.
      const cur = await api('GET', `/actions/runs/${run.id}`);
      if (cur.status === 'completed') throw e;
      said.push(`Run ${run.id} just started again.`);
    }
  }
  return said;
}

/** GitHub's API for this repo, from a workflow: (method, path under the repo, body?) => parsed JSON. */
export function actionsApi() {
  const { GITHUB_API_URL = 'https://api.github.com', GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  return async (method, path, body) => {
    const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
      method,
      body: body && JSON.stringify(body),
      headers: { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'surfers-ci' },
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    if (!res.ok) throw Object.assign(new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`), { status: res.status });
    return text ? JSON.parse(text) : {};
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, sha] = process.argv.slice(2);
  if (!['wait', 'late'].includes(mode) || !/^[0-9a-f]{40}$/.test(sha || '')) { console.error('Usage: ios-gate.mjs wait|late <full commit sha>'); process.exit(2); }
  const base = { api: actionsApi(), sha, owner: process.env.GITHUB_REPOSITORY_OWNER || '' };
  if (mode === 'late') console.log((await rerunLate(base)).join('\n'));
  else {
    const { ok, say } = await waitForResult({ ...base, minutes: Number(process.env.WAIT_MINUTES ?? 30), log: console.log });
    console.log(ok ? say : say.split('\n').map((l) => `::error::${l}`).join('\n'));
    process.exitCode = ok ? 0 : 1;
  }
}
