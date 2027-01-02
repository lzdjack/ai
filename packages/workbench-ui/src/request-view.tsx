// What became of something said (06 §16.20.1 第 33～38、43 条; 01 §10.21; design PC-新建工单-说一句-各种状态 3～6,
// 8～10, PC-AI同事-说一句就修): its code is being looked for, was found, is asked for, or someone else looks.
// The report's own page, the top of its ticket and the card in the conversation are made of these.
import type {
  AiTaskSummary,
  ChangeData,
  RequestEvidence,
  RequestJoined,
  RequestView,
} from '@cloudcraft/core-protocol';
import {
  BranchIcon,
  CheckBoldIcon,
  ClockIcon,
  Pick,
  Pill,
  SearchIcon,
  UsersIcon,
  useT,
  WarnIcon,
  type Live,
  type Tone,
} from '@cloudcraft/ui-kit';
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { TaskLine } from './ai-task.tsx';
import { shortTime } from './ticket-map.ts';

type Translate = ReturnType<typeof useT>;
export interface Place {
  id: string;
  name: string;
}

export interface RequestCalls {
  get(id: string): Promise<RequestView>;
  /** what everyone said that a ticket answers, the earliest first; empty: it was made another way */
  reportsOf(ticketId: string): Promise<RequestView[]>;
  /** 「不是同一个 / 分开 / 还没好 / 单独修我这个」: a ticket of its own, fixed at once */
  split(r: RequestView): Promise<RequestView>;
  answer(r: RequestView, to: { place?: string; text?: string }): Promise<RequestView>;
  notHere(r: RequestView, to: { place?: string; text?: string }): Promise<RequestView>;
  /** connect the repository its code is in, or 「不是这个」 */
  attachRepo(r: RequestView, accept: boolean): Promise<RequestView>;
  restart(r: RequestView): Promise<RequestView>;
  handOver(r: RequestView): Promise<RequestView>;
  /** take back what was remembered of the place a person named */
  forget(r: RequestView): Promise<RequestView>;
}

/** What the blocks need of the page around them. */
export interface RequestWorld {
  calls: RequestCalls;
  live: Pick<Live<ChangeData>, 'follow'>;
  /** where the caller may have a ticket made */
  places: Place[];
  /** every place the caller sees, also one that cannot be fixed in yet */
  placeName: (id: string) => string;
  /** a place with no name here: connected after the page read them, read them again */
  onNewPlace: () => Promise<unknown>;
  /** a picture the caller sent along, as an object URL */
  image: (id: string) => Promise<string>;
  /** the caller */
  me: string;
  nameOf: (userId: string) => string;
  /** after an answer: the lists read again */
  onChanged: () => void;
  onOpenTicket: (ticketId: string) => void;
  /** the task that works on a ticket, when the caller has it among their conversations: how far it is */
  taskOf?: (ticketId: string) => { id: string; title: string; task: AiTaskSummary } | null;
  onOpenTask?: (sessionId: string) => void;
  /** set for those who may set up a model */
  onModelSettings?: () => void;
}

const LOOKING_POLL_MS = 2_500;

const errText = (e: unknown) => (e as { message?: string }).message ?? String(e);

/** Why a request is not there to show: gone or never this person's to see, or just not read this time. */
export type Unread = { gone: true } | { gone: false; why: string };
export const unreadOf = (e: unknown): Unread =>
  (e as { status?: number }).status === 404 ? { gone: true } : { gone: false, why: errText(e) };

/** A request, read again as it moves; while its code is looked for, what it is at has no change of its own. */
export function useRequest(
  w: Pick<RequestWorld, 'calls' | 'live'>,
  id: string | null,
): [RequestView | null, (r: RequestView) => void, { unread: Unread | null; read: () => void }] {
  const [r, setR] = useState<RequestView | null>(null);
  const [unread, setUnread] = useState<Unread | null>(null);
  const { calls, live } = w;
  const now = useRef(r);
  now.current = r;
  const read = useCallback(async () => {
    if (!id) return;
    let next: RequestView;
    try {
      next = await calls.get(id);
    } catch (e) {
      const why = unreadOf(e);
      setUnread(why);
      // what was read before stays on screen, unless it is not there any more
      if (why.gone) setR(null);
      throw e;
    }
    setUnread(null);
    // an answer that crossed a newer one is dropped
    setR((had) => (had && had.id === next.id && had.rev > next.rev ? had : next));
  }, [calls, id]);
  useEffect(() => {
    setR(null);
    setUnread(null);
    if (!id) return;
    return live.follow(
      read,
      (c) =>
        // its author hears of a ticket they do not see only by notice
        c.entity === 'notification' ||
        (c.entity === 'ticket_request' && (!now.current || c.entity_id === now.current.id)) ||
        (c.entity === 'ticket' && c.entity_id === now.current?.ticket?.id),
    );
  }, [live, read, id]);
  const looking = r?.status === 'finding';
  useEffect(() => {
    if (!looking) return;
    const timer = setInterval(() => void read().catch(() => {}), LOOKING_POLL_MS);
    return () => clearInterval(timer);
  }, [looking, read]);
  return [r, setR, { unread, read: () => void read().catch(() => {}) }];
}

/** The name of the place it was found in; the AI may have connected that place a moment ago. */
function useFoundPlace(w: Pick<RequestWorld, 'placeName' | 'onNewPlace'>, r: RequestView | null) {
  const id = r?.place?.project_id;
  const name = id ? w.placeName(id) : '';
  const { onNewPlace } = w;
  const unnamed = id && !name ? id : null;
  useEffect(() => {
    if (unnamed) void onNewPlace().catch(() => {});
  }, [unnamed, onNewPlace]);
  return name;
}

/** One change at a time, and what went wrong with it. */
export function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (what: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

// ---------- 零件 ----------

function Row(p: { icon: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <div className="row g8 rq-row">
      {p.icon}
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6">{p.title}</span>
        {p.sub ? <span className="f12 t3">{p.sub}</span> : null}
      </div>
      {p.end}
    </div>
  );
}
const Done = (p: { title: ReactNode; sub?: ReactNode; end?: ReactNode }) => (
  <Row icon={<CheckBoldIcon className="is-ok" width={14} height={14} strokeWidth={2.6} />} {...p} />
);
const Going = (p: { title: ReactNode; sub?: ReactNode }) => (
  <Row icon={<ClockIcon className="is-on" width={14} height={14} strokeWidth={2.6} />} {...p} />
);

/** 人指过地方以后记住的那一句，能管那里的人可以撤销（第 37 条「当场记」） */
function Learnt(p: { r: RequestView; place: string; busy: boolean; onForget: () => void }) {
  const t = useT();
  const l = p.r.remembered;
  if (!l) return null;
  return (
    <Done
      title={t('request.found.learnt', { place: p.place })}
      sub={t('remembered.place_text', { match: l.match, place: p.place })}
      end={
        l.can_undo ? (
          <button
            type="button"
            className="f12 wb-link rv-plain"
            disabled={p.busy}
            onClick={p.onForget}
          >
            {t('remembered.undo')}
          </button>
        ) : null
      }
    />
  );
}

const Warn = (p: { icon: typeof ClockIcon; children: ReactNode }) => (
  <div className="row g8 f12 rq-warn">
    <p.icon width={13} height={13} strokeWidth={2.2} />
    <span className="grow">{p.children}</span>
  </div>
);

export function CodeFound({ e }: { e: RequestEvidence }) {
  return (
    <div className="col g4 rq-code">
      <span className="mono f12 t3 ell" title={`${e.repo} ${e.path}`}>
        {e.path}:{e.line}
      </span>
      <span className="mono f12 ell" title={e.text}>
        {e.text}
      </span>
    </div>
  );
}

// ---------- 说法 ----------

/** 昨天 / 今天 / 12 月 3 日, as it stands inside a sentence */
function dayOf(iso: string, t: Translate, now = new Date()) {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((day(now) - day(d)) / 86_400_000);
  if (n === 0) return t('same.day.today');
  if (n === 1) return t('same.day.yesterday');
  return t('same.day.on', { m: d.getMonth() + 1, d: d.getDate() });
}

/** 李娜昨天已经提过这个问题，正在修 */
export const saidBefore = (t: Translate, j: RequestJoined, state: string) =>
  t(j.first.me ? 'same.said_by_you' : j.first.name ? 'same.said' : 'same.said_someone', {
    name: j.first.name ?? '',
    day: dayOf(j.first.at, t),
    state,
  });

/** 截图上的「补卡失败」就写在这里，相似的单 TK-20877 也在这里 */
export function whyHere(t: Translate, evidence: readonly RequestEvidence[]): string {
  const code = evidence.find((e) => e.kind === 'code');
  const similar = evidence.filter((e) => e.kind === 'similar').map((e) => e.label);
  return [
    code
      ? t(code.from === 'picture' ? 'request.by.picture' : 'request.by.report', { q: code.quote! })
      : null,
    similar.length ? t('request.by.similar', { no: similar.join(t('triage.sep')) }) : null,
    ...evidence
      .filter((e) => e.kind === 'lesson')
      .slice(0, 1)
      .map((e) =>
        t('request.by.lesson', { name: e.by ?? t('request.by.someone'), text: e.label! }),
      ),
  ]
    .filter(Boolean)
    .join(t('request.sep'));
}

/** How its fix goes, in a few words. */
export function requestState(t: Translate, r: RequestView): { tone: Tone; text: string } {
  const s = r.ticket?.status;
  if (r.progress)
    return { tone: 'teal', text: t(`request.pg.${r.progress}`, { name: r.handed_to?.name ?? '' }) };
  if (!s)
    return r.status === 'finding'
      ? {
          tone: 'teal',
          text: t(r.looking?.for === 'same' ? 'same.finding.short' : 'request.st.finding'),
        }
      : { tone: 'orange', text: t('request.st.asking') };
  if (s === 'approved' || s === 'done')
    return { tone: 'green', text: t(s === 'done' ? 'request.st.done' : 'same.st.approved') };
  if (s === 'in_review')
    return r.ticket!.mine
      ? { tone: 'blue', text: t('request.st.in_review') }
      : { tone: 'gray', text: t('wb.status.in_review_other') };
  if (s === 'needs_help') return { tone: 'orange', text: t('request.st.needs_help') };
  if (r.ticket?.no_credit) return { tone: 'orange', text: t('wb.status.no_credit') };
  return { tone: 'teal', text: t(s === 'fixing' ? 'request.st.fixing' : 'request.st.pending') };
}

/** 查过哪些、为什么停下来：没权限和不存在是同一句话（第 38 条） */
function whyWaiting(t: Translate, r: RequestView, w: RequestWorld): string {
  const names = (looked: boolean) =>
    (r.question?.looked ?? [])
      .filter((x) => x.looked === looked)
      .map((x) => w.placeName(x.project_id))
      .filter(Boolean);
  const list = names(true);
  const places = list.join(t('triage.sep'));
  const one = list.length === 1 ? '_one' : '';
  const named = r.question?.named;
  const unread = names(false);
  return [
    named
      ? t(list.length ? `request.wait.named${one}` : 'request.wait.named_none', { places, named })
      : list.length
        ? t(`request.wait.looked${one}`, { places })
        : t('request.wait.not_found'),
    unread.length ? t('request.wait.unread', { places: unread.join(t('triage.sep')) }) : null,
  ]
    .filter(Boolean)
    .join(t('request.stop'));
}

// ---------- 在找代码 ----------

export function Finding({ r }: { r: RequestView }) {
  const t = useT();
  const same = r.looking?.for === 'same';
  const at = [
    r.looking?.similar ? t('request.finding.similar', { n: r.looking.similar }) : null,
    r.looking?.query ? t('request.finding.query', { q: r.looking.query }) : null,
  ].filter(Boolean);
  return (
    <div className="row g10 rq-row is-spin" role="status">
      <span className="cc-spinner" />
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6">{t(same ? 'same.finding' : 'request.finding')}</span>
        <span className="f12 t3">
          {same
            ? t('same.finding.sub')
            : at.length
              ? at.join(t('request.sep'))
              : t('request.finding.start')}
        </span>
      </div>
    </div>
  );
}

// ---------- 代码在哪：说一句，或直接选一个 ----------

const SHOWN = 3;

export function Where(p: {
  /** those worth choosing first */
  places: Place[];
  busy: boolean;
  onPlace: (id: string) => void;
  /** null: nobody looks (no quota, no model) */
  onSay: ((text: string) => void) | null;
  autoFocus?: boolean;
  children?: ReactNode;
}) {
  const t = useT();
  const [text, setText] = useState('');
  const q = text.trim();
  const hits = q ? p.places.filter((x) => x.name.toLowerCase().includes(q.toLowerCase())) : [];
  const places = hits.length ? hits : p.places;
  const row = places.length > SHOWN + 1 ? places.slice(0, SHOWN) : places;
  const rest = places.slice(row.length);
  const go = () => {
    if (!q || p.busy) return;
    const same = p.places.find((x) => x.name.toLowerCase() === q.toLowerCase());
    if (same) p.onPlace(same.id);
    else p.onSay?.(q);
  };
  return (
    <>
      {p.onSay ? (
        <div className="cc-input">
          <SearchIcon width={15} height={15} />
          <input
            value={text}
            maxLength={1000}
            autoFocus={p.autoFocus}
            aria-label={t('request.say')}
            placeholder={t('request.say')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              go();
            }}
          />
          {q ? (
            <button
              type="button"
              className="f12 w6 wb-link rv-plain"
              disabled={p.busy}
              onClick={() => p.onSay!(q)}
            >
              {t('request.say.go')}
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="row g8 wrap">
        {row.map((x) => (
          <button
            key={x.id}
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            disabled={p.busy}
            onClick={() => p.onPlace(x.id)}
          >
            {x.name}
          </button>
        ))}
        {rest.length ? (
          <Pick
            value=""
            face={<span className="cc-sel-val">{t('request.other')}</span>}
            label={t('request.other')}
            options={rest.map((x) => [x.id, x.name] as const)}
            disabled={p.busy}
            onChange={p.onPlace}
          />
        ) : null}
        {p.children ? (
          <>
            <span className="grow" />
            {p.children}
          </>
        ) : null}
      </div>
    </>
  );
}

/** the places a report may go to, those that fit it first */
export const placesFor = <T extends { id: string }>(r: RequestView, places: T[]): T[] => {
  const first = [
    ...r.candidate_project_ids,
    ...(r.question?.candidates ?? []).map((c) => c.project_id),
  ];
  const named = (x: T) => (first.includes(x.id) ? 0 : 1);
  return [...places].sort((a, b) => named(a) - named(b));
};

// ---------- 代码还没接进来（第 40 条） ----------

/** a sentence with the repository's name in it, set as code */
function WithRepo({ say, repo }: { say: string; repo: string }) {
  const t = useT();
  const [before, after] = t(say, { repo: '\n' }).split('\n');
  return (
    <>
      {before}
      <span className="mono rq-repo">{repo}</span>
      {after}
    </>
  );
}

/** 授权过的不问，接好了说一声 */
function Added({ r, me }: { r: RequestView; me: string }) {
  const t = useT();
  if (r.attach?.state !== 'added') return null;
  const by = r.attach.granted_by;
  return (
    <Done
      title={<WithRepo say="request.attach.added" repo={r.attach.repo} />}
      sub={
        by
          ? t(by.user_id === me ? 'request.attach.by_me' : 'request.attach.by', { name: by.name })
          : undefined
      }
    />
  );
}

/** 只授权了看的，问能管项目的人 */
function AttachCard(p: { repo: string; busy: boolean; onAnswer: (accept: boolean) => void }) {
  const t = useT();
  return (
    <div className="card col g10 rq-card rq-attach">
      <div className="row g8">
        <span className="wb-icbox" style={{ width: 26, height: 26, borderRadius: 8 }}>
          <BranchIcon width={13} height={13} />
        </span>
        <span className="f14 w7 grow">
          <WithRepo say="request.attach.ask" repo={p.repo} />
        </span>
      </div>
      <div className="f12 t2 rq-why">{t('request.attach.ask.sub')}</div>
      <div className="row g8 rq-foot">
        <span className="grow" />
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          disabled={p.busy}
          onClick={() => p.onAnswer(false)}
        >
          {t('request.attach.no')}
        </button>
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-pri"
          disabled={p.busy}
          onClick={() => p.onAnswer(true)}
        >
          {t('request.attach.yes')}
        </button>
      </div>
    </div>
  );
}

// ---------- 找到了、拿不准、换了地方 ----------

/** 单子开头：AI 在哪找到的，不对就说一声；人指定的、只有一处的没有这一段，除非刚记住了什么 */
export function FoundBlock(p: {
  r: RequestView;
  world: RequestWorld;
  onNext: (r: RequestView) => void;
}) {
  const t = useT();
  const { r, world: w } = p;
  const { busy, error, run } = useRun();
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [r.id, r.rev]);
  const place = useFoundPlace(w, r);
  if (r.joined || !r.place || !r.ticket || (r.place.by !== 'ai' && !r.moved && !r.remembered))
    return null;
  const code = r.evidence.find((e) => e.kind === 'code');
  const guess = r.place.by === 'ai' && !r.place.sure;
  const others = guess ? r.others.filter((o) => w.placeName(o.project_id)) : [];
  const state = requestState(t, r);
  const move = (to: { place?: string; text?: string }) =>
    void run(async () => {
      p.onNext(await w.calls.notHere(r, to));
      w.onChanged();
    });
  const forget = () => void run(async () => p.onNext(await w.calls.forget(r)));
  return (
    <div className="col g10 rq-block">
      <Added r={r} me={w.me} />
      {r.moved ? (
        <Done
          title={t(r.moved.by === 'ai' ? 'request.found.moved_ai' : 'request.found.moved', {
            place,
          })}
          sub={t('request.found.still', { at: shortTime(r.moved.at, t), no: r.ticket.no })}
        />
      ) : null}
      <Learnt r={r} place={place} busy={busy} onForget={forget} />
      {r.place.by === 'ai' && !r.moved ? (
        <Done
          title={t(guess ? 'request.found.guess' : 'request.found.sure', { place })}
          sub={whyHere(t, r.evidence)}
        />
      ) : null}
      {code && !guess ? <CodeFound e={code} /> : null}
      {others.map((o) => {
        const name = w.placeName(o.project_id);
        return (
          <div key={o.project_id} className="row g8 rq-other">
            <span className="f13 grow">
              {t('request.other_place', { place: name, why: o.why })}
            </span>
            {r.can.move ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={busy}
                onClick={() => move({ place: o.project_id })}
              >
                {t('request.switch', { place: name })}
              </button>
            ) : null}
          </div>
        );
      })}
      <div className="row g8">
        <Pill tone={state.tone} style={{ height: 24 }}>
          {state.text}
        </Pill>
        <span className="grow" />
        {r.can.move ? (
          <button
            type="button"
            className="f12 w6 wb-link rv-plain"
            aria-expanded={asking}
            disabled={busy}
            onClick={() => setAsking(!asking)}
          >
            {t(others.length ? 'request.neither' : 'request.not_here')}
          </button>
        ) : null}
      </div>
      {asking ? <NotHere r={r} world={w} busy={busy} onMove={move} /> : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </div>
  );
}

/** 「不是这里」：指个地方、说一句，或让 AI 再找一遍 */
export function NotHere(p: {
  r: RequestView;
  world: RequestWorld;
  busy: boolean;
  onMove: (to: { place?: string; text?: string }) => void;
}) {
  const t = useT();
  return (
    <div className="col g10 rq-ask">
      <div className="f13 t2">{t('request.not_here.ask')}</div>
      <Where
        autoFocus
        places={placesFor(p.r, p.world.places).filter((x) => x.id !== p.r.place?.project_id)}
        busy={p.busy}
        onPlace={(place) => p.onMove({ place })}
        onSay={(text) => p.onMove({ text })}
      >
        <button
          type="button"
          className="f12 w6 wb-link rv-plain"
          disabled={p.busy}
          onClick={() => p.onMove({})}
        >
          {t('request.not_here.again')}
        </button>
      </Where>
    </div>
  );
}

// ---------- 没找到、问一句、额度用完、没设置模型、请人看 ----------

export function AskBlock(p: {
  r: RequestView;
  world: RequestWorld;
  onNext: (r: RequestView) => void;
}) {
  const t = useT();
  const { r, world: w } = p;
  const { busy, error, run } = useRun();
  const [say, setSay] = useState(false);
  useEffect(() => setSay(false), [r.id, r.rev]);
  const next = (what: () => Promise<RequestView>) =>
    void run(async () => {
      p.onNext(await what());
      w.onChanged();
    });
  const answer = (to: { place?: string; text?: string }) => next(() => w.calls.answer(r, to));
  if (r.progress) return <Progress r={r} />;
  if (r.can.attach && r.attach)
    return (
      <div className="col g10 rq-block">
        <AttachCard
          repo={r.attach.repo}
          busy={busy}
          onAnswer={(accept) => next(() => w.calls.attachRepo(r, accept))}
        />
        {error ? <div className="wb-err">{error}</div> : null}
      </div>
    );
  const places = placesFor(r, w.places);
  const offered = (r.question?.candidates ?? []).filter((c) => w.placeName(c.project_id));
  // asked for the first time: what fits a little, each with its reason; then anything else
  const choose = r.status === 'asking' && offered.length > 0 && !say;
  const handed = r.reason === 'handed_over';
  const noModel = r.reason === 'no_model';
  const spent = r.reason === 'quota' || r.reason === 'used_up';
  const idle = noModel || spent;
  const note = handed ? (
    <Warn icon={SearchIcon}>
      {t('request.wait.handed', { name: r.created_by ? w.nameOf(r.created_by) : '' })}
    </Warn>
  ) : spent ? (
    <Warn icon={ClockIcon}>{t(`request.wait.${r.reason}`)}</Warn>
  ) : noModel ? (
    <Warn icon={WarnIcon}>
      {t('request.wait.no_model')}
      {w.onModelSettings ? (
        <button type="button" className="w6 wb-link rv-plain" onClick={w.onModelSettings}>
          {t('request.wait.to_settings')}
        </button>
      ) : null}
    </Warn>
  ) : r.attach?.state === 'no_build' ? (
    <Warn icon={WarnIcon}>
      <WithRepo say="request.attach.no_build" repo={r.attach.repo} />
    </Warn>
  ) : r.reason === 'failed' || r.reason === 'skipped_transient' ? (
    <Warn icon={WarnIcon}>{t(`request.wait.${r.reason}`)}</Warn>
  ) : (
    <Warn icon={SearchIcon}>{whyWaiting(t, r, w)}</Warn>
  );
  const helper = r.helper;
  const extra =
    r.can.restart && (handed || r.reason === 'failed') ? (
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-pri"
        disabled={busy}
        onClick={() => next(() => w.calls.restart(r))}
      >
        {t(handed ? 'request.restart' : 'request.restart.again')}
      </button>
    ) : helper ? (
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-pri"
        disabled={busy}
        onClick={() => next(() => w.calls.handOver(r))}
      >
        {t('request.hand_over', { name: helper.name })}
      </button>
    ) : null;
  return (
    <div className="col g10 rq-block">
      {note}
      {!r.can.answer ? null : choose ? (
        <>
          {offered.map((c) => (
            <div key={c.project_id} className="row g8 rq-other">
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f13 w6">{w.placeName(c.project_id)}</span>
                <span className="f12 t3">{c.why}</span>
              </div>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={busy}
                onClick={() => answer({ place: c.project_id })}
              >
                {t('request.here')}
              </button>
            </div>
          ))}
          <div className="row g8">
            <button type="button" className="f12 w6 wb-link rv-plain" onClick={() => setSay(true)}>
              {t('request.none')}
            </button>
            <span className="grow" />
            {extra}
          </div>
        </>
      ) : (
        <>
          {idle || !places.length ? (
            <div className="f13 t2">{t(places.length ? 'request.pick' : 'request.no_place')}</div>
          ) : null}
          <Where
            key={String(say)}
            autoFocus={say}
            places={places}
            busy={busy}
            onPlace={(place) => answer({ place })}
            onSay={idle ? null : (text) => answer({ text })}
          >
            {extra}
          </Where>
        </>
      )}
      {error ? <div className="wb-err">{error}</div> : null}
    </div>
  );
}

/** 请人来看以后，提单人看得到的（第 38 条）：五种进度，别的不说 */
function Progress({ r }: { r: RequestView }) {
  const t = useT();
  const name = r.handed_to?.name ?? '';
  const s = r.progress!;
  if (s === 'looking')
    return (
      <div className="col g10 rq-block">
        <Going title={t('request.pg.looking', { name })} sub={t('request.pg.looking.sub')} />
      </div>
    );
  return (
    <div className="col g10 rq-block">
      <Done
        title={t('request.pg.seen', { name })}
        sub={r.handed_to?.at ? shortTime(r.handed_to.at, t) : undefined}
      />
      {s === 'done' || s === 'dropped' ? (
        <Done title={t(`request.pg.${s}`)} />
      ) : (
        <Going title={t(`request.pg.${s}`)} sub={t(`request.pg.${s}.sub`)} />
      )}
    </div>
  );
}

// ---------- 对话里的结果卡（第 43 条） ----------

export function RequestCard(p: { id: string; world: RequestWorld }) {
  const t = useT();
  const { world: w } = p;
  const [r, setR] = useRequest(w, p.id);
  const { busy, error, run } = useRun();
  const [asking, setAsking] = useState(false);
  useEffect(() => setAsking(false), [r?.rev]);
  const place = useFoundPlace(w, r);
  if (!r) return null;
  const state = requestState(t, r);
  const joined = r.joined;
  const found = !joined && !!r.ticket && !!r.place;
  const code = r.evidence.find((e) => e.kind === 'code');
  const why = whyHere(t, r.evidence);
  const other = r.place && !r.place.sure ? r.others.find((o) => w.placeName(o.project_id)) : null;
  const move = (to: { place?: string; text?: string }) =>
    void run(async () => {
      setR(await w.calls.notHere(r, to));
      w.onChanged();
    });
  const forget = () => void run(async () => setR(await w.calls.forget(r)));
  const split = () =>
    void run(async () => {
      setR(await w.calls.split(r));
      w.onChanged();
    });
  const doing = r.ticket && w.taskOf?.(r.ticket.id);
  return (
    <div className="card col g10 rq-card">
      <div className="row g8">
        <span className="f14 w7 grow ell">{r.ticket?.title ?? r.title}</span>
        <Pill tone={state.tone} style={{ height: 24 }}>
          {state.text}
        </Pill>
      </div>
      {r.status === 'finding' ? (
        <Finding r={r} />
      ) : joined ? (
        <Row
          icon={<UsersIcon className="is-on" width={14} height={14} strokeWidth={2.4} />}
          title={
            joined.together
              ? t('same.together', { no: r.ticket?.no ?? '' })
              : saidBefore(t, joined, state.text)
          }
          sub={t(r.files.length ? 'same.said.sub_files' : 'same.said.sub')}
          end={
            r.can.split ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={busy}
                onClick={split}
              >
                {t('same.not')}
              </button>
            ) : null
          }
        />
      ) : found ? (
        <>
          <Added r={r} me={w.me} />
          {r.moved ? (
            <Done
              title={t(r.moved.by === 'ai' ? 'request.found.moved_ai' : 'request.found.moved', {
                place,
              })}
              sub={t('request.found.still', { at: shortTime(r.moved.at, t), no: r.ticket!.no })}
            />
          ) : null}
          <Learnt r={r} place={place} busy={busy} onForget={forget} />
          {code ? <CodeFound e={code} /> : null}
          {why ? (
            <div className="f13 t2 rq-why">{t('request.found.where', { place, why })}</div>
          ) : null}
          {other && r.can.move ? (
            <div className="row g8 rq-other">
              <span className="f13 grow">
                {t('request.other_place', {
                  place: w.placeName(other.project_id),
                  why: other.why,
                })}
              </span>
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-sec"
                disabled={busy}
                onClick={() => move({ place: other.project_id })}
              >
                {t('request.switch', { place: w.placeName(other.project_id) })}
              </button>
            </div>
          ) : null}
        </>
      ) : r.ticket ? null : (
        <AskBlock r={r} world={w} onNext={setR} />
      )}
      {doing ? (
        <TaskLine
          title=""
          task={doing.task}
          onOpen={w.onOpenTask && (() => w.onOpenTask!(doing.id))}
        />
      ) : null}
      {r.ticket ? (
        <div className="row g8 rq-foot">
          <span className="f12 t3 grow">{r.ticket.no}</span>
          {r.can.move ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-sec"
              aria-expanded={asking}
              disabled={busy}
              onClick={() => setAsking(!asking)}
            >
              {t('request.not_here')}
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-sec"
            onClick={() => w.onOpenTicket(r.ticket!.id)}
          >
            {t('request.go')}
          </button>
        </div>
      ) : null}
      {asking && r.can.move ? <NotHere r={r} world={w} busy={busy} onMove={move} /> : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </div>
  );
}

/** 主对话右栏：最近说的这张走到哪了，用上了记住的哪几条 */
export function RequestRail(p: { id: string; world: RequestWorld }) {
  const t = useT();
  const { world: w } = p;
  const [r] = useRequest(w, p.id);
  const place = useFoundPlace(w, r);
  if (!r || r.progress) return null;
  const s = r.ticket?.status;
  const over = s === 'in_review' || s === 'approved' || s === 'done';
  const halted =
    s === 'needs_help'
      ? t('request.st.needs_help')
      : r.ticket?.no_credit
        ? t('wb.status.no_credit')
        : null;
  type Dot = 'done' | 'now' | 'ask' | 'next';
  const steps: { dot: Dot; title: string; sub: string }[] = [
    { dot: 'done', title: t('request.rail.heard'), sub: r.ticket?.title ?? r.title },
    r.joined && r.ticket
      ? {
          dot: 'done',
          title: t('same.rail.step'),
          sub: t(r.joined.together ? 'same.together' : 'same.rail.step.sub', {
            no: r.ticket.no,
          }),
        }
      : r.ticket
        ? {
            dot: 'done',
            title: t('request.rail.find'),
            sub: r.place?.took_sec
              ? t('request.rail.found', { place, n: r.place.took_sec })
              : place,
          }
        : r.status === 'finding'
          ? r.looking?.for === 'same'
            ? { dot: 'now', title: t('same.finding'), sub: t('same.finding.sub') }
            : { dot: 'now', title: t('request.rail.finding'), sub: t('request.finding.start') }
          : {
              dot: 'ask',
              title: t('request.rail.find'),
              sub: t(
                r.can.attach
                  ? 'request.rail.attach'
                  : r.attach?.state === 'no_build'
                    ? 'request.rail.no_build'
                    : 'request.rail.not_found',
              ),
            },
    {
      dot: over ? 'done' : halted ? 'ask' : r.ticket ? 'now' : 'next',
      title: t(over ? 'request.rail.fixed' : 'request.rail.fix'),
      sub: halted ?? t('request.rail.fix.sub'),
    },
    {
      dot: s === 'in_review' ? 'now' : over ? 'done' : 'next',
      title: t('request.rail.see'),
      sub: t('request.rail.see.sub'),
    },
  ];
  const COLOR: Record<Dot, string> = {
    done: 'var(--green)',
    now: 'var(--teal)',
    ask: 'var(--orange)',
    next: 'var(--text-3)',
  };
  const used = r.evidence.filter((e) => e.kind === 'lesson');
  return (
    <>
      <div className="card aic-mini">
        <div className="wb-mini">{t('request.rail.title')}</div>
        {steps.map((x, i) => (
          <div key={i} className="wb-tl">
            <div className="wb-tl-rail">
              <span className="wb-tl-bul" style={{ background: COLOR[x.dot] }} />
              {i < steps.length - 1 ? <i /> : null}
            </div>
            <div
              className="grow"
              style={{ minWidth: 0, ...(i < steps.length - 1 ? { paddingBottom: 8 } : {}) }}
            >
              <div className="f13 w6">{x.title}</div>
              <div className="f12 t3 ell">{x.sub}</div>
            </div>
          </div>
        ))}
      </div>
      {used.length ? (
        <div className="card aic-mini">
          <div className="wb-mini">{t('request.rail.used')}</div>
          {used.map((e) => (
            <Fragment key={e.ref}>
              <div className="f13">{e.label}</div>
              {e.by ? (
                <div className="f12 t3">{t('request.rail.taught', { name: e.by })}</div>
              ) : null}
            </Fragment>
          ))}
        </div>
      ) : null}
    </>
  );
}
