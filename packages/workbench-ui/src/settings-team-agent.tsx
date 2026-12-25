// 设置 → 全局 AI → 团队同事（AC9d，01 §10.17、06 §16.18.3、§16.18.11）：
// 留在全局 AI 页往下翻（设置左栏固定 8 项不增删）：两块主卡（基础与权限/生效方式/额度 + 缺信息）+ 右栏统计与最近分诊。
import {
  INFO_REQUEST_KEYS,
  TRIAGE_ASK_WORDING_MAX,
  TRIAGE_LABEL_LEN_MAX,
  TRIAGE_LABELS_MAX,
  containsLink,
  type InfoRequestKey,
  type RequestStats,
  type SkillListItem,
  type SkillStageView,
  type TeamAgentStats,
  type TeamAgentView,
  type TriageApplyMode,
  type TriageAskMode,
  type TriageFieldKey,
  type UpdateTeamAgentRequest,
} from '@cloudcraft/core-protocol';
import {
  Card,
  CheckBoldIcon,
  ChevronRightIcon,
  PencilIcon,
  ScrollArea,
  Seg,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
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
/** 「找代码找得准不准」看多少天 */
const FIND_DAYS = 30;
const WAIT_OPTIONS = [0, 1, 2, 3, 5, 10] as const;

export function useTeamAgent(platform: PlatformCalls) {
  const [view, setView] = useState<TeamAgentView | null>(null);
  const [stats, setStats] = useState<TeamAgentStats | null>(null);
  const [finds, setFinds] = useState<RequestStats | null>(null);
  /** 分诊现在照哪份 Skill */
  const [skill, setSkill] = useState<SkillStageView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [v, s, f, stages] = await Promise.all([
        platform.teamAgent(),
        platform.teamAgentStats(7).catch(() => null),
        platform.requestStats(FIND_DAYS).catch(() => null),
        platform.skillStages(),
      ]);
      setView(v);
      setStats(s);
      setFinds(f);
      setSkill(stages.find((x) => x.stage === 'triage') ?? null);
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

  const saveSkill = async (pick: PickedSkill | null) => {
    setBusy(true);
    setError(null);
    try {
      setSkill(
        await platform.setSkillStage('triage', {
          skill_id: pick?.id ?? null,
          version_no: pick?.version ?? null,
        }),
      );
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    view,
    stats,
    finds,
    skill,
    busy,
    error,
    reload: load,
    save,
    saveSkill,
  };
}

/** 选定的一份加一个固定版本 */
type PickedSkill = { id: string; version: number };

export type TeamAgentState = ReturnType<typeof useTeamAgent>;

export function TeamAgentCards(p: {
  ta: TeamAgentState;
  platform: PlatformCalls;
  onOpenSkills?: () => void;
  /** 同一个问题合到一起修 (06 §16.22): one of the workspace's AI settings */
  joinSame: { on: boolean; disabled: boolean; onChange: (on: boolean) => void };
}) {
  const t = useT();
  const { ta } = p;
  const v = ta.view;
  const [editProfile, setEditProfile] = useState(false);
  const [editLabels, setEditLabels] = useState(false);
  const [editLimit, setEditLimit] = useState(false);
  const [editModel, setEditModel] = useState(false);
  const [editSkill, setEditSkill] = useState(false);
  const [editWording, setEditWording] = useState<InfoRequestKey | null>(null);

  // 照平台内置的、或选的用不了退回内置时，弹窗里停在内置那一项
  const stage = ta.skill;
  const currentSkill = useMemo(
    () =>
      !stage || stage.fallback || (stage.builtin && stage.follows_latest)
        ? null
        : { id: stage.skill_id, version: stage.version_no },
    [stage],
  );

  if (!v) return null;
  const s = v.settings;
  const canEdit = v.can_manage && !ta.busy;
  const displayName = s.name || t('team_agent.default_name');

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
            <span className="f13 w6">{t('same.set.on')}</span>
            <span className="f12 t3">{t('same.set.sub')}</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={p.joinSame.on}
            aria-label={t('same.set.on')}
            disabled={p.joinSame.disabled}
            className={`cc-switch${p.joinSame.on ? ' on' : ''}`}
            onClick={() => p.joinSame.onChange(!p.joinSame.on)}
          />
        </div>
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
        <div className="ta-row">
          <div className="col g2 grow" style={{ minWidth: 0 }}>
            <span className="f13 w6">{t('ta.quota.hourly')}</span>
            <span className="f12 t3">{t('ta.quota.hourly_sub')}</span>
          </div>
          <span className="row g8">
            <span className="f13 w6">{t('ta.quota.hourly_val', { n: s.hourly_limit })}</span>
            {v.can_manage ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditLimit(true)}>
                {t('set.edit')}
              </button>
            ) : null}
          </span>
        </div>
        <div className="ta-row">
          <div className="col g2 grow" style={{ minWidth: 0 }}>
            <span className="f13 w6">{t('ta.quota.model')}</span>
            <span className="f12 t3">{t('ta.quota.model_sub')}</span>
          </div>
          <span className="row g8">
            <span className="f13">{s.model || t('ta.quota.model_default')}</span>
            {v.can_manage ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditModel(true)}>
                {t('set.edit')}
              </button>
            ) : null}
          </span>
        </div>
        <div className="ta-row">
          <div className="col g2 grow" style={{ minWidth: 0 }}>
            <span className="f13 w6">{t('ta.quota.skill')}</span>
            <span className="f12 t3">{t('ta.quota.skill_sub')}</span>
          </div>
          <span className="row g8">
            <span className="f13 w6">
              {ta.skill
                ? t('ta.quota.skill_val', {
                    name: ta.skill.skill_name,
                    version: ta.skill.version_no,
                  })
                : t('ta.quota.skill_default')}
            </span>
            {ta.skill?.can_edit ? (
              <button type="button" className="ob-lnk f12" onClick={() => setEditSkill(true)}>
                {t('set.edit')}
              </button>
            ) : null}
            {p.onOpenSkills ? (
              <button type="button" className="ob-lnk f12 row g4" onClick={p.onOpenSkills}>
                {t('ta.quota.go_skills')}
                <ChevronRightIcon width={11} height={11} />
              </button>
            ) : null}
          </span>
        </div>
        {ta.skill?.fallback ? (
          <div className="f12" style={{ color: 'var(--ink-orange)', paddingTop: 4 }}>
            {t(ta.skill.can_edit ? 'ta.skill.lost_manage' : 'ta.skill.lost')}
          </div>
        ) : null}
      </Card>

      {/* 第二块：缺信息时 */}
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

      {editSkill ? (
        <SkillDialog
          platform={p.platform}
          current={currentSkill}
          busy={ta.busy}
          error={ta.error}
          onClose={() => setEditSkill(false)}
          onSave={async (skill) => {
            const ok = await ta.saveSkill(skill);
            if (ok) setEditSkill(false);
            return ok;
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
    </>
  );
}

/** 越用越准（06 §16.20.1 第 26 条）：从打回里自己学的开关，管空间的人才能动 */
export function LearnCard(p: {
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  onRemembered?: (() => void) | undefined;
}) {
  const t = useT();
  return (
    <Card style={{ padding: '12px 16px 4px' }}>
      <div className="row g8" style={{ marginBottom: 2 }}>
        <span className="wb-sec grow">{t('ta.learn.title')}</span>
        {p.onRemembered ? (
          <button type="button" className="ob-lnk f12 row g4" onClick={p.onRemembered}>
            {t('ta.learn.see')}
            <ChevronRightIcon width={11} height={11} />
          </button>
        ) : null}
      </div>
      <div className="ta-row">
        <div className="col g2 grow" style={{ minWidth: 0 }}>
          <span className="f13 w6">{t('ta.learn.on')}</span>
          <span className="f12 t3">{t('ta.learn.sub')}</span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={p.on}
          aria-label={t('ta.learn.on')}
          disabled={p.disabled}
          className={`cc-switch${p.on ? ' on' : ''}`}
          onClick={() => p.onChange(!p.on)}
        />
      </div>
    </Card>
  );
}

/** 全局 AI 页右栏：团队同事本周统计与最近分诊 */
export function TeamAgentRail(p: {
  ta: TeamAgentState;
  onOpenTicket?: (ticketId: string) => void;
}) {
  const t = useT();
  const s = p.ta.stats;
  const finds = p.ta.finds;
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

      {finds?.total ? (
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('ta.rail.finds', { n: FIND_DAYS })}</div>
          <div className="row g8" style={{ marginTop: 8 }}>
            {(
              [
                [
                  `${Math.round((finds.first_right / finds.total) * 100)}%`,
                  t('ta.rail.first_right'),
                ],
                [
                  t('ta.rail.stops_val', { n: Math.round(finds.stops_per_ticket * 10) / 10 }),
                  t('ta.rail.stops'),
                ],
              ] as const
            ).map(([v, label]) => (
              <div key={label} className="col grow" style={{ gap: 2 }}>
                <span className="w7" style={{ fontSize: 24, lineHeight: 1.2 }}>
                  {v}
                </span>
                <span className="f12 t3">{label}</span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {finds && (finds.joined || finds.split) ? (
        <Card style={{ padding: '12px 14px 6px' }}>
          <div className="wb-mini">{t('same.set.stats', { n: FIND_DAYS })}</div>
          <div className="wb-kv">
            <span className="t2">{t('same.set.joined')}</span>
            <span className="f13 w6">{t('same.set.times', { n: finds.joined })}</span>
          </div>
          <div className="wb-kv">
            <span className="t2">{t('same.set.split')}</span>
            <span className="f13">{t('same.set.times', { n: finds.split })}</span>
          </div>
        </Card>
      ) : null}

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

/** 选项多过这个数，列表自己滚动，弹窗不再变高 */
const SKILLS_BEFORE_SCROLL = 6;

/** 照哪份 Skill：内置的一直跟最新版（存 null），或团队发布过的一份加一个固定版本 */
function SkillDialog(p: {
  platform: PlatformCalls;
  current: PickedSkill | null;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (skill: PickedSkill | null) => Promise<boolean>;
}) {
  const t = useT();
  const { platform, current } = p;
  const [items, setItems] = useState<SkillListItem[] | null>(null);
  const [picked, setPicked] = useState<PickedSkill | null>(current);
  /** 每份的版本号，新的在前；选中时才读 */
  const [versions, setVersions] = useState<Record<string, number[]>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  useEffect(() => {
    let live = true;
    platform.skills().then(
      (all) => {
        if (!live) return;
        const usable = all.filter(
          (x) =>
            x.status === 'active' &&
            !x.project_id &&
            (x.provenance !== 'official' || x.id === current?.id),
        );
        setItems(usable);
        // 原来选的已经用不了：和正在用的一致，先停在内置那份
        setPicked((x) => (usable.some((u) => u.id === x?.id) ? x : null));
      },
      (e) => live && setLoadError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [platform, current]);

  const pickedId = items?.some((x) => x.id === picked?.id) ? picked?.id : undefined;
  useEffect(() => {
    if (!pickedId) return;
    let live = true;
    platform.skill(pickedId).then(
      (d) => {
        if (!live) return;
        const nos = d.versions.map((x) => x.version_no).sort((a, b) => b - a);
        setVersions((m) => ({ ...m, [pickedId]: nos }));
        // 原来选的那一版没有了，停在最新的
        setPicked((x) =>
          x?.id === pickedId && !nos.includes(x.version) ? { id: pickedId, version: nos[0]! } : x,
        );
      },
      (e) => live && setLoadError(errText(e)),
    );
    return () => {
      live = false;
    };
  }, [platform, pickedId]);

  const list = items ?? [];
  const row = (
    key: string,
    on: boolean,
    name: string,
    sub: string,
    onPick: () => void,
    right?: ReactNode,
  ) => (
    <div key={key} className="wb-choice is-flat row g10">
      <button
        type="button"
        role="radio"
        aria-checked={on}
        className="wb-choice-head grow"
        style={{ minWidth: 0 }}
        onClick={onPick}
      >
        <span className={`cc-radio${on ? ' is-checked' : ''}`} aria-hidden />
        <span className="col g2 grow" style={{ minWidth: 0 }}>
          <span className="f13 w6 ell">{name}</span>
          <span className="f12 t3 ell">{sub}</span>
        </span>
      </button>
      {right}
    </div>
  );

  const options = (
    <div className="col g8" role="radiogroup" aria-label={t('ta.quota.skill')}>
      {row('default', !picked, t('ta.quota.skill_default'), t('ta.skill.default_sub'), () =>
        setPicked(null),
      )}
      {list.map((x) => {
        const on = pickedId === x.id;
        const latest = x.latest.version_no;
        const nos = versions[x.id] ?? [...new Set([latest, picked?.version ?? latest])];
        return row(
          x.id,
          on,
          x.name,
          x.description,
          () => {
            if (!on) setPicked(current?.id === x.id ? current : { id: x.id, version: latest });
          },
          on ? (
            <Pick
              value={String(picked!.version)}
              label={t('sk.h.col.version')}
              style={{ width: 116, flex: 'none', marginRight: 12 }}
              options={nos.map(
                (n) =>
                  [String(n), t(n === latest ? 'ta.skill.v_latest' : 'ta.skill.v', { n })] as const,
              )}
              onChange={(val) => setPicked({ id: x.id, version: Number(val) })}
            />
          ) : null,
        );
      })}
    </div>
  );

  return (
    <SmallDialog
      title={t('ta.quota.skill')}
      action={t('rel.acct.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!items}
      error={saveFailed ? p.error : loadError}
      onClose={p.onClose}
      onSubmit={() => void p.onSave(picked).then((ok) => setSaveFailed(!ok))}
      body={
        <div className="col g10" style={{ marginTop: 10 }}>
          <div className="f12 t3">{t('ta.skill.hint')}</div>
          {list.length >= SKILLS_BEFORE_SCROLL ? (
            <ScrollArea style={{ height: 360 }}>{options}</ScrollArea>
          ) : (
            options
          )}
          {items ? (
            <div className="f12 t3">{t(list.length ? 'ta.skill.fixed' : 'ta.skill.none')}</div>
          ) : null}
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
