// A random port for a browser test's own server, never one that fetch refuses as unsafe (6000 and others, from the
// Fetch standard's bad-port list), so a test never fails on the port it happened to draw.
import './stand-in-apps.mjs';

export const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

let asked = 0;

/**
 * A port in [base, base + span) that fetch accepts. e2e-run.mjs runs tests side by side, so it hands each one a few
 * free ports in a row (SURFERS_E2E_PORT is the first): one per call, for a test that starts several servers.
 */
export function testPort(base = 5800, span = 400) {
  if (process.env.SURFERS_E2E_PORT) return Number(process.env.SURFERS_E2E_PORT) + asked++;
  for (;;) {
    const p = base + Math.floor(Math.random() * span);
    if (!BAD_PORTS.has(p)) return p;
  }
}

// A test run from an agent's shell gets the running Surfers' own settings, and its server would then act as that one:
// it wouldn't take the test's key, or would quit at once.
for (const k of ['SURFERS_CHANNEL', 'SURFERS_LOG_DIR', 'SURFERS_HOME_APP', 'SURFERS_DAEMON', 'SURFERS_BUILD_ID', 'SURFERS_APP_VERSION', 'SURFERS_PORT', 'SURFERS_PARENT_PIPE', 'AO_PARENT_PIPE']) delete process.env[k];
// The fake engine shows a page at once. Taking its time over writing one, with a card "Being made" that can't be opened
// yet, is what frost-e2e is about; every other test asks for a page to do something with it.
process.env.SURFERS_FAKE_PAGE_MS ??= '0';
