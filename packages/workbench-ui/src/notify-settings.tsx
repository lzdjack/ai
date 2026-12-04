// 设置 → 通知 (P10c; design PC-设置-通知, 01 §10.8): the person's own switches per kind of notice —
// the core kinds and those of the enabled plugins, as the server lists them; locked kinds show greyed
// out —, this device and a test notice, and do-not-disturb hours read in the person's time zone.
// Every change is saved at once; the page reads back what the server kept.
import type {
  NotifyKindSetting,
  NotifySettingsView,
  UpdateNotifySettings,
} from '@cloudcraft/core-protocol';
import { LockIcon, MonitorIcon, ScrollArea, useT, type Translate } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import type { NotifyCalls } from './notify-drawer.tsx';
import { Pick as Select } from './settings-parts.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

/** This device and whether it may show system notifications; null while unknown. */
export interface NotifyDevice {
  name: string;
  allowed: boolean | null;
}

const kindName = (t: Translate, k: NotifyKindSetting) =>
  k.source === 'plugin' ? (k.name ?? k.key) : t(`notify.kind.${k.key}.name`);

function kindHint(t: Translate, k: NotifyKindSetting, s: NotifySettingsView) {
  if (k.source === 'plugin') return k.hint ?? '';
  if (k.key === 'platform_confirm')
    return t('notify.kind.platform_confirm.hint', {
      hour: `${String(s.digest_hour).padStart(2, '0')}:00`,
    });
  return t(`notify.kind.${k.key}.hint`);
}

/** The zone's long name in the page's language (中国标准时间 / China Standard Time for
 *  Asia/Shanghai); the zone name itself if the runtime does not know it. */
function zoneName(zone: string) {
  try {
    const part = new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
      timeZone: zone,
      timeZoneName: 'long',
    })
      .formatToParts(new Date())
      .find((x) => x.type === 'timeZoneName');
    return part?.value ?? zone;
  } catch {
    return zone;
  }
}

function Switch(p: {
  on: boolean;
  locked?: boolean;
  label: string;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={p.on}
      aria-label={p.label}
      disabled={p.locked}
      className={`cc-switch${p.on ? ' on' : ''}`}
      onClick={() => p.onChange(!p.on)}
    />
  );
}

/** 短时间重复的合并: what the menu offers, in seconds (the server takes 1 minute to 1 hour) */
const BURSTS = [60, 180, 300, 600, 1800, 3600];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** HH:MM, 24-hour whatever the system's locale; saved when it leaves the box, if it is a time. */
function ClockInput(p: {
  label: string;
  value: string;
  disabled: boolean;
  onSave: (v: string) => void;
}) {
  const [v, setV] = useState(p.value);
  const done = () => {
    const x = v.trim().replace(/^(\d):/, '0$1:');
    if (CLOCK.test(x) && x !== p.value) p.onSave(x);
    else setV(p.value);
  };
  return (
    <input
      className="nts-time mono"
      inputMode="numeric"
      maxLength={5}
      aria-label={p.label}
      value={v}
      disabled={p.disabled}
      onChange={(e) => setV(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
    />
  );
}

const burstText = (t: Translate, sec: number) =>
  sec % 60
    ? t('nt.set.burst_sec', { n: sec })
    : sec === 3600
      ? t('nt.set.burst_hour')
      : t('nt.set.burst_min', { n: sec / 60 });

export function NotifySettings(p: {
  calls: NotifyCalls;
  nav: SettingsNav;
  device: NotifyDevice;
  /** reads again whenever a plugin is installed, switched or removed: its kinds come and go */
  follow?: (read: () => Promise<unknown>) => () => void;
}) {
  const t = useT();
  const { calls, follow } = p;
  const [s, setS] = useState<NotifySettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState(false);
  useEffect(() => {
    const read = () => calls.settings().then(setS, (e: Error) => setError(e.message));
    if (follow) return follow(read);
    void read();
  }, [calls, follow]);

  /** shows the change at once, keeps what the server answers, goes back on a refusal */
  const save = useCallback(
    (body: UpdateNotifySettings, optimistic: (x: NotifySettingsView) => NotifySettingsView) => {
      if (!s) return;
      const before = s;
      setS(optimistic(s));
      setError(null);
      calls.saveSettings(body).then(setS, (e: Error) => {
        setS(before);
        setError(e.message);
      });
    },
    [calls, s],
  );
  const setKind = (k: NotifyKindSetting, col: 'desktop' | 'mobile', on: boolean) =>
    save({ kinds: [{ key: k.key, [col]: on }] }, (x) => ({
      ...x,
      kinds: x.kinds.map((y) => (y.key === k.key ? { ...y, [col]: on } : y)),
    }));
  const setDnd = (v: Pick<UpdateNotifySettings, 'dnd_enabled' | 'dnd_start' | 'dnd_end'>) =>
    save(v, (x) => ({ ...x, ...v }));
  const test = () => {
    setTested(false);
    calls.sendTest().then(
      () => setTested(true),
      (e: Error) => setError(e.message),
    );
  };

  const locked = s?.kinds.filter((k) => k.locked) ?? [];
  const deviceState =
    p.device.allowed === null
      ? { text: t('nt.set.device.unknown'), color: 'var(--text-3)' }
      : p.device.allowed
        ? { text: t('nt.set.device.allowed'), color: 'var(--ink-green)' }
        : { text: t('nt.set.device.blocked'), color: 'var(--ink-orange)' };

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <header className="wb-head row g10">
          <div className="col grow">
            <h1>{t('nt.set.title')}</h1>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t('nt.set.sub')}
            </div>
          </div>
        </header>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g14" style={{ padding: '14px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {!s ? (
              <div className="f13 t3">{t('set.loading')}</div>
            ) : (
              <>
                <div className="card" style={{ padding: '12px 16px 6px' }}>
                  <div className="row g10">
                    <span className="wb-sec grow">{t('nt.set.kinds')}</span>
                    <span className="f12 t3 nts-col">{t('nt.set.col.desktop')}</span>
                    <span className="f12 t3 nts-col">{t('nt.set.col.mobile')}</span>
                  </div>
                  {s.kinds.map((k) => {
                    const name = kindName(t, k);
                    return (
                      <div key={k.key} className="row g10 nts-row">
                        <div className="row g10 grow" style={{ minWidth: 0 }}>
                          <span className="f13 w6 nts-name">{name}</span>
                          <span className="f12 t3 ell">
                            {k.locked && k.source === 'core'
                              ? t('nt.set.locked_hint')
                              : kindHint(t, k, s)}
                          </span>
                        </div>
                        <span className="nts-col">
                          <Switch
                            on={k.desktop}
                            locked={k.locked}
                            label={t('nt.set.switch', { name, col: t('nt.set.col.desktop') })}
                            onChange={(on) => setKind(k, 'desktop', on)}
                          />
                        </span>
                        <span className="nts-col">
                          <Switch
                            on={k.mobile}
                            locked={k.locked}
                            label={t('nt.set.switch', { name, col: t('nt.set.col.mobile') })}
                            onChange={(on) => setKind(k, 'mobile', on)}
                          />
                        </span>
                      </div>
                    );
                  })}
                  {locked.length ? (
                    <div className="row g6 f12 t3 nts-row" style={{ padding: '8px 0 4px' }}>
                      <LockIcon width={12} height={12} />
                      {t('nt.set.locked_foot', {
                        names: locked.map((k) => kindName(t, k)).join(t('nt.set.list_sep')),
                      })}
                    </div>
                  ) : null}
                </div>
                <div className="row g14" style={{ alignItems: 'stretch' }}>
                  <div className="card grow" style={{ padding: '12px 16px 4px' }}>
                    <div className="wb-sec">{t('nt.set.devices')}</div>
                    <div className="row g10 nts-device">
                      <span className="nts-dev-ic">
                        <MonitorIcon width={15} height={15} />
                      </span>
                      <div className="col grow" style={{ minWidth: 0 }}>
                        <span className="f13 w6 ell">{p.device.name}</span>
                        <span className="f12 t3">{t('nt.set.device.this')}</span>
                      </div>
                      <span className="f12" style={{ color: deviceState.color }}>
                        {deviceState.text}
                      </span>
                      <button type="button" className="ob-lnk f12 w6 nts-act" onClick={test}>
                        {t('nt.set.test')}
                      </button>
                    </div>
                    <div className="f12 t3 nts-device">
                      {tested ? t('nt.set.test_sent') : t('nt.set.devices_hint')}
                    </div>
                  </div>
                  <div className="card nts-dnd">
                    <div className="row">
                      <span className="wb-sec grow">{t('nt.set.dnd')}</span>
                      <Switch
                        on={s.dnd_enabled}
                        label={t('nt.set.dnd')}
                        onChange={(on) => setDnd({ dnd_enabled: on })}
                      />
                    </div>
                    <div className="row g8" style={{ marginTop: 12 }}>
                      <ClockInput
                        key={`start-${s.dnd_start}`}
                        label={t('nt.set.dnd_start')}
                        value={s.dnd_start}
                        disabled={!s.dnd_enabled}
                        onSave={(v) => setDnd({ dnd_start: v })}
                      />
                      <span className="t3">{t('nt.set.dnd_to')}</span>
                      <ClockInput
                        key={`end-${s.dnd_end}`}
                        label={t('nt.set.dnd_end')}
                        value={s.dnd_end}
                        disabled={!s.dnd_enabled}
                        onSave={(v) => setDnd({ dnd_end: v })}
                      />
                      <span className="f12 t3">{t('nt.set.dnd_daily')}</span>
                    </div>
                    <div className="f12 t2" style={{ marginTop: 12, lineHeight: 1.6 }}>
                      {t('nt.set.dnd_hint', { end: s.dnd_end })}
                    </div>
                    <div className="f12 t3" style={{ marginTop: 6 }}>
                      {t('nt.set.zone', { zone: zoneName(s.timezone) })}
                    </div>
                    <div className="row g8 nts-burst">
                      <div className="col grow" style={{ gap: 1 }}>
                        <span className="f13 w6">{t('nt.set.burst')}</span>
                        <span className="f11 t3">{t('nt.set.burst_hint')}</span>
                      </div>
                      <Select
                        value={String(s.burst_window_sec)}
                        options={(BURSTS.includes(s.burst_window_sec)
                          ? BURSTS
                          : [...BURSTS, s.burst_window_sec].sort((a, b) => a - b)
                        ).map((n) => [String(n), burstText(t, n)] as const)}
                        label={t('nt.set.burst')}
                        style={{ width: 100, flex: 'none' }}
                        onChange={(v) => {
                          const n = Number(v);
                          save({ burst_window_sec: n }, (x) => ({ ...x, burst_window_sec: n }));
                        }}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col g12 wb-rail">
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12">
            <div className="card" style={{ padding: '12px 14px' }}>
              <div className="wb-mini">{t('nt.set.sample.title')}</div>
              {(['review', 'retest', 'failed'] as const).map((k) => (
                <div key={k} className="nts-sample">
                  <div className="row g8">
                    <span className="nts-sample-ic" />
                    <span className="f11 t3 grow">{t('app.name')}</span>
                    <span className="f11 t3">{t('nt.set.sample.now')}</span>
                  </div>
                  <div className="f13 w7" style={{ marginTop: 6 }}>
                    {t(`nt.set.sample.${k}.title`)}
                  </div>
                  <div className="f12 t2" style={{ marginTop: 2 }}>
                    {t(`nt.set.sample.${k}.body`)}
                  </div>
                  <div className="f11 t3" style={{ marginTop: 4 }}>
                    {t(`nt.set.sample.${k}.open`)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </ScrollArea>
      </aside>
    </>
  );
}
