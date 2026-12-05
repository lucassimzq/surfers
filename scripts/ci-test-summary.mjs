// Turns vitest's JSON report into a short list of what failed, for a CI log and the run's summary page.
// Usage: node scripts/ci-test-summary.mjs <report.json>
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.log('No test report was written (the test run stopped before it finished).');
  process.exit(0);
}
const report = JSON.parse(fs.readFileSync(file, 'utf8'));
const files = (report.testResults || [])
  .map((f) => ({
    name: path.relative(process.cwd(), f.name).split(path.sep).join('/'),
    failed: (f.assertionResults || []).filter((t) => t.status === 'failed'),
    // A file that could not even load has no tests, only a message.
    message: f.status === 'failed' ? String(f.message || '').split('\n')[0] : '',
  }))
  .filter((f) => f.failed.length || f.message)
  .sort((a, b) => b.failed.length - a.failed.length);

console.log(`### Failed tests: ${report.numFailedTests ?? 0} of ${report.numTotalTests ?? 0}, in ${files.length} files\n`);
for (const f of files) {
  console.log(`- **${f.name}** (${f.failed.length || 'did not load'})${f.message && !f.failed.length ? `: ${f.message}` : ''}`);
  for (const t of f.failed.slice(0, 8)) {
    const why = String((t.failureMessages || [])[0] || '').split('\n')[0].slice(0, 200);
    console.log(`  - ${t.title}${why ? `: ${why}` : ''}`);
  }
  if (f.failed.length > 8) console.log(`  - and ${f.failed.length - 8} more`);
}
