// 插件底座的测试插件（docs/07 §9.2 M2b）：只给测试用，不进市场，也不在默认的 CC_MODULE_PLUGINS 里。
// 五个贡献点各声明一项；权限有只读、普通写、高危三种。M2b-3 起它的工具和命令能被调用：
// 按钮、流程里的插件节点、`craft rollback` 都走 onCall。
interface Call {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  source: string;
  project_id: string;
  ticket: { id: string; no: string } | null;
  actor: { user_id: string | null };
}

const text = (t: string) => [{ type: 'text' as const, text: t }];

function onCall(call: Call) {
  const seen = { id: call.id, source: call.source, actor: call.actor.user_id };
  if (call.tool === 'status')
    return {
      content: text(`状态正常 ${call.ticket?.no ?? ''}`.trim()),
      structuredContent: seen,
    };
  if (call.arguments.fail === true) return { content: text('执行失败：目标拒绝'), isError: true };
  if (call.arguments.hang === true) return new Promise(() => {});
  return {
    content: text(`已执行 ${String(call.arguments.env ?? call.arguments.slot ?? '')}`.trim()),
    structuredContent: { ...seen, arguments: call.arguments },
  };
}

export default {
  onCall,
  manifest: {
    id: 'test-plugin',
    name: '测试插件',
    version: '1.0.0',
    permissions: [
      { action: 'records:view', name: '查看记录' },
      { action: 'records:write', name: '写记录' },
      { action: 'deploy', name: '执行高危操作', risk_level: 'high' },
    ],
    host_scopes: ['tickets:read', 'storage.get'],
    contributes: {
      connectors: [{ category: 'notify' }],
      runtimes: [{ id: 'test-runtime' }],
      themes: [{ id: 'test-theme', name: '测试主题' }],
      views: [{ id: 'status', slot: 'ticket.tabs', required_permission: 'records:view' }],
      capabilities: [
        {
          name: 'status',
          kind: 'tool',
          read_only: true,
          title: '查看状态',
          description: '读工单或项目在这个插件里的状态',
        },
        {
          name: 'deploy',
          kind: 'command',
          required_permission: 'deploy',
          title: '执行部署',
          input_schema: { type: 'object', properties: { env: { type: 'string' } } },
          craft: ['rollback'],
        },
        { name: 'ticket.code_approved', kind: 'event' },
      ],
      configuration: { type: 'object', properties: { endpoint: { type: 'string' } } },
    },
  },
};
