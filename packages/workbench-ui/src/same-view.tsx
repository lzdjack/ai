// Several people said the same problem and one ticket fixes it (06 §16.22; 01 §10.24; design
// PC-工单-几个人说的是同一个问题, PC-工单-同一个问题-各种状态): the lines under the ticket's tabs, the cards of its
// side, and the light message when something could not be done any more.
import type { ChangeData, RequestView, TicketDetail } from '@cloudcraft/core-protocol';
import { isRecording } from '@cloudcraft/core-protocol';
import {
  Avatar,
  Card,
  CheckBoldIcon,
  LinkIcon,
  SearchIcon,
  UsersIcon,
  useT,
  WarnIcon,
  type Live,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { saidBefore, type RequestCalls, type RequestWorld } from './request-view.tsx';
import type { OpenFile } from './ticket-files.tsx';
import { reportersOf, shortTime } from './ticket-map.ts';

type Translate = ReturnType<typeof useT>;
type Tone = 'blue' | 'orange' | 'gray';

/** Everything people said that this ticket answers, the earliest first. */
export function useReports(
  w: { calls: Pick<RequestCalls, 'reportsOf'>; live: Pick<Live<ChangeData>, 'follow'> },
  ticketId: string | null,
): [RequestView[], () => Promise<void>] {
  const [got, setGot] = useState<{ of: string; items: RequestView[] } | null>(null);
  const { calls, live } = w;
  const read = useCallback(async () => {
    if (!ticketId) return;
    const items = await calls.reportsOf(ticketId);
    setGot({ of: ticketId, items });
  }, [calls, ticketId]);
  useEffect(() => {
    if (!ticketId) return;
    return live.follow(
      read,
      (c) => c.entity === 'ticket_request' || (c.entity === 'ticket' && c.entity_id === ticketId),
    );
  }, [live, read, ticketId]);
  return [got && got.of === ticketId ? got.items : NONE, read];
}
const NONE: RequestView[] = [];

/** 一行话，右边是能点的 */
export function SameLine(p: {
  tone: Tone;
  icon: typeof UsersIcon;
  title: ReactNode;
  sub?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`row g10 sm-line is-${p.tone}`} role="status">
      <p.icon width={15} height={15} strokeWidth={2.4} />
      <div className="col grow" style={{ minWidth: 0, gap: 2 }}>
        <span className="f13 w6">{p.title}</span>
        {p.sub ? <span className="f12 t3">{p.sub}</span> : null}
      </div>
      {p.children ? <span className="row g8 sm-acts">{p.children}</span> : null}
    </div>
  );
}

function Act(p: {
  busy: boolean;
  off?: string | undefined;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      className="cc-btn cc-btn-sm cc-btn-sec"
      disabled={p.busy || !!p.off}
      title={p.off}
      onClick={p.onClick}
    >
      {p.children}
    </button>
  );
}

/** What just happened to the ticket on screen because of a click or an old link. */
export type SameNote =
  { kind: 'moved'; was: string; no: string } | { kind: 'split'; no: string; from: string };

/** Fixed for real: people can use it. A cancelled one is over too, and nothing was fixed. */
const usable = (d: TicketDetail) =>
  d.cancelled
    ? false
    : d.status === 'done' || (d.status === 'approved' && !!d.completion?.delivered);

const stateOf = (d: TicketDetail, t: Translate) =>
  t(
    d.status === 'approved'
      ? 'same.st.approved'
      : d.status === 'in_review'
        ? 'same.st.in_review'
        : d.status === 'needs_help'
          ? 'same.st.needs_help'
          : d.status === 'pending'
            ? 'same.st.pending'
            : 'same.st.fixing',
  );

export interface SameActions {
  busy: boolean;
  onSplit: (r: RequestView) => void;
  onMerge: (into: { ticket_id: string; no: string }) => void;
  onNotSame: (other: { ticket_id: string }) => void;
}

/** Under the tabs: what became of what the reader said, and the tickets that may be the same one. */
export function SameTop(
  p: {
    detail: TicketDetail;
    reports: RequestView[];
    me: string;
    note: SameNote | null;
  } & SameActions,
) {
  const t = useT();
  const { detail: d, busy, note } = p;
  const no = d.source?.external_key ?? d.no;
  // several of their own: the newest is the one they came for
  const own = p.reports.filter((r) => r.origin !== 'collect' && r.created_by === p.me);
  const mine = own.findLast((r) => r.joined) ?? own.at(-1);
  const j = mine?.joined;
  const split = (say: string) =>
    mine?.can.split ? (
      <Act busy={busy} onClick={() => p.onSplit(mine)}>
        {t(say)}
      </Act>
    ) : null;
  const lines: ReactNode[] = [];
  if (note?.kind === 'moved')
    lines.push(
      <SameLine
        key="moved"
        tone="gray"
        icon={LinkIcon}
        title={t('same.moved', { was: note.was, no: note.no })}
        sub={t('same.moved.sub')}
      />,
    );
  if (note?.kind === 'split')
    lines.push(
      <SameLine
        key="split"
        tone="gray"
        icon={CheckBoldIcon}
        title={t('same.split')}
        sub={t('same.split.sub', { no: note.no, from: note.from })}
      />,
    );
  if (d.cancelled)
    lines.push(
      <SameLine
        key="cancelled"
        tone="orange"
        icon={WarnIcon}
        title={t(mine ? 'same.dropped_mine' : 'same.dropped', { title: mine?.title ?? d.title })}
        sub={[
          t(d.cancelled.by_name ? 'same.dropped.by' : 'same.dropped.at', {
            name: d.cancelled.by_name ?? '',
            at: shortTime(d.cancelled.at, t),
          }),
          d.cancelled.reason,
          mine?.can.split ? t('same.dropped.ask') : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        {split('same.dropped.split')}
      </SameLine>,
    );
  else if (mine?.can.split && usable(d))
    lines.push(
      <SameLine
        key="again"
        tone="blue"
        icon={CheckBoldIcon}
        title={t('same.usable')}
        sub={t('same.usable.sub')}
      >
        {split('same.usable.split')}
      </SameLine>,
    );
  else if (j) {
    const at = shortTime(j.at, t);
    lines.push(
      j.by === 'ai' ? (
        <SameLine
          key="joined"
          tone="blue"
          icon={UsersIcon}
          title={saidBefore(t, j, stateOf(d, t))}
          sub={t(mine!.files.length ? 'same.said.sub_files' : 'same.said.sub')}
        >
          {split('same.not')}
        </SameLine>
      ) : (
        <SameLine
          key="joined"
          tone="blue"
          icon={j.by === 'fix' ? SearchIcon : UsersIcon}
          title={t(j.by === 'fix' ? 'same.fix' : 'same.merged', { no })}
          sub={
            j.by === 'fix'
              ? t('same.fix.sub', { at })
              : t(j.by_name ? 'same.merged.sub' : 'same.merged.sub_nobody', {
                  name: j.by_name ?? '',
                  at,
                })
          }
        >
          {split('same.apart')}
        </SameLine>
      ),
    );
  }
  for (const m of d.maybe_same) {
    const no = t('same.maybe.no_right');
    const off = d.can.merge ? undefined : no;
    const mergeOff = m.can_merge ? off : no;
    lines.push(
      <SameLine
        key={m.ticket_id}
        tone="orange"
        icon={UsersIcon}
        title={t('same.maybe', { title: m.title })}
        sub={t(mergeOff ? 'same.maybe.sub_no_right' : 'same.maybe.sub', { no: m.no })}
      >
        <Act busy={busy} off={mergeOff} onClick={() => p.onMerge(m)}>
          {t('same.merge')}
        </Act>
        <Act busy={busy} off={off} onClick={() => p.onNotSame(m)}>
          {t('same.maybe.no')}
        </Act>
      </SameLine>,
    );
  }
  return lines.length ? <div className="col g8 sm-top">{lines}</div> : null;
}

/** Why it counts as the same, in one sentence of what was checked. */
export function whySame(r: RequestView, me: string, no: string, t: Translate): string {
  const j = r.joined!;
  const a =
    r.origin !== 'collect' && r.created_by === me
      ? t('same.you')
      : (r.said_by ?? t('same.someone'));
  const b = j.first.me ? t('same.you') : (j.first.name ?? t('same.someone'));
  const said = j.evidence.map((e) => t(`same.why.${e.kind}`, { text: e.text ?? '', no }));
  if (said.length)
    return t(a === b ? 'same.why.self' : 'same.why', { a, b, why: said.join(t('same.why.sep')) });
  return j.by === 'person'
    ? t(j.by_name ? 'same.why.person' : 'same.why.person_nobody', { name: j.by_name ?? '' })
    : '';
}

function Said(p: {
  r: RequestView;
  when: string;
  name: string;
  image: RequestWorld['image'];
  onOpen: (f: OpenFile) => void;
  busy: boolean;
  onSplit?: (() => void) | undefined;
}) {
  const t = useT();
  const { r } = p;
  return (
    <div className="row g10 sm-said">
      <Avatar name={p.name} label={p.name.slice(0, 2)} size={28} fontSize={10} />
      <div className="col grow" style={{ minWidth: 0, gap: 1 }}>
        <div className="row g6">
          <span className="f13 w6 ell" style={{ maxWidth: '45%' }}>
            {p.name}
          </span>
          <span className="f12 t3 grow ell">{p.when}</span>
          {p.onSplit ? (
            <button
              type="button"
              className="f12 w6 wb-link rv-plain"
              disabled={p.busy}
              onClick={p.onSplit}
            >
              {t('same.apart')}
            </button>
          ) : null}
        </div>
        {r.text || r.title ? <span className="f13 t2 sm-words">{r.text || r.title}</span> : null}
        {r.joined?.filled.length ? (
          <span className="f12 t3 sm-words">
            {t('same.filled', {
              what: r.joined.filled.map((x) => `${x.name} ${x.text}`).join(t('ob.list_sep')),
            })}
          </span>
        ) : null}
        {r.files.length ? (
          <div className="row g6 wrap" style={{ marginTop: 6 }}>
            {r.files.map((f) => (
              <Thumb
                key={f.id}
                file={f}
                image={p.image}
                onOpen={() =>
                  p.onOpen({ id: f.id, name: f.name, video: isRecording(f.content_type) })
                }
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function Thumb(p: {
  file: RequestView['files'][number];
  image: RequestWorld['image'];
  onOpen: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const { file, image } = p;
  const video = isRecording(file.content_type);
  useEffect(() => {
    if (video) return;
    let live = true;
    image(file.id).then(
      (u) => live && setUrl(u),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [file.id, image, video]);
  return (
    <button type="button" className="sm-thumb rv-plain" aria-label={file.name} onClick={p.onOpen}>
      {url ? <img src={url} alt="" /> : <span className="f11 t3 ell">{file.name}</span>}
    </button>
  );
}

/** 几个人都遇到了 / 为什么算同一个 / 修好以后. Nothing while it was said once: what one
 * person said twice (two reports of theirs elsewhere) is shown too, or it could not be taken apart. */
export function SameCards(
  p: {
    detail: TicketDetail;
    reports: RequestView[];
    world: Pick<RequestWorld, 'me' | 'image'>;
    sourceName: (connectorId: string) => string;
    onOpen: (f: OpenFile) => void;
  } & Pick<SameActions, 'busy' | 'onSplit'>,
) {
  const t = useT();
  const { detail: d, reports, world: w } = p;
  const n = reportersOf(reports).length;
  if (reports.length < 2) return null;
  const isMine = (r: RequestView) => r.origin !== 'collect' && r.created_by === w.me;
  // the reader's own, or the last one that has something to show for it
  const joined = reports.filter((r) => r.joined);
  const shown =
    joined.find(isMine) ?? joined.findLast((r) => r.joined!.evidence.length) ?? joined.at(-1);
  const no = d.source?.external_key ?? d.no;
  const why = shown ? whySame(shown, w.me, no, t) : '';
  const code = shown?.joined!.evidence.find((e) => e.path);
  const over = d.status === 'done' || usable(d);
  return (
    <>
      <Card style={{ padding: '12px 14px 6px' }}>
        <div className="wb-mini">
          {n > 1 ? t('same.rail.people', { n }) : t('same.rail.times', { n: reports.length })}
        </div>
        {reports.map((r, i) => (
          <Said
            key={r.id}
            r={r}
            name={r.said_by ?? t('same.someone')}
            when={[
              shortTime(r.created_at, t),
              i === 0 ? t('same.rail.first') : null,
              r.source ? p.sourceName(r.source.connector_id) : null,
              isMine(r) ? t('same.you') : null,
            ]
              .filter(Boolean)
              .join(' · ')}
            image={w.image}
            onOpen={p.onOpen}
            busy={p.busy}
            onSplit={r.joined && r.can.split && !over ? () => p.onSplit(r) : undefined}
          />
        ))}
      </Card>
      {why ? (
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('same.rail.why')}</div>
          <div className="f13" style={{ lineHeight: 1.6 }}>
            {why}
          </div>
          {code ? (
            <div className="col g4 rq-code" style={{ marginTop: 8 }}>
              <span className="mono f12 t3 ell" title={code.path}>
                {code.path}:{code.line}
              </span>
              {code.text ? (
                <span className="mono f12 ell" title={code.text}>
                  {code.text}
                </span>
              ) : null}
            </div>
          ) : null}
        </Card>
      ) : null}
      {over || n < 2 ? null : (
        <Card style={{ padding: '12px 14px' }}>
          <div className="wb-mini">{t('same.rail.after')}</div>
          <div className="f13 t2" style={{ lineHeight: 1.6 }}>
            {t('same.rail.after.body', { n })}
          </div>
        </Card>
      )}
    </>
  );
}

/** 轻提示: what could not be done, and that the ticket goes on */
export function SameToast({ text, onGone }: { text: string; onGone: () => void }) {
  useEffect(() => {
    const timer = setTimeout(onGone, 6_000);
    return () => clearTimeout(timer);
  }, [text, onGone]);
  return createPortal(
    <div className="wb-said">
      <div className="cc-toast is-wait" role="alert">
        <WarnIcon width={15} height={15} />
        <span>{text}</span>
      </div>
    </div>,
    document.body,
  );
}
