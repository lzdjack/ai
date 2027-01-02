// 提一个问题：说一句哪里不对，找代码、建单、开修由系统接着做（docs/06 §16.20.1）。
import {
  ATTACHMENTS_PER_REQUEST,
  CreateRequest,
  REQUEST_TEXT_MAX,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import { projectOfSession } from '../../repo/ai-session-repo.ts';
import { sameGate } from '../../service/same-judge.ts';
import { createRequestTx, requestable, seenNow } from '../../service/request-service.ts';
import { wantsPlan } from '../../service/plan-words.ts';
import { tr } from '../../service/i18n.ts';
import { noteOpened } from '../../service/opened-item-service.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field } from '../item/ticket.ts';
import { SPACE } from '../space.ts';

const { id, fields } = CreateRequest.properties;

export const newRequest = defineAction({
  id: 'request.new',
  fix: 'remove',
  page: 'tickets',
  at_hand: 'new_ticket',
  description:
    '记下人说的一个问题或者想改的地方。系统自己找代码在哪、建好工单、开始修，不要问人代码在哪、属于哪个项目。回答下面会跟着一张卡，显示后面的进展；只用一句话说正在看，不要多承诺。',
  use_when:
    '人说哪里坏了、少了什么、想改什么，而这件事还没有工单。一次只提一个问题，说了几个就分几次提。',
  not_for: '给已经有的工单补充、打回；回答系统问的「放在哪个项目」；人只是在问怎么用。',
  examples: [
    { say: '补卡页点了提交没反应，帮我修一下', args: { text: '补卡页点了提交没反应' } },
    { say: '导出的报表少了一列部门，加上', args: { text: '导出的报表少了一列部门，加上' } },
  ],
  input: Type.Object(
    {
      text: Type.Optional(
        Type.String({
          maxLength: REQUEST_TEXT_MAX,
          description: '人说的原话，报错文字照抄；只给了图、没说话就不写',
        }),
      ),
      file_ids: Type.Optional(
        Type.Array(Type.String({ format: 'uuid' }), {
          maxItems: ATTACHMENTS_PER_REQUEST,
          uniqueItems: true,
          description: '人给这个问题附的截图、录屏的 file_id',
        }),
      ),
      plan_first: Type.Optional(
        Type.Boolean({ description: '人说了先看计划、先出方案再动手时填 true' }),
      ),
      id,
      fields,
    },
    { additionalProperties: false },
  ),
  page_only: ['id', 'fields'],
  level: 'direct',
  permission: null,
  on: SPACE,
  ref: null,
  check: (tx, userId, _t, a) => refusalFrom(async () => a && requestable(tx, userId, a)),
  repeat: 'safe',
  prepare: (host) => sameGate(host.find?.same, host.proxy),
  async run(tx, ctx, userId, _t, a, { prepared, spoken }) {
    const origin = ctx.clientSource === 'ai' ? 'chat' : 'manual';
    const { plan_first: asked, ...said } = a;
    // 在项目对话里说的就是这个项目的，不用找（docs/10 §17.16 第 5 条）
    const here = spoken && (await projectOfSession(tx, spoken.sessionId));
    const req = here ? { ...said, fields: { ...said.fields, project_id: here } } : said;
    const planFirst = asked === true || wantsPlan(a.text ?? '') || wantsPlan(spoken?.said ?? '');
    const made = await createRequestTx(tx, ctx, userId, req, origin, prepared, planFirst);
    // 在对话里说的，到哪了回那段对话说；页面上点的自己看得到
    if (spoken)
      await noteOpened(
        tx,
        ctx.workspaceId,
        spoken.sessionId,
        { type: 'request', id: made.id },
        { entryId: spoken.entryId },
      );
    return seenNow(made);
  },
  card: (_tx, _userId, _t, a) =>
    Promise.resolve({
      text: tr('action.request.new.title'),
      fields: [
        ...(a.text ? [field('said', a.text)] : []),
        ...(a.file_ids?.length ? [field('files', String(a.file_ids.length))] : []),
        ...(a.plan_first ? [field('plan_first', tr('ai.card.f.plan_first_yes'))] : []),
      ],
    }),
});
