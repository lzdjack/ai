// 教它一次（SE6，docs/06 §16.20.1 第 17、21～24 条，图 PC-AI同事-教它一次 和它的各种状态）：对话里纠正一句，AI 照做以后
// 回的结果卡，每行能撤销，记住的那句能改；主对话右栏说清以后会怎样。卡上是读的那一刻的样子，点完重读这一条。
import {
  LESSON_MATCH_MAX,
  LESSON_TEXT_MAX,
  type AiItem,
  type AiTaught,
  type TaughtLesson,
  type TaughtTicket,
} from '@cloudcraft/core-protocol';
import {
  BookIcon,
  CheckBoldIcon,
  ClockIcon,
  MinusIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { tOr } from './ai-cards.tsx';
import type { AiCalls } from './ai-data.ts';
import { EditText, failureOf, namesOf, type Failure } from './ai-memory.tsx';
import { hm } from './intake-parts.tsx';

export interface TeachWorld {
  calls: AiCalls;
  /** 点完：这一条和「AI 记住的」重读，单子可能换了地方 */
  onChanged: (item: AiItem) => Promise<unknown>;
  /** 打开「AI 记住的」 */
  onRemembered: () => void;
}

/** 只改了这一张，没记以后的 */
export const onlyThisOne = (x: AiTaught | undefined) => x?.ticket?.state === 'moved' && !x.lesson;

type Mark = 'done' | 'wait' | 'off' | 'failed';
const MARK: Record<Mark, ReactNode> = {
  done: <CheckBoldIcon className="is-ok" width={14} height={14} strokeWidth={2.6} />,
  wait: <ClockIcon className="is-wait" width={14} height={14} strokeWidth={2.6} />,
  off: <MinusIcon className="is-off" width={14} height={14} strokeWidth={2.6} />,
  failed: <WarnIcon className="is-wait" width={14} height={14} strokeWidth={2.6} />,
};

function One(p: { mark: Mark; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="row g8 rq-row">
      {MARK[p.mark]}
      <div className="col grow aic-taught-txt">
        <span className="f13 w6">{p.title}</span>
        {p.sub ? <span className="f12 t3">{p.sub}</span> : null}
      </div>
      {p.children ? <span className="row g12 aic-taught-acts">{p.children}</span> : null}
    </div>
  );
}

function Link(p: { label: string; busy: boolean; onClick: () => void }) {
  return (
    <button type="button" className="f12 w6 wb-link rv-plain" disabled={p.busy} onClick={p.onClick}>
      {p.label}
    </button>
  );
}

function ticketText(
  x: TaughtTicket,
  lesson: TaughtLesson | null,
  at: string | null,
  t: Translate,
): { mark: Mark; title: string; sub: string | null } {
  const { no } = x;
  const to = x.to?.name ?? t('teach.elsewhere');
  const from = x.from?.name ?? t('teach.elsewhere');
  if (x.state === 'undone')
    return { mark: 'off', title: t('teach.ticket.undone', { no, place: from }), sub: null };
  if (x.state === 'elsewhere')
    return { mark: 'off', title: t('teach.ticket.elsewhere', { no }), sub: null };
  if (x.state === 'refused') {
    const kept = lesson?.id && lesson.state !== 'removed';
    return {
      mark: 'failed',
      title: t('teach.ticket.refused', { no }),
      sub:
        x.refused === 'ticket.project_locked'
          ? t(kept ? 'teach.ticket.releasing_kept' : 'teach.ticket.releasing')
          : tOr(t, `error.${x.refused}`, 'teach.failed'),
    };
  }
  return {
    mark: 'done',
    title: t('teach.ticket.moved', { no, place: to }),
    // 只改了这一张的写几点改的，下面一行说只改了这一张
    sub: lesson ? t('teach.ticket.from', { place: from }) : at && hm(at),
  };
}

function lessonText(x: TaughtLesson, t: Translate): { mark: Mark; title: string; sub: string } {
  const who = namesOf(x.deciders, t);
  switch (x.state) {
    case 'active':
      return {
        mark: 'done',
        title: t(x.known ? 'teach.lesson.known' : 'teach.lesson.active'),
        sub: x.text,
      };
    case 'pending':
      return {
        mark: 'wait',
        title: x.deciders.length
          ? t('teach.lesson.pending', { who })
          : t('teach.lesson.pending_me'),
        sub: t('teach.lesson.pending_sub', { text: x.text.replace(/[。.]$/, '') }),
      };
    case 'unsaid':
      return {
        mark: 'wait',
        title: t('teach.lesson.unsaid', { text: x.text }),
        sub: t(x.outside ? 'teach.lesson.unsaid_outside' : 'teach.lesson.unsaid_unclear'),
      };
    case 'refused':
      return {
        mark: 'failed',
        title: x.text
          ? t('teach.lesson.refused', { text: x.text })
          : t('teach.lesson.refused_bare'),
        sub:
          x.refused === 'lesson.text_invalid'
            ? t('teach.lesson.refused_text')
            : x.refused === 'lesson.pending_limit' || x.refused === 'lesson.active_limit'
              ? t(`teach.${x.refused}`)
              : tOr(t, `error.${x.refused}`, 'teach.failed'),
      };
    default:
      return {
        mark: 'off',
        title: t(x.state === 'replaced' ? 'teach.lesson.replaced' : 'teach.lesson.removed'),
        sub: x.text,
      };
  }
}

/** 「李娜 11 月教的」 */
const taughtBy = (x: NonNullable<TaughtLesson['replaced']>, t: Translate) =>
  t(x.by ? 'teach.old.by' : 'teach.old.when', {
    name: x.by ?? '',
    month: new Intl.DateTimeFormat(document.documentElement.lang || undefined, { month: 'short' })
      .format(new Date(x.at))
      .replace(/^\d+/, '$& '),
  });

export function TaughtCard(p: {
  item: AiItem;
  taught: AiTaught;
  world: TeachWorld;
  /** 还能接着说「以后都这样」：这之后人没再说话 */
  onAlways: (() => void) | null;
}) {
  const t = useT();
  const { taught, world: w, item } = p;
  const { ticket, lesson } = taught;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<Failure | null>(null);
  const run = (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    fn()
      .then(() => setEditing(false))
      .catch((e: unknown) => setError(failureOf(e)))
      // 没成多半是别人先动过，也重读
      .then(() => w.onChanged(item).catch(() => {}))
      .finally(() => setBusy(false));
  };
  const putBack = () =>
    run(() => w.calls.moveTicket(ticket!.ticket_id!, { project_id: ticket!.from!.id }));
  const forget = () => run(() => w.calls.deleteLesson(lesson!.id!, lesson!.rev, true));
  const save = (text: string) =>
    run(() =>
      w.calls.editLesson(lesson!.id!, {
        rev: lesson!.rev,
        ...(lesson!.match === null ? { text } : { match: text }),
      }),
    );
  const edit = () => {
    setError(null);
    setEditing(true);
  };

  const swapped = lesson?.state === 'active' && !lesson.known ? lesson.replaced : null;
  const unsaid = lesson?.state === 'unsaid';
  const lt = lesson && !swapped ? lessonText(lesson, t) : null;
  const tt = ticket ? ticketText(ticket, lesson, item.at ?? null, t) : null;
  const fix = lesson?.can_edit ? (
    <Link label={t('remembered.edit')} busy={busy || editing} onClick={edit} />
  ) : null;
  return (
    <div className={`card col g10 aic-taught${unsaid ? ' is-unsaid' : ''}`}>
      {swapped ? (
        <div className="row g8">
          <span className="aic-taught-ic">
            <BookIcon width={13} height={13} />
          </span>
          <span className="f14 w7 grow">{t('teach.swapped')}</span>
          {item.at ? <span className="f12 t3">{hm(item.at)}</span> : null}
        </div>
      ) : null}
      {tt ? (
        <One mark={tt.mark} title={tt.title} sub={tt.sub}>
          {ticket!.can_undo ? (
            <Link label={t('remembered.undo')} busy={busy} onClick={putBack} />
          ) : null}
        </One>
      ) : null}
      {swapped ? (
        <>
          <div className="row g8 f13 t3 aic-taught-old">
            <s className="grow">{swapped.text}</s>
            <span className="f12">{taughtBy(swapped, t)}</span>
          </div>
          <div className="f13 w6 aic-taught-new">{lesson!.text}</div>
        </>
      ) : null}
      {lt ? (
        <One mark={lt.mark} title={lt.title} sub={lt.sub}>
          {!unsaid && (lesson!.can_edit || lesson!.can_undo) ? (
            <>
              {fix}
              {lesson!.can_undo ? (
                <Link label={t('remembered.undo')} busy={busy} onClick={forget} />
              ) : null}
            </>
          ) : null}
        </One>
      ) : null}
      {editing && lesson?.can_edit ? (
        <EditText
          text={lesson.match ?? lesson.text}
          max={lesson.match === null ? LESSON_TEXT_MAX : LESSON_MATCH_MAX}
          hint={
            lesson.match === null
              ? t(
                  lesson.state === 'pending'
                    ? 'remembered.edit_hint_pending'
                    : 'remembered.edit_hint',
                )
              : t('teach.edit_match', { place: lesson.place ?? '' })
          }
          error={error}
          busy={busy}
          onUnused={w.onRemembered}
          onSave={save}
          onClose={() => {
            setEditing(false);
            setError(null);
          }}
        />
      ) : error ? (
        <div className="wb-err" role="alert">
          {error.message ?? t('teach.failed')}
        </div>
      ) : null}
      {swapped && (lesson!.can_edit || lesson!.can_undo) ? (
        <div className="row g8 rq-foot">
          <span className="f12 t3 grow">
            {swapped.told && swapped.by ? t('teach.told', { name: swapped.by }) : null}
          </span>
          {lesson!.can_edit ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy || editing}
              onClick={edit}
            >
              {t('remembered.edit')}
            </button>
          ) : null}
          {lesson!.can_undo ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy}
              onClick={forget}
            >
              {t('remembered.undo')}
            </button>
          ) : null}
        </div>
      ) : null}
      {unsaid ? (
        <div className="row g8 rq-foot">
          <span className="f12 t3 grow">{t('teach.lesson.unsaid_where')}</span>
          {lesson.can_undo ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy}
              onClick={forget}
            >
              {t('teach.no_need')}
            </button>
          ) : null}
          <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={w.onRemembered}>
            {t('teach.see_words')}
          </button>
        </div>
      ) : null}
      {onlyThisOne(taught) && p.onAlways ? (
        <div className="row g8">
          <span className="f12 t3 grow">{t('teach.only_this')}</span>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={p.onAlways}
          >
            {t('teach.always')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
