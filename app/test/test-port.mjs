// A random port for a browser test's own server, never one that fetch refuses as unsafe (6000 and others, from the
// Fetch standard's bad-port list), so a test never fails on the port it happened to draw.
export const BAD_PORTS = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

/** A port in [base, base + span) that fetch accepts. */
export function testPort(base = 5800, span = 400) {
  for (;;) {
    const p = base + Math.floor(Math.random() * span);
    if (!BAD_PORTS.has(p)) return p;
  }
}
