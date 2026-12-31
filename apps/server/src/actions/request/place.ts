// 一个问题放在哪：回答系统的提问、要不要把找到的仓库加进来、不是这里、重新找。做事的代码在 service/request-service.ts。
import { REQUEST_TEXT_MAX } from '@cloudcraft/core-protocol';
import { eq } from 'drizzle-orm';
import { Type } from 'typebox';
import type { Tx } from '../../db/client.ts';
import { projects } from '../../db/schema/index.ts';
import {
  answerable,
  answerIn,
  attachable,
  attachIn,
  movable,
  notHereIn,
  requestNow,
  restartable,
  restartIn,
} from '../../service/request-service.ts';
import { sameGate } from '../../service/same-judge.ts';
import { tr } from '../../service/i18n.ts';
import { defineAction, refusalFrom } from '../define.ts';
import { field } from '../item/ticket.ts';
import { request, requestCard, RequestRef, rev } from './target.ts';

const Project = (description: string) =>
  Type.Optional(Type.String({ minLength: 1, maxLength: 200, description }));
const Words = (description: string) =>
  Type.Optional(Type.String({ maxLength: REQUEST_TEXT_MAX, description }));

interface Said {
  project?: string;
  text?: string;
  rev?: number;
}
const said = (a: Said) => ({
  ...(a.project ? { place: a.project } : {}),
  text: a.text,
  rev: a.rev,
});
async function saidOn(tx: Tx, a: Said, place: string | undefined) {
  const [p] = place
    ? await tx.select({ name: projects.name }).from(projects).where(eq(projects.id, place))
    : [];
  return [
    ...(p ? [field('place', p.name)] : []),
    ...(a.text?.trim() ? [field('said', a.text)] : []),
  ];
}

export const answerPlace = defineAction({
  id: 'request.answer',
  fix: 'ticket',
  page: 'tickets',
  description:
    '回答系统对一个问题的提问：在哪个项目，说了就在那里建单开始修；或者补充几句，系统照着再找一次。',
  use_when: '系统问一个提上来的问题该放在哪、说没找到代码，人说了项目或者补充了线索。',
  not_for: '已经建成工单、但放错了地方；回答修单的 AI 问的问题。',
  examples: [
    { say: '刚才那个问题是会员中心的', args: { project: '会员中心' } },
    {
      say: '补卡那个没找到的话，它在考勤页右上角的弹窗里',
      args: { request: '补卡', text: '在考勤页右上角的弹窗里' },
    },
  ],
  input: Type.Object(
    {
      request: RequestRef,
      project: Project('在哪个项目，用人说的名字；人没说就不写'),
      text: Words('人补充的话，照原话写；只说了项目就不写'),
      rev,
    },
    { additionalProperties: false },
  ),
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: request('asking', 'waiting'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(async () => a && answerable(tx, userId, r, said(a))),
  repeat: 'safe',
  prepare: (host) => sameGate(host.find?.same, host.proxy),
  run: async (tx, ctx, userId, r, a, { prepared }) =>
    requestNow(tx, userId, await answerIn(tx, ctx, userId, r, said(a), prepared)),
  async card(tx, userId, r, a) {
    const { place } = await answerable(tx, userId, r, said(a));
    return requestCard(tx, 'request.answer', r, await saidOn(tx, a, place));
  },
});

export const attachRepo = defineAction({
  id: 'request.attach_repo',
  fix: 'ticket',
  page: 'tickets',
  description:
    '找到的代码在一个还没加进来的仓库里：同意就把它加进来、接着修；说不是这个，系统就避开它重新找。',
  use_when: '系统问要不要把找到的仓库加进来，人说加，或者说不是这个仓库。',
  not_for: '自己去给项目加一个仓库；说问题在哪个项目。',
  examples: [
    { say: '可以，把那个仓库加进来修吧', args: { accept: true } },
    { say: '导出乱码那个，不是这个仓库', args: { request: '导出乱码', accept: false } },
  ],
  input: Type.Object(
    {
      request: RequestRef,
      accept: Type.Boolean({ description: '加进来写 true，不是这个仓库写 false' }),
      rev,
    },
    { additionalProperties: false },
  ),
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: request('waiting'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(() => attachable(tx, userId, r, a?.rev)),
  run: async (tx, ctx, userId, r, a) =>
    requestNow(tx, userId, await attachIn(tx, ctx, userId, r, a)),
  card: (tx, _userId, r, a) =>
    requestCard(tx, 'request.attach_repo', r, [
      field('repo', r.place?.attach?.path ?? ''),
      field('answer', tr(a.accept ? 'ai.card.attach.yes' : 'ai.card.attach.no')),
    ]),
});

export const notHere = defineAction({
  id: 'request.not_here',
  fix: 'ticket',
  page: 'tickets',
  description:
    '问题建成了工单，但代码不在那个项目：说了对的项目就换过去；没说，系统避开现在这个重新找。已经开修的会停下，在对的地方重新开始。',
  use_when: '人说 AI 找错地方了、不是这个项目的问题。',
  not_for: '还没建成工单、系统正在问放哪；改动本身写得不对，那是打回。',
  examples: [
    { say: 'M-8 找错地方了，应该是会员中心', args: { request: 'M-8', project: '会员中心' } },
    {
      say: 'M-12 不是这个项目的，是手机端的问题，再找找',
      args: { request: 'M-12', text: '是手机端的问题' },
    },
  ],
  input: Type.Object(
    {
      request: RequestRef,
      project: Project('对的项目，用人说的名字；人没说就不写，不要猜'),
      text: Words('人说的线索，照原话写；没有就不写'),
      rev,
    },
    { additionalProperties: false },
  ),
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: request('ticketed'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(async () => movable(tx, userId, r, a ? said(a) : {})),
  run: async (tx, ctx, userId, r, a) =>
    requestNow(tx, userId, await notHereIn(tx, ctx, userId, r, said(a))),
  async card(tx, userId, r, a) {
    const { place } = await movable(tx, userId, r, said(a));
    return requestCard(tx, 'request.not_here', r, await saidOn(tx, a, place));
  },
});

export const lookAgain = defineAction({
  id: 'request.restart',
  fix: 'ticket',
  page: 'tickets',
  description: '一个问题的代码没找到、或者中途出错停下了，让系统再找一次。',
  use_when: '人说再找找、再试一次，说的是一个还没建成工单的问题，又没有新的线索。',
  not_for: '人给了新的线索或者项目，那是回答提问；让修单的 AI 重试、从头重修。',
  examples: [
    { say: '刚才那个问题再找一次', args: {} },
    { say: '导出乱码那个重新找找代码', args: { request: '导出乱码' } },
  ],
  input: Type.Object({ request: RequestRef, rev }, { additionalProperties: false }),
  page_only: ['rev'],
  level: 'direct',
  permission: null,
  on: request('waiting'),
  ref: 'request',
  check: (tx, userId, r, a) => refusalFrom(() => restartable(tx, userId, r, a?.rev)),
  run: async (tx, ctx, userId, r, a) =>
    requestNow(tx, userId, await restartIn(tx, ctx, userId, r, a.rev)),
  card: (tx, _userId, r) => requestCard(tx, 'request.restart', r),
});
