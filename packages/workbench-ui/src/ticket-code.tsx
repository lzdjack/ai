// The ticket's 代码改动 tab (design PC-代码改动): the round's change per repository, against where the
// fix started or the round before, from the snapshots the executor uploaded with the delivery.
import type { DiffFile, DiffSnapshot, RoundRecord } from '@cloudcraft/core-protocol';
import {
  BranchIcon,
  Button,
  ChevronDownIcon,
  CopyIcon,
  FolderIcon,
  LockIcon,
  ScrollArea,
  Seg,
  UndoIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { diffBlocks, splitRows, type DiffLine } from './diff-map.ts';
import type { DoubtVM } from './types.ts';
import {
  Checkbox,
  CodeText,
  FileMark,
  locationOf,
  Missing,
  Nothing,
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
        {p.onAttach ? <span className="f12 t3 ell">{t('rv.code.hint')}</span> : null}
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
                    className={`rv-frow${f.key === file?.key ? ' is-on' : ''}`}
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
              <div className="row">
                <span className="f12 t2 grow">{t('rv.code.seen')}</span>
                <span className="f12 w6 num">
                  {seenCount} / {files.length}
                </span>
              </div>
              <span className="rv-progress">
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
  onAttach?: (l: CodeLocation | null) => void;
  onFullFile: (line: number | null) => void;
}) {
  const t = useT();
  const f = p.file;
  const blocks = useMemo(() => (f.diff ? diffBlocks(f.diff) : []), [f.diff]);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [sel, setSel] = useState<DiffLine | null>(null);
  const selKey = sel ? lineKey(sel) : null;
  useEffect(() => setSel(null), [p.view]);
  // a doubt opened this file: unfold its line, pick it, bring it into view
  const lines = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (p.focus === null) return;
    const b = blocks.find((x) => x.lines.some((l) => l.new === p.focus));
    if (!b) return;
    if (b.kind !== 'lines') setOpen((o) => new Set(o).add(b.id));
    setSel(b.lines.find((l) => l.new === p.focus)!);
    requestAnimationFrame(() =>
      lines.current?.querySelector('.rv-cl.is-sel')?.scrollIntoView({ block: 'center' }),
    );
  }, [blocks, p.focus]);
  const tag = (l: DiffLine | null) =>
    l?.new != null
      ? p.tags.get(l.new)?.map((n) => (
          <span key={n} className="cc-tag cc-tag-o rv-doubt-tag">
            {t('wb.second.tag', { n })}
          </span>
        ))
      : null;
  const card = sel ? (
    <LineCard
      file={f}
      line={sel}
      attached={p.attached}
      onAttach={p.onAttach}
      onClose={() => setSel(null)}
    />
  ) : null;
  const pick = (l: DiffLine | null) => l && setSel(lineKey(l) === selKey ? null : l);
  const rows = (lines: DiffLine[]) =>
    p.view === 'unified'
      ? lines.map((l, i) => (
          <div key={i}>
            <div
              className={`rv-cl${cls(l)}${lineKey(l) === selKey ? ' is-sel' : ''}`}
              onClick={() => pick(l)}
            >
              <span className="n">{l.old}</span>
              <span className="n is-new">{l.new}</span>
              <span className="s">{sign(l)}</span>
              <CodeText path={f.path} text={l.text} />
              {tag(l)}
            </div>
            {lineKey(l) === selKey ? card : null}
          </div>
        ))
      : splitRows(lines).map(([a, b], i) => (
          <div key={i}>
            <div className="rv-split">
              {([a, b] as const).map((l, side) => (
                <div
                  key={side}
                  className={`rv-cl${cls(l)}${l && l.kind !== 'ctx' && lineKey(l) === selKey ? ' is-sel' : ''}${
                    l?.kind === 'ctx' && side === 1 && lineKey(l) === selKey ? ' is-sel' : ''
                  }`}
                  onClick={() => pick(l)}
                >
                  <span className="n">{l ? (side ? l.new : l.old) : ''}</span>
                  <span className="s">{sign(l)}</span>
                  {l ? <CodeText path={f.path} text={l.text} /> : <span className="c" />}
                  {side === 1 ? tag(l) : null}
                </div>
              ))}
            </div>
            {[a, b].some((l) => l && lineKey(l) === selKey) ? card : null}
          </div>
        ));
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
            onClick={() => p.onFullFile(sel?.new ?? null)}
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
          <div className="rv-lines" ref={lines}>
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

/** Under a picked line: take it along when the round is sent back. */
function LineCard(p: {
  file: TreeFile;
  line: DiffLine;
  attached: CodeLocation | null;
  onAttach?: (l: CodeLocation | null) => void;
  onClose: () => void;
}) {
  const t = useT();
  const loc = locationOf(p.file.repo, p.file.path, p.file.status, p.line);
  const on =
    !!p.attached &&
    p.attached.repo === loc.repo &&
    p.attached.path === loc.path &&
    p.attached.line === loc.line &&
    p.attached.text === loc.text;
  return (
    <div className="rv-thread">
      <div className="row g8">
        <span className="f13 w6">
          {p.line.new !== null
            ? t('rv.code.line', { n: p.line.new })
            : t('rv.code.line_removed', { n: p.line.old! })}
        </span>
        <span className="mono f12 t2 grow ell">{loc.text}</span>
        <button type="button" className="f12 t3 rv-plain" onClick={p.onClose}>
          {t('rv.code.unpick')}
        </button>
      </div>
      <div className="row g8" style={{ marginTop: 10 }}>
        <Button
          size="sm"
          onClick={() =>
            void navigator.clipboard?.writeText(
              `${p.file.path}${loc.line ? `:${loc.line}` : ''}\n${p.line.text}`,
            )
          }
        >
          <CopyIcon width={13} height={13} />
          {t('rv.code.copy_ref')}
        </Button>
        {p.onAttach ? (
          <Button
            size="sm"
            variant="red"
            onClick={() => {
              p.onAttach!(on ? null : loc);
            }}
          >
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
