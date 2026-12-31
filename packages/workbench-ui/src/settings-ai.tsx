// 设置 → 全局 AI (P11b; design PC-设置-全局AI, 01 §10.5): the model every project's Bot thinks with, what it
// may do on its own, the limits of one fix and the prompt every ticket carries (when to stop and ask
// people is written there). Members may look; the address and the token only administrators change.
import {
  AI_LIMIT_DEFAULTS,
  MODEL_APIS,
  type AiLimits,
  type AiSettingsView,
  type SetAiBackupRequest,
  type SetAiGatewayRequest,
  type UpdateAiSettingsRequest,
} from '@cloudcraft/core-protocol';
import {
  Card,
  CheckBoldIcon,
  LockIcon,
  PencilIcon,
  RefreshIcon,
  ScrollArea,
  useT,
  WarnIcon,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { ago, dayTime, hm } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import {
  AiEgressCards,
  AiEgressDrawer,
  AiEgressRail,
  AiEgressRuleDialog,
  useAiEgress,
} from './settings-ai-egress.tsx';
import { AiBlockedDrawer, AiGuardCards, AiGuardRail, useAiGuard } from './settings-ai-guard.tsx';
import { useAiVision } from './settings-ai-vision.tsx';
import { AiActionsDrawer } from './settings-ai-actions.tsx';
import { AiRoleDrawer, AiRolesCard, useAiRoles } from './settings-ai-roles.tsx';
import { AiUsageCard, AiUsageDialog, AiUsageDrawer } from './settings-ai-usage.tsx';
import { EngineRouteCards } from './settings-ai-routes.tsx';
import { LearnCard, TeamAgentCards, TeamAgentRail, useTeamAgent } from './settings-team-agent.tsx';
import { PageHead, Pick, SmallDialog, type PlatformCalls } from './settings-parts.tsx';
import { SettingsLeft, type SettingsNav } from './settings.tsx';

type Api = (typeof MODEL_APIS)[number];

/** what the stored columns are called on the page */
const FIELD: Record<string, string> = {
  prompt: 'prompt',
  browser_repro: 'repro',
  limits: 'limits',
  vision_models: 'vision',
  learn_from_feedback: 'learn',
  join_same: 'join_same',
  fast_model: 'fast',
  backup_model: 'backup',
  backup_api: 'backup',
  backup_base_url: 'backup',
  backup_secret_id: 'backup',
};

export function SettingsAi(p: {
  platform: PlatformCalls;
  nav: SettingsNav;
  onChanged?: () => void;
  /** 打开就显示被拦记录（AI 同事话题右栏「看被拦记录 ›」） */
  blocked?: boolean;
  onBlockedClosed?: () => void;
  /** 团队同事卡片里的「去 Skills ›」与右栏「最近分诊的」点开工单 */
  onOpenSkills?: () => void;
  /** 「看 AI 记住的 ›」 */
  onRemembered?: () => void;
  onOpenTicket?: (ticketId: string) => void;
}) {
  const t = useT();
  const { platform } = p;
  const guard = useAiGuard(platform);
  const egress = useAiEgress(platform);
  const teamAgent = useTeamAgent(platform);
  const roles = useAiRoles(platform);
  const [roleOpen, setRoleOpen] = useState<string | null>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  const role = roles.items?.find((x) => x.role === roleOpen);
  const [egressLog, setEgressLog] = useState(false);
  const [blocked, setBlocked] = useState(!!p.blocked);
  useEffect(() => setBlocked(!!p.blocked), [p.blocked]);
  const [ai, setAi] = useState<AiSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const [connect, setConnect] = useState(false);
  const [fast, setFast] = useState(false);
  const [backup, setBackup] = useState(false);
  const [reset, setReset] = useState(false);
  const [limits, setLimits] = useState(false);
  /** 改用量和上限：打开时这个月用了多少，读不到是空 */
  const [usage, setUsage] = useState<{ used: number | null } | null>(null);
  const [usageLog, setUsageLog] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () => platform.ai().then(setAi, (e) => setError(errText(e))),
    [platform],
  );
  useEffect(() => void load(), [load]);
  const done = (v: AiSettingsView) => {
    setAi(v);
    setError(null);
    p.onChanged?.();
  };
  const vision = useAiVision({ ai, platform, model: ai?.gateway.model ?? '', onAi: done });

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
      await platform.tryAi();
      // the connection tried is the one stored now, which someone may have changed since this page was read
      await load();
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
  /** 快的模型、备用模型各一行：模型名、说明、改 */
  const extra = (
    k: 'fast' | 'backup',
    model: string | null,
    note: ReactNode,
    change: () => void,
  ) => (
    <div className="wb-kv" style={{ gap: 8 }}>
      <span className="t2">{t(`ai.${k}`)}</span>
      <span className="row g8 grow" style={{ minWidth: 0 }}>
        {model ? <span className="f13 w6">{model}</span> : null}
        {note}
        {edit && g.source !== 'none' ? (
          <button type="button" className="ob-lnk f12" onClick={change}>
            {t('ai.edit')}
          </button>
        ) : null}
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
                ) : ai.main_down_since ? (
                  <span className="f12 st-todo">
                    {t('ai.down', { at: hm(ai.main_down_since) })}
                  </span>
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
                t('ai.model'),
                g.model ? (
                  <span className="f13 w6 ell">{g.model}</span>
                ) : (
                  <span className="f12 st-todo">{t('ai.model.none')}</span>
                ),
              )}
              {g.model ? kv(t('ai.see'), vision.row) : null}
              {vision.note}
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
            <Card style={{ padding: '12px 16px 6px' }}>
              <div className="row g8" style={{ marginBottom: 4 }}>
                <span className="wb-sec grow">{t('ai.extra')}</span>
                <span className="f12 t3">{t('ai.extra.sub')}</span>
              </div>
              {extra(
                'fast',
                ai.fast_model,
                <span className="f12 t3 grow">
                  {t(ai.fast_model ? 'ai.fast.d' : 'ai.fast.unset')}
                </span>,
                () => setFast(true),
              )}
              {extra(
                'backup',
                ai.backup?.model ?? null,
                ai.backup ? (
                  <span className={`f12 grow ell ${ai.backup.base_url ? 'mono t2' : 't3'}`}>
                    {ai.backup.base_url ?? t('ai.backup.same_place')}
                  </span>
                ) : (
                  <span className="f12 t3 grow">{t('ai.backup.unset')}</span>
                ),
                () => setBackup(true),
              )}
              {ai.backup && !ai.backup.examined ? (
                <div className="row g6 f12 st-todo" style={{ padding: '4px 0 8px' }}>
                  <WarnIcon width={12} height={12} />
                  {t('ai.backup.unexamined')}
                </div>
              ) : null}
            </Card>
            <EngineRouteCards ai={ai} platform={platform} onError={setError} onAi={done} />
            <Card style={{ padding: '12px 16px 6px' }}>
              <div className="row g8" style={{ marginBottom: 2 }}>
                <span className="wb-sec grow">{t('ai.ext')}</span>
              </div>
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
                  <div key={k} className="row g8 st-lim">
                    <span className="f12 t3 ell">{t(`ai.lim.${k}`)}</span>
                    <span className="f15 w7">
                      {(ai.limits[k] ?? AI_LIMIT_DEFAULTS[k])!.toLocaleString('zh-CN')}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
            <AiUsageCard
              platform={platform}
              limits={ai.limits}
              edit={edit}
              onEdit={(used) => setUsage({ used })}
              onLog={() => setUsageLog(true)}
            />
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
            <AiRolesCard
              roles={roles}
              onOpen={setRoleOpen}
              onProjects={() => p.nav.onNav?.('projects')}
              onActions={() => setActionsOpen(true)}
            />
            {guard.error ? <div className="ob-err">{guard.error}</div> : null}
            <AiGuardCards g={guard} />
            <AiEgressCards g={egress} />
            <TeamAgentCards
              ta={teamAgent}
              platform={platform}
              onOpenSkills={p.onOpenSkills}
              joinSame={{
                on: ai.join_same,
                disabled: !edit || busy,
                onChange: (join_same) => void save({ join_same }),
              }}
            />
            {teamAgent.view ? (
              <LearnCard
                on={ai.learn_from_feedback}
                disabled={!edit || busy}
                onChange={(learn_from_feedback) => void save({ learn_from_feedback })}
                onRemembered={p.onRemembered}
              />
            ) : null}
          </div>
        </ScrollArea>
      </main>
      <aside className="glass panel col wb-rail" style={{ padding: 0 }}>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="col g12" style={{ padding: '16px 14px' }}>
            <TeamAgentRail ta={teamAgent} onOpenTicket={p.onOpenTicket} />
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
      {actionsOpen ? (
        <AiActionsDrawer platform={platform} onClose={() => setActionsOpen(false)} />
      ) : null}
      {role ? (
        <AiRoleDrawer
          platform={platform}
          role={role}
          onChanged={async () => {
            await Promise.all([roles.load(), teamAgent.reload()]);
          }}
          onClose={() => setRoleOpen(null)}
        />
      ) : null}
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
        <ModelServiceDialog
          ai={ai}
          platform={platform}
          onClose={() => setConnect(false)}
          onDone={(v) => {
            done(v);
            setConnect(false);
          }}
        />
      ) : null}
      {fast ? (
        <FastDialog
          model={ai.fast_model ?? ''}
          busy={busy}
          error={error}
          onClose={() => setFast(false)}
          onSave={(fast_model) => void save({ fast_model }).then((ok) => ok && setFast(false))}
        />
      ) : null}
      {backup ? (
        <BackupDialog
          ai={ai}
          platform={platform}
          onClose={() => setBackup(false)}
          onDone={(v) => {
            done(v);
            setBackup(false);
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
      {limits ? (
        <LimitsDialog
          limits={ai.limits}
          busy={busy}
          error={error}
          onClose={() => setLimits(false)}
          onSave={(v) => void save({ limits: v }).then((ok) => ok && setLimits(false))}
        />
      ) : null}
      {usage ? (
        <AiUsageDialog
          limits={ai.limits}
          used={usage.used}
          busy={busy}
          error={error}
          onClose={() => setUsage(null)}
          onSave={(v) => void save({ limits: v }).then((ok) => ok && setUsage(null))}
        />
      ) : null}
      {usageLog ? <AiUsageDrawer platform={platform} onClose={() => setUsageLog(false)} /> : null}
    </>
  );
}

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

/** 快的模型：和主力模型同一家，只要模型名 */
function FastDialog(p: {
  model: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (model: string) => void;
}) {
  const t = useT();
  const [model, setModel] = useState(p.model);
  return (
    <SmallDialog
      title={t('ai.fast.title')}
      body={
        <div className="col g12" style={{ marginTop: 4 }}>
          <span className="f12 t3">{t('ai.fast.sub')}</span>
          {field(
            t('ai.f.model'),
            <input
              className="wb-input wb-acct-input"
              value={model}
              maxLength={200}
              autoFocus
              placeholder={t('ai.f.model.ph')}
              onChange={(e) => setModel(e.target.value)}
            />,
          )}
        </div>
      }
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={model.trim() === p.model}
      error={p.error}
      onClose={p.onClose}
      onSubmit={() => p.onSave(model.trim())}
    />
  );
}

/** 备用模型：和主力模型同一家的只要模型名，另一家的再填格式、地址和令牌 */
export function BackupDialog(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  /** 对话里的表单卡先填好的几项，和存的时候用的操作编号 */
  start?: { key: string; api?: Api; base_url?: string; model?: string };
  onClose: () => void;
  onDone: (v: AiSettingsView) => void;
}) {
  const t = useT();
  const now = p.ai.backup;
  const from = p.start ?? { model: now?.model, api: now?.api as Api, base_url: now?.base_url };
  const [model, setModel] = useState(from.model ?? '');
  const [elsewhere, setElsewhere] = useState(!!from.base_url);
  const [api, setApi] = useState<Api>(from.api ?? MODEL_APIS[0]);
  const [url, setUrl] = useState(from.base_url ?? '');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 存着的令牌只发给当时填的那个地址
  const keepsKey = !!now?.key_hint && now.api === api && now.base_url === url.trim();
  const none = !model.trim();
  const ready = none
    ? !!now
    : !elsewhere || (/^https?:\/\/\S+$/.test(url.trim()) && (keepsKey || !!key.trim()));
  const submit = async () => {
    setBusy(true);
    setError(null);
    const backup: SetAiBackupRequest['backup'] = none
      ? null
      : {
          model: model.trim(),
          ...(elsewhere ? { api, base_url: url.trim() } : {}),
          ...(elsewhere && key.trim() ? { api_key: key.trim() } : {}),
        };
    try {
      p.onDone(await p.platform.setAiBackup({ rev: p.ai.rev, backup }, p.start?.key));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <SmallDialog
      title={t('ai.backup')}
      body={
        <div className="col g12" style={{ marginTop: 4 }}>
          <span className="f12 t3">{t('ai.backup.sub')}</span>
          {field(
            t('ai.f.model'),
            <input
              className="wb-input wb-acct-input"
              value={model}
              maxLength={200}
              placeholder={t('ai.f.model.ph')}
              onChange={(e) => setModel(e.target.value)}
            />,
          )}
          <div className="row g8">
            <button
              type="button"
              role="switch"
              aria-checked={elsewhere}
              aria-label={t('ai.backup.elsewhere')}
              className={`cc-switch${elsewhere ? ' on' : ''}`}
              onClick={() => setElsewhere(!elsewhere)}
            />
            <span className="f13">{t('ai.backup.elsewhere')}</span>
            <span className="f12 t3">{t('ai.backup.elsewhere.d')}</span>
          </div>
          {elsewhere ? (
            <>
              <div className="col">
                <span className="wb-flabel">{t('ai.f.api')}</span>
                <Pick
                  value={api}
                  className="cc-select-lg"
                  label={t('ai.f.api')}
                  options={MODEL_APIS.map((k) => [k, t(`ai.api.${k}`)] as const)}
                  onChange={setApi}
                />
              </div>
              {field(
                t('ai.f.base_url'),
                <input
                  className="wb-input wb-acct-input"
                  value={url}
                  placeholder={t('ai.f.url.ph')}
                  onChange={(e) => setUrl(e.target.value)}
                />,
              )}
              {field(
                t('ai.key'),
                <input
                  className="wb-input wb-acct-input"
                  type="password"
                  autoComplete="off"
                  value={key}
                  placeholder={keepsKey ? (now?.key_hint ?? '') : t('ai.f.key.ph')}
                  onChange={(e) => setKey(e.target.value)}
                />,
                t(keepsKey ? 'ai.f.key.keep' : 'ai.backup.key.note'),
              )}
            </>
          ) : null}
        </div>
      }
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={busy}
      disabled={!ready}
      error={error}
      onClose={p.onClose}
      onSubmit={() => void submit()}
    />
  );
}

/** 接自己的模型服务 */
export function ModelServiceDialog(p: {
  ai: AiSettingsView;
  platform: PlatformCalls;
  /** 对话里的表单卡先填好的几项，和存的时候用的操作编号 */
  start?: { key: string; api?: Api; base_url?: string; model?: string };
  onClose: () => void;
  onDone: (v: AiSettingsView) => void;
}) {
  const t = useT();
  const own = p.ai.gateway.source === 'own' ? p.ai.gateway : null;
  const [api, setApi] = useState<Api>(p.start?.api ?? (own?.api as Api | null) ?? MODEL_APIS[0]);
  const [url, setUrl] = useState(p.start?.base_url ?? own?.base_url ?? '');
  const [model, setModel] = useState(p.start?.model ?? own?.model ?? '');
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
      p.onDone(await p.platform.setGateway({ rev: p.ai.rev, gateway }, p.start?.key));
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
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

const RANGE = {
  timeout_minutes: [5, 240],
  max_requests: [10, 1000],
  auto_retry: [0, 3],
  max_hops: [1, 10],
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
    Object.fromEntries(keys.map((k) => [k, String(p.limits[k] ?? AI_LIMIT_DEFAULTS[k])])),
  );
  const ok = (k: keyof typeof RANGE) => {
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
                onChange={(e) => setV({ ...v, [k]: e.target.value })}
              />
              <span className={`f12 ${ok(k) ? 't3' : 'cn-bad'}`} style={{ marginTop: 4 }}>
                {t('ai.lim.range', {
                  min: RANGE[k][0].toLocaleString('zh-CN'),
                  max: RANGE[k][1].toLocaleString('zh-CN'),
                })}
                {k === 'auto_retry' || k === 'max_hops' ? ` · ${t(`ai.lim.${k}.sub`)}` : null}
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
          max_requests: Number(v.max_requests),
          max_hops: Number(v.max_hops),
          auto_retry: Number(v.auto_retry),
        })
      }
    />
  );
}
