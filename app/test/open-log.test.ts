import { describe, expect, it, vi } from 'vitest';
import { asking, logOpen, shellOpens } from '../src/server/open-log';

describe('open log', () => {
  it('says which /api call opened Finder', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await asking.run('POST /api/tasks/t_1/show', async () => logOpen('in Finder', '/tmp/x'));
    expect(log).toHaveBeenLastCalledWith('Opened in Finder: /tmp/x (asked by POST /api/tasks/t_1/show)');
    logOpen('in the browser', 'https://example.com');
    expect(log).toHaveBeenLastCalledWith('Opened in the browser: https://example.com (by the app itself)');
    log.mockRestore();
  });

  it("finds open commands in an agent's shell command", () => {
    expect(shellOpens('open -R ~/x.png')).toEqual(['open -R ~/x.png']);
    expect(shellOpens('cd app && open . ; ls')).toEqual(['open .']);
    expect(shellOpens('make build | tail -3\n/usr/bin/open -a Simulator')).toEqual(['/usr/bin/open -a Simulator']);
    expect(shellOpens('git log --oneline; npm run open-docs; echo open now; xdg-open x')).toEqual([]);
    expect(shellOpens("grep -n 'opened' file")).toEqual([]);
  });
});
