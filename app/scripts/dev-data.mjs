// The data Surfers Dev starts with (make app-dev, start, demo, dev): one crew member with a small git repo and one to chat
// with. It starts on "Use offline", so it isn't one of your computers on the iPhone until you sign in there.
//   node scripts/dev-data.mjs <data folder>
// Only for a folder with no state yet. Delete the folder to start over.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(process.argv[2] || '');
if (!process.argv[2] || ['Surfers', 'Agent Orchestrator', '.surfers', '.agent-orchestrator'].includes(path.basename(dir))) {
  console.error(`Not writing demo data to "${process.argv[2] || ''}": give it a folder of its own, not the one of the Surfers you use.`);
  process.exit(1);
}
if (fs.existsSync(path.join(dir, 'state.json'))) process.exit(0);

const repo = path.join(dir, 'demo', 'garden-shop');
fs.mkdirSync(repo, { recursive: true, mode: 0o700 });
const files = {
  'README.md': '# Garden shop\n\nA tiny shop page to try Surfers Dev on. Open index.html in a browser.\n',
  'index.html': '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n<title>Garden shop</title>\n<h1>Garden shop</h1>\n<ul id="plants"></ul>\n<script src="shop.js"></script>\n</html>\n',
  'shop.js': "const plants = [\n  { name: 'Basil', price: 4 },\n  { name: 'Fern', price: 12 },\n  { name: 'Monstera', price: 30 },\n];\ndocument.getElementById('plants').innerHTML = plants.map((p) => `<li>${p.name}: $${p.price}</li>`).join('');\n",
};
for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
if (!fs.existsSync(path.join(repo, '.git'))) {
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('-c', 'user.name=Surfers Dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Garden shop');
}

const now = Date.now();
const crew = (id, name, job, face, folders) => ({
  id, kind: 'bot', name, job, face, folders, agent: 'claude', model: '', effort: 'medium', leadBusy: false, pending: [], mcp: [],
  createdAt: now, lastActivity: now, lastLine: 'Nothing running', seenAt: now,
});
const said = (id, projectId, role, text, ago) => ({ id, projectId, role, text, at: now - ago });
const state = {
  projects: [
    crew('p_de0000000001', 'Garden shop', 'Work on the garden shop page.', 'k', [{ path: repo, name: 'garden-shop', isGit: true, host: 'none' }]),
    crew('p_de0000000002', 'Planner', 'Help plan the week.', 'r', []),
  ],
  tasks: [],
  messages: [
    said('m_de0000000001', 'p_de0000000001', 'user', 'What is in this repo?', 120_000),
    said('m_de0000000002', 'p_de0000000001', 'assistant', 'A small shop page: `index.html` and `shop.js`, with three plants and their prices. Ask me to add something and I’ll start a task on it.', 110_000),
    said('m_de0000000003', 'p_de0000000002', 'user', 'Plan three dinners for this week.', 100_000),
    said('m_de0000000004', 'p_de0000000002', 'assistant', '- **Monday:** lentil soup\n- **Wednesday:** fried rice\n- **Friday:** tacos', 90_000),
  ],
  prs: [],
  notes: [],
  // The AI tools on this Mac belong to the Surfers you use as well: that one keeps them up to date.
  settings: { toolUpdates: false },
};
fs.writeFileSync(path.join(dir, 'relay.json'), JSON.stringify({ local: true }), { mode: 0o600 });
fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state), { mode: 0o600 });
console.log(`Made demo data in ${dir}`);
