// 设置 → 我的账号 (P11b; design PC-设置-我的账号, 01 §10.14): who one is, one's own accounts on the connected
// systems (the form comes from each plugin's personal_auth_schema) and in plugins that take a secret of
// one's own (plugin-account.tsx), the look of this device, and what one may do in each project.
import {
  AI_CAPABILITIES,
  AI_INSTRUCTIONS_MAX,
  CAPABILITIES,
  type AiCapability,
  type AiGuardView,
  type CapabilityState,
  type Me,
  type MyCapabilities,
  type PersonalAccountRow,
  type PluginInfo,
  type PluginTheme,
  type ReleaseRunnerKey,
} from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  Avatar,
  BoltIcon,
  BranchIcon,
  Card,
  CheckBoldIcon,
  CloseIcon,
  HelpIcon,
  LockIcon,
  RocketIcon,
  ScrollArea,
  useT,
  type LocalePref,
  type ThemePref,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { AccessKeysCard } from './access-keys.tsx';
import { ago } from './intake-parts.tsx';
import { fieldsOf, type FieldSchema } from './onboarding-drawers.tsx';
import { Mark, errText } from './onboarding-parts.tsx';
import { PasswordDialog, type PasswordCalls } from './password-dialog.tsx';
import { PluginAccountCard, readPluginAccounts, type PluginAccount } from './plugin-account.tsx';
import type { MarketCalls } from './plugin-market.tsx';
import { RunnerCheck, SealedNote, useSealed } from './sealed.tsx';
import { PageHead, Pick, SmallDialog, type PlatformCalls } from './settings-parts.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

/** 个性化：希望 AI 同事怎么跟我说话。没存上时写的内容留着 */
function Persona(p: { text: string; onSave: (text: string) => Promise<unknown> }) {
  const t = useT();
  const [text, setText] = useState(p.text);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ error: string } | 'saved' | null>(null);
  const n = [...text.trim()].length;
  const save = () => {
    setBusy(true);
    setState(null);
    p.onSave(text.trim())
      .then(
        () => setState('saved'),
        (e) => setState({ error: errText(e) }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Card style={{ padding: '10px 14px' }}>
      <div className="row g8">
        <span className="wb-sec grow" style={{ fontSize: 14 }}>
          {t('ac.persona')}
        </span>
        <span className="f12 t3">{t('ac.persona.note')}</span>
      </div>
      <div className="f12 t2 st-persona-ask">{t('ac.persona.ask')}</div>
      <textarea
        className="cc-textarea st-persona"
        value={text}
        aria-label={t('ac.persona.ask')}
        placeholder={t('ac.persona.ph')}
        onChange={(e) => {
          setText(e.target.value);
          setState(null);
        }}
      />
      {state && state !== 'saved' ? (
        <div className="ob-err" role="alert">
          {state.error}
        </div>
      ) : null}
      <div className="row g8 st-persona-foot">
        <span className="f12 t3 grow">{t('ac.persona.hint')}</span>
        {state === 'saved' ? (
          <span className="f12 w6 st-yes" role="status">
            {t('ac.persona.saved')}
          </span>
        ) : null}
        <span className={`f12 ${n > AI_INSTRUCTIONS_MAX ? 'st-over' : 't3'}`}>
          {n} / {AI_INSTRUCTIONS_MAX}
        </span>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={busy || n > AI_INSTRUCTIONS_MAX || text.trim() === p.text}
          onClick={save}
        >
          {t('ac.persona.save')}
        </button>
      </div>
    </Card>
  );
}

const isSecret = (key: string) => /pass|token|secret|key/i.test(key);

export function SettingsAccounts(p: {
  platform: PlatformCalls;
  plugins: () => Promise<PluginInfo[]>;
  password: PasswordCalls;
  market: Pick<MarketCalls, 'installed' | 'settings' | 'saveSettings'>;
  /** reads again whenever a plugin is installed, switched or removed */
  follow?: (read: () => Promise<unknown>) => () => void;
  me: Me;
  workspaceId: string;
  nav: SettingsNav;
  theme: { pref: ThemePref; setPref: (v: ThemePref) => void };
  /** the language and the plugin skin, kept on the account (06 §9.1, §12.2 themes) */
  look: {
    locale: LocalePref;
    setLocale: (l: LocalePref) => void;
    themes: PluginTheme[];
    themeId: string | null;
    setTheme: (id: string | null) => void;
  };
  onChanged?: () => void;
  /** 个性化（SE6）：本人写给 AI 同事的一段话 */
  onInstructions: (text: string) => Promise<unknown>;
}) {
  const t = useT();
  const { platform, plugins: readPlugins, market, follow } = p;
  const [accounts, setAccounts] = useState<PersonalAccountRow[] | null>(null);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const [own, setOwn] = useState<PluginAccount[]>([]);
  const [can, setCan] = useState<MyCapabilities['items'] | null>(null);
  const [ai, setAi] = useState<AiGuardView | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  /** 打开「往代码仓库网站写」的确认窗 */
  const [codeHost, setCodeHost] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pw, setPw] = useState<'open' | 'done' | null>(null);
  const load = useCallback(() => {
    platform.accounts().then(setAccounts, (e) => setError(errText(e)));
    platform.capabilities().then(
      (r) => setCan(r.items),
      (e) => setError(errText(e)),
    );
    readPlugins().then(setPlugins, () => setPlugins([]));
    platform.aiGuard().then(setAi, (e) => setError(errText(e)));
  }, [platform, readPlugins]);
  useEffect(load, [load]);
  const loadOwn = useCallback(
    () => readPluginAccounts(market).then(setOwn, (e) => setError(errText(e))),
    [market],
  );
  useEffect(() => {
    if (follow) return follow(loadOwn);
    void loadOwn();
  }, [follow, loadOwn]);

  const toggleAi = (c: AiCapability) => {
    if (!ai || aiBusy) return;
    const off = ai.my_off.includes(c) ? ai.my_off.filter((x) => x !== c) : [...ai.my_off, c];
    setAiBusy(true);
    platform
      .setMyAiCapabilities({ off })
      .then(setAi, (e) => setError(errText(e)))
      .finally(() => setAiBusy(false));
  };

  const setCodeHostWrite = (on: boolean) => {
    if (aiBusy) return;
    setAiBusy(true);
    platform
      .setMyCodeHostWrite(on ? { on, acknowledged: true } : { on })
      .then(
        (v) => {
          setAi(v);
          setCodeHost(false);
        },
        (e) => setError(errText(e)),
      )
      .finally(() => setAiBusy(false));
  };

  const space = p.me.workspaces.find((w) => w.id === p.workspaceId)?.name ?? '';
  const identities = [
    ...new Set((accounts ?? []).flatMap((a) => (a.account?.identity ? [a.account.identity] : []))),
  ];
  const use = (icon: ReactNode, cls: string, title: string, sub: string) => (
    <div className="row g10 st-use">
      <span className={`st-ic ${cls}`}>{icon}</span>
      <div className="col grow" style={{ gap: 1, minWidth: 0 }}>
        <span className="f12 w6">{title}</span>
        <span className="f11 t3">{sub}</span>
      </div>
    </div>
  );

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <PageHead title={t('set.nav.accounts')} sub={t('ac.sub')} />
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g10" style={{ padding: '12px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            <Card className="row g12" style={{ padding: '12px 14px' }}>
              <Avatar name={p.me.display_name} label={p.me.display_name.slice(0, 1)} size={40} />
              <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
                <span className="f13 ell">
                  <b>{p.me.display_name}</b>
                  <span className="t3"> · {t('ac.mail')} </span>
                  <span className="mono t2">{p.me.email}</span>
                </span>
                <span className="f12 t3 ell">{t('ac.space', { name: space })}</span>
              </div>
              {pw === 'done' ? <span className="f12 w6 st-yes">{t('pw.done')}</span> : null}
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-glass"
                onClick={() => setPw('open')}
              >
                <LockIcon width={12} height={12} />
                {t('pw.title')}
              </button>
            </Card>
            <Persona text={p.me.ai_instructions ?? ''} onSave={p.onInstructions} />
            {accounts && accounts.length + own.length > 0 ? (
              <div className="cn-grid">
                {accounts.map((a) => (
                  <AccountCard
                    key={a.connector_id}
                    account={a}
                    plugin={plugins.find((x) => x.id === a.plugin_id)}
                    platform={platform}
                    onChanged={() => {
                      load();
                      p.onChanged?.();
                    }}
                  />
                ))}
                {own.map((a) => (
                  <PluginAccountCard
                    key={a.module.id}
                    account={a}
                    calls={market}
                    onChanged={() => void loadOwn()}
                  />
                ))}
              </div>
            ) : accounts ? (
              <Card style={{ padding: '14px 16px' }}>
                <span className="f13 t2">{t('ac.none')}</span>{' '}
                <button
                  type="button"
                  className="ob-lnk f13"
                  onClick={() => p.nav.onNav?.('connectors')}
                >
                  {t('ac.none.go')}
                </button>
              </Card>
            ) : error ? null : (
              <div className="f13 t3">{t('set.loading')}</div>
            )}
            <Card style={{ padding: '10px 14px 12px' }}>
              <div className="row g8" style={{ marginBottom: 8 }}>
                <span className="wb-sec grow" style={{ fontSize: 14 }}>
                  {t('ac.look')}
                </span>
                <span className="f12 t3">{t('ac.lang')}</span>
                <Pick
                  value={p.look.locale}
                  options={(['system', 'zh-CN', 'en-US'] as const).map(
                    (l) => [l, t(`ac.lang.${l}`)] as const,
                  )}
                  className="cc-select-xs"
                  label={t('ac.lang')}
                  style={{ width: 150, flex: 'none' }}
                  onChange={p.look.setLocale}
                />
              </div>
              <div className="row g8" role="radiogroup" aria-label={t('ac.look')}>
                {(['system', 'light', 'dark'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={p.theme.pref === k}
                    className={`row g8 st-look${p.theme.pref === k ? ' is-on' : ''}`}
                    onClick={() => p.theme.setPref(k)}
                  >
                    <span className={`st-sw is-${k}`} />
                    <span className="f12 grow ell">{t(`ac.look.${k}`)}</span>
                    {p.theme.pref === k ? <CheckBoldIcon width={12} height={12} /> : null}
                  </button>
                ))}
              </div>
              {p.look.themes.length ? (
                <div
                  className="row g8"
                  role="radiogroup"
                  aria-label={t('ac.skin')}
                  style={{ marginTop: 8 }}
                >
                  {[null, ...p.look.themes].map((x) => {
                    const id = x && `${x.module_id}/${x.id}`;
                    const on = p.look.themeId === id;
                    return (
                      <button
                        key={id ?? 'default'}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        className={`row g8 st-look${on ? ' is-on' : ''}`}
                        onClick={() => p.look.setTheme(id)}
                      >
                        <span
                          className="st-sw"
                          style={
                            x
                              ? {
                                  background: `linear-gradient(135deg, ${x.swatch[0]}, ${x.swatch[1]})`,
                                }
                              : { background: 'var(--brand-grad)' }
                          }
                        />
                        <span className="f12 grow ell">{x ? x.name : t('ac.skin.default')}</span>
                        {on ? <CheckBoldIcon width={12} height={12} /> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </Card>
            <Card style={{ padding: '10px 14px 8px' }}>
              <div className="row g8" style={{ marginBottom: 6 }}>
                <span className="wb-sec grow" style={{ fontSize: 14 }}>
                  {t('ac.can')}
                </span>
                <span className="f12 t3">{t('ac.can.sub')}</span>
              </div>
              {!can ? null : can.length ? (
                <table className="wb-tbl st-can">
                  <thead>
                    <tr>
                      <th />
                      {CAPABILITIES.map((c) => (
                        <th key={c}>
                          {t(`ac.can.${c}`)}
                          <span>{t(`ac.can.${c}.by`)}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {can.map((x) => (
                      <tr key={x.project_id}>
                        <td className="f13 w6">{x.project_name}</td>
                        {CAPABILITIES.map((c) => (
                          <td key={c}>
                            <Can state={x.can[c]} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <div className="f12 t3" style={{ padding: '4px 0 8px' }}>
                  {t('ac.can.none')}
                </div>
              )}
            </Card>
            {ai ? (
              <Card style={{ padding: '10px 14px 4px' }}>
                <div className="row g8">
                  <span className="wb-sec grow" style={{ fontSize: 14 }}>
                    {t('ac.ai')}
                  </span>
                  <span className="f12 t3">{t('ac.ai.sub')}</span>
                </div>
                <div className="aig-caps st-ai">
                  {AI_CAPABILITIES.map((c) => {
                    const open = ai.guard.capabilities[c];
                    const on = open && !ai.my_off.includes(c);
                    return (
                      <div key={c} className="row g12 aig-cap">
                        <div className={`col grow aig-txt${open ? '' : ' st-ai-off'}`}>
                          <span className="f13 w6">{t(`ac.ai.${c}`)}</span>
                          <span className="f12 t3 ell">{t(`ac.ai.${c}.sub`)}</span>
                        </div>
                        {open ? (
                          <button
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-label={t(`ac.ai.${c}`)}
                            disabled={aiBusy}
                            className={`cc-switch${on ? ' on' : ''}`}
                            onClick={() => toggleAi(c)}
                          />
                        ) : (
                          <span className="row g4 f12 t3 st-ai-lock">
                            <LockIcon width={12} height={12} />
                            {t('ac.ai.space_off')}
                          </span>
                        )}
                      </div>
                    );
                  })}
                  <div className="row g12 aig-cap">
                    <div className="col grow aig-txt">
                      <span className="f13 w6">{t('ac.ai.code_host_write')}</span>
                      <span className="f12 t3 ell">{t('ac.ai.code_host_write.sub')}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={ai.my_code_host_write}
                      aria-label={t('ac.ai.code_host_write')}
                      disabled={aiBusy}
                      className={`cc-switch${ai.my_code_host_write ? ' on' : ''}`}
                      onClick={() =>
                        ai.my_code_host_write ? setCodeHostWrite(false) : setCodeHost(true)
                      }
                    />
                  </div>
                  <div className="row g6 f12 t3 aig-cap st-ai-note">
                    <HelpIcon width={12} height={12} />
                    {t('ac.ai.note')}
                  </div>
                </div>
              </Card>
            ) : null}
            <AccessKeysCard calls={platform} space={space} />
          </div>
        </ScrollArea>
        {codeHost && ai ? (
          <CodeHostDialog
            hosts={ai.code_hosts}
            busy={aiBusy}
            onClose={() => setCodeHost(false)}
            onOpen={() => setCodeHostWrite(true)}
          />
        ) : null}
        {pw === 'open' ? (
          <PasswordDialog
            calls={p.password}
            email={p.me.email}
            onClose={() => setPw(null)}
            onDone={() => setPw('done')}
          />
        ) : null}
      </main>
      <aside className="glass panel col g12 wb-rail">
        <Card style={{ padding: '12px 14px 6px' }}>
          <div className="wb-mini">{t('ac.when')}</div>
          {use(
            <BranchIcon width={13} height={13} />,
            'is-orange',
            t('ac.when.code'),
            t('ac.when.code.d'),
          )}
          {use(
            <RocketIcon width={13} height={13} />,
            'is-blue',
            t('ac.when.release'),
            t('ac.when.release.d'),
          )}
          <div className="f12 t3 st-use" style={{ lineHeight: 1.6 }}>
            {t('ac.when.not')}
          </div>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('ac.who')}</div>
          <div className="row g8 f12" style={{ marginTop: 8 }}>
            <span className="set-ck is-ok">
              <CheckBoldIcon width={11} height={11} />
            </span>
            <span>
              {t('ac.who.me')}{' '}
              <span className="mono">{identities.join(t('ik.sep')) || p.me.display_name}</span>
            </span>
          </div>
          <div className="row g8 f12 t3" style={{ marginTop: 8 }}>
            <span className="set-ck st-off">
              <CloseIcon width={11} height={11} strokeWidth={3} />
            </span>
            <span>{t('ac.who.not')}</span>
          </div>
        </Card>
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('ac.rules')}</div>
          <div className="f12 t2" style={{ marginTop: 6, lineHeight: 1.6 }}>
            {t('ac.rules.look')}
          </div>
          <div className="f12 t2" style={{ marginTop: 4, lineHeight: 1.6 }}>
            {t('ac.rules.cred')}
          </div>
        </Card>
      </aside>
    </>
  );
}

function Can(p: { state: CapabilityState }) {
  const t = useT();
  if (p.state === 'yes')
    return (
      <span className="row g4 f12 w6 st-yes">
        <CheckBoldIcon width={12} height={12} />
        {t('ac.st.yes')}
      </span>
    );
  return (
    <span className={`f12 ${p.state === 'no_account' ? 'st-todo' : 't3'}`}>
      {t(`ac.st.${p.state}`)}
    </span>
  );
}

function AccountCard(p: {
  account: PersonalAccountRow;
  plugin?: PluginInfo;
  platform: PlatformCalls;
  onChanged: () => void;
}) {
  const t = useT();
  const { account: a, platform } = p;
  const fields = fieldsOf(a.personal_auth_schema);
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const release = a.category !== 'code_source';
  const typed = Object.values(v).some((x) => x.trim());
  // 数据加密 on: sealed only to the release executors compared here
  const sealed = useSealed() && !!platform.accountRunners;
  const [runners, setRunners] = useState<ReleaseRunnerKey[] | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  useEffect(() => {
    if (!sealed || !typed || runners) return;
    void platform.accountRunners!(a.connector_id).then(setRunners, (e: unknown) =>
      setError(errText(e)),
    );
  }, [sealed, typed]);
  const compared = checked.filter((k) => runners?.some((r) => r.key_id === k));
  const filled = fields.every(([k]) => v[k]?.trim()) && (!sealed || compared.length > 0);
  const label = (key: string, f: FieldSchema) => {
    for (const k of [`plugin.${a.plugin_id}.personal.${key}`, `rel.acct.field.${key}`]) {
      const s = t(k);
      if (s !== k) return s;
    }
    return f.title ?? key;
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    run(async () => {
      await platform.saveAccount(
        a.connector_id,
        Object.fromEntries(fields.map(([k]) => [k, v[k]!.trim()])),
        sealed ? compared : undefined,
      );
      setV({});
      setNote({ ok: true, text: t('ac.saved') });
      p.onChanged();
    });
  const tryIt = () =>
    run(async () => {
      const r = await platform.verifyAccount(a.connector_id);
      setNote(
        r.ok
          ? { ok: true, text: t('ac.try.ok', { who: r.identity ?? a.account?.hint ?? '' }) }
          : { ok: false, text: t('ac.try.bad', { why: r.error ?? '' }) },
      );
    });
  const remove = () =>
    run(async () => {
      await platform.removeAccount(a.connector_id);
      setRemoving(false);
      setV({});
      p.onChanged();
    });

  return (
    <Card className="col g8" style={{ padding: '11px 14px 12px', minWidth: 0 }}>
      <div className="row g6">
        <Mark plugin={p.plugin} name={a.connector_name} size={19} />
        <span className="f13 w7 ell">{a.connector_name}</span>
        <span className="cc-tag cc-tag-n cn-tag">
          {t(release ? 'rel.acct.kind_release' : 'rel.acct.kind_code')}
        </span>
        <span className="grow" />
        {a.account ? (
          <span className="row g4 f12 w6 st-yes">
            <CheckBoldIcon width={12} height={12} />
            {t('ac.set')}
          </span>
        ) : (
          <span className="f12 w6 st-todo">{t('ac.unset')}</span>
        )}
      </div>
      <div className="row g10" style={{ alignItems: 'flex-start' }}>
        {fields.map(([k, f]) => (
          <label key={k} className="col grow" style={{ minWidth: 0, gap: 4 }}>
            <span className="f12 t2 w6">{label(k, f)}</span>
            <input
              className="wb-input wb-acct-input"
              type={isSecret(k) ? 'password' : 'text'}
              autoComplete="off"
              value={v[k] ?? ''}
              placeholder={
                a.account
                  ? isSecret(k)
                    ? a.account.hint.startsWith('•')
                      ? a.account.hint
                      : '••••••••'
                    : (a.account.identity ?? a.account.hint)
                  : undefined
              }
              onChange={(e) => {
                setV({ ...v, [k]: e.target.value });
                setNote(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && filled && !busy && void save()}
            />
          </label>
        ))}
      </div>
      {sealed && typed && runners ? (
        <RunnerCheck runners={runners} value={checked} onChange={setChecked} />
      ) : null}
      <SealedNote />
      <div className="f12 t3 ell">
        {a.account
          ? t('ac.known', {
              who: a.account.identity ?? a.account.hint,
              at: ago(t, a.account.updated_at),
            })
          : t('ac.unset.sub')}
      </div>
      {error ? (
        <div className="f12 cn-bad">{error}</div>
      ) : note ? (
        <div className={`f12 ${note.ok ? 'st-yes' : 'cn-bad'}`}>{note.text}</div>
      ) : null}
      <div className="row g8" style={{ marginTop: 'auto' }}>
        {typed || !a.account ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busy || !filled}
            onClick={() => void save()}
          >
            {t(busy ? 'ac.checking' : 'rel.acct.save')}
          </button>
        ) : (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-glass"
            disabled={busy}
            onClick={() => void tryIt()}
          >
            <BoltIcon width={12} height={12} />
            {t(busy ? 'ac.checking' : release ? 'ac.try.login' : 'ac.try.connect')}
          </button>
        )}
        <span className="f12 t3 grow ell">{t(typed ? 'ac.typed' : 'ac.only_you')}</span>
        {a.account ? (
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-ghost"
            style={{ color: 'var(--ink-red)' }}
            disabled={busy}
            onClick={() => setRemoving(true)}
          >
            {t('ac.remove')}
          </button>
        ) : null}
      </div>
      {removing ? (
        <SmallDialog
          title={t('ac.remove.title', { name: a.connector_name })}
          body={
            <div className="f13 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
              {t('ac.remove.sub')}
            </div>
          }
          action={t('ac.remove')}
          cancel={t('ob.cancel')}
          danger
          busy={busy}
          error={error}
          onClose={() => setRemoving(false)}
          onSubmit={() => void remove()}
        />
      ) : null}
    </Card>
  );
}

/** 让 AI 同事在我的个人电脑上往代码仓库网站写？（定稿图 PC-设置-我的账号-往代码仓库网站写） */
function CodeHostDialog(p: {
  hosts: string[];
  busy: boolean;
  onClose: () => void;
  onOpen: () => void;
}) {
  const t = useT();
  const [know, setKnow] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !p.busy && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [p.busy, p.onClose]);
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog st-ch-dlg" role="dialog" aria-modal="true">
        <div className="row g10">
          <span className="st-ch-ic">
            <AlertIcon width={16} height={16} />
          </span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f18 w7">{t('ac.ch.title')}</span>
            <span className="f12 t3">{t('ac.ch.sub')}</span>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="f13 t2 st-ch-lead">{t('ac.ch.lead')}</div>
        <div className="st-ch-hosts">
          {p.hosts.length ? (
            p.hosts.map((h) => (
              <div key={h} className="row g8 st-ch-host">
                <span className="mono f13 w6 grow ell">{h}</span>
                <span className="f12 t3">{t('ac.ch.connected')}</span>
              </div>
            ))
          ) : (
            <div className="f12 t3 st-ch-host">{t('ac.ch.none')}</div>
          )}
        </div>
        <div className="col g6 st-ch-points">
          {(['logged', 'taint', 'protected'] as const).map((k) => (
            <div key={k} className="row g6 f12 t2">
              <CheckBoldIcon width={12} height={12} className="st-ch-ok" />
              {t(`ac.ch.${k}`)}
            </div>
          ))}
        </div>
        <label className="row g8 f13 st-ch-know">
          <button
            type="button"
            role="checkbox"
            aria-checked={know}
            aria-label={t('ac.ch.know')}
            className={`cc-checkbox${know ? ' is-checked' : ''}`}
            onClick={() => setKnow(!know)}
          >
            {know ? <CheckBoldIcon width={11} height={11} /> : null}
          </button>
          {t('ac.ch.know')}
        </label>
        <div className="row g10 st-ch-ft">
          <span className="f12 t3 grow">{t('ac.ch.foot')}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            disabled={!know || p.busy}
            onClick={p.onOpen}
          >
            {t('ac.ch.open')}
          </button>
        </div>
      </div>
    </>
  );
}
