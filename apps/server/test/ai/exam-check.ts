// pnpm exam:check：给 AI 看的说明改了，成绩单跟着更新了没有（docs/10 §11.5）。pnpm verify 和 GitHub 上都跑；不联网，不要库。
import { KINDS, paperProblems, QUESTIONS } from './exam-paper.ts';
import { checkReport, readReport, textsNow } from './exam-report.ts';
import { shownOnly } from './exam-tools.ts';

const { wrong, note } = checkReport(readReport(), textsNow(shownOnly()));
const all = [...paperProblems(), ...wrong];
if (all.length) {
  for (const w of all) console.error(`✗ ${w}`);
  console.error(
    '重考：pnpm exam --model（先报要花多少，加 --yes 才跑），考完把 exam-report.json 一起提交',
  );
  process.exit(1);
}
console.log(`${QUESTIONS.length} 道题，${Object.keys(KINDS).length} 类；${note}`);
