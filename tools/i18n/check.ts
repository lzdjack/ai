// pnpm i18n:check：英文词典和中文词源对得上（06 §9.2 门禁）：不漏译、不过期、参数一致、没有中文残留。
import fs from 'node:fs';
import path from 'node:path';
import { check } from './lib.ts';

const DIR = path.resolve(import.meta.dirname, '../../i18n');
const read = (f: string) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const issues = check(read('zh-CN.json'), read('en-US.json'), read('en-US.source.json'));
if (issues.length) {
  const by = new Map<string, typeof issues>();
  for (const x of issues) by.set(x.problem, [...(by.get(x.problem) ?? []), x]);
  for (const [p, xs] of by)
    console.error(
      `✗ ${p} ${xs.length} 条：${xs
        .slice(0, 8)
        .map((x) => x.key)
        .join('、')}`,
    );
  console.error('改了中文词条要跑 pnpm i18n:sync 补译');
  process.exit(1);
}
console.log('✓ 英文词典齐全');
