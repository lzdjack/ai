// The wizard's right-hand drawers (06 §10.3 items 1, 2, 4; designs PC-步骤器-1-新建连接器鉴权,
// PC-步骤器-2-挑选仓库, PC-步骤器-2-微调配置). The connector form is rendered from the plugin's
// configSchema / authSchema; field names come from i18n (plugin.<id>.<field>) with the schema title as
// fallback, so no platform is written into the page.
import type {
  ConnectorRow,
  PluginInfo,
  ProjectRow,
  RemoteBranch,
  RemoteRepo,
  RepoRow,
  RepoSettings,
  VerifyResult,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  FolderIcon,
  GlobeIcon,
  LockIcon,
  PencilIcon,
  RefreshIcon,
  ScrollArea,
  SearchIcon,
  SparkleOutlineIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  Mark,
  errText,
  repoName,
  repoTile,
  type BuildState,
  type OnboardingCalls,
} from './onboarding-parts.tsx';
import { RunnerNote, SealedNote, useSealed } from './sealed.tsx';
import { SourceFieldsSection, useSourceFields } from './source-fields.tsx';
import { useTriggerRules } from './trigger-rules.tsx';

export interface FieldSchema {
  type?: string;
  /** the field's name in the form, written by the plugin (docs/09 §4) */
  title?: string;
  /** a line under the name: what to fill in */
  description?: string;
  pattern?: string;
  minLength?: number;
}
/** the fields a person types: what the core sets itself (kernel.git's service binding) is not shown */
export const fieldsOf = (schema: unknown) =>
  Object.entries(
    ((schema as { properties?: Record<string, FieldSchema> } | null)?.properties ?? {}) as Record<
      string,
      FieldSchema
    >,
  ).filter(([, f]) => f.type === 'string');
/** the fields a plugin lists as required (a public repository needs no token) */
const requiredOf = (schema: unknown) =>
  new Set((schema as { required?: string[] } | null)?.required ?? []);

const stringsOf = (o: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries((o ?? {}) as Record<string, unknown>).filter(
      ([, v]) => typeof v === 'string',
    ) as [string, string][],
  );

export function Drawer(p: {
  icon: ReactNode;
  title: ReactNode;
  sub: ReactNode;
  width?: number;
  onClose: () => void;
  footer: ReactNode;
  children: ReactNode;
  gap?: number;
  z?: number;
  /** the body lays out its own scrolling columns (no outer scroll) */
  bare?: boolean;
}) {
  const t = useT();
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} style={p.z ? { zIndex: p.z } : undefined} />
      <div
        className="cc-drawer"
        role="dialog"
        aria-modal="true"
        style={{ ...(p.width ? { width: p.width } : {}), ...(p.z ? { zIndex: p.z + 1 } : {}) }}
      >
        <div className="cc-drawer-hd">
          {p.icon}
          <div className="grow" style={{ minWidth: 0 }}>
            {p.title}
            <div className="f12 t3" style={{ marginTop: 2 }}>
              {p.sub}
            </div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        {p.bare ? (
          <div className="cc-drawer-bd" style={{ gap: p.gap ?? 14 }}>
            {p.children}
          </div>
        ) : (
          <ScrollArea style={{ flex: 1, minHeight: 0 }}>
            <div className="cc-drawer-bd" style={{ gap: p.gap ?? 14, overflow: 'visible' }}>
              {p.children}
            </div>
          </ScrollArea>
        )}
        <div className="cc-drawer-ft">{p.footer}</div>
      </div>
    </>
  );
}

// ---------- new / edit connector ----------

/** In edit mode (connector given) the plugin is fixed and the secret is never filled back. */
export function ConnectorDrawer(p: {
  calls: OnboardingCalls;
  plugins: PluginInfo[];
  initialPlugin?: string;
  /** 对话里的表单卡先填好的几项，和存的时候用的操作编号 */
  start?: { key: string; name?: string; config: Record<string, unknown> };
  connector?: ConnectorRow;
  /** editing a ticket source: open the rule of this project (or a new one for it) */
  focusProject?: string | null;
  z?: number;
  onClose: () => void;
  onSaved: (c: ConnectorRow) => void;
  /** eventId: the delete's record, for the 5-second undo; without it the drawer offers no delete */
  onDeleted?: (id: string, eventId: string) => void;
  /** closed without a save, but its fields were changed: they are saved at once */
  onTouched?: () => void;
  onMarket?: () => void;
}) {
  const t = useT();
  const edit = p.connector;
  const [pluginId, setPluginId] = useState(
    edit?.plugin_id ?? p.initialPlugin ?? p.plugins[0]?.id ?? '',
  );
  const plugin = p.plugins.find((x) => x.id === pluginId);
  const [name, setName] = useState(edit?.name ?? p.start?.name ?? '');
  const [config, setConfig] = useState<Record<string, string>>(() =>
    stringsOf(edit?.config ?? p.start?.config),
  );
  const [cred, setCred] = useState<Record<string, string>>({});
  const [check, setCheck] = useState<VerifyResult | null>(null);
  // 数据加密: the test connection is made by an executor, which can open what is typed
  const sealed = useSealed();
  const [busy, setBusy] = useState<'verify' | 'save' | 'status' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const kind =
    plugin?.category === 'ticket_source'
      ? 'ticket'
      : plugin?.category === 'release'
        ? 'release'
        : 'code';
  // editing a ticket source adds its rules (design PC-步骤器-1-工单鉴权与触发条件)
  const ticketEdit = !!edit && kind === 'ticket';
  const src = useSourceFields({
    calls: p.calls,
    connector: ticketEdit ? edit : undefined,
  });
  const fieldsBox = useRef<HTMLDivElement>(null);
  const [adding, setAdding] = useState(false);
  // a verified connection is one line; it opens by itself when the credential no longer works
  const [s1, setS1] = useState(!!edit?.auth_failed);
  const rules = useTriggerRules({
    calls: p.calls,
    connector: ticketEdit ? edit : undefined,
    plugin: ticketEdit ? plugin : undefined,
    focusProject: p.focusProject,
    picked: src.picked,
    noFields: src.list.state === 'unsupported',
    onAddField: () => fieldsBox.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }),
  });
  const [manage, setManage] = useState(false);
  const close = () => {
    p.onClose();
    void src.row().then(
      (r) => r && p.onTouched?.(),
      () => p.onTouched?.(),
    );
  };
  const label = (key: string, f: FieldSchema) => {
    const k = `plugin.${pluginId}.${key}`;
    const v = t(k);
    return v === k ? (f.title ?? key) : v;
  };
  const hint = (key: string, f: FieldSchema) => {
    const k = `plugin.${pluginId}.${key}.hint`;
    const v = t(k);
    return v === k ? (f.description ?? '') : v;
  };
  // the settings and the credential fields the plugin requires
  const filled = (schema: unknown, vals: Record<string, string>) =>
    fieldsOf(schema).every(
      ([k, f]) => !requiredOf(schema).has(k) || (vals[k] ?? '').trim().length >= (f.minLength ?? 1),
    );
  const credFilled = !!plugin && filled(plugin.auth_schema, cred);
  const credTouched = Object.values(cred).some((v) => v.trim());
  // editing: a credential left empty keeps the stored one, so only a typed one can be verified here
  const ready =
    !!plugin &&
    filled(plugin.config_schema, config) &&
    (edit ? !credTouched || credFilled : credFilled);
  // 什么都没改，测的就是存着的
  const saved = stringsOf(edit?.config);
  const untouched =
    !!edit &&
    !credTouched &&
    Object.entries(config).every(([k, v]) => v.trim() === (saved[k] ?? ''));
  const canTest = ready && (credFilled || untouched) && !busy;
  const trimmed = (vals: Record<string, string>) =>
    Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, v.trim()]));
  const body = () => ({ plugin_id: pluginId, config: trimmed(config), credential: trimmed(cred) });
  const verify = async () => {
    setBusy('verify');
    setError(null);
    try {
      const r =
        edit && untouched ? await p.calls.verifyStored(edit.id) : await p.calls.verify(body());
      setCheck(r);
      if (r.ok && ticketEdit) setS1(false);
      if (r.ok && r.normalized_url && plugin) {
        const urlField = fieldsOf(plugin.config_schema).find(
          ([k, f]) => k === 'url' || k === 'base_url' || f.pattern?.startsWith('^https?'),
        )?.[0];
        if (urlField && config[urlField] !== r.normalized_url) {
          setConfig((prev) => ({ ...prev, [urlField]: r.normalized_url! }));
        }
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      if (edit) {
        const credential = Object.fromEntries(
          Object.entries(trimmed(cred)).filter(([, v]) => v !== ''),
        );
        if (ticketEdit) {
          try {
            await rules.save();
          } catch {
            // the rules section shows why
            setBusy(null);
            return;
          }
          const same =
            !Object.keys(credential).length &&
            JSON.stringify(trimmed(config)) === JSON.stringify(trimmed(stringsOf(edit.config)));
          if (same) {
            await src.save();
            return p.onSaved((await src.row()) ?? edit);
          }
        }
        // the fields first: their save moves the connector's `rev`
        if (ticketEdit) await src.save();
        const { rev } = (await src.row()) ?? edit;
        const row = await p.calls.updateConnector(edit.id, {
          name: name.trim() || edit.name,
          config: trimmed(config),
          ...(Object.keys(credential).length ? { credential } : {}),
          rev,
        });
        p.onSaved(row);
      } else
        p.onSaved(
          await p.calls.createConnector(
            { ...body(), name: name.trim() || plugin!.name },
            p.start?.key,
          ),
        );
    } catch (e) {
      const err = e as { code?: string; data?: { target?: string } };
      if (err.code === 'source.repo_url_redirect' && err.data?.target) {
        setError(t('error.source.repo_url_redirect', { target: err.data.target }));
      } else {
        setError(errText(e));
      }
      setBusy(null);
    }
  };
  const setStatus = async (status: 'enabled' | 'disabled') => {
    if (!edit) return;
    setBusy('status');
    setError(null);
    try {
      const { rev } = (await src.row()) ?? edit;
      p.onSaved(await p.calls.updateConnector(edit.id, { status, rev }));
    } catch (e) {
      setError(inUseText(t, e));
      setBusy(null);
    }
  };
  const remove = async () => {
    if (!edit) return;
    setBusy('delete');
    setError(null);
    try {
      const r = await p.calls.deleteConnector(edit.id);
      p.onDeleted?.(edit.id, r.event_id);
    } catch (e) {
      setError(inUseText(t, e));
      setBusy(null);
    }
  };
  // one 验证 for the whole credential, beside its last field
  const lastSecret = plugin ? fieldsOf(plugin.auth_schema).at(-1)?.[0] : undefined;
  const input = (
    key: string,
    f: FieldSchema,
    secret: boolean,
    vals: Record<string, string>,
    set: (v: Record<string, string>) => void,
  ) => (
    <div key={key}>
      <div className="ob-flab">
        {label(key, f)}
        {hint(key, f) ? <span>{hint(key, f)}</span> : null}
      </div>
      <div className="row g10">
        <label className="ob-dinp grow">
          {secret ? (
            <LockIcon width={15} height={15} />
          ) : f.pattern?.startsWith('^https?') ? (
            <GlobeIcon />
          ) : null}
          <input
            className="mono"
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            value={vals[key] ?? ''}
            onChange={(e) => {
              set({ ...vals, [key]: e.target.value });
              setCheck(null);
            }}
            placeholder={
              secret && edit
                ? t('ob.cd.keep', { hint: edit.credential_hint })
                : f.pattern?.startsWith('^https?')
                  ? 'https://'
                  : undefined
            }
          />
        </label>
        {secret && key === lastSecret ? (
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-glass"
            disabled={!canTest}
            title={credFilled || !edit || untouched ? undefined : t('ik.cd.test.hint')}
            onClick={verify}
          >
            <BoltIcon />
            {sealed ? t('e2e.try_on_runner') : check ? t('ob.cd.reverify') : t('ob.cd.verify')}
          </button>
        ) : null}
      </div>
      {secret ? <SealedNote /> : null}
    </div>
  );
  if (ticketEdit && plugin) {
    const cfg = fieldsOf(plugin.config_schema);
    const auth = fieldsOf(plugin.auth_schema);
    const field = (key: string, f: FieldSchema, secret: boolean, style: CSSProperties) => (
      <div key={key} style={{ minWidth: 0, ...style }}>
        <div className="ik-flab">
          {label(key, f)}
          {secret ? <span>{t('ik.cd.keep')}</span> : null}
        </div>
        <label className="ob-dinp is-md">
          {secret ? (
            <LockIcon width={13} height={13} style={{ color: 'var(--text-3)' }} />
          ) : f.pattern?.startsWith('^https?') ? (
            <GlobeIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
          ) : null}
          <input
            className="mono"
            type={secret ? 'password' : 'text'}
            autoComplete="off"
            value={(secret ? cred : config)[key] ?? ''}
            placeholder={secret ? edit!.credential_hint : undefined}
            onChange={(e) => {
              if (secret) setCred({ ...cred, [key]: e.target.value });
              else setConfig({ ...config, [key]: e.target.value });
              setCheck(null);
            }}
          />
        </label>
      </div>
    );
    // who connects and what it sees: from the check just made, else the saved token and its projects
    const who =
      (check?.ok && check.identity) || t('ik.cd.s1.token', { hint: edit!.credential_hint });
    const seen = (check?.ok && check.visible_repo_count) || rules.remote?.length || 0;
    return (
      <Drawer
        z={p.z}
        icon={<Mark plugin={plugin} name={plugin.name} size={40} className="ob-ic3" />}
        title={
          <div className="row g8">
            <span className="ell" style={{ fontSize: 17, fontWeight: 800 }}>
              {t('ik.cd.title', { name: edit!.name })}
            </span>
            <span className="cc-tag cc-tag-n">{t('ik.cd.shared')}</span>
            {edit!.status === 'enabled' ? (
              <span className="cc-tag cc-tag-g">{t('ik.cd.verified')}</span>
            ) : null}
          </div>
        }
        sub={t('ik.cd.sub')}
        gap={11}
        onClose={close}
        footer={
          <>
            <span style={{ position: 'relative' }}>
              <button
                type="button"
                className="cc-btn cc-btn-ghost"
                style={{ color: 'var(--ink-red)', padding: '0 8px' }}
                disabled={!!busy}
                aria-expanded={manage}
                onClick={() => setManage(!manage)}
              >
                {t('ik.cd.manage')}
              </button>
              {manage ? (
                <>
                  <div className="ik-popscrim" onClick={() => setManage(false)} />
                  <div
                    className="cc-menu ik-pop"
                    style={{ top: 'auto', bottom: 'calc(100% + 6px)', minWidth: 140 }}
                  >
                    <button
                      type="button"
                      className="cc-menu-item"
                      onClick={() => {
                        setManage(false);
                        void setStatus(edit!.status === 'disabled' ? 'enabled' : 'disabled');
                      }}
                    >
                      {edit!.status === 'disabled' ? t('ob.cd.enable') : t('ob.cd.disable')}
                    </button>
                    {p.onDeleted ? (
                      <button
                        type="button"
                        className="cc-menu-item"
                        style={{ color: 'var(--ink-red)' }}
                        onClick={() => {
                          setManage(false);
                          void remove();
                        }}
                      >
                        {t('ob.cd.delete')}
                      </button>
                    ) : null}
                  </div>
                </>
              ) : null}
            </span>
            <span className="grow" />
            <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={close}>
              {t('ob.cancel')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-glass"
              disabled={!rules.canPreview || !!busy || !!rules.busy}
              onClick={() => void rules.preview()}
            >
              <SearchIcon width={14} height={14} />
              {t('ik.cd.preview')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={!ready || !!busy || !!rules.busy || check?.ok === false}
              onClick={save}
            >
              {busy === 'save' ? t('ob.cd.saving') : t('ik.cd.save')}
            </button>
          </>
        }
      >
        <div className="ik-sec">
          <button
            type="button"
            className="ik-sec-h ik-sec-t"
            aria-expanded={s1}
            onClick={() => setS1(!s1)}
          >
            <span className="grow">{t('ik.cd.s1')}</span>
            {check?.ok || (!check && !edit!.auth_failed) ? (
              <span className="ob-okpill f12">
                <CheckIcon width={12} height={12} strokeWidth={3} />
                {seen ? t('ik.cd.s1.ok', { who, n: seen, platform: plugin.name }) : who}
              </span>
            ) : check ? (
              <span className="ob-badpill" style={{ color: 'var(--ink-red)' }}>
                {t('ik.cd.s1.bad', { ms: check.latency_ms })}
              </span>
            ) : null}
            <ChevronDownIcon style={s1 ? { transform: 'rotate(180deg)' } : undefined} />
          </button>
          {s1 ? (
            <>
              <div className="row g10">
                {cfg.map(([k, f]) => field(k, f, false, { flex: 1 }))}
                {auth.map(([k, f]) => field(k, f, true, { width: 212, flex: 'none' }))}
                <div style={{ alignSelf: 'flex-end' }}>
                  <button
                    type="button"
                    className="cc-btn cc-btn-glass"
                    style={{ height: 'var(--ctl-md)' }}
                    disabled={!canTest}
                    title={credFilled || untouched ? undefined : t('ik.cd.test.hint')}
                    onClick={verify}
                  >
                    <BoltIcon width={13} height={13} style={{ color: 'var(--ink-blue)' }} />
                    {sealed ? t('e2e.try_on_runner') : t('ik.cd.test')}
                  </button>
                </div>
              </div>
              {auth.length ? <SealedNote runner /> : null}
              {check && !check.ok ? (
                <div
                  className="f12 t2 mono"
                  style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
                >
                  {check.error_raw}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
        {rules.section}
        {rules.error ? <div className="ob-err">{rules.error}</div> : null}
        {rules.dry}
        <SourceFieldsSection
          calls={p.calls}
          connector={edit!}
          platform={plugin.name}
          src={src}
          usedBy={rules.usedBy}
          unsavedRules={rules.unsaved}
          onEditRule={rules.openUsing}
          adding={adding}
          onAdding={setAdding}
          onMarket={p.onMarket}
          sectionRef={fieldsBox}
        />
        {edit!.status === 'disabled' ? (
          <div className="ob-vbox is-bad f12 t2">{t('ob.cd.disabled_note')}</div>
        ) : null}
        {error ? <div className="ob-err">{error}</div> : null}
      </Drawer>
    );
  }
  return (
    <Drawer
      z={p.z}
      icon={<Mark plugin={plugin} name={plugin?.name ?? '?'} size={40} className="ob-ic3" />}
      title={
        <div style={{ fontSize: 18, fontWeight: 800 }}>
          {edit ? t('ob.cd.title.edit') : t(`ob.cd.title.${kind}`)}
        </div>
      }
      sub={
        edit ? t('ob.cd.sub.edit') : kind === 'release' ? t('ob.cd.sub.release') : t('ob.cd.sub')
      }
      onClose={p.onClose}
      footer={
        edit ? (
          <>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-sec"
              disabled={!!busy}
              onClick={() => setStatus(edit.status === 'disabled' ? 'enabled' : 'disabled')}
            >
              {edit.status === 'disabled' ? t('ob.cd.enable') : t('ob.cd.disable')}
            </button>
            {p.onDeleted ? (
              <button
                type="button"
                className="cc-btn cc-btn-lg cc-btn-sec"
                style={{ color: 'var(--ink-red)' }}
                disabled={!!busy}
                onClick={remove}
              >
                {t('ob.cd.delete')}
              </button>
            ) : null}
            <span className="grow" />
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={!ready || !!busy || check?.ok === false}
              onClick={save}
            >
              {busy === 'save' ? t('ob.cd.saving') : t('ob.cd.save.edit')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
              {t('ob.cancel')}
            </button>
            <span className="grow" />
            <span className="f12 t3">{t('ob.cd.share_note')}</span>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={!ready || !!busy || check?.ok === false}
              onClick={save}
            >
              {busy === 'save' ? t('ob.cd.saving') : t(`ob.cd.save.${kind}`)}
            </button>
          </>
        )
      }
    >
      <div>
        <div className="ob-flab">
          {t('ob.cd.plugin')}
          <span>{edit ? t('ob.cd.plugin.locked') : t('ob.cd.plugin.hint')}</span>
        </div>
        <div className="ob-pgrid">
          {(edit ? p.plugins.filter((x) => x.id === pluginId) : p.plugins).map((x) => (
            <button
              key={x.id}
              type="button"
              className={`ob-pitem${x.id === pluginId ? ' is-on' : ''}`}
              disabled={!!edit}
              onClick={() => {
                setPluginId(x.id);
                setConfig({});
                setCred({});
                setCheck(null);
              }}
            >
              <Mark plugin={x} name={x.name} size={18} />
              {x.name}
            </button>
          ))}
        </div>
      </div>
      {plugin ? (
        <>
          <div>
            <div className="ob-flab">{t('ob.cd.name')}</div>
            <label className="ob-dinp">
              <input
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('ob.cd.name.placeholder', { name: plugin.name })}
              />
            </label>
          </div>
          {fieldsOf(plugin.config_schema).map(([k, f]) => input(k, f, false, config, setConfig))}
          {fieldsOf(plugin.auth_schema).map(([k, f]) => input(k, f, true, cred, setCred))}
          {fieldsOf(plugin.auth_schema).length ? <RunnerNote /> : null}
        </>
      ) : null}
      {edit?.status === 'disabled' ? (
        <div className="ob-vbox is-bad f12 t2">{t('ob.cd.disabled_note')}</div>
      ) : null}
      {check ? <VerifyBox r={check} /> : null}
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}

/** 409 connector.in_use: the message plus the repositories still using it. */
function inUseText(t: ReturnType<typeof useT>, e: unknown) {
  const repos = (e as { data?: { repos?: string[] } }).data?.repos;
  return repos?.length
    ? `${errText(e)}\n${t('ob.cd.in_use', { repos: repos.join(t('ob.list_sep')) })}`
    : errText(e);
}

function VerifyBox({ r }: { r: VerifyResult }) {
  const t = useT();
  if (!r.ok) {
    const knownKey = r.error_code ? `error.${r.error_code}` : null;
    const knownMsg =
      knownKey && r.error_data && typeof r.error_data === 'object'
        ? t(knownKey, r.error_data as Record<string, string | number>)
        : knownKey
          ? t(knownKey)
          : null;
    const hasKnown = Boolean(knownMsg && knownMsg !== knownKey);
    return (
      <div className="ob-vbox is-bad">
        <b className="f13" style={{ color: 'var(--ink-red)' }}>
          {t('ob.cd.v.failed')}
        </b>
        <div
          className={`f12 t2${hasKnown ? '' : ' mono'}`}
          style={{ marginTop: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
        >
          {hasKnown ? knownMsg : r.error_raw}
        </div>
      </div>
    );
  }
  const Ok = (q: { warn?: boolean; children: ReactNode }) => (
    <div className="ob-vrow">
      <span className={`ob-vck${q.warn ? ' is-warn' : ''}`}>
        {q.warn ? <AlertIcon width={10} height={10} /> : <CheckIcon width={10} height={10} />}
      </span>
      <span>{q.children}</span>
    </div>
  );
  return (
    <div className="ob-vbox">
      <div className="row g8" style={{ marginBottom: 6 }}>
        <b className="f13" style={{ color: 'var(--ink-green)' }}>
          {r.normalized_url
            ? r.visible_repo_count !== null
              ? t('ob.cd.v.normalized', { n: r.visible_repo_count, ms: r.latency_ms })
              : t('ob.cd.v.normalized_plain', { ms: r.latency_ms })
            : t('ob.cd.v.ok', { ms: r.latency_ms })}
        </b>
      </div>
      <Ok>{t('ob.cd.v.reach')}</Ok>
      {r.identity ? (
        <Ok>
          {t('ob.cd.v.identity')}
          <span className="mono">{r.identity}</span>
          {r.scopes.length ? (
            <>
              {t('ob.cd.v.scopes')}
              <span className="mono">{r.scopes.join(' / ')}</span>
            </>
          ) : null}
        </Ok>
      ) : null}
      {/* a platform without repositories (a release one) says nothing about merging */}
      {r.has_merge_perm === null && r.visible_repo_count === null ? null : (
        <Ok warn={r.has_merge_perm === true}>
          {r.has_merge_perm
            ? t('ob.cd.v.merge_warn')
            : t('ob.cd.v.least', { n: r.visible_repo_count ?? 0 })}
        </Ok>
      )}
    </div>
  );
}

// ---------- pick repositories ----------

export function RepoPickerDrawer(p: {
  calls: OnboardingCalls;
  plugins: PluginInfo[];
  connectors: ConnectorRow[];
  repos: RepoRow[];
  initialConnector?: string;
  onNewConnector: (c: ConnectorRow) => void;
  onClose: () => void;
  onAttached: (rows: RepoRow[]) => void;
}) {
  const t = useT();
  const [active, setActive] = useState(p.initialConnector ?? p.connectors[0]?.id ?? '');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<Record<string, { items: RemoteRepo[]; has_more: boolean }>>(
    {},
  );
  const [picked, setPicked] = useState<Map<string, { connector: string; remote: string }>>(
    new Map(),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);
  const key = `${active}:${debounced}`;
  const { calls } = p;
  useEffect(() => {
    if (!active) return;
    let live = true;
    setLoading(true);
    setError(null);
    calls
      .remoteRepos(active, debounced)
      .then((r) => live && setItems((x) => ({ ...x, [key]: r })))
      .catch((e) => live && setError(errText(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [active, debounced, key, calls]);
  const list = items[key]?.items ?? [];
  const groups = useMemo(() => {
    const m = new Map<string, RemoteRepo[]>();
    for (const r of list) {
      const g = r.path.includes('/') ? r.path.slice(0, r.path.lastIndexOf('/')) : '';
      m.set(g, [...(m.get(g) ?? []), r]);
    }
    return [...m.entries()];
  }, [list]);
  const attachedOf = (connector: string, remote: string) =>
    p.repos.find((r) => r.connector_id === connector && r.remote_repo_id === remote);
  const toggle = (remote: string) =>
    setPicked((m) => {
      const n = new Map(m);
      const k = `${active}:${remote}`;
      if (n.has(k)) n.delete(k);
      else n.set(k, { connector: active, remote });
      return n;
    });
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const by = new Map<string, string[]>();
      for (const v of picked.values())
        by.set(v.connector, [...(by.get(v.connector) ?? []), v.remote]);
      const rows: RepoRow[] = [];
      for (const [c, ids] of by) rows.push(...(await p.calls.attach(c, ids)));
      p.onAttached(rows);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const countOf = (id: string) => {
    const r = items[`${id}:`];
    return r ? `${r.items.length}${r.has_more ? '+' : ''}` : null;
  };
  return (
    <>
      <Drawer
        icon={
          <span className="ob-mark ob-ic3 is-search">
            <SearchIcon width={20} height={20} />
          </span>
        }
        title={<div style={{ fontSize: 18, fontWeight: 800 }}>{t('ob.pk.title')}</div>}
        sub={t('ob.pk.sub')}
        onClose={p.onClose}
        gap={12}
        footer={
          <>
            <span className="f12 t2">{t('ob.pk.note')}</span>
            <span className="grow" />
            <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
              {t('ob.cancel')}
            </button>
            <button
              type="button"
              className="cc-btn cc-btn-lg cc-btn-pri"
              disabled={!picked.size || busy}
              onClick={confirm}
            >
              {t('ob.pk.confirm', { n: picked.size })}
            </button>
          </>
        }
      >
        <div className="row g10">
          <div className="cc-tabs" role="tablist">
            {p.connectors.map((c) => (
              <span
                key={c.id}
                role="tab"
                aria-selected={c.id === active}
                className={`cc-tab${c.id === active ? ' is-active' : ''}`}
                onClick={() => setActive(c.id)}
              >
                <Mark
                  plugin={p.plugins.find((x) => x.id === c.plugin_id)}
                  name={c.name}
                  size={16}
                />
                {c.name}
                {countOf(c.id) ? <span className="cc-count">{countOf(c.id)}</span> : null}
              </span>
            ))}
          </div>
          <span className="grow" />
          <button type="button" className="ob-lnk f12" onClick={() => setAdding(true)}>
            {t('ob.pk.new_connector')}
          </button>
        </div>
        <label className="cc-search" style={{ height: 'var(--ctl-md)' }}>
          <SearchIcon width={14} height={14} />
          <input
            className="grow"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('ob.pk.search')}
            style={{
              border: 0,
              background: 'none',
              outline: 'none',
              font: 'inherit',
              color: 'var(--text)',
            }}
          />
          {debounced ? (
            <span className="cc-tag cc-tag-n">{t('ob.pk.hits', { n: list.length })}</span>
          ) : null}
          {q ? (
            <span className="cc-search-clear" role="button" onClick={() => setQ('')}>
              <CloseIcon width={10} height={10} />
            </span>
          ) : null}
        </label>
        {error ? <div className="ob-err">{error}</div> : null}
        <div className="ob-pklist">
          {loading && !list.length ? <div className="ob-empty">{t('ob.pk.loading')}</div> : null}
          {!loading && !list.length && !error ? (
            <div className="ob-empty">{t('ob.pk.none')}</div>
          ) : null}
          {groups.map(([g, rs]) => (
            <div key={g} className="col g6">
              {g ? (
                <div className="ob-pkg">
                  <FolderIcon width={13} height={13} />
                  {t('ob.pk.group', { g })}
                </div>
              ) : null}
              {rs.map((r) => {
                const att = attachedOf(active, r.remote_id);
                const on = !!att || picked.has(`${active}:${r.remote_id}`);
                return (
                  <button
                    key={r.remote_id}
                    type="button"
                    className={`ob-pkr${on ? ' is-on' : ''}`}
                    disabled={!!att}
                    onClick={() => toggle(r.remote_id)}
                  >
                    <span className={`ob-pkc${on ? ' is-on' : ''}`}>
                      {on ? <CheckIcon width={11} height={11} /> : null}
                    </span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="row g8">
                        <b className="f13">{r.name}</b>
                        <span className="mono f11 t3 ell">{r.path}</span>
                      </div>
                      <div className="f12 t3 ell" style={{ marginTop: 2 }}>
                        {[r.description, t('ob.pk.branch', { b: r.default_branch })]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    {att ? (
                      <span
                        className={`cc-tag ${att.access_mode === 'read_write' ? 'cc-tag-g' : 'cc-tag-b'}`}
                        style={{ height: 20, fontSize: 11 }}
                      >
                        {t(`ob.pk.joined.${att.access_mode}`)}
                      </span>
                    ) : (
                      <span className="f11 t3">
                        {on ? t('ob.pk.selected') : t('ob.pk.unselected')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </Drawer>
      {adding ? (
        <ConnectorDrawer
          calls={p.calls}
          plugins={p.plugins.filter((x) => x.category === 'code_source')}
          z={600}
          onClose={() => setAdding(false)}
          onSaved={(c) => {
            setAdding(false);
            p.onNewConnector(c);
            setActive(c.id);
          }}
        />
      ) : null}
    </>
  );
}

// ---------- tune a repository ----------

type Editable = 'default_branch' | 'package_manager' | 'build_command' | 'test_command';
const EDITABLE: Editable[] = ['default_branch', 'package_manager', 'build_command', 'test_command'];

/** 探测结果这一行的值是从哪来的；人改过的写「手动改过」 */
const PROBE_FROM = {
  package_manager: ['pm_field', 'pm_lockfile', 'pm_default'],
  build_command: ['build_script'],
  test_command: ['test_dep', 'test_script'],
} as const;
function probeFrom(r: RepoRow, field: keyof typeof PROBE_FROM, t: ReturnType<typeof useT>) {
  if (r.manual_overrides.includes(field)) return t('ob.tn.probe.from.manual');
  for (const from of PROBE_FROM[field]) {
    const note = r.probe.notes.find((n) => n.code === `probe.${from}`);
    if (note) return t(`ob.tn.probe.from.${from}`, note.params);
  }
  return null;
}

export function RepoTuneDrawer(p: {
  calls: OnboardingCalls;
  repo: RepoRow;
  connector?: ConnectorRow;
  projects: ProjectRow[];
  build?: BuildState;
  startBuild: (projectId: string) => Promise<void>;
  onSaved: (r: RepoRow) => void;
  onClose: () => void;
}) {
  const t = useT();
  const r = p.repo;
  const eff = r.settings;
  const [v, setV] = useState<Record<Editable, string>>(() => ({
    default_branch: eff?.default_branch ?? '',
    package_manager: eff?.package_manager ?? '',
    build_command: eff?.build_command ?? '',
    test_command: eff?.test_command ?? '',
  }));
  const [busy, setBusy] = useState<'save' | 'build' | 'mode' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // remote branches for the 主干分支 dropdown, loaded when the drawer opens (06 §10.3 item 4)
  const [branches, setBranches] = useState<RemoteBranch[] | null>(null);
  const { calls } = p;
  useEffect(() => {
    let live = true;
    calls.branches(r.id).then(
      // the default branch first, then protected ones, then the rest by name
      (b) =>
        live &&
        setBranches(
          [...b].sort(
            (x, y) =>
              Number(y.default) - Number(x.default) ||
              Number(y.protected) - Number(x.protected) ||
              x.name.localeCompare(y.name),
          ),
        ),
      () => live && setBranches([]),
    );
    return () => {
      live = false;
    };
  }, [calls, r.id]);
  const tile = repoTile(r.path);
  const overridden = (k: string) => r.manual_overrides.includes(k);
  const changed = EDITABLE.filter((k) => (eff?.[k] ?? '') !== v[k]);
  const project = p.projects.find((x) => x.id === r.project_id);
  const save = async (andBuild: boolean) => {
    setBusy(andBuild ? 'build' : 'save');
    setError(null);
    try {
      let row = r;
      if (changed.length) {
        const settings: Partial<RepoSettings> = {};
        for (const k of changed)
          (settings as Record<string, string | null>)[k] = v[k].trim() || null;
        if (settings.default_branch === null) delete settings.default_branch;
        row = await p.calls.updateRepo(r.id, { settings, was: eff ?? undefined, rev: r.rev });
        p.onSaved(row);
      }
      if (andBuild && row.project_id) await p.startBuild(row.project_id);
      if (!andBuild) p.onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const reset = async (keys: string[]) => {
    setBusy('save');
    setError(null);
    try {
      const row = await p.calls.updateRepo(r.id, { reset_overrides: keys, rev: r.rev });
      p.onSaved(row);
      setV({
        default_branch: row.settings?.default_branch ?? '',
        package_manager: row.settings?.package_manager ?? '',
        build_command: row.settings?.build_command ?? '',
        test_command: row.settings?.test_command ?? '',
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const [probeSec, setProbeSec] = useState<number | null>(null);
  const [probing, setProbing] = useState(false);
  const reprobe = async () => {
    if (probing || busy) return;
    setProbing(true);
    setError(null);
    const t0 = Date.now();
    try {
      const row = await p.calls.probeRepo(r.id);
      setProbeSec(Math.max(1, Math.round((Date.now() - t0) / 1000)));
      p.onSaved(row);
      setV({
        default_branch: row.settings?.default_branch ?? '',
        package_manager: row.settings?.package_manager ?? '',
        build_command: row.settings?.build_command ?? '',
        test_command: row.settings?.test_command ?? '',
      });
    } catch (e) {
      setError(errText(e));
    } finally {
      setProbing(false);
    }
  };
  const setMode = async (mode: RepoRow['access_mode']) => {
    setBusy('mode');
    setError(null);
    try {
      p.onSaved(await p.calls.updateRepo(r.id, { access_mode: mode, rev: r.rev }));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const setProject = async (projectId: string) => {
    setBusy('mode');
    setError(null);
    try {
      p.onSaved(await p.calls.updateRepo(r.id, { project_id: projectId, rev: r.rev }));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const badge = (k: Editable, guess: string) =>
    overridden(k) ? (
      <>
        <span className="ob-ov">{t('ob.tn.overridden')}</span>
        <button type="button" className="ob-rst" onClick={() => reset([k])}>
          {t('ob.tn.reset_one')}
        </button>
      </>
    ) : (
      <span className="ob-aid">
        <SparkleOutlineIcon width={10} height={10} />
        {guess}
      </span>
    );
  const field = (k: Editable, guess: string, mono = true) => (
    <div className="grow">
      <div className="ob-flab">
        {t(`ob.tn.${k}`)}
        {badge(k, guess)}
      </div>
      <label className={`ob-dinp is-md${overridden(k) || changed.includes(k) ? ' is-ov' : ''}`}>
        <input
          className={mono ? 'mono' : undefined}
          value={v[k]}
          onChange={(e) => setV({ ...v, [k]: e.target.value })}
        />
      </label>
    </div>
  );
  const at = r.probe.at ? new Date(r.probe.at) : null;
  return (
    <Drawer
      width={640}
      icon={
        <span
          className={`ob-mark ob-ic3 ${tile.tone}`}
          style={{ width: 38, height: 38, fontSize: 13 }}
        >
          {tile.label}
        </span>
      }
      title={
        <div className="row g8" style={{ minWidth: 0 }}>
          <span style={{ fontSize: 17, fontWeight: 800 }}>{t('ob.tn.title')}</span>
          <span className={`cc-tag ${r.access_mode === 'read_write' ? 'cc-tag-g' : 'cc-tag-b'}`}>
            {t(`ob.tn.mode.${r.access_mode}`)}
          </span>
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={probing || !!busy}
            onClick={() => void reprobe()}
          >
            <RefreshIcon width={13} height={13} />
            {probing ? t('ob.tn.reprobing') : t('ob.tn.reprobe')}
          </button>
        </div>
      }
      sub={
        <span className="ell" style={{ display: 'block' }}>
          {t('ob.tn.reprobe.sub')}
        </span>
      }
      gap={13}
      onClose={p.onClose}
      footer={
        <>
          <button type="button" className="cc-btn cc-btn-lg cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-glass"
            disabled={!!busy || !changed.length}
            onClick={() => save(false)}
          >
            {t('ob.tn.save')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-lg cc-btn-pri"
            disabled={!!busy || !r.project_id || p.build?.status === 'running'}
            onClick={() => save(true)}
          >
            <BoltIcon />
            {t('ob.tn.save_build')}
          </button>
        </>
      }
    >
      <div className="ob-tsec">
        <div className="ob-tsec-h">
          <span>{t('ob.tn.project')}</span>
          <span className="f11 t3" style={{ fontWeight: 400 }}>
            {t('ob.tn.project.sub')}
          </span>
        </div>
        <div className="row g10">
          <div className="grow">
            <div className="ob-flab">
              {t('ob.tn.project_name')}
              <span className="ob-aid">
                <SparkleOutlineIcon width={10} height={10} />
                {t('ob.tn.ai_guess')}
              </span>
            </div>
            <label className="ob-dinp is-md ob-dsel">
              <select
                className="cc-select"
                value={r.project_id ?? ''}
                disabled={busy === 'mode' || !r.project_id}
                onChange={(e) => setProject(e.target.value)}
              >
                {project ? null : <option value="">{repoName(r)}</option>}
                {p.projects.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
              <ChevronDownIcon />
            </label>
          </div>
          <div style={{ width: 188, flex: 'none' }}>
            <div className="ob-flab">{t('ob.tn.mode')}</div>
            <label
              className={`ob-dinp is-md ob-dsel${r.access_mode === 'read_write' ? ' is-rw' : ''}`}
            >
              <PencilIcon />
              <select
                className="cc-select"
                value={r.access_mode}
                disabled={busy === 'mode'}
                onChange={(e) => setMode(e.target.value as RepoRow['access_mode'])}
              >
                <option value="read_write">{t('ob.tn.mode.read_write.long')}</option>
                <option value="read_only">{t('ob.tn.mode.read_only')}</option>
              </select>
              <ChevronDownIcon />
            </label>
          </div>
        </div>
      </div>
      <div className="ob-tsec">
        <div className="ob-tsec-h">
          <span>{t('ob.tn.build')}</span>
          <span className="f11 t3" style={{ fontWeight: 400 }}>
            {t('ob.tn.build.sub')}
          </span>
          {r.manual_overrides.length ? (
            <button
              type="button"
              className="ob-lnk"
              style={{ marginLeft: 'auto', fontSize: 11.5, fontWeight: 600 }}
              onClick={() => reset(r.manual_overrides)}
            >
              {t('ob.tn.reset_all')}
            </button>
          ) : null}
        </div>
        <div className="row g10">
          <div className="grow">
            <div className="ob-flab">
              {t('ob.tn.default_branch')}
              {badge('default_branch', t('ob.tn.default_branch.guess'))}
            </div>
            <label
              className={`ob-dinp is-md ob-dsel${overridden('default_branch') || changed.includes('default_branch') ? ' is-ov' : ''}`}
            >
              <select
                className="cc-select mono"
                value={v.default_branch}
                onChange={(e) => setV({ ...v, default_branch: e.target.value })}
              >
                {branches === null ? (
                  <option value={v.default_branch}>
                    {v.default_branch || t('ob.tn.branches.loading')}
                  </option>
                ) : (
                  [
                    ...(branches.some((b) => b.name === v.default_branch) || !v.default_branch
                      ? []
                      : [{ name: v.default_branch, default: false }]),
                    ...branches,
                  ].map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.default ? t('ob.tn.branch.default', { b: b.name }) : b.name}
                    </option>
                  ))
                )}
              </select>
              <ChevronDownIcon />
            </label>
          </div>
          {field('test_command', t('ob.tn.ai_guess'))}
        </div>
        <div className="row g10">
          <div style={{ width: 170, flex: 'none' }}>
            <div className="ob-flab">
              {t('ob.tn.package_manager')}
              {badge('package_manager', t('ob.tn.auto'))}
            </div>
            <label className="ob-dinp is-md ob-dsel">
              <select
                className="cc-select mono"
                value={v.package_manager}
                onChange={(e) => setV({ ...v, package_manager: e.target.value })}
              >
                <option value="">—</option>
                {['pnpm', 'npm', 'yarn'].map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
              <ChevronDownIcon />
            </label>
          </div>
          {field('build_command', t('ob.tn.ai_guess'))}
        </div>
      </div>
      <div className="ob-tsec">
        <div className="ob-tsec-h">
          <span>{t('ob.tn.probe.title')}</span>
          {eff ? (
            <span
              className="cc-tag cc-tag-g"
              style={{ height: 19, fontSize: 10.5, marginLeft: 'auto' }}
            >
              {t('ob.tn.verify.on')}
            </span>
          ) : null}
        </div>
        <div className="col">
          {(
            [
              ['pm', eff?.package_manager, probeFrom(r, 'package_manager', t)],
              ['build', eff?.build_command, probeFrom(r, 'build_command', t)],
              ['test', eff?.test_command, probeFrom(r, 'test_command', t)],
              ['verify', eff ? t(`ob.tn.probe.verify.${eff.verify_strategy}`) : null, null],
            ] as const
          ).map(([k, value, from]) => (
            <div key={k} className="row g12 ob-probe-row">
              <span className={`ob-probe-mark${value ? ' is-ok' : ''}`}>
                {value ? <CheckIcon width={12} height={12} strokeWidth={2.6} /> : null}
              </span>
              <span className="f13 w6 ob-probe-name">{t(`ob.tn.probe.${k}`)}</span>
              <span className="f12 t2 grow ell">
                {value ?? t('ob.tn.probe.empty')}
                {value && from ? ` · ${from}` : null}
              </span>
            </div>
          ))}
        </div>
        {at ? (
          <div className="f11 t3" style={{ marginTop: 2 }}>
            {probeSec !== null
              ? t('ob.tn.probe.took', {
                  hm: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
                  s: probeSec,
                })
              : t('ob.tn.probe.at', {
                  hm: `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`,
                })}
          </div>
        ) : null}
      </div>
      {p.build ? <BuildLine b={p.build} cmd={eff?.build_command ?? ''} /> : null}
      {error ? <div className="ob-err">{error}</div> : null}
    </Drawer>
  );
}

function BuildLine({ b, cmd }: { b: BuildState; cmd: string }) {
  const t = useT();
  const s = Math.round((b.ms ?? 0) / 1000);
  if (b.status === 'running')
    return (
      <div className="ob-result is-run">
        <span className="cc-spinner cc-spinner-sm" />
        <span className="grow">{t('ob.tn.build.running')}</span>
      </div>
    );
  if (b.status === 'failed')
    return (
      <div className="ob-result is-bad">
        <AlertIcon />
        <span className="grow">
          {t('ob.tn.build.failed')}
          {b.error ? `\n${b.error}` : ''}
        </span>
      </div>
    );
  return (
    <div className="ob-result">
      <CheckIcon width={12} height={12} />
      <span className="grow">{t('ob.tn.build.ok', { cmd, m: Math.floor(s / 60), s: s % 60 })}</span>
    </div>
  );
}
