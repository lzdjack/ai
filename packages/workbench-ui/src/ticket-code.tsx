// The ticket's 代码改动 tab (design PC-代码改动): the round's change per repository, against where the
// fix started or the round before, from the snapshots the executor uploaded with the delivery.
import type {
  AssistantActionView,
  DiffFile,
  DiffSnapshot,
  RoundRecord,
  TicketAiThread,
} from '@cloudcraft/core-protocol';
import {
  ArrowUpIcon,
  Avatar,
  BranchIcon,
  Button,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FolderIcon,
  LockIcon,
  RefreshIcon,
  ScrollArea,
  Seg,
  SparkleOutlineIcon,
  UndoIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { ConfirmCard } from './assistant-card.tsx';
import { diffBlocks, splitRows, type DiffLine } from './diff-map.ts';
import { errText } from './onboarding-parts.tsx';
import { aiMessageVM, shortTime } from './ticket-map.ts';
import type { DoubtVM } from './types.ts';
import {
  Checkbox,
  CodeText,
  FileMark,
  Missing,
  Nothing,
  positionOf,
  rangeOf,
  useFiles,
  type CodeLocation,
  type ReviewCalls,
} from './review-parts.tsx';

export type DiffBase = 'base' | 'prev';

interface TreeFile {
  key: string;
  repo: string;
  path: string;
  status: DiffFile['status'];
  /** null while the snapshot is not there: the delivery still names the file */
  diff: DiffFile | null;
}

interface TreeRepo {
  repo: string;
  from: string;
  to: string;
  state: 'ok' | 'loading' | 'missing' | 'failed' | 'new';
  files: TreeFile[];
}

export function useTree(r: RoundRecord, vs: DiffBase, calls: ReviewCalls): TreeRepo[] {
  const got = useFiles<DiffSnapshot>(
    r.repos.map((x) => (vs === 'base' ? x.base_diff : x.prev_diff)),
    calls.json,
  );
  return r.repos.map((x) => {
    const id = vs === 'base' ? x.base_diff : x.prev_diff;
    const snap = id ? (got[id] ?? 'loading') : null;
    const ready = snap !== null && typeof snap !== 'string' ? snap : null;
    const facts = vs === 'base' ? x.files : [];
    return {
      repo: x.repo,
      from: (vs === 'base' ? x.base_sha : x.prev_sha) ?? '',
      to: x.head_sha,
      state: ready
        ? 'ok'
        : snap === 'loading'
          ? 'loading'
          : snap === 'failed'
            ? 'failed'
            : vs === 'prev' && !x.prev_sha
              ? 'new'
              : 'missing',
      files: ready
        ? ready.files.map((f) => ({
            key: `${x.repo}/${f.path}`,
            repo: x.repo,
            path: f.path,
            status: f.status,
            diff: f,
          }))
        : facts.map((f) => ({
            key: `${x.repo}/${f.slice(2)}`,
            repo: x.repo,
            path: f.slice(2),
            status: (f[0] === 'A' || f[0] === 'D' ? f[0] : 'M') as DiffFile['status'],
            diff: null,
          })),
    };
  });
}

const lineKey = (l: DiffLine) => `${l.old ?? ''}:${l.new ?? ''}`;

/** A question asked from picked lines: the thread's message and what the caller typed. */
export interface LineQuestion {
  id: string;
  text: string;
}

/** The ticket's AI, asked from picked lines (02「PC 改动页选中几行问本单 AI」). */
export interface LineAi {
  thread: TicketAiThread | null;
  /** the caller's name, on their questions */
  me: string;
  /** asks the ticket's AI; the conversation right after */
  ask: (text: string) => Promise<TicketAiThread | void>;
  onResolve: (a: AssistantActionView, decision: 'confirm' | 'cancel') => Promise<void>;
  onExpire: () => void;
  /** what each place asked, while the ticket is open: "<round>:<file>:<first>~<last>" → questions */
  asked: Record<string, LineQuestion[]>;
  onAsked: (place: string, questions: LineQuestion[]) => void;
}
const sign = (l: DiffLine | null) => (l?.kind === 'add' ? '+' : l?.kind === 'del' ? '−' : '');
const cls = (l: DiffLine | null) => (!l ? ' is-emp' : l.kind === 'ctx' ? '' : ` is-${l.kind}`);

export function TicketCode(p: {
  record: RoundRecord;
  calls: ReviewCalls;
  vs: DiffBase;
  onVs: (v: DiffBase) => void;
  /** picks another round, drawn first in the bar */
  roundPick: ReactNode;
  /** open on this file ("<repo>/<path>"), when the round has it */
  file?: string | null;
  /** and pick this line of it (a doubt of 独立复核 was clicked) */
  line?: number | null;
  /** 独立复核's doubts of this round: 「疑点 N」 on the lines they name */
  doubts?: DoubtVM[] | undefined;
  /** the caller reviews this round: a line can go with the send-back */
  attached: CodeLocation | null;
  onAttach?: (l: CodeLocation | null) => void;
  /** asking the ticket's AI about picked lines */
  ai?: LineAi | undefined;
  onMark: (key: string, seen: boolean) => void;
  onFullFile: (key: string, line: number | null) => void;
}) {
  const t = useT();
  const r = p.record;
  const vs = r.prev_round_no === null ? 'base' : p.vs;
  const tree = useTree(r, vs, p.calls);
  const files = tree.flatMap((x) => x.files);
  const [picked, setPicked] = useState<string | null>(p.file ?? null);
  const [view, setView] = useState<'split' | 'unified'>('unified');
  const file = files.find((f) => f.key === picked) ?? files[0] ?? null;
  const repo = tree.find((x) => x.repo === file?.repo) ?? tree[0];
  const seen = new Set(r.seen);
  const seenCount = files.filter((f) => seen.has(`file:${f.key}`)).length;
  // opening a file counts as having looked at it; unticking 「已看」 on it holds until it is opened again
  const seenNow = useRef(seen);
  seenNow.current = seen;
  const onMark = useRef(p.onMark);
  onMark.current = p.onMark;
  const openKey = file?.key;
  useEffect(() => {
    if (openKey && !seenNow.current.has(`file:${openKey}`)) onMark.current(openKey, true);
  }, [openKey, vs, r.round_no]);
  if (!r.repos.length)
    return (
      <Nothing
        title={t(r.delivered_at ? 'rv.code.concluded' : 'rv.code.none')}
        hint={t(r.delivered_at ? 'rv.code.concluded_hint' : 'rv.code.none_hint')}
      />
    );
  return (
    <>
      <div className="row g10 rv-toolbar">
        {p.roundPick}
        {repo ? (
          <span className="rv-chip is-sha">
            <BranchIcon width={13} height={13} />
            <span className="mono">{repo.from.slice(0, 7) || '—'}</span>→
            <span className="mono" style={{ color: 'var(--text)' }}>
              {repo.to.slice(0, 7)}
            </span>
          </span>
        ) : null}
        {r.prev_round_no !== null ? (
          <Seg
            size="sm"
            value={vs}
            onChange={p.onVs}
            items={[
              { key: 'base', label: t('rv.code.vs_base') },
              { key: 'prev', label: t('rv.code.vs_prev') },
            ]}
          />
        ) : null}
        <Seg
          size="sm"
          value={view}
          onChange={setView}
          items={[
            { key: 'split', label: t('rv.code.split') },
            { key: 'unified', label: t('rv.code.unified') },
          ]}
        />
        <span className="grow" />
        {p.onAttach || p.ai ? (
          <span className="f12 t3 ell">{t(p.onAttach ? 'rv.code.hint' : 'rv.code.hint_ask')}</span>
        ) : null}
      </div>
      <div className="row grow rv-code">
        <div className="col rv-tree">
          <ScrollArea className="grow" style={{ minHeight: 0 }}>
            {tree.map((x) => (
              <div key={x.repo} className="col rv-tree-repo">
                <div className="row g6 rv-tree-hd">
                  <FolderIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
                  <span className="f12 w6 grow ell">{x.repo}</span>
                  {x.files.length ? (
                    <span className="f11 t3">{t('rv.code.files', { n: x.files.length })}</span>
                  ) : null}
                </div>
                {x.files.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    className={`rv-frow${f.key === file?.key ? ' is-on' : seen.has(`file:${f.key}`) ? ' is-seen' : ''}`}
                    title={f.path}
                    onClick={() => setPicked(f.key)}
                  >
                    <FileMark status={f.status} />
                    <span className="col grow rv-frow-name">
                      <span className="w6 ell">{f.path.split('/').at(-1)}</span>
                      <span className="f11 t3 ell">
                        {f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : ''}
                      </span>
                    </span>
                    {f.diff ? (
                      <>
                        {f.diff.added ? (
                          <span className="f11 num wb-add">+{f.diff.added}</span>
                        ) : null}
                        {f.diff.deleted ? (
                          <span className="f11 num wb-del">−{f.diff.deleted}</span>
                        ) : null}
                      </>
                    ) : null}
                  </button>
                ))}
                {x.state === 'ok' && !x.files.length ? (
                  <span className="f11 t3 rv-tree-note">
                    {vs === 'prev'
                      ? t('rv.code.same', { n: r.prev_round_no! })
                      : t('rv.code.no_change')}
                  </span>
                ) : null}
                {x.state === 'loading' ? (
                  <span className="f11 t3 rv-tree-note">{t('rv.loading')}</span>
                ) : null}
                {x.state === 'missing' || x.state === 'failed' || x.state === 'new' ? (
                  <Missing title={t('rv.code.missing')} icon={<LockIcon width={13} height={13} />}>
                    {t(`rv.code.missing.${x.state === 'missing' ? `${x.state}_${vs}` : x.state}`, {
                      n: r.prev_round_no ?? 0,
                      files: r.repos.find((y) => y.repo === x.repo)!.files.length,
                    })}
                  </Missing>
                ) : null}
              </div>
            ))}
          </ScrollArea>
          {files.length ? (
            <div className="col g6 rv-tree-ft">
              <div className="row rv-tree-ft-row">
                <span className="f12 t2 grow">{t('rv.code.seen')}</span>
                {seenCount === files.length ? (
                  <span className="row g4 f12 w6 rv-seen-all">
                    <CheckIcon width={12} height={12} />
                    {t('rv.code.seen_all', { n: files.length })}
                  </span>
                ) : (
                  <>
                    <span className="f12 w6 num">
                      {seenCount} / {files.length}
                    </span>
                    <button
                      type="button"
                      className="row g4 rv-read-all"
                      onClick={() => {
                        for (const f of files)
                          if (!seen.has(`file:${f.key}`)) p.onMark(f.key, true);
                      }}
                    >
                      <CheckIcon width={12} height={12} />
                      {t('rv.code.read_all')}
                    </button>
                  </>
                )}
              </div>
              <span className={`rv-progress${seenCount === files.length ? ' is-done' : ''}`}>
                <i style={{ width: `${(seenCount / files.length) * 100}%` }} />
              </span>
            </div>
          ) : null}
        </div>
        {file ? (
          <FileDiff
            key={`${vs}:${r.round_no}:${file.key}`}
            file={file}
            view={view}
            seen={seen.has(`file:${file.key}`)}
            onSeen={(v) => p.onMark(file.key, v)}
            attached={p.attached}
            onAttach={p.onAttach}
            ai={p.ai}
            round={r.round_no}
            onFullFile={(line) => p.onFullFile(file.key, line)}
            focus={file.key === p.file ? (p.line ?? null) : null}
            tags={tagsOf(p.doubts, file.key)}
          />
        ) : (
          <Nothing
            title={t(
              tree.some((x) => x.state === 'loading')
                ? 'rv.loading'
                : tree.every((x) => x.state === 'ok')
                  ? vs === 'prev'
                    ? 'rv.code.same'
                    : 'rv.code.no_change'
                  : 'rv.code.missing',
              { n: r.prev_round_no ?? 0 },
            )}
            hint=""
          />
        )}
      </div>
    </>
  );
}

/** new line → the numbers of the doubts on it */
function tagsOf(doubts: DoubtVM[] | undefined, key: string) {
  const m = new Map<number, number[]>();
  for (const d of doubts ?? [])
    if (d.file === key && d.line !== null) m.set(d.line, [...(m.get(d.line) ?? []), d.no]);
  return m;
}

function FileDiff(p: {
  focus: number | null;
  tags: Map<number, number[]>;
  file: TreeFile;
  view: 'split' | 'unified';
  seen: boolean;
  onSeen: (v: boolean) => void;
  attached: CodeLocation | null;
  onAttach?: ((l: CodeLocation | null) => void) | undefined;
  ai?: LineAi | undefined;
  round: number;
  onFullFile: (line: number | null) => void;
}) {
  const t = useT();
  const f = p.file;
  const blocks = useMemo(() => (f.diff ? diffBlocks(f.diff) : []), [f.diff]);
  // the file's lines in order with the block each sits in: a pick is a stretch of them
  const flat = useMemo(
    () => blocks.flatMap((b) => b.lines.map((l) => ({ l, block: b }))),
    [blocks],
  );
  const indexOf = useMemo(() => new Map(flat.map((x, i) => [x.l, i])), [flat]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  /** where the pick started and where it ends, as places in `flat` */
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  useEffect(() => setSel(null), [p.view]);
  // a doubt opened this file: unfold its line, pick it, bring it into view
  const lines = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.focus === null) return;
    const i = flat.findIndex((x) => x.l.new === p.focus);
    if (i < 0) return;
    const b = flat[i]!.block;
    if (b.kind !== 'lines') setOpen((o) => new Set(o).add(b.id));
    setSel({ a: i, b: i });
    requestAnimationFrame(() =>
      lines.current?.querySelector('.rv-cl.is-sel')?.scrollIntoView({ block: 'center' }),
    );
  }, [flat, p.focus]);
  const lo = sel ? Math.min(sel.a, sel.b) : -1;
  const hi = sel ? Math.max(sel.a, sel.b) : -1;
  // a folded block in the middle of a pick is not part of it
  const picked = flat
    .slice(Math.max(lo, 0), hi + 1)
    .filter((x) => x.block.kind === 'lines' || open.has(x.block.id));
  const last = picked.length ? indexOf.get(picked.at(-1)!.l)! : -1;
  const isSel = (l: DiffLine | null) => {
    const i = l ? indexOf.get(l) : undefined;
    return i !== undefined && i >= lo && i <= hi;
  };
  // like an editor: drag over lines, or click one and shift-click another; a click alone picks one.
  // The browser's own selection stays, so the code can still be copied.
  const rowOf = (n: Node | null) =>
    (n instanceof Element ? n : (n?.parentElement ?? null))?.closest<HTMLElement>('[data-i]') ??
    null;
  const onUp = (e: ReactMouseEvent) => {
    if (e.button !== 0) return;
    const row = rowOf(e.target as Node);
    const s = window.getSelection();
    if (e.shiftKey && sel && row) {
      s?.removeAllRanges();
      setSel({ a: sel.a, b: Number(row.dataset.i) });
      return;
    }
    if (s && !s.isCollapsed) {
      const x = rowOf(s.anchorNode);
      const y = rowOf(s.focusNode);
      if (x && y && lines.current?.contains(x) && lines.current.contains(y))
        setSel({ a: Number(x.dataset.i), b: Number(y.dataset.i) });
      return;
    }
    if (!row) return;
    const i = Number(row.dataset.i);
    setSel(sel && sel.a === i && sel.b === i ? null : { a: i, b: i });
  };
  const tag = (l: DiffLine | null) =>
    l?.new != null
      ? p.tags.get(l.new)?.map((n) => (
          <span key={n} className="cc-tag cc-tag-o rv-doubt-tag">
            {t('wb.second.tag', { n })}
          </span>
        ))
      : null;
  const card = picked.length ? (
    <LineCard
      key={`${lo}~${hi}`}
      file={f}
      lines={picked.map((x) => x.l)}
      round={p.round}
      attached={p.attached}
      onAttach={p.onAttach}
      ai={p.ai}
      onClose={() => setSel(null)}
    />
  ) : null;
  const rows = (ls: DiffLine[]) => {
    if (p.view === 'unified')
      return ls.map((l) => {
        const i = indexOf.get(l)!;
        return (
          <div key={i}>
            <div data-i={i} className={`rv-cl${cls(l)}${isSel(l) ? ' is-sel' : ''}`}>
              <span className="n">{l.old}</span>
              <span className="n is-new">{l.new}</span>
              <span className="s">{sign(l)}</span>
              <CodeText path={f.path} text={l.text} />
              {tag(l)}
            </div>
            {i === last ? card : null}
          </div>
        );
      });
    const pairs = splitRows(ls);
    // the card goes under the last row with a picked line, in the block the pick ends in
    let end = -1;
    if (ls.some((l) => indexOf.get(l) === last))
      pairs.forEach(([a, b], k) => {
        if (isSel(a) || isSel(b)) end = k;
      });
    return pairs.map(([a, b], k) => (
      <div key={k}>
        <div className="rv-split">
          {([a, b] as const).map((l, side) => (
            <div
              key={side}
              {...(l ? { 'data-i': indexOf.get(l) } : {})}
              className={`rv-cl${cls(l)}${
                l && isSel(l) && (l.kind !== 'ctx' || side === 1) ? ' is-sel' : ''
              }`}
            >
              <span className="n">{l ? (side ? l.new : l.old) : ''}</span>
              <span className="s">{sign(l)}</span>
              {l ? <CodeText path={f.path} text={l.text} /> : <span className="c" />}
              {side === 1 ? tag(l) : null}
            </div>
          ))}
        </div>
        {k === end ? card : null}
      </div>
    ));
  };
  return (
    <div className="grow col" style={{ minWidth: 0 }}>
      <div className="row g8 rv-file-hd">
        <FileMark status={f.status} />
        <span className="mono f12 w6 ell" title={f.path}>
          {f.path}
        </span>
        {f.diff?.added ? <span className="f12 num wb-add">+{f.diff.added}</span> : null}
        {f.diff?.deleted ? <span className="f12 num wb-del">−{f.diff.deleted}</span> : null}
        <span className="grow" />
        {f.diff?.full ? (
          <button
            type="button"
            className="f12 wb-link rv-plain"
            onClick={() => p.onFullFile(picked.find((x) => x.l.new !== null)?.l.new ?? null)}
          >
            {t(f.status === 'D' ? 'rv.code.full_deleted' : 'rv.code.full')}
          </button>
        ) : null}
        <Checkbox on={p.seen} onChange={p.onSeen} label={t('rv.code.mark')} />
      </div>
      {!f.diff || f.diff.patch === null ? (
        <div className="rv-file-missing">
          <Missing title={t('rv.code.missing')} icon={<LockIcon width={13} height={13} />}>
            {t(`rv.code.file_missing.${f.diff?.not_loaded ?? 'snapshot'}`)}
          </Missing>
        </div>
      ) : (
        <ScrollArea className="grow" style={{ minHeight: 0 }}>
          <div className="rv-lines" ref={lines} onMouseUp={onUp}>
            {blocks.map((b, i) =>
              b.kind === 'lines' || open.has(b.id) ? (
                <div key={b.id}>{rows(b.lines)}</div>
              ) : (
                <div key={b.id} className="row g8 rv-hunk">
                  <span className="grow ell">{b.header}</span>
                  {b.lines.length ? (
                    <button
                      type="button"
                      className="row g6 rv-plain"
                      onClick={() => setOpen(new Set(open).add(b.id))}
                    >
                      <ChevronDownIcon width={12} height={12} />
                      {t(
                        i === 0
                          ? 'rv.code.unfold_up'
                          : i === blocks.length - 1
                            ? 'rv.code.unfold_down'
                            : 'rv.code.unfold',
                        { n: b.lines.length },
                      )}
                    </button>
                  ) : null}
                </div>
              ),
            )}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}

const fileName = (path: string) => path.split('/').at(-1) ?? path;

/** 「选中第 48 行」「选中第 45–49 行」「选中删掉的 2 行」 */
function titleOf(lines: DiffLine[], loc: CodeLocation, t: Translate) {
  if (lines.length === 1)
    return lines[0]!.new !== null
      ? t('rv.code.line', { n: lines[0]!.new })
      : t('rv.code.line_removed', { n: lines[0]!.old! });
  if (!loc.line) return t('rv.code.lines_removed', { n: lines.length });
  return loc.end_line
    ? t('rv.code.lines', { from: loc.line, to: loc.end_line })
    : t('rv.code.line', { n: loc.line });
}

/** What goes before the caller's words: the round, the place and the code (02 M3c-3). */
function prefixOf(round: number, loc: CodeLocation, lines: DiffLine[], t: Translate) {
  const file = fileName(loc.path);
  if (lines.length === 1) {
    const l = lines[0]!;
    const code = l.text.trim().slice(0, 200);
    return l.new === null
      ? t('rv.code.ask_removed', { round, file, code })
      : t('rv.code.ask_line', { round, at: positionOf(loc), code });
  }
  let code = lines
    .map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '} ${l.text}`)
    .join('\n');
  if (code.length > 1200) code = `${code.slice(0, 1200)}\n…`;
  return loc.line
    ? t('rv.code.ask_lines', { round, at: positionOf(loc), n: lines.length, code })
    : t('rv.code.ask_lines_removed', { round, file, n: lines.length, code });
}

/** Under the picked lines: ask the ticket's AI about them, take them along when the round is sent back. */
function LineCard(p: {
  file: TreeFile;
  lines: DiffLine[];
  round: number;
  attached: CodeLocation | null;
  onAttach?: ((l: CodeLocation | null) => void) | undefined;
  ai?: LineAi | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const loc = rangeOf(p.file.repo, p.file.path, p.file.status, p.lines);
  const one = p.lines.length === 1;
  const gone = p.lines.every((l) => l.new === null);
  const on =
    !!p.attached &&
    p.attached.repo === loc.repo &&
    p.attached.path === loc.path &&
    p.attached.line === loc.line &&
    p.attached.end_line === loc.end_line &&
    p.attached.text === loc.text;
  const ai = p.ai;
  const place = `${p.round}:${p.file.key}:${lineKey(p.lines[0]!)}~${lineKey(p.lines.at(-1)!)}`;
  const asked = ai?.asked[place] ?? [];
  const busy = !!ai?.thread?.busy;
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (q: string, instead?: string) => {
    const words = q.trim();
    if (!ai || !words || busy || sending) return;
    setSending(true);
    setError(null);
    try {
      const thread = await ai.ask(`${prefixOf(p.round, loc, p.lines, t)}${words}`);
      const id = thread ? thread.items.filter((m) => m.role === 'user').at(-1)?.id : undefined;
      if (id) ai.onAsked(place, [...asked.filter((x) => x.id !== instead), { id, text: words }]);
      setText('');
    } catch (e) {
      setError(errText(e));
    } finally {
      setSending(false);
    }
  };
  const items = ai?.thread?.items ?? [];
  const talk = asked.flatMap((q) => {
    const i = items.findIndex((m) => m.id === q.id);
    if (i < 0) return [];
    const next = items[i + 1];
    const a = next?.role === 'assistant' ? aiMessageVM(next, t) : null;
    return [{ q, at: shortTime(items[i]!.created_at, t), a: a?.kind === 'ai' ? a : null }];
  });
  const why = t(
    one
      ? gone
        ? 'rv.code.why_removed'
        : 'rv.code.why_line'
      : gone
        ? 'rv.code.why_removed_lines'
        : 'rv.code.why_lines',
  );
  return (
    <div className="rv-thread">
      <div className="row g8">
        <span className="f13 w6" style={{ flex: 'none' }}>
          {titleOf(p.lines, loc, t)}
        </span>
        {one ? (
          <span className="mono f12 t2 grow ell">{loc.text}</span>
        ) : (
          <span className="f12 t3 grow ell">
            {t('rv.code.lines_note', { n: p.lines.length, file: fileName(p.file.path) })}
          </span>
        )}
        <button type="button" className="f12 t3 rv-plain" onClick={p.onClose}>
          {t('rv.code.unpick')}
        </button>
      </div>
      {ai
        ? talk.map(({ q, at, a }, k) => (
            <div key={q.id} className="rv-qa">
              <div className="row g8">
                <Avatar name={ai.me} label={ai.me.slice(0, 1)} size={22} fontSize={10} />
                <span className="f13 grow" style={{ minWidth: 0 }}>
                  {q.text}
                </span>
                <span className="f11 t3" style={{ flex: 'none' }}>
                  {at}
                </span>
              </div>
              <div className="row g8 rv-qa-a">
                <span className="wb-aiav rv-aiav">
                  <SparkleOutlineIcon width={12} height={12} />
                </span>
                <div className="col grow" style={{ minWidth: 0 }}>
                  {!a || a.state === 'pending' ? (
                    <span className="row g8 f13 t3">
                      <span className="cc-spinner cc-spinner-sm" />
                      {t(one ? 'rv.code.ai_thinking' : 'rv.code.ai_thinking_lines')}
                    </span>
                  ) : a.state === 'failed' ? (
                    <>
                      <span className="f13 rv-qa-err">{a.text}</span>
                      {k === talk.length - 1 && !busy ? (
                        <div className="row" style={{ marginTop: 8 }}>
                          <Button
                            size="sm"
                            className="rv-ask-btn"
                            disabled={sending}
                            onClick={() => void send(q.text, q.id)}
                          >
                            <RefreshIcon width={13} height={13} />
                            {t('rv.code.ask_again')}
                          </Button>
                        </div>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <div className="f13 t2 rv-qa-text">{a.text}</div>
                      {a.sources.length ? (
                        <div className="f12 t3" style={{ marginTop: 2 }}>
                          {t('wb.ai.sources')}
                          {a.sources.map((c) => c.label).join(' · ')}
                        </div>
                      ) : null}
                      {a.card ? (
                        <div className="rv-qa-card">
                          <ConfirmCard
                            key={a.card.id}
                            action={a.card}
                            onResolve={(d) => ai.onResolve(a.card!, d)}
                            onExpire={ai.onExpire}
                          />
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </div>
          ))
        : null}
      {ai ? (
        <div className={`rv-ask${talk.length ? ' is-in' : ''}`}>
          <input
            value={text}
            maxLength={600}
            disabled={busy || sending}
            placeholder={t(
              busy
                ? 'wb.ai.placeholder_busy'
                : talk.length
                  ? 'rv.code.ask_ph_more'
                  : one
                    ? 'rv.code.ask_ph'
                    : 'rv.code.ask_ph_lines',
            )}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void send(text);
            }}
          />
          <button
            type="button"
            className="rv-ask-send"
            aria-label={t('wb.ai.send')}
            disabled={busy || sending || !text.trim()}
            onClick={() => void send(text)}
          >
            <ArrowUpIcon width={13} height={13} />
          </button>
        </div>
      ) : null}
      {error ? (
        <div className="f12 rv-qa-err" style={{ marginTop: 6 }}>
          {error}
        </div>
      ) : null}
      <div className="row g8" style={{ marginTop: 10 }}>
        {ai && !talk.length ? (
          <Button
            size="sm"
            className="rv-ask-btn"
            disabled={busy || sending}
            onClick={() => void send(why)}
          >
            <SparkleOutlineIcon width={13} height={13} />
            {why}
          </Button>
        ) : null}
        <Button
          size="sm"
          onClick={() =>
            void navigator.clipboard?.writeText(
              `${p.file.path}${loc.line ? `:${loc.line}` : ''}${loc.end_line ? `-${loc.end_line}` : ''}\n${p.lines
                .map((l) => l.text)
                .join('\n')}`,
            )
          }
        >
          <CopyIcon width={13} height={13} />
          {t('rv.code.copy_ref')}
        </Button>
        {p.onAttach ? (
          <Button size="sm" variant="red" onClick={() => p.onAttach!(on ? null : loc)}>
            <UndoIcon width={13} height={13} />
            {t(on ? 'rv.code.detach' : 'rv.code.attach')}
          </Button>
        ) : null}
        <span className="grow" />
        {on ? <span className="f12 t3">{t('rv.code.attached_note')}</span> : null}
      </div>
    </div>
  );
}
