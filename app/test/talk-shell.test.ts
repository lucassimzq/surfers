import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// The parts of listening that only a signed app on a Mac shows: each one missing makes the microphone fail there alone.
describe('the Mac app may use the microphone, and only its own window can ask', () => {
  it('says why it wants the microphone, on the Mac and the iPhone', () => {
    expect(read('src-tauri/scripts/bundle-macos.sh')).toContain('NSMicrophoneUsageDescription');
    expect(read('../ios/project.yml')).toMatch(/NSMicrophoneUsageDescription: .*No sound is saved or sent/);
  });
  it('is allowed it in every kind of build, with nothing else', () => {
    expect([...read('src-tauri/talk.entitlements').matchAll(/<key>(.*?)<\/key>/g)].map((m) => m[1])).toEqual(['com.apple.security.device.audio-input']);
    for (const f of ['bundle-macos.sh', 'sign-macos.sh']) expect(read(`src-tauri/scripts/${f}`), f).toContain('talk.entitlements');
  });
  it('opens the shell to this one command, for the local page in the main window', () => {
    const c = JSON.parse(read('src-tauri/capabilities/talk.json')) as { windows: string[]; permissions: string[]; remote: { urls: string[] }; platforms: string[] };
    expect(c.windows).toEqual(['main']);
    expect(c.permissions).toEqual(['allow-talk']);
    expect(c.platforms).toEqual(['macOS']);
    for (const u of c.remote.urls) expect(u).toMatch(/^http:\/\/127\.0\.0\.1[:/]/);
  });
  it('never writes sound to disk', () => {
    expect(existsSync(new URL('../src-tauri/talk/Listen.swift', import.meta.url))).toBe(true);
    for (const f of ['Listen.swift', 'main.swift']) expect(read(`src-tauri/talk/${f}`), f).not.toMatch(/forWriting|\.write\(to|createFile/);
  });
});
