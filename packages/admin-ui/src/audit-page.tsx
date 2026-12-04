// /admin 安全审计 (design PC-企业管理后台-安全审计; docs/06 §2.11): the security_audit events by time
// and type, newest first, read only; 导出 hands over every row the filter matches as CSV or JSON.
// What a row is about is put together here from what the event recorded (the names stay plain).
import {
  permKey,
  type AuditEvent,
  type AuditExportFormat,
  type AuditExportRequest,
  type AuditPage,
  type AuditTypeCount,
} from '@cloudcraft/core-protocol';
import { Avatar, ClockIcon, DownloadIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState } from 'react';

export interface AuditCalls {
  types(from: string, to: string): Promise<AuditTypeCount[]>;
  list(q: { from: string; to: string; types: string[]; cursor?: string }): Promise<AuditPage>;
  /** downloads the file; resolves to how many rows it held */
  exportFile(r: AuditExportRequest): Promise<number>;
}

type Preset = 7 | 30 | 90 | 'custom';
const PRESETS: Preset[] = [7, 30, 90, 'custom'];
type T = ReturnType<typeof useT>;

/** yyyy-mm-dd of a local day */
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const localDay = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y!, m! - 1, d!);
};
const daysBack = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - (n - 1));
  return ymd(d);
};

/** a text if the dictionary has it, else the fallback */
const maybe = (t: T, key: string, fallback: string, v?: Record<string, string | number>) => {
  const s = t(key, v);
  return s === key ? fallback : s;
};

export const auditTypeLabel = (t: T, type: string) => maybe(t, `adm.aud.type.${type}`, type);

function actionLabel(t: T, e: AuditEvent) {
  const change = e.detail?.change;
  if (typeof change === 'string') {
    const s = maybe(t, `adm.aud.act.${e.entity_type}.${change}`, '');
    if (s) return s;
  }
  return maybe(
    t,
    `adm.aud.act.${e.entity_type}.${e.action}`,
    maybe(t, `adm.aud.act.${e.action}`, e.action),
  );
}

const when = (t: T, iso: string) => {
  const d = new Date(iso);
  return t('adm.aud.when', {
    month: d.getMonth() + 1,
    day: d.getDate(),
    time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
  });
};
const dayOf = (t: T, iso: string) => {
  const d = new Date(iso);
  return t('adm.aud.day', { month: d.getMonth() + 1, day: d.getDate() });
};

/** what a row is about, in words */
function objectOf(t: T, e: AuditEvent): string {
  const d = e.detail ?? {};
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : null);
  switch (e.entity_type) {
    case 'role_bindings': {
      const key = str('permission_key') ?? '';
      const perm = key.startsWith('core:') ? maybe(t, permKey(key), key) : key;
      return t(str('effect') === 'deny' ? 'adm.aud.obj.deny' : 'adm.aud.obj.allow', {
        who: e.subject?.name ?? '—',
        perm,
      });
    }
    case 'scoped_configs':
      return str('key') ? maybe(t, `adm.cfg.k.${str('key')}`, str('key')!) : '—';
    case 'workspace_domains':
      return str('domain') ?? '—';
    case 'password_reset_links':
      return e.subject?.name ?? '—';
    case 'audit_exports': {
      const types = Array.isArray(d.types) ? (d.types as string[]) : [];
      return t('adm.aud.obj.export', {
        from: str('from') ? dayOf(t, str('from')!) : '',
        to: str('to') ? dayOf(t, new Date(new Date(str('to')!).getTime() - 1).toISOString()) : '',
        types: types.length
          ? types.length > 2
            ? t('adm.aud.obj.types_n', {
                first: types
                  .slice(0, 2)
                  .map((x) => auditTypeLabel(t, x))
                  .join(t('adm.aud.obj.sep')),
                n: types.length,
              })
            : types.map((x) => auditTypeLabel(t, x)).join(t('adm.aud.obj.sep'))
          : t('adm.aud.obj.all_types'),
        count: typeof d.count === 'number' ? d.count : 0,
        format: String(d.format ?? '').toUpperCase(),
      });
    }
    case 'admin_sessions':
      return '—';
    default:
      return e.display ?? str('name') ?? '—';
  }
}

export function AdminAuditPage(p: {
  calls: AuditCalls;
  /** changes when something else changed: read again */
  stamp?: unknown;
}) {
  const t = useT();
  const [preset, setPreset] = useState<Preset>(30);
  const [from, setFrom] = useState(() => daysBack(30));
  const [to, setTo] = useState(() => ymd(new Date()));
  const [picked, setPicked] = useState<string[]>([]);
  const [format, setFormat] = useState<AuditExportFormat>('csv');
  const [types, setTypes] = useState<AuditTypeCount[]>([]);
  const [page, setPage] = useState<AuditPage | null>(null);
  const [busy, setBusy] = useState<'export' | 'more' | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** bumped after an export: it is recorded, so read again */
  const [tick, setTick] = useState(0);

  // the range as times: from the start of the first day to the start of the day after the last
  const range = useMemo(() => {
    const f = localDay(from);
    const e = localDay(to);
    e.setDate(e.getDate() + 1);
    return { from: f.toISOString(), to: e.toISOString() };
  }, [from, to]);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));

  useEffect(() => {
    let gone = false;
    setError(null);
    Promise.all([
      p.calls.types(range.from, range.to),
      p.calls.list({ ...range, types: picked }),
    ]).then(([ty, pg]) => {
      if (gone) return;
      setTypes(ty);
      setPage(pg);
    }, fail);
    return () => {
      gone = true;
    };
  }, [range, picked, p.calls, p.stamp, tick]);

  const total = types.reduce((n, x) => n + x.count, 0);
  const matched = picked.length
    ? types.filter((x) => picked.includes(x.entity_type)).reduce((n, x) => n + x.count, 0)
    : total;

  const choose = (n: Preset) => {
    setPreset(n);
    if (n === 'custom') return;
    setFrom(daysBack(n));
    setTo(ymd(new Date()));
  };
  const setDay = (which: 'from' | 'to', v: string) => {
    if (!v) return;
    setPreset('custom');
    (which === 'from' ? setFrom : setTo)(v);
  };
  const toggle = (type: string) =>
    setPicked((x) => (x.includes(type) ? x.filter((y) => y !== type) : [...x, type]));

  const more = () => {
    if (!page?.next_cursor) return;
    setBusy('more');
    p.calls.list({ ...range, types: picked, cursor: page.next_cursor }).then(
      (pg) => {
        setBusy(null);
        setPage({ ...pg, items: [...page.items, ...pg.items] });
      },
      (e: unknown) => {
        setBusy(null);
        fail(e);
      },
    );
  };
  const exportNow = () => {
    setBusy('export');
    setError(null);
    p.calls.exportFile({ ...range, types: picked, format }).then(
      () => {
        setBusy(null);
        setTick((n) => n + 1);
      },
      (e: unknown) => {
        setBusy(null);
        fail(e);
      },
    );
  };

  const row = (e: AuditEvent) => (
    <div key={e.id} className="adm-aud-tr is-row">
      <span className="f12 t2 adm-aud-num">{when(t, e.at)}</span>
      {e.actor ? (
        <span className="row g6" style={{ minWidth: 0 }}>
          <Avatar name={e.actor.name} label={e.actor.name.slice(0, 1)} size={22} fontSize={10.5} />
          <span className="f12 ell">{e.actor.name}</span>
        </span>
      ) : (
        <span className="f12 t3">{t('adm.aud.system')}</span>
      )}
      <span className="cc-tag cc-tag-n adm-tag">{auditTypeLabel(t, e.entity_type)}</span>
      <span className="f12 t2">{actionLabel(t, e)}</span>
      <span className="f12 ell">{objectOf(t, e)}</span>
    </div>
  );

  const dateBox = (which: 'from' | 'to', v: string) => (
    <label className="cc-input cc-input-sm adm-aud-date">
      <ClockIcon width={13} height={13} strokeWidth={2} className="t3" style={{ flex: 'none' }} />
      <input
        type="date"
        value={v}
        max={ymd(new Date())}
        aria-label={t(which === 'from' ? 'adm.aud.from' : 'adm.aud.to')}
        onChange={(e) => setDay(which, e.target.value)}
        // the picker opens from anywhere in the box: the browser's own calendar icon is hidden
        onClick={(e) => e.currentTarget.showPicker?.()}
      />
    </label>
  );

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.audit')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.aud.sub')}
          </div>
        </div>
        <div className="cc-seg cc-seg-sm" role="radiogroup" aria-label={t('adm.aud.format')}>
          {(['csv', 'json'] as const).map((f) => (
            <button
              key={f}
              type="button"
              role="radio"
              aria-checked={format === f}
              className={format === f ? 'on' : undefined}
              onClick={() => setFormat(f)}
            >
              {f.toUpperCase()}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="cc-btn cc-btn-pri"
          disabled={busy !== null || matched === 0}
          onClick={exportNow}
        >
          <DownloadIcon width={14} height={14} strokeWidth={2.2} />
          {busy === 'export' ? t('adm.aud.exporting') : t('adm.aud.export', { n: matched })}
        </button>
      </div>
      <div className="adm-card adm-aud-filter">
        <div className="row g10">
          <span className="f12 t3 w6 adm-aud-label">{t('adm.aud.time')}</span>
          <div className="cc-seg cc-seg-sm" role="radiogroup" aria-label={t('adm.aud.time')}>
            {PRESETS.map((n) => (
              <button
                key={n}
                type="button"
                role="radio"
                aria-checked={preset === n}
                className={preset === n ? 'on' : undefined}
                onClick={() => choose(n)}
              >
                {n === 'custom' ? t('adm.aud.custom') : t('adm.aud.last', { n })}
              </button>
            ))}
          </div>
          <span className="grow" />
          {dateBox('from', from)}
          <span className="t3">—</span>
          {dateBox('to', to)}
        </div>
        <div className="row g10" style={{ alignItems: 'flex-start' }}>
          <span className="f12 t3 w6 adm-aud-label" style={{ lineHeight: '28px' }}>
            {t('adm.aud.type')}
          </span>
          <div className="row g6" style={{ flexWrap: 'wrap', flex: 1 }}>
            <button
              type="button"
              className={`cc-chip${picked.length ? '' : ' is-selected'}`}
              aria-pressed={!picked.length}
              onClick={() => setPicked([])}
            >
              {t('adm.aud.all')}
              <span className="f11 mono adm-aud-n">{total}</span>
            </button>
            {types.map((x) => (
              <button
                key={x.entity_type}
                type="button"
                className={`cc-chip${picked.includes(x.entity_type) ? ' is-selected' : ''}`}
                aria-pressed={picked.includes(x.entity_type)}
                onClick={() => toggle(x.entity_type)}
              >
                {auditTypeLabel(t, x.entity_type)}
                <span className="f11 mono adm-aud-n">{x.count}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="adm-card adm-aud-list">
        <div className="adm-aud-tr is-head f11 t3 w6">
          <span>{t('adm.aud.col.at')}</span>
          <span>{t('adm.aud.col.actor')}</span>
          <span>{t('adm.aud.col.type')}</span>
          <span>{t('adm.aud.col.action')}</span>
          <span>{t('adm.aud.col.object')}</span>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          {page?.items.length ? (
            page.items.map(row)
          ) : (
            <div className="f12 t3" style={{ padding: '18px 8px' }}>
              {page ? t('adm.aud.empty') : t('adm.aud.loading')}
            </div>
          )}
        </ScrollArea>
        {error ? <div className="f12 adm-ink-red">{error}</div> : null}
        <div className="row g10" style={{ paddingTop: 10 }}>
          <span className="f11 t3 grow">
            {t('adm.aud.foot', {
              shown: page?.items.length ?? 0,
              total: matched,
              max: page?.export_max ?? 0,
            })}
          </span>
          {page?.has_more ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={busy !== null}
              onClick={more}
            >
              {t('adm.aud.more')}
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}
