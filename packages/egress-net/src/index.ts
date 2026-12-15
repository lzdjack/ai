// What the server's egress proxy (AC4d-3a) and an executor's plugin egress (AC4d-3b) both need before
// they open a connection for somebody they do not trust (docs/06 §16.13): which kind of address a
// host resolves to, and a lookup that hands the connection only the addresses that were checked, so
// a second DNS answer cannot point it somewhere else.
import dns from 'node:dns/promises';
import net from 'node:net';

/** never reached by anybody: cloud metadata, link-local, unspecified */
const NEVER = new net.BlockList();
NEVER.addSubnet('169.254.0.0', 16, 'ipv4');
NEVER.addSubnet('0.0.0.0', 8, 'ipv4');
NEVER.addAddress('100.100.100.200', 'ipv4');
NEVER.addSubnet('fe80::', 10, 'ipv6');
NEVER.addAddress('fd00:ec2::254', 'ipv6');
NEVER.addAddress('::', 'ipv6');

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

/** private networks, carrier-grade NAT, multicast */
const PRIVATE = new net.BlockList();
for (const [a, n] of [
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['224.0.0.0', 4],
] as const)
  PRIVATE.addSubnet(a, n, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('ff00::', 8, 'ipv6');

export type AddressKind = 'never' | 'loopback' | 'private' | 'public';

const familyOf = (ip: string) => (net.isIPv6(ip) ? 'ipv6' : 'ipv4');

/** ::ffff:a.b.c.d is looked at as IPv4 */
export const plainIp = (ip: string) =>
  ip.startsWith('::ffff:') && net.isIPv4(ip.slice(7)) ? ip.slice(7) : ip;

export function addressKind(ip: string): AddressKind {
  const a = plainIp(ip);
  const f = familyOf(a);
  if (NEVER.check(a, f)) return 'never';
  if (LOOPBACK.check(a, f)) return 'loopback';
  if (PRIVATE.check(a, f)) return 'private';
  return 'public';
}

/** every address the host has (an address stays itself) */
export async function resolveHost(host: string): Promise<string[]> {
  if (net.isIP(host)) return [plainIp(host)];
  return (await dns.lookup(host, { all: true, verbatim: true })).map((a) => plainIp(a.address));
}

/** a `lookup` for http(s).request / net.connect that answers only with these addresses */
export const pinnedLookup =
  (ips: string[]): net.LookupFunction =>
  (_host, opts, cb) => {
    const all = ips.map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
    if ((opts as { all?: boolean }).all) (cb as (e: null, a: typeof all) => void)(null, all);
    else cb(null, all[0]!.address, all[0]!.family);
  };

export { containerUser, hostSockets, nativeLinuxDocker, type HostSockets } from './host-socket.ts';
