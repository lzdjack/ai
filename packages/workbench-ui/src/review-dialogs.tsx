// Dialogs over the workbench (01 §3.4, §10.15; designs PC-打回原因, PC-手动新建工单): send a round
// back with the reason the bot will read, and create a manual ticket that goes to the bot at once.
import type {
  ProjectFixer,
  RestartChoices,
  RestartOption,
  TicketKind,
} from '@cloudcraft/core-protocol';
import {
  Avatar,
  BellIcon,
  BotIcon,
  CheckBoldIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PlusIcon,
  ScrollArea,
  UndoIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  Checkbox,
  FailedChecks,
  FileMark,
  positionOf,
  type CodeLocation,
} from './review-parts.tsx';
import { TicketFilesField, useTicketFiles, type UploadFile } from './ticket-files.tsx';
import type { FailedCheckVM } from './types.ts';

const errText = (e: unknown) => (e as { message?: string }).message ?? String(e);

export function Dialog(p: {
  width: number;
  icon: ReactNode;
  iconClass: string;
  title: string;
  sub: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
}) {
  const t = useT();
  // on the page body: opened from a panel with a backdrop filter (the ticket rail), it would be laid out
  // inside that panel and clipped by it
  return createPortal(
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: p.width }}>
        <div className="row g10">
          <span className={`wb-icbox ${p.iconClass}`}>{p.icon}</span>
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f18 w7">{p.title}</span>
            <span className="f12 t3" style={{ marginTop: 2 }}>
              {p.sub}
            </span>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon width={15} height={15} />
          </button>
        </div>
        {p.children}
        <div className="row g10 wb-dlg-ft">{p.footer}</div>
      </div>
    </>,
    document.body,
  );
}

export const REJECT_CHIPS = [
  'still_broken',
  'regression',
  'insufficient_verification',
  'approach_rejected',
] as const;

export interface RejectDraft {
  comment: string;
  category?: (typeof REJECT_CHIPS)[number] | undefined;
  restart_from?: string;
}

/** What is still wrong, in the reviewer's words, and the quick reasons under it. */
export function ReasonField(p: {
  comment: string;
  category: RejectDraft['category'];
  rows?: number;
  onComment: (v: string) => void;
  onCategory: (v: RejectDraft['category']) => void;
}) {
  const t = useT();
  return (
    <>
      <textarea
        className="wb-field"
        rows={p.rows ?? 4}
        autoFocus
        value={p.comment}
        maxLength={5000}
        onChange={(e) => p.onComment(e.target.value)}
        placeholder={t('wb.reject.placeholder')}
      />
      <div className="row g6 wrap" style={{ marginTop: 7 }}>
        <span className="f12 t3">{t('wb.reject.common')}</span>
        {REJECT_CHIPS.map((c) => (
          <button
            key={c}
            type="button"
            className={`wb-chip${p.category === c ? ' is-on' : ''}`}
            onClick={() => {
              p.onCategory(p.category === c ? undefined : c);
              if (!p.comment.trim()) p.onComment(t(`wb.reject.cat.${c}`));
            }}
          >
            {t(`wb.reject.cat.${c}`)}
          </button>
        ))}
      </div>
    </>
  );
}

export function RejectDialog(p: {
  /** default 打回第 N 轮; an MR or a retest sent back says so */
  title?: string;
  ticketNo: string;
  round: number;
  /** null: the round has no code change (提供新线索重查) */
  sha: string | null;
  /** the "all nodes" dropdown: where the ticket starts again; absent → the template's default */
  restart?: RestartChoices | null;
  /** what was written before, e.g. while another line was being picked */
  draft?: RejectDraft | null;
  /** the code position that goes along, picked in the code tab */
  location?: CodeLocation | null;
  onLocationRemove?: () => void;
  /** back to the code tab for another line; the dialog opens again with the draft */
  onLocationChange?: (draft: RejectDraft) => void;
  onClose: () => void;
  onSubmit: (v: {
    comment: string;
    category?: (typeof REJECT_CHIPS)[number];
    restart_from?: string;
  }) => Promise<void>;
}) {
  const t = useT();
  const [comment, setComment] = useState(p.draft?.comment ?? '');
  const [from, setFrom] = useState<string | null>(
    p.draft?.restart_from ?? p.restart?.default ?? null,
  );
  const nodes = p.restart?.nodes ?? [];
  const picked = nodes.find((n) => n.key === from);
  const [category, setCategory] = useState<(typeof REJECT_CHIPS)[number] | undefined>(
    p.draft?.category,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit({
        comment: comment.trim(),
        ...(category ? { category } : {}),
        ...(from ? { restart_from: from } : {}),
      });
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      width={600}
      icon={<UndoIcon width={16} height={16} />}
      iconClass="is-red"
      title={p.title ?? t('wb.reject.title', { round: p.round })}
      sub={
        <>
          {p.ticketNo} ·{' '}
          {p.sha === null ? (
            t('wb.diagnosis.tag')
          ) : (
            <>
              {t('wb.review.target')} <span className="mono">{p.sha}</span>
            </>
          )}{' '}
          · {t('wb.reject.to_bot')}
        </>
      }
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {picked
              ? t(
                  picked.phase === 'delivery'
                    ? 'wb.reject.summary_rerun'
                    : 'wb.reject.summary_from',
                  {
                    node: `${nodes.indexOf(picked) + 1} · ${picked.title}`,
                    round: p.round + 1,
                  },
                )
              : t(p.sha === null ? 'wb.reject.summary_no_code' : 'wb.reject.summary', {
                  round: p.round + 1,
                })}
            {p.location ? t('rv.reject.with_location') : null}
          </span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-danger-solid"
            style={{ padding: '0 18px' }}
            disabled={!comment.trim() || busy}
            onClick={submit}
          >
            <UndoIcon width={14} height={14} />
            {t('wb.reject.submit')}
          </button>
        </>
      }
    >
      <div className="wb-flabel" style={{ marginTop: 14 }}>
        {t('wb.reject.reason')}
      </div>
      <ReasonField
        comment={comment}
        category={category}
        onComment={setComment}
        onCategory={setCategory}
      />
      {p.location ? (
        <>
          <div className="wb-flabel" style={{ marginTop: 12 }}>
            {t('rv.reject.location')}
          </div>
          <div className="row g10 rv-loc">
            <FileMark status={p.location.status ?? 'M'} />
            <span className="mono f12 w6" title={`${p.location.repo}/${p.location.path}`}>
              {positionOf(p.location)}
            </span>
            <span className="mono f12 t2 grow ell">{p.location.text}</span>
            {p.onLocationChange ? (
              <button
                type="button"
                className="f12 wb-link rv-plain"
                style={{ flex: 'none' }}
                onClick={() =>
                  p.onLocationChange!({
                    comment,
                    ...(category ? { category } : {}),
                    ...(from ? { restart_from: from } : {}),
                  })
                }
              >
                {t('rv.reject.other_line')}
              </button>
            ) : null}
            <button
              type="button"
              className="t3 rv-plain"
              style={{ flex: 'none', display: 'flex' }}
              aria-label={t('rv.detach')}
              onClick={p.onLocationRemove}
            >
              <CloseIcon width={14} height={14} />
            </button>
          </div>
        </>
      ) : null}
      {nodes.length ? (
        <RestartPicker
          nodes={nodes}
          value={from}
          recommended={p.restart?.default ?? null}
          onChange={setFrom}
        />
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}

/**
 * 审核通过 with checks that did not hold (06 §5.7, design PC-审核通过-检查没过): the template lets the
 * change through, the reviewer ticks that they know. A delivery whose checks all held never asks.
 */
export function ApproveDialog(p: {
  ticketNo: string;
  round: number;
  sha: string;
  files: number;
  passed: string[];
  failed: FailedCheckVM[];
  onLog: () => void;
  onSendBack: () => void;
  onClose: () => void;
  onSubmit: () => Promise<void>;
}) {
  const t = useT();
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  const n = p.failed.length;
  return (
    <Dialog
      width={580}
      icon={<CheckBoldIcon width={16} height={16} />}
      iconClass="is-blue"
      title={t('wb.approve.title', { round: p.round })}
      sub={
        <>
          {p.ticketNo} · {t('wb.review.target')} <span className="mono">{p.sha}</span> ·{' '}
          {t('wb.approve.files', { n: p.files })}
        </>
      }
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">{t('wb.approve.next')}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className={`cc-btn cc-btn-md ${ack ? 'cc-btn-pri' : 'wb-btn-wait'}`}
            disabled={!ack || busy}
            onClick={submit}
          >
            <CheckBoldIcon width={15} height={15} />
            {t('wb.review.approve', { sha: p.sha })}
          </button>
        </>
      }
    >
      {p.passed.length ? (
        <>
          <div className="wb-flabel" style={{ marginTop: 18 }}>
            {t('wb.approve.verified', { n: p.passed.length })}
          </div>
          <div className="col g6 wb-held">
            {p.passed.map((x) => (
              <div key={x} className="row g8 f13">
                <span className="ck">
                  <CheckIcon />
                </span>
                <span className="t2">{x}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}
      <div className="wb-flabel" style={{ marginTop: 16, color: 'var(--ink-orange)' }}>
        {t('wb.approve.failed', { n })}
      </div>
      <FailedChecks failed={p.failed} onLog={p.onLog} onSendBack={p.onSendBack} />
      <div className="wb-flabel" style={{ marginTop: 16 }}>
        {t('wb.approve.to_tester')}
      </div>
      <div className="row g10 wb-to-tester">
        <BellIcon width={15} height={15} style={{ color: 'var(--text-3)', flex: 'none' }} />
        <div className="col grow" style={{ minWidth: 0, gap: 3 }}>
          <span className="f12 t3">{t('wb.approve.notice')}</span>
          <span className="f13">
            <span className="wb-tag is-orange" style={{ marginRight: 6 }}>
              {t('wb.approve.focus')}
            </span>
            {t('wb.approve.known', {
              items: [...new Set(p.failed.map((x) => x.label))].join(t('ob.list_sep')),
            })}
          </span>
        </div>
      </div>
      <div className="row g8" style={{ marginTop: 16 }}>
        <div className="grow wb-accept">
          <Checkbox on={ack} onChange={setAck} label={t('wb.approve.ack', { n })} />
        </div>
        <span className="f12 t3">{t('wb.approve.ack_required')}</span>
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}

/** What each step is, as the dropdown tags it (01 PC-打回原因). */
const stepTag = (n: RestartOption) =>
  n.phase === 'delivery' || n.node_kind === 'human_gate'
    ? 'wb.reject.tag.delivery'
    : n.node_kind === 'ai_agent'
      ? 'wb.reject.tag.ai'
      : n.node_kind === 'deterministic_verify'
        ? 'wb.reject.tag.gate'
        : null;

/** Every step of the template, 1 → N; the ones that cannot be picked here are greyed out. */
function RestartPicker(p: RestartSelectProps) {
  const t = useT();
  return (
    <>
      <div className="row g6" style={{ marginTop: 16 }}>
        <span className="wb-flabel" style={{ margin: 0 }}>
          {t('wb.reject.restart')}
        </span>
        <span className="grow" />
        <span className="f11 t3">{t('wb.reject.restart_all')}</span>
      </div>
      <div style={{ marginTop: 7 }}>
        <RestartSelect {...p} />
      </div>
    </>
  );
}

interface RestartSelectProps {
  nodes: RestartOption[];
  value: string | null;
  recommended: string | null;
  label?: string;
  onChange: (key: string) => void;
}

export function RestartSelect(p: RestartSelectProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const label = (n: RestartOption) => `${p.nodes.indexOf(n) + 1} · ${n.title}`;
  const cur = p.nodes.find((n) => n.key === p.value);
  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className={`cc-select cc-select-sm${open ? ' is-open' : ''}`}
        style={{ width: '100%' }}
        aria-expanded={open}
        aria-label={p.label}
        onClick={() => setOpen(!open)}
      >
        <span className="cc-sel-val">{cur ? label(cur) : ''}</span>
        {cur && cur.key === p.recommended ? (
          <span className="cc-tag cc-tag-b">{t('wb.reject.default')}</span>
        ) : null}
        <span className="cc-sel-sp" />
        <span className="cc-sel-caret">
          <ChevronDownIcon width={12} height={12} />
        </span>
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div className="cc-menu ik-pop" role="listbox" style={{ left: 0, right: 0 }}>
            {p.nodes.map((n) => {
              const tag = n.key === p.recommended ? 'wb.reject.recommended' : stepTag(n);
              return (
                <button
                  key={n.key}
                  type="button"
                  role="option"
                  aria-selected={n.key === p.value}
                  disabled={!n.selectable}
                  aria-disabled={!n.selectable}
                  className={`cc-menu-item${n.key === p.value ? ' is-selected' : ''}`}
                  onClick={() => {
                    p.onChange(n.key);
                    setOpen(false);
                  }}
                >
                  <span className="cc-mi-ck">
                    {n.key === p.value ? <CheckIcon width={11} height={11} /> : null}
                  </span>
                  <span className="grow ell">{label(n)}</span>
                  {tag ? (
                    <span className={`cc-tag ${n.key === p.recommended ? 'cc-tag-b' : 'cc-tag-n'}`}>
                      {t(tag)}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}

export interface NewTicketProject {
  id: string;
  name: string;
  /** has a writable repository, so a bot can work on it */
  ready: boolean;
  /** every environment registered for it, in its own order */
  envs: { code: string; name: string; url: string; tier: string }[];
  /** its Bot runs on a model that may see pictures; read again when the dialog opens */
  seesPictures: () => Promise<boolean>;
}

const bareUrl = (url: string) => url.replace(/^https?:\/\//, '');

const EnvDot = ({ tier }: { tier: string | undefined }) => (
  <span
    className="dot"
    style={{
      width: 7,
      height: 7,
      flex: 'none',
      background: !tier
        ? 'var(--text-3)'
        : tier === 'production'
          ? 'var(--orange)'
          : 'var(--green)',
    }}
  />
);

const PRIORITIES = ['P1', 'P2', 'P3'] as const;
const KINDS: readonly TicketKind[] = ['bug', 'requirement'];

export function NewTicketDialog(p: {
  projects: NewTicketProject[];
  me: string;
  meId?: string;
  loadFixers?: (projectId: string) => Promise<ProjectFixer[]>;
  onClose: () => void;
  onSubmit: (v: {
    project_id: string;
    title: string;
    body: string;
    priority: (typeof PRIORITIES)[number];
    kind: TicketKind;
    assignee_user_id?: string;
    repro_env_code?: string;
    repro_without_env?: boolean;
    attachment_ids?: string[];
  }) => Promise<void>;
  onUpload: UploadFile;
}) {
  const t = useT();
  const files = useTicketFiles(p.onUpload);
  // undefined: not chosen, the project's first test environment; null: none
  const [envCode, setEnvCode] = useState<string | null | undefined>(undefined);
  const [envOpen, setEnvOpen] = useState(false);
  const [project, setProject] = useState(p.projects.find((x) => x.ready)?.id ?? '');
  const [kind, setKind] = useState<TicketKind>('bug');
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>('P2');
  const [fixers, setFixers] = useState<ProjectFixer[]>([]);
  const [fixerId, setFixerId] = useState<string>(p.meId ?? '');
  const [fixerOpen, setFixerOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = p.projects.find((x) => x.id === project);
  const envs = chosen?.envs ?? [];
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    setSeen(false);
    let live = true;
    void chosen?.seesPictures().then(
      (v) => live && setSeen(v),
      () => {},
    );
    return () => void (live = false);
  }, [chosen]);
  const env =
    envCode === null
      ? null
      : (envs.find((e) => e.code === envCode) ?? envs.find((e) => e.tier === 'test_gate') ?? null);
  const { loadFixers, meId } = p;
  useEffect(() => {
    setFixerOpen(false);
    setEnvCode(undefined);
    if (!project || !loadFixers) {
      setFixers([]);
      setFixerId(meId ?? '');
      return;
    }
    let alive = true;
    void loadFixers(project)
      .then((list) => {
        if (!alive) return;
        setFixers(list);
        setFixerId((prev) => {
          if (prev && list.some((x) => x.user_id === prev)) return prev;
          if (meId && list.some((x) => x.user_id === meId)) return meId;
          return list[0]?.user_id ?? meId ?? '';
        });
      })
      .catch(() => {
        if (alive) setFixers([]);
      });
    return () => {
      alive = false;
    };
  }, [project, loadFixers, meId]);
  const pickedFixer = fixers.find((x) => x.user_id === fixerId) ?? null;
  const fixerLabel = pickedFixer
    ? pickedFixer.user_id === meId
      ? t('wb.new.me', { name: pickedFixer.name })
      : pickedFixer.name
    : t('wb.new.me', { name: p.me });
  const fixerName = pickedFixer?.name ?? p.me;
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const ids = await files.sendAll(project);
      if (!ids) return setBusy(false);
      await p.onSubmit({
        project_id: project,
        title: title.trim(),
        body: body.trim(),
        priority,
        kind,
        ...(fixerId ? { assignee_user_id: fixerId } : {}),
        ...(env ? { repro_env_code: env.code } : envs.length ? { repro_without_env: true } : {}),
        ...(ids.length ? { attachment_ids: ids } : {}),
      });
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      width={650}
      icon={<PlusIcon width={18} height={18} />}
      iconClass="is-blue"
      title={t('wb.new.title')}
      sub={t('wb.new.sub')}
      onClose={p.onClose}
      footer={
        <>
          {files.failed ? (
            <span className="f12 grow wb-file-refused">
              {t('wb.new.files_bad', { n: files.failed })}
            </span>
          ) : (
            <span className="f12 t3 grow">{t('wb.new.note')}</span>
          )}
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            style={{ padding: '0 20px' }}
            disabled={
              !project ||
              !title.trim() ||
              !(body.trim() || files.files.length) ||
              busy ||
              files.busy ||
              files.failed > 0
            }
            onClick={submit}
          >
            <BotIcon width={14} height={14} />
            {t('wb.new.submit')}
          </button>
        </>
      }
    >
      <ScrollArea className="wb-new-scroll" viewportClassName="wb-new-view">
        <div
          className="col g12"
          onPaste={(e) => {
            if (busy || !e.clipboardData.files.length) return;
            e.preventDefault();
            files.add(e.clipboardData.files);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (!busy) files.add(e.dataTransfer.files);
          }}
        >
          <div className="row g14" style={{ alignItems: 'flex-start' }}>
            <div className="col g6 grow">
              <span className="f12 w6 t2">{t('wb.new.project')}</span>
              <div className="row g6 wrap">
                {p.projects.map((x) => (
                  <button
                    key={x.id}
                    type="button"
                    disabled={!x.ready}
                    className={`pill ${x.id === project ? 'p-blue wb-pill-on' : 'p-gray'} wb-pillbtn`}
                    onClick={() => setProject(x.id)}
                  >
                    {t(x.ready ? 'wb.new.project_ready' : 'wb.new.project_no_repo', {
                      name: x.name,
                    })}
                  </button>
                ))}
              </div>
            </div>
            <div className="col g6">
              <span className="f12 w6 t2">{t('wb.new.priority')}</span>
              <div className="row g6">
                {PRIORITIES.map((x) => (
                  <button
                    key={x}
                    type="button"
                    className={`pill ${x === priority ? 'p-red wb-pill-on is-red' : 'p-gray'} wb-pillbtn`}
                    onClick={() => setPriority(x)}
                  >
                    {t(`wb.new.priority.${x}`)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="col g6">
            <span className="f12 w6 t2">{t('ticket.create.kind')}</span>
            <div className="row g6 wrap">
              {KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`pill ${k === kind ? 'p-blue wb-pill-on' : 'p-gray'} wb-pillbtn`}
                  onClick={() => setKind(k)}
                >
                  {t(`ticket.create.kind.${k}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="row g14">
            <div className="col g6 grow" style={{ minWidth: 0 }}>
              <span className="f12 w6 t2">{t('wb.new.env')}</span>
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className={`cc-select cc-select-sm wb-fixer-sel${envOpen ? ' is-open' : ''}`}
                  style={{ width: '100%', height: 36 }}
                  aria-expanded={envOpen}
                  aria-label={t('wb.new.env')}
                  disabled={!envs.length}
                  onClick={() => setEnvOpen((o) => !o)}
                >
                  <EnvDot tier={env?.tier} />
                  <span className="cc-sel-val ell">
                    {env?.name ?? t(envs.length ? 'wb.new.env_off' : 'wb.new.env_none')}
                  </span>
                  {env ? <span className="mono f11 t3 ell">{bareUrl(env.url)}</span> : null}
                  <span className="cc-sel-sp" />
                  <span className="cc-sel-caret">
                    <ChevronDownIcon width={12} height={12} />
                  </span>
                </button>
                {envOpen ? (
                  <>
                    <div className="ik-popscrim" onClick={() => setEnvOpen(false)} />
                    <div className="cc-menu ik-pop" role="listbox" style={{ left: 0, right: 0 }}>
                      {[...envs, null].map((e) => {
                        const sel = (e?.code ?? null) === (env?.code ?? null);
                        return (
                          <button
                            key={e?.code ?? ''}
                            type="button"
                            role="option"
                            aria-selected={sel}
                            className={`cc-menu-item${sel ? ' is-selected' : ''}${e ? '' : ' wb-env-off'}`}
                            onClick={() => {
                              setEnvCode(e?.code ?? null);
                              setEnvOpen(false);
                            }}
                          >
                            <EnvDot tier={e?.tier} />
                            <span style={{ flex: 'none' }}>{e?.name ?? t('wb.new.env_off')}</span>
                            <span className={`f11 t3 grow ell${e ? ' mono' : ''}`}>
                              {e ? bareUrl(e.url) : t('wb.new.env_off_hint')}
                            </span>
                            {e?.tier === 'production' ? (
                              <span className="cc-tag cc-tag-o" style={{ flex: 'none' }}>
                                {t('wb.new.env_readonly')}
                              </span>
                            ) : null}
                            <span className="cc-mi-ck">
                              {sel ? <CheckIcon width={11} height={11} /> : null}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
            <div className="col g6" style={{ width: 256, flex: 'none' }}>
              <span className="f12 w6 t2">{t('ticket.create.assignee_label')}</span>
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className={`cc-select cc-select-sm wb-fixer-sel${fixerOpen ? ' is-open' : ''}`}
                  style={{ width: '100%', height: 36 }}
                  aria-expanded={fixerOpen}
                  aria-label={t('ticket.create.assignee_label')}
                  disabled={!fixers.length}
                  onClick={() => setFixerOpen((o) => !o)}
                >
                  <Avatar name={fixerName} label={fixerName.slice(0, 1)} size={20} />
                  <span className="cc-sel-val ell">{fixerLabel}</span>
                  {pickedFixer ? (
                    <span className="f11 t3" style={{ flex: 'none' }}>
                      {t('ticket.create.open_count', { n: pickedFixer.open_count })}
                    </span>
                  ) : null}
                  <span className="cc-sel-sp" />
                  <span className="cc-sel-caret">
                    <ChevronDownIcon width={12} height={12} />
                  </span>
                </button>
                {fixerOpen && fixers.length ? (
                  <>
                    <div className="ik-popscrim" onClick={() => setFixerOpen(false)} />
                    <div className="cc-menu ik-pop" role="listbox" style={{ left: 0, right: 0 }}>
                      {fixers.map((f) => {
                        const sel = f.user_id === fixerId;
                        const lbl = f.user_id === meId ? t('wb.new.me', { name: f.name }) : f.name;
                        return (
                          <button
                            key={f.user_id}
                            type="button"
                            role="option"
                            aria-selected={sel}
                            className={`cc-menu-item${sel ? ' is-selected' : ''}`}
                            onClick={() => {
                              setFixerId(f.user_id);
                              setFixerOpen(false);
                            }}
                          >
                            <span className="cc-mi-ck">
                              {sel ? <CheckIcon width={11} height={11} /> : null}
                            </span>
                            <Avatar name={f.name} label={f.name.slice(0, 1)} size={20} />
                            <span className="grow ell">{lbl}</span>
                            <span className="f11 t3" style={{ flex: 'none' }}>
                              {t('ticket.create.open_count', { n: f.open_count })}
                            </span>
                          </button>
                        );
                      })}
                      <div className="wb-fixer-hint f11 t3">{t('ticket.create.fixers_hint')}</div>
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          </div>
          <div className="col g6">
            <span className="f12 w6 t2">{t('wb.new.ticket_title')}</span>
            <input
              className="wb-input"
              autoFocus
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
          <div className="col g6">
            <div className="row">
              <span className="f12 w6 t2 grow">{t('wb.new.steps')}</span>
              <span className="f11 t3">{t('wb.new.steps_hint')}</span>
            </div>
            <textarea
              className="wb-field is-well"
              rows={4}
              maxLength={20000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={t('wb.new.steps_placeholder')}
            />
          </div>
          <TicketFilesField state={files} projectId={project} seen={seen} busy={busy} />
        </div>
      </ScrollArea>
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}
