// 主对话里 AI 主动问的一句（SE9b，docs/06 §16.20.1 第 20、27、41 条）：攒了几件要不要告诉全队（图 PC-AI同事-教它一次-
// 各种状态 第 7 格），记多了要不要整理成一份 Skill，两个仓库总一起改要不要放在一起。按时间插在对话里；答过的留在原地说
// 结果，离开这一页就没了。
import {
  LESSON_TEXT_MAX,
  type AiOffer,
  type AiShareOffer,
  type SharedMemories,
} from '@cloudcraft/core-protocol';
import { BookIcon, CheckBoldIcon, CheckIcon, ClockIcon, WarnIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMoved, type AiCalls } from './ai-data.ts';
import { EditText, failureOf, namesOf } from './ai-memory.tsx';

export interface OfferWorld {
  calls: AiCalls;
  items: AiOffer[];
  /** 答了「好」：这一句留在原地说结果 */
  onDone: (o: AiOffer) => void;
  /** 不要，或者已经有人答过 */
  onGone: () => void;
  onRemembered: () => void;
  /** 打开正在整理的那份 Skill */
  onOpenSkill?: (id: string) => void;
}

/** 同一件事过一阵再问，是新的一次 */
export const sameOffer = (a: AiOffer, b: AiOffer) => a.id === b.id && a.at === b.at;

/** 会话列表重读、从「AI 记住的」回来（在那里可能改过、删过）都跟着重读 */
export function useAiOffers(calls: AiCalls, sessions: unknown, onRemembered: boolean) {
  const [asked, setAsked] = useState<AiOffer[]>([]);
  const [done, setDone] = useState<AiOffer[]>([]);
  const reload = useCallback(
    () =>
      calls.offers().then(
        (r) => setAsked(r.items),
        () => {},
      ),
    [calls],
  );
  useEffect(() => void reload(), [reload]);
  useMoved(reload, sessions, onRemembered);
  const keep = useCallback((o: AiOffer) => setDone((xs) => [...xs, o]), []);
  const items = useMemo(
    () => [...done, ...asked.filter((o) => !done.some((x) => sameOffer(x, o)))],
    [done, asked],
  );
  return { items, keep, reload };
}

/** 一句话，下面两个按钮；说好以后换成结果 */
function AskLine(p: {
  o: Exclude<AiOffer, AiShareOffer>;
  world: OfferWorld;
  /** AI 同事那一行小字 */
  who: ReactNode;
}) {
  const t = useT();
  const { o, world: w } = p;
  const [busy, setBusy] = useState(false);
  const [skill, setSkill] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = async (yes: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const r = await w.calls.answerOffer({ id: o.id, yes });
      if (!yes) return w.onGone();
      setSkill(r.skill_id);
      setDone(true);
      w.onDone(o);
    } catch (e) {
      const f = failureOf(e);
      setError(f.message ?? t('teach.failed'));
    } finally {
      setBusy(false);
    }
  };
  const openSkill = w.onOpenSkill;
  return (
    <div className="col g8">
      {p.who}
      <div className="f14 aic-say">
        {o.kind === 'skill'
          ? t('offer.skill.say', { place: o.project.name, n: o.count })
          : t('offer.together.say', { a: o.other.name, b: o.repo.name })}
      </div>
      {o.kind === 'together' && !done ? (
        <div className="f12 t3 aic-ask">{t('offer.together.sub', { n: o.tickets })}</div>
      ) : null}
      {done ? (
        <div className="row g8 f13 t2 aic-ask aic-offer-done">
          <CheckBoldIcon width={14} height={14} strokeWidth={2.6} />
          <span>{t(`offer.${o.kind}.done`)}</span>
          {skill && openSkill ? (
            <button
              type="button"
              className="f12 w6 wb-link rv-plain"
              onClick={() => openSkill(skill)}
            >
              {t('offer.skill.open')}
            </button>
          ) : null}
        </div>
      ) : (
        <div className="row g8 aic-ask">
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => void answer(true)}
          >
            {t(`offer.${o.kind}.yes`)}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => void answer(false)}
          >
            {t(o.kind === 'skill' ? 'offer.later' : 'offer.together.no')}
          </button>
        </div>
      )}
      {error ? (
        <div className="wb-err aic-ask" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

/** 先列两件，多的折起来 */
const SHOWN = 2;

function ShareCard(p: { o: AiShareOffer; world: OfferWorld }) {
  const t = useT();
  const { o, world: w } = p;
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [all, setAll] = useState(o.items.length <= SHOWN + 1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SharedMemories['items'] | null>(null);
  const on = o.items.filter((x) => !off.has(x.memory_id));
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(failureOf(e).message ?? t('teach.failed'));
    } finally {
      setBusy(false);
    }
  };
  const go = () =>
    run(async () => {
      const r = await w.calls.shareMemories({
        items: on.map((x) => ({
          memory_id: x.memory_id,
          rev: x.rev,
          ...(texts[x.memory_id] ? { text: texts[x.memory_id] } : {}),
        })),
        declined: [...off],
      });
      setResult(r.items);
      w.onDone(o);
    });
  const later = () =>
    run(async () => {
      // 一件都不留就是都不用再问
      if (on.length) await w.calls.answerOffer({ id: o.id, yes: false });
      else await w.calls.shareMemories({ items: [], declined: [...off] });
      w.onGone();
    });
  const flip = (id: string) =>
    setOff((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const textOf = (id: string) => texts[id] ?? o.items.find((x) => x.memory_id === id)?.text ?? '';

  if (result) {
    const active = result.filter((x) => x.state === 'active');
    const pending = result.filter((x) => x.state === 'pending');
    const row = (key: string, icon: ReactNode, title: string, sub?: string) => (
      <div key={key} className="row g8 rq-row">
        {icon}
        <div className="col grow aic-taught-txt">
          <span className="f13 w6">{title}</span>
          {sub ? <span className="f12 t3">{sub}</span> : null}
        </div>
      </div>
    );
    const ic = { width: 14, height: 14, strokeWidth: 2.6 };
    return (
      <div className="card col g10 aic-taught">
        {active.length
          ? row(
              'on',
              <CheckBoldIcon className="is-ok" {...ic} />,
              t('offer.share.done', { n: active.length }),
            )
          : null}
        {pending.length
          ? row(
              'wait',
              <ClockIcon className="is-wait" {...ic} />,
              t('offer.share.waiting', {
                n: pending.length,
                who: namesOf([...new Set(pending.flatMap((x) => x.deciders))], t),
              }),
            )
          : null}
        {result
          .filter((x) => x.refused)
          .map((x) =>
            row(
              x.memory_id,
              <WarnIcon className="is-wait" {...ic} />,
              t('offer.share.refused', { text: textOf(x.memory_id) }),
              x.refused!.message,
            ),
          )}
      </div>
    );
  }

  const shown = all ? o.items : o.items.slice(0, SHOWN);
  return (
    <div className="card col aic-taught aic-share">
      <div className="row g8 aic-share-h">
        <span className="aic-taught-ic">
          <BookIcon width={13} height={13} />
        </span>
        <span className="f14 w7 grow">{t('offer.share.title', { n: o.items.length })}</span>
        <span className="f12 t3">{t('offer.share.limit')}</span>
      </div>
      {shown.map((x) => {
        const id = x.memory_id;
        const checked = !off.has(id);
        return editing === id ? (
          <EditText
            key={id}
            text={textOf(id)}
            max={LESSON_TEXT_MAX}
            hint={t('offer.share.edit_hint')}
            error={null}
            busy={false}
            onUnused={w.onRemembered}
            onSave={(text) => {
              setTexts((s) => ({ ...s, [id]: text }));
              setEditing(null);
            }}
            onClose={() => setEditing(null)}
          />
        ) : (
          <div key={id} className="row g10 aic-share-row">
            <button
              type="button"
              role="checkbox"
              aria-checked={checked}
              aria-label={textOf(id)}
              className={`cc-checkbox${checked ? ' is-checked' : ''}`}
              disabled={busy}
              onClick={() => flip(id)}
            >
              {checked ? <CheckIcon width={12} height={12} /> : null}
            </button>
            <span className={`f13 grow${checked ? '' : ' t3'}`} onClick={() => !busy && flip(id)}>
              {textOf(id)}
            </span>
            <button
              type="button"
              className="f12 t3 rv-plain"
              disabled={busy}
              onClick={() => setEditing(id)}
            >
              {t('remembered.edit')}
            </button>
          </div>
        );
      })}
      {all ? null : (
        <button
          type="button"
          className="f12 t3 rv-plain aic-share-more"
          onClick={() => setAll(true)}
        >
          {t('offer.share.more', { n: o.items.length - SHOWN })}
        </button>
      )}
      {error ? (
        <div className="wb-err" role="alert">
          {error}
        </div>
      ) : null}
      <div className="row g8 rq-foot">
        <span className="f12 t3 grow">{t('offer.share.foot')}</span>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={busy}
          onClick={() => void later()}
        >
          {t('offer.later')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={busy || editing !== null || !on.length}
          onClick={() => void go()}
        >
          {t('offer.share.go', { n: on.length })}
        </button>
      </div>
    </div>
  );
}

export const OfferBlock = (p: { o: AiOffer; world: OfferWorld; who: ReactNode }) =>
  p.o.kind === 'share' ? (
    <ShareCard o={p.o} world={p.world} />
  ) : (
    <AskLine o={p.o} world={p.world} who={p.who} />
  );
