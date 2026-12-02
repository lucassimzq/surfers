import { describe, expect, it } from 'vitest';
import { prOfLink, shortLink } from '../src/shared/links';

describe('short names for links', () => {
  it('names pull request, merge request and issue links by repo and number', () => {
    expect(shortLink('https://github.com/frogasia/ilmu-api-platform/pull/5632')).toBe('ilmu-api-platform #5632');
    expect(shortLink('https://github.com/me/app/pull/9/files')).toBe('app #9');
    expect(shortLink('https://github.com/me/app/issues/4')).toBe('app #4');
    expect(shortLink('https://gitlab.com/group/sub/web/-/merge_requests/17')).toBe('web !17');
    expect(shortLink('https://bitbucket.org/team/api/pull-requests/3')).toBe('api #3');
  });

  it('leaves every other link alone', () => {
    expect(shortLink('https://github.com/me/app')).toBeUndefined();
    expect(shortLink('https://github.com/me/app/pulls')).toBeUndefined();
    expect(shortLink('https://docs.stripe.com/payments')).toBeUndefined();
    expect(shortLink('not a url')).toBeUndefined();
  });

  it('finds the task PR a link points at', () => {
    const pr = { url: 'https://github.com/me/app/pull/9' } as never;
    expect(prOfLink('https://github.com/me/app/pull/9/files#diff', [pr])).toBe(pr);
    expect(prOfLink('https://github.com/me/app/pull/90', [pr])).toBeUndefined();
  });
});
