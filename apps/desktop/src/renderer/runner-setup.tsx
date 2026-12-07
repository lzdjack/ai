// 首次选择执行环境 → 准备这台电脑 (M3j; 01 §14): drives the two screens with the desktop host's
// executors. The page registers them (it holds the session); the host checks, downloads and runs.
import type {
  HostLocalRunner,
  LocalRunnerRole,
  LocalRunnerStatus,
  LocalRunnerTool,
} from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import { RunnerInitScreen, RunnerSelectScreen } from '@cloudcraft/workbench-ui';
import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { host } from './host.ts';

/** after 安装 …, how often the tools are looked at again until they are there */
const RECHECK_MS = 5_000;

const runnerLaterKey = (ws: string) => `cc.runner.later.${ws}`;

/** 先跳过 / 改用团队服务器: the first-run choice is not offered again in this space */
export function runnerLeftForLater(ws: string): boolean {
  try {
    return localStorage.getItem(runnerLaterKey(ws)) === '1';
  } catch {
    return false;
  }
}
function leaveForLater(ws: string) {
  try {
    localStorage.setItem(runnerLaterKey(ws), '1');
  } catch {
    // storage blocked: the choice comes back next time, which is harmless
  }
}

export type RunnerSetupExit =
  /** 先跳过 */
  | 'skip'
  /** 改用团队服务器: 设置 → 执行器 */
  | 'team'
  /** ready, or 先进入工作台 · 后台继续准备 */
  | 'enter';

export function RunnerSetup(p: {
  ws: string;
  runner: HostLocalRunner;
  /** straight to preparing (a background preparation failed) */
  stage: 'select' | 'init';
  onExit: (how: RunnerSetupExit) => void;
}) {
  const t = useT();
  const r = p.runner;
  const [stage, setStage] = useState(p.stage);
  const [status, setStatus] = useState<LocalRunnerStatus | null>(null);
  // after 安装 …: the tools are looked at again, with the failure kept on screen meanwhile
  const [waiting, setWaiting] = useState(false);
  const shown = useRef<LocalRunnerStatus | null>(null);

  useEffect(() => {
    let gone = false;
    void r.status(p.ws).then((s) => !gone && setStatus(s));
    const off = r.onStatus((ws, s) => ws === p.ws && setStatus(s));
    return () => {
      gone = true;
      off();
    };
  }, [r, p.ws]);

  const exit = useRef(p.onExit);
  exit.current = p.onExit;
  useEffect(() => {
    if (stage === 'init' && status?.state === 'running') exit.current('enter');
  }, [stage, status?.state]);

  const enroll = async (roles: LocalRunnerRole[]) => {
    const tokens: Partial<Record<LocalRunnerRole, string>> = {};
    for (const role of roles) {
      const name =
        role === 'bot' ? r.computerName : t('rs.runner.release', { computer: r.computerName });
      tokens[role] = (await api.thisComputer(p.ws, { name: name.slice(0, 60), role })).token;
    }
    return tokens;
  };
  const prepare = () => {
    setStage('init');
    r.prepare(p.ws, enroll).catch((e: Error) =>
      setStatus({
        state: 'failed',
        step: 'register',
        missing: [],
        download: null,
        detail: e.message || String(e),
      }),
    );
  };

  const again = useRef(prepare);
  again.current = prepare;
  const missing = status?.state === 'failed' && status.missing.length > 0;
  const checking = status?.state === 'preparing' && status.step === 'tools';
  useEffect(() => {
    if (!waiting) return;
    if (!missing && !checking) return setWaiting(false);
    const id = setInterval(() => again.current(), RECHECK_MS);
    return () => clearInterval(id);
  }, [waiting, missing, checking]);
  const install = (tool: LocalRunnerTool) => {
    void r.installTool(tool);
    setWaiting(true);
  };

  if (stage === 'select')
    return (
      <RunnerSelectScreen
        onThisComputer={prepare}
        onTeamServer={() => {
          leaveForLater(p.ws);
          p.onExit('team');
        }}
        onSkip={() => {
          leaveForLater(p.ws);
          p.onExit('skip');
        }}
      />
    );
  if (!status) return null;
  // while looking again after 安装 …, the failure stays on screen
  if (!(waiting && checking)) shown.current = status;
  const clip = host.clipboard;
  return (
    <RunnerInitScreen
      status={shown.current ?? status}
      platform={host.windowChrome.available ? host.windowChrome.platform : 'mac'}
      onRetry={prepare}
      onInstall={install}
      onCopy={clip.available ? (text) => clip.writeText(text) : undefined}
      onEnter={() => p.onExit('enter')}
      onSkip={() => {
        leaveForLater(p.ws);
        p.onExit('skip');
      }}
      onTeamServer={() => {
        leaveForLater(p.ws);
        p.onExit('team');
      }}
    />
  );
}
