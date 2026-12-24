// 把全部测试分成几份，GitHub 上几台机器同时跑（docs/07 §3.3）。按耗时分，不按文件个数分。
import fs from 'node:fs';
import path from 'node:path';

/** GitHub 机器上跑得久的文件要几秒；没列的按 DEFAULT 算。不准也不会漏跑，只是几份长短不齐 */
const SECONDS = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, 'test-seconds.json'), 'utf8'),
);
const DEFAULT = 2;

/** 这个文件大约跑几秒；vitest.config.ts 按它排，久的先跑，免得最后只剩它一个在跑 */
export const seconds = (file) => SECONDS[file] ?? DEFAULT;

/**
 * 一个文件就要跑很久的，拆成几份：每项是一份，标题以这些开头的段落归它，share 是占整个文件的时间；没列到的段落
 * 自成一份。每一份都要能单独跑通：靠前面段落留下数据的，和那一段放在同一份
 */
const SPLIT = {
  'apps/server/test/ai/chaos.int.test.ts': [
    { titles: ['故障点第 1 份'], share: 0.23 },
    { titles: ['故障点第 2 份'], share: 0.17 },
    { titles: ['故障点第 3 份'], share: 0.31 },
    { titles: ['故障点第 4 份'], share: 0.22 },
  ],
  'apps/server/test/delivery.int.test.ts': [
    { titles: ['回退与条件'], share: 0.33 },
    { titles: ['紧急回滚'], share: 0.26 },
  ],
  'apps/server/test/tickets.int.test.ts': [
    { titles: ['我来接手'], share: 0.25 },
    { titles: ['修单失败自动重跑', '验证棘轮', '独立复核', 'AI 同事查单'], share: 0.45 },
  ],
  'apps/server/test/ai/unattended.int.test.ts': [{ titles: ['断了自己接着做'], share: 0.42 }],
};

/**
 * 要沙箱镜像（infra/sandbox，约 2 GB）的，集中在前 IMAGE_SHARDS 份：只有这几台机器装它
 * （.github/actions/setup 的 sandbox-image），别处要用就得现场构建约 50 秒
 */
const IMAGE = new Set([
  'apps/bot-executor/test/page-recording.test.ts',
  'apps/bot-executor/test/plugin-sandbox.test.ts',
  'apps/server/test/runner-computer.int.test.ts',
  'apps/server/test/runner-install.int.test.ts',
  'apps/server/test/server-computer-docker.int.test.ts',
]);
export const IMAGE_SHARDS = 1;
/** 装镜像比别的机器多花的时间，抵掉一些测试（按几个进程同时跑算） */
const IMAGE_SECONDS = 40;

/** 一个文件拆成的几份，每份是传给 vitest 的「文件:行号」，最后一份是没列到的段落 */
export function parts(file, source, split) {
  const out = [...split.map(() => []), []];
  const missing = new Set(split.flatMap((p) => p.titles));
  source.split('\n').forEach((line, i, lines) => {
    if (!/^(describe|it|test)\b/.test(line)) return;
    // 标题可能换到下一行
    const title = /^(?:describe|it|test)\(\s*['"`](.*)/.exec(`${line}${lines[i + 1] ?? ''}`)?.[1];
    if (title === undefined) throw new Error(`${file}:${i + 1} 拆不了：段落要写成 describe('标题'`);
    const at = split.findIndex((p) =>
      p.titles.some((t) => title.startsWith(t) && (missing.delete(t), true)),
    );
    out.at(at).push(`${file}:${i + 1}`);
  });
  if (missing.size)
    throw new Error(
      `${file} 里没有「${[...missing].join('」「')}」，改 tools/ci/shard.mjs 的 SPLIT`,
    );
  return out;
}

/** 第 index 份（从 1 数）要跑的，久的排前面 */
export function shard(files, index, count, read = (f) => fs.readFileSync(f, 'utf8')) {
  const units = files.flatMap((f) => {
    const s = seconds(f);
    const split = SPLIT[f];
    if (!split) return [{ args: [f], s, image: IMAGE.has(f) }];
    const rest = 1 - split.reduce((a, p) => a + p.share, 0);
    return parts(f, read(f), split).map((args, i) => ({ args, s: s * (split[i]?.share ?? rest) }));
  });
  // 要镜像的先放，其余的再往各份里补
  units.sort((a, b) => !!b.image - !!a.image || b.s - a.s || (a.args[0] < b.args[0] ? -1 : 1));
  const shards = Array.from({ length: count }, (_, i) => ({
    s: i < IMAGE_SHARDS ? IMAGE_SECONDS : 0,
    args: [],
    files: new Set(),
  }));
  for (const u of units) {
    const file = u.args[0].replace(/:\d+$/, '');
    const open = u.image ? shards.slice(0, IMAGE_SHARDS) : shards;
    // 同一个文件的几段放在一起只能一段接一段跑，等于没拆
    const apart = open.filter((x) => !x.files.has(file));
    const least = (apart.length ? apart : open).reduce((a, b) => (b.s < a.s ? b : a));
    least.s += u.s;
    least.args.push(...u.args);
    least.files.add(file);
  }
  return shards[index - 1].args;
}
