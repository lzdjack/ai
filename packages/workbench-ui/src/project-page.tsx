// 项目（docs/10 §17.16 第 20、28～31 条；图 PC-项目-项目里的对话、PC-项目-资料、PC-项目-刚建好的项目）：左边一栏项目，中间是本人和 AI 同事在
// 这个项目里的对话，右边是它的任务、资料。打开一件任务时右边换成它，对话还在；放大看时只剩它。
import type {
  AiProjectSession,
  ProjectRow,
  RememberedRow,
  RepoRow,
  WorkRow,
} from '@cloudcraft/core-protocol';
import { Avatar, GitIcon, ScrollArea, useT, type Translate } from '@cloudcraft/ui-kit';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import type { Seek } from './ai-colleague.tsx';
import { useAiSessions, useMoved } from './ai-data.ts';
import { useRemembered } from './ai-memory.tsx';
import { Group, Hello, Item, SidePane, usePane } from './pane.tsx';
import type { PlaceWorld } from './place-pick.tsx';
import { SessionChat, type ChatWorld } from './session-chat.tsx';
import { Stale, useWork, Waiting, walk, WorkGroups, type WorkRead } from './work-list.tsx';

/** 你、王芳；只有你；你、王芳等 5 人 */
export function peopleText(x: ProjectRow['people'], me: string, t: Translate): string {
  if (x.total <= 1 && x.names.every((n) => n === me)) return t('pj.only_you');
  const names = [
    ...(x.names.includes(me) ? [t('pj.you')] : []),
    ...x.names.filter((n) => n !== me),
  ];
  const all = names.join(t('ik.sep'));
  return x.total > names.length ? t('pj.people_n', { names: all, n: x.total }) : all;
}

/** 按最近动过的排，页面开着时不跳：新来的放最后，不在了的去掉 */
function useSteady(projects: ProjectRow[] | null): ProjectRow[] | null {
  const order = useRef<string[]>([]);
  return useMemo(() => {
    if (!projects) return null;
    if (!order.current.length)
      order.current = [...projects]
        .sort((a, b) => b.last_at.localeCompare(a.last_at))
        .map((x) => x.id);
    for (const x of projects) if (!order.current.includes(x.id)) order.current.push(x.id);
    const by = new Map(projects.map((x) => [x.id, x]));
    return order.current.flatMap((id) => by.get(id) ?? []);
  }, [projects]);
}

function Rail(p: {
  projects: ProjectRow[];
  on: string | null;
  me: string;
  mini: boolean;
  onPick: (id: string) => void;
}) {
  const t = useT();
  return (
    <nav className={`glass panel col pj-rail${p.mini ? ' is-mini' : ''}`} aria-label={t('pj.name')}>
      <header className="row pj-hd">
        <h2 className="f16 w7 grow">{t('pj.name')}</h2>
      </header>
      <ScrollArea className="grow" style={{ minHeight: 0 }}>
        <div className="pj-rail-bd" onKeyDown={walk}>
          {p.projects.map((x) => (
            <button
              key={x.id}
              type="button"
              data-walk
              className={`pj-row${x.id === p.on ? ' is-on' : ''}`}
              aria-current={x.id === p.on ? 'page' : undefined}
              title={x.name}
              aria-label={[x.name, x.needs_you ? t('pj.needs_you', { n: x.needs_you }) : null]
                .filter(Boolean)
                .join(' · ')}
              onClick={() => p.onPick(x.id)}
            >
              <span className="pj-tile">{[...x.name][0]}</span>
              <span className="grow pj-row-txt">
                <b className="ell">{x.name}</b>
                <em className="ell">{peopleText(x.people, p.me, t)}</em>
              </span>
              {x.needs_you ? <span className="pj-cnt">{x.needs_you}</span> : null}
            </button>
          ))}
        </div>
      </ScrollArea>
    </nav>
  );
}

export function ProjectPage(p: {
  w: ChatWorld;
  /** 我叫什么：项目那一行里写「你」 */
  me: string;
  /** 还没读到时是空的 */
  projects: ProjectRow[] | null;
  failed: boolean;
  onRetry: () => void;
  /** 在看哪个；空的就是第一个 */
  id: string | null;
  onPick: (id: string) => void;
  /** 本人在这个项目里的对话，没有就建 */
  session: (projectId: string) => Promise<AiProjectSession>;
  read: WorkRead;
  repos: () => Promise<RepoRow[]>;
  place: PlaceWorld;
  onWork: (r: WorkRow) => void;
  /** 打开着的那一件：右边换成它。看着打开的标签时左边那栏收窄，放大看时对话先收起来（第 30 条） */
  work?: { node: ReactNode; look: 'result' | 'tab' | 'big' } | undefined;
  seek?: Seek | null;
  resume?: boolean;
  onSettings: (projectId: string | null) => void;
}) {
  const t = useT();
  const { w } = p;
  const list = useSteady(p.projects);
  const now = list?.find((x) => x.id === p.id) ?? (p.id ? null : (list?.[0] ?? null));
  if (!list)
    return (
      <main className="glass panel col grow wb-main">
        {p.failed ? <Stale at={null} onRetry={p.onRetry} /> : <Waiting />}
      </main>
    );
  if (!list.length)
    return (
      <main className="glass panel col grow wb-main">
        <div className="pj-mid">
          <Hello title={t('gl.no_project')} sub={t('gl.no_project_sub')}>
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-sec"
              onClick={() => p.onSettings(null)}
            >
              {t('gl.to_settings')}
            </button>
          </Hello>
        </div>
      </main>
    );
  return (
    <>
      <Rail
        projects={list}
        on={now?.id ?? null}
        me={p.me}
        mini={p.work?.look === 'tab'}
        onPick={p.onPick}
      />
      {now ? (
        <One key={now.id} {...p} w={w} project={now} />
      ) : p.work ? (
        p.work.node
      ) : (
        <main className="glass panel col grow wb-main wb-empty">
          <div className="f14 t3">{t('pj.gone')}</div>
        </main>
      )}
    </>
  );
}

function One(p: ComponentProps<typeof ProjectPage> & { project: ProjectRow }) {
  const t = useT();
  const { w, project } = p;
  const { id } = project;
  const sessions = useAiSessions(w.calls);
  const memory = useRemembered(w.calls);
  useMoved(() => memory.reload().catch(() => {}), sessions.items);
  const query = useMemo(() => ({ project: id }), [id]);
  const book = useWork(p.read, w.live, query);
  const pane = usePane();

  const [session, setSession] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const { session: open } = p;
  const load = useCallback(() => {
    setFailed(false);
    open(id).then(
      (s) => setSession(s.id),
      () => setFailed(true),
    );
  }, [open, id]);
  useEffect(load, [load]);

  const [repos, setRepos] = useState<RepoRow[] | null>(null);
  const { repos: readRepos } = p;
  useEffect(() => {
    let live = true;
    readRepos().then(
      (all) => live && setRepos(all.filter((r) => r.project_id === id)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [readRepos, id]);
  const noCode = repos?.length === 0;
  return (
    <>
      <div className="pj-chat" hidden={p.work?.look === 'big'}>
        {session ? (
          <SessionChat
            w={w}
            id={session}
            head={{ kind: 'project', name: project.name }}
            sessions={sessions}
            book={memory}
            rows={book.rows}
            seek={p.seek}
            resume={p.resume}
            right={pane.button}
            empty={(send) => (
              <Hello title={t('pj.hello')} sub={t('pj.hello_sub')}>
                <button
                  type="button"
                  className="cc-btn cc-btn-md cc-btn-sec"
                  onClick={() => send(t('pj.ex.plan'))}
                >
                  {t('pj.ex.plan')}
                </button>
                {noCode ? (
                  <button
                    type="button"
                    className="cc-btn cc-btn-md cc-btn-sec"
                    onClick={() => p.onSettings(id)}
                  >
                    {t('pj.ex.code')}
                  </button>
                ) : null}
              </Hello>
            )}
          />
        ) : (
          <main className="glass panel col grow wb-main">
            <div className="row g10 aic-head">
              <h1 className="f16 w7 grow ell">{project.name}</h1>
              {pane.button}
            </div>
            {failed ? <Stale at={null} onRetry={load} /> : <Waiting rows={3} />}
          </main>
        )}
      </div>
      {p.work?.node ?? (
        <SidePane
          pane={pane}
          tasks={
            <WorkGroups
              book={book}
              onOpen={p.onWork}
              place={p.place}
              onAll={w.onTickets}
              empty={
                <div className="wk-none">
                  {t('pj.empty')}
                  <br />
                  {t('pj.empty_sub')}
                </div>
              }
            />
          }
          files={
            <>
              <Group
                title={t('remembered.title')}
                act={{ name: t('pj.see_all'), run: w.onRemembered }}
              >
                <Remembered name={project.name} id={id} w={w} />
              </Group>
              <Group
                title={t('pj.code')}
                act={{ name: t('pj.in_settings'), run: () => p.onSettings(id) }}
              >
                {repos?.map((r) => (
                  <Item
                    key={r.id}
                    icon={
                      <span className="pj-ib">
                        <GitIcon width={16} height={16} />
                      </span>
                    }
                    name={r.path.split('/').at(-1) ?? r.path}
                    sub={repoText(r, t)}
                  />
                ))}
                {noCode ? <div className="pj-card t3">{t('pj.no_code')}</div> : null}
              </Group>
              <Group
                title={t('pj.who')}
                act={{ name: t('pj.in_settings'), run: () => p.onSettings(id) }}
              >
                {project.people.names.map((n) => (
                  <Item
                    key={n}
                    icon={<Avatar name={n} label={n.slice(0, 2)} size={34} />}
                    name={n === p.me ? t('pj.you') : n}
                    sub={n === p.me ? p.me : t('pj.can_see')}
                  />
                ))}
                {project.people.total > project.people.names.length ? (
                  <div className="f12 t3 pj-rest">
                    {t('pj.people_rest', { n: project.people.total - project.people.names.length })}
                  </div>
                ) : null}
              </Group>
            </>
          }
        />
      )}
    </>
  );
}

/** 记在这个项目上的最近几条 */
function Remembered(p: { w: ChatWorld; id: string; name: string }) {
  const t = useT();
  const [list, setList] = useState<RememberedRow[] | null>(null);
  const { calls } = p.w;
  useEffect(() => {
    let live = true;
    calls.remembered({ project: p.id }).then(
      (r) => live && setList(r.items),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [calls, p.id]);
  return (
    <div className="pj-card">
      {list?.slice(0, REMEMBERED_SHOWN).map((r) => (
        <div key={r.ref.id}>{r.text}</div>
      ))}
      {list?.length === 0 ? (
        <div className="t3">{t('pj.remembered_none', { project: p.name })}</div>
      ) : null}
    </div>
  );
}
const REMEMBERED_SHOWN = 4;

const repoText = (r: RepoRow, t: Translate) =>
  [
    r.settings?.default_branch ? t('pj.from_branch', { branch: r.settings.default_branch }) : null,
    t(r.access_mode === 'read_write' ? 'pj.can_change' : 'pj.only_look'),
  ]
    .filter(Boolean)
    .join(' · ');
