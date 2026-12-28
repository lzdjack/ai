// 命令行登录的同意页和三种结果（docs/10 §9.5；设计图 PC-命令行登录、PC-命令行登录-结果）。先核对终端里的号码，看清哪台电脑、
// 哪个账号、进哪个空间，再点同意；登没登成由命令行说了算，结果页是它带回来的。
import { CLI_LOGIN_DAYS } from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  KeyIcon,
  LayersIcon,
  MonitorIcon,
  TerminalIcon,
  UserIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { AuthHero, AuthShell } from './auth.tsx';
import { Pick } from './settings-parts.tsx';

const COMMAND = 'cloudcraft login';

function Command(p: { k: string }) {
  const [a, b] = useT()(p.k, { command: '\u0001' }).split('\u0001');
  return (
    <>
      {a}
      <span className="mono">{COMMAND}</span>
      {b}
    </>
  );
}

const Row = (p: { icon: ReactNode; name: string; children: ReactNode }) => (
  <div className="cli-row">
    {p.icon}
    <span className="cli-k">{p.name}</span>
    {p.children}
  </div>
);

export function CliLoginScreen(p: {
  number: string;
  device: string;
  me: { display_name: string; email: string };
  workspaces: { id: string; name: string }[];
  current: string;
  onAgree: (workspaceId: string) => Promise<void>;
  onCancel: () => void;
  onSwitchAccount: () => void;
}) {
  const t = useT();
  const [ws, setWs] = useState(p.current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const agree = () => {
    setBusy(true);
    setError(null);
    p.onAgree(ws).catch((e: { message?: string }) => {
      setBusy(false);
      setError(e.message ?? String(e));
    });
  };
  const space = p.workspaces.find((w) => w.id === ws)?.name ?? '';
  return (
    <AuthShell kind="cli">
      <AuthHero
        tone="blue"
        icon={<TerminalIcon width={26} height={26} />}
        title={t('auth.cli.title')}
        sub={
          <>
            <Command k="auth.cli.body_a" />
            <br />
            {t('auth.cli.body_b')}
          </>
        }
      />
      <div className="cli-facts">
        <Row icon={<KeyIcon width={16} height={16} />} name={t('auth.cli.number')}>
          <span className="mono grow cli-number">{p.number}</span>
          <span className="f12 t3">{t('auth.cli.number_hint')}</span>
        </Row>
        <Row icon={<MonitorIcon width={16} height={16} />} name={t('auth.cli.device')}>
          <span className="grow w6 cli-v">{p.device}</span>
        </Row>
        <Row icon={<UserIcon width={16} height={16} />} name={t('auth.cli.account')}>
          <span className="col grow cli-v">
            <span className="w6">{p.me.display_name}</span>
            <span className="f12 t3">{p.me.email}</span>
          </span>
          <button type="button" className="au-lnk f12" onClick={p.onSwitchAccount}>
            {t('auth.cli.switch')}
          </button>
        </Row>
        <Row icon={<LayersIcon width={16} height={16} />} name={t('auth.cli.space')}>
          {p.workspaces.length > 1 ? (
            <Pick
              value={ws}
              options={p.workspaces.map((w) => [w.id, w.name] as const)}
              label={t('auth.cli.space')}
              style={{ flex: 1, minWidth: 0 }}
              onChange={setWs}
            />
          ) : (
            <span className="grow w6 cli-v">{space}</span>
          )}
        </Row>
      </div>
      <div className="cli-can">
        <CheckIcon width={14} height={14} />
        <span>{t('auth.cli.can')}</span>
        <ClockIcon width={14} height={14} />
        <span>{t('auth.cli.until', { n: CLI_LOGIN_DAYS })}</span>
      </div>
      <div className="au-note is-orange" style={{ marginTop: 14 }}>
        <AlertIcon width={14} height={14} />
        <span>{t('auth.cli.warn')}</span>
      </div>
      {error ? (
        <div className="au-err" role="alert">
          <AlertIcon />
          {error}
        </div>
      ) : null}
      <div className="row cli-act">
        <button type="button" className="au-btn is-sec" disabled={busy} onClick={p.onCancel}>
          {t('auth.cli.cancel')}
        </button>
        <button type="button" className="au-btn" disabled={busy} onClick={agree}>
          {t('auth.cli.agree')}
        </button>
      </div>
    </AuthShell>
  );
}

export type CliLoginEnding = 'done' | 'cancelled' | 'failed';

export function CliLoginEnd(p: {
  end: CliLoginEnding;
  /** 登录好了：进的哪个空间、哪台电脑 */
  where?: { space: string; device: string } | undefined;
}) {
  const t = useT();
  return (
    <AuthShell kind="state">
      {p.end === 'done' ? (
        <AuthHero
          tone="green"
          icon={<CheckIcon width={26} height={26} />}
          title={t('auth.cli.done')}
          sub={
            <>
              {p.where ? (
                <>
                  {t('auth.cli.done_where', p.where)}
                  <br />
                </>
              ) : null}
              {t('auth.cli.done_b')}
            </>
          }
        />
      ) : p.end === 'cancelled' ? (
        <AuthHero
          tone="blue"
          icon={<CloseIcon width={26} height={26} />}
          title={t('auth.cli.cancelled')}
          sub={
            <>
              {t('auth.cli.cancelled_a')}
              <br />
              {t('auth.cli.cancelled_b')}
            </>
          }
        />
      ) : (
        <AuthHero
          tone="red"
          icon={<AlertIcon width={26} height={26} />}
          title={t('auth.cli.failed')}
          sub={
            <>
              {t('auth.cli.failed_a')}
              <br />
              <Command k="auth.cli.failed_b" />
            </>
          }
        />
      )}
    </AuthShell>
  );
}
