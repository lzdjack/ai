// 补译与校验（06 §9.2）：只译新增和改过的；参数、中文残留、过期都拦得住。
import { describe, expect, it } from 'vitest';
import { argsOf, check, fakeEnglish, fingerprint, pending, problemOf } from './lib.ts';

describe('i18n 补译', () => {
  const zh = { a: '共 {n} 条', b: '{count, plural, other {# 个文件}}', c: '保存' };
  it('只译新增和中文改过的', () => {
    const en = { a: '{n} in all', c: 'Save' };
    const source = { a: fingerprint('共 {n} 项'), c: fingerprint('保存') };
    expect(pending(zh, en, source)).toEqual(['a', 'b']);
  });
  it('参数要一致，不能留中文，ICU 要能解析', () => {
    expect(argsOf(zh.b)).toEqual(['count']);
    expect(problemOf(zh.a, '{m} in all')).toBe('arguments_differ');
    expect(problemOf(zh.c, '保存 now')).toBe('chinese_left');
    expect(problemOf(zh.b, '{count, plural, other {# files}')).toBe('icu_invalid');
    expect(problemOf(zh.b, '{count, plural, other {# files}}')).toBeNull();
  });
  it('整本校验：漏译、多余、过期', () => {
    const en = { a: '{n} in all', c: 'Save', d: 'Gone' };
    const source = { a: fingerprint('旧的'), c: fingerprint('保存') };
    expect(check(zh, en, source).map((x) => `${x.key}:${x.problem}`)).toEqual([
      'a:stale',
      'b:missing',
      'd:extra',
    ]);
  });
  it('假译文保留参数结构', () => {
    expect(problemOf(zh.b, fakeEnglish(zh.b))).toBeNull();
  });
});
