// 插件底座的测试插件（docs/07 §9.2 M2b）：只给测试用，不进市场，也不在默认的 CC_MODULE_PLUGINS 里。
// 五个贡献点各声明一项；权限有只读、普通写、高危三种。
export default {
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
        { name: 'status', kind: 'tool', read_only: true },
        { name: 'deploy', kind: 'command', required_permission: 'deploy' },
        { name: 'ticket.code_approved', kind: 'event' },
      ],
      configuration: { type: 'object', properties: { endpoint: { type: 'string' } } },
    },
  },
};
