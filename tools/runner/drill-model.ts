// 演练用的假模型（AC6-7a，02「AC6-7 拆成四步」）：说 OpenAI chat completions 协议（流式），经模型代理接进来，
// 和真实模型走同一条路：任务会话照常开电脑、检出仓库、推送、请求检查，只是每一步做什么由这里按题库照本宣科。
// 不看模型自己的判断，只证明链路通：
//   - 盲写验收检查的任务：把题目的隐藏测试写进 <仓库>/src/__acceptance__/、提交推送、交验收检查；
//   - 改代码的任务：打上题目的参考修复、提交推送、请求检查；之前请求过（打回、机审没过退回）就补一个提交再请求；
//   - 自动审查：一律放行；认不出的请求：答一句话收尾。
// 状态不存在这里：每次都从对话里数「最后一条用户消息之后做成了几步」，服务端重启、换进程接着跑都一样。
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { llmProxySocket, type Config } from '@cloudcraft/config';
import type { TaskPageRepro } from '@cloudcraft/core-protocol';
import { startLlmProxy } from '@cloudcraft/llm-proxy';
import { browserReproOf, BUGS_DIR, drillTexts, type Bug } from '../fixtures/lib.ts';

type Msg = {
  role: string;
  content?: string | { type: string; text?: string }[] | null;
  tool_calls?: { function: { name: string } }[];
};
export type Step =
  { tool: string; args: Record<string, unknown> } | { text: string; delayMs?: number };

/**
 * A drill's own script in place of the bank's (ratchet:try): read at every request, so the drill
 * changes it between rounds.
 */
export interface DrillPlay {
  /**
   * What the code task commits instead of the bank's reference fix: a unified diff per repository,
   * applied in every round (also after a send-back), and the repro tests its request for a check names.
   */
  change?: () => { patches: Record<string, string>; repro_tests: string[] };
  /** the second look at deliveries (06 §5.7 item 6): its answer, after delayMs */
  review?: (body: string) => { text: string; delayMs?: number };
  /** what the code task does before it changes anything, in a ticket's first round (logs:try) */
  before?: (x: DrillSubject) => Step[];
}

const textOf = (m: Msg) =>
  typeof m.content === 'string'
    ? m.content
    : (m.content ?? []).map((p) => (p.type === 'text' ? (p.text ?? '') : '')).join('');
const sh = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** 盲写的测试放哪：和隐藏测试同一层，相对引用照样对 */
const acceptancePath = (bug: Bug) => `src/__acceptance__/${bug.id}.test.ts`;

/** 失败时一定会打出来的一句：测试的 describe 名 */
function expectedFailure(bug: Bug, test: string): string {
  return /describe\(\s*['"`]([^'"`]+)['"`]/.exec(test)?.[1] ?? bug.id;
}

/**
 * What the fake model plays for one ticket, found by its title in the conversation: a bug of the bank
 * (bugSubject), or a frozen eval case replayed with the person's final change (eval:cases).
 */
export interface DrillSubject {
  id: string;
  title: string;
  /** the blind task's test, a new file in repo; null: it says no test can check this ticket */
  acceptance: { repo: string; path: string; content: string; expected_failure: string } | null;
  /** what the code task commits: a unified diff per repository */
  patches: [repo: string, diff: string][];
  texts: { root_cause: string; summary: string; verification: string };
  repro_tests: string[];
  /** what request_check says about the page (06 §16.21); not on a page: ignored by the server */
  page: { browser_repro: TaskPageRepro } | { no_browser_repro: string };
}

/** 题目没有页面复现步骤时交的那句 */
export const NO_PAGE = '演练：这道题没有页面上的步骤，只用测试验证';

export function bugSubject(bug: Bug): DrillSubject {
  const test = fs.readFileSync(path.join(BUGS_DIR, bug.verify.unit), 'utf8');
  const browser_repro = browserReproOf(bug);
  return {
    id: bug.id,
    title: bug.title,
    acceptance: {
      repo: bug.runIn,
      path: acceptancePath(bug),
      content: test,
      expected_failure: expectedFailure(bug, test),
    },
    patches: [...bug.patches('fix')].map(([repo, f]) => [repo, fs.readFileSync(f, 'utf8')]),
    texts: drillTexts(bug),
    repro_tests: [],
    page: browser_repro ? { browser_repro } : { no_browser_repro: NO_PAGE },
  };
}

function blindSteps(x: DrillSubject): Step[] {
  const a = x.acceptance;
  if (!a)
    return [
      {
        tool: 'submit_acceptance_check',
        args: { cannot: '演练：这张单没有能先写好的测试' },
      },
      { text: `演练：${x.id} 写不出验收检查。` },
    ];
  const file = `${a.repo}/${a.path}`;
  return [
    { tool: 'computer_write_file', args: { path: file, content: a.content } },
    {
      tool: 'computer_run',
      args: {
        command: `cd ${sh(a.repo)} && git add ${sh(a.path)} && git commit -qm ${sh(`验收检查：${x.title}`)} && git push -q 2>&1`,
        wait_seconds: 120,
      },
    },
    {
      tool: 'submit_acceptance_check',
      args: { tests: [file], expected_failure: a.expected_failure },
    },
    { text: `演练：交了 ${x.id} 的验收检查。` },
  ];
}

function fixSteps(x: DrillSubject, again: boolean, play: DrillPlay): Step[] {
  const own = play.change?.();
  const patches: [string, string][] = own ? Object.entries(own.patches) : x.patches;
  const commit = (msg: string, extra = '') =>
    patches
      .map(
        ([repo]) =>
          `(cd ${sh(repo)}${extra ? ` && ${extra}` : ''} && git add -A && git commit -q --allow-empty -m ${sh(msg)} && git push -q 2>&1)`,
      )
      .join(' && ');
  const texts = x.texts;
  const check: Step = {
    tool: 'request_check',
    args: {
      ...texts,
      repro_tests: own?.repro_tests ?? x.repro_tests,
      claims: [
        { text: texts.root_cause, cites: ['before', 'after', 'reversed'] },
        { text: '演练：原有测试照样通过', cites: ['tests'] },
      ],
      ...x.page,
    },
  };
  // 打回、退回再做：改动已经在分支上，补一个提交说明照意见看过了（剧本里的改动每轮都打）
  if (again && !own)
    return [
      {
        tool: 'computer_run',
        args: { command: commit('演练：按意见再看了一遍'), wait_seconds: 120 },
      },
      check,
      { text: '演练：按意见补了一个提交，请求检查了。' },
    ];
  return [
    ...(again ? [] : (play.before?.(x) ?? [])),
    ...patches.map(([repo, diff]): Step => ({
      tool: 'computer_write_file',
      args: { path: `${repo}/.cc-drill.patch`, content: diff },
    })),
    {
      tool: 'computer_run',
      args: {
        command: commit(`修复：${x.title}`, 'git apply .cc-drill.patch && rm .cc-drill.patch'),
        wait_seconds: 120,
      },
    },
    check,
    { text: `演练：打上了 ${x.id} 的改动，请求检查了。` },
  ];
}

/** 这一次该怎么答 */
export function drillAnswer(
  subjects: DrillSubject[],
  messages: Msg[],
  play: DrillPlay = {},
  body = '',
): Step {
  const system = messages.filter((m) => m.role === 'system' || m.role === 'developer').map(textOf);
  if (system.some((s) => s.startsWith('You check one action')))
    return { text: JSON.stringify({ allow: true, reason: '演练：放行' }) };
  if (system.some((s) => s.startsWith('You review a code change')))
    return play.review?.(body) ?? { text: JSON.stringify({ findings: [] }) };
  const said = messages
    .filter((m) => m.role === 'user')
    .map(textOf)
    .join('\n');
  // 长的题目先比，免得一个题目是另一个的前缀
  const x = [...subjects]
    .sort((a, b) => b.title.length - a.title.length)
    .find((b) => said.includes(b.title));
  if (!x) return { text: '演练：这里没有我能做的。' };
  const last = messages.findLastIndex((m) => m.role === 'user');
  // 这一轮做成了几步：电脑在排队、掉线的那步再做一次；别的没做成就收尾，演练看得出卡在哪
  let done = 0;
  for (const m of messages.slice(last + 1)) {
    if (m.role !== 'tool') continue;
    const t = textOf(m);
    if (/computer\.(busy|offline)/.test(t)) continue;
    if (/(^|\n)Not done|Exit code [1-9]/.test(t))
      return { text: `演练：这一步没做成：${t.slice(-300)}` };
    done++;
  }
  const asked = (name: string) =>
    messages.slice(0, last).some((m) => m.tool_calls?.some((c) => c.function.name === name));
  const blind = said.includes(
    'writes the acceptance tests for the ticket before anyone changes the code',
  );
  const steps = blind ? blindSteps(x) : fixSteps(x, asked('request_check'), play);
  return steps[Math.min(done, steps.length - 1)]!;
}

export interface DrillModel {
  /** 给模型代理的上游地址（openai-completions） */
  baseUrl: string;
  /** 答过几次 */
  calls: () => number;
  close: () => Promise<void>;
}

export async function startDrillModel(
  subjects: DrillSubject[],
  play: DrillPlay = {},
): Promise<DrillModel> {
  let calls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d: Buffer) => (body += d.toString()));
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
        res.writeHead(404).end();
        return;
      }
      calls++;
      const { messages } = JSON.parse(body) as { messages: Msg[] };
      const step = drillAnswer(subjects, messages, play, body);
      const chunk = (delta: object, finish: string | null = null) =>
        JSON.stringify({
          id: `drill-${calls}`,
          object: 'chat.completion.chunk',
          model: 'drill',
          choices: [{ index: 0, delta, finish_reason: finish }],
        });
      const usage = JSON.stringify({
        id: `drill-${calls}`,
        object: 'chat.completion.chunk',
        model: 'drill',
        choices: [],
        usage: {
          prompt_tokens: Math.ceil(body.length / 4),
          completion_tokens: 20,
          total_tokens: Math.ceil(body.length / 4) + 20,
        },
      });
      const events =
        'text' in step
          ? [chunk({ role: 'assistant', content: step.text }), chunk({}, 'stop')]
          : [
              chunk({
                role: 'assistant',
                tool_calls: [
                  {
                    index: 0,
                    id: `call_${calls}`,
                    type: 'function',
                    function: { name: step.tool, arguments: JSON.stringify(step.args) },
                  },
                ],
              }),
              chunk({}, 'tool_calls'),
            ];
      const send = () => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        res.end([...events, usage, '[DONE]'].map((e) => `data: ${e}\n\n`).join(''));
      };
      if ('delayMs' in step && step.delayMs) setTimeout(send, step.delayMs);
      else send();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls: () => calls,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export interface DrillAi {
  /** 模型代理的控制套接字：交给演练的服务端（harness.ts tasks） */
  llmProxySocket: string;
  /** 一句话说 AI 是谁，打在演练开头 */
  label: string;
  close: () => Promise<void>;
}

/**
 * 演练的 AI：模型代理，上游默认是假模型，model 为真时是 .env 里配的真实模型（跑前先问用户）。
 * 代理的控制套接字放在 dir 里，演练自己的服务端用它，和开发环境的代理互不相干。
 */
export async function startDrillAi(
  c: Config,
  o: {
    bugs: Bug[];
    /** what it plays in place of the bugs, read as it changes (eval:cases puts each case in before its ticket) */
    subjects?: DrillSubject[];
    model: boolean;
    dir: string;
    play?: DrillPlay;
  },
): Promise<DrillAi> {
  const drill = o.model
    ? null
    : await startDrillModel(o.subjects ?? o.bugs.map(bugSubject), o.play);
  const llmProxySocket = path.join(o.dir, 'llm-proxy.sock');
  const proxy = await startLlmProxy({
    upstream: drill
      ? { api: 'openai-completions', baseUrl: drill.baseUrl, apiKey: 'drill', model: 'drill' }
      : {
          api: c.CC_LLM_API ?? 'openai-responses',
          baseUrl: c.CC_LLM_BASE_URL ?? '',
          apiKey: c.CC_LLM_API_KEY ?? '',
          model: c.CC_LLM_MODEL ?? '',
        },
    port: 0,
    controlSocket: llmProxySocket,
  });
  return {
    llmProxySocket,
    label: drill
      ? '假模型（交题目的隐藏测试当验收检查、打参考修复，不调模型）'
      : `真实模型 ${proxy.info.model}`,
    close: async () => {
      await proxy.close();
      if (drill) console.log(`  假模型答了 ${drill.calls()} 次`);
      await drill?.close();
    },
  };
}

/**
 * 盲写的验收检查是第几版：「通过」时带上，和人在结果卡上点「通过」一样一起确认（06 §16.20.1 U8）。
 * 演练只认它交了：没交就是盲写任务没走通，演练失败。
 */
export async function acceptanceVersion(
  read: (ticketId: string) => Promise<{ id: string; version: number } | undefined>,
  ticketId: string,
): Promise<number> {
  const a = await read(ticketId);
  if (!a) throw new Error('盲写任务没交验收检查');
  return a.version;
}

/** the dev server's model proxy (pnpm llm-proxy) answers */
export const serverProxyUp = (c: Config) =>
  new Promise<boolean>((resolve) => {
    const req = http.request(
      { socketPath: llmProxySocket(c), path: '/info', timeout: 1000 },
      (res) => {
        res.resume();
        resolve(res.statusCode === 200);
      },
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => req.destroy());
    req.end();
  });

/** The workspace's own model gateway, pointed at a fake model the server reaches at `baseUrl`. */
export async function pointGateway(
  call: (method: string, p: string, body?: unknown) => Promise<Record<string, unknown>>,
  ws: string,
  baseUrl: string,
): Promise<void> {
  const now = await call('GET', `${ws}/ai-settings`);
  await call('PUT', `${ws}/ai-settings/gateway`, {
    rev: now.rev,
    gateway: {
      api: 'openai-completions',
      base_url: baseUrl,
      model: 'drill',
      api_key: 'drill',
    },
  });
}

/**
 * A drill against a running server (pnpm dev: desktop:try, desktop:local, desktop:folders) talks to the
 * fake model through the workspace's own model gateway (设置 → 全局 AI, 06 §2.10 llm_gateway): the
 * server's AI workers are the server's own, only the workspace the drill made points at the fake
 * model. The server opens rounds on its model proxy: the one running, else one started here for the
 * drill (the gateway's key is sealed to that proxy, so it serves the whole drill).
 */
export async function drillGateway(
  c: Config,
  call: (method: string, p: string, body?: unknown) => Promise<Record<string, unknown>>,
  ws: string,
  bugs: Bug[],
  play: DrillPlay = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-drill-proxy-'));
  const proxy = (await serverProxyUp(c))
    ? null
    : await startLlmProxy({
        upstream: null,
        port: 0,
        controlSocket: llmProxySocket(c),
        keyFile: path.join(dir, 'llm-proxy.key'),
      });
  const drill = await startDrillModel(bugs.map(bugSubject), play);
  await pointGateway(call, ws, drill.baseUrl);
  return {
    close: async () => {
      await drill.close();
      await proxy?.close();
      fs.rmSync(dir, { recursive: true, force: true });
      console.log(`  假模型答了 ${drill.calls()} 次`);
    },
  };
}
