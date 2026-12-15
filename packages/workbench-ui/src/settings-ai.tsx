// 设置 → 全局 AI (P11b; design PC-设置-全局AI, 01 §10.5): the model every project's Bot thinks with, what it
// may do on its own, when it stops and asks people, the limits of one run and the prompt every ticket
// carries. Members may look; the address and the token only administrators change.
import {
  MODEL_APIS,
  type AiLimits,
  type AiSettingsView,
  type AiStopRule,
  type SetAiGatewayRequest,
  type UpdateAiSettingsRequest,
} from '@cloudcraft/core-protocol';
import {
  Card,
  CheckBoldIcon,
  CloseIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  ScrollArea,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ago, dayTime } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import {
  AiEgressCards,
  AiEgressDrawer,
  AiEgressRail,
  AiEgressRuleDialog,
  useAiEgress,
} from './settings-ai-egress.tsx';
import { AiBlockedDrawer, AiGuardCards, AiGuardRail, useAiGuard } from './settings-ai-guard.tsx';
import { EngineRouteCards } from './settings-ai-routes.tsx';
import { PageHead, Pick, SmallDialog, type PlatformCalls } from './settings-parts.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

type Api = (typeof MODEL_APIS)[number];

const ruleText = (t: Translate, r: AiStopRule) =>
  r.kind === 'text' ? r.text : t(`ai.rule.${r.kind}`, { n: r.count });
/** what the stored columns are called on the page */
const FIELD: Record<string, string> = {
  prompt: 'prompt',
  browser_repro: 'repro',
  stop_rules: 'rules',
  limits: 'limits',
};

export function SettingsAi(p: {
  platform: PlatformCalls;
  nav: SettingsNav;
  onChanged?: () => void;
  /** 打开就显示被拦记录（AI 同事话题右栏「看被拦记录 ›」） */
  blocked?: boolean;
  onBlockedClosed?: () => void;
}) {
  const t = useT();
  const { platform } = p;
  const guard = useAiGuard(platform);
  const egress = useAiEgress(platform);
  const [egressLog, setEgressLog] = useState(false);
  const [blocked, setBlocked] = useState(!!p.blocked);
  useEffect(() => setBlocked(!!p.blocked), [p.blocked]);
  const [ai, setAi] = useState<AiSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const [connect, setConnect] = useState(false);
  const [reset, setReset] = useState(false);
  const [addRule, setAddRule] = useState(false);
  const [limits, setLimits] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => platform.ai().then(setAi, (e) => setError(errText(e))),
    [platform],
  );
  useEffect(() => void load(), [load]);

  if (!ai)
    return (
      <>
        <SettingsLeft nav={p.nav} />
        <main className="glass panel col grow wb-main">
          <PageHead title={t('set.nav.ai')} sub={t('ai.sub')} />
          <div className="f13 t3" style={{ padding: '14px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : t('set.loading')}
          </div>
        </main>
      </>
    );

  const g = ai.gateway;
  const edit = ai.can_edit;
  const done = (v: AiSettingsView) => {
    setAi(v);
    setError(null);
    p.onChanged?.();
  };
  /** false: refused, and the page shows why; someone else's change is read again */
  const save = async (body: Omit<UpdateAiSettingsRequest, 'rev'>) => {
    setBusy(true);
    try {
      done(await platform.saveAi({ rev: ai.rev, ...body }));
      return true;
    } catch (e) {
      if ((e as { status?: number }).status === 409) await load();
      setError(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const tryIt = async () => {
    setTrying(true);
    setError(null);
    try {
      const r = await platform.tryAi();
      setAi((v) => (v ? { ...v, last_try: r, proxy_online: true } : v));
    } catch (e) {
      setError(errText(e));
      await load();
    } finally {
      setTrying(false);
    }
  };
  const seconds = (ms: number) => t('ai.seconds', { n: (ms / 1000).toFixed(1) });
  const tried = ai.last_try;

  const kv = (k: string, v: ReactNode) => (
    <div className="wb-kv">
      <span className="t2">{k}</span>
      <span className="row g8" style={{ minWidth: 0 }}>
        {v}
      </span>
    </div>
  );
  const act = (mark: ReactNode, k: string) => (
    <div key={k} className="row g10 st-act">
      {mark}
      <span className="f13 w6 st-act-n">{t(`ai.act.${k}`)}</span>
      <span className="f12 t3 grow">{t(`ai.act.${k}.d`)}</span>
    </div>
  );
  const fixed = (on: boolean) => (
    <span className={`st-mark${on ? ' is-on' : ''}`}>
      {on ? (
        <CheckBoldIcon width={11} height={11} />
      ) : (
        <LockIcon width={11} height={11} strokeWidth={2.2} />
      )}
    </span>
  );

  return (
    <>
      <SettingsLeft nav={p.nav} />
      <main className="glass panel col grow wb-main">
        <PageHead title={t('set.nav.ai')} sub={t(edit ? 'ai.sub' : 'ai.sub.read')} />
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12" style={{ padding: '14px 22px 22px' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            <Card style={{ padding: '12px 16px 6px' }}>
              <div className="row g8" style={{ marginBottom: 4 }}>
                <span className="wb-sec grow">{t('ai.conn')}</span>
                {!ai.proxy_online ? (
                  <span className="f12 cn-bad">{t('ai.proxy_off')}</span>
                ) : tried?.ok ? (
                  <span className="row g6 f12 st-yes">
                    <CheckBoldIcon width={13} height={13} />
                    {t('ai.tried', { at: dayTime(tried.at), time: seconds(tried.ms) })}
                  </span>
                ) : tried ? (
                  <span className="f12 cn-bad ell" title={tried.error ?? undefined}>
                    {t('ai.tried.bad', { at: dayTime(tried.at), why: tried.error ?? '' })}
                  </span>
                ) : (
                  <span className="f12 t3">{t('ai.tried.none')}</span>
                )}
                {edit ? (
                  <>
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-sec"
                      disabled={trying || g.source === 'none'}
                      onClick={() => void tryIt()}
                    >
                      <RefreshIcon width={13} height={13} />
                      {t(trying ? 'ai.trying' : 'ai.try')}
                    </button>
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-sec"
                      onClick={() => setConnect(true)}
                    >
                      {t(g.source === 'none' ? 'ai.connect' : 'ai.change')}
                    </button>
                  </>
                ) : null}
              </div>
              {kv(
                t('ai.engine'),
                ai.engines.length ? (
                  <span className="f13 w6 ell">
                    {ai.engines.map((e) => `${e.name} ${e.version}`).join(t('ik.sep'))}
                  </span>
                ) : (
                  <span className="f12 t3">{t('ai.engine.none')}</span>
                ),
              )}
              {kv(
                t('ai.model'),
                g.model ? (
                  <span className="f13 w6 ell">{g.model}</span>
                ) : (
                  <span className="f12 st-todo">{t('ai.model.none')}</span>
                ),
              )}
              {kv(
                t('ai.how'),
                <>
                  {g.api ? <span className="f13">{t(`ai.api.${g.api}`)}</span> : null}
                  {g.base_url ? <span className="mono f12 t2 ell">{g.base_url}</span> : null}
                  {g.source === 'none' ? <span className="f12 t3">{t('ai.key.none')}</span> : null}
                  {g.source === 'server' ? (
                    <span className="f12 t3">{t('ai.from_server')}</span>
                  ) : null}
                </>,
              )}
              {kv(
                t('ai.key'),
                g.source === 'own' ? (
                  <>
                    <span className="mono f12 t2">{g.key_hint}</span>
                    <span className="f12 t3">{t('ai.key.where')}</span>
                    {edit && ai.server_default ? (
                      <button type="button" className="ob-lnk f12" onClick={() => setReset(true)}>
                        {t('ai.back')}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <span className="f12 t3">
                    {t(g.source === 'server' ? 'ai.key.server' : 'ai.key.none')}
                  </span>
                ),
              )}
            </Card>
            <EngineRouteCards ai={ai} platform={platform} onError={setError} />
            <Card style={{ padding: '12px 16px 6px' }}>
              <div className="row g8" style={{ marginBottom: 2 }}>
                <span className="wb-sec grow">{t('ai.ext')}</span>
              </div>
              {kv(
                t('ai.ext.engine'),
                <span className="f12 t3">
                  {ai.engines.length
                    ? t('ai.ext.engine.d', {
                        n: ai.engines.reduce((n, e) => n + e.runners, 0),
                        k: ai.engines.length,
                      })
                    : t('ai.engine.none')}
                </span>,
              )}
              {kv(
                t('ai.ext.auth'),
                <>
                  <span className="f13">{t('ai.ext.auth.d')}</span>
                  <button
                    type="button"
                    className="ob-lnk f12"
                    onClick={() => p.nav.onNav?.('connectors')}
                  >
                    {t('ai.ext.auth.go')}
                  </button>
                </>,
              )}
            </Card>
            <Card style={{ padding: '12px 16px 4px' }}>
              <div className="row g8" style={{ marginBottom: 2 }}>
                <span className="wb-sec grow">{t('ai.act')}</span>
                <span className="f12 t3">{t('ai.act.sub')}</span>
              </div>
              {act(
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={ai.browser_repro}
                  aria-label={t('ai.act.repro')}
                  className={`cc-checkbox${ai.browser_repro ? ' is-checked' : ''}${edit && !busy ? '' : ' is-disabled'}`}
                  disabled={!edit || busy}
                  onClick={() => void save({ browser_repro: !ai.browser_repro })}
                >
                  {ai.browser_repro ? <CheckBoldIcon width={11} height={11} /> : null}
                </button>,
                'repro',
              )}
              {act(fixed(true), 'code')}
              {act(fixed(true), 'mr')}
              {act(fixed(false), 'test')}
              {act(fixed(false), 'production')}
            </Card>
            <Card style={{ padding: '12px 16px' }}>
              <div className="row g8">
                <span className="wb-sec grow">{t('ai.rules')}</span>
                {edit ? (
                  <button type="button" className="ob-lnk f12" onClick={() => setAddRule(true)}>
                    <PlusIcon width={11} height={11} strokeWidth={2.6} /> {t('ai.rules.add')}
                  </button>
                ) : null}
              </div>
              <div className="row g8" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                {ai.stop_rules.length ? (
                  ai.stop_rules.map((r, i) => (
                    <span key={ruleText(t, r)} className="cc-tag cc-tag-b st-rule">
                      {ruleText(t, r)}
                      {edit ? (
                        <button
                          type="button"
                          aria-label={t('ai.rules.drop', { rule: ruleText(t, r) })}
                          disabled={busy}
                          onClick={() =>
                            void save({ stop_rules: ai.stop_rules.filter((_, k) => k !== i) })
                          }
                        >
                          <CloseIcon width={10} height={10} strokeWidth={2.6} />
                        </button>
                      ) : null}
                    </span>
                  ))
                ) : (
                  <span className="f12 t3">{t('ai.rules.none')}</span>
                )}
              </div>
            </Card>
            <Card style={{ padding: '12px 16px' }}>
              <div className="row g8">
                <span className="wb-sec grow">{t('ai.lim')}</span>
                <span className="f12 t3">{t('ai.lim.sub')}</span>
                {edit ? (
                  <button type="button" className="ob-lnk f12" onClick={() => setLimits(true)}>
                    {t('ai.edit')}
                  </button>
                ) : null}
              </div>
              <div className="st-lims">
                {(Object.keys(RANGE) as (keyof typeof RANGE)[]).map((k) => (
                  <div key={k} className="col" style={{ gap: 2, minWidth: 0 }}>
                    <span className="f15 w7 ell">
                      {ai.limits[k] === null
                        ? t('ai.lim.unlimited')
                        : ai.limits[k]!.toLocaleString('zh-CN')}
                    </span>
                    <span className="f11 t3">{t(`ai.lim.${k}`)}</span>
                  </div>
                ))}
              </div>
            </Card>
            <Card style={{ padding: '12px 16px' }}>
              <div className="row g8">
                <span className="wb-sec grow">{t('ai.prompt')}</span>
                <span className="f12 t3">{t('ai.prompt.sub')}</span>
                {edit && prompt === null ? (
                  <button type="button" className="ob-lnk f12" onClick={() => setPrompt(ai.prompt)}>
                    <PencilIcon width={11} height={11} /> {t('ai.edit')}
                  </button>
                ) : null}
              </div>
              {prompt === null ? (
                <div
                  className={`f13 ${ai.prompt ? 't2' : 't3'}`}
                  style={{ marginTop: 8, lineHeight: 1.7, whiteSpace: 'pre-wrap' }}
                >
                  {ai.prompt || t('ai.prompt.none')}
                </div>
              ) : (
                <>
                  <textarea
                    className="wb-input st-area"
                    aria-label={t('ai.prompt')}
                    maxLength={4000}
                    rows={5}
                    autoFocus
                    value={prompt}
                    placeholder={t('ai.prompt.ph')}
                    onChange={(e) => setPrompt(e.target.value)}
                  />
                  <div className="row g8" style={{ marginTop: 8 }}>
                    <span className="f12 t3 grow">{t('ai.prompt.len', { n: prompt.length })}</span>
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-sec"
                      onClick={() => setPrompt(null)}
                    >
                      {t('ob.cancel')}
                    </button>
                    <button
                      type="button"
                      className="cc-btn cc-btn-sm cc-btn-pri"
                      disabled={busy || prompt === ai.prompt}
                      onClick={() =>
                        void save({ prompt: prompt.trim() }).then((ok) => ok && setPrompt(null))
                      }
                    >
                      {t('rel.acct.save')}
                    </button>
                  </div>
                </>
              )}
            </Card>
            {guard.error ? <div className="ob-err">{guard.error}</div> : null}
            <AiGuardCards g={guard} />
            <AiEgressCards g={egress} />
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col wb-rail" style={{ padding: 0 }}>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12" style={{ padding: '16px 14px' }}>
            <AiGuardRail g={guard} onBlocked={() => setBlocked(true)} />
            <AiEgressRail g={egress} onLog={() => setEgressLog(true)} />
            <Card style={{ padding: '12px 14px 4px' }}>
              <div className="wb-mini">{t('ai.run')}</div>
              {kv(
                t('ai.run.online'),
                <span className="f13 w6">{t('ai.run.n', { n: ai.stats.runners_online })}</span>,
              )}
              {kv(
                t('ai.run.calls'),
                <span className="f13">{t('ai.run.times', { n: ai.stats.requests })}</span>,
              )}
              {kv(
                t('ai.run.failed'),
                <span className={`f13 ${ai.stats.failed ? 'cn-bad' : 'st-yes'}`}>
                  {t('ai.run.times', { n: ai.stats.failed })}
                </span>,
              )}
              {kv(
                t('ai.run.avg'),
                <span className="f13">
                  {ai.stats.avg_ms === null ? t('ai.run.no_avg') : seconds(ai.stats.avg_ms)}
                </span>,
              )}
            </Card>
            <Card style={{ padding: '12px 14px 6px' }}>
              <div className="wb-mini">{t('ai.log')}</div>
              {ai.changes.length ? (
                ai.changes.map((c) => (
                  <div key={c.id} className="st-log">
                    <div className="f13" style={{ lineHeight: 1.6 }}>
                      {t('ai.log.row', {
                        who: c.actor ?? t('ai.log.system'),
                        what: [
                          ...new Set(c.fields.map((f) => t(`ai.log.${FIELD[f] ?? 'conn'}`))),
                        ].join(t('ik.sep')),
                      })}
                    </div>
                    <div className="f12 t3">{ago(t, c.at)}</div>
                  </div>
                ))
              ) : (
                <div className="f12 t3" style={{ padding: '4px 0 8px' }}>
                  {t('ai.log.none')}
                </div>
              )}
            </Card>
          </div>
        </ScrollArea>
      </aside>
      {blocked ? (
        <AiBlockedDrawer
          platform={platform}
          onClose={() => {
            setBlocked(false);
            p.onBlockedClosed?.();
            void guard.reload();
          }}
        />
      ) : null}
      {egressLog ? (
        <AiEgressDrawer platform={platform} g={egress} onClose={() => setEgressLog(false)} />
      ) : null}
      {egress.editing ? (
        <AiEgressRuleDialog
          key={egress.editing.rule?.id ?? `new:${egress.editing.host ?? ''}`}
          g={egress}
        />
      ) : null}
      {connect ? (
        <ConnectDialog
          ai={ai}
          platform={platform}
          onClose={() => setConnect(false)}
          onDone={(v) => {
            done(v);
            setConnect(false);
          }}
        />
      ) : null}
      {reset ? (
        <ResetDialog
          ai={ai}
          platform={platform}
          onClose={() => setReset(false)}
          onDone={(v) => {
            done(v);
            setReset(false);
          }}
        />
      ) : null}
      {addRule ? (
        <RuleDialog
          rules={ai.stop_rules}
          busy={busy}
          onClose={() => setAddRule(false)}
          onAdd={(r) =>
            void save({
              // one number per built-in rule: a new one takes the old one's place
              stop_rules: [
                ...ai.stop_rules.filter((x) => r.kind === 'text' || x.kind !== r.kind),
                r,
              ],
            }).then((ok) => ok && setAddRule(false))
          }
        />
      ) : null}
      {limits ? (
        <LimitsDialog
          limits={ai.limits}
          busy={busy}
          error={error}
          onClose={() => setLimits(false)}
          onSave={(v) => void save({ limits: v }).then((ok) => ok && setLimits(false))}
        />
      ) : null}
    </>
  );
}

function ConnectDialog(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  onClose: () => void;
  onDone: (v: AiSettingsView) => void;
}) {
  const t = useT();
  const own = p.ai.gateway.source === 'own' ? p.ai.gateway : null;
  const [api, setApi] = useState<Api>((own?.api as Api | null) ?? MODEL_APIS[0]);
  const [url, setUrl] = useState(own?.base_url ?? '');
  const [model, setModel] = useState(own?.model ?? '');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a stored token only goes to where it was stored for
  const keepsKey = !!own && own.api === api && own.base_url === url.trim();
  const ready = /^https?:\/\/\S+$/.test(url.trim()) && !!model.trim() && (keepsKey || !!key.trim());
  const submit = async () => {
    setBusy(true);
    setError(null);
    const gateway: SetAiGatewayRequest['gateway'] = {
      api,
      base_url: url.trim(),
      model: model.trim(),
      ...(key.trim() ? { api_key: key.trim() } : {}),
    };
    try {
      p.onDone(await p.platform.setGateway({ rev: p.ai.rev, gateway }));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const field = (label: string, node: ReactNode, note?: string) => (
    <label className="col">
      <span className="wb-flabel">{label}</span>
      {node}
      {note ? (
        <span className="f12 t3" style={{ marginTop: 4 }}>
          {note}
        </span>
      ) : null}
    </label>
  );
  return (
    <SmallDialog
      title={t('ai.conn.title')}
      body={
        <div className="col g12" style={{ marginTop: 12 }}>
          <div className="col">
            <span className="wb-flabel">{t('ai.how')}</span>
            <Pick
              value={api}
              className="cc-select-lg"
              label={t('ai.how')}
              options={MODEL_APIS.map((k) => [k, t(`ai.api.${k}`)] as const)}
              onChange={setApi}
            />
          </div>
          {field(
            t('ai.f.url'),
            <input
              className="wb-input wb-acct-input"
              value={url}
              placeholder={t('ai.f.url.ph')}
              onChange={(e) => setUrl(e.target.value)}
            />,
            t('ai.f.url.note'),
          )}
          {field(
            t('ai.model'),
            <input
              className="wb-input wb-acct-input"
              value={model}
              placeholder={t('ai.f.model.ph')}
              onChange={(e) => setModel(e.target.value)}
            />,
          )}
          {field(
            t('ai.key'),
            <input
              className="wb-input wb-acct-input"
              type="password"
              autoComplete="off"
              value={key}
              placeholder={keepsKey ? (own?.key_hint ?? '') : t('ai.f.key.ph')}
              onChange={(e) => setKey(e.target.value)}
            />,
            t(keepsKey ? 'ai.f.key.keep' : own ? 'ai.f.key.again' : 'ai.f.key.note'),
          )}
        </div>
      }
      action={t('ai.f.save')}
      cancel={t('ob.cancel')}
      busy={busy}
      disabled={!ready}
      error={error}
      onClose={p.onClose}
      onSubmit={() => void submit()}
    />
  );
}

function ResetDialog(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  onClose: () => void;
  onDone: (v: AiSettingsView) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <SmallDialog
      title={t('ai.back.title')}
      body={
        <div className="f13 t2" style={{ marginTop: 10, lineHeight: 1.6 }}>
          {t('ai.back.sub')}
        </div>
      }
      action={t('ai.back')}
      cancel={t('ob.cancel')}
      danger
      busy={busy}
      error={error}
      onClose={p.onClose}
      onSubmit={() => {
        setBusy(true);
        setError(null);
        p.platform.setGateway({ rev: p.ai.rev, gateway: null }).then(p.onDone, (e) => {
          setError(errText(e));
          setBusy(false);
        });
      }}
    />
  );
}

const SUGGESTED = ['account', 'contract'] as const;

function RuleDialog(p: {
  rules: AiStopRule[];
  busy: boolean;
  onClose: () => void;
  onAdd: (r: AiStopRule) => void;
}) {
  const t = useT();
  const [kind, setKind] = useState<AiStopRule['kind']>('same_error');
  const [count, setCount] = useState({ same_error: 2, files: 10 });
  const [text, setText] = useState('');
  const n = kind === 'text' ? 0 : count[kind];
  const [min, max] = kind === 'files' ? [1, 100] : [2, 10];
  const ready =
    kind === 'text'
      ? text.trim().length >= 2 && !p.rules.some((r) => r.kind === 'text' && r.text === text.trim())
      : Number.isInteger(n) && n >= min && n <= max;
  return (
    <SmallDialog
      title={t('ai.rules.title')}
      body={
        <div className="col g12" style={{ marginTop: 12 }}>
          <div className="cc-seg">
            {(['same_error', 'files', 'text'] as const).map((k) => (
              <button
                key={k}
                type="button"
                className={kind === k ? 'on' : undefined}
                onClick={() => setKind(k)}
              >
                {t(`ai.rk.${k}`)}
              </button>
            ))}
          </div>
          {kind === 'text' ? (
            <>
              <input
                className="wb-input wb-acct-input"
                aria-label={t('ai.rk.text')}
                maxLength={120}
                value={text}
                placeholder={t('ai.rk.text.ph')}
                onChange={(e) => setText(e.target.value)}
              />
              <div className="row g8" style={{ flexWrap: 'wrap' }}>
                {SUGGESTED.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="cc-tag cc-tag-n cn-add"
                    onClick={() => setText(t(`ai.suggest.${k}`))}
                  >
                    {t(`ai.suggest.${k}`)}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <label className="row g8 f13">
              {t(`ai.rk.${kind}.before`)}
              <input
                className="wb-input"
                type="number"
                style={{ width: 84 }}
                min={min}
                max={max}
                value={n || ''}
                onChange={(e) => setCount({ ...count, [kind]: Number(e.target.value) })}
              />
              {t(`ai.rk.${kind}.after`)}
            </label>
          )}
          <span className="f12 t3" style={{ lineHeight: 1.6 }}>
            {t(`ai.rk.${kind}.d`)}
          </span>
        </div>
      }
      action={t('ai.rules.go')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!ready}
      onClose={p.onClose}
      onSubmit={() =>
        p.onAdd(kind === 'text' ? { kind, text: text.trim() } : { kind, count: count[kind] })
      }
    />
  );
}

const RANGE = {
  timeout_minutes: [5, 240],
  max_turns: [10, 1000],
  max_requests: [10, 1000],
  max_tokens: [10_000, 100_000_000],
  auto_retry: [0, 3],
} as const;

function LimitsDialog(p: {
  limits: AiLimits;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (v: AiLimits) => void;
}) {
  const t = useT();
  const keys = Object.keys(RANGE) as (keyof typeof RANGE)[];
  const [v, setV] = useState<Record<string, string>>(
    Object.fromEntries(keys.map((k) => [k, p.limits[k] === null ? '' : String(p.limits[k])])),
  );
  const ok = (k: keyof typeof RANGE) => {
    if (k === 'max_tokens' && !v[k]) return true;
    const n = Number(v[k]);
    return Number.isInteger(n) && n >= RANGE[k][0] && n <= RANGE[k][1];
  };
  return (
    <SmallDialog
      title={t('ai.lim.title')}
      body={
        <div className="col g12" style={{ marginTop: 12 }}>
          {keys.map((k) => (
            <label key={k} className="col">
              <span className="wb-flabel">{t(`ai.lim.${k}`)}</span>
              <input
                className="wb-input wb-acct-input"
                type="number"
                min={RANGE[k][0]}
                max={RANGE[k][1]}
                value={v[k]}
                placeholder={k === 'max_tokens' ? t('ai.lim.unlimited') : undefined}
                onChange={(e) => setV({ ...v, [k]: e.target.value })}
              />
              <span className={`f12 ${ok(k) ? 't3' : 'cn-bad'}`} style={{ marginTop: 4 }}>
                {t(k === 'max_tokens' ? 'ai.lim.range_or_none' : 'ai.lim.range', {
                  min: RANGE[k][0].toLocaleString('zh-CN'),
                  max: RANGE[k][1].toLocaleString('zh-CN'),
                })}
                {k === 'auto_retry' ? ` · ${t('ai.lim.auto_retry.sub')}` : null}
              </span>
            </label>
          ))}
        </div>
      }
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!keys.every(ok)}
      error={p.error}
      onClose={p.onClose}
      onSubmit={() =>
        p.onSave({
          timeout_minutes: Number(v.timeout_minutes),
          max_turns: Number(v.max_turns),
          max_requests: Number(v.max_requests),
          max_tokens: v.max_tokens ? Number(v.max_tokens) : null,
          auto_retry: Number(v.auto_retry),
        })
      }
    />
  );
}
