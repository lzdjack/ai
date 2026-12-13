// 首次选择执行环境与准备这台电脑 (designs PC-选择执行环境, PC-执行器初始化, PC-执行器初始化-出错;
// 01 §14, 06 §5.3a): shown in a personal space with no executor yet, in a desktop client that runs
// them (M3j). Pure views; the app passes the host's status and what each button does.
import {
  LOCAL_RUNNER_STEPS,
  type LocalRunnerStatus,
  type LocalRunnerTool,
} from '@cloudcraft/core-protocol';
import {
  ArrowRightIcon,
  CheckIcon,
  LaptopIcon,
  ServerIcon,
  ShieldIcon,
  useT,
} from '@cloudcraft/ui-kit';
import logo from '@cloudcraft/ui-kit/assets/app-logo.svg';
import { useState } from 'react';

/** the names the tools go by where they are downloaded */
const TOOL_NAME: Record<LocalRunnerTool, string> = {
  git: 'Git',
  node: 'Node.js',
  pnpm: 'pnpm',
  rg: 'ripgrep',
};

export function RunnerSelectScreen(p: {
  /** 使用这台电脑并继续: on to preparing it */
  onThisComputer: () => void;
  /** 自有 / 团队服务器: 设置 → 执行器, where one is added */
  onTeamServer: () => void;
  /** 先跳过，进入工作台 */
  onSkip: () => void;
}) {
  const t = useT();
  const [pick, setPick] = useState<'local' | 'server'>('local');
  const card = (k: 'local' | 'server', icon: React.ReactNode, badge: string) => (
    <button
      type="button"
      className={`rs-opt${pick === k ? ' is-on' : ''}`}
      aria-pressed={pick === k}
      onClick={() => setPick(k)}
    >
      <div className="rs-opt-top">
        <span className={`rs-ico rs-ic-${k === 'local' ? 'local' : 'srv'}`}>{icon}</span>
        <span className="rs-radio">
          {pick === k ? <CheckIcon width={12} height={12} strokeWidth={3.2} /> : null}
        </span>
      </div>
      <div className="rs-opt-name-row">
        <span className="rs-opt-name">{t(`rs.sel.${k}.name`)}</span>
        <span className={`rs-badge ${badge}`}>{t(`rs.sel.${k}.badge`)}</span>
      </div>
      <div className="rs-opt-desc">{t(`rs.sel.${k}.desc`)}</div>
      <div className="rs-tags">
        <span className="rs-tg">{t(`rs.sel.${k}.tag1`)}</span>
        <span className="rs-tg">{t(`rs.sel.${k}.tag2`)}</span>
      </div>
      <div className="rs-opt-foot">{t(`rs.sel.${k}.next`)}</div>
    </button>
  );
  return (
    <div className="rs-root rs-sel">
      <div className="rs-ring" style={{ width: 740, height: 740 }} />
      <div className="rs-ring" style={{ width: 1060, height: 1060 }} />
      <div className="rs-aura" />
      <div className="rs-stage">
        <div className="rs-head">
          <img className="rs-logo" src={logo} width={76} height={76} alt="" />
          <div className="rs-ttl">{t('rs.sel.title')}</div>
          <div className="rs-sub">{t('rs.sel.sub')}</div>
        </div>
        <div className="rs-cards">
          {card('local', <LaptopIcon />, 'rs-bd-free')}
          {card('server', <ServerIcon width={22} height={22} />, 'rs-bd-team')}
        </div>
        <div className="rs-acts">
          <button
            type="button"
            className="rs-go"
            onClick={pick === 'local' ? p.onThisComputer : p.onTeamServer}
          >
            {t(pick === 'local' ? 'rs.sel.go.local' : 'rs.sel.go.server')}
            <ArrowRightIcon width={16} height={16} strokeWidth={2.3} />
          </button>
          <div className="rs-skip-row">
            <span>{t('rs.sel.later')}</span>
            <button type="button" className="rs-lnk" onClick={p.onSkip}>
              {t('rs.skip')}
            </button>
          </div>
        </div>
      </div>
      <div className="rs-ft">
        <span className="pill glass">
          <ShieldIcon width={14} height={14} />
          {t('rs.sel.footer')}
        </span>
      </div>
    </div>
  );
}

/** the four-pointed star by the orb; its gradient's colours are in runner-setup.css (#id stops) */
const Glint = (p: { id: string; size: number }) => (
  <svg width={p.size} height={p.size} viewBox="0 0 24 24" fill={`url(#${p.id})`} aria-hidden="true">
    <defs>
      <linearGradient id={p.id} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" className="rs-stop-a" />
        <stop offset="100%" className="rs-stop-b" />
      </linearGradient>
    </defs>
    <path d="M12 2l2.1 7.9L22 12l-7.9 2.1L12 22l-2.1-7.9L2 12l7.9-2.1z" />
  </svg>
);

export function RunnerInitScreen(p: {
  status: LocalRunnerStatus;
  platform: 'mac' | 'windows' | 'linux';
  /** 已经装了，重新检查 / 重试 */
  onRetry: () => void;
  onInstall: (tool: LocalRunnerTool) => void;
  /** 复制出错信息; absent where nothing can be copied */
  onCopy?: ((text: string) => Promise<void>) | undefined;
  /** 先进入工作台 · 后台继续准备 */
  onEnter: () => void;
  /** 先跳过，进入工作台 (after a failure) */
  onSkip: () => void;
  onTeamServer: () => void;
}) {
  const t = useT();
  const s = p.status;
  const [copied, setCopied] = useState(false);
  const failed = s.state === 'failed';
  const step = s.step ?? 'tools';
  const at = LOCAL_RUNNER_STEPS.indexOf(step);
  const n = LOCAL_RUNNER_STEPS.length;
  const tool = s.missing[0];
  const d = s.download;
  const pct = d && d.total_mb ? Math.min(100, Math.round((d.received_mb / d.total_mb) * 100)) : 0;
  const width = failed ? Math.max(8, (at / n) * 100) : ((at + (d ? pct / 100 : 0.5)) / n) * 100;

  const copy = async () => {
    if (!p.onCopy || !s.detail) return;
    await p.onCopy(s.detail);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const title = !failed
    ? t('rs.init.title')
    : tool
      ? t('rs.fail.tool.title', { tool: TOOL_NAME[tool] })
      : t('rs.fail.title');
  const dots = (
    <div className="rs-dots">
      {LOCAL_RUNNER_STEPS.map((k, i) => (
        <span
          key={k}
          className={`rs-dot${i < at ? ' is-ok' : i === at ? (failed ? ' is-bad' : ' is-run') : ''}`}
        />
      ))}
      <span className="rs-step-cnt">
        {at + 1} / {n}
      </span>
    </div>
  );
  const copyLink =
    p.onCopy && s.detail ? (
      <button type="button" className="rs-lnk rs-isl-lnk" onClick={() => void copy()}>
        {t(copied ? 'rs.copied' : 'rs.copy')}
      </button>
    ) : null;

  const island = failed ? (
    <div className="rs-island">
      <div className="rs-isl-top">
        <div className="rs-isl-l">
          <span className="rs-err-dot" />
          <span>
            {tool
              ? t('rs.fail.tool.missing', {
                  tools: s.missing.map((x) => TOOL_NAME[x]).join(t('rs.fail.tool.sep')),
                })
              : t(`rs.fail.${step}`)}
          </span>
        </div>
        <div className="rs-isl-r">
          <span className="rs-isl-bad">{t('rs.fail.step', { n: at + 1 })}</span>
        </div>
      </div>
      <div className="rs-isl-why">
        {tool
          ? t(
              tool === 'git' && p.platform === 'mac'
                ? 'rs.fail.why.git.mac'
                : `rs.fail.why.${tool}`,
            )
          : t(`rs.fail.why.${step}`)}
      </div>
      <div className="rs-isl-bot">
        {dots}
        {copyLink}
      </div>
    </div>
  ) : (
    <div className="rs-island">
      <div className="rs-isl-top">
        <div className="rs-isl-l">
          <span className="rs-live-dot" />
          <span>{t(d ? 'rs.step.download' : `rs.step.${step}`)}</span>
        </div>
        {d ? (
          <div className="rs-isl-r">
            <span className="rs-isl-pct">{pct}%</span>
            {d.mb_per_s > 0 ? (
              <span>
                {t('rs.init.left', {
                  seconds: Math.max(1, Math.round((d.total_mb - d.received_mb) / d.mb_per_s)),
                })}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="rs-isl-bot">
        {dots}
        {d ? (
          <span className="rs-isl-mono">
            {t('rs.init.speed', {
              received: d.received_mb,
              total: d.total_mb,
              speed: d.mb_per_s,
            })}
          </span>
        ) : null}
      </div>
    </div>
  );

  const team = (
    <button type="button" className="rs-lnk" onClick={p.onTeamServer}>
      {t('rs.team')}
    </button>
  );
  const bottom = failed ? (
    <>
      <div className="rs-acts-row">
        {tool ? (
          <>
            <button type="button" className="rs-pri" onClick={() => p.onInstall(tool)}>
              {t('rs.install', { tool: TOOL_NAME[tool] })}
              <ArrowRightIcon />
            </button>
            <button type="button" className="rs-ghost" onClick={p.onRetry}>
              {t('rs.recheck')}
            </button>
          </>
        ) : (
          <button type="button" className="rs-pri" onClick={p.onRetry}>
            {t('rs.retry')}
            <ArrowRightIcon />
          </button>
        )}
      </div>
      <div className="rs-sub-links">
        <button type="button" className="rs-lnk" onClick={p.onSkip}>
          {t('rs.skip')}
        </button>
        <span className="rs-vbar" />
        {team}
      </div>
    </>
  ) : (
    <>
      <button type="button" className="rs-ghost" onClick={p.onEnter}>
        {t('rs.init.enter')}
        <ArrowRightIcon />
      </button>
      <div className="rs-sub-links">
        <span>{t('rs.init.once')}</span>
        <span className="rs-vbar" />
        {team}
      </div>
    </>
  );

  return (
    <div className={`rs-root rs-init${failed ? ' is-failed' : ''}`}>
      <div className="rs-stage">
        <div className="rs-orb">
          <div className="rs-aurora-1" />
          <div className="rs-aurora-2" />
          <div className="rs-ripple rs-rp5" />
          <div className="rs-ripple rs-rp4" />
          <div className="rs-ripple rs-rp3" />
          <div className="rs-ripple rs-rp2" />
          <div className="rs-ripple rs-rp1" />
          <div className="rs-wave" />
          <div className="rs-wave is-late" />
          <div className="rs-arc-1" />
          <div className="rs-arc-2" />
          <div className="rs-spark rs-sp1" />
          <div className="rs-spark rs-sp2" />
          <div className="rs-spark rs-sp3" />
          <div className="rs-spark rs-sp4" />
          <span className="rs-glint rs-gl1">
            <Glint id="rs-g1" size={16} />
          </span>
          <span className="rs-glint rs-gl2">
            <Glint id="rs-g2" size={11} />
          </span>
          <img className="rs-logo-float" src={logo} width={152} height={152} alt="" />
        </div>
        <div className="rs-nm">{title}</div>
        <div className="rs-brand">{t('app.name_latin')}</div>
        <div className="rs-bar">
          <div className="rs-bar-track">
            <div className="rs-bar-fill" style={{ width: `${width}%` }}>
              <span className="rs-bar-head" />
            </div>
          </div>
        </div>
        {island}
      </div>
      <div className="rs-bottom">{bottom}</div>
    </div>
  );
}
