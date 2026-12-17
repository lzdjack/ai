// AI 同事的定时（AC7a，docs/06 §16.2 D13）：左栏「定时」一组，点开看每次跑的结果。
// 每次做什么、能用的工具都在建的时候由人确认，要改回主对话跟 AI 同事说（重新建一个）。
// 早报（AC7b）：三格数字是系统按本人权限数的，主对话里按时间插一张早报卡，不进模型的上下文。
import type {
  AiBriefing,
  AiBriefingCounts,
  AiItem,
  AiRoutine,
  AiRoutineDetail,
} from '@cloudcraft/core-protocol';
import {
  ClockIcon,
  MessageIcon,
  ScrollArea,
  SparkleIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { AiCalls, AiSessionModel } from './ai-data.ts';
import { tOr } from './ai-cards.tsx';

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

export function useAiRoutines(calls: AiCalls, key: unknown) {
  const [items, setItems] = useState<AiRoutine[]>([]);
  const reload = useCallback(
    () =>
      calls.routines().then(
        (r) => setItems(r.items),
        () => {},
      ),
    [calls],
  );
  useEffect(() => void reload(), [reload, key]);
  return { items, reload };
}

/** 主对话里的早报卡：定时列表变了（又跑了一次、数好了）就重读 */
export function useAiBriefings(calls: AiCalls, key: unknown) {
  const [items, setItems] = useState<AiBriefing[]>([]);
  useEffect(() => {
    calls.briefings().then(
      (r) => setItems(r.items),
      () => {},
    );
  }, [calls, key]);
  return items;
}

/** 早报的三格：新进的单、等你审核、修好了 */
function BriefCells({ c }: { c: AiBriefingCounts }) {
  const t = useT();
  const cell = (n: number, k: string, tone?: string) => (
    <div className={`col aic-brief-cell${tone ? ` ${tone}` : ''}`}>
      <span className="aic-brief-n">{n}</span>
      <span className="f12 t3">{t(`aic.brief.${k}`)}</span>
    </div>
  );
  return (
    <div className="row g8">
      {cell(c.new_tickets, 'new')}
      {cell(c.to_review, 'review', 'is-blue')}
      {cell(c.fixed, 'fixed', 'is-green')}
    </div>
  );
}

/** 主对话里的早报卡：分隔线「今天 09:00 · 早报」，三格数字，下面一行是 AI 同事这次说的 */
export function AiBriefingCard(p: { b: AiBriefing; onTickets?: () => void }) {
  const t = useT();
  const b = p.b;
  const note =
    b.note ??
    (b.outcome === null
      ? t('aic.brief.running')
      : b.outcome === 'done'
        ? null
        : t('aic.brief.failed'));
  return (
    <div className="col g8">
      <div className="aic-div">
        {t('aic.brief.divider', { when: dayTime(b.planned_at, b.timezone, t) })}
      </div>
      <div className="row g8 f12 t3">
        <span className="aic-rt-orb">
          <SparkleIcon width={11} height={11} />
        </span>
        {`${t('aic.who')} · ${t('aic.brief.hello')}`}
      </div>
      <div className="card aic-brief">
        <BriefCells c={b.counts} />
        <div className="row g8 f12 t3 aic-brief-foot">
          <span className="grow">{note ?? t('aic.brief.counted')}</span>
          {p.onTickets ? (
            <button type="button" className="f12 wb-link rv-plain" onClick={p.onTickets}>
              {t('aic.brief.open')}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** 一次跑：时间分隔线，下面是这次 AI 同事答的，或没跑成的原因 */
interface Run {
  at: string;
  outcome: AiRoutineDetail['runs'][number]['outcome'];
  reason: string | null;
  counts: AiBriefingCounts | null;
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
        at: r.planned_at,
        outcome: r.outcome,
        reason: r.reason ?? null,
        counts: r.counts ?? null,
        items: i >= 0 ? (parts[i] ?? []) : [],
      };
    })
    .filter((r) => r.outcome === 'skipped' || r.items.length || r.outcome);
}

function RunBlock({ run, tz, t }: { run: Run; tz: string; t: Translate }) {
  const said = run.items.filter((x) => x.kind === 'assistant' && x.text);
  const last = said.at(-1);
  return (
    <div className="col g10">
      <div className="aic-div">{dayTime(run.at, tz, t)}</div>
      {run.counts ? (
        <div className="card aic-brief">
          <BriefCells c={run.counts} />
        </div>
      ) : null}
      {last ? (
        <div className="col g8">
          <div className="row g8 f12 t3">
            <span className="aic-rt-orb">
              <SparkleIcon width={11} height={11} />
            </span>
            {[t('aic.who'), last.at ? wall(last.at, tz).hm : null].filter(Boolean).join(' · ')}
          </div>
          <div className="f14 aic-say">{last.text}</div>
        </div>
      ) : null}
      {run.outcome === 'failed' || run.outcome === 'skipped' ? (
        <div className="row g8 f12 aic-rt-miss">
          <ClockIcon width={13} height={13} />
          {t(run.outcome === 'skipped' ? 'aic.routine.skipped' : 'aic.routine.failed', {
            why: tOr(t, `ai.routine.reason.${run.reason ?? 'other'}`, 'ai.routine.reason.other'),
          })}
        </div>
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
            runs.map((x) => <RunBlock key={x.at} run={x} tz={r.rule.timezone} t={t} />)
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

/** 右栏：每次做什么、能用的工具、按谁的权限、什么时候通知你 */
export function AiRoutineRail({ routine }: { routine: AiRoutine }) {
  const t = useT();
  return (
    <>
      <Mini title={t('ai.routine.field.prompt')}>
        <div className="f13 t2 aic-rt-text">{routine.prompt}</div>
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
