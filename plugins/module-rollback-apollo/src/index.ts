// 紧急回滚 (docs/06 §7.4 item 4, §13.6 item 6; M2c-1): an optional plugin. It offers what a person does
// — look at what was released, see what going back would change, confirm with the environment's code —
// and leaves the rest to the core's Host API: the provider is the workspace's release connector, the
// account is the person's own, the release queue is the core's. It reads nothing else. Its page is its
// own interface (MCP Apps, 06 §12.2 「两种渲染」): src/ui, built into one file by `pnpm build`.
import fs from 'node:fs/promises';
import type {
  HostAccess,
  McpToolResult,
  McpUiResourceContent,
  PluginCall,
  PluginResourceRequest,
  RollbackHistory,
  RollbackPreview,
  RollbackRead,
  RollbackRow,
  RollbackTargetList,
} from '@cloudcraft/core-protocol';
import t from '../i18n/zh-CN.json' with { type: 'json' };

/** an online release executor answers within this (the core refuses at once when none is online) */
const WAIT_MS = 40_000;
const POLL_MS = 500;
const PAGE = 'ui://module-rollback-apollo/rollback';
const PAGE_FILE = new URL('../dist/rollback.html', import.meta.url);
/** the standard's type of an interface (core-protocol MCP_APP_MIME; a plugin imports only its types) */
const MCP_APP_MIME = 'text/html;profile=mcp-app';

type Args = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);

/** What a refused Host API call said, with its code in front so a page can act on it. */
class Refused extends Error {}

async function api<T>(host: HostAccess, method: string, path: string, body?: unknown): Promise<T> {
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

const answer = (text: string, data: object): McpToolResult => ({
  content: [{ type: 'text', text }],
  structuredContent: data as Record<string, unknown>,
});

async function read(host: HostAccess, a: Args): Promise<RollbackRead> {
  const { id } = await api<{ id: string }>(host, 'POST', '/reads', {
    repo_id: a.repo_id,
    environment_id: a.environment_id ?? a.env_id,
    ...(str(a.target_revision) ? { target_revision: a.target_revision } : {}),
  });
  for (const end = Date.now() + WAIT_MS; Date.now() < end;) {
    const r = await api<RollbackRead>(host, 'GET', `/reads/${id}`);
    if (r.state === 'done') return r;
    if (r.state === 'failed') throw new Refused(r.error ?? 'failed');
    await new Promise((ok) => setTimeout(ok, POLL_MS));
  }
  throw new Refused(t.no_answer);
}

function historyAnswer(h: RollbackHistory) {
  const lines = h.items.map(
    (e) =>
      `${e.revision}  ${e.version ?? t.unknown_version}  ${e.at}  ${e.by}${e.active ? t.mark_active : e.verified ? t.mark_verified : t.mark_unverified}${e.withdrawn ? t.mark_withdrawn : ''}`,
  );
  return answer(h.empty_reason ? t.empty[h.empty_reason] : lines.join('\n'), h);
}

function previewAnswer(id: string, p: RollbackPreview) {
  const changed = p.rows.filter((r) => r.kind !== 'same');
  return answer(
    [
      `${p.live.version ?? p.live.revision} → ${p.target.version ?? p.target.revision}`,
      ...changed.map(
        (r) => `${t.kind[r.kind]}  ${r.key}: ${r.now ?? t.absent} → ${r.target ?? t.absent}`,
      ),
      changed.length ? `${t.preview_id} ${id}` : t.no_change,
    ].join('\n'),
    { preview_id: id, ...p },
  );
}

function rowAnswer(r: RollbackRow) {
  const text = [
    t.status[r.status],
    ...(r.status === 'done'
      ? [t.readback[r.verification.readback], t.business[r.verification.business]]
      : []),
    ...(r.method === 'republish' ? [t.republished] : []),
    ...(r.failure === 'live_changed' ? [t.live_changed] : []),
    ...(r.error ? [r.error] : []),
    ...(r.paused_releases.length ? [`${t.paused} ${r.paused_releases.join(', ')}`] : []),
  ].join(' · ');
  return answer(text, r);
}

async function run(call: PluginCall, host: HostAccess): Promise<McpToolResult> {
  const a = call.arguments as Args;
  switch (call.tool) {
    case 'targets': {
      const r = await api<RollbackTargetList>(host, 'GET', '/targets');
      return answer(
        r.items
          .map(
            (x) => `${x.repo_path} · ${x.environment_name}${x.account_ready ? '' : t.need_account}`,
          )
          .join('\n') || t.no_targets,
        r,
      );
    }
    case 'history':
      return historyAnswer((await read(host, { ...a, target_revision: undefined })).history!);
    case 'preview': {
      const r = await read(host, a);
      return previewAnswer(r.id, r.preview!);
    }
    case 'records': {
      const q = new URLSearchParams(
        ['environment_id', 'repo_id'].flatMap((k) => (str(a[k]) ? [[k, str(a[k])!]] : [])),
      );
      const r = await api<{ items: RollbackRow[] }>(host, 'GET', `?${q.toString()}`);
      return answer(`${r.items.length} ${t.records}`, r);
    }
    case 'status':
      return rowAnswer(await api<RollbackRow>(host, 'GET', `/${String(a.rollback_id)}`));
    case 'verify':
      return rowAnswer(
        await api<RollbackRow>(host, 'POST', `/${String(a.rollback_id)}/verification`, {
          result: a.result,
          ...(str(a.note) ? { note: a.note } : {}),
        }),
      );
    case 'cancel':
      return rowAnswer(await api<RollbackRow>(host, 'POST', `/${String(a.rollback_id)}/cancel`));
    default: {
      // `craft rollback`, one thing at a time: the versions, what one would change, going back to it
      if (!str(a.preview_id)) {
        const r = await read(host, a);
        return r.preview ? previewAnswer(r.id, r.preview) : historyAnswer(r.history!);
      }
      return rowAnswer(
        await api<RollbackRow>(host, 'POST', '', {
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

/** 红色倒转时钟 (01 §3.2) */
const ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44"><defs><linearGradient id="g" x1=".33" y1="0" x2=".67" y2="1"><stop offset="0" stop-color="#ff8a7a"/><stop offset=".55" stop-color="#ff453a"/><stop offset="1" stop-color="#e0281e"/></linearGradient></defs><rect width="44" height="44" fill="url(#g)"/><g transform="translate(10 10)" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.8 4.8v4.4h4.4"/><path d="M4.2 9.2A8.3 8.3 0 1 1 3.9 13.6"/><path d="M12 8v4.2l2.7 1.7"/></g></svg>';

const id = { type: 'string', format: 'uuid' };
const place = { repo_id: id, environment_id: id };
const obj = (properties: object, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
});

export default {
  async onCall(call: PluginCall, host: HostAccess): Promise<McpToolResult> {
    try {
      return await run(call, host);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { content: [{ type: 'text', text: e.message }], isError: true };
    }
  },
  async onResource(req: PluginResourceRequest): Promise<McpUiResourceContent> {
    if (req.uri !== PAGE) throw new Error(`no interface ${req.uri}`);
    const html = await fs.readFile(PAGE_FILE, 'utf8').catch(() => {
      throw new Error('the page is not built: run pnpm build in plugins/module-rollback-apollo');
    });
    return { uri: PAGE, mimeType: MCP_APP_MIME, text: html };
  },
  manifest: {
    id: 'module-rollback-apollo',
    name: t.manifest.name,
    version: '1.2.0',
    permissions: [
      { action: 'view', name: t.manifest.perm_view },
      { action: 'run', name: t.manifest.perm_run, risk_level: 'high' },
    ],
    host_scopes: ['releases:read', 'releases.rollback'],
    icon: ICON,
    notify_kinds: [{ key: 'result', name: t.manifest.notify_result, hint: t.manifest.notify_hint }],
    contributes: {
      views: [{ id: 'rollback', slot: 'dock.items', required_permission: 'view', ui: PAGE }],
      capabilities: [
        {
          name: 'targets',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: t.manifest.targets,
        },
        {
          name: 'history',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: t.manifest.history,
          input_schema: obj(place, ['repo_id', 'environment_id']),
        },
        {
          name: 'preview',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: t.manifest.preview,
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
          title: t.manifest.records,
          input_schema: obj(place),
        },
        {
          name: 'status',
          kind: 'tool',
          read_only: true,
          required_permission: 'view',
          title: t.manifest.status,
          input_schema: obj({ rollback_id: id }, ['rollback_id']),
        },
        {
          name: 'rollback',
          kind: 'command',
          required_permission: 'run',
          title: t.manifest.rollback,
          description: t.manifest.rollback_desc,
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
          title: t.manifest.verify,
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
          title: t.manifest.cancel,
          input_schema: obj({ rollback_id: id }, ['rollback_id']),
        },
      ],
    },
  },
};
