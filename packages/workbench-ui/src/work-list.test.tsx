// 统一任务列表和项目页的每一种样子（docs/10 §17.16 第 19、20、37、47 条；图 PC-项目-各种状态）
import type { AiItem, WorkRow } from '@cloudcraft/core-protocol';
import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { peopleText, ProjectPage } from './project-page.tsx';
import { mentions } from './session-chat.tsx';
import { ALL, allQuery, WorkGroups, type WorkBook } from './work-list.tsx';

afterEach(() => vi.unstubAllGlobals());

const row = (id: string, x: Partial<WorkRow> = {}): WorkRow => ({
  ref: { type: 'ticket', id },
  no: `M-${id}`,
  title: `第 ${id} 件`,
  project: { id: 'p1', name: '审批' },
  by: '林某',
  source: null,
  fixer: null,
  group: 'going',
  line: { key: 'work.line.doing', params: {} },
  warn: false,
  updated_at: '2027-01-01T00:00:00Z',
  ...x,
});
const counts = { needs_you: 0, going: 0, stopped: 0, done: 0 };
const book = (x: Partial<WorkBook>): WorkBook => ({
  rows: [],
  counts,
  more: false,
  failed: false,
  at: null,
  reload: () => Promise.resolve(),
  older: () => Promise.resolve(),
  ...x,
});
const place = {
  calls: {},
  live: { follow: () => () => {} },
  places: [],
  placeName: () => '',
} as unknown as ComponentProps<typeof WorkGroups>['place'];
const list = (b: Partial<WorkBook>, x: Partial<ComponentProps<typeof WorkGroups>> = {}) =>
  renderToStaticMarkup(
    <WorkGroups book={book(b)} place={place} onOpen={() => {}} empty="一件都没有" {...x} />,
  );

it('按组列，组的次序固定；没有的组不显示，已完成不写件数', () => {
  const html = list(
    {
      rows: [row('3', { group: 'done' }), row('2'), row('1', { group: 'needs_you', warn: true })],
      counts: { needs_you: 4, going: 1, stopped: 0, done: 1 },
    },
    { withProject: true },
  );
  const at = ['needs_you', 'going', 'done'].map((g) => html.indexOf(`work.group.${g}`));
  expect(at).toEqual([...at].sort((a, b) => a - b));
  expect(at[0]).toBeGreaterThan(-1);
  expect(html).not.toContain('work.group.stopped');
  // 件数照服务端给的，不数这一页
  expect(html.match(/<em>\d+<\/em>/g)).toEqual(['<em>4</em>', '<em>1</em>']);
  expect(html).toContain('审批 · work.line.doing');
  expect(html).toContain('is-warn');
});

it('空的、正在读的、没读到的：三种不混', () => {
  expect(list({})).toContain('一件都没有');
  // 刚开始读时什么都不闪
  expect(list({ rows: null })).toBe('');
  const lost = list({ rows: null, failed: true });
  for (const x of ['pj.failed', 'pj.retry']) expect(lost).toContain(x);
  expect(lost).not.toContain('一件都没有');
});

it('断网、没读到新的：已经显示的留着，说是什么时候的', () => {
  const old = { rows: [row('1')], failed: true, at: Date.now() - 120_000 };
  expect(list(old)).toContain('pj.failed_old');
  vi.stubGlobal('navigator', { onLine: false });
  const html = list(old);
  for (const x of ['pj.offline_old', 'pj.retry', '第 1 件']) expect(html).toContain(x);
  expect(list({ rows: null, failed: true })).toContain('pj.offline');
});

it('还不知道放哪的：第一件自己展开选项目，别的收着；做完更早的有地方看', () => {
  const places = [{ id: 'p1', name: '考勤', why: '提交都在补卡页' }];
  const ask = (id: string) =>
    row(id, { ref: { type: 'request', id }, project: null, group: 'needs_you', places });
  const html = list(
    { rows: [ask('1'), ask('2'), row('3', { group: 'done' })], counts: { ...counts, done: 9 } },
    { onAll: () => {} },
  );
  expect(html).toMatch(/data-work="request:1"[^>]*aria-expanded="true"/);
  expect(html).toMatch(/data-work="request:2"[^>]*aria-expanded="false"/);
  expect(html.match(/wk-pick/g)).toHaveLength(1);
  expect(html).toContain('work.older');
});

it('全部任务：只把选了的筛选发出去', () => {
  expect(allQuery(ALL, '')).toEqual({ scope: 'all' });
  expect(allQuery({ ...ALL, scope: 'me', project: 'p1', group: 'done' }, '导出')).toEqual({
    scope: 'me',
    project: 'p1',
    group: 'done',
    q: '导出',
  });
});

it('谁看得到这个项目：自己写「你」，人多写总数', () => {
  const t = (k: string, x?: object) => (k === 'ik.sep' ? '、' : k + (x ? JSON.stringify(x) : ''));
  expect(peopleText({ names: ['林某'], total: 1 }, '林某', t)).toBe('pj.only_you');
  expect(peopleText({ names: ['王芳', '林某'], total: 2 }, '林某', t)).toBe('pj.you、王芳');
  expect(peopleText({ names: ['王芳', '林某', '陈晨'], total: 5 }, '林某', t)).toBe(
    'pj.people_n{"names":"pj.you、王芳、陈晨","n":5}',
  );
});

it('对话里说起这一件的是哪几句：开它的那一步、回报、交接', () => {
  const ref = { type: 'ticket', id: 't1' } as const;
  const is = mentions({ ref, session: 's1', said: [7], requests: ['r1'] });
  const item = (x: object) => is({ id: 1, ...x } as AiItem);
  expect(item({})).toBe(false);
  for (const x of [
    { id: 7 },
    { task_session_id: 's1' },
    { request_id: 'r1' },
    { report: { items: [{ ref, ticket_id: null }] } },
    { handoff: { items: [{ ref: { type: 'task', id: 'x' }, ticket_id: 't1' }] } },
  ])
    expect(item(x)).toBe(true);
  expect(item({ task_session_id: 's2' })).toBe(false);
});

const page = (x: Partial<ComponentProps<typeof ProjectPage>>) =>
  renderToStaticMarkup(
    <ProjectPage
      {...({ me: '林某', projects: null, id: null, ...x } as ComponentProps<typeof ProjectPage>)}
    />,
  );

it('项目页：没读到能重试；一个项目都看不到时给去设置的入口', () => {
  const lost = page({ failed: true });
  for (const k of ['pj.failed', 'pj.retry']) expect(lost).toContain(k);
  const none = page({ projects: [] });
  for (const k of ['gl.no_project', 'gl.to_settings']) expect(none).toContain(k);
  expect(none).not.toContain('pj.retry');
});
