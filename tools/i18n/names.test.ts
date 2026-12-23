// 按键名拼出来的词条（`mk.scope.${scope}` 这类）漏了，界面会直接显示键名，类型检查和词典校验都发现不了。
// 权限名、事件名和通知种类的清单在 core-protocol，这里逐个对词典。
import {
  CORE_PERMISSIONS,
  HOST_EVENTS,
  HOST_SCOPES,
  NOTIFY_KINDS,
  permKey,
} from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import zh from '../../i18n/zh-CN.json' with { type: 'json' };

const missing = (keys: string[]) => keys.filter((k) => !(k in zh));

describe('按清单拼的词条', () => {
  it('插件向云匠要的访问范围和监听的事件都有中文名', () => {
    expect(missing(HOST_SCOPES.map((x) => `mk.scope.${x}`))).toEqual([]);
    expect(missing(HOST_EVENTS.map((x) => `mk.event.${x}`))).toEqual([]);
  });
  it('角色里的核心权限都有名字和一句说明', () => {
    expect(missing(CORE_PERMISSIONS.flatMap((x) => [permKey(x), `${permKey(x)}.sub`]))).toEqual([]);
  });
  // 手机端再拿词典里的这些词条对它自己的对应表（apps/mobile/test/notify_kinds_test.dart）
  it('「什么事通知我」的每一种都有名字和一句说明', () => {
    const keys = NOTIFY_KINDS.flatMap((k) =>
      ['name', 'hint'].map((x) => `notify.kind.${k.key}.${x}`),
    );
    expect(missing(keys)).toEqual([]);
  });
});
