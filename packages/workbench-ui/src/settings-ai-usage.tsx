// 设置 → 全局 AI「用量和上限」（docs/10 §12.5、§12.8；定稿图 PC-设置-全局AI-用量和上限、-AI用量、-改用量和上限）：
// 整个空间每月、每个人每天最多用多少，没人在等的活同时最多做几件；每天、每个人用了多少只有管理员看得到。
import { AI_TOKENS_MAX, type AiLimits, type AiUsageView } from '@cloudcraft/core-protocol';
import {
  BookIcon,
  Card,
  CloseIcon,
  ScrollArea,
  resolveLocale,
  useLocalePref,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import { SmallDialog, type PlatformCalls } from './settings-parts.tsx';

const WAN = 10_000;
/** 到这个比例变成橙色，和提醒管理员的一样 */
const NEAR = 0.8;

/** 2,460 万、1.2 亿（英文 24.6M）；不到一万写原数 */
function useTokenText() {
  const locale = resolveLocale(useLocalePref().pref);
  return (n: number) =>
    new Intl.NumberFormat(locale, {
      notation: 'compact',
      // 几千万写到万为止，别的留一位小数
      maximumFractionDigits: locale === 'zh-CN' && n >= 10 * WAN && n < WAN * WAN ? 0 : 1,
      useGrouping: true,
    })
      .formatToParts(n)
      .map((x) => (x.type === 'compact' && locale === 'zh-CN' ? ` ${x.value}` : x.value))
      .join('');
}

function Bar({ part, near }: { part: number; near?: boolean }) {
  return (
    <span className={`aiu-bar${near ? ' is-near' : ''}`}>
      <i style={{ width: `${Math.min(100, Math.max(0, part * 100))}%` }} />
    </span>
  );
}

/** 谁都能看上限，用了多少只有管理员看得到；上限变了跟着重读 */
export function AiUsageCard(p: {
  platform: PlatformCalls;
  limits: AiLimits;
  edit: boolean;
  onEdit: (used: number | null) => void;
  onLog: () => void;
}) {
  const t = useT();
  const tokenText = useTokenText();
  const { platform, limits, edit } = p;
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    if (!edit) return;
    let live = true;
    // 读不到就只显示上限，点「看每天和每个人」会说清楚为什么
    platform.aiUsage().then(
      (u) => live && setUsed(u.month.input + u.month.output),
      () => live && setUsed(null),
    );
    return () => {
      live = false;
    };
  }, [platform, edit, limits]);
  const max = limits.month_tokens ?? 0;
  const day = limits.person_day_tokens ?? 0;
  const row = (k: string, v: ReactNode, bar?: ReactNode) => (
    <div key={k} className="col g6 aiu-row">
      <div className="row g8">
        <span className="f13 w6">{t(`aiu.${k}`)}</span>
        <span className="f12 t3 grow ell">{t(`aiu.${k}.d`)}</span>
        <span className="f13 aiu-v">{v}</span>
      </div>
      {bar}
    </div>
  );
  const most = max ? tokenText(max) : t('aiu.none');
  return (
    <Card style={{ padding: '12px 16px 6px' }}>
      <div className="row g8" style={{ marginBottom: 6 }}>
        <span className="wb-sec grow">{t('aiu')}</span>
        <span className="f12 t3">{t('aiu.unit')}</span>
        {edit ? (
          <>
            <button type="button" className="ob-lnk f12" onClick={p.onLog}>
              {t('aiu.see')}
            </button>
            <button type="button" className="ob-lnk f12" onClick={() => p.onEdit(used)}>
              {t('ai.edit')}
            </button>
          </>
        ) : null}
      </div>
      {row(
        'month',
        used === null ? (
          <b className="w7">{most}</b>
        ) : (
          <>
            <b className="w7">{tokenText(used)}</b> <span className="t3">/ {most}</span>
          </>
        ),
        max && used !== null ? <Bar part={used / max} near={used / max >= NEAR} /> : null,
      )}
      {row('day', <b className="w7">{day ? tokenText(day) : t('aiu.none')}</b>)}
      {row('at_once', <b className="w7">{t('aiu.jobs', { n: limits.at_once ?? 0 })}</b>)}
    </Card>
  );
}

const MOST = {
  month_tokens: AI_TOKENS_MAX / WAN,
  person_day_tokens: AI_TOKENS_MAX / WAN,
  at_once: 100,
} as const;
type Key = keyof typeof MOST;
const KEYS = Object.keys(MOST) as Key[];

export function AiUsageDialog(p: {
  limits: AiLimits;
  used: number | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (v: AiLimits) => void;
}) {
  const t = useT();
  const tokenText = useTokenText();
  const shown = (k: Key) => {
    const n = p.limits[k] ?? 0;
    return k === 'at_once' ? String(n) : n ? String(n / WAN) : '';
  };
  const [v, setV] = useState<Record<Key, string>>({
    month_tokens: shown('month_tokens'),
    person_day_tokens: shown('person_day_tokens'),
    at_once: shown('at_once'),
  });
  const ok = (k: Key) => {
    const n = Number(v[k]);
    if (k === 'at_once') return Number.isInteger(n) && n >= 1 && n <= MOST[k];
    return !v[k].trim() || (n > 0 && n <= MOST[k]);
  };
  const hint = (k: Key) =>
    k === 'at_once' || !ok(k)
      ? t('ai.lim.range', { min: 1, max: MOST[k].toLocaleString('zh-CN') })
      : [
          t('aiu.empty'),
          k === 'month_tokens' && p.used !== null ? t('aiu.used', { n: tokenText(p.used) }) : null,
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <SmallDialog
      title={t('aiu.title')}
      body={
        <div className="col g12" style={{ marginTop: 12 }}>
          {KEYS.map((k) => (
            <label key={k} className="col">
              <span className="wb-flabel">{t(`aiu.${k}`)}</span>
              <span className="cc-input" aria-invalid={!ok(k)}>
                <input
                  inputMode="decimal"
                  aria-label={t(`aiu.${k}`)}
                  value={v[k]}
                  placeholder={k === 'at_once' ? undefined : t('aiu.none')}
                  onChange={(e) => setV({ ...v, [k]: e.target.value })}
                />
                <span className="f12 t3">{t(k === 'at_once' ? 'aiu.job' : 'aiu.wan')}</span>
              </span>
              <span className={`f12 ${ok(k) ? 't3' : 'cn-bad'}`} style={{ marginTop: 4 }}>
                {hint(k)}
              </span>
            </label>
          ))}
        </div>
      }
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!KEYS.every(ok)}
      error={p.error}
      onClose={p.onClose}
      onSubmit={() =>
        p.onSave({
          ...p.limits,
          month_tokens: Math.round(Number(v.month_tokens) * WAN),
          person_day_tokens: Math.round(Number(v.person_day_tokens) * WAN),
          at_once: Number(v.at_once),
        })
      }
    />
  );
}

/** AI 用量：这个月、最近 30 天每天、每个人、用在哪 */
export function AiUsageDrawer(p: { platform: PlatformCalls; onClose: () => void }) {
  const t = useT();
  const tokenText = useTokenText();
  const [u, setU] = useState<AiUsageView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    p.platform.aiUsage().then(
      (x) => live && setU(x),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [p.platform]);
  const total = (k: 'input' | 'output' | 'cache_read') => (
    <div className="col grow aiu-tot">
      <span className="f12 t3">{t(`aiu.log.${k}`)}</span>
      <span className="f15 w7">{tokenText(u!.month[k])}</span>
    </div>
  );
  const table = (
    title: string,
    first: string,
    rows: { name: string; today: number; month: number }[],
  ) => (
    <section className="col">
      <span className="wb-sec" style={{ marginBottom: 8 }}>
        {title}
      </span>
      <div className="aiu-line f12 t3 w6 is-head">
        <span>{first}</span>
        <span>{t('aiu.log.today')}</span>
        <span>{t('aiu.log.month')}</span>
        <span />
      </div>
      {rows.map((x, i) => (
        <div key={i} className="aiu-line f13">
          <span className="w6 ell">{x.name}</span>
          <span>{tokenText(x.today)}</span>
          <span className="w6">{tokenText(x.month)}</span>
          <Bar part={rows[0]!.month ? x.month / rows[0]!.month : 0} />
        </div>
      ))}
    </section>
  );
  const top = u ? Math.max(1, ...u.days.map((d) => d.tokens)) : 1;
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-drawer" role="dialog" aria-modal="true" style={{ width: 640 }}>
        <div className="cc-drawer-hd">
          <span className="aig-drw-ic aiu-ic">
            <BookIcon width={17} height={17} />
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <span className="aig-drw-title">{t('aiu.log')}</span>
            <div className="f12 t3 ell" style={{ marginTop: 2 }}>
              {t('aiu.log.sub')}
            </div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd" style={{ gap: 18, overflow: 'visible' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {!u && !error ? <div className="f13 t3">{t('set.loading')}</div> : null}
            {u ? (
              <>
                <section className="col g8">
                  <span className="wb-sec">{t('aiu.log.month')}</span>
                  <div className="row g8">
                    {total('input')}
                    {total('output')}
                    {total('cache_read')}
                  </div>
                </section>
                <section className="col g8">
                  <div className="row">
                    <span className="wb-sec grow">{t('aiu.log.days')}</span>
                    <span className="f12 t3">{t('aiu.log.days30')}</span>
                  </div>
                  <div className="aiu-days">
                    {u.days.map((d) => (
                      <i
                        key={d.day}
                        title={`${d.day.slice(5)} · ${tokenText(d.tokens)}`}
                        style={{ height: `${(d.tokens / top) * 100}%` }}
                      />
                    ))}
                  </div>
                  <div className="row f11 t3">
                    <span className="grow">{u.days[0]?.day.slice(5)}</span>
                    <span>
                      {t('aiu.log.today_n', { n: tokenText(u.days.at(-1)?.tokens ?? 0) })}
                    </span>
                  </div>
                </section>
                {u.people.length ? (
                  <>
                    {table(
                      t('aiu.log.people'),
                      t('aiu.log.name'),
                      u.people.map((x) => ({ ...x, name: x.name ?? t('aiu.log.team') })),
                    )}
                    {table(
                      t('aiu.log.where'),
                      t('aiu.log.what'),
                      u.sources.map((x) => ({ ...x, name: t(`aiu.src.${x.source}`) })),
                    )}
                  </>
                ) : (
                  <div className="f13 t3">{t('aiu.log.none')}</div>
                )}
              </>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
