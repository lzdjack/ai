// 对话里「差一步，你来填」的卡（docs/10 §6.6）：AI 先填好的写在卡上，点开就是设置页上那张表单，密码和令牌由本人填。
import type {
  AiFormCard,
  AiSettingsView,
  EnvAccountRow,
  EnvironmentRow,
  Member,
  OrgUnitRow,
  PluginInfo,
  RoleRow,
  RunnerConnectInfo,
  RunnerSummary,
} from '@cloudcraft/core-protocol';
import { LockIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { InviteDialog, ResetLinkDialog } from './org-dialogs.tsx';
import type { OrgCalls } from './org-parts.tsx';
import { ConnectorDrawer } from './onboarding-drawers.tsx';
import { AccountDrawer, type AccountStart } from './onboarding-env.tsx';
import { errText, type OnboardingCalls } from './onboarding-parts.tsx';
import { ConnectDialog } from './runner-connect.tsx';
import { ModelServiceDialog } from './settings-ai.tsx';
import type { PlatformCalls } from './settings-parts.tsx';

export interface FormWorld {
  calls: OnboardingCalls;
  platform: PlatformCalls;
  org: OrgCalls;
  /** 浏览器打开云匠用的地址 */
  browserUrl: string;
}

interface Opened {
  w: FormWorld;
  card: AiFormCard;
  onClose: () => void;
  onDone: () => void;
}
type Values = Record<string, never>;

const RUNNERS_EVERY_MS = 5000;

/** 每种表单打开前先读什么、怎么摆 */
const FORMS: Record<string, (p: Opened) => ReactNode> = {
  'settings.add_account': (p) => <AccountForm {...p} />,
  'settings.account_password': (p) => <AccountForm {...p} />,
  'settings.connect': (p) => <PlatformForm {...p} />,
  'settings.add_runner': (p) => <RunnerForm {...p} />,
  'settings.model_service': (p) => <ModelForm {...p} />,
  'members.invite': (p) => <InviteForm {...p} />,
  'members.reset_link': (p) => <ResetForm {...p} />,
};

/** 打开前要读的；读不到就说原因，在读的时候先盖一层 */
function useRead<T>(read: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    read().then(
      (x) => live && setData(x),
      (e) => live && setError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, []);
  return { data, error };
}

function Opening({ error, onClose }: { error: string | null; onClose: () => void }) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" onClick={onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: 360 }}>
        {error ? (
          <div className="wb-err">{error}</div>
        ) : (
          <span className="row g8 f13 t2">
            <span className="cc-spinner cc-spinner-sm" />
            {t('aic.form.opening')}
          </span>
        )}
      </div>
    </>
  );
}

function AccountForm({ w, card, onClose, onDone }: Opened) {
  const t = useT();
  const v = card.values as Values;
  const project = String(v.project_id);
  const { data, error } = useRead<{ envs: EnvironmentRow[]; accounts: EnvAccountRow[] }>(
    async () => {
      const [envs, accounts] = await Promise.all([
        w.calls.environments(project),
        w.calls.envAccounts(project),
      ]);
      return { envs, accounts };
    },
  );
  const account = data?.accounts.find((a) => a.id === v.account_id);
  const envId = account?.environment_id ?? v.environment_id ?? data?.envs[0]?.id;
  const gone = v.account_id && !account ? t('error.env_account.not_found') : null;
  if (!data || gone || !envId)
    return <Opening error={error ?? (data && (gone ?? t('aic.form.no_env')))} onClose={onClose} />;
  return (
    <AccountDrawer
      calls={w.calls}
      projectId={project}
      envs={data.envs}
      envId={envId}
      account={account}
      roles={[...new Set(data.accounts.map((a) => a.role_name))]}
      start={{ ...(v as Omit<AccountStart, 'key'>), key: card.id }}
      onClose={onClose}
      onSaved={onDone}
    />
  );
}

function PlatformForm({ w, card, onClose, onDone }: Opened) {
  const { data, error } = useRead<PluginInfo[]>(() => w.calls.plugins());
  const v = card.values as { platform: string; name?: string; config: Record<string, unknown> };
  if (!data) return <Opening error={error} onClose={onClose} />;
  return (
    <ConnectorDrawer
      calls={w.calls}
      plugins={data}
      initialPlugin={v.platform}
      start={{ key: card.id, name: v.name, config: v.config }}
      onClose={onClose}
      onSaved={onDone}
    />
  );
}

/** 登记以后窗口留着：安装命令只显示这一次，还要等那台机器连上 */
function RunnerForm({ w, card, onClose, onDone }: Opened) {
  const { data, error } = useRead<{ info: RunnerConnectInfo }>(async () => ({
    info: await w.platform.runnerConnect(),
  }));
  const [runners, setRunners] = useState<RunnerSummary[] | null>(null);
  const [made, setMade] = useState(false);
  useEffect(() => {
    if (!made) return;
    const load = () => void w.platform.runners().then(setRunners, () => {});
    load();
    const id = setInterval(load, RUNNERS_EVERY_MS);
    return () => clearInterval(id);
  }, [made, w.platform]);
  if (!data) return <Opening error={error} onClose={onClose} />;
  return (
    <ConnectDialog
      platform={w.platform}
      browserUrl={w.browserUrl}
      info={data.info}
      runners={runners}
      start={{ ...(card.values as { name?: string; role?: 'bot' | 'release' }), key: card.id }}
      onMade={() => setMade(true)}
      onClose={made ? onDone : onClose}
    />
  );
}

function ModelForm({ w, card, onClose, onDone }: Opened) {
  const { data, error } = useRead<AiSettingsView>(() => w.platform.ai());
  if (!data) return <Opening error={error} onClose={onClose} />;
  return (
    <ModelServiceDialog
      ai={data}
      platform={w.platform}
      start={{ ...(card.values as object), key: card.id }}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

function InviteForm({ w, card, onClose, onDone }: Opened) {
  const { data, error } = useRead<{ roles: RoleRow[]; units: OrgUnitRow[]; members: Member[] }>(
    async () => {
      const [roles, units, members] = await Promise.all([
        w.org.roles(),
        w.org.orgUnits(),
        w.org.members(),
      ]);
      return { roles, units, members };
    },
  );
  const v = card.values as { email?: string; role_key?: string; org_unit_id?: string };
  if (!data) return <Opening error={error} onClose={onClose} />;
  return (
    <InviteDialog
      calls={w.org}
      {...data}
      unitId={v.org_unit_id ?? null}
      start={{ key: card.id, email: v.email, role_key: v.role_key }}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/** 打开就生成；这里不能由管理员重置的，说清楚怎么办 */
function ResetForm({ w, card, onClose, onDone }: Opened) {
  const t = useT();
  const v = card.values as { user_id: string; name: string; email: string };
  const { resetLink } = w.org;
  const make = useCallback((id: string) => resetLink!(id, card.id), [resetLink, card.id]);
  if (!resetLink) return <Opening error={t('error.auth.reset_link_forbidden')} onClose={onClose} />;
  return (
    <ResetLinkDialog
      member={{ user_id: v.user_id, display_name: v.name, email: v.email }}
      make={make}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/** 对话里的那张卡 */
export function FormCard(p: {
  card: AiFormCard;
  /** 能不能在这里打开表单 */
  world?: FormWorld;
  /** 存好了：重读这一条，卡就变成做完 */
  onDone: () => void;
}) {
  const t = useT();
  const { card } = p;
  const [open, setOpen] = useState(false);
  const form = FORMS[card.action];
  return (
    <section className="cc-card cc-uis">
      <div className="cc-uis-hd">
        <span className="cc-uis-ic">
          <LockIcon />
        </span>
        <span className="cc-uis-title">{card.text}</span>
        <span className={`cc-tag ${card.done ? 'cc-tag-g' : 'cc-tag-o'}`}>
          {t(card.done ? 'aic.form.done' : 'action.level.person')}
        </span>
      </div>
      {card.fields.length ? (
        <div className="cc-uis-list">
          {card.fields.map((f) => (
            <div key={f.label} className="cc-uis-row">
              <span className="t3">{f.label}</span>
              <span className="grow" />
              <span className="ellip">{f.value}</span>
            </div>
          ))}
        </div>
      ) : null}
      {card.done ? null : (
        <>
          <div className="cc-uis-foot">
            <LockIcon />
            {t('aic.form.left', { left: card.left })}
          </div>
          {form && p.world ? (
            <div className="cc-uis-fa">
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri"
                onClick={() => setOpen(true)}
              >
                {t('aic.form.open')}
              </button>
            </div>
          ) : null}
        </>
      )}
      {open && form && p.world
        ? // 画到整个窗口上：留在对话栏里会被栏的边裁掉，看不到「保存」
          createPortal(
            form({
              w: p.world,
              card,
              onClose: () => setOpen(false),
              onDone: () => {
                setOpen(false);
                p.onDone();
              },
            }),
            document.body,
          )
        : null}
    </section>
  );
}
