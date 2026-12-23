// 守卫（docs/06 §4.8 第 2、16 条）：产品代码只认「字段名 + 值」，平台的自定义字段编号只出现在插件和模拟平台里。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

it('apps 和 packages 的源码里没有平台的自定义字段编号', () => {
  // 拼出来，免得查到本文件自己
  const id = ['custom', 'field_'].join('');
  const found = spawnSync('git', ['grep', '--untracked', '-lI', id, '--', 'apps', 'packages'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  // git grep：0 是找到了，1 是没找到，其他是没查成
  expect(found.stdout).toBe('');
  expect(found.status).toBe(1);
});
