// 挂住的测试插件（docs/07 §9.2 M2b-2）：收到事件后一直不回。只给测试用。
export default {
  manifest: {
    id: 'hang-plugin',
    name: '挂住的插件',
    version: '1.0.0',
    host_scopes: ['tickets:read'],
    contributes: {
      capabilities: [
        { name: 'ticket.code_approved', kind: 'event' },
        { name: 'ticket.reworked', kind: 'event' },
      ],
    },
  },
  onEvent() {
    return new Promise<never>(() => {});
  },
};
