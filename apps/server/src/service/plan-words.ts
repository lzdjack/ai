// 人是不是说了「先给我看计划」（docs/10 §17.15 第 10 条）。AI 忘了填也要拦得住，所以系统自己认人的原话；宁可多拦：多拦
// 一次只是多看一眼计划，漏掉一次就是没看就改了。

const PLAN = /(计划|方案)(?!页|列表|管理|表|详情|单|名|编号|书|报|模块|功能|按钮|里|中|的)/;
/** 直接管着「计划」的否定：「不用看计划」「别出方案」；「不要改代码」管的是别的 */
const NOT =
  /(不用|不要|不必|不需要|无需|无须|别|甭|免|没必要|跳过|不)(再|先|给我|写|看|出|做|列|发|说|拿|什么|任何)*(计划|方案)/;
const SHOW = /[看出给写列说拿做定讲发聊过审]/;
const FIRST = /先|之前|以前/;
const THEN = /(再|才|然后).{0,12}(动手|做|改|写|开始|修|开工|动)/;
const ENGLISH =
  /\b(plan first|(show|give|write|send|see|review|approve)\b[^.?!\n]{0,40}\bplan\b[^.?!\n]{0,40}\b(first|before)|(first|before)\b[^.?!\n]{0,60}\b(show|give|write|send|see|review|approve)\b[^.?!\n]{0,20}\bplan)\b/i;
const ENGLISH_NOT = /\b(no|not|don't|without|skip|needn't)\b[^.?!\n]{0,30}\bplan\b/i;

export function wantsPlan(text: string): boolean {
  if (ENGLISH.test(text) && !ENGLISH_NOT.test(text)) return true;
  const clauses = text
    .split(/[，。；！？,;!?\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  return clauses.some((c, i) => {
    if (!PLAN.test(c) || NOT.test(c) || !SHOW.test(c)) return false;
    const around = [clauses[i - 1] ?? '', c].join(' ');
    return FIRST.test(around) || THEN.test([c, clauses[i + 1] ?? ''].join(' '));
  });
}
