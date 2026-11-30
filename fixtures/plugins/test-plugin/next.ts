// 同一个测试插件的下一版：提高 records:write 的风险级别，新增 audit:run，去掉 deploy；访问范围也有增减。
import current from './index.ts';

export default {
  manifest: {
    ...current.manifest,
    version: '1.1.0',
    permissions: [
      { action: 'records:view', name: '查看记录' },
      { action: 'records:write', name: '写记录', risk_level: 'high' },
      { action: 'audit:run', name: '执行检查' },
    ],
    // 去掉 storage.get，新申请 notify.send
    host_scopes: ['tickets:read', 'notify.send'],
    contributes: {
      views: current.manifest.contributes.views,
      capabilities: [{ name: 'audit', kind: 'command', required_permission: 'audit:run' }],
    },
  },
};
