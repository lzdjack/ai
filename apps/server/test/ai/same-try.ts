// pnpm same:try [--model --yes] [S01 D05 …]：AI 分不分得清「同一个问题」（docs/06 §16.22）。
// 说法在 same-cases.ts。正式的服务、AI 工作进程、提示词和系统核对，跑在临时库上，跑完删掉；每组一个项目，互不影响。
// 默认不调真实模型，用假模型走两遍：
//   照着答案答：合不合、提示不提示都该和答案对得上，对不上就是链路坏了，退出码 1；
//   见谁都说是同一个：看系统自己那一道（要有核得到的依据才合）拦得住几组。
// --model：再用 .env 里的真实模型走一遍（花钱）。先打印照假模型那遍真实发出的内容估的用量，带了 --yes 才跑。
// 只放行「比较」的请求：新单建好以后别的 AI 工作都不会用到真实模型。需要 PostgreSQL（pnpm dev:up）。
import http from 'node:http';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '@cloudcraft/config';
import type { AiSettingsView, RequestView, TicketDetail } from '@cloudcraft/core-protocol';
import { proxiedStreams } from '@cloudcraft/durable-session';
import pg from 'pg';
import { findCodeTools } from '../../src/ai/find-code-tools.ts';
import { AI_WORKER_DEFAULTS } from '../../src/ai/settings.ts';
import { aiWaker } from '../../src/ai/wake.ts';
import { startAiWorker } from '../../src/ai/worker.ts';
import { workTools } from '../../src/ai/work-tools.ts';
import { buildApp } from '../../src/app.ts';
import { createDb, withWorkspaceTx } from '../../src/db/client.ts';
import { projects, repos, repoTargets } from '../../src/db/schema/index.ts';
import { insertRow } from '../../src/db/write.ts';
import { notifications } from '../../src/realtime/notifications.ts';
import { signAccessToken } from '../../src/service/auth-crypto.ts';
import { DEFAULT_FIND_SETTINGS, runFindCode } from '../../src/service/find-code-service.ts';
import type { ModelProxy } from '../../src/service/model-proxy.ts';
import { commonWords } from '../../src/service/same-check.ts';
import { DEFAULT_SAME_SETTINGS } from '../../src/service/same-settings.ts';
import { localVault } from '../../src/service/vault.ts';
import { createTestDb } from '../db.ts';
import { seedSpace, testAccounts, testSources } from '../fixtures.ts';
import { BACKGROUND, CASES, type SameCase } from './same-cases.ts';

const args = process.argv.slice(2);
const real = args.includes('--model');
const yes = args.includes('--yes');
const ids = args.filter((a) => !a.startsWith('--')).map((a) => a.toUpperCase());
const stop = (why: string): never => {
  console.error(`✗ ${why}`);
  process.exit(1);
};
for (const a of args)
  if (a.startsWith('--') && a !== '--model' && a !== '--yes') stop(`看不懂的参数：${a}`);
for (const id of ids) if (!CASES.some((c) => c.id === id)) stop(`没有这一组：${id}`);
const picked = ids.length ? CASES.filter((c) => ids.includes(c.id)) : CASES;
const c = loadConfig();
if (real) {
  if (!c.CC_LLM_BASE_URL || !c.CC_LLM_MODEL || !c.CC_LLM_API_KEY)
    stop('--model 需要先在 .env 里填好模型接入');
  if ((c.CC_LLM_API ?? 'openai-responses') === 'anthropic-messages')
    stop('--model 只支持 openai 的两种协议');
}

// ---------- 模型 ----------

type Mode = 'answers' | 'eager' | 'model';
const MODE_TEXT: Record<Mode, string> = {
  answers: '假模型，照着答案答',
  eager: '假模型，见谁都说是同一个',
  model: `真实模型 ${c.CC_LLM_MODEL}`,
};
/** 一次回合最多问这么多次（§16.22 第 11 条），整遍的上限照它算 */
const CALLS_PER_CASE = 6;

interface Near {
  ticket_id: string;
  said: string[];
}
interface Answer {
  same?: { ticket_id: string; why: string; quote?: string };
  maybe?: { ticket_id: string; why: string }[];
}
interface Usage {
  requests: number;
  input: number;
  output: number;
}

let mode: Mode = 'answers';
let now: SameCase | null = null;
let used: Usage = { requests: 0, input: 0, output: 0 };
/** 这一组的请求各是什么结果、多久：没交上来时看得出是模型服务没回，还是它自己没答 */
let trail: string[] = [];
/** 和比较无关的请求：没放行，只数一数 */
let others = 0;
/** 一个汉字算 1 个 token，别的 4 个字符算 1 个：真实的分词一般比这少，估多不估少 */
const tokens = (s: string) => {
  const han = s.match(/[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/gu)?.length ?? 0;
  return Math.ceil(han + (s.length - han) / 4);
};

function drillAnswer(body: string): Answer | null {
  const { messages } = JSON.parse(body) as {
    messages: { role: string; content?: string | { text?: string }[] | null }[];
  };
  const said = messages.map((m) =>
    typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => p.text ?? '').join(''),
  );
  // 交过了
  if (messages.at(-1)!.role === 'tool') return null;
  const list = said.at(-1)!.split('<material ref="open_tickets">')[1]!.split('</material>')[0]!;
  const near = JSON.parse(list) as Near[];
  const first = near.find((n) => n.said.some((s) => s.includes(now!.open[0]!.slice(0, 12))));
  if (mode === 'eager')
    return { same: { ticket_id: (first ?? near[0]!).ticket_id, why: '看着像' } };
  return now!.same && first ? { same: { ticket_id: first.ticket_id, why: '说的是同一件事' } } : {};
}

const sse = (res: http.ServerResponse, delta: object, finish: string) => {
  const chunk = (x: object) =>
    `data: ${JSON.stringify({ id: 'drill', object: 'chat.completion.chunk', model: 'drill', ...x })}\n\n`;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(
    [
      chunk({
        choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }],
      }),
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: finish }] }),
      'data: [DONE]\n\n',
    ].join(''),
  );
};
const relay = http.createServer((req, res) => {
  const parts: Buffer[] = [];
  req.on('data', (d: Buffer) => parts.push(d));
  req.on('end', () => {
    const body = Buffer.concat(parts).toString();
    if (!now || !body.includes('"submit_same"')) {
      others++;
      return sse(res, { content: 'Nothing to do.' }, 'stop');
    }
    used.requests++;
    if (mode === 'model') return void forward(req.url!, body, res);
    const a = drillAnswer(body);
    const text = a ? JSON.stringify(a) : 'Done.';
    used.input += tokens(body);
    used.output += tokens(text);
    if (!a) return sse(res, { content: text }, 'stop');
    const call = {
      index: 0,
      id: `call_${used.requests}`,
      type: 'function',
      function: { name: 'submit_same', arguments: text },
    };
    sse(res, { tool_calls: [call] }, 'tool_calls');
  });
});
async function forward(url: string, body: string, res: http.ServerResponse) {
  if (used.requests > picked.length * CALLS_PER_CASE) return void res.writeHead(429).end();
  // 那边不等了，这边也断开：不白花钱，也不拖着进程不退
  const cut = new AbortController();
  res.on('close', () => cut.abort());
  const t0 = Date.now();
  const mine = trail;
  const i = mine.push('还没回') - 1;
  const note = (what: string) => (mine[i] = `${what} ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  try {
    const up = await fetch(`${c.CC_LLM_BASE_URL!.replace(/\/+$/, '')}${url}`, {
      method: 'POST',
      signal: cut.signal,
      headers: { authorization: `Bearer ${c.CC_LLM_API_KEY}`, 'content-type': 'application/json' },
      body,
    });
    res.writeHead(up.status, {
      'content-type': up.headers.get('content-type') ?? 'application/json',
    });
    for await (const chunk of up.body ?? []) res.write(chunk);
    res.end();
    note(String(up.status));
  } catch {
    note('断了');
    res.destroy();
  }
}
await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
const { port } = relay.address() as AddressInfo;

// ---------- 服务端 ----------

const t = await createTestDb();
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-same-try-'));
const db = createDb(t.appUrl, { max: 8 });
const workerDb = createDb(`${t.appUrl}?application_name=same-try`, { max: 12 });
const su = new pg.Pool({ connectionString: t.superUrl, max: 2 });
const errors: unknown[] = [];
const { settings } = testAccounts();
const sources = testSources();
const same = { ...DEFAULT_SAME_SETTINGS, dailyTokens: 1e9 };
const find = { ...DEFAULT_FIND_SETTINGS, dailyTokens: same.dailyTokens, same };
const proxy = {
  info: async () => ({
    api: 'openai-completions',
    model: 'same-try',
    address: 'x',
    port: 1,
    key: { public_key: '', fingerprint: '' },
  }),
} as unknown as ModelProxy;
const evidenceDir = path.join(dir, 'evidence');
const S = await seedSpace(db, 'sametry');
const server = buildApp({
  db,
  evidenceDir,
  runner: { leaseSeconds: 30, pollMs: 100 },
  accounts: settings,
  sources,
  modelProxy: proxy,
  same,
});
const notes = notifications(workerDb);
const waker = aiWaker(db);
const deps = {
  db: workerDb,
  vault: localVault(workerDb, sources, undefined),
  plugins: undefined,
  evidenceDir,
};
const worker = await startAiWorker({
  db: workerDb,
  settings: { ...AI_WORKER_DEFAULTS, pollMs: 50 },
  name: 'same-try',
  notifications: notes,
  tools: [...workTools(deps), ...findCodeTools({ ...deps, proxy, find })],
  reviewer: null,
  streams: () =>
    proxiedStreams(async () => ({
      api: mode === 'model' ? (c.CC_LLM_API ?? 'openai-responses') : 'openai-completions',
      model: mode === 'model' ? c.CC_LLM_MODEL! : 'drill',
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: 'relay',
      images: false,
      close: () => {},
    })),
  onError: (e) => errors.push(e),
});

async function call<T>(method: string, url: string, payload?: unknown): Promise<T> {
  const res = await server.inject({
    method: method as 'GET',
    url: `/v1/workspaces/${S.workspaceId}${url}`,
    payload: payload as object,
    headers: {
      authorization: `Bearer ${signAccessToken(settings, S.userId)}`,
      'idempotency-key': crypto.randomUUID(),
    },
  });
  if (res.statusCode >= 300) throw new Error(`${method} ${url} → ${res.statusCode} ${res.body}`);
  return res.json() as T;
}
const post = (projectId: string, text: string) =>
  call<RequestView>('POST', '/requests', { text, fields: { project_id: projectId } });
/** 开着才比：灌已有的单时关掉，不然它们自己先比起来 */
async function joining(on: boolean) {
  const { rev } = await call<AiSettingsView>('GET', '/ai-settings');
  await call('PATCH', '/ai-settings', { rev, join_same: on });
}
async function newProject(name: string): Promise<string> {
  return withWorkspaceTx(db, S, async (tx, ctx) => {
    const p = await insertRow(tx, ctx, projects, { name, slug: name.toLowerCase() });
    const r = await insertRow(tx, ctx, repos, {
      sourceType: 'local',
      path: `demo/${p.id}`,
      cloneUrl: `file:///nowhere/${p.id}.git`,
      defaultBranch: 'main',
    });
    // 新事务里才看得到刚建的项目，这里只写不读
    await insertRow(tx, ctx, repoTargets, {
      projectId: p.id,
      repoId: r.id,
      probeState: 'done',
      autoDetectedMeta: {
        default_branch: 'main',
        build_command: 'pnpm build',
        asset_url_patterns: [],
      },
    });
    return p.id;
  });
}

// ---------- 跑一遍 ----------

type Outcome = 'joined' | 'wrong' | 'maybe' | 'apart';
interface Result {
  x: SameCase;
  outcome: Outcome;
  /** 模型自己说的：同一个、可能、不是；没交上来是 null */
  said: 'same' | 'maybe' | 'no' | null;
  why: string;
  evidence: string;
  sec: number;
  trail: string[];
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function run(as: Mode): Promise<{ results: Result[]; used: Usage }> {
  mode = as;
  used = { requests: 0, input: 0, output: 0 };
  await joining(false);
  // 各组在各自的项目里，一起灌；同一组的按先后来
  const seeded = await Promise.all(
    picked.map(async (x) => {
      const projectId = await newProject(`${as}-${x.id}`);
      for (const text of BACKGROUND) await post(projectId, text);
      const open = [];
      for (const text of x.open) open.push(await post(projectId, text));
      return { x, projectId, first: open[0]!.ticket! };
    }),
  );
  await joining(true);
  const results: Result[] = [];
  for (const { x, projectId, first } of seeded) {
    now = x;
    trail = [];
    const t0 = Date.now();
    const asked = await post(projectId, x.say.replaceAll('{1}', first.no));
    if (asked.status !== 'finding') throw new Error(`${x.id} 没有去比：${asked.status}`);
    let r = asked;
    for (const end = t0 + same.timeoutMs + 30_000; r.status === 'finding'; await wait(50)) {
      if (Date.now() > end) throw new Error(`${x.id} 一直在比；${errors.map(String).join('；')}`);
      await su.query(
        `update work_items set run_after = now() where kind = 'find_code_watch' and status = 'queued'`,
      );
      await runFindCode(db, find, 'same-try', waker);
      r = await call<RequestView>('GET', `/requests/${asked.id}`);
    }
    const sec = (Date.now() - t0) / 1000;
    const maybe =
      r.status === 'joined'
        ? []
        : (await call<TicketDetail>('GET', `/tickets/${r.ticket!.id}`)).maybe_same;
    // 它最后一次交的，和这一回合的用量
    const { rows } = await su.query<{ m: { content?: Part[]; usage?: Record<string, number> } }>(
      `select e.record->'model'->0 as m from ai_record_entries e
         join ai_sessions s on s.durable_session_id = e.durable_session_id
        where s.about_kind = 'request' and s.about_id = $1 and e.record->>'kind' = 'pi.assistant'`,
      [asked.id],
    );
    if (as === 'model')
      for (const { m } of rows) {
        used.input += (m.usage?.input ?? 0) + (m.usage?.cacheRead ?? 0);
        used.output += m.usage?.output ?? 0;
      }
    const gave = rows
      .flatMap(({ m }) => m.content ?? [])
      .findLast((p) => p.type === 'toolCall' && p.name === 'submit_same')?.arguments;
    results.push({
      x,
      outcome:
        r.status === 'joined'
          ? x.same && r.ticket?.id === first.id
            ? 'joined'
            : 'wrong'
          : maybe.some((m) => m.ticket_id === first.id)
            ? 'maybe'
            : 'apart',
      said: !gave ? null : gave.same ? 'same' : gave.maybe?.length ? 'maybe' : 'no',
      why: gave?.same?.why ?? gave?.maybe?.[0]?.why ?? '',
      evidence: r.joined?.evidence.map((e) => `「${e.text}」`).join('') ?? '',
      sec,
      trail,
    });
    if (as === 'model') printOne(results.at(-1)!);
  }
  now = null;
  return { results, used };
}
interface Part {
  type: string;
  name?: string;
  arguments?: Answer;
}

const OUTCOME: Record<Outcome, string> = {
  joined: '合过去了',
  wrong: '错合',
  maybe: '提示可能是同一个',
  apart: '单独建单',
};
const SAID = { same: '同一个', maybe: '可能', no: '不是' };
/** 该怎样：真是同一个的，有依据就合、没依据就提示；看着像的单独建单 */
function good({ x, outcome, said }: Result): boolean {
  // 没等到答复的照常建单，算不出它分不分得清
  if (!said) return false;
  if (!x.same) return outcome === 'apart';
  return outcome === (provable(x) ? 'joined' : 'maybe');
}
/** 系统自己核得到依据：写了编号，或有一段话相同 */
const provable = (x: SameCase) =>
  x.say.includes('{1}') || commonWords(x.say, x.open[0]!).length > 0;

const printOne = (r: Result) =>
  console.log(
    `  ${good(r) ? '✓' : r.said ? '✗' : '？'} ${r.x.id} ${r.x.about}：模型说${r.said ? SAID[r.said] : '（没交上来）'}，${OUTCOME[r.outcome]}${r.evidence}${r.why ? `；理由：${r.why}` : ''}（${r.sec.toFixed(1)} 秒）${r.said ? '' : `；请求：${r.trail.join('，') || '没有'}`}`,
  );
function summary(as: Mode, all: Result[]) {
  const results = all.filter((r) => r.said);
  const [yesOnes, noOnes] = [results.filter((r) => r.x.same), results.filter((r) => !r.x.same)];
  const n = (rs: Result[], o: Outcome) => rs.filter((r) => r.outcome === o).length;
  console.log(`\n${MODE_TEXT[as]}`);
  if (yesOnes.length)
    console.log(
      `  真是同一个的 ${yesOnes.length} 组：合过去 ${n(yesOnes, 'joined')}，提示 ${n(yesOnes, 'maybe')}，没认出来 ${n(yesOnes, 'apart')}，合错了单 ${n(yesOnes, 'wrong')}`,
    );
  if (noOnes.length)
    console.log(
      `  只是看着像的 ${noOnes.length} 组：单独建单 ${n(noOnes, 'apart')}，多提示一句 ${n(noOnes, 'maybe')}，错合 ${n(noOnes, 'wrong')}`,
    );
  const late = all.filter((r) => !r.said).map((r) => r.x.id);
  if (late.length)
    console.log(`  没等到模型答复 ${late.length} 组，照常建单，不算在上面：${late.join('、')}`);
}
const wan = (n: number) => (n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : String(n));
const usageText = (u: Usage) =>
  `${u.requests} 次请求，输入 ${wan(u.input)} token，输出 ${wan(u.output)} token`;
/** 线上这类短回合平均每次输出一百来个 token，会先想一想的模型多几倍：按 500 估 */
const OUTPUT_PER_CALL = 500;

let failed = false;
try {
  const right = await run('answers');
  summary('answers', right.results);
  for (const r of right.results.filter((r) => !good(r))) {
    failed = true;
    printOne(r);
  }
  const eager = await run('eager');
  summary('eager', eager.results);
  for (const r of eager.results.filter((r) => r.outcome === 'wrong'))
    console.log(`    错合 ${r.x.id} ${r.x.about}${r.evidence}`);
  const guess = { ...right.used, output: right.used.requests * OUTPUT_PER_CALL };
  console.log(`\n真实模型走一遍大约：${usageText(guess)}（${picked.length} 组）`);
  if (errors.length) throw new Error(errors.map(String).join('；'));

  if (real && !failed) {
    if (!yes) console.log(`要花钱，确认后加 --yes 再跑（${c.CC_LLM_MODEL}）`);
    else {
      console.log(`\n${MODE_TEXT.model}，逐组：`);
      const m = await run('model');
      summary('model', m.results);
      console.log(`  实际用量：${usageText(m.used)}`);
    }
  }
  if (others) console.log(`\n和比较无关的 ${others} 次请求没有放行`);
} finally {
  await worker.stop(2000);
  await notes.close();
  await server.close();
  await workerDb.close();
  await db.close();
  await su.end();
  await t.drop();
  relay.closeAllConnections();
  relay.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
if (failed) stop('链路不对：假模型照着答案答，结果和答案对不上');
