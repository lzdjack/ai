import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error 没有类型声明的脚本
import * as sharding from './shard.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');
const { parts, shard } = sharding as {
  parts(file: string, source: string, split: { titles: string[] }[]): string[][];
  shard(files: string[], index: number, count: number, read: (f: string) => string): string[];
};
const files = execFileSync('git', ['ls-files', '*.test.ts', '*.test.tsx'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\n')
  .filter(Boolean);
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8');

describe('测试分份', () => {
  it('每个文件、拆开的文件里每一段，都正好落在一份里', () => {
    const all = Array.from({ length: 12 }, (_, i) => shard(files, i + 1, 12, read)).flat();
    expect(new Set(all).size).toBe(all.length);
    expect([...new Set(all.map((a) => a.replace(/:\d+$/, '')))].sort()).toEqual([...files].sort());
    const split = [...new Set(all.filter((a) => /:\d+$/.test(a)).map((a) => a.split(':')[0]!))];
    expect(split.length).toBeGreaterThan(0);
    for (const f of split) {
      const tops = read(f)
        .split('\n')
        .flatMap((l, i) => (/^(describe|it|test)\b/.test(l) ? [`${f}:${i + 1}`] : []));
      expect(all.filter((a) => a.startsWith(`${f}:`)).sort()).toEqual(tops.sort());
    }
  });

  it('要拆的段落改了名、或写成拆不了的样子，直接报错，不会悄悄漏跑', () => {
    expect(() => parts('a.test.ts', "describe('甲', () => {});", [{ titles: ['乙'] }])).toThrow(
      '乙',
    );
    expect(() => parts('a.test.ts', "describe.each([1])('甲', () => {});", [])).toThrow('拆不了');
  });
});
