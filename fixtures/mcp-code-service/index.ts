// 测试用代码服务（docs/07 M2u-1；06 §12.5「能力槽」）：只给测试和演示用，不依赖任何产品代码，只用 Node
// 自带的 http 和本机 git。
// 两部分：一个 Git 服务器（裸仓 + git http-backend，按 Basic 令牌放行），和一个 MCP 服务——它的工具用
// `_meta["cloudcraft/slot"]` 说明自己补的是云匠的哪个能力槽：code.git_access@1 给一个临时令牌，
// code.list_branches@1 列分支；另有一个普通工具 ping，用来看能力槽工具不进按钮。
// 给了 `search` 时再补 code.search@1（自己搜代码），给了 `logs` 时再补 logs.search@1（搜服务器日志）。
// 合并、开合并请求没提供，由云匠内置的 Git 补上。
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

const git = (cwd: string, ...args: string[]) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

/** 一个按 Basic 令牌放行的 Git 服务器，仓库在 `<root>/<path>.git`。 */
export interface GitHttpServer {
  /** 仓库的 http 地址，例如 http://127.0.0.1:1234/okr/web.git */
  urlOf(repo: string): string;
  /** 建一个裸仓：主分支 master 上一个提交，另有分支 */
  createRepo(repo: string, branches?: Record<string, string>): void;
  /** 在分支上加一个提交（改一个文件），返回新提交 */
  commit(repo: string, branch: string, file: string, content: string): string;
  /** 从一个分支再开一个 */
  branch(repo: string, name: string, from: string): void;
  head(repo: string, branch: string): string | null;
  parents(repo: string, sha: string): string[];
  tokens: Set<string>;
  /** 收到的请求用的令牌（看凭据有没有送到） */
  seen: string[];
  close(): Promise<void>;
}

export async function startGitHttp(): Promise<GitHttpServer> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-git-http-'));
  const tokens = new Set<string>();
  const seen: string[] = [];
  const bare = (repo: string) => path.join(root, `${repo}.git`);
  const server = http.createServer((req, res) => {
    const m = /^Basic (.+)$/.exec(req.headers.authorization ?? '');
    const token = m?.[1] ? Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':') : '';
    if (!tokens.has(token)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git"' });
      return res.end();
    }
    seen.push(token);
    const u = new URL(req.url ?? '/', 'http://x');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        PATH_INFO: decodeURIComponent(u.pathname),
        QUERY_STRING: u.search.slice(1),
        REQUEST_METHOD: req.method ?? 'GET',
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        REMOTE_USER: 'bot',
        REMOTE_ADDR: '127.0.0.1',
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let done = false;
    child.stdout.on('data', (c: Buffer) => {
      if (done) return void res.write(c);
      head = Buffer.concat([head, c]);
      const at = head.indexOf('\r\n\r\n');
      if (at < 0) return;
      done = true;
      let status = 200;
      for (const line of head.subarray(0, at).toString().split('\r\n')) {
        const i = line.indexOf(':');
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = Number(v.split(' ')[0]);
        else res.setHeader(k, v);
      }
      res.statusCode = status;
      res.write(head.subarray(at + 4));
    });
    child.stdout.on('end', () => res.end());
    child.on('error', () => res.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as AddressInfo).port;
  const work = (repo: string, branch: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-git-work-'));
    git(dir, 'clone', '--quiet', '--branch', branch, bare(repo), '.');
    git(dir, 'config', 'user.email', 'dev@example.test');
    git(dir, 'config', 'user.name', 'dev');
    return dir;
  };
  return {
    tokens,
    seen,
    urlOf: (repo) => `http://127.0.0.1:${port}/${repo}.git`,
    createRepo(repo, branches = {}) {
      const b = bare(repo);
      fs.mkdirSync(b, { recursive: true });
      git(b, 'init', '--bare', '--quiet', '--initial-branch=master');
      git(b, 'config', 'http.receivepack', 'true');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-git-seed-'));
      git(dir, 'init', '--quiet', '--initial-branch=master');
      git(dir, 'config', 'user.email', 'dev@example.test');
      git(dir, 'config', 'user.name', 'dev');
      fs.writeFileSync(path.join(dir, 'README.md'), '# demo\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '--quiet', '-m', 'init');
      git(dir, 'push', '--quiet', b, 'master');
      for (const [name, from] of Object.entries(branches)) git(dir, 'push', '--quiet', b, `${from}:refs/heads/${name}`);
    },
    commit(repo, branch, file, content) {
      const dir = work(repo, branch);
      fs.writeFileSync(path.join(dir, file), content);
      git(dir, 'add', '.');
      git(dir, 'commit', '--quiet', '-m', `change ${file}`);
      git(dir, 'push', '--quiet', 'origin', branch);
      return git(dir, 'rev-parse', 'HEAD');
    },
    branch: (repo, name, from) => void git(bare(repo), 'branch', name, from),
    head(repo, branch) {
      const r = spawnSync('git', ['rev-parse', '--verify', `refs/heads/${branch}`], { cwd: bare(repo), encoding: 'utf8' });
      return r.status === 0 ? r.stdout.trim() : null;
    },
    parents: (repo, sha) => git(bare(repo), 'rev-list', '--parents', '-n', '1', sha).split(' ').slice(1),
    close: () => new Promise((r) => server.close(() => r())),
  };
}

const TOOLS = [
  {
    name: 'repo_access',
    description: '给一个临时地址和令牌',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'] },
    _meta: { 'cloudcraft/slot': 'code.git_access@1' },
  },
  {
    name: 'branches',
    description: '列分支',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { repo: { type: 'string' }, search: { type: 'string' } },
      required: ['repo'],
    },
    _meta: { 'cloudcraft/slot': 'code.list_branches@1' },
  },
  {
    name: 'ping',
    description: '看服务在不在',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
  },
];

const SEARCH_TOOL = {
  name: 'search_code',
  description: '在分支上找包含这段字的行',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: { repo: { type: 'string' }, ref: { type: 'string' }, query: { type: 'string' }, limit: { type: 'integer' } },
    required: ['repo', 'ref', 'query', 'limit'],
  },
  _meta: { 'cloudcraft/slot': 'code.search@1' },
};

const LOGS_TOOL = {
  name: 'search_logs',
  description: '在一份日志里找包含这段字的记录，新的在前',
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: 'object',
    properties: {
      source: { type: 'string' },
      query: { type: 'string' },
      from: { type: ['string', 'null'] },
      to: { type: ['string', 'null'] },
      limit: { type: 'integer' },
    },
    required: ['source', 'query', 'limit'],
  },
  _meta: { 'cloudcraft/slot': 'logs.search@1' },
};

export interface McpCodeService {
  url: string;
  /** 每次调用：工具名和参数 */
  calls: { tool: string; args: Record<string, unknown> }[];
  close(): Promise<void>;
}

/** 起 MCP 服务：`token` 是调用时要带的访问令牌；仓库都在 `git` 上，每次给的临时令牌加进它的放行名单。 */
export async function startMcpCodeService(o: {
  token: string;
  git: GitHttpServer;
  /** 补 code.search@1：找到的行；抛错就是这次搜不了 */
  search?: (args: Record<string, unknown>) => unknown[] | Promise<unknown[]>;
  /** 补 logs.search@1：整个回答；抛错就是这次查不了 */
  logs?: (args: Record<string, unknown>) => unknown;
}): Promise<McpCodeService> {
  const tools = [...TOOLS, ...(o.search ? [SEARCH_TOOL] : []), ...(o.logs ? [LOGS_TOOL] : [])];
  const sessions = new Set<string>();
  const svc: McpCodeService = {
    url: '',
    calls: [],
    close: () => new Promise((r) => server.close(() => r())),
  };
  const json = (structuredContent: unknown) => ({
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
  });
  async function callTool(name: string, args: Record<string, unknown>) {
    svc.calls.push({ tool: name, args });
    const repo = String(args.repo ?? '');
    if (name === 'repo_access') {
      const token = `tmp-${crypto.randomBytes(6).toString('hex')}`;
      o.git.tokens.add(token);
      return json({ clone_url: o.git.urlOf(repo), token, username: 'oauth2', default_branch: 'master' });
    }
    if (name === 'branches') {
      const items = ['master', 'test', 'fix/one']
        .map((b) => ({ name: b, commit: o.git.head(repo, b) }))
        .filter((b): b is { name: string; commit: string } => !!b.commit)
        .filter((b) => !args.search || b.name.includes(String(args.search)))
        .map((b) => ({ ...b, default: b.name === 'master', protected: b.name === 'master' }));
      return json({ items });
    }
    if (name === 'search_code' || name === 'search_logs')
      try {
        return json(name === 'search_logs' ? await o.logs!(args) : { items: await o.search!(args) });
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: (e as Error).message }] };
      }
    return { content: [{ type: 'text', text: 'pong' }] };
  }
  const server = http.createServer((req, res) => {
    const reply = (code: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (req.url !== '/mcp') return reply(404, { error: 'not found' });
    if (req.method === 'DELETE') {
      sessions.delete(String(req.headers['mcp-session-id']));
      return reply(204);
    }
    if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
    if (req.headers.authorization !== `Bearer ${o.token}`) return reply(401, { error: 'unauthorized' });
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      const r = JSON.parse(raw || '{}') as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      const ok = (result: unknown, headers?: Record<string, string>) =>
        reply(200, { jsonrpc: '2.0', id: r.id, result }, headers);
      if (r.method === 'initialize') {
        const id = crypto.randomUUID();
        sessions.add(id);
        return ok(
          {
            protocolVersion: '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'code', version: '1.0.0' },
          },
          { 'mcp-session-id': id },
        );
      }
      if (!sessions.has(String(req.headers['mcp-session-id']))) return reply(404, { error: 'session not found' });
      if (r.method?.startsWith('notifications/')) return reply(202);
      if (r.method === 'tools/list') return ok({ tools });
      if (r.method !== 'tools/call' || !tools.some((x) => x.name === r.params?.name))
        return reply(200, { jsonrpc: '2.0', id: r.id, error: { code: -32601, message: 'not found' } });
      void callTool(r.params!.name!, r.params?.arguments ?? {}).then((x) => ok(x));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  svc.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  return svc;
}
