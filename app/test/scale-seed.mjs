// Seeds a scratch data folder with one long lead chat of N messages (sizes like real chats: questions, run logs,
// progress notes, replies with lists, code and tables), plus a small second chat. Never anyone's real data.
//   node seed.mjs <dataDir> <N>
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path';
const APP = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const [dataDir, nArg] = process.argv.slice(2);
const N = Number(nArg);
fs.rmSync(dataDir, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
const repo = path.join(path.dirname(dataDir), 'repo-' + path.basename(dataDir));
fs.rmSync(repo, { recursive: true, force: true }); fs.mkdirSync(repo, { recursive: true });
const g = (...a) => execFileSync('git', a, { cwd: repo });
g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'README.md'), '# x\n'); g('add', '.'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
const port = 5300 + Math.floor(Math.random() * 300);
const env = { ...process.env, SURFERS_ENGINE: 'fake', SURFERS_DATA_DIR: dataDir, SURFERS_PORT: String(port), SURFERS_TOKEN: 'e2e', SURFERS_FILE_SECRETS: '1' };
delete env.SURFERS_PARENT_PIPE; delete env.AO_PARENT_PIPE;
const server = spawn('node', ['dist/server/main.js'], { cwd: APP, env, stdio: ['pipe', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Open:') && r()));
const call = async (method, p, body) => (await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', 'x-surfers-token': 'e2e' }, body: body ? JSON.stringify(body) : undefined })).json();
const kl = (await call('POST', '/api/projects', { name: 'KL', folders: [repo] })).id;
// The same repo, so both sit under Projects in the sidebar.
const other = (await call('POST', '/api/projects', { name: 'Other', kind: 'bot', folders: [repo] })).id;
server.kill('SIGTERM');
await new Promise((r) => server.on('exit', r));
const file = path.join(dataDir, 'state.json');
const s = JSON.parse(fs.readFileSync(file, 'utf8'));
// A small fixed random, so every run seeds the same chat.
let seed = 42; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const WORDS = 'the crew checked the swell report and waxed the boards before paddling out past the break where a clean set rolled in from the south and everyone agreed the tide table was wrong again so the plan changed to an early lunch and a second session at dusk'.split(' ');
const sentence = (n) => { const w = Array.from({ length: n }, () => pick(WORDS)); w[0] = w[0][0].toUpperCase() + w[0].slice(1); return w.join(' ') + '.'; };
const para = (k) => Array.from({ length: k }, () => sentence(8 + Math.floor(rnd() * 14))).join(' ');
const reply = (i) => {
  const r = rnd();
  if (r < 0.55) return para(1 + Math.floor(rnd() * 3));
  if (r < 0.8) return para(1) + '\n\n' + Array.from({ length: 3 + Math.floor(rnd() * 5) }, (_, k) => `- **Step ${k + 1}:** ${sentence(8)}`).join('\n') + '\n\n' + para(1);
  if (r < 0.92) return para(1) + '\n\n```ts\n' + Array.from({ length: 6 + Math.floor(rnd() * 14) }, (_, k) => `const value${k} = compute(${k}, "${pick(WORDS)}"); // ${sentence(5)}`).join('\n') + '\n```\n\n' + para(2);
  if (r < 0.97) return `## Result ${i}\n\n` + para(2) + '\n\n| File | Change | Lines |\n|---|---|---|\n' + Array.from({ length: 4 + Math.floor(rnd() * 6) }, (_, k) => `| \`src/part-${k}.ts\` | ${sentence(4)} | ${Math.floor(rnd() * 200)} |`).join('\n') + '\n\n' + para(1);
  return Array.from({ length: 6 + Math.floor(rnd() * 8) }, () => para(3)).join('\n\n');
};
const steps = () => Array.from({ length: 2 + Math.floor(rnd() * 8) }, () => pick(['Read', 'Edited', 'Ran', 'Searched']) + ' ' + pick(['src/server/main.ts', 'app/ui/views.tsx', 'npm test', 'git status', 'README.md', 'src/shared/types.ts']));
const NEEDLES = { 0.1: 'zebrafish', 0.5: 'quetzal', 0.98: 'xylophone' };
const messages = [];
const T0 = Date.now() - N * 40e3 - 3600e3;
let at = T0, turn = 0;
const needleAt = Object.fromEntries(Object.entries(NEEDLES).map(([f, w]) => [Math.floor((N / 4.4) * Number(f)), w]));
while (messages.length < N) {
  const i = turn++;
  at += 60e3 + Math.floor(rnd() * 120e3);
  messages.push({ id: `q${i}`, projectId: kl, role: 'user', text: `Question number ${i}: ` + sentence(6 + Math.floor(rnd() * 30)) + (needleAt[i] ? ' ' + needleAt[i] : ''), delivery: 'read', at });
  const started = at + 500;
  const phases = Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, k) => ({ title: sentence(4).slice(0, -1), state: 'done', steps: steps(), startedAt: started + k * 4000, endedAt: started + (k + 1) * 4000 }));
  messages.push({ id: `u${i}`, projectId: kl, role: 'run', text: '', at: started, run: { phases, live: false, startedAt: started, endedAt: started + phases.length * 4000, tokens: { input: 1200, cacheWrite: 300, cacheRead: 52000, output: 900, cost: 0.21 } } });
  const notes = rnd() < 0.5 ? 1 + Math.floor(rnd() * 2) : 0;
  for (let k = 0; k < notes; k++) messages.push({ id: `n${i}_${k}`, projectId: kl, role: 'assistant', text: sentence(10), at: started + 1000 + k * 1000, progress: true, by: { agent: 'claude', model: 'claude-fable-5-2' } });
  at = started + phases.length * 4000 + 500;
  messages.push({ id: `r${i}`, projectId: kl, role: 'assistant', text: reply(i), at, by: { agent: 'claude', model: 'claude-fable-5-2' } });
}
messages.length = N;
for (let i = 0; i < 20; i++) {
  messages.push({ id: `oq${i}`, projectId: other, role: 'user', text: `Other question ${i}`, delivery: 'read', at: T0 + i * 60e3 });
  messages.push({ id: `or${i}`, projectId: other, role: 'assistant', text: para(2), at: T0 + i * 60e3 + 20e3 });
}
s.messages = [...messages, ...s.messages];
const seen = Date.now() + 864e5;
for (const p of s.projects) p.seenAt = seen;
s.settings = { ...s.settings, tipsSeen: ['first-task', 'first-ask'] };
fs.writeFileSync(file, JSON.stringify(s));
fs.writeFileSync(path.join(dataDir, 'seed.json'), JSON.stringify({ kl, other, N, turns: turn }));
console.log(JSON.stringify({ N, turns: turn, mb: +(fs.statSync(file).size / 1e6).toFixed(1), kl, other }));
