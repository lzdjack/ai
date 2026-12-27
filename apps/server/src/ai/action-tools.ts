// 操作清单里放在手边的那几个（docs/10 §3.2 第 3 条）直接给 AI 当工具用：说明、参数、要不要确认、怎么做都来自登记的那一份，
// 这里不另写。执行走 runAction，和人在页面上点按钮是同一处。
import { Type, type TObject } from 'typebox';
import { promptOf, type Action } from '../actions/define.ts';
import { ACTIONS } from '../actions/index.ts';
import { runAction } from '../actions/run.ts';
import { ownerOf, refusing, type WorkToolDeps } from './as-owner.ts';
import { defineAiTool, type AiTool, type AiToolCall } from './tools.ts';

/** 以本人身份做一个登记过的操作；记下是照哪句话做的、谁点的确认 */
export async function doAction(
  d: WorkToolDeps,
  call: AiToolCall,
  a: Action,
  args: Record<string, unknown>,
) {
  const s = call.source;
  const { result } = await runAction(d.db, ownerOf(call), a, args, {
    key: call.idempotencyKey,
    clientSource: 'ai',
    ...(s?.said ? { said: { sessionId: call.sessionId, ...s.said } } : {}),
    ...(s?.confirmed ? { confirmed: s.confirmed } : {}),
  });
  return { text: `Done: ${a.id} ${JSON.stringify(result)}` };
}

const parametersOf = (a: Action): TObject =>
  Type.Object(
    Object.fromEntries(
      Object.entries(a.input.properties).filter(([k]) => !a.page_only?.includes(k)),
    ),
    { additionalProperties: false },
  );

const toolOf = (d: WorkToolDeps, a: Action, name: string) =>
  defineAiTool({
    name,
    version: '1',
    description: promptOf(a),
    parameters: parametersOf(a),
    notInTasks: true,
    needsSource: true,
    // 重跑带着同一个编号，已经做过的得到上次的结果；动到外面又只能做一次的，断了不自动再来
    effect: a.repeat === 'once' ? 'irreversible' : 'idempotent',
    // 人这回合说过就直接做，没说过的先问（§16.20.1 U4）；要确认的每次都问
    classify: () => ({
      tier: 'workspace',
      ...(a.level === 'confirm' ? { ask: true } : { asked: true }),
    }),
    describe: (args) => a.card(args).text,
    fields: (args) => a.card(args).fields,
    run: (args, call) => refusing(() => doAction(d, call, a, args)),
  });

export const actionTools = (d: WorkToolDeps): AiTool[] =>
  ACTIONS.flatMap((a) => (a.at_hand ? [toolOf(d, a, a.at_hand)] : []));
