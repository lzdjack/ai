// 服务器日志。让 AI 少看一点，做完能撤回；让它多看一点（打开一份日志、去掉打码），每次都先确认。加一份日志、
// 改它的位置，都要先试一下，读得到才存；新加的先不给 AI 看。
import {
  CreateLogSourceRequest,
  LogLocation,
  LogSettings,
  type LogCheck,
} from '@cloudcraft/core-protocol';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import type { projects } from '../../db/schema/index.ts';
import { ApiFailure } from '../../service/errors.ts';
import { inWorkspace } from '../../service/iam-service.ts';
import { tr, type Locale } from '../../service/i18n.ts';
import {
  addLogSource,
  deleteLogSource,
  locationOf,
  logNamed,
  placeSaid,
  placeText,
  plannedLogEdit,
  plannedLogSettings,
  samePlace,
  saveLogSettings,
  saveLogSource,
  type LogChange,
  type SaidPlace,
  type TriedPlace,
} from '../../service/log-source-service.ts';
import { defineAction, refusalFrom, type ActionHost, type Refusal } from '../define.ts';
import {
  beforeAfter,
  changedNames,
  changes as changeRows,
  list,
  LOG_SOURCE,
  PROJECT,
  ProjectRef,
  Rev,
  row,
  said,
  undoOf,
  type Change,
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
  page: 'project_settings',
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
  fix: 'change_back',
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
  fix: 'restore',
  page: 'project_settings',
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

// ---------- 日志在哪里：检查、添加、改 ----------

const Place = {
  runner: Type.Optional(said('日志文件在哪台执行器的电脑上，用人说的名字；和 paths 一起写')),
  paths: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 500 }), {
      minItems: 1,
      maxItems: 10,
      description: '日志文件的完整路径，照人说的原样；* 只能放在文件名里',
    }),
  ),
  service: Type.Optional(said('日志在哪个接好的日志服务里；和 service_log 一起写')),
  service_log: Type.Optional(
    Type.String({ minLength: 1, maxLength: 200, description: '这份日志在那个服务里叫什么' }),
  ),
};
/** 页面送来的位置，和它在页面上试过的凭据 */
const PlaceOnPage = {
  location: Type.Optional(LogLocation),
  checked: Type.Optional(CreateLogSourceRequest.properties.checked),
};
const LogName = { minLength: 1, maxLength: 60 };
const Zone = Type.Optional(
  Type.Union([Type.Null(), Type.String({ maxLength: 60 })], {
    description: '日志里的时间是哪个时区，例如 Asia/Shanghai；人没说就不写',
  }),
);
const zoneOf = (x: string | null | undefined) => (x === undefined ? undefined : x || null);

interface Edit extends SaidPlace {
  name?: string;
  environment?: string;
  timezone?: string | null;
  checked?: string;
}
const editOf = (a: Edit) => ({
  name: a.name,
  environment: a.environment,
  timezone: zoneOf(a.timezone),
});

/** 加和换都要说清楚在哪里 */
async function newPlace(tx: Tx, userId: string, a: Edit) {
  const at = await placeSaid(tx, userId, a);
  if (!at) throw new ApiFailure(400, 'log_source.place_unclear');
  return at;
}

/** 位置先试，读得到才往下走 */
const tryPlace = async (
  host: ActionHost,
  who: { userId: string; ws: string },
  projectId: string,
  a: Edit,
  timezone: string | null,
) => {
  // 页面上要先点「试一下」；说的话没有那一次，做的时候试
  if (a.location && !a.checked) throw new ApiFailure(409, 'log_source.not_checked');
  const location = await inWorkspace(host.db, who.userId, who.ws, (tx) =>
    newPlace(tx, who.userId, a),
  );
  return host.vault.setting(who, 'log_place', {
    project_id: projectId,
    location,
    timezone,
    checked: a.checked,
  });
};

export const checkLog = defineAction({
  ...same,
  id: 'settings.check_log',
  fix: 'none',
  description:
    '试一次，看服务器日志现在读不读得到：项目里已经有的一份，或者还没加的一个位置。什么都不改，也看不到日志里写了什么。',
  use_when: '人问某份日志还读不读得到，或者加之前想先试试一个位置。',
  not_for: '在日志里搜报错；让 AI 能看某份日志；加一份日志。',
  examples: [
    { say: '商城的网关日志现在还读得到吗', args: { project: '商城', log: '网关日志' } },
    { say: '试一下商城的订单日志通不通', args: { project: '商城', log: '订单日志' } },
    {
      say: '商城有份日志在日志平台里，叫 pay，先看看能不能读到',
      args: { project: '商城', service: '日志平台', service_log: 'pay' },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      log: Type.Optional(said('项目里已经有的哪份日志；和下面的位置只写一种')),
      ...Place,
      location: PlaceOnPage.location,
      timezone: Zone,
      locale: Type.Optional(Type.String({ maxLength: 20 })),
    },
    closed,
  ),
  page_only: ['location', 'timezone', 'locale'],
  level: 'direct',
  check: (tx, userId, p, a) =>
    refusalFrom(async () => void (a && (await placeAsked(tx, userId, p.id, a)))),
  repeat: 'safe',
  async prepare(host, who, p, a) {
    const { location, timezone } = await inWorkspace(host.db, who.userId, who.ws, (tx) =>
      placeAsked(tx, who.userId, p.id, a),
    );
    return host.vault.setting(who, 'log', {
      project_id: p.id,
      location,
      timezone: a.timezone || timezone,
      locale: (a.locale ?? 'zh-CN') as Locale,
    });
  },
  /** 日志里写了什么不在结果里：结果会记下来、AI 也看得到；页面从 prepared 里拿 */
  async run(_tx, _ctx, _userId, p, a, { prepared }) {
    const c = prepared as LogCheck;
    const bad = c.paths.filter((x) => x.problem).map((x) => `${x.path} ${x.problem!.message}`);
    return {
      project: p.name,
      log: a.log ?? a.service_log ?? a.location?.remote_source ?? list(c.paths.map((x) => x.path)),
      what: c.ok ? tr('ai.card.check_log.ok') : tr('ai.card.check_log.failed', { why: list(bad) }),
    };
  },
  card: async (tx, userId, p, a) => ({
    text: tr('ai.card.check_log', { project: p.name }),
    fields: [
      row('log', await placeText(tx, userId, (await placeAsked(tx, userId, p.id, a)).location)),
    ],
  }),
});

async function placeAsked(tx: Tx, userId: string, projectId: string, a: Edit & { log?: string }) {
  const at = await placeSaid(tx, userId, a);
  if (!at === !a.log) throw new ApiFailure(400, 'log_source.place_unclear');
  if (at) return { location: at, timezone: null };
  const s = await logNamed(tx, projectId, a.log!);
  return { location: locationOf(s), timezone: s.timezone };
}

export const addLog = defineAction({
  ...same,
  id: 'settings.add_log',
  description:
    '给项目加一份服务器日志：执行器那台电脑上的文件，或者接好的日志服务里的一份。先试一次，读得到才加；加好以后 AI 还不能看，要另外打开。',
  use_when: '人说有一份日志可以接进来，并且说了在哪里。不知道在哪里就先问。',
  not_for: '打开一份已经加好的日志给 AI 看；改日志的位置；接一个新的日志服务（要填令牌）。',
  examples: [
    {
      say: '商城测试环境加一份支付日志，在日志平台里叫 pay',
      args: {
        project: '商城',
        name: '支付日志',
        environment: '测试',
        service: '日志平台',
        service_log: 'pay',
      },
    },
    {
      say: '日志平台里的 search-api 也接到商城测试环境，就叫搜索日志',
      args: {
        project: '商城',
        name: '搜索日志',
        environment: '测试',
        service: '日志平台',
        service_log: 'search-api',
      },
    },
    {
      say: '商城测试环境的短信日志加进来，日志平台里的名字是 sms',
      args: {
        project: '商城',
        name: '短信日志',
        environment: '测试',
        service: '日志平台',
        service_log: 'sms',
      },
    },
  ],
  input: Type.Object(
    {
      project: ProjectRef,
      name: Type.String({ ...LogName, description: '给这份日志起的名字，用人说的' }),
      environment: said('是哪个环境的日志'),
      ...Place,
      timezone: Zone,
      ...PlaceOnPage,
    },
    closed,
  ),
  page_only: ['location', 'checked'],
  level: 'undoable',
  no_rev: 'new',
  check: (tx, userId, _p, a) =>
    refusalFrom(async () => void (a && (await newPlace(tx, userId, a)))),
  repeat: 'safe',
  prepare: (host, who, p, a) => tryPlace(host, who, p.id, a, zoneOf(a.timezone) ?? null),
  async run(tx, ctx, _userId, p, a, { prepared }) {
    const at = prepared as TriedPlace;
    const s = await addLogSource(
      tx,
      ctx,
      p.id,
      { name: a.name, environment: a.environment, timezone: zoneOf(a.timezone) },
      at,
    );
    return { project: p.name, log: s.name };
  },
  undo: undoOf('log_sources'),
  card: async (tx, userId, p, a) => ({
    text: tr('ai.card.add_log', { project: p.name, name: a.name }),
    fields: [
      row('env', a.environment),
      row('log', await placeText(tx, userId, await newPlace(tx, userId, a))),
      row('after', tr('ai.card.add_log.after')),
    ],
  }),
});

const LogRef = said('哪份日志；同名的不止一份时，写「项目 · 日志」');
const Editable = {
  name: Type.Optional(Type.String({ ...LogName, description: '新名字' })),
  environment: Type.Optional(said('换成哪个环境的日志')),
  timezone: Zone,
};
async function edited(tx: Tx, s: Parameters<typeof plannedLogEdit>[1], a: Edit): Promise<Change[]> {
  const { next, environment } = await plannedLogEdit(tx, s, editOf(a));
  const zone = (x: string | null) => x ?? tr('ai.card.empty');
  return (
    [
      [tr('ai.card.f.name'), s.name, next.name],
      [tr('ai.card.f.env'), environment.now, environment.after],
      [tr('ai.card.f.timezone'), zone(s.timezone), zone(next.timezone)],
    ] satisfies Change[]
  ).filter(([, a, b]) => a !== b);
}

export const editLog = defineAction({
  id: 'settings.edit_log',
  page: 'project_settings',
  description: '改一份服务器日志的名字、是哪个环境的、时间按哪个时区读。日志在哪里不变。',
  use_when: '人要给日志改名，或者说环境、时区选错了。',
  not_for: '日志换了位置；让 AI 看或者不看；改打码的字段。',
  examples: [
    { say: '商城的网关日志改名叫入口日志', args: { log: '网关日志', name: '入口日志' } },
    {
      say: '订单日志的时间是按 UTC 记的，改一下',
      args: { log: '订单日志', timezone: 'UTC' },
    },
    { say: '把订单日志的名字换成下单日志', args: { log: '订单日志', name: '下单日志' } },
  ],
  input: Type.Object({ log: LogRef, ...Editable, rev: Rev }, closed),
  page_only: ['rev'],
  level: 'undoable',
  permission: MANAGE,
  on: LOG_SOURCE,
  ref: 'log',
  check: (tx, _userId, s, a) =>
    refusalFrom(async () => {
      if (!a) return;
      if (a.name === undefined && !a.environment && a.timezone === undefined)
        throw new ApiFailure(400, 'action.nothing_said');
      await plannedLogEdit(tx, s, editOf(a));
    }),
  async run(tx, ctx, _userId, s, a) {
    const what = changedNames(await edited(tx, s, a));
    await saveLogSource(tx, ctx, s, editOf(a), null, a.rev);
    return { project: s.project, log: a.name?.trim() ?? s.name, what };
  },
  undo: undoOf('log_sources'),
  card: async (tx, _userId, s, a) => ({
    text: tr('ai.card.edit_log', { log: s.name }),
    fields: [row('project', s.project), ...changeRows(await edited(tx, s, a))],
  }),
});

export const moveLog = defineAction({
  id: 'settings.move_log',
  fix: 'change_back',
  page: 'project_settings',
  description:
    '换一份服务器日志的位置：别的文件，或者日志服务里的另一份。先试一次，读得到才换。原来给 AI 看的，换完 AI 就看新位置的内容。',
  use_when: '人说日志搬家了、文件路径变了，或者在日志服务里换了名字。',
  not_for: '只改名字、环境；加一份新的；让 AI 看或者不看。',
  examples: [
    {
      say: '商城的网关日志换地方了，现在是日志平台里的 gateway-v2',
      args: { log: '网关日志', service: '日志平台', service_log: 'gateway-v2' },
    },
    {
      say: '订单日志在日志平台里改叫 order-new 了，更新一下',
      args: { log: '订单日志', service: '日志平台', service_log: 'order-new' },
    },
    {
      say: '网关日志以后从日志平台的 edge 里读',
      args: { log: '网关日志', service: '日志平台', service_log: 'edge' },
    },
  ],
  input: Type.Object({ log: LogRef, ...Place, ...Editable, ...PlaceOnPage, rev: Rev }, closed),
  page_only: ['name', 'environment', 'timezone', 'location', 'checked', 'rev'],
  level: 'confirm',
  permission: MANAGE,
  on: LOG_SOURCE,
  ref: 'log',
  check: (tx, userId, s, a) =>
    refusalFrom(async () => {
      if (!a) return;
      await newPlace(tx, userId, a);
      await plannedLogEdit(tx, s, editOf(a));
    }),
  repeat: 'safe',
  prepare: (host, who, s, a) =>
    tryPlace(host, who, s.projectId, a, zoneOf(a.timezone) ?? s.timezone),
  async run(tx, ctx, userId, s, a, { prepared }) {
    const at = prepared as TriedPlace;
    await saveLogSource(tx, ctx, s, editOf(a), at, a.rev);
    return { project: s.project, log: s.name, where: await placeText(tx, userId, at.location) };
  },
  card: async (tx, userId, s, a) => ({
    text: tr('ai.card.move_log', { log: s.name }),
    fields: [
      row('project', s.project),
      ...beforeAfter(
        await placeText(tx, userId, locationOf(s)),
        await placeText(tx, userId, await newPlace(tx, userId, a)),
      ),
      ...changeRows(await edited(tx, s, a)).filter(() => !!(a.name || a.environment)),
      row('note', tr(s.enabled ? 'ai.card.move_log.on' : 'ai.card.logs.off', { name: s.name })),
    ],
  }),
});

/** 页面改一份日志：位置没变的只是改名、改环境，变了的要先确认 */
export const changesPlace = (
  s: Parameters<typeof locationOf>[0],
  a: { location?: LogLocation; checked?: string },
) => !!a.checked || (!!a.location && !samePlace(a.location, locationOf(s)));
