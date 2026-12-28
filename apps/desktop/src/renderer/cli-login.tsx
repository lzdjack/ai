// 命令行登录（docs/10 §9.5）：cloudcraft login 打开 /cli-login#…，本人点了同意，就把一次性的短码带回这台电脑上等着的命令行。
// 要的东西都在 # 后面，读完就从地址里拿掉；没登录时先登录，中间跳去公司的登录页也记得住（放在这个标签页里）。
// 只回 127.0.0.1，地址由这里拼，不听别人给的。
import { CLI_LOGIN_PATH, cliLoginNumber, type Me } from '@cloudcraft/core-protocol';
import { CliLoginScreen, type CliLoginEnding } from '@cloudcraft/workbench-ui';
import { api } from './api.ts';
import { ssoCameBack } from './sso.ts';

const KEPT = 'cc.cli_login';
/** 命令行等多久，这里就记多久 */
const KEEP_MS = 10 * 60_000;

interface Asked {
  challenge: string;
  state: string;
  port: number;
  device: string;
}
type Kept = { at: number } & (Asked | { where: { space: string; device: string } });
type Ended = { end: CliLoginEnding; where?: { space: string; device: string } | undefined };

function keep(k: Kept | null) {
  try {
    if (k) sessionStorage.setItem(KEPT, JSON.stringify(k));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // 存不了：中途跳走就要重新运行一次命令
  }
}
function kept(): Kept | null {
  try {
    const k = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as Kept | null;
    return k && Date.now() - k.at < KEEP_MS ? k : null;
  } catch {
    return null;
  }
}

function askedIn(hash: string): Asked | null {
  const q = new URLSearchParams(hash);
  const a = {
    challenge: q.get('challenge') ?? '',
    state: q.get('state') ?? '',
    port: Number(q.get('port')),
    device: (q.get('device') ?? '').replace(/\p{C}/gu, '').trim().slice(0, 200),
  };
  const ok =
    /^[\w-]{43}$/.test(a.challenge) &&
    /^[\w-]{20,100}$/.test(a.state) &&
    Number.isInteger(a.port) &&
    a.port > 0 &&
    a.port < 65536 &&
    a.device;
  return ok ? a : null;
}

/** 这一页是不是命令行打开的：要同意什么，或者结果是什么 */
export function readCliLogin(): Asked | Ended | null {
  const here = location.pathname.replace(/\/$/, '') === CLI_LOGIN_PATH;
  if (!here && !ssoCameBack) return null;
  const k = kept();
  if (!here) return k && 'challenge' in k ? k : null;
  const hash = location.hash.slice(1);
  if (hash === 'done' || hash === 'cancelled' || hash === 'failed') {
    keep(null);
    return { end: hash, where: k && 'where' in k ? k.where : undefined };
  }
  const asked = hash ? askedIn(hash) : k && 'challenge' in k ? k : null;
  if (!asked) return { end: 'failed' };
  keep({ ...asked, at: Date.now() });
  history.replaceState(null, '', CLI_LOGIN_PATH);
  return asked;
}

export function CliLogin(p: {
  asked: Asked;
  me: Me;
  current: string;
  onSwitchAccount: () => void;
}) {
  const { challenge, state, port, device } = p.asked;
  const goBack = (q: Record<string, string>) =>
    location.replace(`http://127.0.0.1:${port}/?${new URLSearchParams({ ...q, state })}`);
  return (
    <CliLoginScreen
      number={cliLoginNumber(challenge)}
      device={device}
      me={p.me}
      workspaces={p.me.workspaces}
      current={p.current}
      onSwitchAccount={p.onSwitchAccount}
      onCancel={() => {
        keep(null);
        goBack({ error: 'cancelled' });
      }}
      onAgree={async (ws) => {
        const { code } = await api.cliLogin(ws, { challenge, device });
        const space = p.me.workspaces.find((w) => w.id === ws)!.name;
        keep({ at: Date.now(), where: { space, device } });
        goBack({ code });
      }}
    />
  );
}
