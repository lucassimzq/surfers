/*
 * Proof before done, by default (roadmap #7). A task with no workflow that changed code in a repo is asked once,
 * when it calls finish, to run the project's checks if it hasn't run any during the task. The second finish always
 * goes through: a nudge, never a block. What it ran shows as one quiet line on the Ready card.
 */

/** A check the task ran: the command in short ("npm test"), whether it passed when the app could tell, and when. */
export interface TaskCheck {
  what: string;
  /** True passed, false failed, missing when the app saw it run but not how it ended. */
  ok?: boolean;
  at: number;
}

/** What finish says the first time, instead of Ready, when the task changed code and ran no check. */
export const PROOF_NUDGE =
  "Not yet. You changed code, but the app saw no check run in this task (tests, typecheck, build or lint). Run the project's checks now if it has any, fix what fails, then call finish again. If they can't run here, call finish again and say why in the summary.";

/** The quiet line in the task's chat when the app asked it to check first. */
export const PROOF_ASKED = "Asked it to run the project's checks before Ready.";

// A runner, then a word that means testing, typechecking, building or linting.
const SCRIPT = String.raw`(?:test|tests|t|check|checks|typecheck|type-check|types|tsc|lint|eslint|build|verify|ci|e2e|unit|spec)(?::[\w:-]+)?`;
const CHECKS: RegExp[] = [
  new RegExp(String.raw`^(?:npm|pnpm|yarn|bun)\s+(?:run\s+|run-script\s+)?${SCRIPT}\b`),
  /^(?:npx|pnpx|bunx|yarn\s+dlx|pnpm\s+(?:exec|dlx)|bun\s+x)\s+(?:--?\S+\s+)*(?:vitest|jest|tsc|eslint|mocha|ava|playwright\s+test|cypress\s+run|biome\s+(?:check|lint|ci)|prettier\s+(?:--check|-c)|vue-tsc|svelte-check|tsx\s+--test)\b/,
  /^(?:vitest|jest|tsc|eslint|mocha|vue-tsc|svelte-check|biome\s+(?:check|lint|ci)|prettier\s+(?:--check|-c))\b/,
  /^(?:node|deno|bun)\s+(?:--test\b|test\b)/,
  /^deno\s+(?:check|lint)\b/,
  /^(?:python3?\s+-m\s+)?(?:pytest|unittest|mypy|ruff\s+check|ruff|flake8|pylint|pyright|tox|nox)\b/,
  /^(?:uv|poetry|pipenv|hatch|pdm)\s+run\s+(?:pytest|mypy|ruff|tox|python\s+-m\s+pytest)\b/,
  /^cargo\s+(?:test|check|clippy|build|nextest)\b/,
  /^go\s+(?:test|vet|build)\b/,
  /^(?:golangci-lint|staticcheck)\b/,
  /^(?:make|just|task|mage)\s+(?:\S+\s+)*?(?:test|tests|check|checks|lint|build|verify|ci|typecheck)\b/,
  /^swift\s+(?:test|build)\b/,
  /^(?:xcodebuild|xcrun\s+xcodebuild)\b.*\b(?:test|build|test-without-building)\b/,
  /^(?:\.\/)?(?:gradlew|gradle|mvnw|mvn)\s+(?:\S+\s+)*?(?:test|check|build|verify|assemble\w*)\b/,
  /^dotnet\s+(?:test|build)\b/,
  /^(?:bundle\s+exec\s+)?(?:rspec|rake\s+test|rails\s+test|rubocop)\b/,
  /^(?:vendor\/bin\/)?(?:phpunit|pest|phpstan)\b/,
  /^php\s+artisan\s+test\b/,
  /^composer\s+(?:test|check|lint)\b/,
  /^mix\s+(?:test|compile)\b/,
  /^(?:flutter|dart)\s+(?:test|analyze)\b/,
  /^(?:ctest|meson\s+test|ninja\s+test)\b/,
  /^(?:shellcheck|hadolint|swiftlint|ktlint|tflint)\b/,
  /^terraform\s+validate\b/,
];

/**
 * The check a shell command runs, in short ("npm test", "cargo test"), or undefined when it runs none. Each part of
 * a chain (&&, ;, |) is looked at on its own, after "cd dir", env assignments and wrappers like "time" are dropped.
 */
export function verifyCommand(command: string): string | undefined {
  const parts = String(command || '')
    .replace(/\\\n/g, ' ')
    .split(/&&|\|\||;|\||\n/);
  for (const raw of parts) {
    let s = raw.trim().replace(/\s+/g, ' ');
    // Wrappers and env: "FOO=1 time npx vitest run" reads as "npx vitest run".
    for (let i = 0; i < 4; i++) s = s.replace(/^(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+|(?:time|env|nice|caffeinate(?:\s+-\w+)*|timeout\s+\S+|sudo)\s+)/, '');
    s = s.replace(/^\(\s*/, '').trim();
    if (!s || /^cd\b/.test(s)) continue;
    // "npm ci" installs; "npm run ci" is the project's own check.
    if (/\s--?(?:help|version)\b|\s-h\b/.test(s) || /^(?:npm|pnpm|yarn|bun)\s+ci\b/.test(s)) continue;
    if (CHECKS.some((re) => re.test(s))) return shortCommand(s);
  }
  return undefined;
}

/** A command short enough for one line: no redirects or trailing output plumbing, at most 60 characters. */
function shortCommand(s: string): string {
  const out = s.replace(/\s+\d?>&?\s*\S+/g, '').replace(/\s+2>&1\b/g, '').trim();
  return out.length > 60 ? out.slice(0, 57).trimEnd() + '…' : out;
}

// Files that aren't code: docs, notes, pictures and data. Changing only these needs no check.
const NOT_CODE = /\.(?:md|mdx|markdown|txt|rst|adoc|org|png|jpe?g|gif|webp|svg|ico|icns|heic|pdf|csv|tsv|log|mp4|mov|mp3|wav)$/i;

/** True for a path that holds code or config, not a document or a picture. */
export function isCodePath(p: string): boolean {
  const base = String(p || '').split('/').pop() || '';
  if (!base) return false;
  if (/^(?:LICENSE|LICENCE|CHANGELOG|AUTHORS|CODEOWNERS|NOTICE)(?:\.\w+)?$/i.test(base)) return false;
  return !NOT_CODE.test(base);
}

/** The Ready card's quiet line: "Checked: npm test passed", "Checked: npm test failed" or "Checked: ran npm test". */
export function checkedLine(c: TaskCheck | undefined): string {
  if (!c?.what) return '';
  if (c.ok === true) return `Checked: ${c.what} passed`;
  if (c.ok === false) return `Checked: ${c.what} failed`;
  return `Checked: ran ${c.what}`;
}
