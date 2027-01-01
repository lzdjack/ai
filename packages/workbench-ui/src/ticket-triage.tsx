// 工单对话流里的团队同事分诊卡、各种状态卡、补充信息请求与三个弹窗（AC9d，01 §10.17、06 §16.18.6～.8）。
import {
  LESSON_TEXT_MAX,
  TRIAGE_NOTE_MAX,
  type AnswerInfoRequestRequest,
  type ChangeTriageFieldRequest,
  type CreatedLesson,
  type CreateLessonRequest,
  type InfoRequestKey,
  type ProjectRow,
  type RetriageRequest,
  type TicketTriageView,
  type TriageFieldKey,
  type TriageInfoRequestSummary,
  type TriageSuggestionView,
} from '@cloudcraft/core-protocol';
import {
  BookIcon,
  CheckIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalIcon,
  LoaderIcon,
  Pill,
  RefreshIcon,
  UsersIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { UiCard, UiFormCard, type UiFieldMeta } from '@cloudcraft/ui-spec-react';
import { Fragment, useMemo, useRef, useState } from 'react';
import { namesOf } from './ai-memory.tsx';
import { hm } from './intake-parts.tsx';
import type { ItemKinds } from './item-kinds.tsx';
import { errText } from './onboarding-parts.tsx';
import { SmallDialog } from './settings-parts.tsx';

export interface TriageCalls {
  get(ticketId: string): Promise<TicketTriageView>;
  retriage(ticketId: string, body: RetriageRequest): Promise<TicketTriageView>;
  adopt(ticketId: string, resultId: string, key: TriageFieldKey): Promise<TicketTriageView>;
  change(
    ticketId: string,
    resultId: string,
    key: TriageFieldKey,
    body: ChangeTriageFieldRequest,
  ): Promise<TicketTriageView>;
  undo(ticketId: string, resultId: string, key: TriageFieldKey): Promise<TicketTriageView>;
  confirmInfoRequest(ticketId: string, reqId: string): Promise<TicketTriageView>;
  resendInfoRequest(ticketId: string, reqId: string): Promise<TicketTriageView>;
  answerInfoRequest(
    ticketId: string,
    reqId: string,
    body: AnswerInfoRequestRequest,
  ): Promise<TicketTriageView>;
  skipInfoRequest(ticketId: string, reqId: string): Promise<TicketTriageView>;
  /** 「以后都这样」：教一句分单时用的（docs/06 §16.20.1 第 9 条） */
  teach(body: CreateLessonRequest): Promise<CreatedLesson>;
}

const SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;

function displayDecisionValue(
  key: TriageFieldKey,
  val: unknown,
  projects: readonly ProjectRow[],
  members: readonly { id: string; name: string }[],
  candidates: TicketTriageView['assignee_candidates'],
  t: ReturnType<typeof useT>,
  kindName: ItemKinds['name'],
): string {
  if (key === 'labels' && Array.isArray(val)) return val.map(String).join(t('triage.sep'));
  if (typeof val !== 'string') return '';
  if (key === 'kind') return kindName(val);
  if (key === 'project') return projects.find((p) => p.id === val)?.name ?? val;
  if (key === 'assignee') {
    return (
      candidates.find((c) => c.user_id === val)?.name ??
      members.find((m) => m.id === val)?.name ??
      val
    );
  }
  return val;
}

export function TicketTriageSection(p: {
  ticketId: string;
  ticketNo: string;
  ticketStatus: string;
  sourceUrl?: string | null;
  round1QueueReason?: string | null;
  view: TicketTriageView;
  calls: TriageCalls;
  projects: ProjectRow[];
  members: { id: string; name: string }[];
  kinds: ItemKinds;
  onUpdated: (next: TicketTriageView) => void;
  onOpenTicketRef?: (ref: string) => void;
}) {
  const t = useT();
  const { view } = p;
  const latest = view.latest;
  const teamName = view.team_agent.name || t('team_agent.default_name');
  const [busyKey, setBusyKey] = useState<TriageFieldKey | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changing, setChanging] = useState<TriageSuggestionView | null>(null);
  const [retriaging, setRetriaging] = useState(false);
  const [always, setAlways] = useState<string | null>(null);
  const [taught, setTaught] = useState<CreatedLesson | null>(null);
  const cardAnchorRef = useRef<HTMLDivElement>(null);
  const infoAnchorRef = useRef<HTMLDivElement>(null);

  const runMutation = async (fn: () => Promise<TicketTriageView>, key?: TriageFieldKey) => {
    setError(null);
    if (key) setBusyKey(key);
    else setBusyAction(true);
    try {
      const next = await fn();
      p.onUpdated(next);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusyKey(null);
      setBusyAction(false);
    }
  };

  const fieldsByKey = useMemo(() => {
    const out: Partial<Record<TriageFieldKey, UiFieldMeta>> = {};
    if (!latest) return out;
    for (const s of latest.suggestions) {
      let disabledReason: string | null = null;
      if (!view.can_assign) disabledReason = t('triage.disabled.no_assign_perm');
      else if (s.key === 'project' && !view.can_change_project) {
        disabledReason = t('triage.disabled.project_locked');
      }
      const dec = s.decision;
      const decVal = dec
        ? displayDecisionValue(
            s.key,
            dec.value,
            p.projects,
            p.members,
            view.assignee_candidates,
            t,
            p.kinds.name,
          )
        : undefined;
      const extraNote =
        dec?.action === 'adopted' && s.key === 'assignee' && decVal
          ? t('triage.field.notified_assignee', { name: decVal })
          : undefined;
      out[s.key] = {
        sameAsCurrent: s.same_as_current,
        ruleText: s.rule_text,
        disabledReason,
        decision: dec
          ? {
              action: dec.action,
              displayValue: decVal,
              byName: dec.by_user_name,
              at: hm(dec.created_at),
              extraNote,
            }
          : null,
      };
    }
    return out;
  }, [
    latest,
    view.can_assign,
    view.can_change_project,
    view.assignee_candidates,
    p.projects,
    p.members,
    t,
  ]);

  const anyDecided = !!latest?.suggestions.some(
    (s) => s.decision && (s.decision.action === 'adopted' || s.decision.action === 'changed'),
  );
  const canRetriage =
    view.can_triage &&
    view.team_agent.enabled &&
    p.ticketStatus !== 'done' &&
    latest?.status !== 'running';

  const changed = latest?.suggestions.filter((s) => s.decision?.action === 'changed') ?? [];
  const askAlways = () => {
    setTaught(null);
    setAlways(
      t('triage.always.prefill', {
        what: changed
          .map((s) =>
            t('triage.always.one', {
              field: t(`triage.field.${s.key}`),
              value: displayDecisionValue(
                s.key,
                s.decision!.value,
                p.projects,
                p.members,
                view.assignee_candidates,
                t,
                p.kinds.name,
              ),
            }),
          )
          .join(t('triage.always.sep')),
      }),
    );
  };

  const olderRuns = view.history.slice(1).reverse();
  const visibleInfoRequests = view.info_requests;
  if (!latest && !visibleInfoRequests.length && !p.round1QueueReason) return null;

  const noteParts: string[] = [];
  if (latest?.skill) {
    noteParts.push(
      t('triage.card.skill_note', { name: latest.skill.name, version: latest.skill.version }),
    );
  }
  if (latest?.finished_at) noteParts.push(hm(latest.finished_at));
  else if (latest?.queued_at) noteParts.push(hm(latest.queued_at));

  const renderMissingStatus = (missingProps: { keys: InfoRequestKey[]; request_id?: string }) => {
    const req =
      visibleInfoRequests.find((r) => r.id === missingProps.request_id) ??
      visibleInfoRequests.find((r) => r.triage_result_id === latest?.id);
    if (!req) return null;
    if (req.status === 'pending_confirm') {
      return (
        <div className="row g8 f12 t2">
          <span className="grow">{t('triage.missing.pending_confirm')}</span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-pri"
            disabled={busyAction || !view.can_assign}
            title={!view.can_assign ? t('triage.disabled.no_assign_perm') : undefined}
            onClick={() => void runMutation(() => p.calls.confirmInfoRequest(p.ticketId, req.id))}
          >
            {t('triage.info.send_now')}
          </button>
        </div>
      );
    }
    if (req.status === 'unsupported') {
      return (
        <div className="f12" style={{ color: 'var(--ink-orange)' }}>
          {t('triage.info.unsupported')}
        </div>
      );
    }
    if (req.status === 'failed') {
      return (
        <div className="row g8 f12" style={{ color: 'var(--ink-red)' }}>
          <span className="grow">
            {req.error_code
              ? t(`triage.info_request.error.${req.error_code}`)
              : t('triage.info.send_failed')}
          </span>
          <button
            type="button"
            className="cc-btn cc-btn-xs cc-btn-sec"
            disabled={busyAction || !view.can_assign}
            title={!view.can_assign ? t('triage.disabled.no_assign_perm') : undefined}
            onClick={() => void runMutation(() => p.calls.resendInfoRequest(p.ticketId, req.id))}
          >
            {t('triage.info.resend')}
          </button>
        </div>
      );
    }
    return (
      <div className="row g8 f12 t2">
        <span className="grow">
          {req.status === 'answered'
            ? t('triage.missing.answered')
            : req.channel === 'in_app'
              ? t('triage.missing.sent_in_app')
              : t('triage.missing.sent_source')}
        </span>
        <button
          type="button"
          className="cc-uis-link row g4"
          onClick={() =>
            void infoAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
          }
        >
          {t('triage.missing.view_message')}
        </button>
      </div>
    );
  };

  return (
    <div className="tr-wrap" ref={cardAnchorRef}>
      {olderRuns.map((h) => (
        <div key={h.id} className="tr-hist">
          <ClockIcon width={12} height={12} />
          <span>
            {t('triage.history.item', { n: h.run_no, at: hm(h.finished_at ?? h.queued_at) })}
          </span>
          <span className="grow" />
          <span>{t(`triage.status.${h.status}`)}</span>
        </div>
      ))}

      {latest ? (
        <div className="tr-row">
          <span className="cc-avatar-team" aria-hidden="true">
            <UsersIcon width={15} height={15} />
          </span>
          <div className="tr-card-col">
            {latest.status === 'done' && latest.card ? (
              <UiCard
                spec={latest.card}
                icon="team"
                title={t('triage.card.header', { name: teamName })}
                note={noteParts.join(' · ')}
                busy={busyAction}
                headerRight={
                  canRetriage ? (
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      disabled={busyAction}
                      onClick={() => setRetriaging(true)}
                    >
                      <RefreshIcon width={11} height={11} />
                      {t('triage.action.retriage')}
                    </button>
                  ) : null
                }
                fields={{
                  byKey: fieldsByKey,
                  busyKey,
                  onAdopt: (key) =>
                    void runMutation(() => p.calls.adopt(p.ticketId, latest.id, key), key),
                  onChange: (key) => {
                    const s = latest.suggestions.find((x) => x.key === key);
                    if (s) setChanging(s);
                  },
                  onUndo: (key) =>
                    void runMutation(() => p.calls.undo(p.ticketId, latest.id, key), key),
                  onProposeRule: changed.length ? askAlways : undefined,
                }}
                missing={{
                  keyLabel: (k) => t(`triage.ask.name.${k}`),
                  renderStatus: renderMissingStatus,
                }}
                onRef={p.onOpenTicketRef}
                footer={
                  <span>
                    {t(anyDecided ? 'triage.card.footer_decided' : 'triage.card.footer_pending')}
                  </span>
                }
              />
            ) : latest.status === 'running' ? (
              <div className="cc-card cc-uis tr-status-card">
                <div className="cc-uis-hd">
                  <span className="cc-uis-ic is-team">
                    <UsersIcon width={13} height={13} />
                  </span>
                  <span className="cc-uis-title">
                    {t('triage.card.header', { name: teamName })}
                  </span>
                  <span className="cc-uis-note">{t('triage.status.running')}</span>
                </div>
                <div className="cc-uis-steps">
                  {(['read', 'similar', 'judge', 'write'] as const).map((step, i) => (
                    <Fragment key={step}>
                      {i ? <span className={`cc-uis-bar${i <= 1 ? ' is-ok' : ''}`} /> : null}
                      <span
                        className={`cc-uis-step is-${i === 0 ? 'done' : i === 1 ? 'current' : 'todo'}`}
                      >
                        <span className="cc-uis-ck">
                          {i === 0 ? (
                            <CheckIcon width={11} height={11} strokeWidth={2.6} />
                          ) : i === 1 ? (
                            <LoaderIcon width={11} height={11} />
                          ) : null}
                        </span>
                        {t(`triage.step.${step}`)}
                      </span>
                    </Fragment>
                  ))}
                </div>
                <div className="cc-uis-foot">
                  <span>
                    {t('triage.running.wait_hint', { n: view.team_agent.wait_before_fix_min })}
                  </span>
                </div>
              </div>
            ) : latest.status === 'queued' ? (
              <div className="cc-card cc-uis tr-status-card">
                <div className="cc-uis-hd">
                  <span className="cc-uis-ic is-team">
                    <UsersIcon width={13} height={13} />
                  </span>
                  <span className="cc-uis-title">
                    {t('triage.card.header', { name: teamName })}
                  </span>
                  <span className="cc-uis-note">{t('triage.status.queued')}</span>
                </div>
                <div className="f13 t2" style={{ lineHeight: 1.6 }}>
                  {view.queue
                    ? t('triage.queued.desc', {
                        pos: view.queue.position,
                        at: hm(view.queue.estimated_at),
                      })
                    : t('triage.queued.desc_short')}
                </div>
                <div className="cc-uis-foot">
                  <span style={{ color: 'var(--ink-orange)', fontWeight: 600 }}>
                    {t('triage.queued.not_blocking')}
                  </span>
                </div>
              </div>
            ) : latest.status === 'failed' ? (
              <div className="cc-card cc-uis tr-status-card">
                <div className="cc-uis-hd">
                  <span className="cc-uis-ic is-team">
                    <UsersIcon width={13} height={13} />
                  </span>
                  <span className="cc-uis-title">
                    {t('triage.card.header', { name: teamName })}
                  </span>
                  <span className="cc-uis-note">{t('triage.status.failed')}</span>
                  {canRetriage ? (
                    <button
                      type="button"
                      className="cc-btn cc-btn-xs cc-btn-sec"
                      disabled={busyAction}
                      onClick={() => setRetriaging(true)}
                    >
                      <RefreshIcon width={11} height={11} />
                      {t('triage.action.retriage')}
                    </button>
                  ) : null}
                </div>
                <div className="tr-err-box">
                  {latest.error_code
                    ? t(`triage.error.${latest.error_code}`)
                    : t('triage.error.internal')}
                </div>
                <div className="cc-uis-foot">
                  <span>{t('triage.failed.not_blocking')}</span>
                </div>
              </div>
            ) : null}

            {error ? <div className="ob-err">{error}</div> : null}
            {always !== null ? (
              <AlwaysCard
                key={always}
                text={always}
                deciders={view.always_deciders}
                onClose={() => setAlways(null)}
                onYes={async (text) => {
                  setTaught(
                    await p.calls.teach({
                      text,
                      used_for: 'triage',
                      source_ticket_id: p.ticketId,
                    }),
                  );
                  setAlways(null);
                }}
              />
            ) : null}
            {taught ? (
              <div className="tr-reply-bar" role="status">
                <CheckIcon width={12} height={12} />
                <span>
                  {taught.status === 'pending'
                    ? t('remembered.asked', { who: namesOf(taught.deciders, t) })
                    : t('triage.always.saved')}
                </span>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {p.round1QueueReason === 'waiting_owner' ? (
        <div className="tr-wait-bar">
          <ClockIcon width={14} height={14} />
          <span className="grow">{t('triage.round_wait.owner')}</span>
          <Pill tone="orange">{t('triage.pill.waiting_owner')}</Pill>
        </div>
      ) : p.round1QueueReason === 'waiting_triage' ? (
        <div className="tr-wait-bar">
          <LoaderIcon width={14} height={14} />
          <span className="grow">
            {t('triage.round_wait.triage', { n: view.team_agent.wait_before_fix_min })}
          </span>
          <Pill tone="blue">{t('triage.pill.waiting_triage')}</Pill>
        </div>
      ) : null}

      {visibleInfoRequests.length ? (
        <div className="col g10" ref={infoAnchorRef}>
          {visibleInfoRequests.map((req) => (
            <InfoRequestCard
              key={req.id}
              req={req}
              ticketNo={p.ticketNo}
              sourceUrl={p.sourceUrl}
              teamName={teamName}
              canAssign={view.can_assign}
              busy={busyAction}
              onConfirm={() =>
                void runMutation(() => p.calls.confirmInfoRequest(p.ticketId, req.id))
              }
              onResend={() => void runMutation(() => p.calls.resendInfoRequest(p.ticketId, req.id))}
              onAnswer={(answers) =>
                runMutation(() => p.calls.answerInfoRequest(p.ticketId, req.id, { answers }))
              }
              onSkip={() => runMutation(() => p.calls.skipInfoRequest(p.ticketId, req.id))}
              onJumpToLatest={() =>
                void cardAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
              }
            />
          ))}
        </div>
      ) : null}

      {changing && latest ? (
        <FieldChangeDialog
          suggestion={changing}
          projects={p.projects}
          kinds={p.kinds}
          members={p.members}
          candidates={view.assignee_candidates}
          labelsCatalog={view.labels_catalog}
          busy={busyKey === changing.key}
          onClose={() => setChanging(null)}
          onSubmit={async (value) => {
            await runMutation(
              () => p.calls.change(p.ticketId, latest.id, changing.key, { value }),
              changing.key,
            );
            setChanging(null);
          }}
        />
      ) : null}

      {retriaging ? (
        <RetriageDialog
          hourlyRemaining={view.team_agent.hourly_remaining}
          hourlyLimit={view.team_agent.hourly_limit}
          busy={busyAction}
          onClose={() => setRetriaging(false)}
          onSubmit={async (note) => {
            await runMutation(() => p.calls.retriage(p.ticketId, note ? { note } : {}));
            setRetriaging(false);
          }}
        />
      ) : null}
    </div>
  );
}

function InfoRequestCard(p: {
  req: TriageInfoRequestSummary;
  ticketNo: string;
  sourceUrl?: string | null;
  teamName: string;
  canAssign: boolean;
  busy: boolean;
  onConfirm: () => void;
  onResend: () => void;
  onAnswer: (answers: Record<string, string | boolean>) => Promise<void>;
  onSkip: () => Promise<void>;
  onJumpToLatest: () => void;
}) {
  const t = useT();
  const { req } = p;

  if (req.channel === 'in_app') {
    if (req.status === 'cancelled') {
      return (
        <div className="tr-hist">
          <span>{t('triage.info.closed_note')}</span>
        </div>
      );
    }
    if (req.status === 'answered') {
      return (
        <div className="tr-row">
          <span className="cc-avatar-team" aria-hidden="true">
            <UsersIcon width={15} height={15} />
          </span>
          <div className="tr-card-col">
            <div className="cc-card cc-uis tr-status-card">
              <div className="cc-uis-hd">
                <span className="cc-uis-ic is-team">
                  <UsersIcon width={13} height={13} />
                </span>
                <span className="cc-uis-title">
                  {t('triage.info.in_app_answered_title', { name: p.teamName })}
                </span>
                {req.answered_at ? (
                  <span className="cc-uis-note">{hm(req.answered_at)}</span>
                ) : null}
              </div>
              {req.answer ? (
                <div className="tr-quote-box">
                  {Object.entries(req.answer)
                    .map(([k, v]) =>
                      t('triage.ask.supplement_line', {
                        name: t(`triage.ask.name.${k}`),
                        value: v,
                      }),
                    )
                    .join('\n')}
                </div>
              ) : null}
              <div className="tr-reply-bar">
                <CheckIcon width={12} height={12} />
                <span className="grow">{t('triage.info.replied_retriaged_in_app')}</span>
                <button type="button" className="cc-uis-link row g4" onClick={p.onJumpToLatest}>
                  {t('triage.info.see_new_triage')}
                  <ChevronRightIcon width={12} height={12} />
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    if (req.form) {
      return (
        <div className="tr-row">
          <span className="cc-avatar-team" aria-hidden="true">
            <UsersIcon width={15} height={15} />
          </span>
          <div className="tr-card-col">
            <UiFormCard
              spec={req.form}
              icon="team"
              title={t('triage.ask.form_title', { name: p.teamName, count: req.keys.length })}
              note={hm(req.created_at)}
              readOnly={!req.can_answer || req.status !== 'sent'}
              busy={p.busy}
              onSubmit={req.can_answer ? p.onAnswer : undefined}
              onSkip={req.can_answer ? p.onSkip : undefined}
              footer={
                <span>
                  {t(req.can_answer ? 'triage.info.form_footer' : 'triage.info.form_footer_other')}
                </span>
              }
            />
          </div>
        </div>
      );
    }
  }

  // source_comment 渠道（或无 form 兜底）
  return (
    <div className="tr-row">
      <span className="cc-avatar-team" aria-hidden="true">
        <UsersIcon width={15} height={15} />
      </span>
      <div className="tr-card-col">
        <div className="cc-card cc-uis tr-status-card">
          <div className="cc-uis-hd">
            <span className="cc-uis-ic is-team">
              <UsersIcon width={13} height={13} />
            </span>
            <span className="cc-uis-title">
              {t('triage.info.source_title', { name: p.teamName })}
            </span>
            <span className="cc-uis-note">{hm(req.sent_at ?? req.created_at)}</span>
            {p.sourceUrl ? (
              <a className="cc-uis-link row g4" href={p.sourceUrl} target="_blank" rel="noreferrer">
                {t('triage.info.open_source')}
                <ExternalIcon width={11} height={11} />
              </a>
            ) : null}
          </div>

          {req.status === 'unsupported' ? (
            <div className="cc-uis-miss">
              <span className="f13 w6" style={{ color: 'var(--ink-orange)' }}>
                {t('triage.info.unsupported')}
              </span>
              <div className="cc-uis-chips">
                {req.keys.map((k) => (
                  <span key={k} className="cc-tag cc-tag-o">
                    {t(`triage.ask.name.${k}`)}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <>
              <div className="f12 t3">
                {t(
                  req.status === 'pending_confirm'
                    ? 'triage.info.source_sub_confirm'
                    : 'triage.info.source_sub_sent',
                  { no: p.ticketNo },
                )}
              </div>
              <div className="tr-quote-box">{req.body}</div>
            </>
          )}

          {req.status === 'pending_confirm' ? (
            <div className="row g8">
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri"
                disabled={p.busy || !p.canAssign}
                title={!p.canAssign ? t('triage.disabled.no_assign_perm') : undefined}
                onClick={p.onConfirm}
              >
                {t('triage.info.send_now')}
              </button>
            </div>
          ) : null}

          {req.status === 'failed' ? (
            <div className="row g8">
              <span className="f12 grow" style={{ color: 'var(--ink-red)' }}>
                {req.error_code
                  ? t(`triage.info_request.error.${req.error_code}`)
                  : t('triage.info.send_failed')}
              </span>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={p.busy || !p.canAssign}
                title={!p.canAssign ? t('triage.disabled.no_assign_perm') : undefined}
                onClick={p.onResend}
              >
                {t('triage.info.resend')}
              </button>
            </div>
          ) : null}

          {req.status === 'answered' ? (
            <div className="tr-reply-bar">
              <CheckIcon width={12} height={12} />
              <span className="grow">
                {t('triage.info.replied_retriaged', {
                  who: req.reply_author || t('triage.info.reporter'),
                  at: req.answered_at ? hm(req.answered_at) : '',
                })}
              </span>
              <button type="button" className="cc-uis-link row g4" onClick={p.onJumpToLatest}>
                {t('triage.info.see_new_triage')}
                <ChevronRightIcon width={12} height={12} />
              </button>
            </div>
          ) : null}

          <div className="cc-uis-foot">
            <span>{t('triage.info.source_footer')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function FieldChangeDialog(p: {
  suggestion: TriageSuggestionView;
  projects: ProjectRow[];
  members: { id: string; name: string }[];
  candidates: TicketTriageView['assignee_candidates'];
  labelsCatalog: string[];
  kinds: ItemKinds;
  busy: boolean;
  onClose: () => void;
  onSubmit: (value: string | string[]) => Promise<void>;
}) {
  const t = useT();
  const key = p.suggestion.key;
  const initStr = typeof p.suggestion.value === 'string' ? p.suggestion.value : '';
  const initArr = Array.isArray(p.suggestion.value) ? [...p.suggestion.value] : [];
  const [val, setVal] = useState<string>(initStr);
  const [labels, setLabels] = useState<string[]>(initArr);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  // 停用的、自己不能建的不列
  const kindChoices = p.kinds.list?.items.filter((k) => k.can_create) ?? [];

  const suggestedAssigneeId =
    key === 'assignee' && typeof p.suggestion.value === 'string' ? p.suggestion.value : null;

  const candidateIds = useMemo(() => new Set(p.candidates.map((c) => c.user_id)), [p.candidates]);
  const otherMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return p.members.filter(
      (m) => !candidateIds.has(m.id) && (!q || m.name.toLowerCase().includes(q)),
    );
  }, [p.members, candidateIds, search]);

  const toggleLabel = (l: string) => {
    setLabels((cur) => {
      if (cur.includes(l)) return cur.filter((x) => x !== l);
      if (cur.length >= 3) return cur;
      return [...cur, l];
    });
  };

  const canSubmit = key === 'labels' ? true : val.length > 0;

  return (
    <SmallDialog
      title={t('triage.change.title', { field: t(`triage.field.${key}`) })}
      action={t('triage.change.save')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      disabled={!canSubmit}
      error={error}
      onClose={p.onClose}
      onSubmit={() => {
        setError(null);
        void p.onSubmit(key === 'labels' ? labels : val).catch((e) => setError(errText(e)));
      }}
      body={
        <div className="col g8" style={{ marginTop: 10 }}>
          {key === 'severity' ? (
            <div className="tr-pick-list">
              {SEVERITIES.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`tr-pick-item${val === s ? ' is-on' : ''}`}
                  onClick={() => setVal(s)}
                >
                  <span className="f13 w6 grow">{s}</span>
                  {s === initStr ? (
                    <span className="cc-tag cc-tag-b">{t('triage.change.suggested_tag')}</span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : key === 'kind' ? (
            <div className="tr-pick-list">
              {kindChoices.map(({ kind: k, name }) => (
                <button
                  key={k}
                  type="button"
                  className={`tr-pick-item${val === k ? ' is-on' : ''}`}
                  onClick={() => setVal(k)}
                >
                  <span className="f13 w6 grow">{name}</span>
                  {k === initStr ? (
                    <span className="cc-tag cc-tag-b">{t('triage.change.suggested_tag')}</span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : key === 'project' ? (
            <div className="tr-pick-list">
              {p.projects.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  className={`tr-pick-item${val === pr.id ? ' is-on' : ''}`}
                  onClick={() => setVal(pr.id)}
                >
                  <span className="f13 w6 grow">{pr.name}</span>
                  {pr.id === initStr ? (
                    <span className="cc-tag cc-tag-b">{t('triage.change.suggested_tag')}</span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : key === 'labels' ? (
            <>
              <div className="f12 t3">{t('triage.change.labels_hint')}</div>
              <div className="tr-pick-chips">
                {p.labelsCatalog.map((l) => {
                  const on = labels.includes(l);
                  return (
                    <button
                      key={l}
                      type="button"
                      className={`wb-chip${on ? ' is-on' : ''}`}
                      onClick={() => toggleLabel(l)}
                    >
                      {l}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              {p.candidates.length ? (
                <div className="tr-pick-list">
                  {p.candidates.map((c) => (
                    <button
                      key={c.user_id}
                      type="button"
                      className={`tr-pick-item${val === c.user_id ? ' is-on' : ''}`}
                      onClick={() => setVal(c.user_id)}
                    >
                      <div className="col g2 grow" style={{ minWidth: 0 }}>
                        <div className="row g6">
                          <span className="f13 w6">{c.name}</span>
                          {c.user_id === suggestedAssigneeId ? (
                            <span className="cc-tag cc-tag-b">
                              {t('triage.change.suggested_tag')}
                            </span>
                          ) : null}
                        </div>
                        <span className="f12 t3">
                          {t(`triage.candidate.reason.${c.reason_code}`)} ·{' '}
                          {t('triage.candidate.open_tickets', { n: c.open_tickets })}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              ) : null}
              <input
                className="cc-input"
                type="text"
                placeholder={t('triage.change.search_members')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {otherMembers.length ? (
                <div className="tr-pick-list" style={{ maxHeight: 150 }}>
                  {otherMembers.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      className={`tr-pick-item${val === m.id ? ' is-on' : ''}`}
                      onClick={() => setVal(m.id)}
                    >
                      <span className="f13 w6 grow">{m.name}</span>
                      {m.id === suggestedAssigneeId ? (
                        <span className="cc-tag cc-tag-b">{t('triage.change.suggested_tag')}</span>
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      }
    />
  );
}

function RetriageDialog(p: {
  hourlyRemaining: number;
  hourlyLimit: number;
  busy: boolean;
  onClose: () => void;
  onSubmit: (note: string) => Promise<void>;
}) {
  const t = useT();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <SmallDialog
      title={t('triage.retriage.title')}
      action={t('triage.action.retriage')}
      cancel={t('ob.cancel')}
      busy={p.busy}
      error={error}
      onClose={p.onClose}
      onSubmit={() => {
        setError(null);
        void p.onSubmit(note.trim()).catch((e) => setError(errText(e)));
      }}
      body={
        <div className="col g10" style={{ marginTop: 10 }}>
          <div className="f12 t2" style={{ lineHeight: 1.6 }}>
            {t('triage.retriage.hint')}
          </div>
          <textarea
            className="wb-input st-area"
            rows={3}
            maxLength={TRIAGE_NOTE_MAX}
            placeholder={t('triage.retriage.note_ph')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="row g8 f12 t3">
            <span className="grow">
              {t('triage.retriage.quota', {
                left: p.hourlyRemaining,
                limit: p.hourlyLimit,
              })}
            </span>
            <span>
              {note.length}/{TRIAGE_NOTE_MAX}
            </span>
          </div>
        </div>
      }
    />
  );
}

/** 改完问一句「以后都这样」：那句话能改字，点了才记住 */
function AlwaysCard(p: {
  text: string;
  /** 要等谁点头，空的是自己就能定 */
  deciders: string[];
  onClose: () => void;
  onYes: (text: string) => Promise<void>;
}) {
  const t = useT();
  const [text, setText] = useState(p.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card tr-always">
      <div className="row g8">
        <span className="tr-always-ic">
          <BookIcon width={13} height={13} />
        </span>
        <span className="f14 w7 grow">{t('triage.always.title')}</span>
      </div>
      <textarea
        className="cc-textarea"
        rows={1}
        maxLength={LESSON_TEXT_MAX}
        placeholder={t('triage.always.ph')}
        aria-label={t('triage.always.title')}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {p.deciders.length ? (
        <div className="f12 w6 tr-always-wait">
          {t('triage.always.wait', { who: namesOf(p.deciders, t) })}
        </div>
      ) : null}
      {error ? <div className="ob-err">{error}</div> : null}
      <div className="row g8 tr-always-foot">
        <span className="f12 t3 grow">{t('triage.always.hint')}</span>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={busy}
          onClick={p.onClose}
        >
          {t('triage.always.no')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={busy || !text.trim()}
          onClick={() => {
            setBusy(true);
            setError(null);
            void p
              .onYes(text.trim())
              .catch((e) => setError(errText(e)))
              .finally(() => setBusy(false));
          }}
        >
          {t('triage.always.yes')}
        </button>
      </div>
    </div>
  );
}
