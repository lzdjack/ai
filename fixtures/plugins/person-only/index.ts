// 只能本人亲手用的测试插件（docs/06 §7.4、§12.3 PERSON_SCOPES）：申请了读发布和回滚，像紧急回滚那样，
// 它的工具从不交给流程、事件或 AI。只给测试用，不会真被调用。
export default {
  manifest: {
    id: 'person-only',
    name: '只能本人用的插件',
    version: '1.0.0',
    permissions: [
      { action: 'view', name: '查看' },
      { action: 'run', name: '执行', risk_level: 'high' },
    ],
    host_scopes: ['releases:read', 'releases.rollback'],
    contributes: {
      capabilities: [
        { name: 'history', kind: 'tool', read_only: true, required_permission: 'view', title: '历史' },
        { name: 'rollback', kind: 'command', required_permission: 'run', title: '回滚' },
      ],
    },
  },
};
