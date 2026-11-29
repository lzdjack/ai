// Dialogs over the workbench (01 §3.4, §10.15; designs PC-打回原因, PC-手动新建工单): send a round
// back with the reason the bot will read, and create a manual ticket that goes to the bot at once.
import type { RestartChoices, RestartOption } from '@cloudcraft/core-protocol';
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  PlusIcon,
  UndoIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { FileMark, positionOf, type CodeLocation } from './review-parts.tsx';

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
  return (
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
    </>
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
  category?: (typeof REJECT_CHIPS)[number];
  restart_from?: string;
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
      <textarea
        className="wb-field"
        rows={4}
        autoFocus
        value={comment}
        maxLength={5000}
        onChange={(e) => setComment(e.target.value)}
        placeholder={t('wb.reject.placeholder')}
      />
      <div className="row g6 wrap" style={{ marginTop: 7 }}>
        <span className="f12 t3">{t('wb.reject.common')}</span>
        {REJECT_CHIPS.map((c) => (
          <button
            key={c}
            type="button"
            className={`wb-chip${category === c ? ' is-on' : ''}`}
            onClick={() => {
              setCategory(category === c ? undefined : c);
              if (!comment.trim()) setComment(t(`wb.reject.cat.${c}`));
            }}
          >
            {t(`wb.reject.cat.${c}`)}
          </button>
        ))}
      </div>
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
  env?: { name: string; url: string } | null;
}

const PRIORITIES = ['P1', 'P2', 'P3'] as const;

export function NewTicketDialog(p: {
  projects: NewTicketProject[];
  me: string;
  onClose: () => void;
  onSubmit: (v: {
    project_id: string;
    title: string;
    body: string;
    priority: (typeof PRIORITIES)[number];
  }) => Promise<void>;
}) {
  const t = useT();
  const [project, setProject] = useState(p.projects.find((x) => x.ready)?.id ?? '');
  const [priority, setPriority] = useState<(typeof PRIORITIES)[number]>('P2');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = p.projects.find((x) => x.id === project);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit({ project_id: project, title: title.trim(), body: body.trim(), priority });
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
          <span className="f12 t3 grow">{t('wb.new.note')}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            style={{ padding: '0 20px' }}
            disabled={!project || !title.trim() || busy}
            onClick={submit}
          >
            <BotIcon width={14} height={14} />
            {t('wb.new.submit')}
          </button>
        </>
      }
    >
      <div className="col g12" style={{ marginTop: 16 }}>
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
                  {t(x.ready ? 'wb.new.project_ready' : 'wb.new.project_no_repo', { name: x.name })}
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
        <div className="row g14">
          <div className="col g6 grow" style={{ minWidth: 0 }}>
            <span className="f12 w6 t2">{t('wb.new.env')}</span>
            <div className="row g8 wb-sel">
              <span
                className="dot"
                style={{
                  width: 7,
                  height: 7,
                  background: cur?.env ? 'var(--green)' : 'var(--text-3)',
                }}
              />
              <span className="f13 w6">{cur?.env?.name ?? t('wb.new.env_none')}</span>
              <span className="mono f11 t3 grow ell">
                {cur?.env?.url.replace(/^https?:\/\//, '') ?? ''}
              </span>
              <ChevronDownIcon style={{ color: 'var(--text-3)' }} />
            </div>
          </div>
          <div className="col g6" style={{ width: 220, flex: 'none' }}>
            <span className="f12 w6 t2">{t('wb.new.assignee')}</span>
            <div className="row g8 wb-sel">
              <span className="f13 w6 grow ell">{t('wb.new.me', { name: p.me })}</span>
              <ChevronDownIcon style={{ color: 'var(--text-3)' }} />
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
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}
