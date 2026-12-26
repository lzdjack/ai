// 出口代理（docs/06 §16.2 D9、§16.13，AC4d-3）：服务端电脑出网的唯一出口。电脑在自己的内部网络里，只连得到它的
// 中继（infra/sandbox/egress-relay.mjs）；中继每条连接先报一行令牌，这里凭它认出是哪台电脑，再按电脑的种类和空间
// 的出网规则决定每个请求：
//   验证环境：一律不放。任务工作区、草稿沙箱：只放规则写了的「主机 + 路径前缀」（没写能改的只放读）。
//   任务工作区另外能读任务所属项目登记的测试环境，不用写规则；提交一律拦，本机回环地址仍要规则。
//   个人电脑：规则之外还放行公网，但拦私网和本机地址，并拦已接入代码仓库的站点的写请求（读走 Git 代理和插件）。
//   云元数据和链路本地地址谁都不放，规则写了也不放。
// HTTPS 一律拆开（egress-tls.ts 现签站点证书），才看得到路径、才能换真值。电脑里的密钥只是占位符：请求头里带着
// 某条规则的占位符、又正好发往这条规则的主机和路径时，换成真值放行并记一条；发往别处就拦下。上传超过上限拦下。
// 跑在 cc-sys（单机 all）里，和环境控制器在一起；真值只在这里解开。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import {
  AI_EGRESS_DEFAULT_UPLOAD_MB,
  type AiEgressKind,
  type AiEgressOutcome,
} from '@cloudcraft/core-protocol';
import { addressKind, pinnedLookup, resolveHost } from '@cloudcraft/egress-net';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { codeHostWriteOn } from '../ai/guard.ts';
import type { Db, Orm } from '../db/client.ts';
import { withWorkspaceTx } from '../db/client.ts';
import {
  aiEgressEvents,
  aiEnvironments,
  aiSettings,
  aiTasks,
  environments,
  repoTargets,
  repos,
  secretItems,
  tickets,
  type AiEgressStored,
} from '../db/schema/index.ts';
import { insertRow } from '../db/write.ts';
import type { EgressCa } from './egress-tls.ts';
import type { ServerComputerKind } from '@cloudcraft/docker-sandbox';
import { credentialOf } from './secrets.ts';
import { readClaims, signClaims } from './signed-claims.ts';
import { effective } from './source-service.ts';

const RELAY_LABEL = 'egress-relay';
const PLACEHOLDER_LABEL = 'egress-placeholder';
const PLACEHOLDER_PREFIX = 'ccph_';
/** 规则和真值缓存多久：改了规则，最多这么久生效（新加的占位符要电脑重新起） */
const POLICY_MS = 30_000;
/** 同一台电脑、同一主机、同一原因拦下的，多久记一条 */
const BLOCK_LOG_MS = 60_000;
/** 拦下以后还在传的请求体最多读掉多少、等多久再断开，让电脑里的命令先看到 403 */
const DRAIN_BYTES = 64 * 1024 * 1024;
const DRAIN_MS = 10_000;
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);
const HOP = [
  'connection',
  'keep-alive',
  'proxy-connection',
  'proxy-authorization',
  'proxy-authenticate',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
];

export interface EgressIdentity {
  ws: string;
  /** 电脑的主人：记录以他的身份写 */
  u: string;
  env: string;
  /** device：成员登记的本机，隔离工作区里的命令经网关转来（AC5-4c），按个人电脑的规则判、记成个人电脑 */
  kind: ServerComputerKind | 'device';
  exp: number;
}

/** 按哪种电脑的规则判：本机和个人电脑一样，都是成员自己的电脑 */
export const egressKindOf = (kind: EgressIdentity['kind']): ServerComputerKind =>
  kind === 'device' ? 'personal' : kind;

/** 中继报给出口代理的令牌：只在中继容器里，电脑里没有 */
export const egressRelayToken = (masterKey: Buffer, id: Omit<EgressIdentity, 'exp'>) =>
  signClaims<EgressIdentity>(masterKey, RELAY_LABEL, { ...id, exp: Date.now() + 400 * 86_400_000 });

/** 核对中继令牌（网关给团队执行器上的电脑转出网通道前用，AC8c） */
export const verifyEgressRelayToken = (masterKey: Buffer, token: string) =>
  readClaims<EgressIdentity>(masterKey, RELAY_LABEL, token);

/** 这台电脑里某条规则的密钥长什么样：只对这台电脑、这条规则有效 */
export function egressPlaceholder(masterKey: Buffer, envId: string, ruleId: string): string {
  const key = Buffer.from(
    crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), PLACEHOLDER_LABEL, 32),
  );
  return `${PLACEHOLDER_PREFIX}${crypto
    .createHmac('sha256', key)
    .update(`${envId}:${ruleId}`)
    .digest('base64url')
    .slice(0, 40)}`;
}

/** 起电脑时放进电脑的占位符：这种电脑能用的、带密钥的规则各一个 */
export function egressPlaceholders(
  masterKey: Buffer,
  envId: string,
  computerKind: EgressIdentity['kind'],
  stored: AiEgressStored | null,
): Record<string, string> {
  const kind = egressKindOf(computerKind);
  if (kind === 'verify' || !stored) return {};
  return Object.fromEntries(
    stored.rules
      .filter((r) => r.secret_env && r.secret_id && r.kinds.includes(kind as AiEgressKind))
      .map((r) => [r.secret_env!, egressPlaceholder(masterKey, envId, r.id)]),
  );
}

// ---------- 规则 ----------

interface Rule {
  id: string;
  host: string;
  port: number | null;
  pathPrefix: string;
  write: boolean;
  /** 不是人写的规则，自动只读放行：任务所属项目登记的测试环境；任务的仓库装依赖用的公共包源 */
  auto?: 'test_env' | 'packages';
}

interface Policy {
  kind: ServerComputerKind;
  rules: Rule[];
  /** 占位符 → 规则和真值（数据加密空间里解不开：null） */
  secrets: Map<string, { ruleId: string; value: string | null }>;
  /** 已接入的代码仓库所在的主机 */
  codeHosts: Set<string>;
  /** 个人电脑的主人在「我的账号」打开了往代码仓库网站写 */
  codeHostWrite: boolean;
  uploadBytes: number;
}

export async function loadEgressPolicy(
  db: Db,
  masterKey: Buffer,
  id: EgressIdentity,
): Promise<Policy | null> {
  return withWorkspaceTx(db, { userId: id.u, workspaceId: id.ws }, async (tx) => {
    const [env] = await tx
      .select({ kind: aiEnvironments.kind, owner: aiEnvironments.ownerUserId })
      .from(aiEnvironments)
      .where(and(eq(aiEnvironments.id, id.env), isNull(aiEnvironments.deletedAt)));
    if (!env || env.kind !== id.kind) return null;
    const kind = egressKindOf(id.kind);
    const [row] = await tx.select({ egress: aiSettings.egress }).from(aiSettings);
    const stored = row?.egress ?? null;
    const mine = (stored?.rules ?? []).filter(
      (r) => kind !== 'verify' && r.kinds.includes(kind as AiEgressKind),
    );
    const secretIds = mine.flatMap((r) => (r.secret_id ? [r.secret_id] : []));
    const secretRows = secretIds.length
      ? await tx
          .select({
            id: secretItems.id,
            protection: secretItems.protection,
            ciphertext: secretItems.ciphertext,
            wrappedDek: secretItems.wrappedDek,
          })
          .from(secretItems)
          .where(and(inArray(secretItems.id, secretIds), isNull(secretItems.deletedAt)))
      : [];
    const secrets = new Map<string, { ruleId: string; value: string | null }>();
    for (const r of mine) {
      if (!r.secret_id) continue;
      const s = secretRows.find((x) => x.id === r.secret_id);
      const open = s && s.protection === 'platform' ? credentialOf(masterKey, s) : null;
      secrets.set(egressPlaceholder(masterKey, id.env, r.id), {
        ruleId: r.id,
        value: typeof open?.value === 'string' ? open.value : null,
      });
    }
    const codeHosts = new Set(kind === 'personal' ? await codeHostsOf(tx) : []);
    const codeHostWrite =
      kind === 'personal' && !!env.owner && (await codeHostWriteOn(tx, env.owner));
    return {
      kind,
      rules: [
        ...mine.map((r) => {
          const [host, port] = r.host.split(':');
          return {
            id: r.id,
            host: host!,
            port: port ? Number(port) : null,
            pathPrefix: r.path_prefix,
            write: r.write,
          };
        }),
        // 排在后面：人写的规则先对上
        ...(kind === 'task'
          ? [...(await testEnvRules(tx, id.env)), ...(await packageRules(tx, id.env))]
          : []),
      ],
      secrets,
      codeHosts,
      codeHostWrite,
      uploadBytes: (stored?.upload_limit_mb ?? AI_EGRESS_DEFAULT_UPLOAD_MB) * 1024 * 1024,
    };
  });
}

/**
 * 这台电脑的任务能直接打开的测试环境（用户定，2026-12-25）：来源工单所在的项目登记的；没有来源工单的，看任务的仓库在
 * 哪些项目里。正式环境、联调环境不算，要连还是写规则。
 */
async function testEnvRules(tx: Orm, envId: string): Promise<Rule[]> {
  const [task] = await tx
    .select({ repos: aiTasks.repos, projectId: tickets.projectId })
    .from(aiTasks)
    .leftJoin(tickets, eq(tickets.id, aiTasks.workItemId))
    .where(eq(aiTasks.envId, envId));
  if (!task) return [];
  const projects = task.projectId
    ? [task.projectId]
    : (
        await tx
          .select({ id: repoTargets.projectId })
          .from(repoTargets)
          .where(and(inArray(repoTargets.repoId, task.repos), isNull(repoTargets.deletedAt)))
      ).map((r) => r.id);
  const rows = await tx
    .select({ id: environments.id, url: environments.entryUrl })
    .from(environments)
    .where(
      and(
        inArray(environments.projectId, projects),
        eq(environments.envTier, 'test_gate'),
        isNull(environments.deletedAt),
      ),
    )
    .orderBy(asc(environments.sortOrder));
  return rows.flatMap((e) => {
    if (!URL.canParse(e.url)) return [];
    const u = new URL(e.url);
    return [
      {
        id: e.id,
        host: plainHost(u.hostname),
        port: u.port ? Number(u.port) : null,
        // 页面的脚本、图片、接口不一定在入口地址下面，整站都能读
        pathPrefix: '/',
        write: false,
        auto: 'test_env' as const,
      },
    ];
  });
}

/** 各包管理器默认从哪下载；公司自己的包源不在这里，要连就写规则 */
const PACKAGE_HOSTS = {
  pnpm: ['registry.npmjs.org'],
  npm: ['registry.npmjs.org'],
  yarn: ['registry.yarnpkg.com', 'registry.npmjs.org'],
} as const;

/** 这台电脑的任务装依赖要连的公共包源（用户定，2026-12-26）：只看任务的仓库用的包管理器，只能下载 */
async function packageRules(tx: Orm, envId: string): Promise<Rule[]> {
  const targets = await tx
    .select({
      repoId: repoTargets.repoId,
      autoDetectedMeta: repoTargets.autoDetectedMeta,
      manualOverrides: repoTargets.manualOverrides,
    })
    .from(aiTasks)
    .innerJoin(repoTargets, eq(repoTargets.repoId, sql`any(${aiTasks.repos})`))
    .where(and(eq(aiTasks.envId, envId), isNull(repoTargets.deletedAt)));
  const hosts = new Map<string, string>();
  for (const t of targets) {
    const pm = effective(t)?.package_manager;
    for (const host of pm ? PACKAGE_HOSTS[pm] : []) hosts.set(host, t.repoId);
  }
  return [...hosts].map(([host, id]) => ({
    id,
    host,
    port: 443,
    pathPrefix: '/',
    write: false,
    auto: 'packages' as const,
  }));
}

/** 空间接入的代码仓库所在的网站 */
export async function codeHostsOf(tx: Orm): Promise<string[]> {
  const hosts = new Set<string>();
  for (const r of await tx
    .select({ url: repos.cloneUrl })
    .from(repos)
    .where(isNull(repos.deletedAt))) {
    const h = hostOfCloneUrl(r.url);
    if (h) hosts.add(h);
  }
  return [...hosts].sort();
}

/** https://git.example.com/a/b.git、git@git.example.com:a/b.git 都给 git.example.com */
function hostOfCloneUrl(url: string): string | null {
  const scp = /^[^@/]+@([^:/]+):/.exec(url);
  if (scp) return scp[1]!.toLowerCase();
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// ---------- 地址 ----------

/** a URL's host as the rules name it: lower case, an IPv6 address without its brackets */
const plainHost = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '');

// ---------- 判定 ----------

export type EgressBlock =
  | 'egress.verify_closed'
  | 'egress.not_allowed'
  | 'egress.read_only'
  | 'egress.test_env_read_only'
  | 'egress.private_address'
  | 'egress.metadata_address'
  | 'egress.code_host_write'
  | 'egress.secret_elsewhere'
  | 'egress.secret_in_url'
  | 'egress.secret_unavailable'
  | 'egress.upload_too_large'
  | 'egress.unsupported'
  | 'egress.unresolved';

const matches = (r: Rule, host: string, port: number, path: string) =>
  r.host === host &&
  (r.port ? r.port === port : port === 443 || port === 80) &&
  (r.pathPrefix === '/' ||
    path === r.pathPrefix ||
    path.startsWith(r.pathPrefix.endsWith('/') ? r.pathPrefix : `${r.pathPrefix}/`));

class Blocked extends Error {
  constructor(
    readonly reason: EgressBlock,
    /** 带着哪条规则的替身、这次要传多少字节：记进出网记录 */
    readonly more: { ruleId?: string; uploadBytes?: number } = {},
  ) {
    super(reason);
  }
}

export interface EgressProxySettings {
  host: string;
  port: number;
  /** 一些公司的内网站点用自己的 CA：上游证书除了系统的再认这些 */
  extraCaPem?: string;
}

export interface EgressProxy {
  port: number;
  close(): Promise<void>;
}

export async function startEgressProxy(o: {
  db: Db;
  masterKey: Buffer;
  ca: EgressCa;
  settings: EgressProxySettings;
  onError?: (e: unknown) => void;
}): Promise<EgressProxy> {
  const { db, masterKey, ca } = o;
  const upstreamCa = o.settings.extraCaPem
    ? [...tls.rootCertificates, o.settings.extraCaPem]
    : undefined;
  const who = new WeakMap<net.Socket, EgressIdentity>();
  /** CONNECT 之后拆开的连接：发往哪台主机的哪个端口 */
  const target = new WeakMap<
    net.Socket,
    { host: string; port: number; scheme: 'http' | 'https' }
  >();
  const policies = new Map<string, { at: number; p: Promise<Policy | null> }>();
  const logged = new Map<string, number>();

  function policyOf(id: EgressIdentity) {
    const hit = policies.get(id.env);
    if (hit && Date.now() - hit.at < POLICY_MS) return hit.p;
    const p = loadEgressPolicy(db, masterKey, id);
    p.catch(() => policies.delete(id.env));
    policies.set(id.env, { at: Date.now(), p });
    return p;
  }

  function record(
    id: EgressIdentity,
    e: {
      method: string;
      host: string;
      path: string;
      outcome: AiEgressOutcome;
      reason?: string;
      ruleId?: string;
      uploadBytes?: number;
    },
  ) {
    if (e.outcome === 'blocked') {
      const k = `${id.env}|${e.host}|${e.reason}`;
      const last = logged.get(k);
      if (last && Date.now() - last < BLOCK_LOG_MS) return;
      if (logged.size > 10_000) logged.clear();
      logged.set(k, Date.now());
    }
    void withWorkspaceTx(db, { userId: id.u, workspaceId: id.ws }, (tx, ctx) =>
      insertRow(tx, ctx, aiEgressEvents, {
        envId: id.env,
        computerKind: egressKindOf(id.kind),
        method: e.method,
        host: e.host,
        path: e.path.slice(0, 500),
        outcome: e.outcome,
        reason: e.reason ?? null,
        ruleId: e.ruleId ?? null,
        uploadBytes: e.uploadBytes ?? null,
      }),
    ).catch((err: unknown) => o.onError?.(err));
  }

  /** 这台电脑能不能连这个主机（CONNECT 时先看一遍，拆开后每个请求再按路径看） */
  async function addressFor(p: Policy, host: string, port: number): Promise<string[]> {
    if (p.kind === 'verify') throw new Blocked('egress.verify_closed');
    const rules = p.rules.filter(
      (r) => r.host === host && (r.port ? r.port === port : port === 443 || port === 80),
    );
    const ruled = rules.length > 0;
    if (!ruled && p.kind !== 'personal') throw new Blocked('egress.not_allowed');
    let ips: string[];
    try {
      ips = await resolveHost(host);
    } catch {
      throw new Blocked('egress.unresolved');
    }
    if (!ips.length) throw new Blocked('egress.unresolved');
    for (const ip of ips) {
      const k = addressKind(ip);
      if (k === 'never') throw new Blocked('egress.metadata_address');
      // 公共包源只该在公网上
      const open = ruled && !rules.every((r) => r.auto === 'packages');
      if (!open && k !== 'public') throw new Blocked('egress.private_address');
      // 登记环境的人不一定管得了出网：回环是服务端这台机器自己的服务，只认管理员写的规则
      if (k === 'loopback' && ruled && rules.every((r) => r.auto))
        throw new Blocked('egress.private_address');
    }
    return ips;
  }

  /** 一个请求：按路径和方法看规则，换占位符；返回要发出去的请求头和用了哪条规则的密钥 */
  function decide(
    p: Policy,
    method: string,
    host: string,
    port: number,
    path: string,
    search: string,
    headers: http.IncomingHttpHeaders,
  ): { headers: http.OutgoingHttpHeaders; secretRule: string | null; codeHostWrite: boolean } {
    const rule = p.rules.find((r) => matches(r, host, port, path));
    let codeHostWrite = false;
    if (!rule) {
      if (p.kind !== 'personal') throw new Blocked('egress.not_allowed');
      if (!SAFE.has(method) && p.codeHosts.has(host)) {
        if (!p.codeHostWrite) throw new Blocked('egress.code_host_write');
        codeHostWrite = true;
      }
    } else if (!rule.write && !SAFE.has(method))
      throw new Blocked(
        rule.auto === 'test_env' ? 'egress.test_env_read_only' : 'egress.read_only',
      );
    if ((path + search).includes(PLACEHOLDER_PREFIX)) throw new Blocked('egress.secret_in_url');
    const used = { rule: null as string | null };
    const out: http.OutgoingHttpHeaders = {};
    const swap = (v: string) => {
      if (!v.includes(PLACEHOLDER_PREFIX)) return v;
      return v.replace(/ccph_[A-Za-z0-9_-]{40}/g, (ph) => {
        const s = p.secrets.get(ph);
        if (!s || !rule || s.ruleId !== rule.id)
          throw new Blocked('egress.secret_elsewhere', s ? { ruleId: s.ruleId } : {});
        if (s.value === null) throw new Blocked('egress.secret_unavailable', { ruleId: s.ruleId });
        used.rule = s.ruleId;
        return s.value;
      });
    };
    for (const [k, v] of Object.entries(headers)) {
      if (v === undefined || HOP.includes(k)) continue;
      const one = (x: string) => {
        const basic = k === 'authorization' && /^basic /i.exec(x);
        if (basic) {
          const raw = Buffer.from(x.slice(6).trim(), 'base64').toString();
          if (raw.includes(PLACEHOLDER_PREFIX))
            return `Basic ${Buffer.from(swap(raw)).toString('base64')}`;
        }
        return swap(x);
      };
      out[k] = Array.isArray(v) ? v.map(one) : one(v);
    }
    return { headers: out, secretRule: used.rule, codeHostWrite };
  }

  /** 拦下：403，原因写在头里，电脑里的命令看得到 */
  const refuse = (req: http.IncomingMessage, res: http.ServerResponse, reason: string) => {
    if (res.headersSent) return res.destroy();
    if (!req.complete) {
      // what the run still sends is read and dropped (bounded), so it sees the 403 rather than a broken pipe
      res.shouldKeepAlive = true;
      let dropped = 0;
      const stop = () => req.socket.destroy();
      const timer = setTimeout(stop, DRAIN_MS);
      req.on('data', (c: Buffer) => {
        dropped += c.length;
        if (dropped > DRAIN_BYTES) stop();
      });
      req.on('end', () => clearTimeout(timer));
      req.on('close', () => clearTimeout(timer));
      req.resume();
    }
    res.writeHead(403, { 'content-type': 'text/plain', 'x-cc-egress': reason });
    res.end(`blocked by the egress policy: ${reason}\n`);
  };

  async function forward(
    id: EgressIdentity,
    req: http.IncomingMessage,
    res: http.ServerResponse,
    scheme: 'http' | 'https',
    host: string,
    port: number,
    rawPath: string,
  ) {
    const u = new URL(rawPath, `${scheme}://placeholder`);
    const method = req.method ?? 'GET';
    const shown = { method, host, path: u.pathname };
    try {
      const p = await policyOf(id);
      if (!p) throw new Blocked('egress.not_allowed');
      const ips = await addressFor(p, host, port);
      const d = decide(p, method, host, port, u.pathname, u.search, req.headers);
      const length = Number(req.headers['content-length'] ?? 0);
      if (length > p.uploadBytes)
        throw new Blocked('egress.upload_too_large', { uploadBytes: length });
      if (d.secretRule) record(id, { ...shown, outcome: 'secret', ruleId: d.secretRule });
      if (d.codeHostWrite) record(id, { ...shown, outcome: 'code_host_write' });
      d.headers.host =
        req.headers.host ?? (port === (scheme === 'https' ? 443 : 80) ? host : `${host}:${port}`);
      const opts: https.RequestOptions & Pick<net.TcpNetConnectOpts, 'autoSelectFamily'> = {
        // only the addresses checked above, so a second lookup can't answer differently
        host,
        lookup: pinnedLookup(ips),
        autoSelectFamily: true,
        port,
        method,
        path: u.pathname + u.search,
        headers: d.headers,
        ...(scheme === 'https'
          ? {
              servername: net.isIP(host) ? undefined : host,
              ...(upstreamCa ? { ca: upstreamCa } : {}),
            }
          : {}),
      };
      const up = (scheme === 'https' ? https : http).request(opts, (r) => {
        const headers = { ...r.headers };
        for (const h of HOP) delete headers[h];
        res.writeHead(r.statusCode ?? 502, headers);
        r.pipe(res);
      });
      up.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'x-cc-egress': 'egress.upstream_failed' });
        res.end();
      });
      let sent = 0;
      const counting = (c: Buffer) => {
        sent += c.length;
        if (sent <= p.uploadBytes) return;
        req.off('data', counting);
        req.unpipe(up);
        up.destroy();
        record(id, { ...shown, outcome: 'blocked', reason: 'egress.upload_too_large' });
        refuse(req, res, 'egress.upload_too_large');
      };
      req.on('data', counting);
      req.pipe(up);
    } catch (e) {
      if (!(e instanceof Blocked)) {
        o.onError?.(e);
        return refuse(req, res, 'egress.not_allowed');
      }
      record(id, { ...shown, outcome: 'blocked', reason: e.reason, ...e.more });
      refuse(req, res, e.reason);
    }
  }

  // 拆开以后的 HTTPS 请求
  const inner = http.createServer((req, res) => {
    const id = who.get(req.socket);
    const t = target.get(req.socket);
    if (!id || !t) return res.destroy();
    const named = (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
    if (named && named !== t.host) return refuse(req, res, 'egress.not_allowed');
    void forward(id, req, res, t.scheme, t.host, t.port, req.url ?? '/');
  });
  inner.on('upgrade', (_req, socket: net.Socket) => socket.destroy());

  // 中继进来的：HTTP 代理请求和 CONNECT
  const outer = http.createServer((req, res) => {
    const id = who.get(req.socket);
    if (!id) return res.destroy();
    let u: URL;
    try {
      u = new URL(req.url ?? '');
    } catch {
      return refuse(req, res, 'egress.unsupported');
    }
    if (u.protocol !== 'http:') return refuse(req, res, 'egress.unsupported');
    const host = plainHost(u.hostname);
    void forward(id, req, res, 'http', host, Number(u.port || 80), u.pathname + u.search);
  });
  outer.on('upgrade', (_req, socket: net.Socket) => socket.destroy());
  outer.on('connect', (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    const id = who.get(socket);
    const m = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
    if (!id || !m) return socket.destroy();
    const host = m[1]!.toLowerCase();
    const port = Number(m[2]);
    const no = (reason: EgressBlock) => {
      record(id, { method: 'CONNECT', host, path: '', outcome: 'blocked', reason });
      socket.end(`HTTP/1.1 403 Forbidden\r\nx-cc-egress: ${reason}\r\ncontent-length: 0\r\n\r\n`);
    };
    void (async () => {
      try {
        const p = await policyOf(id);
        if (!p) return no('egress.not_allowed');
        await addressFor(p, host, port);
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) socket.unshift(head);
        // a tunnel carries TLS (first byte 0x16) or, from clients that tunnel everything, plain HTTP
        const first = await new Promise<number | null>((resolve) => {
          socket.once('readable', () => {
            const b = socket.read(1) as Buffer | null;
            if (b) socket.unshift(b);
            resolve(b ? b[0]! : null);
          });
          socket.once('close', () => resolve(null));
        });
        if (first === null) return;
        if (first !== 0x16) {
          target.set(socket, { host, port, scheme: 'http' });
          inner.emit('connection', socket);
          return;
        }
        const leaf = await ca.leafFor(host);
        const secure = new tls.TLSSocket(socket, {
          isServer: true,
          secureContext: tls.createSecureContext({ cert: leaf.cert, key: leaf.key }),
          ALPNProtocols: ['http/1.1'],
        });
        secure.on('error', () => socket.destroy());
        who.set(secure, id);
        target.set(secure, { host, port, scheme: 'https' });
        inner.emit('connection', secure);
      } catch (e) {
        if (e instanceof Blocked) return no(e.reason);
        o.onError?.(e);
        socket.destroy();
      }
    })();
  });

  // 每条连接先读一行令牌，认出电脑以后交给 HTTP 服务
  const server = net.createServer((socket) => {
    socket.setTimeout(10_000, () => socket.destroy());
    let buf = Buffer.alloc(0);
    const onData = (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
      const nl = buf.indexOf(10);
      if (nl < 0) {
        if (buf.length > 4096) socket.destroy();
        return;
      }
      socket.off('data', onData);
      socket.pause();
      const line = buf.subarray(0, nl).toString().trim();
      const m = /^CC-EGRESS (\S+)$/.exec(line);
      const id = m ? readClaims<EgressIdentity>(masterKey, RELAY_LABEL, m[1]!) : null;
      if (!id) return socket.destroy();
      socket.setTimeout(0);
      who.set(socket, id);
      const rest = buf.subarray(nl + 1);
      if (rest.length) socket.unshift(rest);
      outer.emit('connection', socket);
      socket.resume();
    };
    socket.on('data', onData);
    socket.on('error', () => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.settings.port, o.settings.host, () => resolve());
  });
  return {
    port: (server.address() as net.AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        inner.closeAllConnections();
        outer.closeAllConnections();
      }),
  };
}

/** 部署上配的上游 CA 文件 */
export const extraCaOf = (file: string | undefined) =>
  file ? fs.readFileSync(file, 'utf8') : undefined;
