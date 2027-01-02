// 全局 AI（docs/10 §17.16 第 28～32、36 条；图 PC-全局AI、PC-全局AI-资料、PC-全局AI-动态、PC-项目-全部任务）：中间一段对话，能查所有项目的事；
// 右边是和我有关的任务、资料。点任何一件都去它的项目里打开。
import type {
  AiRef,
  AiRoutineDetail,
  AiSessionSummary,
  RequestView,
  WorkRow,
} from '@cloudcraft/core-protocol';
import {
  BellIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  GlobeIcon,
  ScrollArea,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import type { Seek } from './ai-colleague.tsx';
import {
  ComputerViewDialog,
  MyComputerCard,
  RegisterComputerDialog,
  useMyComputer,
  useThisComputer,
  type ThisComputer,
} from './ai-computer.tsx';
import { useAiSession, useAiSessions, useMoved } from './ai-data.ts';
import { AiFeedPop, useAiFeed } from './ai-feed.tsx';
import { RememberedMain, useRemembered } from './ai-memory.tsx';
import { useAiOffers } from './ai-offers.tsx';
import {
  AiRoutineMain,
  AiRoutineRail,
  routineSub,
  routineWhen,
  useAiRoutineResults,
  useAiRoutines,
} from './ai-routine.tsx';
import { Group, Hello, Item, SidePane, usePane } from './pane.tsx';
import type { PlaceWorld } from './place-pick.tsx';
import { RequestPane } from './request-dialog.tsx';
import { cardHandlers, SessionChat, type ChatWorld } from './session-chat.tsx';
import { shortTime } from './ticket-map.ts';
import { AllWork, WorkGroups, type AllFilter, type WorkBook } from './work-list.tsx';

/** 在看哪里：对话、全部任务、记住的、一个定时、一段别的对话、一个还没变成单的问题 */
export type GlobalView =
  | { at: 'chat' }
  | { at: 'all' }
  | { at: 'remembered' }
  | { at: 'routine' | 'session' | 'request'; id: string };

const Back = ({ onBack }: { onBack: () => void }) => {
  const t = useT();
  return (
    <button type="button" className="cc-icon-btn" aria-label={t('pj.back_home')} onClick={onBack}>
      <ChevronLeftIcon width={19} height={19} />
    </button>
  );
};

export function GlobalPage(p: {
  w: ChatWorld;
  view: GlobalView;
  onView: (v: GlobalView) => void;
  /** 和我有关的；菜单上的角标也用它 */
  book: WorkBook;
  place: PlaceWorld;
  onWork: (r: WorkRow) => void;
  /** 还没读到时是空的 */
  projects: { id: string; name: string }[] | null;
  /** 全部任务的筛选和选项 */
  all: Omit<ComponentProps<typeof AllWork>, 'onOpen' | 'onBack' | 'live' | 'projects'> & {
    filter: AllFilter;
  };
  /** 「动态」开着 */
  news: boolean;
  onNews: (on: boolean) => void;
  /** 一开始就写好的话、指着的几件 */
  initialText?: string;
  initialRefs?: AiRef[];
  seek?: Seek | null;
  resume?: boolean;
  thisComputer?: ThisComputer;
  onOpenSkill?: (id: string) => void;
  /** 还没变成单的问题：变成了、不修了 */
  onRequest: (r: RequestView) => void;
  /** 一个项目都没有时 */
  onSettings: () => void;
  /** 团队自己放在这里的 */
  team?: ReactNode;
}) {
  const t = useT();
  const { w, view } = p;
  const { calls } = w;
  const sessions = useAiSessions(calls);
  const main = sessions.items?.find((s) => s.kind === 'main') ?? null;
  const outside = sessions.items?.filter((s) => s.kind === 'outside') ?? [];
  const rt = useAiRoutines(calls, sessions.items);
  const results = useAiRoutineResults(calls, rt.read);
  const remembered = view.at === 'remembered';
  const offers = useAiOffers(calls, sessions.items, remembered);
  const memory = useRemembered(calls);
  const feed = useAiFeed(calls);
  // 会话列表重读（刚答完一轮，或者有了新动态、定时跑过了）时跟着重读
  useMoved(() => {
    void memory.reload().catch(() => {});
    void feed.reload().catch(() => {});
  }, sessions.items);
  useEffect(() => {
    if (remembered) void memory.reload().catch(() => {});
  }, [remembered]);
  const pane = usePane();
  const home = () => p.onView({ at: 'chat' });
  const back = <Back onBack={home} />;

  const here = useThisComputer(p.thisComputer);
  const pc = useMyComputer(calls, here ? `${here.state}:${here.mode}` : null);
  const [registering, setRegistering] = useState(false);
  const [viewing, setViewing] = useState<boolean | null>(null);

  if (view.at === 'all')
    return (
      <AllWork
        {...p.all}
        live={w.live}
        projects={p.projects ?? []}
        onOpen={p.onWork}
        onBack={home}
      />
    );
  if (view.at === 'request')
    return (
      <RequestPane
        key={view.id}
        id={view.id}
        back={back}
        world={p.place}
        sourceName={p.place.sourceName}
        onTicket={p.onRequest}
        onDrop={async (r) => {
          await w.requests.calls.drop(r);
          w.requests.onChanged();
          home();
        }}
      />
    );
  if (view.at === 'remembered')
    return (
      <RememberedMain
        book={memory}
        calls={calls}
        me={w.myId}
        onOpenTicket={w.onTicket}
        back={back}
      />
    );
  const routine =
    view.at === 'routine'
      ? rt.items.find((r) => r.id === view.id || r.session_id === view.id)
      : undefined;
  if (routine)
    return (
      <RoutineView
        w={w}
        back={back}
        routine={routine}
        main={main}
        onChanged={async () => {
          await Promise.all([rt.reload(), feed.reload().catch(() => {})]);
        }}
        onHome={home}
      />
    );
  if (view.at === 'session' && view.id !== main?.id)
    return (
      <SessionChat
        w={w}
        id={view.id}
        sessions={sessions}
        book={memory}
        rows={p.book.rows}
        rail
        left={back}
        seek={p.seek}
      />
    );

  const names = p.projects?.map((x) => x.name) ?? [];
  const none = !names.length;
  return (
    <>
      <SessionChat
        w={w}
        id={main?.id ?? null}
        head={{ kind: 'main' }}
        sessions={sessions}
        book={memory}
        rows={p.book.rows}
        seek={p.seek}
        resume={p.resume}
        results={results}
        offers={{
          calls,
          items: offers.items,
          onDone: (o) => {
            offers.keep(o);
            // 整理成 Skill 开了一个新话题
            void sessions.reload();
            w.onChanged();
            void memory.reload().catch(() => {});
          },
          onGone: () => void offers.reload(),
          onRemembered: w.onRemembered,
          onOpenSkill: p.onOpenSkill,
        }}
        initialText={p.initialText}
        initialRefs={p.initialRefs}
        empty={(send) =>
          !p.projects ? null : none ? (
            <Hello title={t('gl.no_project')} sub={t('gl.no_project_sub')}>
              <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onSettings}>
                {t('gl.to_settings')}
              </button>
            </Hello>
          ) : (
            <Hello title={t('gl.hello')} sub={t('gl.hello_sub')}>
              {[
                t('gl.ex.broken', { project: names[0]! }),
                t('gl.ex.left', { project: names[1] ?? names[0]! }),
                t('gl.ex.mine'),
              ].map((x) => (
                <button
                  key={x}
                  type="button"
                  className="cc-btn cc-btn-md cc-btn-sec"
                  onClick={() => send(x)}
                >
                  {x}
                </button>
              ))}
            </Hello>
          )
        }
        right={
          <>
            {pane.button}
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-ghost"
              aria-haspopup="dialog"
              aria-expanded={p.news}
              onClick={() => {
                p.onNews(!p.news);
                if (!p.news) void feed.reload().catch(() => {});
              }}
            >
              <BellIcon width={15} height={15} />
              {t('aic.feed.title')}
              {feed.unread ? (
                <span className="cc-tag cc-tag-b gl-unread">
                  {feed.unread > 99 ? '99+' : feed.unread}
                </span>
              ) : null}
            </button>
            {p.news ? (
              <AiFeedPop
                book={feed}
                calls={calls}
                h={cardHandlers(w)}
                onOpenRoutine={(id) => {
                  p.onNews(false);
                  p.onView({ at: 'routine', id });
                }}
                onReadChanged={() => void rt.reload().catch(() => {})}
                onOpenNotify={w.onOpenSettings ? () => w.onOpenSettings!('notify') : undefined}
                onClose={() => p.onNews(false)}
              />
            ) : null}
          </>
        }
      />
      <SidePane
        pane={pane}
        extra={
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-ghost"
            onClick={() => p.onView({ at: 'all' })}
          >
            {t('pj.all')}
            <ChevronRightIcon width={13} height={13} />
          </button>
        }
        tasks={
          <WorkGroups
            book={p.book}
            withProject
            onOpen={p.onWork}
            place={p.place}
            onAll={() => p.onView({ at: 'all' })}
            empty={<div className="wk-none">{t('pj.none')}</div>}
          />
        }
        files={
          <>
            <Group title={t('gl.can.title')}>
              <div className="pj-card">
                {none ? null : <div>{t('gl.can.look', { n: names.length })}</div>}
                <div>{t('gl.can.change')}</div>
                <div>{t('gl.can.ask')}</div>
              </div>
            </Group>
            <Group
              title={t('gl.habits')}
              act={{
                name: memory.list?.total
                  ? t('pj.see_all_n', { n: memory.list.total })
                  : t('pj.see_all'),
                run: () => p.onView({ at: 'remembered' }),
              }}
            >
              <div className="pj-card">
                {(memory.list?.items ?? [])
                  .filter((r) => r.ref.kind !== 'shared')
                  .slice(0, 3)
                  .map((r) => (
                    <div key={r.ref.id}>{r.text}</div>
                  ))}
                {memory.list?.items.some((r) => r.ref.kind !== 'shared') ? null : (
                  <div className="t3">{t('gl.habits_none')}</div>
                )}
              </div>
            </Group>
            <Group title={t('aic.group.routines')}>
              {rt.items.map((r) => (
                <Item
                  key={r.id}
                  icon={
                    <span className="pj-ib">
                      <ClockIcon width={16} height={16} />
                    </span>
                  }
                  name={r.title}
                  sub={`${routineWhen(r, t)} · ${routineSub(r, t)}`}
                  onOpen={() => p.onView({ at: 'routine', id: r.id })}
                />
              ))}
              {rt.items.length ? null : <div className="pj-card t3">{t('gl.routine_none')}</div>}
            </Group>
            <div className="pj-pc">
              <MyComputerCard
                pc={pc}
                aiUsing={false}
                onView={setViewing}
                here={
                  p.thisComputer && here
                    ? {
                        platform: p.thisComputer.platform,
                        status: here,
                        onOpen: () => setRegistering(true),
                      }
                    : undefined
                }
              />
            </div>
            {outside.length ? (
              <Group title={t('gl.outside')}>
                {outside.map((s) => (
                  <Item
                    key={s.id}
                    icon={
                      <span className="pj-ib">
                        <GlobeIcon width={16} height={16} />
                      </span>
                    }
                    name={s.title ?? t('aic.topic.untitled')}
                    sub={shortTime(s.updated_at, t)}
                    onOpen={() => p.onView({ at: 'session', id: s.id })}
                  />
                ))}
              </Group>
            ) : null}
            {p.team ? <div className="pj-pc">{p.team}</div> : null}
          </>
        }
      />
      {pc && viewing !== null ? (
        <MyView w={w} main={main} pc={pc} takeOver={viewing} onClose={() => setViewing(null)} />
      ) : null}
      {registering && p.thisComputer && here ? (
        <RegisterComputerDialog
          tc={p.thisComputer}
          calls={calls}
          status={here}
          pc={pc}
          onClose={() => setRegistering(false)}
        />
      ) : null}
    </>
  );
}

/** 看我的电脑的画面：在上面说的话进全局 AI 的对话 */
function MyView(p: {
  w: ChatWorld;
  main: AiSessionSummary | null;
  pc: ComponentProps<typeof ComputerViewDialog>['pc'];
  takeOver: boolean;
  onClose: () => void;
}) {
  const model = useAiSession(p.w.calls, p.w.live, p.main?.id ?? null);
  return (
    <ComputerViewDialog
      calls={p.w.calls}
      pc={p.pc}
      takeOver={p.takeOver}
      items={model.detail?.items ?? []}
      running={!!model.detail?.turn}
      onSay={(text) => model.send(text)}
      onStop={() => model.stop()}
      onClose={p.onClose}
    />
  );
}

/** 一个定时：跑过的每一次、暂停和删掉；要改就回对话里说 */
function RoutineView(p: {
  w: ChatWorld;
  routine: ComponentProps<typeof AiRoutineMain>['routine'];
  main: AiSessionSummary | null;
  back: ReactNode;
  onChanged: () => Promise<void>;
  onHome: () => void;
}) {
  const { w, routine } = p;
  const { calls } = w;
  const model = useAiSession(calls, w.live, routine.session_id);
  const [detail, setDetail] = useState<AiRoutineDetail | null>(null);
  const key = `${routine.id}:${routine.status}:${routine.last_run?.outcome}:${model.detail?.items.length}`;
  useEffect(() => {
    let live = true;
    calls.routine(routine.id).then(
      (r) => live && setDetail(r),
      () => {},
    );
    // 打开看了：没人看的次数清零，没看过的动态也跟着少
    if (routine.unseen_runs)
      void calls
        .routineSeen(routine.id)
        .then(p.onChanged)
        .catch(() => {});
    return () => {
      live = false;
    };
  }, [calls, key]);
  return (
    <>
      <AiRoutineMain
        key={routine.id}
        back={p.back}
        routine={routine}
        detail={detail?.id === routine.id ? detail : null}
        model={model}
        onStatus={async (status) => {
          await calls.setRoutine(routine.id, status);
          await p.onChanged();
        }}
        onDelete={async () => {
          await calls.deleteRoutine(routine.id);
          p.onHome();
          await p.onChanged();
        }}
        onMain={p.onHome}
        h={cardHandlers(w, async (text, ref) => {
          if (!p.main) return;
          // 这里点的按钮也发进全局 AI 的对话，要确认的卡在那里出
          await calls.command({
            type: 'send',
            session_id: p.main.id,
            mode: 'auto',
            text,
            refs: [ref],
            client_msg_id: crypto.randomUUID(),
          });
          p.onHome();
        })}
      />
      <aside className="glass panel col wb-rail aic-rail" style={{ padding: 0 }}>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12" style={{ padding: '16px 14px' }}>
            <AiRoutineRail routine={routine} />
          </div>
        </ScrollArea>
      </aside>
    </>
  );
}
