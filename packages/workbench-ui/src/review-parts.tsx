// What the code, evidence and log tabs share (designs PC-代码改动, PC-证据, PC-执行日志报错): reading
// the round's uploaded files, the round to look at, the review row, and a drawn line of code.
import type { ReviewRequest, RoundRecord, SetReviewMark } from '@cloudcraft/core-protocol';
import {
  Button,
  CheckBoldIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  LockIcon,
  UndoIcon,
  WarnIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState, type ReactNode } from 'react';
import { codeTokens, type DiffLine } from './diff-map.ts';
import type { FailedCheckVM } from './types.ts';

export interface ReviewCalls {
  round: (ticketId: string, no: number) => Promise<RoundRecord>;
  mark: (ticketId: string, no: number, body: SetReviewMark) => Promise<unknown>;
  /** an uploaded JSON file (diff snapshot, step log) */
  json: <T>(evidenceId: string) => Promise<T>;
  /** a screenshot as an object URL */
  image: (evidenceId: string) => Promise<string>;
}

/** A code position to send along when the round is sent back. */
export type CodeLocation = NonNullable<ReviewRequest['location']> & { status?: 'A' | 'M' | 'D' };

export type Loaded<T> = T | 'loading' | 'failed';

/** Uploaded files by evidence id; they never change, so each is read once. */
export function useFiles<T>(
  ids: (string | null)[],
  read: (id: string) => Promise<T>,
): Record<string, Loaded<T>> {
  const [got, setGot] = useState<Record<string, Loaded<T>>>({});
  const want = [...new Set(ids.filter((x): x is string => !!x))].join(' ');
  useEffect(() => {
    let live = true;
    for (const id of want ? want.split(' ') : []) {
      setGot((m) => (m[id] === undefined || m[id] === 'failed' ? { ...m, [id]: 'loading' } : m));
      read(id).then(
        (v) => live && setGot((m) => ({ ...m, [id]: v })),
        () => live && setGot((m) => ({ ...m, [id]: 'failed' })),
      );
    }
    return () => {
      live = false;
    };
  }, [want, read]);
  return got;
}

export function FileMark({ status, size }: { status: 'A' | 'M' | 'D'; size?: number }) {
  return (
    <span
      className={`rv-st is-${status.toLowerCase()}`}
      style={size ? { width: size, height: size, borderRadius: 6, fontSize: 11 } : undefined}
    >
      {status}
    </span>
  );
}

export function Checkbox(p: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <span
      role="checkbox"
      aria-checked={p.on}
      tabIndex={0}
      className="row g6 rv-check"
      onClick={() => p.onChange(!p.on)}
      onKeyDown={(e) => {
        if (e.key !== ' ' && e.key !== 'Enter') return;
        e.preventDefault();
        p.onChange(!p.on);
      }}
    >
      <span className={`cc-checkbox${p.on ? ' is-checked' : ''}`}>
        {p.on ? <CheckIcon width={12} height={12} /> : null}
      </span>
      <span className="f12 t2">{p.label}</span>
    </span>
  );
}

/** 第 N 轮; a menu when the ticket has more than one to look at. */
export function RoundPick(p: { rounds: number[]; value: number; onChange: (no: number) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (p.rounds.length < 2)
    return <span className="f13 w7 rv-round">{t('rv.round', { n: p.value })}</span>;
  return (
    <span className="rv-round" style={{ position: 'relative' }}>
      <button
        type="button"
        className={`cc-select cc-select-sm${open ? ' is-open' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className="cc-sel-val">{t('rv.round', { n: p.value })}</span>
        <span className="cc-sel-caret">
          <ChevronDownIcon width={12} height={12} />
        </span>
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div className="cc-menu ik-pop rv-menu" role="listbox">
            {[...p.rounds].reverse().map((n) => (
              <button
                key={n}
                type="button"
                role="option"
                aria-selected={n === p.value}
                className={`cc-menu-item${n === p.value ? ' is-selected' : ''}`}
                onClick={() => {
                  p.onChange(n);
                  setOpen(false);
                }}
              >
                <span className="cc-mi-ck">
                  {n === p.value ? <CheckIcon width={11} height={11} /> : null}
                </span>
                <span className="grow">{t('rv.round', { n })}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
}

/** The review row under the code and evidence tabs, for who reviews this round. */
export function ReviewBar(p: {
  sha: string;
  round: number;
  attached: CodeLocation | null;
  onDetach: () => void;
  busy?: boolean;
  acceptanceBlocked?: boolean;
  reviewError?: string | null;
  onDismissReviewError?: () => void;
  onApprove: () => void;
  onReject: () => void;
  /** 独立复核's doubts nobody has handled yet: said, never in the way */
  openDoubts?: number;
}) {
  const t = useT();
  return (
    <div className="col g6 rv-bar-wrap">
      <div className="row g10 rv-bar">
        {p.acceptanceBlocked ? (
          <span className="row g6 f12 w6 wb-review-lock">
            <LockIcon width={13} height={13} />
            <span>{t('ticket.acceptance.lock_hint')}</span>
          </span>
        ) : (
          <span className="f12 t3">
            {t('wb.review.target')}{' '}
            <span className="mono" style={{ color: 'var(--text)' }}>
              {p.sha}
            </span>{' '}
            · {t('rv.round', { n: p.round })}
            {p.openDoubts ? t('wb.second.open_note', { n: p.openDoubts }) : null}
          </span>
        )}
        {p.attached ? (
          <span className="cc-pill rv-attached" title={p.attached.path}>
            {t('rv.attached', { at: positionOf(p.attached) })}
            <button type="button" className="wb-link rv-plain" onClick={p.onDetach}>
              {t('rv.detach')}
            </button>
          </span>
        ) : null}
        <span className="grow" />
        <Button variant="red" size="lg" onClick={p.onReject} disabled={p.busy}>
          <UndoIcon />
          {t('wb.review.reject')}
        </Button>
        <Button
          variant="pri"
          size="lg"
          onClick={p.onApprove}
          disabled={p.busy || p.acceptanceBlocked}
        >
          <CheckBoldIcon />
          {t('wb.review.approve', { sha: p.sha })}
        </Button>
      </div>
      {p.reviewError ? (
        <div
          className="cc-toast is-err wb-review-toast"
          role="alert"
          style={{ margin: '0 16px 8px' }}
        >
          <WarnIcon width={15} height={15} style={{ flex: 'none' }} />
          <span className="grow">{p.reviewError}</span>
          {p.onDismissReviewError ? (
            <button
              type="button"
              className="rv-plain t3"
              style={{ display: 'flex', flex: 'none' }}
              aria-label={t('ob.close')}
              onClick={p.onDismissReviewError}
            >
              <CloseIcon width={13} height={13} />
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** "GroupPicker.tsx:49", "GroupPicker.tsx:45–49" */
export const positionOf = (l: Pick<CodeLocation, 'path' | 'line' | 'end_line'>) =>
  `${l.path.split('/').at(-1)}${l.line ? `:${l.line}` : ''}${l.line && l.end_line ? `–${l.end_line}` : ''}`;

export const locationOf = (
  repo: string,
  path: string,
  status: 'A' | 'M' | 'D',
  l: DiffLine,
): CodeLocation => ({
  repo,
  path,
  status,
  // a removed line has no place in the fixed file: its text says which one
  ...(l.new !== null ? { line: l.new } : {}),
  text: (l.new === null ? `- ${l.text.trim()}` : l.text.trim()).slice(0, 500),
});

/** Several lines picked together: from the first line of the fixed file to the last, and their text. */
export const rangeOf = (
  repo: string,
  path: string,
  status: 'A' | 'M' | 'D',
  lines: DiffLine[],
): CodeLocation => {
  if (lines.length === 1) return locationOf(repo, path, status, lines[0]!);
  const nos = lines.flatMap((l) => (l.new !== null ? [l.new] : []));
  const first = nos[0];
  const last = nos.at(-1);
  return {
    repo,
    path,
    status,
    ...(first !== undefined ? { line: first } : {}),
    ...(first !== undefined && last !== undefined && last > first ? { end_line: last } : {}),
    text: lines
      .map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '} ${l.text}`)
      .join('\n')
      .slice(0, 500),
  };
};

export function CodeText({ path, text }: { path: string; text: string }) {
  return (
    <span className="c">
      {codeTokens(path, text).map((x, i) =>
        x.cls ? (
          <span key={i} className={`rv-${x.cls}`}>
            {x.text}
          </span>
        ) : (
          x.text
        ),
      )}
    </span>
  );
}

/** What is missing and why, so that it is never read as "no change" / "no problem". */
export const Missing = (p: { title: string; children: ReactNode; icon: ReactNode }) => (
  <div className="col g4 rv-missing">
    <span className="row g6 f12 w6">
      {p.icon}
      {p.title}
    </span>
    <span className="f11 t2">{p.children}</span>
  </div>
);

export const Nothing = (p: { title: string; hint: string }) => (
  <div className="col grow rv-nothing">
    <span className="f15 w7">{p.title}</span>
    <span className="f13 t3">{p.hint}</span>
  </div>
);

/** The checks a delivery was let through with: which one, where, and the first error of its log. */
export function FailedChecks(p: {
  failed: FailedCheckVM[];
  onLog?: (() => void) | undefined;
  onSendBack?: (() => void) | undefined;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <div className="wb-unheld">
      {p.failed.map((c, i) => (
        <div key={`${c.label}-${c.repo}`} className="wb-unheld-row">
          <div className="row g8">
            <span className="ck">!</span>
            <span className="f13 w6 grow">{c.label}</span>
            {i === 0 && p.onLog ? (
              <button type="button" className="f12 wb-link rv-plain" onClick={p.onLog}>
                {t('wb.check_failed.log')}
              </button>
            ) : null}
            {i === 0 && p.onSendBack ? (
              <button type="button" className="f12 wb-link rv-plain" onClick={p.onSendBack}>
                {t('wb.approve.send_back')}
              </button>
            ) : null}
          </div>
          {c.repo ? <div className="f12 t2 wb-unheld-in">{c.repo}</div> : null}
          {c.line ? (
            <div className="f11 t2 mono ell wb-unheld-in" title={c.line}>
              {c.line}
            </div>
          ) : null}
        </div>
      ))}
      {p.children}
    </div>
  );
}
