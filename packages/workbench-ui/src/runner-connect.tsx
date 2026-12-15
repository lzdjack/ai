// 一行命令接入 (01 §14.5; designs PC-设置-执行器-连的地址, PC-执行器-接入命令, PC-执行器-接入-各种状态):
// 执行器连的地址 on 设置 → 执行器, and the 接入执行器 dialog that writes the one command to run on the
// machine — per system, with the certificate fingerprint when the server's certificate is self-signed
// and the proxy the machine goes out through — then waits for the machine to come online.
import type {
  RunnerConnectCheck,
  RunnerConnectInfo,
  RunnerEnrollment,
  RunnerSummary,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  GlobeIcon,
  KeyIcon,
  LinkIcon,
  ShieldIcon,
  TerminalIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { hm } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';

export const SYSTEMS = ['linux', 'macos', 'windows', 'docker'] as const;
export type RunnerSystem = (typeof SYSTEMS)[number];
const SYSTEM_LABEL: Record<RunnerSystem, string> = {
  linux: 'Linux',
  macos: 'macOS',
  windows: 'Windows',
  docker: 'Docker',
};
/** how long before 「5 分钟了还没连上来」 */
const SLOW_MS = 5 * 60_000;

const URL_RE = /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/;
export const validRunnerUrl = (u: string) => URL_RE.test(u.trim());
export const trimUrl = (u: string) => u.trim().replace(/\/+$/, '');
/** localhost and loopback: no other machine reaches them */
export function isLoopback(u: string) {
  try {
    const h = new URL(u).hostname.replace(/^\[|\]$/g, '');
    return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** 3F:9A:61:…:0B:C1 — the whole fingerprint is in the command and on hover */
export function shortFingerprint(fp: string): string {
  const b = fp.split(':');
  return b.length > 5 ? `${b.slice(0, 3).join(':')}:…:${b.slice(-2).join(':')}` : fp;
}

/** where the installed service's log is, per system (01 §14.5「等太久」) */
export function logCommand(system: RunnerSystem, role: 'bot' | 'release'): string {
  if (system === 'linux') return `journalctl -u cloudcraft-runner-${role} -n 50`;
  if (system === 'macos')
    return `tail -n 50 "$HOME/Library/Application Support/CloudCraft Runner/data/${role}.log"`;
  if (system === 'windows') return `Get-Service CloudCraftRunner-${role}`;
  return `docker logs --tail 50 cloudcraft-runner-${role}`;
}

export interface CommandInput {
  system: RunnerSystem;
  url: string;
  token: string;
  role: 'bot' | 'release';
  /** present: the server's certificate is trusted by its fingerprint only */
  cert: RunnerConnectCheck['self_signed'];
  proxy: string;
  noProxy: string;
}

/** The one line to run on the machine; the install script is apps/server/src/runner-install. */
export function runnerCommand(c: CommandInput): string {
  const url = trimUrl(c.url);
  const proxy = c.proxy.trim();
  const noProxy = c.noProxy.trim();
  if (c.system === 'docker')
    return [
      `docker run -d --name cloudcraft-runner-${c.role} --restart unless-stopped`,
      `-v cc-runner-${c.role}:/data`,
      `-e CC_RUNNER_SERVER=${url}`,
      `-e CC_RUNNER_ENROLL_TOKEN=${c.token}`,
      `-e CC_RUNNER_ROLE=${c.role}`,
      ...(c.cert ? [`-e CC_RUNNER_CA_SHA256=${c.cert.ca_sha256}`] : []),
      ...(proxy ? [`-e HTTPS_PROXY=${proxy}`] : []),
      ...(noProxy ? [`-e NO_PROXY=${noProxy}`] : []),
      `${new URL(url).host}/runner/image`,
    ].join(' ');
  if (c.system === 'windows') {
    const leaf = c.cert?.leaf_sha256.replace(/:/g, '');
    return [
      ...(leaf
        ? [
            `[Net.ServicePointManager]::ServerCertificateValidationCallback = { param($s, $c) $c.GetCertHashString('SHA256') -eq '${leaf}' };`,
          ]
        : []),
      ...(proxy
        ? [`[Net.WebRequest]::DefaultWebProxy = New-Object Net.WebProxy('${proxy}');`]
        : []),
      `& ([scriptblock]::Create((irm ${url}/runner/install.ps1)))`,
      `-Server ${url} -Token ${c.token} -Role ${c.role}`,
      ...(c.cert ? [`-CaSha256 ${c.cert.ca_sha256}`] : []),
      ...(proxy ? [`-Proxy ${proxy}`] : []),
      ...(noProxy ? [`-NoProxy '${noProxy}'`] : []),
    ].join(' ');
  }
  return [
    `curl -fsSL${c.cert ? 'k' : ''}`,
    ...(c.cert ? [`--pinnedpubkey 'sha256//${c.cert.pin_sha256}'`] : []),
    ...(proxy ? [`-x ${proxy}`] : []),
    `${url}/runner/install.sh |`,
    c.system === 'linux' ? 'sudo sh -s --' : 'sh -s --',
    c.token,
    `--server ${url} --role ${c.role}`,
    ...(c.cert ? [`--ca-sha256 ${c.cert.ca_sha256}`] : []),
    ...(proxy ? [`--proxy ${proxy}`] : []),
    ...(noProxy ? [`--no-proxy ${noProxy}`] : []),
  ].join(' ');
}

/** 执行器连的地址 card at the top of 设置 → 执行器. */
export function RunnerAddressCard(p: {
  platform: PlatformCalls;
  /** the browser's own address, the last fallback */
  browserUrl: string;
  info: RunnerConnectInfo | null;
  onSaved: (x: RunnerConnectInfo) => void;
}) {
  const t = useT();
  const effective = p.info?.url ?? trimUrl(p.browserUrl);
  const [value, setValue] = useState(effective);
  const [busy, setBusy] = useState<'check' | 'save' | null>(null);
  const [check, setCheck] = useState<RunnerConnectCheck | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setValue(effective), [effective]);
  const ok = validRunnerUrl(value);
  const local = ok && isLoopback(value);
  const source =
    p.info?.source === 'workspace'
      ? t('ex.addr.src.saved')
      : p.info?.source === 'deployment'
        ? t('ex.addr.src.deploy')
        : t('ex.addr.src.browser');
  const run = async (what: 'check' | 'save') => {
    setBusy(what);
    setError(null);
    try {
      if (what === 'check') setCheck(await p.platform.checkRunnerConnect(trimUrl(value)));
      else p.onSaved(await p.platform.saveRunnerConnect(trimUrl(value)));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card st-run">
      <div className="row g12" style={{ alignItems: 'flex-start' }}>
        <span className="st-ic is-lg is-blue">
          <GlobeIcon width={18} height={18} />
        </span>
        <div className="col grow" style={{ minWidth: 0, gap: 6 }}>
          <div className="row g8">
            <span className="f15 w7">{t('ex.addr')}</span>
            <span className="cc-tag cc-tag-n">{t('ex.addr.who')}</span>
            <span className="grow" />
            <span className="f12 t3">{source}</span>
          </div>
          <div className="f12 t2">{t('ex.addr.sub')}</div>
          <div className="row g8" style={{ marginTop: 2 }}>
            <label
              className={`cc-input cc-input-sm grow${!ok ? ' is-error' : ''}`}
              style={local ? { borderColor: 'var(--orange)' } : undefined}
            >
              <LinkIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
              <input
                className="mono"
                aria-label={t('ex.addr')}
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setCheck(null);
                }}
              />
            </label>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={!ok || busy !== null}
              onClick={() => void run('check')}
            >
              {t('ex.addr.check')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri"
              disabled={!ok || busy !== null || trimUrl(value) === p.info?.url}
              onClick={() => void run('save')}
            >
              {t('ex.addr.save')}
            </button>
          </div>
          {!ok ? (
            <span className="cc-field-err">
              <AlertIcon width={12} height={12} />
              {t('ex.addr.bad')}
            </span>
          ) : check ? (
            <span
              className="row g6 f12"
              style={{ color: check.reachable ? 'var(--ink-green)' : 'var(--ink-red)' }}
            >
              {check.reachable
                ? check.self_signed
                  ? t('ex.addr.ok.self')
                  : t('ex.addr.ok')
                : t(`ex.addr.why.${check.error ?? 'other'}`)}
            </span>
          ) : (
            <div className="f12 t3">{t('ex.addr.fallback')}</div>
          )}
          {error ? <div className="wb-err">{error}</div> : null}
          {local ? (
            <div className="cc-banner cc-banner-warn" style={{ marginTop: 4 }}>
              <AlertIcon width={14} height={14} style={{ color: 'var(--ink-orange)' }} />
              <div className="col grow" style={{ gap: 1 }}>
                <span className="f12 w7">{t('ex.addr.local')}</span>
                <span className="f12 t2">{t('ex.addr.local.sub')}</span>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const leftOf = (at: string, now: number) => {
  const s = Math.max(0, Math.round((new Date(at).getTime() - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** 接入执行器: name and use, then the command for the machine, then waiting for it. */
export function ConnectDialog(p: {
  platform: PlatformCalls;
  browserUrl: string;
  info: RunnerConnectInfo | null;
  /** the page's list, polled: the machine shows up there */
  runners: RunnerSummary[] | null;
  onMade: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const base = p.info?.url ?? trimUrl(p.browserUrl);
  const [name, setName] = useState('');
  const [role, setRole] = useState<'bot' | 'release'>('bot');
  const [url, setUrl] = useState(base);
  const [editing, setEditing] = useState(false);
  const [system, setSystem] = useState<RunnerSystem>('linux');
  const [check, setCheck] = useState<RunnerConnectCheck | null>(null);
  const [useCert, setUseCert] = useState(false);
  const [useProxy, setUseProxy] = useState(false);
  const [proxy, setProxy] = useState('');
  const [noProxy, setNoProxy] = useState('');
  const [made, setMade] = useState<RunnerEnrollment | null>(null);
  const [madeAt, setMadeAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const ok = validRunnerUrl(url);
  const target = trimUrl(url);
  // what the server sees at the address: reachable, and the fingerprints when self-signed
  useEffect(() => {
    if (!validRunnerUrl(target)) return;
    let live = true;
    setCheck(null);
    const id = setTimeout(
      () =>
        p.platform.checkRunnerConnect(target).then(
          (c) => {
            if (!live) return;
            setCheck(c);
            setUseCert(Boolean(c.self_signed));
          },
          () => live && setCheck(null),
        ),
      400,
    );
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [target, p.platform]);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const old = made;
      const m = await p.platform.createRunner({ name: name.trim(), role });
      setMade(m);
      setMadeAt(Date.now());
      setCopied(false);
      // 换新令牌: the machine that never came gives way to the new one
      if (old) await p.platform.revokeRunner(old.runner.id, old.runner.rev).catch(() => undefined);
      p.onMade();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const live = made ? p.runners?.find((r) => r.id === made.runner.id) : undefined;
  const online = Boolean(live && live.status !== 'pending' && live.online);
  const expired = Boolean(made && !online && new Date(made.expires_at).getTime() <= now);
  const slow = Boolean(made && !online && !expired && now - madeAt > SLOW_MS);
  const cert = useCert ? (check?.self_signed ?? null) : null;
  const command = made
    ? runnerCommand({
        system,
        url: target,
        token: made.token,
        role,
        cert,
        proxy: useProxy ? proxy : '',
        noProxy: useProxy ? noProxy : '',
      })
    : '';
  const local = ok && isLoopback(target);

  const opt = (
    on: boolean,
    set: (v: boolean) => void,
    title: string,
    sub: string,
    extra: unknown,
    dis = false,
  ) => (
    <div
      className="col st-opt"
      style={{ padding: '10px 12px', borderRadius: 12, background: 'var(--fill)', gap: 8 }}
    >
      <label
        className="row g10"
        style={{ alignItems: 'flex-start', cursor: dis ? 'default' : 'pointer' }}
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          disabled={dis}
          className={`cc-checkbox${on ? ' is-checked' : ''}${dis ? ' is-disabled' : ''}`}
          onClick={() => set(!on)}
        >
          {on ? <CheckIcon width={11} height={11} /> : null}
        </button>
        <span className="col grow" style={{ gap: 2 }}>
          <span className="f13 w6">{title}</span>
          <span className="f12 t3">{sub}</span>
        </span>
      </label>
      {on ? <>{extra}</> : null}
    </div>
  );

  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog" role="dialog" aria-modal="true" style={{ width: 720 }}>
        <div className="cc-drawer-hd">
          <span className="st-ic is-lg is-green">
            <TerminalIcon width={18} height={18} />
          </span>
          <div className="col grow">
            <div className="f17 w7">{t('ex.join')}</div>
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {t('ex.join.sub')}
            </div>
          </div>
          <button
            type="button"
            className="cc-close"
            aria-label={t('ob.cancel')}
            onClick={p.onClose}
          >
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        <div className="cc-drawer-bd col" style={{ gap: 12 }}>
          <div className="row g12" style={{ alignItems: 'flex-start' }}>
            <div className="cc-field grow">
              <div className="cc-field-hd">
                <span>{t('ex.add.name')}</span>
              </div>
              <label className="cc-input cc-input-sm">
                <input
                  autoFocus
                  maxLength={60}
                  value={name}
                  disabled={Boolean(made)}
                  placeholder={t('ex.add.name.ph')}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
            </div>
            <div className="cc-field" style={{ flex: 'none' }}>
              <div className="cc-field-hd">
                <span>{t('ex.add.kind')}</span>
              </div>
              <div className="cc-seg cc-seg-sm">
                {(['bot', 'release'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    disabled={Boolean(made)}
                    className={role === k ? 'on' : undefined}
                    onClick={() => setRole(k)}
                  >
                    {t(`ex.kind.${k}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('ex.addr')}</span>
              {ok && !local && check ? (
                <span className="cc-field-hint row g6">
                  <span
                    className="cc-dot"
                    style={{ background: check.reachable ? 'var(--green)' : 'var(--red)' }}
                  />
                  {check.reachable ? t('ex.join.reach') : t('ex.join.unreach')}
                </span>
              ) : null}
            </div>
            <div className="row g8">
              <label
                className={`cc-input cc-input-sm grow${!ok ? ' is-error' : ''}`}
                style={local ? { borderColor: 'var(--orange)' } : undefined}
              >
                <LinkIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
                <input
                  className="mono"
                  aria-label={t('ex.addr')}
                  value={url}
                  readOnly={!editing}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              {editing ? null : (
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-sec"
                  onClick={() => setEditing(true)}
                >
                  {t('ex.join.edit')}
                </button>
              )}
            </div>
            {!ok ? (
              <span className="cc-field-err">
                <AlertIcon width={12} height={12} />
                {t('ex.addr.bad')}
              </span>
            ) : local ? (
              <span className="cc-field-err" style={{ color: 'var(--ink-orange)' }}>
                <AlertIcon width={12} height={12} />
                {t('ex.join.local')}
              </span>
            ) : (
              <span className="cc-field-help">{t('ex.join.addr.help')}</span>
            )}
          </div>

          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('ex.join.os')}</span>
            </div>
            <div className="cc-tabs" role="tablist">
              {SYSTEMS.map((s) => (
                <button
                  key={s}
                  type="button"
                  role="tab"
                  aria-selected={system === s}
                  className={`cc-tab${system === s ? ' is-active' : ''}`}
                  onClick={() => setSystem(s)}
                >
                  {SYSTEM_LABEL[s]}
                </button>
              ))}
            </div>
          </div>

          <div className="col g8">
            {opt(
              useCert,
              setUseCert,
              t('ex.join.cert'),
              check?.self_signed ? t('ex.join.cert.sub') : t('ex.join.cert.none'),
              check?.self_signed ? (
                <>
                  <div className="row g8" style={{ paddingLeft: 28 }}>
                    <span className="f12 t2" style={{ flex: 'none' }}>
                      {t('ex.join.cert.fp')}
                    </span>
                    <span
                      className="cc-input cc-input-sm grow mono"
                      style={{ fontSize: 12.5, minWidth: 0 }}
                      title={check.self_signed.ca_sha256}
                    >
                      SHA-256 {shortFingerprint(check.self_signed.ca_sha256)}
                    </span>
                    <span className="cc-tag cc-tag-g" style={{ flex: 'none' }}>
                      <ShieldIcon width={11} height={11} />
                      {t('ex.join.cert.read')}
                    </span>
                  </div>
                  <div className="f12 t3" style={{ paddingLeft: 28, lineHeight: 1.6 }}>
                    {t('ex.join.cert.how')}
                  </div>
                </>
              ) : null,
              !check?.self_signed,
            )}
            {opt(
              useProxy,
              setUseProxy,
              t('ex.join.proxy'),
              t('ex.join.proxy.sub'),
              <>
                <div className="row g8" style={{ paddingLeft: 28 }}>
                  <label className="cc-input cc-input-sm grow">
                    <input
                      className="mono"
                      aria-label={t('ex.join.proxy.url')}
                      placeholder="http://proxy.example.com:3128"
                      value={proxy}
                      onChange={(e) => setProxy(e.target.value)}
                    />
                  </label>
                  <label className="cc-input cc-input-sm" style={{ width: 200, flex: 'none' }}>
                    <input
                      className="mono"
                      aria-label={t('ex.join.proxy.no')}
                      placeholder=".example.com,10.0.0.0/8"
                      value={noProxy}
                      onChange={(e) => setNoProxy(e.target.value)}
                    />
                  </label>
                </div>
                <div className="f12 t3" style={{ paddingLeft: 28, lineHeight: 1.6 }}>
                  {t('ex.join.proxy.how')}
                </div>
              </>,
            )}
          </div>

          <div className="cc-field">
            <div className="cc-field-hd">
              <span>{t('ex.join.run')}</span>
              <span className="cc-field-hint">{t('ex.join.run.hint')}</span>
            </div>
            {made ? (
              <>
                <div
                  className="cc-code-block"
                  style={{ alignItems: 'flex-start', padding: '11px 12px' }}
                >
                  <span style={{ opacity: 0.55 }}>{system === 'windows' ? '>' : '$'}</span>
                  <span className="grow" style={{ wordBreak: 'break-all', minWidth: 0 }}>
                    {ok ? command : t('ex.join.wait_addr')}
                  </span>
                  <button
                    type="button"
                    className="cc-btn cc-btn-xs cc-btn-glass"
                    style={{ flex: 'none', color: 'var(--terminal-text)' }}
                    disabled={!ok || expired}
                    onClick={() => {
                      void navigator.clipboard?.writeText(command).then(() => setCopied(true));
                    }}
                  >
                    <CopyIcon width={12} height={12} />
                    {t(copied ? 'ex.add.copied' : 'ex.join.copy')}
                  </button>
                </div>
                <div className="f12 t3">{t(`ex.join.os.${system}`)}</div>
              </>
            ) : (
              <div className="row g10">
                <span className="f12 t3 grow">{t('ex.join.first')}</span>
                <button
                  type="button"
                  className="cc-btn cc-btn-sm cc-btn-pri"
                  disabled={!name.trim() || busy}
                  onClick={() => void create()}
                >
                  {t('ex.add.go')}
                </button>
              </div>
            )}
          </div>

          {error ? <div className="wb-err">{error}</div> : null}
          {made && !online ? (
            expired ? (
              <div className="cc-banner cc-banner-err">
                <ClockIcon width={14} height={14} style={{ color: 'var(--ink-red)' }} />
                <div className="col grow" style={{ gap: 1 }}>
                  <span className="f12 w7">{t('ex.join.expired')}</span>
                  <span className="f12 t2">{t('ex.join.expired.sub')}</span>
                </div>
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-pri"
                  disabled={busy}
                  onClick={() => void create()}
                >
                  {t('ex.join.renew')}
                </button>
              </div>
            ) : (
              <>
                <div className="cc-banner cc-banner-info">
                  <KeyIcon width={14} height={14} style={{ color: 'var(--ink-blue)' }} />
                  <span className="f12 t2 grow">
                    {t('ex.join.token', { at: hm(made.expires_at) })}
                  </span>
                  <span className="f12 w6 mono" style={{ color: 'var(--ink-blue)' }}>
                    {t('ex.join.left', { left: leftOf(made.expires_at, now) })}
                  </span>
                </div>
                {slow ? (
                  <div className="cc-banner cc-banner-warn" style={{ alignItems: 'flex-start' }}>
                    <AlertIcon width={14} height={14} style={{ color: 'var(--ink-orange)' }} />
                    <div className="col grow" style={{ gap: 4 }}>
                      <span className="f12 w7">{t('ex.join.slow')}</span>
                      <span className="f12 t2" style={{ lineHeight: 1.65, whiteSpace: 'pre-line' }}>
                        {t('ex.join.slow.sub', { url: target, log: logCommand(system, role) })}
                      </span>
                    </div>
                  </div>
                ) : null}
              </>
            )
          ) : null}
        </div>
        <div className="cc-drawer-ft">
          {online && live ? (
            <>
              <span style={{ color: 'var(--ink-green)' }}>
                <CheckIcon width={18} height={18} />
              </span>
              <div className="col grow" style={{ gap: 1 }}>
                <span className="f13 w7" style={{ color: 'var(--ink-green)' }}>
                  {t('ex.join.online', { name: live.name })}
                </span>
                <span className="f12 t3">
                  {live.host ? `${live.host.os} ${live.host.arch}` : ''}
                </span>
              </div>
              <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onClose}>
                {t('ex.join.done')}
              </button>
            </>
          ) : made && !expired ? (
            <>
              <span className="cc-spinner cc-spinner-sm" />
              <div className="col grow" style={{ gap: 1 }}>
                <span className="f13 w6">{t('ex.join.waiting')}</span>
                <span className="f12 t3">{t('ex.join.waiting.sub')}</span>
              </div>
              <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onClose}>
                {t('ex.join.close')}
              </button>
            </>
          ) : (
            <>
              <span className="grow" />
              <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onClose}>
                {t('ex.join.close')}
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
}
