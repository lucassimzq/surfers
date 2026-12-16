import { describe, expect, it } from 'vitest';
import { DeviceNews, noteAbout, type DeviceNote } from '../src/server/device-news';
import { dayAndTime, getsIn, timeLeft } from '../src/shared/join-wait';
import type { RelayDeviceView } from '../src/shared/types';

const now = new Date(2026, 11, 16, 15, 40).getTime();
const HOUR = 3600_000;
const device = (over: Partial<RelayDeviceView> = {}): RelayDeviceView => ({ id: 'd1', name: 'MacBook Air', kind: 'mac', me: false, online: false, lastSeenAt: null, ...over });

describe('words for getting in without your other device', () => {
  it('says the day and the time left', () => {
    expect(dayAndTime(now + HOUR, now)).toMatch(/^today at 4:40/);
    expect(dayAndTime(now + 24 * HOUR, now)).toMatch(/^tomorrow at 3:40/);
    expect(timeLeft(now + 24 * HOUR, now)).toBe('24 hours left');
    expect(timeLeft(now + 23 * HOUR - 1000, now)).toBe('23 hours left');
    expect(timeLeft(now + HOUR, now)).toBe('1 hour left');
    expect(timeLeft(now + 10_000, now)).toBe('1 minute left');
    expect(timeLeft(now - HOUR, now)).toBe('1 minute left');
    expect(getsIn(now - 1, now)).toBe('the next time Surfers opens there');
  });
});

describe('notifications about a device joining', () => {
  it('says what each one is about, and nothing about this computer or one you allowed', () => {
    expect(noteAbout(device({ waiting: true, number: '47' }), now)?.body).toContain('47');
    const wait = noteAbout(device({ waiting: true, number: '47', waitUntil: now + 24 * HOUR }), now)!;
    expect(wait.title).toBe('A new computer wants in');
    expect(wait.body).toContain('If you do nothing, it gets in tomorrow at');
    expect(noteAbout(device({ gotIn: true, kind: 'iphone' }), now)?.title).toBe('A new iPhone got in');
    expect(noteAbout(device(), now)).toBeNull();
    expect(noteAbout(device({ me: true, gotIn: true }), now)).toBeNull();
  });

  it('shows each step once and takes it back when it is over', () => {
    const shown: DeviceNote[] = [];
    const hidden: string[] = [];
    const news = new DeviceNews((n) => shown.push(n), (ids) => hidden.push(...ids));
    const asks = device({ waiting: true, number: '47' });
    news.check([asks]);
    news.check([asks]);
    expect(shown.map((n) => n.id)).toEqual(['device:d1:ask']);
    news.check([{ ...asks, waitUntil: Date.now() + HOUR }]);
    expect(hidden).toEqual(['device:d1:ask']);
    news.check([device({ gotIn: true })]);
    news.check([]);
    expect(shown.map((n) => n.id)).toEqual(['device:d1:ask', 'device:d1:wait', 'device:d1:in']);
    expect(hidden).toEqual(['device:d1:ask', 'device:d1:wait', 'device:d1:in']);
  });
});
