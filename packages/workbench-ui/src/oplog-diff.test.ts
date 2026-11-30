import { describe, expect, it } from 'vitest';
import zh from '../../../i18n/zh-CN.json' with { type: 'json' };
import { diffRows } from './oplog-diff.ts';

const t = ((key: string, v?: Record<string, unknown>) =>
  ((zh as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/g, (_, k) =>
    String(v?.[k] ?? ''),
  )) as never;
const rows = (field: string, restored: unknown, current: unknown, plugin: string | null = null) =>
  diffRows(t, [{ field, restored, current }], { names: { [LIN]: '林某' }, plugin }).map((r) =>
    r.group ? r.label : `${r.changed ? '*' : ' '}${r.label}|${r.restored}|${r.current}`,
  );
const LIN = '1899095b-90a0-4d5b-ac8c-ea605a2f1055';

describe('恢复预览：设置展开成一行一项', () => {
  it('风险规则：改了的、没改的、移除的目录各一行', () => {
    expect(
      rows(
        'risk_rules',
        { l0_max_lines: 30, l0_max_files: 3, high_risk_paths: ['auth', 'pay'] },
        { l0_max_files: 3, l0_max_lines: 80, high_risk_paths: ['pay'] },
      ),
    ).toEqual([
      '风险规则',
      '*自动通过 · 改动行数不超过|30 行|80 行',
      ' 自动通过 · 改动文件不超过|3 个文件|3 个文件',
      '需要重点审核的目录',
      '*auth|有|已移除',
      ' pay|有|有',
    ]);
  });

  it('人写名字，令牌不露值，插件字段用插件自己的叫法，不认识的写「其他设置」', () => {
    expect(
      rows('test_branch_reviewers', { type: 'assignee' }, { type: 'users', users: [LIN] }),
    ).toEqual(['*测试分支审核人|修复人|林某']);
    expect(
      rows(
        'config_json',
        { token: { $secret: LIN }, secret_thing: 1 },
        { token: { $secret: LIN.replace('1', '2') }, secret_thing: 1 },
        'connector-gitlab',
      ),
    ).toEqual(['插件设置', '*访问令牌（Token）|之前填的|现在填的', ' 其他设置|1|1']);
    expect(
      rows('stop_rules', [{ kind: 'files', count: 10 }], [{ kind: 'text', text: '要改数据库' }]),
    ).toEqual(['什么时候停下来找人', '*一次要改超过 10 个文件|有|已移除', '*要改数据库|没有|有']);
  });
});
