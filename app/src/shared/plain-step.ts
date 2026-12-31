/*
 * A step an agent named itself ("Inspect exact cat-svg shapes on origin/main", "read_file") in words anyone can read,
 * where that can be done safely: a name that speaks in code becomes the plain kind of work it is, one in everyday
 * words reads as now ("Check the menu" → "Checking the menu"). Anything else stays as written. The full step is always
 * there when you open the line.
 */

const ING: Record<string, string> = {
  add: 'Adding', adjust: 'Adjusting', analyze: 'Looking through', apply: 'Applying', ask: 'Asking', build: 'Building', change: 'Changing', check: 'Checking', clean: 'Cleaning', collect: 'Collecting',
  compare: 'Comparing', confirm: 'Checking', copy: 'Copying', count: 'Counting', create: 'Creating', delete: 'Removing', draft: 'Drafting', draw: 'Drawing', examine: 'Looking at', explore: 'Exploring', fetch: 'Getting', find: 'Finding',
  finish: 'Finishing', fix: 'Fixing', gather: 'Gathering', generate: 'Making', get: 'Getting', inspect: 'Looking at', install: 'Installing', list: 'Listing', look: 'Looking', make: 'Making', measure: 'Measuring',
  move: 'Moving', open: 'Opening', prepare: 'Preparing', prove: 'Proving', put: 'Putting', read: 'Reading', record: 'Recording', remove: 'Removing', rename: 'Renaming', repeat: 'Repeating', rerun: 'Running again:',
  resolve: 'Resolving', review: 'Reviewing', rewrite: 'Rewriting', run: 'Running', save: 'Saving', scan: 'Looking through', search: 'Searching', see: 'Checking', set: 'Setting', show: 'Looking at', simplify: 'Simplifying', start: 'Starting',
  take: 'Taking', test: 'Testing', tidy: 'Tidying', time: 'Timing', trace: 'Tracing', try: 'Trying', turn: 'Turning', update: 'Updating', verify: 'Checking', view: 'Looking at', wait: 'Waiting', watch: 'Watching', write: 'Writing',
  bring: 'Bringing', capture: 'Capturing', commit: 'Committing', compile: 'Compiling', correct: 'Correcting', download: 'Downloading', film: 'Filming', give: 'Giving', merge: 'Merging', mock: 'Mocking up', photograph: 'Photographing',
  polish: 'Polishing', rebuild: 'Rebuilding', render: 'Drawing', reread: 'Reading', restore: 'Restoring', retake: 'Retaking', stop: 'Stopping', wire: 'Wiring up',
};
/** More words that start a second thing to do, after "and" or a comma. */
const THEN = /^(cover|keep|let|never|post|press|push|rebase|recheck|report|shoot|type-?check|use)$/;
const LOOKS = /^(analyze|check|compare|confirm|count|examine|explore|fetch|find|gather|get|inspect|list|look|measure|read|review|scan|search|see|show|trace|verify|view)$/;
const MAKES = /^(add|adjust|apply|change|clean|create|delete|draft|draw|fix|generate|make|move|put|remove|rename|resolve|rewrite|simplify|tidy|update|write)$/;

/** Tools some AIs only name ("read_file", "use_tool"). */
const TOOLS: [RegExp, string][] = [
  [/web/, 'Searching the web'],
  [/^(read|view|open|cat)/, 'Reading files'],
  [/^(grep|glob|list|ls|find|search|codebase)/, 'Searching the code'],
  [/^(edit|write|create|apply|str|replace|multi)/, 'Editing files'],
  [/^(run|bash|shell|exec|terminal)/, 'Running commands'],
];

/** Words only a developer reads: paths, file names, flags, branches, names_like_this or likeThis. */
const CODE = [
  /`/, /(?:^|\s)-{1,2}[a-z]/, /(?:^|[\s"'(])[~.]?\/[\w.]/, /\b(?:origin|upstream|refs|src|app|lib|test|tests|docs|node_modules)\/\w/, /\b[\w-]+\/[\w-]+\/[\w./-]+/,
  /\b[\w-]+\.(?:[cm]?[jt]sx?|py|rs|go|rb|swift|kt|java|css|scss|html?|json|ya?ml|toml|sh|md|sql|lock|plist|svg)\b/i, /\b\w+_\w+\b/, /\b[a-z]+[a-z]\.[a-z]+[A-Z]?\w*\(?/, /\b\w+\(\)/, /::|=>|&&|\|\|/, /\b[0-9a-f]{7,40}\b(?<=\d\w*)/,
];
const NAMES = /\b(?:iPhone|iPad|iOS|iCloud|macOS|eBay)s?\b/g;

export function speaksCode(s: string): boolean {
  const t = s.replace(/https?:\/\/\S+/g, '').replace(NAMES, '');
  return CODE.some((re) => re.test(t)) || /\b[a-z]+[A-Z]\w*/.test(t);
}

export function plainStep(raw: string): string {
  const s = raw.trim();
  // A web search that is only its own search words, quotes and all.
  if (/^["“\\]/.test(s)) return 'Searching the web';
  if (/^[a-z]+(?:[_-][a-z]+)*$/.test(s)) return /_/.test(s) || TOOLS.some(([re]) => re.test(s)) ? TOOLS.find(([re]) => re.test(s))?.[1] || 'Using tools' : s;
  const m = s.match(/^(?:re-)?([a-z]+)\s+(.+)$/is);
  const verb = m?.[1].toLowerCase() || '';
  if (speaksCode(s)) {
    if (/\btests?\b/i.test(s) && /^(re)?run|^test/i.test(verb)) return 'Running tests';
    if (LOOKS.test(verb)) return 'Looking through the code';
    if (MAKES.test(verb)) return 'Making changes';
    if (/^(build|install|start|rerun|run|test|try|wait|open)$/.test(verb)) return 'Running commands';
    return ING[verb] ? 'Working through the code' : s;
  }
  if (!m || !ING[verb]) return s;
  // "Fix the time's wording and read how the iPhone folds notes": the first thing it does is enough, and reads right.
  let rest = m[2];
  const next = rest.search(/(?:,\s+(?:and\s+|then\s+)?|;\s+|\s+(?:and|then|and then)\s+)[a-z]+\b/i);
  if (next > 0) {
    const w = rest.slice(next).match(/^(?:[,;]\s+|\s+)(?:(?:and|then)\s+)*([a-z-]+)/i)?.[1].toLowerCase() || '';
    if (ING[w] || THEN.test(w)) rest = rest.slice(0, next);
  }
  // "Set up …", "Run the tests": the common ones keep the app's own words.
  if (/^(re)?run$/.test(verb) && /\btests?\b/i.test(rest)) return 'Running tests';
  return `${ING[verb]} ${rest}`.replace('Looking at at ', 'Looking at ');
}
