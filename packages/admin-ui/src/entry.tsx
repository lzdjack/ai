// Getting into /admin (designs PC-邀请失效与切号 tile 3 and PC-企业管理后台-进入与失效): confirm the
// workspace before the one-time code is used, or say why the page cannot open and send the person
// back to the desktop client, the only way in.
import { AlertIcon, CheckIcon, ExternalIcon, LockIcon, ShieldIcon, useT } from '@cloudcraft/ui-kit';
import type { ReactNode } from 'react';

function StatePage(p: {
  tone: 'red' | 'blue' | 'orange';
  icon: ReactNode;
  title: string;
  lines: [string, string];
  children: ReactNode;
}) {
  return (
    <div className="adm-root">
      <section className="adm-state glass" role="alert">
        <span className={`adm-big is-${p.tone}`}>{p.icon}</span>
        <div className="f18 w7" style={{ marginTop: 12 }}>
          {p.title}
        </div>
        <div className="f13 t2 adm-state-tx">
          {p.lines[0]}
          <br />
          {p.lines[1]}
        </div>
        <div className="row g10" style={{ marginTop: 16 }}>
          {p.children}
        </div>
      </section>
    </div>
  );
}

/** 确认进入「…」企业管理后台？ The code is used only on 确认. */
export function AdminConfirm(p: {
  workspaceName: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const t = useT();
  return (
    <StatePage
      tone="blue"
      icon={<ShieldIcon width={24} height={24} strokeWidth={2.2} />}
      title={t('adm.confirm.title', { name: p.workspaceName })}
      lines={[t('adm.confirm.body_a'), t('adm.confirm.body_b')]}
    >
      <button type="button" className="cc-btn cc-btn-sec" onClick={p.onCancel} disabled={p.busy}>
        {t('adm.confirm.cancel')}
      </button>
      <button type="button" className="cc-btn cc-btn-pri" onClick={p.onConfirm} disabled={p.busy}>
        <CheckIcon width={14} height={14} />
        {t('adm.confirm.go')}
      </button>
    </StatePage>
  );
}

/**
 * Why /admin is not open: the link expired or was used, nobody is signed in here (opened directly,
 * signed out, the session ended), or the account may not manage the workspace.
 */
export type AdminNoticeKind = 'expired' | 'signed_out' | 'forbidden';

export function AdminNotice(p: {
  kind: AdminNoticeKind;
  /** the workspace the permission is missing for, when known */
  workspaceName?: string | undefined;
  onOpenDesktop: () => void;
}) {
  const t = useT();
  const open = (
    <button type="button" className="cc-btn cc-btn-pri" onClick={p.onOpenDesktop}>
      <ExternalIcon width={14} height={14} />
      {t('adm.open_desktop')}
    </button>
  );
  if (p.kind === 'expired')
    return (
      <StatePage
        tone="red"
        icon={<AlertIcon width={24} height={24} strokeWidth={2.2} />}
        title={t('adm.expired.title')}
        lines={[t('adm.expired.body_a'), t('adm.expired.body_b')]}
      >
        {open}
      </StatePage>
    );
  if (p.kind === 'forbidden')
    return (
      <StatePage
        tone="orange"
        icon={<ShieldIcon width={24} height={24} strokeWidth={2.2} />}
        title={
          p.workspaceName ? t('adm.no.title', { name: p.workspaceName }) : t('adm.no.title_any')
        }
        lines={[t('adm.no.body_a'), t('adm.no.body_b')]}
      >
        {open}
      </StatePage>
    );
  return (
    <StatePage
      tone="blue"
      icon={<LockIcon width={24} height={24} strokeWidth={2.2} />}
      title={t('adm.out.title')}
      lines={[t('adm.out.body_a'), t('adm.out.body_b')]}
    >
      {open}
    </StatePage>
  );
}
