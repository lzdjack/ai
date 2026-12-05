// 回滚接口的测试插件（docs/06 §7.4 第 4 项、§12.3；07 M2c-1、M2u-4）：紧急回滚插件搬到官方集成服务以后，
// 核心这边的回滚接口（Host API `/rollbacks`）由它来试——工具和紧急回滚一样，都只是转给 Host API，答复的
// structuredContent 也一样；被拒时把 Host API 的「代码: 说明」原样回成错误。只给测试用，不进市场。
interface Host {
  url: string;
  token: string;
}
interface Call {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  ticket: { id: string; no: string } | null;
}
type Args = Record<string, unknown>;

const WAIT_MS = 40_000;
const POLL_MS = 100;
const PAGE = 'ui://rollback-probe/rollback';
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

class Refused extends Error {}

async function api<T>(host: Host, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${host.url}/rollbacks${path}`, {
    method,
    headers: {
      authorization: `Bearer ${host.token}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as { code?: string; message?: string };
  if (!res.ok) throw new Refused(`${json.code ?? res.status}: ${json.message ?? 'refused'}`);
  return json as T;
}

const answer = (data: object) => ({
  content: [{ type: 'text', text: 'ok' }],
  structuredContent: data as Record<string, unknown>,
});

interface Read {
  id: string;
  state: string;
  error?: string;
  history?: object;
  preview?: object;
}

async function read(host: Host, a: Args): Promise<Read> {
  const { id } = await api<{ id: string }>(host, 'POST', '/reads', {
    repo_id: a.repo_id,
    environment_id: a.environment_id ?? a.env_id,
    ...(str(a.target_revision) ? { target_revision: a.target_revision } : {}),
  });
  for (const end = Date.now() + WAIT_MS; Date.now() < end; ) {
    const r = await api<Read>(host, 'GET', `/reads/${id}`);
    if (r.state === 'done') return r;
    if (r.state === 'failed') throw new Refused(r.error ?? 'failed');
    await new Promise((ok) => setTimeout(ok, POLL_MS));
  }
  throw new Refused('no answer');
}

async function run(call: Call, host: Host) {
  const a = call.arguments;
  switch (call.tool) {
    case 'targets':
      return answer(await api(host, 'GET', '/targets'));
    case 'history':
      return answer((await read(host, { ...a, target_revision: undefined })).history!);
    case 'preview': {
      const r = await read(host, a);
      return answer({ preview_id: r.id, ...r.preview });
    }
    case 'records': {
      const q = new URLSearchParams(
        ['environment_id', 'repo_id'].flatMap((k) => (str(a[k]) ? [[k, str(a[k])!]] : [])),
      );
      return answer(await api(host, 'GET', `?${q.toString()}`));
    }
    case 'status':
      return answer(await api(host, 'GET', `/${String(a.rollback_id)}`));
    case 'verify':
      return answer(
        await api(host, 'POST', `/${String(a.rollback_id)}/verification`, {
          result: a.result,
          ...(str(a.note) ? { note: a.note } : {}),
        }),
      );
    case 'cancel':
      return answer(await api(host, 'POST', `/${String(a.rollback_id)}/cancel`));
    default: {
      if (!str(a.preview_id)) {
        const r = await read(host, a);
        return answer(r.preview ? { preview_id: r.id, ...r.preview } : r.history!);
      }
      return answer(
        await api(host, 'POST', '', {
          preview_id: a.preview_id,
          reason: str(a.reason) ?? ' ',
          request_key: str(a.request_key) ?? call.id,
          notify_kind: 'result',
          ...(call.ticket ? { ticket_id: call.ticket.id } : {}),
        }),
      );
    }
  }
}

const id = { type: 'string', format: 'uuid' };
const place = { repo_id: id, environment_id: id };
const obj = (properties: object, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});

export default {
  manifest: {
    id: 'rollback-probe',
    name: '回滚接口测试',
    version: '1.0.0',
    permissions: [
      { action: 'view', name: '查看' },
      { action: 'run', name: '回滚', risk_level: 'high' },
    ],
    host_scopes: ['releases:read', 'releases.rollback'],
    notify_kinds: [{ key: 'result', name: '回滚结果', hint: '回滚做完或失败时' }],
    contributes: {
      views: [{ id: 'rollback', slot: 'dock.items', required_permission: 'view', ui: PAGE }],
      capabilities: [
        { name: 'targets', kind: 'tool', read_only: true, required_permission: 'view', title: '能回滚的环境' },
        {
          name: 'history',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: '发布历史',
          input_schema: obj(place, ['repo_id', 'environment_id']),
        },
        {
          name: 'preview',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: '回滚预览',
          input_schema: obj({ ...place, target_revision: { type: 'string' } }, [
            'repo_id',
            'environment_id',
            'target_revision',
          ]),
        },
        {
          name: 'records',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: '回滚记录',
          input_schema: obj(place),
        },
        {
          name: 'status',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: '回滚进度',
          input_schema: obj({ rollback_id: id }, ['rollback_id']),
        },
        {
          name: 'rollback',
          kind: 'command',
          required_permission: 'run',
          title: '回滚',
          description: '回到选中的版本',
          input_schema: obj({
            ...place,
            target_revision: { type: 'string' },
            preview_id: id,
            env_code: { type: 'string' },
            reason: { type: 'string', maxLength: 1000 },
            request_key: { type: 'string', minLength: 8, maxLength: 100 },
          }),
          craft: ['rollback'],
        },
        {
          name: 'verify',
          kind: 'command',
          required_permission: 'run',
          title: '业务验证',
          input_schema: obj(
            {
              rollback_id: id,
              result: { type: 'string', enum: ['passed', 'failed'] },
              note: { type: 'string' },
            },
            ['rollback_id', 'result'],
          ),
        },
        {
          name: 'cancel',
          kind: 'command',
          required_permission: 'run',
          title: '取消',
          input_schema: obj({ rollback_id: id }, ['rollback_id']),
        },
      ],
    },
  },
  async onCall(call: Call, host: Host) {
    try {
      return await run(call, host);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { content: [{ type: 'text', text: e.message.slice(0, 2000) }], isError: true };
    }
  },
  onResource(req: { uri: string }) {
    return { uri: req.uri, mimeType: 'text/html;profile=mcp-app', text: '<!doctype html><p>回滚</p>' };
  },
};
