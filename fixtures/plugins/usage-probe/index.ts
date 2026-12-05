// 用量接口的测试插件（docs/06 §12 Host API usage:read；07 M2o-2、M2s-4、M2u-4）：Token 费用插件搬到官方
// 集成服务以后，核心这边的用量接口由它来试。工具 `usage` 原样回 Host API 给的用量；顶栏胶囊列出读到的
// 单号和助手用量的条数，用来看凭据能读到哪些项目。算钱的事在官方集成仓库里测。只给测试用，不进市场。
interface Host {
  url: string;
  token: string;
}
interface Usage {
  runs: { ticket_no: string; input: number }[];
  assistant: { input: number }[];
}

async function usage(host: Host): Promise<Usage> {
  const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const res = await fetch(`${host.url}/usage?${new URLSearchParams({ since, tz: 'UTC' })}`, {
    headers: { authorization: `Bearer ${host.token}` },
  });
  const json = (await res.json()) as Usage & { code?: string };
  if (!res.ok) throw new Error(`${json.code ?? res.status}`);
  return json;
}

const seen = (u: Usage) =>
  `${[...new Set(u.runs.map((r) => r.ticket_no))].sort().join(',')} · 助手 ${u.assistant.length}`;

export default {
  manifest: {
    id: 'usage-probe',
    name: '用量接口测试',
    version: '1.0.0',
    permissions: [{ action: 'view', name: '查看用量' }],
    host_scopes: ['usage:read'],
    contributes: {
      views: [{ id: 'today', slot: 'topbar.widgets', required_permission: 'view', glyph: 'chart' }],
      capabilities: [
        { name: 'usage', kind: 'tool', read_only: true, required_permission: 'view', title: '用量' },
      ],
    },
  },
  async onCall(_call: unknown, host: Host) {
    const u = await usage(host);
    return { content: [{ type: 'text', text: seen(u) }], structuredContent: u };
  },
  async onView(_view: unknown, host: Host) {
    return { text: seen(await usage(host)) };
  },
};
