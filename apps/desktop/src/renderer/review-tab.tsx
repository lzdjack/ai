// The open ticket's 代码改动 / 证据 / 执行日志 tabs (P11a): which round is on screen, its record read
// again when the ticket changes, what the caller has looked at, and the large preview.
import type { RoundRecord, TicketDetail } from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import {
  Nothing,
  PreviewDialog,
  DoubtStrip,
  ReviewBar,
  RoundPick,
  secondReviewVM,
  TicketCode,
  TicketEvidence,
  TicketLog,
  type CodeLocation,
  type DiffBase,
  type LineAi,
  type LineQuestion,
  type PreviewStart,
  type ReviewCalls,
  type SecondReviewCalls,
  type TicketTab,
} from '@cloudcraft/workbench-ui';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

const TABS = ['code', 'evidence', 'log'];

export function useReviewTabs(o: {
  calls: ReviewCalls;
  detail: TicketDetail | null;
  tab: TicketTab;
  onTab: (t: TicketTab) => void;
  /** the caller reviews the last round now */
  canReview: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: (draft?: string) => void;
  /** the last round is stuck and the caller may send the Bot back */
  onRetry?: ((note: string) => Promise<void>) | undefined;
  /** 人工接手 (asks first) */
  onTakeover?: (() => void) | undefined;
  /** 独立复核: mark a doubt, run it again */
  second?: SecondReviewCalls | undefined;
  /** the ticket's AI, asked from picked lines; which place asked what is kept here */
  ai?: Omit<LineAi, 'asked' | 'onAsked'> | undefined;
}) {
  const t = useT();
  const { calls, detail } = o;
  const id = detail?.id ?? null;
  const [records, setRecords] = useState<Record<string, RoundRecord>>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  // the file a link of the global assistant is about
  const [file, setFile] = useState<{ round: number; key: string; line?: number | null } | null>(
    null,
  );
  const [vs, setVs] = useState<DiffBase>('base');
  const [attached, setAttached] = useState<CodeLocation | null>(null);
  const [preview, setPreview] = useState<PreviewStart | null>(null);
  // what each picked place asked the ticket's AI, while this ticket is open (02 M3c-3)
  const [asked, setAsked] = useState<Record<string, LineQuestion[]>>({});
  useEffect(() => setAsked({}), [id]);
  const onAsked = useCallback(
    (place: string, qs: LineQuestion[]) => setAsked((m) => ({ ...m, [place]: qs })),
    [],
  );
  const rounds = detail?.rounds ?? [];
  const delivered = rounds.filter((r) => r.delivery).map((r) => r.round_no);
  const pickable = o.tab === 'log' ? rounds.map((r) => r.round_no) : delivered;
  const last = pickable.at(-1) ?? null;
  const no = picked !== null && pickable.includes(picked) ? picked : last;
  // a new round (or another ticket) opens on itself; a position belongs to the round it was picked in
  const newest = `${id}:${detail?.current_round ?? 0}`;
  useEffect(() => {
    setPicked(null);
    setFile(null);
    setAttached(null);
    setPreview(null);
    setVs('base');
  }, [newest]);
  const open = useRef(id);
  open.current = id;
  const key = id && no !== null ? `${id}:${no}` : null;
  useEffect(() => {
    if (!id || no === null) return;
    const k = `${id}:${no}`;
    calls.round(id, no).then(
      (r) => {
        if (open.current !== id) return;
        setRecords((m) => ({ ...m, [k]: r }));
        setFailed((f) => (f === k ? null : f));
      },
      () => setFailed(k),
    );
  }, [calls, id, no, detail]);
  const record = key ? (records[key] ?? null) : null;
  const mark = useCallback(
    (kind: 'file' | 'evidence', name: string, seen: boolean) => {
      if (!id || no === null) return;
      const k = `${id}:${no}`;
      const m = `${kind}:${name}`;
      const put = (on: boolean) =>
        setRecords((all) =>
          all[k]
            ? {
                ...all,
                [k]: {
                  ...all[k],
                  seen: on ? [...new Set([...all[k].seen, m])] : all[k].seen.filter((x) => x !== m),
                },
              }
            : all,
        );
      put(seen);
      calls.mark(id, no, { kind, key: name, seen }).catch(() => put(!seen));
    },
    [calls, id, no],
  );
  const reviewing = o.canReview && no === rounds.at(-1)?.round_no;
  const closePreview = useCallback(() => setPreview(null), []);
  const onMarkFile = (k: string, v: boolean) => mark('file', k, v);
  const onMarkImage = (k: string, v: boolean) => mark('evidence', k, v);
  const roundOf = rounds.find((r) => r.round_no === no);
  const second = roundOf ? secondReviewVM(roundOf, reviewing, t) : undefined;

  let panel: ReactNode = null;
  if (detail && TABS.includes(o.tab)) {
    const pick =
      no === null ? null : <RoundPick rounds={pickable} value={no} onChange={setPicked} />;
    const body =
      no === null ? (
        <Nothing
          title={t(`rv.${o.tab === 'evidence' ? 'ev' : o.tab}.none`)}
          hint={t(`rv.${o.tab === 'evidence' ? 'ev' : o.tab}.none_hint`)}
        />
      ) : !record ? (
        <Nothing
          title={t(failed === key ? 'rv.failed' : 'rv.loading')}
          hint={failed === key ? t('rv.failed_hint') : ''}
        />
      ) : o.tab === 'code' ? (
        <TicketCode
          key={`${key}:${file?.key ?? ''}:${file?.line ?? ''}`}
          file={file && file.round === no ? file.key : null}
          line={file && file.round === no ? file.line : null}
          doubts={second?.doubts}
          record={record}
          calls={calls}
          vs={vs}
          onVs={setVs}
          roundPick={pick}
          attached={attached}
          onAttach={reviewing ? setAttached : undefined}
          ai={o.ai ? { ...o.ai, asked, onAsked } : undefined}
          onMark={onMarkFile}
          onFullFile={(file, line) => setPreview({ mode: 'code', file, line })}
        />
      ) : o.tab === 'evidence' ? (
        <TicketEvidence
          key={key}
          detail={detail}
          record={record}
          calls={calls}
          roundPick={pick}
          onMark={onMarkImage}
          onZoom={(image, at) =>
            setPreview({ mode: 'image', image, ...(at !== undefined ? { at } : {}) })
          }
          onLog={() => o.onTab('log')}
          onRelease={() => o.onTab('release')}
          onReject={reviewing ? (draft) => o.onReject(draft) : undefined}
        />
      ) : (
        <TicketLog
          key={key}
          record={record}
          calls={calls}
          roundPick={pick}
          showPick={pickable.length > 1}
          onRetry={no === rounds.at(-1)?.round_no ? o.onRetry : undefined}
          onTakeover={o.onTakeover}
        />
      );
    panel = (
      <>
        {body}
        {o.tab === 'code' && record && second?.state === 'found' ? (
          <DoubtStrip
            s={second}
            calls={
              o.second && {
                ...o.second,
                onOpen: (round, d) => d.file && setFile({ round, key: d.file, line: d.line }),
              }
            }
          />
        ) : null}
        {reviewing && o.tab !== 'log' && !rounds.at(-1)!.delivery!.diagnosis ? (
          <ReviewBar
            sha={rounds.at(-1)!.delivery!.repos[0]?.head_sha.slice(0, 7) ?? ''}
            round={no!}
            attached={attached}
            onDetach={() => setAttached(null)}
            busy={o.busy}
            onApprove={o.onApprove}
            onReject={() => o.onReject()}
            openDoubts={second?.state === 'found' ? second.open : 0}
          />
        ) : null}
      </>
    );
  }
  const dialog =
    preview && record && detail ? (
      <PreviewDialog
        ticketNo={detail.no}
        record={record}
        vs={o.tab === 'code' && record.prev_round_no !== null ? vs : 'base'}
        calls={calls}
        start={preview}
        onMark={onMarkImage}
        onRejectLine={
          reviewing
            ? (l) => {
                setAttached(l);
                setPreview(null);
                o.onReject();
              }
            : undefined
        }
        onRejectImage={
          reviewing
            ? (label) => {
                setPreview(null);
                o.onReject(t('rv.about_image', { name: label }));
              }
            : undefined
        }
        onClose={closePreview}
      />
    ) : null;
  return {
    panel,
    dialog,
    attached,
    setAttached,
    /** the caller's marks of the last delivered round, for its card in the conversation */
    seen:
      id && delivered.length && records[`${id}:${delivered.at(-1)}`]
        ? { round: delivered.at(-1)!, marks: records[`${id}:${delivered.at(-1)}`]!.seen }
        : null,
    /** from a delivery card or an AI answer's source: the round's change, screenshots or logs */
    openRound: (round: number, what: 'code' | 'prev' | 'evidence' | 'log', file?: string) => {
      setPicked(round);
      setFile(file ? { round, key: file } : null);
      setVs(what === 'prev' ? 'prev' : 'base');
      o.onTab(what === 'prev' ? 'code' : what);
    },
  };
}
