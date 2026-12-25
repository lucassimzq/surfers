/**
 * What a sandbox can reach. With "Reach apps on this Mac" off, the usual setting, the addresses of this computer and of
 * every other container lead back into the sandbox itself, so nothing answers there. The internet works as always, and
 * so does the sandbox's screen: its answers to this computer's own connections still go out.
 *
 * Docker has no setting for this. A helper container that shares the sandbox's network writes the routing rules in
 * about a quarter of a second and is gone. Programs in the sandbox have no right to change them. The rules last until
 * the container stops, so the app sets them at every start (setNetwork in sandboxes.ts).
 */
import os from 'node:os';

/** The ports a sandbox answers this computer on: its screen, and Chromium's DevTools. */
export const SANDBOX_PORTS = [6080, 9223] as const;
/** Marks the helper, so it never shows as a container you could attach. */
export const HELPER_LABEL = 'surfers.helper';

/**
 * Arguments: close or open, the ports above, Docker's networks (a.b.c.d/n), this computer's own addresses.
 * It speaks to the kernel directly (netlink), because the sandbox images have Python but not the `ip` command.
 */
export const NETWORK_SCRIPT = `import concurrent.futures, os, socket, struct, sys
how, ports, nets, own = (a.split(',') if a else [] for a in sys.argv[1:5])
TCP, UDP, MAIN, BACK, FIRST = 6, 17, 254, 77, 100
kernel = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 0)

def tell(kind, flags, family, bits, table, last, values):
    body = struct.pack('=8BI', family, bits, 0, 0, table, *last, 0)
    for key, v in values: body += struct.pack('=HH', 4 + len(v), key) + v + bytes(-len(v) % 4)
    kernel.send(struct.pack('=IHHII', 16 + len(body), kind, flags, 1, 0) + body)
    return -struct.unpack('=i', kernel.recv(65536)[16:20])[0]

def must(what, code):
    if code: raise OSError(what + ': ' + os.strerror(code))

# Whatever is sent by table BACK is delivered to the sandbox itself, one route for each network card.
def back(family, card, n):
    must('route', tell(24, 0x505, family, 0, BACK, (4, 254, 2), [(4, struct.pack('=I', socket.if_nametoindex(card))), (6, struct.pack('=I', n))]))

def rule(family, step, table, to=None, proto=0, sport=0, dport=0):
    ip, bits = to or (None, 0)
    v = [(6, struct.pack('=I', FIRST + step))]
    if ip: v.append((1, socket.inet_pton(family, ip)))
    if proto: v.append((22, bytes([proto])))
    if sport: v.append((23, struct.pack('=HH', sport, sport)))
    if dport: v.append((24, struct.pack('=HH', dport, dport)))
    must('rule', tell(32, 0x405, family, bits, table, (0, 0, 1), v))

def clear():
    for family in (socket.AF_INET, socket.AF_INET6):
        for step in range(7):
            while tell(33, 5, family, 0, 0, (0, 0, 0), [(6, struct.pack('=I', FIRST + step))]) == 0: pass

# The sandbox's network cards and routes, as (card, address, bits, gateway).
def routes(family):
    try: rows = [l.split() for l in open('/proc/net/route' if family == socket.AF_INET else '/proc/net/ipv6_route')]
    except OSError: return []
    if family == socket.AF_INET:
        ip = lambda h: socket.inet_ntoa(bytes.fromhex(h)[::-1])
        return [(r[0], ip(r[1]), bin(int(r[7], 16)).count('1'), ip(r[2]) if int(r[2], 16) else '') for r in rows[1:]]
    ip = lambda h: socket.inet_ntop(family, bytes.fromhex(h))
    return [(r[9], ip(r[0]), int(r[1], 16), ip(r[4]) if int(r[4], 16) else '') for r in rows if r[9] != 'lo' and r[0][:2] != 'ff' and r[1] != '80']

def named(name):
    try: return {a[4][0] for a in socket.getaddrinfo(name, 1, type=socket.SOCK_STREAM)}
    except OSError: return set()

def close():
    # What OrbStack, Docker Desktop and Colima call this computer, and their usual addresses for it.
    names = ('host.docker.internal', 'host.internal', 'host.orb.internal', 'host.lima.internal', 'docker.for.mac.localhost', 'docker.for.mac.host.internal', 'docker.for.win.localhost')
    with concurrent.futures.ThreadPoolExecutor(len(names)) as pool: here = {'0.250.250.254', '192.168.65.254', *own}.union(*pool.map(named, names))
    dns = {l.split()[1] for l in open('/etc/resolv.conf') if l.startswith('nameserver ')}
    for family, full in ((socket.AF_INET, 32), (socket.AF_INET6, 128)):
        rows = routes(family)
        if not rows: continue
        mine = lambda all: sorted(a for a in all if (':' in a) == (full == 128) and '%' not in a)
        for n, card in enumerate(sorted({r[0] for r in rows})): back(family, card, n + 1)
        # 0: looking up names. 1 to 3: the gateway passes traffic on and carries the screen, and offers nothing else.
        for a in mine(dns): [rule(family, 0, MAIN, (a, full), p, dport=53) for p in (UDP, TCP)]
        for a in mine({r[3] for r in rows if r[3]}):
            for p in ports: rule(family, 1, MAIN, (a, full), TCP, sport=int(p))
            for p in (TCP, UDP): rule(family, 2, BACK, (a, full), p)
            rule(family, 3, MAIN, (a, full))
        # 4: other containers, on this network and Docker's others. 5: the screen's answers. 6: this computer.
        for net, bits in sorted({(r[1], r[2]) for r in rows if r[2] and not r[3]} | {(n.split('/')[0], int(n.split('/')[1])) for n in mine(nets)}): rule(family, 4, BACK, (net, bits))
        for p in ports: rule(family, 5, MAIN, None, TCP, sport=int(p))
        for a in mine(here): rule(family, 6, BACK, (a, full))

clear()
if how == ['close']:
    try: close()
    except Exception as e:
        clear()
        sys.exit(str(e))
`;

export interface NetworkChange {
  container: string;
  /** Any image with Python: the sandbox's own. */
  image: string;
  /** "Reach apps on this Mac" is on: nothing is closed. */
  open: boolean;
  nets: string[];
  own: string[];
}

/** The docker command that sets one running sandbox's network. */
export function networkArgs(c: NetworkChange): string[] {
  return [
    'run', '--rm', '--pull', 'never', '--label', HELPER_LABEL + '=1',
    '--network', 'container:' + c.container, '-u', '0', '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN', '--read-only',
    '-e', 'RES_OPTIONS=timeout:1 attempts:1',
    '--entrypoint', 'python3', c.image, '-c', NETWORK_SCRIPT,
    c.open ? 'open' : 'close', SANDBOX_PORTS.join(','), c.nets.join(','), c.own.join(','),
  ];
}

/** This computer's addresses on its networks (Wi-Fi, a VPN, Docker's own bridge), without the ones that only work on one card. */
export function ownAddresses(cards = os.networkInterfaces()): string[] {
  return Object.values(cards)
    .flatMap((list) => list || [])
    .filter((i) => !i.internal && !/^fe80:|^169\.254\./i.test(i.address))
    .map((i) => i.address)
    .sort();
}
