/*
 * Whole test suites and checks, which run for minutes. Run inside a turn they keep the agent from hearing you, so
 * Claude Code is told to start them with run_background. Only runs of everything: one test file is quick, and worth
 * waiting for. The other AIs can't be told why a command was refused, so theirs only move aside when you write.
 */
const PARTS = /&&|\|\||;|\n|\|/;
const WHOLE = [
  /^(?:npm|pnpm|yarn|bun)(?: run)? (?:test|check|e2e|ci:test|test:[\w:-]+)$/,
  /^(?:npx |pnpm |yarn )?(?:vitest|jest)(?: run)?$/,
  /^(?:npx )?playwright test$/,
  /^make (?:check|test|e2e|[\w-]*-check|[\w-]*-test)$/,
  /^xcodebuild\b.*\b(?:test|build)\b(?!.*-only-testing)/,
  /^cargo test$/,
  /^(?:python3? -m )?pytest$/,
  /^go test \.\/\.\.\.$/,
  /^(?:\.\/)?(?:gradlew?|mvnw?) (?:test|check|build|verify)$/,
  /^swift test$/,
];

export function runsEverything(command: string): boolean {
  return command.split(PARTS).some((part) => {
    // Folders, redirects and flags aren't the question: is it the whole suite?
    const c = part.trim().replace(/\s*\d?>+\s*&?\S+/g, '').replace(/^(?:\w+=\S+\s+)+/, '').replace(/^(make)((?: -C \S+)+)/, '$1').replace(/^((?:npm|pnpm|yarn))(?: (?:--prefix|--dir|-C) \S+)/, '$1').replace(/^(?!xcodebuild)(.*?)(?:\s+--?[\w-]+(?:=\S+)?)+$/, '$1').replace(/\s+/g, ' ').trim();
    return WHOLE.some((w) => w.test(c));
  });
}

/** A short name for a command, for the strip that says what runs: "npm test", not the folder it starts in. */
export function commandLabel(command: string): string {
  const inner = /^\/bin\/\w+ -l?c '([\s\S]*)'$/.exec(command.trim())?.[1] ?? command;
  const line = inner.trim().split('\n')[0].replace(/^(?:cd (?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, '').replace(/\s*2?>.*$/, '').trim();
  return (line || inner.trim() || 'Command').slice(0, 48);
}
