import { describe, expect, it } from 'vitest';
import {
  codeTokens,
  diffBlocks,
  fileSymbols,
  fullLines,
  parsePatch,
  splitRows,
} from './diff-map.ts';

const ctx = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `   line${from + i}`);
const patch = [
  '@@ -1,21 +1,22 @@',
  " import x from 'x';",
  ...ctx(8, 2),
  ' export function Picker() {',
  ...ctx(4, 11),
  '-  old();',
  '+  fresh();',
  '+  more();',
  ...ctx(5, 16),
  ' }',
  '\\ No newline at end of file',
  '',
].join('\n');

describe('代码改动的行', () => {
  it('两边行号各自连续，末尾没有换行的说明不算一行', () => {
    const [h] = parsePatch(patch);
    expect(h!.lines.at(-1)).toEqual({ kind: 'ctx', old: 21, new: 22, text: '}' });
    expect(h!.lines.filter((l) => l.kind !== 'ctx').map((l) => [l.kind, l.old, l.new])).toEqual([
      ['del', 15, null],
      ['add', null, 15],
      ['add', null, 16],
    ]);
  });

  it('改动前后各留 3 行，其余收起，可展开的就是文件里的原行', () => {
    const bs = diffBlocks({ patch, full: true });
    expect(bs.map((b) => [b.kind, b.lines.length])).toEqual([
      ['fold', 11],
      ['lines', 9],
      ['fold', 3],
    ]);
    expect(bs[0]!.header).toBe('@@ −12,7 +12,8 @@ export function Picker() {');
    expect(bs[2]!.header).toBe('');
    expect(bs.reduce((n, b) => n + b.lines.length, 0)).toBe(
      fullLines({ patch, full: true })!.length,
    );
  });

  it('快照里只有片段时，收起处没有行可展开，也不冒充完整文件', () => {
    const bs = diffBlocks({
      patch: '@@ -5 +5 @@ fn a()\n-x\n+y\n@@ -90,2 +90,1 @@\n-z\n q\n',
      full: false,
    });
    expect(bs.map((b) => [b.kind, b.lines.length, b.header])).toEqual([
      ['fold', 0, '@@ −5 +5 @@ fn a()'],
      ['lines', 2, ''],
      ['fold', 0, '@@ −90,2 +90,1 @@'],
      ['lines', 2, ''],
    ]);
    expect(fullLines({ patch: '@@ -1 +1 @@\n-x\n+y\n', full: false })).toBeNull();
    expect(diffBlocks({ patch: null, full: false })).toEqual([]);
  });

  it('并排时同一处的删与增对齐，多出来的一边留空', () => {
    const rows = splitRows(parsePatch('@@ -1,3 +1,3 @@\n a\n-b\n-c\n+d\n e\n+f\n')[0]!.lines);
    expect(rows.map(([l, r]) => [l?.text ?? null, r?.text ?? null])).toEqual([
      ['a', 'a'],
      ['b', 'd'],
      ['c', null],
      ['e', 'e'],
      [null, 'f'],
    ]);
  });

  it('修复后文件的顶层声明带起止行和新增行数', () => {
    expect(fileSymbols(fullLines({ patch, full: true })!)).toEqual([
      { name: null, from: 1, to: 9, added: 0 },
      { name: 'Picker', from: 10, to: 22, added: 2 },
    ]);
  });

  it('着色后拼回来就是原文；不认识的文件不着色', () => {
    const s = "  const a = call('x // y', 42); // 说明";
    const tokens = codeTokens('src/a.tsx', s);
    expect(tokens.map((x) => x.text).join('')).toBe(s);
    expect(tokens.filter((x) => x.cls).map((x) => [x.cls, x.text])).toEqual([
      ['kw', 'const'],
      ['fn', 'call'],
      ['str', "'x // y'"],
      ['nu', '42'],
      ['cm', '// 说明'],
    ]);
    expect(codeTokens('a.md', s)).toEqual([{ text: s }]);
  });
});
