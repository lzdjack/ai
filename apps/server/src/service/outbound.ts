// Where the core may call a plugin's service (docs/06 §12.7 第 9 条, M2w-0). An address is judged by
// what it resolves to, and the connection goes to exactly the address that was judged: a name that
// points at a cloud machine's metadata, or at the platform's own network on a cloud deployment, is
// refused however it is written, and cannot be swapped for another address between check and connect.
import dns from 'node:dns';
import net from 'node:net';
import { Agent } from 'undici';

/** Where a cloud machine keeps its own credentials, and addresses no service sits at: never called. */
const NEVER = new net.BlockList();
NEVER.addSubnet('0.0.0.0', 8, 'ipv4');
NEVER.addSubnet('169.254.0.0', 16, 'ipv4');
NEVER.addAddress('100.100.100.200', 'ipv4');
NEVER.addSubnet('224.0.0.0', 4, 'ipv4');
NEVER.addAddress('255.255.255.255', 'ipv4');
NEVER.addAddress('::', 'ipv6');
NEVER.addSubnet('fe80::', 10, 'ipv6');
NEVER.addSubnet('ff00::', 8, 'ipv6');
NEVER.addAddress('fd00:ec2::254', 'ipv6');

/** This machine and private networks: the company's own on a self-hosted install, the platform's on a cloud one. */
const PRIVATE = new net.BlockList();
PRIVATE.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('100.64.0.0', 10, 'ipv4');
PRIVATE.addSubnet('198.18.0.0', 15, 'ipv4');
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

const NAMES_NEVER = new Set(['metadata.google.internal', 'metadata']);

export interface OutboundPolicy {
  /** private addresses may be called (self-hosted: the company's network); a cloud deployment refuses them */
  privateOk: boolean;
  /** on a cloud deployment the platform's own services that sit on its network: host names and CIDRs */
  allow: string[];
}

interface Rules {
  privateOk: boolean;
  hosts: Set<string>;
  nets: net.BlockList;
}

const rulesOf = (p: OutboundPolicy): Rules => {
  const hosts = new Set<string>();
  const nets = new net.BlockList();
  for (const raw of p.allow.map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    const [ip, bits] = raw.split('/');
    const type = net.isIP(ip!);
    if (type === 4) nets.addSubnet(ip!, bits ? Number(bits) : 32, 'ipv4');
    else if (type === 6) nets.addSubnet(ip!, bits ? Number(bits) : 128, 'ipv6');
    else hosts.add(raw);
  }
  return { privateOk: p.privateOk, hosts, nets };
};

/** Until the server says otherwise, as its default deployment (self-hosted) has it. */
let rules: Rules = rulesOf({ privateOk: true, allow: [] });

/** Set once at start from the deployment (CC_DEPLOY_MODE, CC_PLUGIN_PRIVATE_ALLOW). */
export function configureOutbound(p: OutboundPolicy) {
  rules = rulesOf(p);
}

/** `::ffff:10.0.0.1` is 10.0.0.1. */
function plain(ip: string): { ip: string; type: 'ipv4' | 'ipv6' } {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return { ip: m[1]!, type: 'ipv4' };
  return { ip, type: net.isIP(ip) === 6 ? 'ipv6' : 'ipv4' };
}

/** Whether `ip`, reached under the name `host`, may be called. */
export function addressAllowed(ip: string, host: string): boolean {
  const a = plain(ip);
  if (NEVER.check(a.ip, a.type)) return false;
  if (!PRIVATE.check(a.ip, a.type) || rules.privateOk) return true;
  return rules.hosts.has(host.toLowerCase()) || rules.nets.check(a.ip, a.type);
}

/**
 * What can be told from the address alone: http(s), no user in it, not a name or a literal address
 * that is refused. A name is judged again by what it resolves to when it is called.
 */
export function urlAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return false;
  const h = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (NAMES_NEVER.has(h)) return false;
  return net.isIP(h) ? addressAllowed(h, h) : true;
}

/**
 * An author-hosted plugin service is reached over https (06 §12.7 第 9 条): its credentials and the
 * settings each call carries cross networks. Only this machine's own address may be plain http — a
 * service under development; a cloud deployment refuses it anyway.
 */
export function hostedUrlAllowed(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === 'https:') return true;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return u.protocol === 'http:' && (host === 'localhost' || host === '::1' || /^127\./.test(host));
}

/** Marks the refusal of a resolved address, so a caller tells it from an unreachable service. */
export const REFUSED_CODE = 'CC_ADDRESS_REFUSED';

type LookupAll = (err: NodeJS.ErrnoException | null, addrs: dns.LookupAddress[]) => void;
type LookupOne = (err: NodeJS.ErrnoException | null, address: string, family: number) => void;

/** Resolves as the system does, and fails unless every address it gives may be called. */
function checkedLookup(host: string, options: dns.LookupOptions, cb: LookupAll | LookupOne) {
  dns.lookup(host, { ...options, all: true }, (err, addrs) => {
    if (err) return (cb as LookupOne)(err, '', 0);
    const bad = addrs.find((a) => !addressAllowed(a.address, host));
    if (bad || !addrs.length) {
      const e: NodeJS.ErrnoException = new Error(`address refused: ${host}`);
      e.code = REFUSED_CODE;
      return (cb as LookupOne)(e, '', 0);
    }
    if (options.all) (cb as LookupAll)(null, addrs);
    else (cb as LookupOne)(null, addrs[0]!.address, addrs[0]!.family);
  });
}

/** Connections of calls to plugin services: each one to an address that was checked on the way. */
export const outboundDispatcher = new Agent({ connect: { lookup: checkedLookup } });

/** Whether an error of `fetch` is a refused address. */
export function isRefused(e: unknown): boolean {
  for (let x = e as { code?: unknown; cause?: unknown } | undefined, n = 0; x && n < 5; n++) {
    if (x.code === REFUSED_CODE) return true;
    x = x.cause as typeof x;
  }
  return false;
}
