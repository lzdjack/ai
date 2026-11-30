// 设置 → 执行器 → 运行状况 (docs/06 §13.5; design PC-设置-执行器-运行状况): the nine health numbers, each
// against its line; what went past it comes first. The lines themselves are the server's config.
import type { OpsMetric, OpsMetrics } from '@cloudcraft/core-protocol';
import { AlertIcon, Card, ScrollArea, useT, type Translate } from '@cloudcraft/ui-kit';

/** Seconds as people say them; the page's own delay is the only one worth a decimal. */
function duration(t: Translate, m: OpsMetric, s: number): [value: string, unit: string] {
  if (m.key === 'stream_lag') return [String(Math.round(s * 10) / 10), t('op.unit.sec')];
  if (s < 60) return [String(Math.round(s)), t('op.unit.sec')];
  if (s < 120 * 60) return [String(Math.round(s / 60)), t('op.unit.min')];
  if (s < 48 * 3600) return [String(Math.round(s / 3600)), t('op.unit.hour')];
  return [String(Math.round(s / 86_400)), t('op.unit.day')];
}

function shown(t: Translate, m: OpsMetric, v: number): [value: string, unit: string] {
  if (m.unit === 'ratio') return [String(Math.round(v * 100)), '%'];
  if (m.unit === 'seconds') return duration(t, m, v);
  return [String(Math.round(v)), t('op.unit.step')];
}
const words = (t: Translate, m: OpsMetric, v: number) => {
  const [value, unit] = shown(t, m, v);
  return unit === '%' ? `${value}%` : `${value} ${unit}`;
};

/** What the line under the number says: the line it is judged by, and what the number rests on. */
function note(t: Translate, m: OpsMetric) {
  if (m.value === null) {
    if (m.unit === 'ratio' && m.samples !== null)
      return t(m.samples ? 'op.few' : 'op.few.none', { n: m.samples });
    return t(`op.none.${m.key}`);
  }
  return [
    ...(m.threshold === null ? [] : [t('op.line', { v: words(t, m, m.threshold) })]),
    ...(m.key === 'round_duration'
      ? [t('op.day')]
      : m.samples !== null
        ? [t('op.day.n', { n: m.samples })]
        : []),
    ...(m.subject ? [m.subject] : []),
  ].join(' · ');
}

export function OpsPanel(p: {
  data: OpsMetrics | null;
  error: string | null;
  onQueue?: () => void;
  onConnectors?: () => void;
}) {
  const t = useT();
  const items = p.data?.items ?? [];
  const over = items.filter((m) => m.over);
  const isOver = (...keys: OpsMetric['key'][]) => over.some((m) => keys.includes(m.key));
  return (
    <ScrollArea style={{ flex: 1, minHeight: 0 }}>
      <div className="col g12 op-body">
        {p.error ? <div className="ob-err">{p.error}</div> : null}
        {!p.data && !p.error ? <div className="f13 t3">{t('set.loading')}</div> : null}
        {over.length ? (
          <Card className="row g12 op-over" style={{ padding: '11px 16px' }}>
            <span className="st-ic is-bad">
              <AlertIcon width={15} height={15} />
            </span>
            <div className="col grow" style={{ gap: 2, minWidth: 0 }}>
              <span className="f13 w7">{t('op.over', { n: over.length })}</span>
              <span className="f12 t2">
                {over
                  .map((m) =>
                    t(`op.over.${m.key}`, {
                      v: words(t, m, m.value!),
                      name: m.subject ?? '',
                    }),
                  )
                  .join(' · ')}
              </span>
            </div>
            {p.onQueue && isOver('queue_length', 'queue_oldest_wait') ? (
              <button type="button" className="cc-btn cc-btn-xs cc-btn-glass" onClick={p.onQueue}>
                {t('op.queue')}
              </button>
            ) : null}
            {p.onConnectors && isOver('collect_age') ? (
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-glass"
                onClick={p.onConnectors}
              >
                {t('op.connectors')}
              </button>
            ) : null}
          </Card>
        ) : null}
        <div className="op-grid">
          {items.map((m) => {
            const [value, unit] = m.value === null ? ['—', ''] : shown(t, m, m.value);
            const [tone, state] = m.over
              ? ['r', 'op.st.over']
              : m.value !== null
                ? ['g', 'op.st.ok']
                : ['n', m.samples !== null ? 'op.st.few' : 'op.st.none'];
            return (
              <Card key={m.key} className={`col g8 op-cell${m.over ? ' is-over' : ''}`}>
                <div className="row g8">
                  <span className="f13 w6 grow">{t(`op.m.${m.key}`)}</span>
                  <span className={`cc-tag cc-tag-${tone}`}>{t(state)}</span>
                </div>
                <div className="row g6" style={{ alignItems: 'baseline' }}>
                  <span className={`op-num${m.value === null ? ' t3' : ''}`}>{value}</span>
                  <span className="f13 t3">{unit}</span>
                </div>
                <div className="f12 t3 op-note">{note(t, m)}</div>
              </Card>
            );
          })}
        </div>
      </div>
    </ScrollArea>
  );
}

export function OpsRail() {
  const t = useT();
  return (
    <>
      {(['first', 'lines', 'skip'] as const).map((k) => (
        <Card key={k} style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t(`op.rail.${k}`)}</div>
          <div className="f12 t2 st-rail-text">{t(`op.rail.${k}.sub`)}</div>
        </Card>
      ))}
    </>
  );
}
