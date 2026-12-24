// 改了哪些文件，决定要跑哪些检查（docs/07 §3.3）。tools/verify.mjs 和 .github/ 共用。
// 命令行：从标准输入读改动的文件名，一行一个，打印 code / mobile / design / sandbox / full / shards；一个都没有时按全都改了算。
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 代码、测试和生成器都不读的文件；要加目录先确认没有测试读它 */
export const DOCS_ONLY = /^(docs|reference|scripts|\.claude)\/|^(index\.html|CLAUDE\.md)$/;
/** 手机端的代码和它生成物的来源（tools/mobile/gen.ts），说明文档不算 */
export const MOBILE =
  /^(apps\/mobile|packages\/core-protocol|packages\/ui-kit\/src\/assets|i18n|tokens|tools\/mobile)\/(?!.*\.md$)|^openapi\.json$/;
/**
 * 界面代码：测试都直接 import 它们，改了只跑 import 到的测试。服务端和执行器不行——测试会另起进程跑它们，
 * 从 import 看不出来，而且一改就牵动大半测试
 */
export const UI_ONLY =
  /^(apps\/(web|desktop|mobile)|packages\/(admin-ui|ui-kit|ui-spec-react|workbench-ui))\/(?!.*package\.json$)/;
/** 设计对照表（scripts/build-all.py --check）要核对的 */
export const DESIGN = /^(docs|reference|scripts|tokens)\//;
/** 会影响 macOS 系统沙箱的：GitHub 的 Mac 机器常常要排队，PR 上只在改到这些时跑，合入 main 后都跑 */
const SANDBOX =
  /^(apps\/bot-executor|packages\/(docker-sandbox|browser-sandbox|egress-net)|infra|tools\/ci|\.github)\/|^apps\/server\/test\/computer|^(pnpm-lock\.yaml|vitest\.config\.ts)$/;
/** 改了检查本身，手机端那份也跑一遍 */
export const CHECKS = /^(\.github|tools\/ci)\/|^tools\/verify\.mjs$/;

/** 全量测试分成几份：一份跑完约半分钟到四十秒，再多就都花在准备环境上了 */
const SHARDS = 11;

// 不用 import.meta.main：GitHub 上这一步用机器自带的 Node，版本旧
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = fs.readFileSync(0, 'utf8').split('\n').filter(Boolean);
  const any = (...res) => !files.length || files.some((f) => res.some((re) => re.test(f)));
  const code = !files.length || !files.every((f) => DOCS_ONLY.test(f));
  // 只改了界面的只跑受影响的测试（tools/verify.mjs），一台机器就够
  const full = !files.length || !files.every((f) => DOCS_ONLY.test(f) || UI_ONLY.test(f));
  const shards = Array.from({ length: full ? SHARDS : 1 }, (_, i) => i + 1);
  console.log(
    [
      `code=${code}`,
      `mobile=${any(MOBILE, CHECKS)}`,
      `design=${any(DESIGN)}`,
      `sandbox=${any(SANDBOX)}`,
      `full=${full}`,
      `shards=${JSON.stringify(shards)}`,
    ].join('\n'),
  );
}
