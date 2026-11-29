import { maskSecrets } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { changedOnly, lineDiff, readImport, similarity } from './skill-text.ts';

describe('Skills 页的文字处理', () => {
  it('导入时名称取第一个标题、用途取第一段，像账号密码的行换成星号', () => {
    const text =
      '# 表单开发规范\n审批、考勤这类表单页面都按这份来。\n\n## 规则\n1. 表单统一用 TitaForm。\n2. 测试账号 test01 / Passw0rd!\ntoken = abc123';
    expect(readImport(text)).toEqual({
      name: '表单开发规范',
      description: '审批、考勤这类表单页面都按这份来。',
    });
    const m = maskSecrets(text);
    expect(m.lines).toEqual([6, 7]);
    expect(m.text).toContain('测试账号 test01 / ********');
    expect(m.text).toContain('token = ********');
    expect(maskSecrets(m.text).lines).toEqual([]);
  });

  it('两版逐行比较：改掉的行先旧后新，只看改动时留上下文', () => {
    const d = lineDiff('a\nb\nc\nd\ne\nf\ng', 'a\nb\nC\nd\ne\nf\ng\nh');
    expect(d.filter((l) => l.kind !== 'same').map((l) => [l.kind, l.text, l.no])).toEqual([
      ['del', 'c', 3],
      ['add', 'C', 3],
      ['add', 'h', 8],
    ]);
    expect(changedOnly(d, 1).map((l) => l?.text ?? null)).toEqual([
      'b',
      'c',
      'C',
      'd',
      null,
      'g',
      'h',
    ]);
    expect(similarity('优先复用现有表单组件', '优先复用现有表单组件，不新写')).toBeGreaterThan(0.6);
    expect(similarity('接口回归', '页面截图')).toBe(0);
  });
});
