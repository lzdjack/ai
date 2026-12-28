// 服务器日志。让 AI 少看一点，做完能撤回；让它多看一点（打开一份日志、去掉打码），每次都先确认。加和改日志的位置要先
// 试一下能不能读到，不在这里。
import { LogSettings } from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import type { projects } from '../../db/schema/index.ts';
import { tr } from '../../service/i18n.ts';
import {
  deleteLogSource,
  plannedLogSettings,
  saveLogSettings,
  type LogChange,
} from '../../service/log-source-service.ts';
import { defineAction, refusalFrom, type Refusal } from '../define.ts';
import {
  beforeAfter,
  list,
  LOG_SOURCE,
  PROJECT,
  ProjectRef,
  Rev,
  row,
  said,
  undoOf,
} from './targets.ts';

const closed = { additionalProperties: false };
const MANAGE = 'core:projects:manage' as const;
type Project = typeof projects.$inferSelect;
type Plan = Awaited<ReturnType<typeof plannedLogSettings>>;

const Names = (description: string) =>
  Type.Optional(Type.Array(said('日志的名字'), { minItems: 1, maxItems: 20, description }));
const Fields = (description: string) =>
  Type.Optional(
    Type.Array(LogSettings.properties.mask_fields.items, {
      minItems: 1,
      maxItems: 30,
      description,
    }),
  );
/** 页面一次送来整张表 */
const page = {
  mask_fields: Type.Optional(LogSettings.properties.mask_fields),
  enabled: Type.Optional(Type.Record(Type.String(), Type.Boolean())),
  rev: Rev,
};
const viewers = Type.Optional(
  Type.Enum(['managers', 'ticket_viewers'], {
    description:
      '谁能看日志原文：managers 只有项目管理员，ticket_viewers 能看这张单的人；人没说就不写',
  }),
);

const check = (tx: Tx, p: Project, a: LogChange | null, opens: boolean): Promise<Refusal | null> =>
  refusalFrom(async () => (a ? await plannedLogSettings(tx, p, a) : null)).then(async (no) => {
    if (no || !a) return no;
    if (Object.keys(a).every((k) => k === 'project' || k === 'rev'))
      return { status: 400, code: 'action.nothing_said' };
    return !opens && (await plannedLogSettings(tx, p, a)).opens
      ? { status: 409, code: 'log_source.opens' }
      : null;
  });

/** 一样一行，没变的不写 */
function changes(x: Plan) {
  const mask = (fields: string[]) => (fields.length ? list(fields) : tr('ai.card.logs.mask_none'));
  return [
    ...x.switched.map((s) =>
      row('log', tr(s.on ? 'ai.card.logs.on' : 'ai.card.logs.off', { name: s.name })),
    ),
    ...(x.now.mask_fields.join() === x.next.mask_fields.join()
      ? []
      : [row('mask', `${mask(x.now.mask_fields)} → ${mask(x.next.mask_fields)}`)]),
    ...(x.now.raw_viewers === x.next.raw_viewers
      ? []
      : [
          row(
            'raw',
            `${tr(`logs.raw.${x.now.raw_viewers}`)} → ${tr(`logs.raw.${x.next.raw_viewers}`)}`,
          ),
        ]),
  ];
}

const same = {
  page: 'projects',
  permission: MANAGE,
  on: PROJECT,
  ref: 'project' as const,
};
async function save(
  tx: Tx,
  ctx: Parameters<typeof saveLogSettings>[1],
  p: Project,
  a: LogChange & { rev?: number },
) {
  const plan = await plannedLogSettings(tx, p, a);
  await saveLogSettings(tx, ctx, p.id, plan, a.rev);
  return { project: p.name, changed: list(changes(plan).map((x) => x.value)) };
}

export const logSettings = defineAction({
  ...same,
  id: 'settings.logs',
  description: '改服务器日志的设置：不让 AI 再看某份日志、多给几个字段打码、改谁能看日志原文。',
  use_when: '人要让 AI 少看一点日志，或者改谁能看原文。',
  not_for: '让 AI 看一份现在不能看的日志、去掉打码；加、改、删日志的位置。',
  examples: [
    { say: '商城的网关日志别让 AI 看了', args: { project: '商城', off: ['网关日志'] } },
    {
      say: '商城日志里的 orderNo 也打上码',
      args: { project: '商城', mask_more: ['orderNo'] },
    },
    {
      say: '商城的日志原文，能看单的人都可以看',
      args: { project: '商城', raw_viewers: 'ticket_viewers' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      off: Names('不再给 AI 看的日志'),
      mask_more: Fields('还要打码的字段名，用人说的原样'),
      raw_viewers: viewers,
      ...page,
    },
    closed,
  ),
  page_only: ['mask_fields', 'enabled', 'rev'],
  level: 'undoable',
  check: (tx, _userId, p, a) => check(tx, p, a, false),
  run: (tx, ctx, _userId, p, a) => save(tx, ctx, p, a),
  undo: undoOf('projects', 'log_sources'),
  card: async (tx, _userId, p, a) => ({
    text: tr('ai.card.logs', { project: p.name }),
    fields: changes(await plannedLogSettings(tx, p, a)),
  }),
});

export const openLogs = defineAction({
  ...same,
  id: 'settings.open_logs',
  description: '让 AI 看到更多服务器日志：打开一份日志给它看，或者去掉某些字段的打码。',
  use_when: '人说可以让 AI 看某份日志，或者某个字段不用再打码。',
  not_for: '加一份新日志；不让 AI 看日志；密码、令牌、手机号这些一直打码，去不掉。',
  examples: [
    { say: '商城的订单日志可以给 AI 看', args: { project: '商城', on: ['订单日志'] } },
    {
      say: '商城日志里 traceId 不用打码了',
      args: { project: '商城', mask_less: ['traceId'] },
    },
    { say: '让 AI 也能查商城的订单日志', args: { project: '商城', on: ['订单日志'] } },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      on: Names('要给 AI 看的日志'),
      mask_less: Fields('不用再打码的字段名，用人说的原样'),
      raw_viewers: viewers,
      ...page,
    },
    closed,
  ),
  page_only: ['raw_viewers', 'mask_fields', 'enabled', 'rev'],
  level: 'confirm',
  check: (tx, _userId, p, a) => check(tx, p, a, true),
  run: (tx, ctx, _userId, p, a) => save(tx, ctx, p, a),
  card: async (tx, _userId, p, a) => ({
    text: tr('ai.card.open_logs', { project: p.name }),
    fields: changes(await plannedLogSettings(tx, p, a)),
  }),
});

export const deleteLog = defineAction({
  id: 'settings.delete_log',
  page: 'projects',
  description:
    '把一份服务器日志从项目里移掉，AI 不能再查它。服务器上的文件不动，能在「操作记录」里恢复。',
  use_when: '人说某份日志不用了、要移除。',
  not_for: '只是先不让 AI 看；删服务器上的日志文件。',
  examples: [
    { say: '把商城的网关日志删掉', args: { log: '网关日志' } },
    { say: '订单日志那份配置移除吧', args: { log: '订单日志' } },
    { say: '网关日志已经不用了，从商城去掉', args: { log: '网关日志' } },
  ],
  input: Type.Object(
    { log: said('哪份日志；同名的不止一份时，写「项目 · 日志」'), rev: Rev },
    closed,
  ),
  page_only: ['rev'],
  level: 'confirm',
  permission: MANAGE,
  on: LOG_SOURCE,
  ref: 'log',
  check: async () => null,
  async run(tx, ctx, _userId, s, a) {
    const { event_id } = await deleteLogSource(tx, ctx, s.id, a.rev);
    return { project: s.project, log: s.name, event_id };
  },
  card: async (_tx, _userId, s) => ({
    text: tr('ai.card.delete_log', { log: s.name }),
    fields: [
      row('project', s.project),
      ...beforeAfter(
        tr(s.enabled ? 'ai.card.logs.on' : 'ai.card.logs.off', { name: s.name }),
        tr('ai.card.delete_log.after'),
      ),
    ],
  }),
});
