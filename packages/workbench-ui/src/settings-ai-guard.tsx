// 设置 → 全局 AI → AI 同事能做什么（定稿图 PC-设置-全局AI-AI同事能做什么、PC-设置-全局AI-被拦记录；01 §10.5；
// 06 §16.2 D10、§16.11）：主栏三块（能做的事、动作分几档、自动审查），右栏这周 / 最近被拦的 / 放行规则，
// 和被拦记录抽屉。
import {
  AI_ACTION_TIERS,
  AI_CAPABILITIES,
  AI_GUARD_DEFAULTS,
  AI_TIER_MODES,
  type AiActionTier,
  type AiBlockedItem,
  type AiBlockedList,
  type AiGuard,
  type AiGuardView,
  type AiTierMode,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  Card,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  EyeIcon,
  HelpIcon,
  LockIcon,
  Pick,
  RocketIcon,
  ScrollArea,
  SendIcon,
  ServerIcon,
  ShieldIcon,
  useT,
  WarnIcon,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { hm } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';
import { shortTime } from './ticket-map.ts';

const TIER: Record<AiActionTier, { icon: ReactNode; ink: string }> = {
  read: { icon: <EyeIcon width={12} height={12} />, ink: 'var(--ink-green)' },
  workspace: { icon: <CodeIcon width={12} height={12} />, ink: 'var(--ink-green)' },
  beyond: { icon: <ServerIcon width={12} height={12} />, ink: 'var(--ink-blue)' },
  external_write: { icon: <SendIcon width={12} height={12} />, ink: 'var(--ink-orange)' },
  irreversible: { icon: <WarnIcon width={12} height={12} />, ink: 'var(--ink-red)' },
};

/** 今天 11:02、昨天 16:40、12-12 */
const when = (t: Translate, iso: string) => {
  const s = shortTime(iso, t);
  return s === hm(iso) ? t('aig.today', { hm: s }) : s;
};

const n = (v: number) => v.toLocaleString('en-US');

/** 全局 AI 页的「AI 同事能做什么」：读一次，改了就换成服务端回来的 */
export function useAiGuard(platform: PlatformCalls) {
  const [view, setView] = useState<AiGuardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    () => platform.aiGuard().then(setView, (e) => setError(errText(e))),
    [platform],
  );
  useEffect(() => void load(), [load]);
  const run = async (fn: () => Promise<AiGuardView>) => {
    setBusy(true);
    setError(null);
    try {
      setView(await fn());
    } catch (e) {
      setError(errText(e));
      void load();
    } finally {
      setBusy(false);
    }
  };
  return {
    view,
    error,
    busy,
    reload: load,
    save: (guard: AiGuard) =>
      view ? run(() => platform.saveAiGuard({ rev: view.rev, guard })) : Promise.resolve(),
    revoke: (id: string) => run(() => platform.revokeAiRule(id)),
  };
}
export type AiGuardState = ReturnType<typeof useAiGuard>;

function Head(p: { title: string; sub: string }) {
  return (
    <div className="row g8" style={{ marginBottom: 2 }}>
      <span className="wb-sec grow">{p.title}</span>
      <span className="f12 t3">{p.sub}</span>
    </div>
  );
}

/** 主栏三块 */
export function AiGuardCards({ g }: { g: AiGuardState }) {
  const t = useT();
  const v = g.view;
  if (!v) return null;
  const guard = v.guard;
  const edit = v.can_edit && !g.busy;
  const set = (patch: Partial<AiGuard>) => void g.save({ ...guard, ...patch });
  const looser = AI_ACTION_TIERS.filter(
    (k) =>
      AI_TIER_MODES.indexOf(guard.tiers[k]) < AI_TIER_MODES.indexOf(AI_GUARD_DEFAULTS.tiers[k]),
  );
  return (
    <>
      <Card className={guard.read_only ? 'aig-on' : ''} style={{ padding: '12px 16px 4px' }}>
        <div className="row g12 aig-look">
          <div className="col grow aig-txt">
            <span className="wb-sec">{t('aig.read_only')}</span>
            <span className="f12 t3">{t('aig.read_only.sub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={guard.read_only}
            aria-label={t('aig.read_only')}
            disabled={!edit}
            className={`cc-switch${guard.read_only ? ' on' : ''}`}
            onClick={() => set({ read_only: !guard.read_only })}
          />
        </div>
        {guard.read_only ? (
          <div className="row g6 f12 aig-orange aig-foot">
            <WarnIcon width={12} height={12} />
            {t('aig.read_only.on')}
          </div>
        ) : null}
        <div className="row g12 aig-row">
          <div className="col grow aig-txt">
            <span className="f13 w6">{t('aig.max_changes')}</span>
            <span className="f12 t3">{t('aig.max_changes.sub')}</span>
          </div>
          <span className="row g6 f13 aig-stop">
            <NumberBox
              key={`${v.rev}:c`}
              label={t('aig.max_changes')}
              value={guard.max_changes}
              max={200}
              disabled={!edit}
              onSave={(x) => set({ max_changes: x })}
            />
            {t('aig.max_changes.unit')}
          </span>
        </div>
        <div className="row g12 aig-row">
          <div className="col grow aig-txt">
            <span className="f13 w6">{t('aig.ask_from')}</span>
            <span className="f12 t3">{t('aig.ask_from.sub')}</span>
          </div>
          <span className="row g6 f13 aig-stop">
            <NumberBox
              key={`${v.rev}:a`}
              label={t('aig.ask_from')}
              value={guard.ask_from}
              min={2}
              max={200}
              disabled={!edit}
              onSave={(x) => set({ ask_from: x })}
            />
            {t('aig.max_changes.unit')}
          </span>
        </div>
      </Card>
      <Card style={{ padding: '12px 16px 4px' }}>
        <Head title={t('aig.caps')} sub={t('aig.caps.sub')} />
        <div className="aig-caps">
          {AI_CAPABILITIES.map((c) => (
            <div key={c} className="row g12 aig-cap">
              <div className="col grow aig-txt">
                <span className="f13 w6">{t(`aig.cap.${c}`)}</span>
                <span className="f12 t3 ell">{t(`aig.cap.${c}.sub`)}</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={guard.capabilities[c]}
                aria-label={t(`aig.cap.${c}`)}
                disabled={!edit}
                className={`cc-switch${guard.capabilities[c] ? ' on' : ''}`}
                onClick={() =>
                  set({ capabilities: { ...guard.capabilities, [c]: !guard.capabilities[c] } })
                }
              />
            </div>
          ))}
        </div>
      </Card>
      <Card style={{ padding: '12px 16px 4px' }}>
        <Head title={t('aig.tiers')} sub={t('aig.tiers.sub')} />
        {AI_ACTION_TIERS.map((k) => (
          <div key={k} className="row g12 aig-tier">
            <span className="aig-tier-ic" style={{ color: TIER[k].ink }}>
              {TIER[k].icon}
            </span>
            <span className="f13 w6 aig-tier-name">{t(`aig.tier.${k}`)}</span>
            <span className="f12 t3 grow ell aig-txt">{t(`aig.tier.${k}.sub`)}</span>
            <Pick<AiTierMode>
              value={guard.tiers[k]}
              label={t(`aig.tier.${k}`)}
              disabled={!edit}
              style={{ width: 168, flex: 'none' }}
              options={AI_TIER_MODES.map((m) => [m, t(`aig.mode.${m}`)] as const)}
              onChange={(m) => set({ tiers: { ...guard.tiers, [k]: m } })}
            />
          </div>
        ))}
        <div className="row g12 aig-tier">
          <span className="aig-tier-ic" style={{ color: 'var(--text-3)' }}>
            <RocketIcon width={12} height={12} />
          </span>
          <span className="f13 w6 aig-tier-name">{t('aig.tier.release')}</span>
          <span className="f12 t3 grow ell aig-txt">{t('aig.tier.release.sub')}</span>
          <span className="row g6 f12 t3 aig-locked">
            <LockIcon width={12} height={12} />
            {t('aig.mode.never')}
          </span>
        </div>
        {looser.length ? (
          <div className="row g6 f12 aig-orange aig-foot">
            <AlertIcon width={12} height={12} />
            {t('aig.looser', {
              tiers: looser.map((k) => t(`aig.tier.${k}`)).join(t('ik.sep')),
            })}
          </div>
        ) : null}
        <div className="row g6 f12 aig-orange aig-foot">
          <LockIcon width={12} height={12} />
          {t('aig.taint_rule')}
        </div>
      </Card>
      <Card style={{ padding: '12px 16px 4px' }}>
        <Head title={t('aig.review')} sub={t('aig.review.sub')} />
        <div className="row g12 aig-row">
          <div className="col grow aig-txt">
            <span className="f13 w6">{t('aig.review.model')}</span>
            <span className="f12 t3">{t('aig.review.model.sub')}</span>
          </div>
          <input
            key={`${v.rev}:m`}
            className="cc-input cc-input-sm aig-model"
            aria-label={t('aig.review.model')}
            disabled={!edit}
            maxLength={200}
            defaultValue={guard.auto_review.model}
            placeholder={t('aig.review.model.ph')}
            onBlur={(e) => {
              const model = e.target.value.trim();
              if (model !== guard.auto_review.model)
                set({ auto_review: { ...guard.auto_review, model } });
            }}
          />
        </div>
        <div className="row g12 aig-row">
          <div className="col grow aig-txt">
            <span className="f13 w6">{t('aig.review.stop')}</span>
            <span className="f12 t3">{t('aig.review.stop.sub')}</span>
          </div>
          <span className="row g6 f13 aig-stop">
            {t('aig.review.in_a_row')}
            <NumberBox
              key={`${v.rev}:r`}
              label={t('aig.review.in_a_row')}
              value={guard.auto_review.stop_in_a_row}
              max={20}
              disabled={!edit}
              onSave={(x) => set({ auto_review: { ...guard.auto_review, stop_in_a_row: x } })}
            />
            {t('aig.review.of', { n: guard.auto_review.stop_window })}
            <NumberBox
              key={`${v.rev}:w`}
              label={t('aig.review.of', { n: guard.auto_review.stop_window })}
              value={guard.auto_review.stop_in_window}
              max={guard.auto_review.stop_window}
              disabled={!edit}
              onSave={(x) => set({ auto_review: { ...guard.auto_review, stop_in_window: x } })}
            />
            {t('aig.review.times')}
          </span>
        </div>
      </Card>
    </>
  );
}

/** 填个次数：离开输入框时存，不是 1～max 的整数就退回原值 */
function NumberBox(p: {
  label: string;
  value: number;
  min?: number;
  max: number;
  disabled: boolean;
  onSave: (v: number) => void;
}) {
  const [text, setText] = useState(String(p.value));
  return (
    <input
      className="cc-input cc-input-sm aig-num"
      inputMode="numeric"
      aria-label={p.label}
      disabled={p.disabled}
      value={text}
      onChange={(e) => setText(e.target.value.replace(/\D/g, '').slice(0, 3))}
      onBlur={() => {
        const x = Number(text);
        if (Number.isInteger(x) && x >= (p.min ?? 1) && x <= p.max && x !== p.value) p.onSave(x);
        else setText(String(p.value));
      }}
    />
  );
}

/** 右栏：这周、最近被拦的、放行规则 */
export function AiGuardRail(p: { g: AiGuardState; onBlocked: () => void }) {
  const t = useT();
  const v = p.g.view;
  if (!v) return null;
  const kv = (k: string, x: number, bad = false) => (
    <div className="wb-kv">
      <span className="t2">{t(`aig.week.${k}`)}</span>
      <span className={`f13 w6${bad && x ? ' cn-bad' : ''}`}>{t('aig.times', { n: n(x) })}</span>
    </div>
  );
  return (
    <>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('aig.week')}</div>
        {kv('direct', v.week.direct)}
        {kv('auto_review', v.week.auto_review)}
        {kv('people', v.week.people)}
        {kv('blocked', v.week.blocked, true)}
      </Card>
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini row">
          <span className="grow">{t('aig.recent')}</span>
          <button type="button" className="row g4 wb-link rv-plain aig-all" onClick={p.onBlocked}>
            {t('aig.recent.all')}
            <ChevronRightIcon width={11} height={11} />
          </button>
        </div>
        {v.recent_blocked.length ? (
          v.recent_blocked.slice(0, 3).map((b) => (
            <div key={b.id} className="row g8 aig-blk">
              <span className="aig-x">
                <CloseIcon width={13} height={13} strokeWidth={2.4} />
              </span>
              <span className="col grow aig-txt">
                <span className="f13 ell">{b.action}</span>
                <span className="f12 t3 ell">
                  {b.reason}
                  {t('ik.sep')}
                  {when(t, b.created_at)}
                </span>
              </span>
            </div>
          ))
        ) : (
          <div className="f12 t3 aig-none">{t('aig.recent.none')}</div>
        )}
      </Card>
      <Card style={{ padding: '12px 14px 6px' }}>
        <div className="wb-mini">{t('aig.rules')}</div>
        <div className="f12 t3 aig-rules-sub">{t('aig.rules.sub')}</div>
        {v.rules.length ? (
          v.rules.map((r) => (
            <div key={r.id} className="col aig-rule">
              <span className="row g8">
                <span className="mono f12 grow ell" title={r.action}>
                  {r.action}
                </span>
                {r.can_revoke ? (
                  <button
                    type="button"
                    className="f12 wb-link rv-plain"
                    disabled={p.g.busy}
                    onClick={() => void p.g.revoke(r.id)}
                  >
                    {t('aig.rules.revoke')}
                  </button>
                ) : null}
              </span>
              <span className="f12 t3 ell">
                {[r.where, [r.owner_name, when(t, r.created_at)].filter(Boolean).join(' ')]
                  .filter(Boolean)
                  .join(t('ik.sep'))}
              </span>
            </div>
          ))
        ) : (
          <div className="f12 t3 aig-none">{t('aig.rules.none')}</div>
        )}
      </Card>
    </>
  );
}

type Kind = 'all' | 'rule' | 'auto_review';

/** 被拦记录抽屉：最近 30 天，按「全部 / 规则拦的 / 自动审查拒的」分 */
export function AiBlockedDrawer(p: { platform: PlatformCalls; onClose: () => void }) {
  const t = useT();
  const [kind, setKind] = useState<Kind>('all');
  const [list, setList] = useState<AiBlockedList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setList(null);
    p.platform.aiBlocked(kind === 'all' ? {} : { kind }).then(
      (l) => live && setList(l),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [p.platform, kind]);
  const more = async () => {
    if (!list?.next_cursor) return;
    try {
      const next = await p.platform.aiBlocked({
        ...(kind === 'all' ? {} : { kind }),
        cursor: list.next_cursor,
      });
      setList({ ...next, items: [...list.items, ...next.items] });
    } catch (e) {
      setError(errText(e));
    }
  };
  const release = async (b: AiBlockedItem) => {
    setBusy(b.id);
    setError(null);
    try {
      const x = await p.platform.releaseAiBlocked(b.id);
      setList((l) => l && { ...l, items: l.items.map((i) => (i.id === x.id ? x : i)) });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const c = list?.counts;
  const tab = (k: Kind, count: number | undefined) => (
    <button
      key={k}
      type="button"
      className={`cc-tag ${kind === k ? 'cc-tag-b' : 'cc-tag-n'} aig-tab`}
      aria-pressed={kind === k}
      onClick={() => setKind(k)}
    >
      {t(`aig.blocked.${k}`)}
      {count === undefined ? null : ` ${count}`}
    </button>
  );
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-drawer" role="dialog" aria-modal="true" style={{ width: 600 }}>
        <div className="cc-drawer-hd">
          <span className="aig-drw-ic">
            <ShieldIcon width={17} height={17} />
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="row g8">
              <span className="aig-drw-title">{t('aig.blocked')}</span>
              <span className="cc-tag cc-tag-n">{t('aig.blocked.days')}</span>
            </div>
            <div className="f12 t3 ell" style={{ marginTop: 2 }}>
              {t('aig.blocked.sub')}
            </div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd" style={{ gap: 10, overflow: 'visible' }}>
            <div className="row g8">
              {tab('all', c && c.rule + c.auto_review)}
              {tab('rule', c?.rule)}
              {tab('auto_review', c?.auto_review)}
            </div>
            {error ? <div className="ob-err">{error}</div> : null}
            {list && !list.items.length ? (
              <div className="f13 t3 aig-none">{t('aig.blocked.none')}</div>
            ) : null}
            {list?.items.map((b) => (
              <div key={b.id} className="col g6 aig-brow">
                <div className="row g8">
                  <span className="aig-x">
                    <CloseIcon width={14} height={14} strokeWidth={2.4} />
                  </span>
                  <span className="f14 w7 grow ell">{b.action}</span>
                  <span className="f12 t3 aig-when">{when(t, b.created_at)}</span>
                </div>
                <div className="mono f12 t2 ell aig-in" title={b.detail}>
                  {b.detail}
                </div>
                <div className="row g8 aig-in">
                  <span className="f12 t3 grow aig-txt">
                    {[b.reason, b.session_title, b.user_name].filter(Boolean).join(t('ik.sep'))}
                  </span>
                  {!b.can_release ? (
                    <span className="row g6 f12 t3 aig-locked-sm">
                      <LockIcon width={12} height={12} />
                      {t('aig.blocked.cannot')}
                    </span>
                  ) : b.released ? (
                    <span className="f12 st-yes aig-locked-sm">{t('aig.blocked.released')}</span>
                  ) : (
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-sec"
                      disabled={busy === b.id}
                      onClick={() => void release(b)}
                    >
                      {t('aig.blocked.release')}
                    </button>
                  )}
                </div>
              </div>
            ))}
            {list?.has_more ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                style={{ alignSelf: 'center' }}
                onClick={() => void more()}
              >
                {t('aig.blocked.more')}
              </button>
            ) : null}
            <div className="row g6 f12 t3 aig-help">
              <HelpIcon width={13} height={13} />
              <span>{t('aig.blocked.note')}</span>
            </div>
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
