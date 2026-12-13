// /admin 数据加密 (designs PC-企业管理后台-数据加密, 端到端加密-打开 / -找回 / -核对执行器; docs/06 §2.10
// end-to-end tier, M3r). Left: how the workspace's accounts and tokens are kept (平台托管 / 端到端加密),
// what that covers, the workspace key's fingerprint and the plugins paused by it. Right: the holders
// (who can recover the workspace key with their own recovery code) and the executors, each with its
// fingerprint, the new ones waiting for a holder to compare it.
//
// Everything secret happens in this browser: the workspace key and the holders' keys are made here,
// a holder's own key stays in this browser (holder-key-store.ts), and the platform only gets public
// keys and what is sealed to them.
import {
  ADMIN_PERMISSION,
  fingerprintGroups,
  grants,
  importPrivate,
  keyHash,
  newKeyPair,
  newRecoveryCode,
  normalizeRecoveryCode,
  openWith,
  sealTo,
  sealedId,
  unwrapWithCode,
  vouch,
  wrapWithCode,
  type AdminSession,
  type ConfirmHolderRequest,
  type DisableEncryptionRequest,
  type EnableEncryptionRequest,
  type EncryptionHolder,
  type EncryptionRunner,
  type EncryptionStatus,
  type GrantRunnerRequest,
  type HolderKeyRequest,
  type Member,
  type MyHolderKey,
  type OrgUnitRow,
  type RoleRow,
  type RotateWorkspaceKeyRequest,
  type SealedSecretList,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  DownloadIcon,
  HelpIcon,
  LockIcon,
  LogoIcon,
  MonitorIcon,
  PlusIcon,
  Seg,
  ServerIcon,
  VaultIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ago } from './domains-page.tsx';
import { loadHolderKey, saveHolderKey, type HolderKey } from './holder-key-store.ts';

export interface EncryptionCalls {
  enable(r: EnableEncryptionRequest): Promise<unknown>;
  disable(r: DisableEncryptionRequest): Promise<unknown>;
  secrets(): Promise<SealedSecretList>;
  rotate(r: RotateWorkspaceKeyRequest): Promise<unknown>;
  invite(userId: string): Promise<unknown>;
  remove(userId: string): Promise<unknown>;
  remind(userId: string): Promise<unknown>;
  confirm(userId: string, r: ConfirmHolderRequest): Promise<unknown>;
  me(): Promise<MyHolderKey>;
  setMe(r: HolderKeyRequest): Promise<unknown>;
  markDevice(lost: boolean): Promise<unknown>;
  grant(runnerId: string, r: GrantRunnerRequest): Promise<unknown>;
  reject(runnerId: string): Promise<unknown>;
}

/** what the workspace key's copies are sealed under: a holder's or an executor's */
const WS_KEY = 'workspace_key';
/** the recovery code groups typed back when it is first shown (第 2 组, 第 5 组) */
const CHECKED = [1, 4];

type Dlg =
  | { k: 'enable' }
  | { k: 'disable' }
  | { k: 'add' }
  | { k: 'verify'; runner: EncryptionRunner }
  | { k: 'mismatch' }
  | { k: 'recover' }
  | { k: 'recovered' }
  /** a recovery code of their own: invited, lost the old one, or with a new workspace key */
  | { k: 'code'; why: 'invited' | 'lost' | 'rotate' };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** sha256 of each public key shown, for fingerprints */
function useHashes(keys: (string | null)[]) {
  const [hashes, setHashes] = useState<Record<string, string>>({});
  const want = keys.filter((k): k is string => !!k && !hashes[k]);
  useEffect(() => {
    if (!want.length) return;
    let live = true;
    void Promise.all(want.map(async (k) => [k, await keyHash(k)] as const)).then(
      (pairs) => live && setHashes((h) => ({ ...h, ...Object.fromEntries(pairs) })),
    );
    return () => {
      live = false;
    };
  }, [want.join('|')]);
  return (k: string | null) => (k ? (hashes[k] ?? null) : null);
}

const short = (hash: string | null) =>
  hash ? fingerprintGroups(hash).slice(0, 3).join(' · ') : '';

/** admins who could be holders: active, allowed to manage the workspace */
function adminsOf(members: Member[], roles: RoleRow[]) {
  const byKey = new Map(roles.map((r) => [r.key, r]));
  return members.filter(
    (m) =>
      m.status === 'active' &&
      m.roles.some((k) => {
        const r = byKey.get(k);
        return !!r && (r.is_owner || grants(new Set(r.permissions), ADMIN_PERMISSION));
      }),
  );
}

function memberLine(t: Translate, m: Member, roles: RoleRow[], units: OrgUnitRow[]) {
  const r = roles.find((x) => x.key === m.roles[0]);
  const role = r ? (r.name ?? t(`ik.role.${r.key}`)) : '';
  const unitId = m.org_units.find((u) => u.is_primary)?.org_unit_id;
  const unit = units.find((u) => u.id === unitId)?.name;
  return [role, unit].filter(Boolean).join(' · ');
}

export function AdminEncryptionPage(p: {
  session: AdminSession;
  status: EncryptionStatus;
  members: Member[];
  roles: RoleRow[];
  units: OrgUnitRow[];
  calls: EncryptionCalls;
  /** after a change, read everything again */
  onChanged: () => void;
  /** 查看安全审计 */
  onAudit: () => void;
  /** 去改: plugin settings are in the desktop client */
  onOpenPlugins: () => void;
}) {
  const t = useT();
  const s = p.status;
  const ws = p.session.workspace.id;
  const userId = p.session.user.id;
  const on = s.mode === 'e2e';
  const [dlg, setDlg] = useState<Dlg | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [arming, setArming] = useState<string | null>(null);
  // this computer's key: undefined while it is read
  const [local, setLocal] = useState<HolderKey | null | undefined>(undefined);
  const readLocal = () => loadHolderKey(ws, userId).then(setLocal, () => setLocal(null));
  useEffect(() => void readLocal(), [ws, userId]);

  const me = s.holders.find((h) => h.user_id === userId) ?? null;
  const hasLocal = !!local && !!me?.public_key && local.publicKey === me.public_key;
  const holding = !!me && (me.state === 'ready' || me.state === 'lost');
  const canUse = holding && hasLocal;
  const copies = s.holders.filter((h) => h.state === 'ready' || h.state === 'lost').length;
  const hash = useHashes([
    s.workspace_key?.public_key ?? null,
    ...s.runners.map((r) => r.public_key),
  ]);

  // what the others see of this holder: whether their client found their key on this computer
  const told = useRef<boolean | null>(null);
  useEffect(() => {
    if (!on || !holding || local === undefined) return;
    const lost = !hasLocal;
    if (lost === (me!.state === 'lost') || told.current === lost) return;
    told.current = lost;
    void p.calls.markDevice(lost).then(p.onChanged, () => {});
  }, [on, holding, local, hasLocal, me?.state]);

  // something waits for this person: open it once per visit
  const needs: Dlg | null =
    !on || !me || local === undefined
      ? null
      : !me.public_key
        ? { k: 'code', why: 'invited' }
        : !hasLocal
          ? { k: 'recover' }
          : null;
  const opened = useRef(false);
  useEffect(() => {
    if (needs && !opened.current) {
      opened.current = true;
      setDlg(needs);
    }
  }, [needs?.k]);

  const run = (k: string, f: () => Promise<unknown>) => {
    setBusy(k);
    setError(null);
    return f().then(
      () => {
        setBusy(null);
        p.onChanged();
      },
      (e: unknown) => {
        setBusy(null);
        setError(errText(e));
        throw e;
      },
    );
  };

  /** the workspace private key, opened with this computer's key from the holder's copy */
  const workspacePrivate = async () => {
    const m = await p.calls.me();
    if (!local || !m.escrow || m.public_key !== local.publicKey)
      throw new Error(t('adm.e2e.err.no_key'));
    return String((await openWith(local.key, m.escrow)).private_key);
  };

  const sealKeyTo = (publicKey: string, priv: string) =>
    sealTo(publicKey, sealedId(ws, WS_KEY), { private_key: priv });

  const confirmHolder = (h: EncryptionHolder) =>
    void run(`confirm:${h.user_id}`, async () => {
      const priv = await workspacePrivate();
      await p.calls.confirm(h.user_id, { escrow: await sealKeyTo(h.public_key!, priv) });
    }).catch(() => {});

  const pickMode = (k: 'platform' | 'e2e') => {
    if (k === s.mode) return;
    if (!s.can_manage) return setError(t('adm.e2e.owner_only'));
    setError(null);
    setDlg({ k: k === 'e2e' ? 'enable' : 'disable' });
  };

  // ---------- left: 保存方式 ----------
  const scope = (yes: boolean, title: string, sub: string) => (
    <div className="row g10 adm-e2e-scope">
      <span className={`adm-e2e-mark${yes ? ' is-yes' : ''}`}>
        {yes ? (
          <CheckIcon width={13} height={13} strokeWidth={2.6} />
        ) : (
          <CloseIcon width={13} height={13} strokeWidth={2.6} />
        )}
      </span>
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6">{title}</span>
        <span className="f11 t3" style={{ marginTop: 2, lineHeight: 1.5 }}>
          {sub}
        </span>
      </div>
    </div>
  );

  const key = s.workspace_key;
  const left = (
    <div className="adm-card is-wide">
      <div className="row g10">
        <div className="col grow">
          <span className="f16 w7">{t('adm.e2e.mode')}</span>
          <span className="f11 t3" style={{ marginTop: 3 }}>
            {t('adm.e2e.mode.sub')}
          </span>
        </div>
        <span className={`cc-tag ${on ? 'cc-tag-g' : 'cc-tag-n'} adm-e2e-tag`}>
          {t(on ? 'adm.e2e.mode.on' : 'adm.e2e.mode.off')}
        </span>
      </div>
      <div style={{ width: 'max-content' }}>
        <Seg
          size="sm"
          value={s.mode}
          onChange={pickMode}
          items={[
            { key: 'platform', label: t('adm.e2e.platform') },
            { key: 'e2e', label: t('adm.e2e.e2e') },
          ]}
        />
      </div>
      <div className="f12 t2" style={{ lineHeight: 1.6 }}>
        {t(on ? 'adm.e2e.desc.on' : 'adm.e2e.desc.off')}
      </div>
      <div className="col adm-e2e-scopes">
        {scope(true, t('adm.e2e.s.connectors'), t('adm.e2e.s.connectors.sub'))}
        {scope(true, t('adm.e2e.s.env'), t('adm.e2e.s.env.sub'))}
        {scope(true, t('adm.e2e.s.plugins'), t('adm.e2e.s.plugins.sub'))}
        {scope(true, t('adm.e2e.s.personal'), t('adm.e2e.s.personal.sub'))}
        {scope(false, t('adm.e2e.s.kept'), t('adm.e2e.s.kept.sub'))}
      </div>
      {key ? (
        <div className="row g10 adm-e2e-key">
          <span className="ic-box adm-e2e-keyic">
            <VaultIcon width={15} height={15} strokeWidth={2} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f12 w6">{t('adm.e2e.key')}</span>
            <span className="f11 t3" style={{ marginTop: 2 }}>
              {t('adm.e2e.key.fp')} <span className="mono">{short(hash(key.public_key))}</span> ·{' '}
              {t(key.replaced ? 'adm.e2e.key.replaced' : 'adm.e2e.key.made', {
                when: ago(t, key.created_at),
                name: key.created_by,
              })}
            </span>
          </div>
          <span className="f11 t3" style={{ flex: 'none' }}>
            {t('adm.e2e.key.half')}
          </span>
        </div>
      ) : null}
      <span className="grow" />
      {s.paused_plugins.length ? (
        <div className="row g8 adm-callout is-warn">
          <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
            {t(on ? 'adm.e2e.paused' : 'adm.e2e.paused.off', {
              names: s.paused_plugins.map((x) => t('adm.e2e.quoted', { name: x.name })).join(''),
            })}
          </div>
          <button type="button" className="adm-e2e-lnk f11 w6" onClick={p.onOpenPlugins}>
            {t('adm.e2e.paused.fix')}
          </button>
        </div>
      ) : null}
      <div className="row g8 adm-callout is-plain">
        <LockIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
        <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
          {t(on ? 'adm.e2e.back' : 'adm.e2e.owner')}
        </div>
      </div>
    </div>
  );

  // ---------- right: 托管人 ----------
  const holderSub = (h: EncryptionHolder) => {
    const mine = h.user_id === userId;
    switch (h.state) {
      case 'ready':
        return mine
          ? t(hasLocal ? 'adm.e2e.h.ready.here' : 'adm.e2e.h.ready.away')
          : t('adm.e2e.h.ready');
      case 'lost':
        return t('adm.e2e.h.lost', { when: ago(t, h.lost_at ?? h.since) });
      case 'awaiting_confirm':
        return t('adm.e2e.h.awaiting');
      default:
        return t('adm.e2e.h.invited', { when: ago(t, h.since) });
    }
  };
  const holderTag = (h: EncryptionHolder) => {
    const [tone, k] =
      h.state === 'ready'
        ? ['cc-tag-g', 'adm.e2e.h.tag.ready']
        : h.state === 'lost'
          ? ['cc-tag-o', 'adm.e2e.h.tag.lost']
          : h.state === 'awaiting_confirm'
            ? ['cc-tag-o', 'adm.e2e.h.tag.awaiting']
            : ['cc-tag-n', 'adm.e2e.h.tag.invited'];
    return <span className={`cc-tag ${tone} adm-e2e-tag`}>{t(k)}</span>;
  };
  const holderRow = (h: EncryptionHolder) => {
    const mine = h.user_id === userId;
    return (
      <div key={h.user_id} className="row g10 adm-e2e-row">
        <Avatar name={h.name} label={h.name.slice(0, 1)} size={30} fontSize={12} />
        <div className="col grow" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{mine ? t('adm.e2e.h.me', { name: h.name }) : h.name}</span>
          <span className="f11 t3 ell" style={{ marginTop: 2 }}>
            {holderSub(h)}
          </span>
        </div>
        {holderTag(h)}
        {!mine && canUse && h.state === 'awaiting_confirm' ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            disabled={busy !== null}
            onClick={() => confirmHolder(h)}
          >
            {t('adm.e2e.h.confirm')}
          </button>
        ) : null}
        {!mine && canUse && (h.state === 'lost' || h.state === 'invited') ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-ghost"
            disabled={busy !== null}
            onClick={() =>
              void run(`remind:${h.user_id}`, () => p.calls.remind(h.user_id)).catch(() => {})
            }
          >
            {busy === `remind:${h.user_id}` ? t('adm.e2e.h.reminded') : t('adm.e2e.h.remind')}
          </button>
        ) : null}
        {s.can_manage && !(mine && copies <= 1) ? (
          <button
            type="button"
            className={`cc-btn cc-btn-sm ${arming === h.user_id ? 'cc-btn-danger-solid' : 'cc-btn-ghost'}`}
            disabled={busy !== null}
            onBlur={() => setArming((a) => (a === h.user_id ? null : a))}
            onClick={() => {
              if (arming !== h.user_id) return setArming(h.user_id);
              setArming(null);
              void run(`rm:${h.user_id}`, () => p.calls.remove(h.user_id)).catch(() => {});
            }}
          >
            {t(arming === h.user_id ? 'adm.e2e.h.remove_confirm' : 'adm.e2e.h.remove')}
          </button>
        ) : null}
      </div>
    );
  };
  const holders = (
    <div className="adm-card" style={{ gap: 8 }}>
      <div className="row g8">
        <div className="col grow">
          <span className="f14 w7">{t('adm.e2e.holders')}</span>
          <span className="f11 t3" style={{ marginTop: 2 }}>
            {t('adm.e2e.holders.sub')}
          </span>
        </div>
        {s.can_manage ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => setDlg({ k: 'add' })}
          >
            <PlusIcon width={12} height={12} strokeWidth={2.4} />
            {t('adm.e2e.holders.add')}
          </button>
        ) : null}
      </div>
      <div className="col">{s.holders.map(holderRow)}</div>
      {copies < 2 ? (
        <div className="f11 t3" style={{ lineHeight: 1.55 }}>
          {t('adm.e2e.holders.two')}
        </div>
      ) : null}
    </div>
  );

  // ---------- right: 执行器 ----------
  const runnerRow = (r: EncryptionRunner) => {
    const fp = short(hash(r.public_key));
    const when = r.online
      ? t('adm.e2e.r.online')
      : r.state === 'waiting'
        ? t('adm.e2e.r.enrolled', { when: ago(t, r.registered_at) })
        : r.last_seen_at
          ? t('adm.e2e.r.seen', { when: ago(t, r.last_seen_at) })
          : t('adm.e2e.r.offline');
    const tag = !on ? (
      <span className={`cc-tag ${r.online ? 'cc-tag-g' : 'cc-tag-n'} adm-e2e-tag`}>
        {t(r.online ? 'adm.e2e.r.tag.online' : 'adm.e2e.r.tag.offline')}
      </span>
    ) : r.state === 'granted' ? (
      <span className={`cc-tag ${r.online ? 'cc-tag-g' : 'cc-tag-n'} adm-e2e-tag`}>
        {t(r.online ? 'adm.e2e.r.tag.granted' : 'adm.e2e.r.tag.granted_off')}
      </span>
    ) : (
      <span className="cc-tag cc-tag-o adm-e2e-tag">{t('adm.e2e.r.tag.waiting')}</span>
    );
    return (
      <div key={r.runner_id} className="row g10 adm-e2e-row">
        <span className="ic-box adm-e2e-runic">
          <ServerIcon width={15} height={15} strokeWidth={2} />
        </span>
        <div className="col grow" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{r.name}</span>
          <span className="f11 t3 ell" style={{ marginTop: 2 }}>
            {fp ? (
              <>
                {t('adm.e2e.key.fp')} <span className="mono">{fp}</span> ·{' '}
              </>
            ) : null}
            {when}
          </span>
        </div>
        {tag}
        {on && r.state === 'waiting' && canUse && r.key_id ? (
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            onClick={() => setDlg({ k: 'verify', runner: r })}
          >
            {t('adm.e2e.r.verify')}
          </button>
        ) : null}
      </div>
    );
  };
  const executors = (
    <div className="adm-card" style={{ gap: 8, flex: 1 }}>
      <div className="col">
        <span className="f14 w7">{t('adm.e2e.runners')}</span>
        <span className="f11 t3" style={{ marginTop: 2 }}>
          {t(on ? 'adm.e2e.runners.sub' : 'adm.e2e.runners.sub_off')}
        </span>
      </div>
      <div className="col">
        {s.runners.length ? (
          s.runners.map(runnerRow)
        ) : (
          <div className="f12 t3" style={{ padding: '14px 0' }}>
            {t('adm.e2e.runners.none')}
          </div>
        )}
      </div>
      <span className="grow" />
      <div className="row g8 adm-callout is-plain">
        <MonitorIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
        <div className="f11 t2 grow" style={{ lineHeight: 1.55 }}>
          {t('adm.e2e.runners.where')}
        </div>
      </div>
    </div>
  );

  // ---------- what waits for this person ----------
  const banner =
    on && me && local !== undefined ? (
      !me.public_key ? (
        <div className="row g8 adm-callout">
          <VaultIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f12 t2 grow">{t('adm.e2e.b.invited', { name: me.invited_by })}</div>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            onClick={() => setDlg({ k: 'code', why: 'invited' })}
          >
            {t('adm.e2e.b.invited.go')}
          </button>
        </div>
      ) : !hasLocal ? (
        <div className="row g8 adm-callout is-warn">
          <VaultIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f12 t2 grow">{t('adm.e2e.b.recover')}</div>
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri"
            onClick={() => setDlg({ k: 'recover' })}
          >
            {t('adm.e2e.b.recover.go')}
          </button>
        </div>
      ) : me.state === 'awaiting_confirm' ? (
        <div className="row g8 adm-callout is-plain">
          <ClockIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f12 t2 grow">{t('adm.e2e.b.awaiting')}</div>
        </div>
      ) : null
    ) : null;

  const close = () => setDlg(null);
  const done = () => {
    setDlg(null);
    p.onChanged();
  };

  return (
    <>
      <div className="row g10">
        <div className="col grow">
          <span className="f20 w7">{t('adm.nav.encryption')}</span>
          <div className="f12 t3" style={{ marginTop: 2 }}>
            {t('adm.e2e.sub')}
          </div>
        </div>
      </div>
      {banner}
      {error ? (
        <div className="row g8 adm-callout is-deny">
          <WarnIcon width={14} height={14} strokeWidth={2.2} className="adm-callout-ic" />
          <div className="f12 t2 grow">{error}</div>
        </div>
      ) : null}
      <div className="adm-grid adm-e2e-grid">
        {left}
        <div className="col" style={{ gap: 14, minHeight: 0 }}>
          {on ? holders : null}
          {executors}
        </div>
      </div>

      {dlg?.k === 'enable' ? (
        <EnableWizard
          status={s}
          session={p.session}
          candidates={adminsOf(p.members, p.roles).filter((m) => m.user_id !== userId)}
          roles={p.roles}
          units={p.units}
          onClose={close}
          onEnable={async (code, second) => {
            const next = await newKeyPair();
            const mine = await newKeyPair();
            await saveHolderKey(ws, userId, {
              publicKey: mine.publicKey,
              key: await importPrivate(mine.privateKey),
            });
            await p.calls.enable({
              public_key: next.publicKey,
              holder_public_key: mine.publicKey,
              holder_private_key: await wrapWithCode(code, mine.privateKey),
              escrow: await sealKeyTo(mine.publicKey, next.privateKey),
            });
            await readLocal();
            if (second) await p.calls.invite(second);
            done();
          }}
        />
      ) : null}
      {dlg?.k === 'disable' ? (
        <DisableDialog
          count={s.secret_count}
          onClose={close}
          onDisable={async () => {
            const priv = await importPrivate(await workspacePrivate());
            const list = await p.calls.secrets();
            const secrets = await Promise.all(
              list.items.map(async (x) => ({
                id: x.id,
                value: await openWith(priv, x.ciphertext),
              })),
            );
            await p.calls.disable({ secrets });
            done();
          }}
        />
      ) : null}
      {dlg?.k === 'add' ? (
        <AddHolderDialog
          candidates={adminsOf(p.members, p.roles).filter(
            (m) => !s.holders.some((h) => h.user_id === m.user_id),
          )}
          roles={p.roles}
          units={p.units}
          onClose={close}
          onAdd={async (id) => {
            await p.calls.invite(id);
            done();
          }}
        />
      ) : null}
      {dlg?.k === 'verify' ? (
        <VerifyDialog
          runner={dlg.runner}
          hash={hash(dlg.runner.public_key)}
          onClose={close}
          onGrant={async () => {
            const r = dlg.runner;
            const priv = await workspacePrivate();
            await p.calls.grant(r.runner_id, {
              key_id: r.key_id!,
              envelope: await sealKeyTo(r.public_key!, priv),
              vouch: await vouch(priv, await keyHash(r.public_key!)),
            });
            done();
          }}
          onReject={async () => {
            await p.calls.reject(dlg.runner.runner_id);
            p.onChanged();
            setDlg({ k: 'mismatch' });
          }}
        />
      ) : null}
      {dlg?.k === 'mismatch' ? (
        <MismatchCard
          onClose={close}
          onAudit={() => {
            close();
            p.onAudit();
          }}
        />
      ) : null}
      {dlg?.k === 'recover' ? (
        <RecoverDialog
          canAsk={copies > (holding ? 1 : 0)}
          onClose={close}
          onLostCode={() => setDlg({ k: 'code', why: 'lost' })}
          onRecover={async (typed) => {
            const m = await p.calls.me();
            const priv = await unwrapWithCode(typed, m.private_key);
            if (!priv) throw new Error(t('adm.e2e.rec.wrong'));
            await saveHolderKey(ws, userId, {
              publicKey: m.public_key,
              key: await importPrivate(priv),
            });
            told.current = false;
            if (m.escrow) await p.calls.markDevice(false);
            await readLocal();
            p.onChanged();
            setDlg(m.escrow ? { k: 'recovered' } : null);
          }}
        />
      ) : null}
      {dlg?.k === 'recovered' ? (
        <RecoveredCard onClose={close} onRotate={() => setDlg({ k: 'code', why: 'rotate' })} />
      ) : null}
      {dlg?.k === 'code' ? (
        <CodeDialog
          why={dlg.why}
          invitedBy={me?.invited_by ?? ''}
          workspaceName={p.session.workspace.name}
          onClose={close}
          onSaved={async (code) => {
            const mine = await newKeyPair();
            const wrapped = await wrapWithCode(code, mine.privateKey);
            const kept: HolderKey = {
              publicKey: mine.publicKey,
              key: await importPrivate(mine.privateKey),
            };
            if (dlg.why !== 'rotate') {
              await saveHolderKey(ws, userId, kept);
              await p.calls.setMe({ public_key: mine.publicKey, private_key: wrapped });
            } else {
              await p.calls.rotate(await rotation(mine.publicKey, wrapped));
              await saveHolderKey(ws, userId, kept);
            }
            await readLocal();
            done();
          }}
        />
      ) : null}
    </>
  );

  /**
   * 换一把空间密钥: every secret opened with the old key and sealed to the new one, a copy for each
   * holder who has one (this one's to their new key), and the new key only to executors the old one
   * vouched for.
   */
  async function rotation(myPublic: string, myWrapped: string): Promise<RotateWorkspaceKeyRequest> {
    const oldPriv = await workspacePrivate();
    const old = await importPrivate(oldPriv);
    const next = await newKeyPair();
    const list = await p.calls.secrets();
    const secrets = await Promise.all(
      list.items.map(async (x) => ({
        id: x.id,
        ciphertext: await sealTo(
          next.publicKey,
          x.ciphertext.secret_id,
          await openWith(old, x.ciphertext),
        ),
      })),
    );
    const escrows = [{ user_id: userId, escrow: await sealKeyTo(myPublic, next.privateKey) }];
    for (const h of s.holders)
      if (h.user_id !== userId && h.public_key && (h.state === 'ready' || h.state === 'lost'))
        escrows.push({
          user_id: h.user_id,
          escrow: await sealKeyTo(h.public_key, next.privateKey),
        });
    const runners: GrantRunnerRequest[] = [];
    for (const r of s.runners) {
      if (r.state !== 'granted' || !r.public_key || !r.key_id || !r.vouch) continue;
      const h = await keyHash(r.public_key);
      if (r.vouch !== (await vouch(oldPriv, h))) continue;
      runners.push({
        key_id: r.key_id,
        envelope: await sealKeyTo(r.public_key, next.privateKey),
        vouch: await vouch(next.privateKey, h),
      });
    }
    return {
      public_key: next.publicKey,
      escrows,
      my_key: { public_key: myPublic, private_key: myWrapped },
      runners,
      secrets,
    };
  }
}

// ---------- the cards (designs 端到端加密-打开 / -找回 / -核对执行器) ----------

function Card(p: { onClose: () => void; children: ReactNode; label: string }) {
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog adm-e2e-dlg" role="dialog" aria-modal="true" aria-label={p.label}>
        {p.children}
      </div>
    </>
  );
}

/** a step's work: busy while it runs, its failure shown under the button */
function useStep() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void f().then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(errText(e));
      },
    );
  };
  return { busy, error, go };
}

function StepError(p: { error: string | null }) {
  return p.error ? (
    <div className="row g6 adm-e2e-err">
      <WarnIcon width={13} height={13} strokeWidth={2.2} />
      <span>{p.error}</span>
    </div>
  ) : null;
}

function Check(p: { ok: boolean; children: ReactNode }) {
  return (
    <div className="adm-e2e-chk">
      {p.ok ? (
        <CheckIcon width={15} height={15} strokeWidth={2.6} className="is-ok" />
      ) : (
        <WarnIcon width={15} height={15} strokeWidth={2.2} className="is-warn" />
      )}
      <span>{p.children}</span>
    </div>
  );
}

function CodeGrid(p: { code: string[]; hide?: number[] }) {
  return (
    <div className="adm-e2e-code">
      {p.code.map((g, i) => (
        <span key={i}>
          <em>{i + 1}</em>
          {p.hide?.includes(i) ? '••••' : g}
        </span>
      ))}
    </div>
  );
}

function CodeActions(p: { code: string[]; workspaceName: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const text = p.code.join('-');
  return (
    <div className="row g8">
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-sec grow"
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        <CopyIcon width={13} height={13} strokeWidth={2.2} />
        {t(copied ? 'adm.e2e.code.copied' : 'adm.e2e.code.copy')}
      </button>
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-sec grow"
        onClick={() => {
          const body = t('adm.e2e.code.file', { workspace: p.workspaceName, code: text });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob([body], { type: 'text/plain;charset=utf-8' }));
          a.download = t('adm.e2e.code.file_name');
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        }}
      >
        <DownloadIcon width={13} height={13} strokeWidth={2.2} />
        {t('adm.e2e.code.save')}
      </button>
    </div>
  );
}

function SavedBox(p: { checked: boolean; onChange: (v: boolean) => void }) {
  const t = useT();
  return (
    <label className="row g8 adm-e2e-saved" onClick={() => p.onChange(!p.checked)}>
      <span
        role="checkbox"
        aria-checked={p.checked}
        tabIndex={0}
        className={`cc-checkbox${p.checked ? ' is-checked' : ''}`}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            p.onChange(!p.checked);
          }
        }}
      >
        {p.checked ? <CheckIcon width={12} height={12} strokeWidth={3} /> : null}
      </span>
      <span className="f13">{t('adm.e2e.code.stored')}</span>
    </label>
  );
}

function EnableWizard(p: {
  status: EncryptionStatus;
  session: AdminSession;
  candidates: Member[];
  roles: RoleRow[];
  units: OrgUnitRow[];
  onClose: () => void;
  onEnable: (code: string[], second: string | null) => Promise<void>;
}) {
  const t = useT();
  const [step, setStep] = useState(1);
  const code = useMemo(newRecoveryCode, []);
  const [stored, setStored] = useState(false);
  const [typed, setTyped] = useState<Record<number, string>>({});
  const [second, setSecond] = useState<string | null>(p.candidates[0]?.user_id ?? null);
  const { busy, error, go } = useStep();
  const online = (role: string) =>
    p.status.runners.filter((r) => r.online && r.roles.includes(role)).length;
  const bots = online('bot');
  const releases = online('release');
  // read as a code is: case ignored, O for 0, I and L for 1
  const typedOk = CHECKED.every(
    (i) => (typed[i] ?? '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1') === code[i],
  );
  const picked = p.candidates.find((m) => m.user_id === second);
  const head = (n: number, title: string, sub: string) => (
    <>
      <div className="adm-e2e-stp">
        {n === 1 ? t('adm.e2e.w.first', { n, all: 4 }) : t('adm.e2e.w.step', { n, all: 4 })}
      </div>
      <div className="adm-e2e-h">{title}</div>
      <div className="f13 t2 adm-e2e-lead">{sub}</div>
    </>
  );
  return (
    <Card onClose={busy ? () => {} : p.onClose} label={t('adm.e2e.w.title')}>
      {step === 1 ? (
        <>
          {head(1, t('adm.e2e.w1.title'), t('adm.e2e.w1.sub'))}
          <div style={{ marginTop: 16 }}>
            <Check ok={bots > 0}>
              {bots > 0 ? t('adm.e2e.w1.bots', { n: bots }) : t('adm.e2e.w1.no_bots')}
            </Check>
            <Check ok={releases > 0}>
              {t(releases > 0 ? 'adm.e2e.w1.release' : 'adm.e2e.w1.no_release')}
            </Check>
            <Check ok>{t('adm.e2e.w1.secrets', { n: p.status.secret_count })}</Check>
            {p.status.paused_plugins.map((x) => (
              <Check key={x.module_id} ok={false}>
                {t('adm.e2e.w1.paused', { name: x.name })}
              </Check>
            ))}
          </div>
          <span className="grow" />
          <div className="adm-e2e-note">
            <LockIcon width={14} height={14} />
            <span>{t('adm.e2e.w1.kept')}</span>
          </div>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
            onClick={() => setStep(2)}
          >
            {t('adm.e2e.w.next')}
          </button>
          <button type="button" className="adm-e2e-alt" onClick={p.onClose}>
            {t('adm.e2e.w.cancel')}
          </button>
        </>
      ) : null}
      {step === 2 ? (
        <>
          {head(2, t('adm.e2e.w2.title'), t('adm.e2e.w2.sub'))}
          <div style={{ marginTop: 18 }}>
            <CodeGrid code={code} />
          </div>
          <div style={{ marginTop: 10 }}>
            <CodeActions code={code} workspaceName={p.session.workspace.name} />
          </div>
          <div className="adm-e2e-note is-warn" style={{ marginTop: 14 }}>
            <WarnIcon width={14} height={14} />
            <span>{t('adm.e2e.code.once')}</span>
          </div>
          <span className="grow" />
          <SavedBox checked={stored} onChange={setStored} />
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
            disabled={!stored}
            onClick={() => setStep(3)}
          >
            {t('adm.e2e.w.next')}
          </button>
        </>
      ) : null}
      {step === 3 ? (
        <>
          {head(3, t('adm.e2e.w3.title'), t('adm.e2e.w3.sub'))}
          <div style={{ marginTop: 18 }}>
            <CodeGrid code={code} hide={CHECKED} />
          </div>
          <div className="row g10" style={{ marginTop: 16 }}>
            {CHECKED.map((i) => (
              <div key={i} className="grow cc-field" style={{ gap: 5 }}>
                <div className="cc-field-hd">{t('adm.e2e.w3.group', { n: i + 1 })}</div>
                <label className="cc-input mono">
                  <input
                    value={typed[i] ?? ''}
                    maxLength={4}
                    aria-label={t('adm.e2e.w3.group', { n: i + 1 })}
                    onChange={(e) => setTyped((x) => ({ ...x, [i]: e.target.value.trim() }))}
                  />
                </label>
              </div>
            ))}
          </div>
          {CHECKED.every((i) => (typed[i] ?? '').length === 4) && !typedOk ? (
            <StepError error={t('adm.e2e.w3.wrong')} />
          ) : null}
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
            disabled={!typedOk}
            onClick={() => setStep(4)}
          >
            {t('adm.e2e.w.next')}
          </button>
          <button type="button" className="adm-e2e-alt" onClick={() => setStep(2)}>
            {t('adm.e2e.w3.back')}
          </button>
        </>
      ) : null}
      {step === 4 ? (
        <>
          {head(4, t('adm.e2e.w4.title'), t('adm.e2e.w4.sub'))}
          <div className="col adm-e2e-picks">
            {p.candidates.map((m) => (
              <div
                key={m.user_id}
                role="radio"
                aria-checked={second === m.user_id}
                className={`adm-e2e-pick${second === m.user_id ? ' is-on' : ''}`}
                onClick={() => setSecond(m.user_id)}
              >
                <span className={`cc-radio${second === m.user_id ? ' is-checked' : ''}`} />
                <Avatar
                  name={m.display_name}
                  label={m.display_name.slice(0, 1)}
                  size={30}
                  fontSize={12}
                />
                <div className="col grow" style={{ minWidth: 0 }}>
                  <span className="f13 w6 ell">{m.display_name}</span>
                  <span className="f11 t3 ell">{memberLine(t, m, p.roles, p.units)}</span>
                </div>
              </div>
            ))}
            <div
              role="radio"
              aria-checked={second === null}
              className={`adm-e2e-pick${second === null ? ' is-on' : ''}`}
              onClick={() => setSecond(null)}
            >
              <span className={`cc-radio${second === null ? ' is-checked' : ''}`} />
              <span className="ic-box adm-e2e-runic">
                <CloseIcon width={14} height={14} strokeWidth={2.2} />
              </span>
              <div className="col grow">
                <span className="f13 w6">{t('adm.e2e.w4.later')}</span>
                <span className="f11 t3">{t('adm.e2e.w4.later.sub')}</span>
              </div>
            </div>
          </div>
          {picked ? (
            <div className="f12 t3 adm-e2e-lead">
              {t('adm.e2e.w4.then', { name: picked.display_name })}
            </div>
          ) : null}
          <span className="grow" />
          <StepError error={error} />
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
            disabled={busy}
            onClick={() => go(() => p.onEnable(code, second))}
          >
            {busy ? (
              <span className="cc-spinner cc-spinner-sm" />
            ) : (
              <VaultIcon width={16} height={16} strokeWidth={2} />
            )}
            {t(busy ? 'adm.e2e.w4.busy' : 'adm.e2e.w4.go')}
          </button>
        </>
      ) : null}
    </Card>
  );
}

function DisableDialog(p: { count: number; onClose: () => void; onDisable: () => Promise<void> }) {
  const t = useT();
  const { busy, error, go } = useStep();
  return (
    <Card onClose={busy ? () => {} : p.onClose} label={t('adm.e2e.off.title')}>
      <div className="adm-e2e-hero">
        <span className="adm-e2e-ib is-o">
          <LockIcon width={26} height={26} strokeWidth={2.1} />
        </span>
        <div className="adm-e2e-h">{t('adm.e2e.off.title')}</div>
        <div className="f13 t2 adm-e2e-lead">{t('adm.e2e.off.sub', { n: p.count })}</div>
      </div>
      <div style={{ marginTop: 14 }}>
        <Check ok>{t('adm.e2e.off.c1')}</Check>
        <Check ok={false}>{t('adm.e2e.off.c2')}</Check>
      </div>
      <span className="grow" />
      <StepError error={error} />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-danger-solid adm-e2e-btn"
        disabled={busy}
        onClick={() => go(p.onDisable)}
      >
        {busy ? <span className="cc-spinner cc-spinner-sm" /> : null}
        {t(busy ? 'adm.e2e.off.busy' : 'adm.e2e.off.go')}
      </button>
      <button type="button" className="adm-e2e-alt" onClick={p.onClose} disabled={busy}>
        {t('adm.e2e.w.cancel')}
      </button>
    </Card>
  );
}

function AddHolderDialog(p: {
  candidates: Member[];
  roles: RoleRow[];
  units: OrgUnitRow[];
  onClose: () => void;
  onAdd: (userId: string) => Promise<void>;
}) {
  const t = useT();
  const [picked, setPicked] = useState<string | null>(p.candidates[0]?.user_id ?? null);
  const { busy, error, go } = useStep();
  const who = p.candidates.find((m) => m.user_id === picked);
  return (
    <Card onClose={p.onClose} label={t('adm.e2e.add.title')}>
      <div className="adm-e2e-h" style={{ marginTop: 0 }}>
        {t('adm.e2e.add.title')}
      </div>
      <div className="f13 t2 adm-e2e-lead">{t('adm.e2e.add.sub')}</div>
      <div className="col adm-e2e-picks">
        {p.candidates.length ? (
          p.candidates.map((m) => (
            <div
              key={m.user_id}
              role="radio"
              aria-checked={picked === m.user_id}
              className={`adm-e2e-pick${picked === m.user_id ? ' is-on' : ''}`}
              onClick={() => setPicked(m.user_id)}
            >
              <span className={`cc-radio${picked === m.user_id ? ' is-checked' : ''}`} />
              <Avatar
                name={m.display_name}
                label={m.display_name.slice(0, 1)}
                size={30}
                fontSize={12}
              />
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f13 w6 ell">{m.display_name}</span>
                <span className="f11 t3 ell">{memberLine(t, m, p.roles, p.units)}</span>
              </div>
            </div>
          ))
        ) : (
          <div className="f12 t3">{t('adm.e2e.add.none')}</div>
        )}
      </div>
      {who ? (
        <div className="f12 t3 adm-e2e-lead">
          {t('adm.e2e.w4.then', { name: who.display_name })}
        </div>
      ) : null}
      <span className="grow" />
      <StepError error={error} />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
        disabled={!picked || busy}
        onClick={() => picked && go(() => p.onAdd(picked))}
      >
        {t('adm.e2e.add.go')}
      </button>
      <button type="button" className="adm-e2e-alt" onClick={p.onClose}>
        {t('adm.e2e.w.cancel')}
      </button>
    </Card>
  );
}

function VerifyDialog(p: {
  runner: EncryptionRunner;
  hash: string | null;
  onClose: () => void;
  onGrant: () => Promise<void>;
  onReject: () => Promise<void>;
}) {
  const t = useT();
  const { busy, error, go } = useStep();
  return (
    <Card onClose={busy ? () => {} : p.onClose} label={t('adm.e2e.v.label')}>
      <div className="adm-e2e-stp">{t('adm.e2e.v.label')}</div>
      <div className="adm-e2e-h">{p.runner.name}</div>
      <div className="f13 t2 adm-e2e-lead">
        {t('adm.e2e.v.sub', { when: ago(t, p.runner.registered_at) })}
      </div>
      <div className="cc-field-hd" style={{ marginTop: 18 }}>
        {t('adm.e2e.v.got')}
      </div>
      <div className="adm-e2e-fp">
        {(p.hash ? fingerprintGroups(p.hash) : []).map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </div>
      <div className="f12 t3 adm-e2e-lead" style={{ marginTop: 14 }}>
        {t('adm.e2e.v.where')}
      </div>
      <span className="grow" />
      <StepError error={error} />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
        disabled={busy || !p.hash}
        onClick={() => go(p.onGrant)}
      >
        <CheckIcon width={16} height={16} strokeWidth={2.4} />
        {t('adm.e2e.v.yes')}
      </button>
      <button
        type="button"
        className="adm-e2e-alt is-danger"
        disabled={busy}
        onClick={() => go(p.onReject)}
      >
        {t('adm.e2e.v.no')}
      </button>
    </Card>
  );
}

function MismatchCard(p: { onClose: () => void; onAudit: () => void }) {
  const t = useT();
  return (
    <Card onClose={p.onClose} label={t('adm.e2e.m.title')}>
      <div className="adm-e2e-hero">
        <span className="adm-e2e-ib is-r">
          <WarnIcon width={26} height={26} strokeWidth={2.1} />
        </span>
        <div className="adm-e2e-h">{t('adm.e2e.m.title')}</div>
        <div className="f13 t2 adm-e2e-lead">{t('adm.e2e.m.sub')}</div>
      </div>
      <div style={{ marginTop: 16 }}>
        <Check ok>{t('adm.e2e.m.c1')}</Check>
        <Check ok>{t('adm.e2e.m.c2')}</Check>
      </div>
      <span className="grow" />
      <div className="adm-e2e-note">
        <HelpIcon width={14} height={14} />
        <span>{t('adm.e2e.m.again')}</span>
      </div>
      <button type="button" className="cc-btn cc-btn-lg cc-btn-sec adm-e2e-btn" onClick={p.onAudit}>
        {t('adm.e2e.m.audit')}
      </button>
    </Card>
  );
}

function RecoverDialog(p: {
  /** another holder could confirm a new code */
  canAsk: boolean;
  onClose: () => void;
  onLostCode: () => void;
  onRecover: (typed: string) => Promise<void>;
}) {
  const t = useT();
  const [typed, setTyped] = useState('');
  const { busy, error, go } = useStep();
  const ok = !!normalizeRecoveryCode(typed);
  return (
    <Card onClose={busy ? () => {} : p.onClose} label={t('adm.e2e.rec.title')}>
      <div className="adm-e2e-hero">
        <span className="adm-e2e-ib is-o">
          <VaultIcon width={26} height={26} strokeWidth={2.1} />
        </span>
        <div className="adm-e2e-h">{t('adm.e2e.rec.title')}</div>
        <div className="f13 t2 adm-e2e-lead">{t('adm.e2e.rec.sub')}</div>
      </div>
      <div className="cc-field" style={{ gap: 5, marginTop: 22 }}>
        <div className="cc-field-hd">{t('adm.e2e.rec.code')}</div>
        <label className={`cc-input mono${error ? ' is-error' : ''}`}>
          <input
            value={typed}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
            aria-label={t('adm.e2e.rec.code')}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ok && !busy) go(() => p.onRecover(typed));
            }}
          />
        </label>
        <div className="f11 t3" style={{ marginTop: 4 }}>
          {t('adm.e2e.rec.hint')}
        </div>
      </div>
      <StepError error={error} />
      <span className="grow" />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
        disabled={!ok || busy}
        onClick={() => go(() => p.onRecover(typed))}
      >
        {busy ? <span className="cc-spinner cc-spinner-sm" /> : null}
        {t(busy ? 'adm.e2e.rec.busy' : 'adm.e2e.rec.go')}
      </button>
      {p.canAsk ? (
        <button type="button" className="adm-e2e-alt" disabled={busy} onClick={p.onLostCode}>
          {t('adm.e2e.rec.lost')}
        </button>
      ) : null}
    </Card>
  );
}

function RecoveredCard(p: { onClose: () => void; onRotate: () => void }) {
  const t = useT();
  return (
    <Card onClose={p.onClose} label={t('adm.e2e.rd.title')}>
      <div className="adm-e2e-hero">
        <span className="adm-e2e-ib is-g">
          <CheckIcon width={26} height={26} strokeWidth={2.1} />
        </span>
        <div className="adm-e2e-h">{t('adm.e2e.rd.title')}</div>
        <div className="f13 t2 adm-e2e-lead">{t('adm.e2e.rd.sub')}</div>
      </div>
      <div className="adm-e2e-note is-warn" style={{ marginTop: 18 }}>
        <WarnIcon width={14} height={14} />
        <span>{t('adm.e2e.rd.advice')}</span>
      </div>
      <div style={{ marginTop: 10 }}>
        <Check ok>{t('adm.e2e.rd.c1')}</Check>
        <Check ok>{t('adm.e2e.rd.c2')}</Check>
      </div>
      <span className="grow" />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
        onClick={p.onRotate}
      >
        {t('adm.e2e.rd.rotate')}
      </button>
      <button type="button" className="adm-e2e-alt" onClick={p.onClose}>
        {t('adm.e2e.rd.keep')}
      </button>
    </Card>
  );
}

/** A recovery code of their own: shown once, kept before anything is sent. */
function CodeDialog(p: {
  why: 'invited' | 'lost' | 'rotate';
  invitedBy: string;
  workspaceName: string;
  onClose: () => void;
  onSaved: (code: string[]) => Promise<void>;
}) {
  const t = useT();
  const code = useMemo(newRecoveryCode, []);
  const [stored, setStored] = useState(p.why === 'invited');
  const { busy, error, go } = useStep();
  const k = `adm.e2e.c.${p.why}`;
  return (
    <Card onClose={busy ? () => {} : p.onClose} label={t(`${k}.title`, { name: p.invitedBy })}>
      <div className="adm-e2e-hero">
        {p.why === 'invited' ? (
          <LogoIcon width={64} height={64} />
        ) : (
          <span className={`adm-e2e-ib ${p.why === 'rotate' ? 'is-g' : 'is-o'}`}>
            <VaultIcon width={26} height={26} strokeWidth={2.1} />
          </span>
        )}
        <div className="adm-e2e-h">
          {t(`${k}.title`, { name: p.invitedBy, workspace: p.workspaceName })}
        </div>
        <div className="f13 t2 adm-e2e-lead">
          {t(`${k}.sub`, { name: p.invitedBy, workspace: p.workspaceName })}
        </div>
      </div>
      <div style={{ marginTop: 18 }}>
        <CodeGrid code={code} />
      </div>
      {p.why === 'invited' ? (
        <div className="f12 t3 adm-e2e-lead">{t('adm.e2e.c.yours')}</div>
      ) : (
        <div style={{ marginTop: 10 }}>
          <CodeActions code={code} workspaceName={p.workspaceName} />
        </div>
      )}
      <span className="grow" />
      {p.why !== 'rotate' ? (
        <div className="adm-e2e-note">
          <ClockIcon width={14} height={14} />
          <span>{t(`${k}.wait`, { name: p.invitedBy })}</span>
        </div>
      ) : (
        <div className="adm-e2e-note is-warn">
          <WarnIcon width={14} height={14} />
          <span>{t('adm.e2e.code.once')}</span>
        </div>
      )}
      {p.why === 'invited' ? null : <SavedBox checked={stored} onChange={setStored} />}
      <StepError error={error} />
      <button
        type="button"
        className="cc-btn cc-btn-lg cc-btn-pri adm-e2e-btn"
        disabled={!stored || busy}
        onClick={() => go(() => p.onSaved(code))}
      >
        {busy ? <span className="cc-spinner cc-spinner-sm" /> : null}
        {t(busy ? 'adm.e2e.c.busy' : `${k}.go`)}
      </button>
    </Card>
  );
}
