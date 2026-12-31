// AI 同事的确认卡（01「确认卡」；定稿图 PC-AI同事-确认卡；06 §16.10、§16.11、D10）：要做什么、读过外部内容、
// 分行字段、自动审查没结论、AI 说明、以后都允许、验证本人；答过的卡收成一行；话题右栏的「这个话题今天」「处理过的卡」。
import type {
  AiActionTier,
  AiApprovalCard,
  AiCardItem,
  AiItem,
  AiSessionGuard,
  AiSettledCard,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  EyeIcon,
  MessageIcon,
  ServerIcon,
  ShieldIcon,
  SparkleIcon,
  TerminalIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { createContext, Fragment, useContext, useState, type ReactNode } from 'react';
import type { AiDecision } from './ai-data.ts';
import { hm } from './intake-parts.tsx';
import { shortTime } from './ticket-map.ts';

/** 有这个词条用它，没有用备用的（原因、工具名可能比词条多） */
/** 「做了一步」的说法：改了东西的说改了什么，看附件时说看的是哪一个 */
export const toolLabel = (t: Translate, tool: AiItem['tool']) =>
  tool?.did
    ? tool.did
    : tool?.about
      ? t('aic.tool.saw', { name: tool.about })
      : tOr(t, `aic.tool.${tool?.name ?? ''}`, 'aic.tool.other');

export const tOr = (
  t: Translate,
  key: string,
  other: string,
  v?: Record<string, string | number>,
) => {
  const s = t(key, v);
  return s === key ? t(other, v) : s;
};

/**
 * 在这台电脑上验证本人（宿主的 userPresence，macOS 触控 ID）。没有这项能力时为 null，要验证本人的卡
 * 在这台电脑上不能批，去手机上确认。
 */
export const AiVerifyMe = createContext<
  ((reason: string) => Promise<'ok' | 'failed' | 'unavailable'>) | null
>(null);

const TIER: Record<AiActionTier, { c: string; i: ReactNode }> = {
  read: { c: 'is-green', i: <EyeIcon width={14} height={14} /> },
  workspace: { c: 'is-gray', i: <TerminalIcon width={14} height={14} /> },
  beyond: { c: 'is-gray', i: <ServerIcon width={14} height={14} /> },
  external_write: { c: 'is-blue', i: <MessageIcon width={14} height={14} /> },
  irreversible: { c: 'is-red', i: <AlertIcon width={14} height={14} /> },
};

const validText = (t: Translate, expiresAt: string) => {
  const left = Math.max(0, Math.round((Date.parse(expiresAt) - Date.now()) / 60_000));
  return left >= 120
    ? t('aic.card.valid_h', { n: Math.round(left / 60) })
    : t('aic.card.valid_m', { n: Math.max(1, left) });
};

const sourcesText = (t: Translate, c: AiApprovalCard) =>
  c.taint_sources.map((s) => t(`aic.taint.${s}`)).join(t('rt.dot'));

/** 一张卡里先列这么多件，其余的点开看 */
const SHOWN = 5;

const CardFields = ({ fields }: { fields: AiApprovalCard['fields'] }) =>
  fields.length ? (
    <div className="aic-fields">
      {fields.map((f, i) => (
        <Fragment key={i}>
          <span className="f13 t3">{f.label}</span>
          <span className="f13 aic-field-v">{f.value}</span>
        </Fragment>
      ))}
    </div>
  ) : null;

/** 好几件事一张卡（10 §4.7）：每件一行，不想做的去掉勾 */
function CardItems(p: {
  items: AiCardItem[];
  skip: string[];
  disabled: boolean;
  onSkip: (skip: string[]) => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const shown = all ? p.items : p.items.slice(0, SHOWN);
  return (
    <div className="col">
      <span className="f12 t3">{t('aic.card.items')}</span>
      {shown.map((x) => {
        const on = !p.skip.includes(x.id);
        return (
          <label key={x.id} className={`row g10 aic-item${on ? '' : ' is-off'}`}>
            <button
              type="button"
              role="checkbox"
              aria-checked={on}
              className={`cc-checkbox${on ? ' is-checked' : ''}`}
              disabled={p.disabled}
              onClick={() => p.onSkip(on ? [...p.skip, x.id] : p.skip.filter((id) => id !== x.id))}
            >
              {on ? <CheckIcon width={10} height={10} strokeWidth={3} /> : null}
            </button>
            <span className="col g4 grow aic-row-txt">
              <span className="row g8 aic-item-hd">
                <span className="f13 w6 grow aic-card-what">{x.description}</span>
                {x.strong_auth ? (
                  <span className="cc-tag cc-tag-r">{t('aic.card.strong_item')}</span>
                ) : null}
              </span>
              {on ? <CardFields fields={x.fields} /> : null}
            </span>
          </label>
        );
      })}
      {shown.length < p.items.length ? (
        <button
          type="button"
          className="f13 w6 wb-link rv-plain aic-item-more"
          onClick={() => setAll(true)}
        >
          {t('aic.card.more_items', { n: p.items.length - shown.length })}
        </button>
      ) : null}
    </div>
  );
}

/** 等人确认的卡：要做什么、字段是系统写的，AI 自己的话单独标「AI 说明」 */
export function AiCard(p: {
  card: AiApprovalCard;
  onDecide: (d: AiDecision) => Promise<string | null>;
}) {
  const t = useT();
  const verifyMe = useContext(AiVerifyMe);
  const c = p.card;
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [skip, setSkip] = useState<string[]>([]);
  const several = c.items.length > 0;
  const chosen = c.items.filter((x) => !skip.includes(x.id));
  // 要验证本人的都去掉了，就不用验证
  const strongAuth = several ? chosen.some((x) => x.strong_auth) : c.strong_auth;
  const title = several ? t('aic.card.title_n', { n: c.items.length }) : c.description;
  const tainted = c.taint_sources.length > 0;
  const go = async (decision: AiDecision['decision'], remember = false) => {
    setBusy(true);
    setNote(null);
    try {
      let strong = false;
      if (decision === 'approved' && strongAuth) {
        const v = verifyMe
          ? await verifyMe(t('aic.card.verify_reason', { what: c.description }))
          : 'unavailable';
        if (v === 'unavailable') return setNote(t('aic.card.verify_none'));
        if (v === 'failed') return setNote(t('aic.card.verify_failed'));
        strong = true;
      }
      setNote(
        await p.onDecide({
          decision,
          ...(remember ? { remember: true } : {}),
          ...(strong ? { strong_auth: true } : {}),
          ...(decision === 'approved' && skip.length ? { skip } : {}),
        }),
      );
    } catch {
      setNote(t('aic.refused.other'));
    } finally {
      setBusy(false);
    }
  };
  const ic = TIER[c.tier];
  return (
    <div className={`card aic-card${tainted ? ' is-taint' : ''}`}>
      <div className="row g10 aic-card-hd">
        <span className={`aic-card-ic ${ic.c}`}>{ic.i}</span>
        <span className="f15 w7 grow aic-card-what">{title}</span>
        <span className="f12 t3 aic-card-when">
          {hm(c.created_at)}
          {t('rt.dot')}
          {validText(t, c.expires_at)}
        </span>
      </div>
      {tainted ? (
        <div className="col g4 aic-taint">
          <span className="row g6 f13 w7">
            <WarnIcon width={14} height={14} />
            {t('aic.card.taint')}
          </span>
          <span className="f12 t2 aic-taint-read">
            {t('aic.card.taint_read', { what: sourcesText(t, c) })}
          </span>
        </div>
      ) : null}
      {c.total !== null ? (
        <div className="row g6 f13 w6 aic-warn aic-card-line">
          <WarnIcon width={14} height={14} />
          {t('aic.card.total', { n: c.total })}
        </div>
      ) : null}
      {several ? (
        <CardItems items={c.items} skip={skip} disabled={busy} onSkip={setSkip} />
      ) : (
        <CardFields fields={c.fields} />
      )}
      {c.review_failed ? (
        <div className="row g6 f12 t2 aic-card-line">
          <ShieldIcon width={13} height={13} />
          {t('aic.card.review_failed')}
        </div>
      ) : null}
      {c.unexamined && c.rationale ? (
        <div className="f12 t3 aic-card-line">{t('aic.card.unexamined')}</div>
      ) : null}
      <div className="row g8 aic-card-ft">
        <span className="row g6 f12 grow aic-why">
          {c.rationale ? (
            <>
              <SparkleIcon width={12} height={12} />
              <span className="aic-why-txt">{t('aic.card.why', { text: c.rationale })}</span>
            </>
          ) : c.unexamined ? (
            <span className="t3">{t('aic.card.unexamined')}</span>
          ) : null}
        </span>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={busy}
          onClick={() => void go('denied')}
        >
          {t('aic.card.deny')}
        </button>
        {c.can_remember ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={busy}
            onClick={() => void go('approved', true)}
          >
            {t('aic.card.remember')}
          </button>
        ) : null}
        <button
          type="button"
          className={`cc-btn cc-btn-sm ${strongAuth ? 'cc-btn-danger-solid' : 'cc-btn-pri'}`}
          disabled={busy || (several && !chosen.length)}
          onClick={() => void go('approved')}
        >
          {t(
            strongAuth
              ? 'aic.card.approve_strong'
              : several
                ? 'aic.card.approve_n'
                : c.can_remember
                  ? 'aic.card.approve_once'
                  : c.tier === 'external_write'
                    ? 'aic.card.approve_send'
                    : 'aic.card.approve',
            { n: chosen.length },
          )}
        </button>
      </div>
      {note ? <div className="f12 aic-warn aic-card-line">{note}</div> : null}
      {c.can_remember ? (
        <div className="f12 t3 aic-card-note">{t('aic.card.remember_note')}</div>
      ) : null}
    </div>
  );
}

/** 答复卡以后给人看的一句；null 表示这次算数 */
export function decidedNote(
  out: { status: string; decided_by_name: string | null },
  t: Translate,
): string | null {
  if (out.status === 'done') return null;
  if (out.decided_by_name) return t('aic.card.by', { name: out.decided_by_name });
  return tOr(t, `aic.card.gone.${out.status}`, 'aic.card.gone.other');
}

/** 状态：已确认、已在手机上确认、已用登录钥匙确认、已取消、已过期、已作废 */
const settledState = (t: Translate, c: AiSettledCard) =>
  c.status === 'approved' && (c.decided_via === 'mobile' || c.decided_via === 'sdk')
    ? t(`aic.settled.${c.decided_via}`)
    : t(`aic.settled.${c.status}`);

/** 做成没有：已执行；没做的写为什么；取消的没有 */
const settledTail = (t: Translate, c: AiSettledCard) => {
  if (c.status === 'voided')
    return t('aic.settled.not_done', {
      why: tOr(t, `aic.void.${c.void_reason}`, 'aic.void.other'),
    });
  if (c.status === 'expired') return t('aic.settled.not_done', { why: t('aic.void.expired') });
  if (c.status === 'denied') return null;
  return t(`aic.settled.outcome.${c.outcome ?? 'pending'}`);
};

/** 对话里那一行的右边：谁几点 · 已执行；没做的只写为什么 */
const settledResult = (t: Translate, c: AiSettledCard) =>
  [
    c.status === 'voided' || c.status === 'expired'
      ? null
      : [c.decided_by_name, hm(c.at)].filter(Boolean).join(' '),
    settledTail(t, c),
  ]
    .filter(Boolean)
    .join(t('rt.dot'));

const SettledIcon = ({ c }: { c: AiSettledCard }) =>
  c.status === 'approved' ? (
    <CheckIcon width={13} height={13} />
  ) : c.status === 'expired' ? (
    <ClockIcon width={13} height={13} />
  ) : (
    <CloseIcon width={13} height={13} />
  );

/** 对话里答过的卡收成一行 */
export function AiSettledRow({ c }: { c: AiSettledCard }) {
  const t = useT();
  const ok = c.status === 'approved';
  return (
    <div className={`row g8 aic-settled${ok ? ' is-ok' : ''}`}>
      <span className="row g6 f13 w6 aic-settled-st">
        <SettledIcon c={c} />
        {settledState(t, c)}
      </span>
      <span className="f13 w7 grow ell">{c.description}</span>
      <span className="f12 t3">{settledResult(t, c)}</span>
    </div>
  );
}

/** 话题右栏：这个话题今天，底部「看被拦记录 ›」 */
export function AiGuardToday(p: { guard: AiSessionGuard; onBlocked?: () => void }) {
  const t = useT();
  const g = p.guard.today;
  const row = (k: string, n: number, bad = false) => (
    <div className="wb-kv">
      <span className="t2">{t(`aic.today.${k}`)}</span>
      <span className={`f13 w6${bad && n ? ' cn-bad' : ''}`}>{t('aic.today.n', { n })}</span>
    </div>
  );
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('aic.today.title')}</div>
      {row('direct', g.direct)}
      {row('auto_review', g.auto_review)}
      {row('people', g.people)}
      {row('blocked', g.blocked, true)}
      <div className="f12 t3 aic-today-foot">{t('aic.today.foot')}</div>
      {p.onBlocked ? (
        <button type="button" className="row g4 f13 w6 wb-link rv-plain" onClick={p.onBlocked}>
          {t('aic.today.blocked_link')}
          <ChevronRightIcon width={12} height={12} />
        </button>
      ) : null}
    </div>
  );
}

/** 话题右栏：处理过的卡 */
export function AiSettledCards({ items }: { items: AiSettledCard[] }) {
  const t = useT();
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('aic.settled.title')}</div>
      {items.map((c, i) => (
        <div key={c.id} className={`row g10 aic-dec${i ? ' is-sep' : ''}`}>
          <span className={`aic-settled-ic${c.status === 'approved' ? ' is-ok' : ''}`}>
            <SettledIcon c={c} />
          </span>
          <span className="col grow aic-row-txt">
            <span className="f13 w6 ell">{c.description}</span>
            <span className="f12 t3 ell">
              {[settledState(t, c), shortTime(c.at, t), settledTail(t, c)]
                .filter(Boolean)
                .join(t('rt.dot'))}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** 右栏「等你决定」里一张卡的小字：只能你点 · 读过外部内容 / 自动审查转给你 · 24 小时内有效 */
export function cardSub(t: Translate, c: AiApprovalCard) {
  return [
    c.taint_sources.length ? t('aic.card.sub.only_you') : null,
    c.taint_sources.length ? t('aic.card.sub.tainted') : null,
    c.review_failed ? t('aic.card.sub.review_failed') : null,
    c.taint_sources.length ? null : validText(t, c.expires_at),
  ]
    .filter(Boolean)
    .join(t('rt.dot'));
}

export { TIER as AI_TIER_ICON };

import { UiLayout } from '@cloudcraft/ui-spec-react';
import type { LayoutDraftCard } from '@cloudcraft/core-protocol';
export function DraftCard({
  card,
  busy,
  open,
  save,
}: {
  card: LayoutDraftCard;
  busy: boolean;
  open: () => void;
  save: () => void;
}) {
  const t = useT();
  // 改的是事项页：没有一整张能画的卡，写清改了哪几样
  const changes = card.changes;
  if (!card.view.spec && !changes)
    return <div className="cc-uis-old">{t('error.layout.draft_not_found')}</div>;
  return (
    <section className="cc-card cc-uis">
      <div className="cc-uis-hd">
        <span className="cc-uis-ic is-team">
          <SparkleIcon />
        </span>
        <span className="cc-uis-title">{card.note || t('ly.' + card.slot)}</span>
        <span className="cc-uis-low">{t('ly.draft')}</span>
      </div>
      {changes ? (
        <div className="col g4 f13">
          {changes.map((x) => (
            <span key={x}>{x}</span>
          ))}
          <span className="t3 f12">{t('ip.draft_note')}</span>
        </div>
      ) : (
        <>
          <UiLayout view={card.view} busy />
          <div className="cc-uis-foot">
            <CheckIcon />
            {t('ly.draft_source')}
          </div>
        </>
      )}
      {!card.can_save && <div className="cc-uis-old">{t('error.layout.forbidden')}</div>}
      {card.saved_no !== null && (
        <div className="cc-uis-foot">
          <CheckIcon />
          {t('ly.draft_saved_as', { n: card.saved_no })}
        </div>
      )}
      <div className="cc-uis-fa">
        <button className="cc-btn cc-btn-sm cc-btn-sec" disabled={!card.can_save} onClick={open}>
          {t(changes ? 'ip.draft_open' : 'ly.draft_open')}
        </button>
        <button
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={busy || !card.can_save || card.saved_no !== null}
          onClick={save}
        >
          {t(changes ? 'ip.draft_use' : 'ly.save')}
        </button>
      </div>
    </section>
  );
}
