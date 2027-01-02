// AI 同事的定时（AC7a，docs/06 §16.2 D13）：左栏「定时」一组，点开看每次跑的结果。
// 每次做什么、能用的工具都在建的时候由人确认，要改回主对话跟 AI 同事说（重新建一个）。
// 结果卡（AC7b，§16.19）：AI 照 Skill 交的卡用 JSON 界面库画；结果放主对话的，主对话里按时间插，不进模型的上下文。
import type {
  AiItem,
  AiRef,
  AiRoutine,
  AiRoutineDetail,
  AiRoutineResult,
  AiRoutineResultItem,
} from '@cloudcraft/core-protocol';
import { UiCard } from '@cloudcraft/ui-spec-react';
import {
  CheckIcon,
  ClockIcon,
  MessageIcon,
  ScrollArea,
  SparkleIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useMoved, type AiCalls, type AiSessionModel } from './ai-data.ts';
import { tOr } from './ai-cards.tsx';
import { AiText } from './ai-text.tsx';
import { errText } from './onboarding-parts.tsx';

/** 某一刻在 tz 里是几月几日几点 */
function wall(iso: string | Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const v = Object.fromEntries(f.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { y: +v.year!, m: +v.month!, d: +v.day!, hm: `${v.hour}:${v.minute}` };
}

/** 规则的时区叫什么（中国时间、纽约时间……） */
export function zoneName(tz: string): string {
  const p = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    timeZone: tz,
    timeZoneName: 'longGeneric',
  })
    .formatToParts(new Date())
    .find((x) => x.type === 'timeZoneName');
  return p?.value ?? tz;
}

/** 几点跑，按建的时候本人的时区写 */
export function routineWhen(r: Pick<AiRoutine, 'rule'>, t: Translate): string {
  const rule = r.rule;
  const time = rule.time ?? '09:00';
  switch (rule.kind) {
    case 'once':
      return t('ai.routine.rule.once', {
        at: new Intl.DateTimeFormat(undefined, {
          timeZone: rule.timezone,
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(new Date(rule.at ?? 0)),
      });
    case 'weekly':
      return t('ai.routine.rule.weekly', {
        day: t(`ai.routine.weekday.${rule.weekday ?? 1}`),
        time,
      });
    case 'hourly':
      return t('ai.routine.rule.hourly', { hours: rule.every_hours ?? 1, time });
    default:
      return t(`ai.routine.rule.${rule.kind}`, { time });
  }
}

/** 今天、明天、昨天几点，再远写几月几日；都按定时的时区 */
export function dayTime(iso: string, tz: string, t: Translate): string {
  const w = wall(iso, tz);
  const n = wall(new Date(), tz);
  const diff = Math.round((Date.UTC(w.y, w.m - 1, w.d) - Date.UTC(n.y, n.m - 1, n.d)) / 86_400_000);
  if (diff === 0) return t('aic.routine.today', { hm: w.hm });
  if (diff === 1) return t('aic.routine.tomorrow', { hm: w.hm });
  if (diff === -1) return t('wb.time.yesterday', { hm: w.hm });
  return t('aic.routine.date', { m: w.m, d: w.d, hm: w.hm });
}

/** 下一次什么时候，或为什么停着 */
export function routineSub(r: AiRoutine, t: Translate): string {
  if (r.status === 'paused') return t(`aic.routine.paused.${r.pause_reason ?? 'by_user'}`);
  if (!r.next_at) return t('aic.routine.over');
  return t('aic.routine.next', { at: dayTime(r.next_at, r.rule.timezone, t) });
}

const NONE: AiRoutine[] = [];
export function useAiRoutines(calls: AiCalls, key: unknown) {
  const [read, setRead] = useState<AiRoutine[] | null>(null);
  const reload = useCallback(
    () =>
      calls.routines().then(
        (r) => setRead(r.items),
        () => {},
      ),
    [calls],
  );
  useEffect(() => void reload(), [reload]);
  useMoved(reload, key);
  /** read：还没读到时为空 */
  return { items: read ?? NONE, read, reload };
}

/** 主对话里按时间插的定时结果：定时列表变了（又跑了一次）就重读 */
export function useAiRoutineResults(calls: AiCalls, key: unknown) {
  const [items, setItems] = useState<AiRoutineResultItem[]>([]);
  const reload = useCallback(
    () =>
      calls.routineResults().then(
        (r) => setItems(r.items),
        () => {},
      ),
    [calls],
  );
  useEffect(() => void reload(), [reload]);
  useMoved(reload, key);
  return items;
}

/** 卡上点了什么：引用、站内地址、按钮（按钮带上引用发进主对话，由用的地方发） */
export interface AiCardHandlers {
  onDraft?: (slot: string, id: string) => void;
  onRef?: (ref: string) => void;
  onLink?: (href: string) => void;
  /** 做完了给一句话，写在卡下面 */
  onPress?: (label: string, ref: AiRef) => Promise<string | null>;
}

/** 点了卡上的按钮，直接做完了 */
export function CardDone({ text }: { text: string }) {
  return (
    <div className="row g6 f12 aic-tool" role="status">
      <CheckIcon width={12} height={12} />
      {text}
    </div>
  );
}

/** 一次跑交的卡；标题右边写照哪份 Skill 出的 */
function ResultCard(p: {
  result: Extract<AiRoutineResult, { kind: 'card' }>;
  runId: string;
  title: string;
  h: AiCardHandlers;
}) {
  const t = useT();
  const { onPress } = p.h;
  const [said, setSaid] = useState<{ done?: string; failed?: string }>({});
  const card = (
    <UiCard
      spec={p.result.spec}
      title={p.title}
      note={p.result.skill ? t('aic.routine.by_skill', { name: p.result.skill.name }) : undefined}
      onRef={p.h.onRef}
      onLink={p.h.onLink}
      onAction={
        onPress
          ? (a) => {
              setSaid({});
              void onPress(a.label, {
                kind: 'card_action',
                result_id: p.runId,
                block: a.block,
                ...(a.item === undefined ? {} : { item: a.item }),
              }).then(
                (done) => setSaid(done ? { done } : {}),
                (e) => setSaid({ failed: errText(e) }),
              );
            }
          : undefined
      }
    />
  );
  return (
    <>
      {card}
      {said.done ? <CardDone text={said.done} /> : null}
      {said.failed ? <div className="cc-uis-fail">{said.failed}</div> : null}
    </>
  );
}

/** 没跑成、没跑的一行灰字 */
function Missed(p: { outcome: AiRoutineDetail['runs'][number]['outcome']; reason: string | null }) {
  const t = useT();
  return (
    <div className="row g8 f12 aic-rt-miss">
      <ClockIcon width={13} height={13} />
      {t(p.outcome === 'skipped' ? 'aic.routine.skipped' : 'aic.routine.failed', {
        why: tOr(t, `ai.routine.reason.${p.reason ?? 'other'}`, 'ai.routine.reason.other'),
      })}
    </div>
  );
}

/** 主对话里的一次定时结果：分隔线「今天 09:00 · 早报」，下面是交的卡、AI 那句话，或没跑成的一行灰字 */
export function AiRoutineResultBlock(p: { x: AiRoutineResultItem; h: AiCardHandlers }) {
  const t = useT();
  const x = p.x;
  return (
    <div className="col g8">
      <div className="aic-div">
        {t('aic.routine.result_divider', {
          when: dayTime(x.planned_at, x.timezone, t),
          title: x.title,
        })}
      </div>
      {x.result?.kind === 'card' ? (
        <ResultCard result={x.result} runId={x.id} title={x.title} h={p.h} />
      ) : x.result?.kind === 'text' ? (
        <div className="col g8">
          <div className="row g8 f12 t3">
            <span className="aic-rt-orb">
              <SparkleIcon width={11} height={11} />
            </span>
            {t('aic.who')}
          </div>
          <div className="f14 aic-say">
            <AiText text={x.result.text} />
          </div>
        </div>
      ) : null}
      {x.outcome !== 'done' ? <Missed outcome={x.outcome} reason={x.reason} /> : null}
    </div>
  );
}

/** 一次跑：时间分隔线，下面是这次 AI 同事答的，或没跑成的原因 */
interface Run {
  id: string;
  at: string;
  outcome: AiRoutineDetail['runs'][number]['outcome'];
  reason: string | null;
  result: AiRoutineResult | null;
  items: AiItem[];
}

/** 会话里每次跑以一条（看不见的）安排开头；没跑的那次（主人离开）不进会话 */
function runsOf(detail: AiRoutineDetail, items: AiItem[]): Run[] {
  const parts: AiItem[][] = [];
  for (const x of items) {
    if (x.kind === 'user') parts.push([]);
    else parts.at(-1)?.push(x);
  }
  const ran = detail.runs.filter((r) => r.outcome !== 'skipped');
  // 会话只读最近的一页：从后往前配
  const off = ran.length - parts.length;
  return detail.runs
    .map((r) => {
      const i = r.outcome === 'skipped' ? -1 : ran.indexOf(r) - off;
      return {
        id: r.id,
        at: r.planned_at,
        outcome: r.outcome,
        reason: r.reason ?? null,
        result: r.result ?? null,
        items: i >= 0 ? (parts[i] ?? []) : [],
      };
    })
    .filter((r) => r.outcome === 'skipped' || r.items.length || r.outcome);
}

function RunBlock(p: { run: Run; title: string; tz: string; h: AiCardHandlers }) {
  const t = useT();
  const { run, tz } = p;
  const said = run.items.filter((x) => x.kind === 'assistant' && x.text);
  const last = said.at(-1);
  const card = run.result?.kind === 'card' ? run.result : null;
  return (
    <div className="col g10">
      <div className="aic-div">{dayTime(run.at, tz, t)}</div>
      {/* 交了卡就看卡：AI 交卡后那句只是「交了」 */}
      {card ? <ResultCard result={card} runId={run.id} title={p.title} h={p.h} /> : null}
      {last && !card ? (
        <div className="col g8">
          <div className="row g8 f12 t3">
            <span className="aic-rt-orb">
              <SparkleIcon width={11} height={11} />
            </span>
            {[t('aic.who'), last.at ? wall(last.at, tz).hm : null].filter(Boolean).join(' · ')}
          </div>
          <div className="f14 aic-say">
            <AiText text={last.text} />
          </div>
        </div>
      ) : null}
      {run.outcome === 'failed' || run.outcome === 'skipped' ? (
        <Missed outcome={run.outcome} reason={run.reason} />
      ) : !run.outcome ? (
        <div className="f12 t3">{t('aic.routine.running')}</div>
      ) : null}
    </div>
  );
}

/** 中间：定时的页头、每次跑的结果、底下「去主对话」 */
export function AiRoutineMain(p: {
  routine: AiRoutine;
  detail: AiRoutineDetail | null;
  model: AiSessionModel;
  onStatus: (s: AiRoutine['status']) => Promise<void>;
  onDelete: () => Promise<void>;
  onMain: () => void;
  /** 卡上点了什么；按钮发进主对话 */
  h: AiCardHandlers;
  /** 回到来的地方 */
  back?: ReactNode;
}) {
  const t = useT();
  const r = p.detail ?? p.routine;
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const act = (fn: () => Promise<void>) => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  const runs = p.detail && p.model.detail ? runsOf(p.detail, p.model.detail.items) : [];
  const created = wall(r.created_at, r.rule.timezone);
  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 aic-head">
        {p.back}
        <span className="aic-ic is-lg">
          <ClockIcon width={16} height={16} />
        </span>
        <div className="col grow aic-head-txt">
          <span className="row g8">
            <span className="f16 w7 ell">{r.title}</span>
            <span className={`cc-tag ${r.status === 'active' ? 'cc-tag-g' : 'cc-tag-n'} aic-tag`}>
              {t(`aic.routine.status.${r.status}`)}
            </span>
          </span>
          <span className="f12 t3 ell">
            {[
              `${routineWhen(r, t)}${t('aic.routine.zone', { zone: zoneName(r.rule.timezone) })}`,
              r.status === 'active' && r.next_at ? routineSub(r, t) : null,
              t('aic.routine.created', { m: created.m, d: created.d }),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        </div>
        {r.status === 'active' || r.next_at || r.rule.kind !== 'once' ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => act(() => p.onStatus(r.status === 'active' ? 'paused' : 'active'))}
          >
            {t(r.status === 'active' ? 'aic.routine.pause' : 'aic.routine.resume')}
          </button>
        ) : null}
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-red"
          disabled={busy}
          onClick={() => (sure ? act(p.onDelete) : setSure(true))}
          onBlur={() => setSure(false)}
        >
          {t(sure ? 'aic.routine.delete_sure' : 'aic.routine.delete')}
        </button>
      </div>
      <ScrollArea className="grow aic-flow-scroll" style={{ minHeight: 0 }}>
        <div className="col g16 aic-flow">
          {r.status === 'paused' && r.pause_reason && r.pause_reason !== 'by_user' ? (
            <div className="f12 aic-rt-miss">{t(`aic.routine.paused_note.${r.pause_reason}`)}</div>
          ) : null}
          {runs.length ? (
            runs.map((x) => (
              <RunBlock key={x.id} run={x} title={r.title} tz={r.rule.timezone} h={p.h} />
            ))
          ) : (
            <div className="f13 t3 aic-rt-empty">
              {r.next_at
                ? t('aic.routine.none_yet', { at: dayTime(r.next_at, r.rule.timezone, t) })
                : t('aic.routine.none')}
            </div>
          )}
        </div>
      </ScrollArea>
      <div className="aic-foot">
        <div className="row g10 aic-rt-bar">
          <MessageIcon width={15} height={15} />
          <span className="f13 t2 grow">{t('aic.routine.change')}</span>
          <button type="button" className="f13 w6 wb-link rv-plain" onClick={p.onMain}>
            {t('aic.routine.to_main')}
          </button>
        </div>
      </div>
    </main>
  );
}

function Mini({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{title}</div>
      {children}
    </div>
  );
}

/** 右栏：每次做什么、结果放哪、能用的工具、按谁的权限、什么时候通知你 */
export function AiRoutineRail({ routine }: { routine: AiRoutine }) {
  const t = useT();
  return (
    <>
      <Mini title={t('ai.routine.field.prompt')}>
        <div className="f13 t2 aic-rt-text">{routine.prompt}</div>
      </Mini>
      <Mini title={t('ai.routine.field.deliver')}>
        <div className="f13 t2">{t(`ai.routine.deliver.${routine.deliver}`)}</div>
        {routine.skill ? (
          <div className="f12 t3">
            {t('aic.routine.skill_note', {
              name: routine.skill.name,
              version: routine.skill.version,
            })}
          </div>
        ) : null}
      </Mini>
      <Mini title={t('ai.routine.field.tools')}>
        <div className="row g6 aic-rt-tools">
          {routine.tools.map((x) => (
            <span key={x} className="cc-tag cc-tag-n">
              {t(`ai.routine.tool.${x}`)}
            </span>
          ))}
        </div>
        <div className="f12 t3">{t('aic.routine.tools_note')}</div>
      </Mini>
      <Mini title={t('ai.routine.field.as')}>
        <div className="f13 t2">{t('aic.routine.as_note')}</div>
      </Mini>
      <Mini title={t('aic.routine.notify')}>
        {(['done', 'card', 'failed'] as const).map((k, i) => (
          <div key={k} className={`row f13 aic-rt-kv${i ? ' is-sep' : ''}`}>
            <span className="grow t2">{t(`aic.routine.notify.${k}`)}</span>
            <span className="w6">{t(`aic.routine.notify.${k}_how`)}</span>
          </div>
        ))}
        <div className="f12 t3 aic-rt-foot">{t('aic.routine.notify_foot')}</div>
      </Mini>
    </>
  );
}
