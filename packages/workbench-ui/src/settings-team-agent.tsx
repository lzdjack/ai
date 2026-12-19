// 设置 → 全局 AI → 团队同事（AC9d，01 §10.17、06 §16.18.3、§16.18.11）：
// 留在全局 AI 页往下翻（设置左栏固定 8 项不增删）：两块主卡（基础与权限/生效方式/额度 + 缺信息与分诊规则）+ 右栏统计与最近分诊。
import {
  INFO_REQUEST_KEYS,
  TRIAGE_ASK_WORDING_MAX,
  TRIAGE_LABEL_LEN_MAX,
  TRIAGE_LABELS_MAX,
  TRIAGE_RULE_TEXT_MAX,
  containsLink,
  type InfoRequestKey,
  type TeamAgentStats,
  type TeamAgentView,
  type TriageApplyMode,
  type TriageAskMode,
  type TriageFieldKey,
  type TriageRuleList,
  type TriageRuleRow,
  type UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import {
  Card,
  CheckBoldIcon,
  ChevronRightIcon,
  PencilIcon,
  PlusIcon,
  Seg,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { hm } from './intake-parts.tsx';
import { errText } from './onboarding-parts.tsx';
import { Pick, SmallDialog, type PlatformCalls } from './settings-parts.tsx';

const APPLY_ORDER: readonly TriageFieldKey[] = [
  'labels',
  'kind',
  'severity',
  'project',
  'assignee',
];
const WAIT_OPTIONS = [0, 1, 2, 3, 5, 10] as const;

export function useTeamAgent(platform: PlatformCalls) {
  const [view, setView] = useState<TeamAgentView | null>(null);
  const [stats, setStats] = useState<TeamAgentStats | null>(null);
  const [rules, setRules] = useState<TriageRuleList | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [v, s, r] = await Promise.all([
        platform.teamAgent(),
        platform.teamAgentStats(7).catch(() => null),
        platform.triageRules().catch(() => null),
      ]);
      setView(v);
      setStats(s);
      setRules(r);
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, [platform]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: Omit<UpdateTeamAgentRequest, 'rev'>) => {
    if (!view) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await platform.saveTeamAgent({ rev: view.rev, ...patch });
      setView(next);
      return true;
    } catch (e) {
      if ((e as { status?: number }).status === 409) await load();
      setError(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reloadRulesAndStats = async () => {
    const [s, r] = await Promise.all([
      platform.teamAgentStats(7).catch(() => null),
      platform.triageRules().catch(() => null),
    ]);
    if (s) setStats(s);
    if (r) setRules(r);
  };

  return {
    view,
    stats,
    rules,
    busy,
    error,
    reload: load,
    save,
    proposeRule: async (text: string) => {
      await platform.createTriageRule({ text });
      await reloadRulesAndStats();
    },
    approveRule: async (id: string) => {
      setBusy(true);
      setError(null);
      try {
        await platform.approveTriageRule(id);
        await reloadRulesAndStats();
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    rejectRule: async (id: string, reason?: string) => {
      setBusy(true);
      setError(null);
      try {
        await platform.rejectTriageRule(id, reason ? { reason } : {});
        await reloadRulesAndStats();
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
    disableRule: async (id: string) => {
      setBusy(true);
      setError(null);
      try {
        await platform.disableTriageRule(id);
        await reloadRulesAndStats();
      } catch (e) {
        setError(errText(e));
      } finally {
        setBusy(false);
      }
    },
  };
}

export type TeamAgentState = ReturnType<typeof useTeamAgent>;

export function TeamAgentCards(p: { ta: TeamAgentState; onOpenSkills?: () => void }) {
  const t = useT();
  const { ta } = p;
  const v = ta.view;
  const [editProfile, setEditProfile] = useState(false);
  const [editLabels, setEditLabels] = useState(false);
  const [editLimit, setEditLimit] = useState(false);
  const [editModel, setEditModel] = useState(false);
  const [editWording, setEditWording] = useState<InfoRequestKey | null>(null);
  const [addingRule, setAddingRule] = useState(false);
  const [rejectingRule, setRejectingRule] = useState<TriageRuleRow | null>(null);

  if (!v) return null;
  const s = v.settings;
  const canEdit = v.can_manage && !ta.busy;
  const displayName = s.name || t('team_agent.default_name');
  const pendingRules = (ta.rules?.items ?? []).filter((r) => r.status === 'pending');
  const activeRules = (ta.rules?.items ?? []).filter((r) => r.status === 'active');

  return (
    <>
      {ta.error ? <div className="ob-err">{ta.error}</div> : null}

      {/* 第一块：团队同事身份、能做什么、分诊结果怎么用、额度与做法 */}
      <Card style={{ padding: '14px 16px' }}>
        <div className="ta-head">
          <span className="cc-avatar-team is-lg" aria-hidden="true">
            <UsersIcon width={20} height={20} />
          </span>
          <div className="col g2 grow" style={{ minWidth: 0 }}>
            <div className="row g8">
              <span className="f16 w7">{displayName}</span>
              {v.can_manage ? (
                <button type="button" className="ob-lnk f12" onClick={() => setEditProfile(true)}>
                  <PencilIcon width={11} height={11} /> {t('ta.edit_profile')}
                </button>
              ) : null}
            </div>
            <span className="f12 t2">{t('ta.sub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={s.enabled}
            aria-label={t('ta.enabled')}
            disabled={!canEdit}
            className={`cc-switch${s.enabled ? ' on' : ''}`}
            onClick={() => void ta.save({ enabled: !s.enabled })}
          />
        </div>
        <div className="ta-noncaps">{t('ta.noncaps')}</div>

        {/* 它能做什么 */}
        <div className="row g8" style={{ marginTop: 14, marginBottom: 4 }}>
          <span className="wb-sec grow">{t('ta.caps.title')}</span>
          <span className="f12 t3">{t('ta.caps.plugin_note')}</span>
        </div>
        <div className="ta-row">
          <span className="st-mark is-on">
            <CheckBoldIcon width={11} height={11} />
          </span>
          <div className="col g2 grow">
            <span className="f13 w6">{t('ta.cap.read_tickets')}</span>
            <span className="f12 t3">{t('ta.cap.read_tickets.sub')}</span>
          </div>
          <span className="f12 t3">{t('ta.cap.always_on')}</span>
        </div>
        <div className="ta-row">
          <span className="st-mark is-on">
            <CheckBoldIcon width={11} height={11} />
          </span>
          <div className="col g2 grow">
            <span className="f13 w6">{t('ta.cap.write_card')}</span>
            <span className="f12 t3">{t('ta.cap.write_card.sub')}</span>
          </div>
          <span className="f12 t3">{t('ta.cap.always_on')}</span>
        </div>
        <div className="ta-row">
          <span className={`st-mark${s.ask.mode !== 'off' ? ' is-on' : ''}`}>
            <CheckBoldIcon width={11} height={11} />
          </span>
          <div className="col g2 grow">
            <span className="f13 w6">{t('ta.cap.ask_reporter')}</span>
            <span className="f12 t3">{t('ta.cap.ask_reporter.sub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={s.ask.mode !== 'off'}
            aria-label={t('ta.cap.ask_reporter')}
            disabled={!canEdit}
            className={`cc-switch${s.ask.mode !== 'off' ? ' on' : ''}`}
            onClick={() => void ta.save({ ask: { mode: s.ask.mode === 'off' ? 'auto' : 'off' } })}
          />
        </div>

        {/* 分诊结果怎么用 */}
        <div className="row g8" style={{ marginTop: 14, marginBottom: 4 }}>
          <span className="wb-sec grow">{t('ta.apply.title')}</span>
          <span className="f12 t3">{t('ta.apply.sub')}</span>
        </div>
        {APPLY_ORDER.map((k) => (
          <div key={k} className="ta-row">
            <div className="col g2 grow" style={{ minWidth: 0 }}>
              <div className="row g8">
                <span className="f13 w6">{t(`triage.field.${k}`)}</span>
                {k === 'labels' && v.can_manage ? (
                  <button type="button" className="ob-lnk f12" onClick={() => setEditLabels(true)}>
                    {t('set.edit')}
                  </button>
                ) : null}
              </div>
              <span className="f12 t3 ell">
                {k === 'labels'
                  ? s.labels.length
                    ? s.labels.join(t('triage.sep'))
                    : t('ta.labels.empty')
                  : t(`ta.apply.${k}.sub`)}
              </span>
            </div>
            <Seg<TriageApplyMode>
              size="xs"
              value={s.apply[k]}
              onChange={(mode) => {
                if (!canEdit || mode === s.apply[k]) return;
                void ta.save({ apply: { [k]: mode } });
              }}
              items={[
                { key: 'auto', label: t('ta.apply.auto') },
                { key: 'suggest', label: t('ta.apply.suggest') },
              ]}
            />
          </div>
        ))}
        <div className="ta-row">
          <div className="col g2 grow" style={{ minWidth: 0 }}>
            <span className="f13 w6">{t('ta.wait.title')}</span>
            <span className="f12 t3">{t('ta.wait.sub')}</span>
          </div>
          <Pick
            value={String(s.wait_before_fix_min)}
            disabled={!canEdit}
            label={t('ta.wait.title')}
            options={[
              ...(WAIT_OPTIONS.includes(s.wait_before_fix_min as (typeof WAIT_OPTIONS)[number])
                ? WAIT_OPTIONS
                : [...WAIT_OPTIONS, s.wait_before_fix_min].sort((a, b) => a - b)),
            ].map(
              (m) => [String(m), m === 0 ? t('ta.wait.zero') : t('ta.wait.min', { n: m })] as const,
            )}
            onChange={(val) => void ta.save({ wait_before_fix_min: Number(val) })}
          />
        </div>

        {/* 额度与做法 */}
        <div className="row g8" style={{ marginTop: 14, marginBottom: 4 }}>
          <span className="wb-sec grow">{t('ta.quota.title')}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.quota.hourly')}</span>
          <span className="row g8">
            <span className="f13 w6">{t('ta.quota.hourly_val', { n: s.hourly_limit })}</span>
            {v.can_manage ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditLimit(true)}>
                {t('set.edit')}
              </button>
            ) : null}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.quota.model')}</span>
          <span className="row g8">
            <span className="f13">{s.model || t('ta.quota.model_default')}</span>
            {v.can_manage ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditModel(true)}>
                {t('set.edit')}
              </button>
            ) : null}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.quota.skill')}</span>
          <span className="row g8">
            <span className="f13">
              {v.resolved_skill
                ? t('ta.quota.skill_val', {
                    name: v.resolved_skill.name,
                    version: v.resolved_skill.version,
                  })
                : t('ta.quota.skill_default')}
            </span>
            {p.onOpenSkills ? (
              <button type="button" className="ob-lnk f12 row g4" onClick={p.onOpenSkills}>
                {t('ta.quota.go_skills')}
                <ChevronRightIcon width={11} height={11} />
              </button>
            ) : null}
          </span>
        </div>
      </Card>

      {/* 第二块：缺信息时 + 分诊规则 */}
      <Card style={{ padding: '14px 16px' }}>
        <div className="row g8" style={{ marginBottom: 4 }}>
          <span className="wb-sec grow">{t('ta.ask.title')}</span>
          <span className="f12 t3">{t('ta.ask.sub')}</span>
        </div>
        <div className="ta-row">
          <div className="col g2 grow">
            <span className="f13 w6">{t('ta.ask.mode_label')}</span>
            <span className="f12 t3">{t('ta.ask.mode_sub')}</span>
          </div>
          <Pick
            value={s.ask.mode}
            disabled={!canEdit}
            label={t('ta.ask.mode_label')}
            options={(['auto', 'confirm', 'off'] as const).map(
              (m) => [m, t(`ta.ask.mode.${m}`)] as const,
            )}
            onChange={(val) => void ta.save({ ask: { mode: val as TriageAskMode } })}
          />
        </div>
        <div className="ta-row">
          <div className="col g2 grow">
            <span className="f13 w6">{t('ta.ask.max_label')}</span>
            <span className="f12 t3">{t('ta.ask.max_sub')}</span>
          </div>
          <Pick
            value={String(s.ask.max_per_ticket)}
            disabled={!canEdit}
            label={t('ta.ask.max_label')}
            options={[1, 2, 3].map((n) => [String(n), t('ta.ask.max_val', { n })] as const)}
            onChange={(val) => void ta.save({ ask: { max_per_ticket: Number(val) } })}
          />
        </div>
        <div className="f12 w6 t3" style={{ marginTop: 10, marginBottom: 4 }}>
          {t('ta.ask.items_title')}
        </div>
        {INFO_REQUEST_KEYS.map((k) => {
          const item = s.ask.keys[k];
          const wording = item.wording ?? t(`triage.ask.${k}`);
          return (
            <div key={k} className="ta-row">
              <div className="col g2 grow" style={{ minWidth: 0 }}>
                <span className="f13 w6">{t(`triage.ask.name.${k}`)}</span>
                <span className="f12 t3 ell" title={wording}>
                  {wording}
                </span>
              </div>
              {v.can_manage ? (
                <button type="button" className="ob-lnk f12" onClick={() => setEditWording(k)}>
                  {t('ta.ask.edit_wording')}
                </button>
              ) : null}
              <button
                type="button"
                role="switch"
                aria-checked={item.on}
                aria-label={t(`triage.ask.name.${k}`)}
                disabled={!canEdit}
                className={`cc-switch${item.on ? ' on' : ''}`}
                onClick={() => void ta.save({ ask: { keys: { [k]: { on: !item.on } } } })}
              />
            </div>
          );
        })}

        {/* 分诊规则 */}
        <div className="row g8" style={{ marginTop: 16, marginBottom: 8 }}>
          <span className="wb-sec grow">{t('ta.rules.title')}</span>
          {ta.rules ? (
            <span className="f12 t3">
              {t('ta.rules.count', {
                active: ta.rules.active_count,
                limit: ta.rules.active_limit,
              })}
            </span>
          ) : null}
          {v.can_triage || v.can_manage ? (
            <button
              type="button"
              className="cc-btn cc-btn-xs cc-btn-sec"
              onClick={() => setAddingRule(true)}
            >
              <PlusIcon width={11} height={11} />
              {t('ta.rules.add')}
            </button>
          ) : null}
        </div>

        {pendingRules.length ? (
          <div className="col g8" style={{ marginBottom: 10 }}>
            {pendingRules.map((r) => (
              <div key={r.id} className="ta-pending-card">
                <div className="row g8">
                  <span className="cc-tag cc-tag-o">{t('ta.rules.pending_tag')}</span>
                  <span className="f12 t2 grow">
                    {t('ta.rules.proposed_by', {
                      who: r.proposed_by_name || t('ta.rules.member'),
                      ticket: r.from_ticket_no ? ` · ${r.from_ticket_no}` : '',
                    })}
                  </span>
                </div>
                <div className="f13 w6" style={{ lineHeight: 1.55 }}>
                  {r.text}
                </div>
                {v.can_manage ? (
                  <div className="row g8">
                    <span className="grow" />
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      disabled={ta.busy}
                      onClick={() => setRejectingRule(r)}
                    >
                      {t('ta.rules.reject')}
                    </button>
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-pri"
                      disabled={ta.busy}
                      onClick={() => void ta.approveRule(r.id)}
                    >
                      {t('ta.rules.approve')}
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}

        {activeRules.length ? (
          activeRules.map((r) => (
            <div key={r.id} className="ta-rule-row">
              <div className="col g4 grow" style={{ minWidth: 0 }}>
                <span className="f13" style={{ lineHeight: 1.55 }}>
                  {r.text}
                </span>
                <span className="f12 t3">
                  {t('ta.rules.active_meta', {
                    who: r.decided_by_name || t('ta.rules.admin'),
                    count: r.used_count,
                  })}
                </span>
              </div>
              {v.can_manage ? (
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-ghost"
                  disabled={ta.busy}
                  onClick={() => void ta.disableRule(r.id)}
                >
                  {t('ta.rules.disable')}
                </button>
              ) : null}
            </div>
          ))
        ) : !pendingRules.length ? (
          <div className="f12 t3" style={{ padding: '6px 0' }}>
            {t('ta.rules.empty')}
          </div>
        ) : null}
      </Card>

      {editProfile ? (
        <ProfileDialog
          name={s.name ?? ''}
          avatar={s.avatar ?? ''}
          busy={ta.busy}
          onClose={() => setEditProfile(false)}
          onSave={async (name, avatar) => {
            if (await ta.save({ name: name || null, avatar: avatar || null })) {
              setEditProfile(false);
            }
          }}
        />
      ) : null}

      {editLabels ? (
        <LabelsDialog
          labels={s.labels}
          busy={ta.busy}
          onClose={() => setEditLabels(false)}
          onSave={async (labels) => {
            if (await ta.save({ labels })) setEditLabels(false);
          }}
        />
      ) : null}

      {editLimit ? (
        <HourlyLimitDialog
          limit={s.hourly_limit}
          busy={ta.busy}
          onClose={() => setEditLimit(false)}
          onSave={async (hourly_limit) => {
            if (await ta.save({ hourly_limit })) setEditLimit(false);
          }}
        />
      ) : null}

      {editModel ? (
        <ModelDialog
          model={s.model ?? ''}
          busy={ta.busy}
          onClose={() => setEditModel(false)}
          onSave={async (model) => {
            if (await ta.save({ model: model || null })) setEditModel(false);
          }}
        />
      ) : null}

      {editWording ? (
        <WordingDialog
          fieldKey={editWording}
          wording={s.ask.keys[editWording].wording ?? ''}
          defaultWording={t(`triage.ask.${editWording}`)}
          busy={ta.busy}
          onClose={() => setEditWording(null)}
          onSave={async (wording) => {
            if (await ta.save({ ask: { keys: { [editWording]: { wording } } } })) {
              setEditWording(null);
            }
          }}
        />
      ) : null}

      {addingRule ? (
        <AddRuleDialog
          onClose={() => setAddingRule(false)}
          onSave={async (text) => {
            await ta.proposeRule(text);
            setAddingRule(false);
          }}
        />
      ) : null}

      {rejectingRule ? (
        <RejectRuleDialog
          rule={rejectingRule}
          busy={ta.busy}
          onClose={() => setRejectingRule(null)}
          onSave={async (reason) => {
            await ta.rejectRule(rejectingRule.id, reason);
            setRejectingRule(null);
          }}
        />
      ) : null}
    </>
  );
}

/** 全局 AI 页右栏：团队同事本周统计、分诊规则待批与最近分诊 */
export function TeamAgentRail(p: {
  ta: TeamAgentState;
  onOpenTicket?: (ticketId: string) => void;
}) {
  const t = useT();
  const s = p.ta.stats;
  if (!s) return null;
  const dotTone = (st: string) =>
    st === 'done'
      ? 'green'
      : st === 'failed'
        ? 'red'
        : st === 'running'
          ? 'blue'
          : st === 'queued'
            ? 'orange'
            : 'gray';

  return (
    <>
      <Card style={{ padding: '12px 14px 6px' }}>
        <div className="wb-mini">{t('ta.rail.week')}</div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.triaged')}</span>
          <span className="f13 w6">{s.triaged}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.adopted')}</span>
          <span className="f13 st-yes">{s.adopted + s.auto_applied}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.changed')}</span>
          <span className="f13">{s.changed}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.asked')}</span>
          <span className="f13">
            {t('ta.rail.asked_val', { asked: s.asked, answered: s.answered })}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.failed')}</span>
          <span className={`f13 ${s.failed ? 'cn-bad' : 'st-yes'}`}>{s.failed}</span>
        </div>
      </Card>

      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('ta.rail.rules_title')}</div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.rules_pending')}</span>
          <span
            className={`f13 ${s.rules_pending ? 'w6' : 't3'}`}
            style={s.rules_pending ? { color: 'var(--ink-orange)' } : undefined}
          >
            {s.rules_pending}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ta.rail.rules_active')}</span>
          <span className="f13">{s.rules_active}</span>
        </div>
        <div className="f12 t3" style={{ marginTop: 6, lineHeight: 1.6 }}>
          {t('ta.rail.rules_how')}
        </div>
      </Card>

      <Card style={{ padding: '12px 14px 6px' }}>
        <div className="wb-mini">{t('ta.rail.recent')}</div>
        {s.recent.length ? (
          s.recent.slice(0, 4).map((item) => (
            <button
              key={item.id}
              type="button"
              className="ta-recent"
              onClick={() => p.onOpenTicket?.(item.ticket_id)}
            >
              <span className={`ta-dot is-${dotTone(item.status)}`} />
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f12 w6 ell">
                  {item.ticket_no} · {item.ticket_title}
                </span>
                <span className="f11 t3">
                  {t(`triage.status.${item.status}`)} · {hm(item.created_at)}
                </span>
              </div>
            </button>
          ))
        ) : (
          <div className="f12 t3" style={{ padding: '4px 0 8px' }}>
            {t('ta.rail.recent_empty')}
          </div>
        )}
      </Card>
    </>
  );
}

// ---------- 弹窗们 ----------

function ProfileDialog(p: {
  name: string;
  avatar: string;
  busy: boolean;
  onClose: () => void;
  onSave: (name: string, avatar: string) => Promise<void>;
}) {
  const t = useT();
  const [name, setName] = useState(p.name);
  const [avatar, setAvatar] = useState(p.avatar);
  return (
    <SmallDialog
      title={t('ta.edit_profile')}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(name.trim(), avatar.trim())}
      body={
        <div className="col g10" style={{ marginTop: 10 }}>
          <div className="col g4">
            <span className="f12 t2 w6">{t('ta.profile.name')}</span>
            <input
              className="cc-input"
              maxLength={40}
              placeholder={t('team_agent.default_name')}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="col g4">
            <span className="f12 t2 w6">{t('ta.profile.avatar')}</span>
            <input
              className="cc-input"
              maxLength={500}
              placeholder={t('ta.profile.avatar_ph')}
              value={avatar}
              onChange={(e) => setAvatar(e.target.value)}
            />
          </div>
        </div>
      }
    />
  );
}

function LabelsDialog(p: {
  labels: string[];
  busy: boolean;
  onClose: () => void;
  onSave: (labels: string[]) => Promise<void>;
}) {
  const t = useT();
  const [list, setList] = useState<string[]>([...p.labels]);
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim().slice(0, TRIAGE_LABEL_LEN_MAX);
    if (!v || list.includes(v) || list.length >= TRIAGE_LABELS_MAX) return;
    setList([...list, v]);
    setDraft('');
  };
  return (
    <SmallDialog
      title={t('ta.labels.dialog_title')}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(list)}
      body={
        <div className="col g10" style={{ marginTop: 10 }}>
          <div className="f12 t3">
            {t('ta.labels.dialog_hint', { max: TRIAGE_LABELS_MAX, len: TRIAGE_LABEL_LEN_MAX })}
          </div>
          <div className="row g8">
            <input
              className="cc-input grow"
              maxLength={TRIAGE_LABEL_LEN_MAX}
              placeholder={t('ta.labels.input_ph')}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              disabled={!draft.trim() || list.length >= TRIAGE_LABELS_MAX}
              onClick={add}
            >
              {t('ta.labels.add')}
            </button>
          </div>
          <div className="tr-pick-chips">
            {list.map((l) => (
              <button
                key={l}
                type="button"
                className="wb-chip is-on"
                onClick={() => setList(list.filter((x) => x !== l))}
              >
                {l} ×
              </button>
            ))}
          </div>
        </div>
      }
    />
  );
}

function HourlyLimitDialog(p: {
  limit: number;
  busy: boolean;
  onClose: () => void;
  onSave: (limit: number) => Promise<void>;
}) {
  const t = useT();
  const [raw, setRaw] = useState(String(p.limit));
  const num = Number(raw);
  const valid = Number.isInteger(num) && num >= 1 && num <= 500;
  return (
    <SmallDialog
      title={t('ta.quota.hourly')}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!valid}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(num)}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          <div className="f12 t3">{t('ta.quota.hourly_hint')}</div>
          <input
            className="cc-input"
            type="number"
            min={1}
            max={500}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
          />
        </div>
      }
    />
  );
}

function ModelDialog(p: {
  model: string;
  busy: boolean;
  onClose: () => void;
  onSave: (model: string) => Promise<void>;
}) {
  const t = useT();
  const [model, setModel] = useState(p.model);
  return (
    <SmallDialog
      title={t('ta.quota.model')}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(model.trim())}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          <div className="f12 t3">{t('ta.quota.model_hint')}</div>
          <input
            className="cc-input"
            maxLength={200}
            placeholder={t('ta.quota.model_default')}
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </div>
      }
    />
  );
}

function WordingDialog(p: {
  fieldKey: InfoRequestKey;
  wording: string;
  defaultWording: string;
  busy: boolean;
  onClose: () => void;
  onSave: (wording: string | null) => Promise<void>;
}) {
  const t = useT();
  const [text, setText] = useState(p.wording);
  const trimmed = text.trim();
  const hasLink = containsLink(trimmed);
  const tooLong = trimmed.length > TRIAGE_ASK_WORDING_MAX;
  return (
    <SmallDialog
      title={t('ta.ask.edit_wording_title', { item: t(`triage.ask.name.${p.fieldKey}`) })}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={hasLink || tooLong}
      error={hasLink ? t('ta.ask.no_links') : null}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(trimmed || null)}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          <div className="f12 t3">{t('ta.ask.wording_hint', { max: TRIAGE_ASK_WORDING_MAX })}</div>
          <textarea
            className="wb-input st-area"
            rows={3}
            maxLength={TRIAGE_ASK_WORDING_MAX}
            placeholder={p.defaultWording}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row g8 f12 t3">
            <button type="button" className="ob-lnk f12" onClick={() => setText('')}>
              {t('ta.ask.reset_default')}
            </button>
            <span className="grow" />
            <span>
              {trimmed.length}/{TRIAGE_ASK_WORDING_MAX}
            </span>
          </div>
        </div>
      }
    />
  );
}

function AddRuleDialog(p: { onClose: () => void; onSave: (text: string) => Promise<void> }) {
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = text.trim();
  return (
    <SmallDialog
      title={t('triage.rule.propose_title')}
      action={t('triage.rule.submit_to_admin')}
      cancel={t('ob.cancel')}
      busy={busy}
      disabled={!trimmed || trimmed.length > TRIAGE_RULE_TEXT_MAX}
      error={error}
      onClose={p.onClose}
      onSubmit={() => {
        setBusy(true);
        setError(null);
        void p
          .onSave(trimmed)
          .catch((e) => setError(errText(e)))
          .finally(() => setBusy(false));
      }}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          <textarea
            className="wb-input st-area"
            rows={3}
            maxLength={TRIAGE_RULE_TEXT_MAX}
            placeholder={t('triage.rule.text_ph')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row g8 f12 t3">
            <span className="grow">{t('triage.rule.scope_hint')}</span>
            <span>
              {trimmed.length}/{TRIAGE_RULE_TEXT_MAX}
            </span>
          </div>
        </div>
      }
    />
  );
}

function RejectRuleDialog(p: {
  rule: TriageRuleRow;
  busy: boolean;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  const t = useT();
  const [reason, setReason] = useState('');
  return (
    <SmallDialog
      title={t('ta.rules.reject_title')}
      action={t('ta.rules.reject')}
      cancel={t('ob.cancel')}
      danger
      busy={p.busy}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(reason.trim())}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          <div className="f13 t2" style={{ lineHeight: 1.55 }}>
            {p.rule.text}
          </div>
          <input
            className="cc-input"
            maxLength={200}
            placeholder={t('ta.rules.reject_reason_ph')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
      }
    />
  );
}
