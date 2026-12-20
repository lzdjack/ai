// 设置 → 项目 → 截图和录像保留 (docs/06 §2.10; 01 PC-设置-项目-截图和录像保留): off by default; once
// turned on, the Bot's screenshots, videos and browser replays are deleted after the chosen number of
// days, counted from the ticket's end or from capture, at the chosen hour each day.
import type {
  EvidenceKeepFrom,
  EvidenceRetention,
  EvidenceRetentionPreview,
  EvidenceRetentionView,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  CodeIcon,
  HistoryIcon,
  ImageIcon,
  PaperclipIcon,
  PlayIcon,
  useT,
  VideoIcon,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import type { SettingsCalls } from './release-config.tsx';

const PRESETS = [30, 90, 180, 365];
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/** 3.8 GB, 214 MB, 12 KB */
export function sizeLabel(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

const hourLabel = (h: number) => `${String(h).padStart(2, '0')}:00`;

export function EvidenceRetentionDrawer(p: {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  settings: EvidenceRetentionView;
  onClose: () => void;
  onSaved: (v: EvidenceRetentionView) => void;
}) {
  const t = useT();
  const s = p.settings;
  const readOnly = !s.can_manage;
  const [form, setForm] = useState<EvidenceRetention>({
    purge: s.purge,
    keep_days: s.keep_days,
    keep_from: s.keep_from,
    purge_hour: s.purge_hour,
  });
  const [days, setDays] = useState(String(s.keep_days));
  const [preview, setPreview] = useState<EvidenceRetentionPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (patch: Partial<EvidenceRetention>) => setForm((f) => ({ ...f, ...patch }));
  const daysOk = /^\d+$/.test(days) && +days >= 1 && +days <= 3650;

  useEffect(() => {
    if (!form.purge) return;
    let live = true;
    setPreview(null);
    p.calls
      .previewEvidenceRetention(p.projectId, {
        keep_days: form.keep_days,
        keep_from: form.keep_from,
      })
      .then(
        (r) => live && setPreview(r),
        () => live && setPreview(null),
      );
    return () => {
      live = false;
    };
  }, [p.calls, p.projectId, form.purge, form.keep_days, form.keep_from]);

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      p.onSaved(await p.calls.saveEvidenceRetention(p.projectId, { rev: s.rev, ...form }));
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const select = (
    value: string,
    onChange: (v: string) => void,
    opts: [string, string][],
    mono = false,
  ) => (
    <label className="ob-dinp is-md ob-dsel" style={{ flex: 1 }}>
      <select
        className={mono ? 'cc-select mono' : 'cc-select'}
        value={value}
        disabled={readOnly}
        onChange={(e) => onChange(e.target.value)}
      >
        {opts.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
      <ChevronDownIcon />
    </label>
  );
  const fld = (label: string, body: ReactNode) => (
    <div className="row g8" style={{ minWidth: 0 }}>
      <span className="f12 t2 w6 set-flab">{label}</span>
      {body}
    </div>
  );
  const kind = (icon: ReactNode, k: string, deleted: boolean) => (
    <div className="row g10 er-kind">
      <span className="er-kind-ic">{icon}</span>
      <span className="f13 w6 er-kind-t">{t(`er.kind.${k}`)}</span>
      <span className="f12 t3 grow ell">{t(`er.kind.${k}.sub`)}</span>
      <span className={`f12 w6${deleted && form.purge ? ' er-del' : ' t3'}`}>
        {t(deleted && form.purge ? 'er.kind.deleted' : 'er.kind.kept')}
      </span>
    </div>
  );

  return (
    <Drawer
      width={560}
      gap={10}
      icon={
        <span className="set-dic is-keep">
          <ImageIcon width={17} height={17} />
        </span>
      }
      title={
        <div className="row g8">
          <span style={{ fontSize: 17, fontWeight: 800 }}>{t('er.title')}</span>
          <span className="cc-tag cc-tag-n">{t('set.optional')}</span>
        </div>
      }
      sub={<span className="ell">{t('er.sub', { name: p.projectName })}</span>}
      onClose={p.onClose}
      footer={
        <>
          <span className="row g6 f12 t3 grow" style={{ minWidth: 0 }}>
            <AlertIcon width={13} height={13} style={{ flex: 'none' }} />
            <span className="ell">
              {readOnly ? t('er.view_only') : t(form.purge ? 'er.foot.on' : 'er.foot.off')}
            </span>
          </span>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={readOnly || busy || !daysOk}
            onClick={save}
          >
            <CheckIcon width={14} height={14} strokeWidth={2.6} />
            {busy ? t('rc.saving') : t('rc.save')}
          </button>
        </>
      }
    >
      <div className="row g10 er-switch">
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="f14 w6">{t('er.switch')}</div>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t(form.purge ? 'er.switch.on' : 'er.switch.off')}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={form.purge}
          aria-label={t('er.switch')}
          disabled={readOnly}
          className={`cc-switch${form.purge ? ' on' : ''}`}
          style={{ flex: 'none' }}
          onClick={() => set({ purge: !form.purge })}
        />
      </div>

      {form.purge ? (
        <div className="ob-tsec">
          <div className="ob-tsec-h">
            <span>{t('er.when')}</span>
            <em className="set-em">{t('er.when.sub')}</em>
          </div>
          {fld(
            t('er.keep'),
            <>
              <label className={`ob-dinp is-md er-days${daysOk ? '' : ' set-bad'}`}>
                <input
                  className="mono"
                  inputMode="numeric"
                  value={days}
                  disabled={readOnly}
                  aria-label={t('er.keep')}
                  onChange={(e) => {
                    setDays(e.target.value);
                    const n = Number(e.target.value);
                    if (/^\d+$/.test(e.target.value) && n >= 1 && n <= 3650) set({ keep_days: n });
                  }}
                />
                <span className="f12 t3">{t('er.day_unit')}</span>
              </label>
              <div className="cc-seg" style={{ flex: 'none' }}>
                {PRESETS.map((d) => (
                  <button
                    key={d}
                    type="button"
                    disabled={readOnly}
                    className={form.keep_days === d && daysOk ? 'on' : undefined}
                    onClick={() => {
                      setDays(String(d));
                      set({ keep_days: d });
                    }}
                  >
                    {t('er.days', { n: d })}
                  </button>
                ))}
              </div>
            </>,
          )}
          <div className="set-grid2">
            {fld(
              t('er.from'),
              select(form.keep_from, (v) => set({ keep_from: v as EvidenceKeepFrom }), [
                ['ticket_end', t('er.from.ticket_end')],
                ['captured', t('er.from.captured')],
              ]),
            )}
            {fld(
              t('er.hour'),
              select(
                String(form.purge_hour),
                (v) => set({ purge_hour: Number(v) }),
                HOURS.map((h) => [String(h), hourLabel(h)]),
                true,
              ),
            )}
          </div>
          <div className="row g6 f12 t3">
            <ClockIcon width={13} height={13} style={{ flex: 'none' }} />
            <span className="grow">
              {t(
                form.keep_from === 'captured' ? 'er.from.captured.note' : 'er.from.ticket_end.note',
              )}
            </span>
          </div>
          <div className="row g6 f12 t3">
            <HistoryIcon width={13} height={13} style={{ flex: 'none' }} />
            <span className="grow">
              {!preview
                ? t('er.preview.loading')
                : preview.screenshots + preview.videos
                  ? t('er.preview', {
                      tickets: preview.tickets,
                      screenshots: preview.screenshots,
                      videos: preview.videos,
                      size: sizeLabel(preview.bytes),
                    })
                  : t('er.preview.none')}
            </span>
          </div>
        </div>
      ) : (
        <div className="ob-tsec">
          <div className="ob-tsec-h">
            <span>{t('er.usage')}</span>
            <em className="set-em">{t('er.usage.sub')}</em>
          </div>
          <div className="row g6 f13">
            {s.usage.screenshots + s.usage.videos ? (
              <>
                <span className="w6">{sizeLabel(s.usage.bytes)}</span>
                <span className="f12 t3 grow">
                  {t('er.usage.detail', {
                    screenshots: s.usage.screenshots,
                    videos: s.usage.videos,
                  })}
                </span>
              </>
            ) : (
              <span className="f12 t3">{t('er.usage.none')}</span>
            )}
          </div>
        </div>
      )}

      <div className="ob-tsec">
        <div className="ob-tsec-h">
          <span>{t('er.what')}</span>
          <em className="set-em">{t('er.what.sub')}</em>
        </div>
        {kind(<ImageIcon width={14} height={14} />, 'screenshot', true)}
        {kind(<VideoIcon width={14} height={14} />, 'video', true)}
        {kind(<PlayIcon width={14} height={14} />, 'replay', true)}
        {kind(<CodeIcon width={14} height={14} />, 'change', false)}
        {kind(<PaperclipIcon width={14} height={14} />, 'attachment', false)}
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}
