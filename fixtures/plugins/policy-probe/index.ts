// 安装策略的测试插件（docs/06 §12.6 第 3 条；07 M2v-3）：只给测试用，不进市场。
// 一个工单标签页、一个只读工具；要填的配置里「服务地址」本空间填、「访问令牌」每人自己填（密文），两项都必填。
// 工具原样回它收到的配置，用来看谁的令牌被带上了。
interface Host {
  settings: Record<string, unknown>;
}

const seen = (host: Host) =>
  `${String(host.settings.base_url ?? '')} · ${String(host.settings.my_token ?? '')}`;

export default {
  manifest: {
    id: 'policy-probe',
    name: '安装策略测试',
    version: '1.0.0',
    permissions: [{ action: 'view', name: '查看' }],
    contributes: {
      views: [{ id: 'card', slot: 'ticket.tabs', title: '策略卡片' }],
      capabilities: [
        { name: 'whoami', kind: 'tool', read_only: true, title: '带的是谁的令牌' },
      ],
      configuration: {
        type: 'object',
        properties: {
          base_url: { type: 'string', title: '服务地址' },
          my_token: { type: 'string', format: 'secret', title: '访问令牌', scope: 'user', purpose: '以本人身份调用' },
          note: { type: 'string', title: '备注' },
        },
        required: ['base_url', 'my_token'],
      },
    },
  },
  onCall(_call: unknown, host: Host) {
    return { content: [{ type: 'text', text: seen(host) }] };
  },
  onView(_view: unknown, host: Host) {
    return { text: seen(host) };
  },
};
