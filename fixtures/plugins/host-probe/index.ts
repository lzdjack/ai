// Host API 的测试插件（docs/07 §9.2 M2b-2）：只给测试用，不进市场，也不在默认的 CC_MODULE_PLUGINS 里。
// 收到审核通过就读工单和改动，往对话插卡、打徽章、发通知、存自己的数据。
interface Event {
  id: string;
  topic: string;
  ticket_id: string;
  ticket_no: string;
  repos: { repo: string; commit_sha: string }[];
}

async function onEvent(event: Event, host: { url: string; token: string }) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(host.url + path, {
      method,
      headers: {
        authorization: `Bearer ${host.token}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const must = async (method: string, path: string, body?: unknown) => {
    const r = await call(method, path, body);
    if (r.status !== 200) throw new Error(`${method} ${path}: ${r.status} ${String(r.body.code)}`);
    return r.body;
  };
  const ticket = `/tickets/${event.ticket_id}`;
  if (event.topic === 'ticket.code_approved') {
    const t = await must('GET', ticket);
    const diff = await must('GET', `${ticket}/diff`);
    await must('PUT', `${ticket}/cards`, {
      key: 'scan',
      title: `检查 ${String(t.no)}`,
      body: `${event.repos[0]?.repo} ${(diff.items as unknown[]).length}`,
      link: 'https://example.test/scan',
    });
    await must('PUT', `${ticket}/badge`, { badge: { text: '检查通过', tone: 'success' } });
    await must('POST', '/notify', {
      kind: 'scan',
      key: event.id,
      ticket_id: event.ticket_id,
      title: `${event.ticket_no} 检查通过`,
    });
  }
  await must('PUT', '/storage', {
    entity_type: 'event',
    key: event.topic,
    ticket_id: event.ticket_id,
    // 线程里看不到服务进程的环境变量
    data: { event, env: Object.keys(process.env).filter((k) => k.startsWith('CC_')) },
  });
}

export default {
  manifest: {
    id: 'host-probe',
    name: '探针插件',
    version: '1.0.0',
    permissions: [{ action: 'records:view', name: '查看记录' }],
    host_scopes: [
      'tickets:read',
      'git:read_diff',
      'projects:read',
      'members:read',
      'tickets.postCard',
      'tickets.triggerRework',
      'tickets.setBadge',
      'notify.send',
      'storage.put',
      'storage.get',
      'storage.query',
    ],
    notify_kinds: [{ key: 'scan', name: '检查结果', hint: '每次检查完' }],
    contributes: {
      capabilities: [
        { name: 'ticket.code_approved', kind: 'event' },
        { name: 'test.passed', kind: 'event' },
        { name: 'ticket.reworked', kind: 'event' },
      ],
    },
  },
  onEvent,
};
