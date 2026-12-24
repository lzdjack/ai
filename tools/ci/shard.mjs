// 把全部测试分成几份，GitHub 上几台机器同时跑（docs/07 §3.3）。按耗时分，不按文件个数分。
import fs from 'node:fs';
import path from 'node:path';

/** GitHub 机器上跑得久的文件要几秒；没列的按 DEFAULT 算。不准也不会漏跑，只是几份长短不齐 */
const SECONDS = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'test-seconds.json'), 'utf8'),
);
const DEFAULT = 3;

/**
 * 一个文件就要跑很久的，拆成两份：标题以这些开头的段落单独一份，其余的留在另一份。
 * 每一份都要能单独跑通：靠前面段落留下数据的，和那一段放在同一份
 */
const SPLIT = {
  'apps/server/test/delivery.int.test.ts': { titles: ['回退与条件'], share: 0.45 },
  'apps/server/test/tickets.int.test.ts': {
    titles: ['我来接手', '修单失败自动重跑', '验证棘轮', '独立复核', 'AI 同事查单'],
    share: 0.65,
  },
};

/** 一个文件拆成的几份，每份是传给 vitest 的「文件:行号」 */
export function parts(file, source, titles) {
  const own = [];
  const rest = [];
  const missing = new Set(titles);
  source.split('\n').forEach((line, i) => {
    if (!/^(describe|it|test)\b/.test(line)) return;
    const title = /^(?:describe|it|test)\(\s*['"`](.*)/.exec(line)?.[1];
    if (title === undefined) throw new Error(`${file}:${i + 1} 拆不了：段落要写成 describe('标题'`);
    const hit = titles.find((t) => title.startsWith(t));
    if (hit) missing.delete(hit);
    (hit ? own : rest).push(`${file}:${i + 1}`);
  });
  if (missing.size)
    throw new Error(
      `${file} 里没有「${[...missing].join('」「')}」，改 tools/ci/shard.mjs 的 SPLIT`,
    );
  return [own, rest];
}

/** 第 index 份（从 1 数）要跑的，久的排前面 */
export function shard(files, index, count, read = (f) => fs.readFileSync(f, 'utf8')) {
  const units = files.flatMap((f) => {
    const s = SECONDS[f] ?? DEFAULT;
    const split = SPLIT[f];
    if (!split) return [{ args: [f], s }];
    const [own, rest] = parts(f, read(f), split.titles);
    return [
      { args: own, s: s * split.share },
      { args: rest, s: s * (1 - split.share) },
    ];
  });
  units.sort((a, b) => b.s - a.s || (a.args[0] < b.args[0] ? -1 : 1));
  const shards = Array.from({ length: count }, () => ({ s: 0, args: [] }));
  for (const u of units) {
    const least = shards.reduce((a, b) => (b.s < a.s ? b : a));
    least.s += u.s;
    least.args.push(...u.args);
  }
  return shards[index - 1].args;
}
