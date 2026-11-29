// From a snapshot's unified patch to what the code tab draws (designs PC-代码改动,
// PC-完整文件与证据预览): lines with both numbers, folded context, side-by-side pairs, the symbols
// of the fixed file and light syntax colours. Pure functions.
import type { DiffFile } from '@cloudcraft/core-protocol';

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del';
  /** line number before and after the change; null on the side that does not have the line */
  old: number | null;
  new: number | null;
  text: string;
}

export interface DiffHunk {
  /** "-38,11 +38,15" */
  range: string;
  /** what git prints after the second @@ */
  section: string;
  lines: DiffLine[];
}

export function parsePatch(patch: string): DiffHunk[] {
  const out: DiffHunk[] = [];
  let a = 0;
  let b = 0;
  // the patch ends with a newline: that is not one more (empty) line
  for (const raw of patch.replace(/\n$/, '').split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (h) {
      a = Number(h[1]);
      b = Number(h[2]);
      out.push({ range: raw.split('@@')[1]!.trim(), section: h[3]!, lines: [] });
      continue;
    }
    const cur = out.at(-1)?.lines;
    if (!cur || raw.startsWith('\\')) continue; // "\ No newline at end of file"
    const text = raw.slice(1);
    if (raw[0] === '+') cur.push({ kind: 'add', old: null, new: b++, text });
    else if (raw[0] === '-') cur.push({ kind: 'del', old: a++, new: null, text });
    else cur.push({ kind: 'ctx', old: a++, new: b++, text });
  }
  return out;
}

export interface DiffBlock {
  /** stable within the file: what "unfold" remembers */
  id: number;
  kind: 'lines' | 'fold';
  /** a fold's hidden lines; empty when the snapshot does not hold them */
  lines: DiffLine[];
  /** of the lines that follow a fold: "@@ −38,11 +38,15 @@ export function GroupPicker" */
  header: string;
}

const CONTEXT = 3;
/** the line git would name a hunk after: the nearest one above that starts at the margin */
const isSection = (s: string) => /^[A-Za-z_$]/.test(s);

function headerOf(all: DiffLine[], from: number, to: number) {
  const part = all.slice(from, to);
  const span = (k: 'old' | 'new') => {
    const n = part.filter((l) => l[k] !== null);
    return `${n[0]?.[k] ?? 0},${n.length}`;
  };
  let name = '';
  for (let i = from - 1; i >= 0 && !name; i--)
    if (all[i]!.new !== null && isSection(all[i]!.text)) name = all[i]!.text;
  return `@@ −${span('old')} +${span('new')} @@ ${name.slice(0, 80)}`.trimEnd();
}

/** The change with its surroundings; everything else folded. */
export function diffBlocks(f: Pick<DiffFile, 'patch' | 'full'>): DiffBlock[] {
  if (f.patch === null) return [];
  const hunks = parsePatch(f.patch);
  let id = 0;
  if (!f.full)
    return hunks.flatMap((h) => [
      {
        id: id++,
        kind: 'fold' as const,
        lines: [],
        header: `@@ ${h.range.replaceAll('-', '−')} @@ ${h.section}`.trimEnd(),
      },
      { id: id++, kind: 'lines' as const, lines: h.lines, header: '' },
    ]);
  const all = hunks.flatMap((h) => h.lines);
  const keep = all.map(() => false);
  all.forEach((l, i) => {
    if (l.kind === 'ctx') return;
    for (let k = Math.max(0, i - CONTEXT); k <= Math.min(all.length - 1, i + CONTEXT); k++)
      keep[k] = true;
  });
  const out: DiffBlock[] = [];
  for (let i = 0; i < all.length;) {
    let j = i;
    while (j < all.length && keep[j] === keep[i]) j++;
    if (keep[i]) out.push({ id: id++, kind: 'lines', lines: all.slice(i, j), header: '' });
    else {
      let end = j;
      while (end < all.length && keep[end]) end++;
      out.push({
        id: id++,
        kind: 'fold',
        lines: all.slice(i, j),
        header: j < all.length ? headerOf(all, j, end) : '',
      });
    }
    i = j;
  }
  return out;
}

/** Side by side: the removed and added lines of one change next to each other. */
export function splitRows(lines: DiffLine[]): [DiffLine | null, DiffLine | null][] {
  const out: [DiffLine | null, DiffLine | null][] = [];
  let dels: DiffLine[] = [];
  let adds: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(dels.length, adds.length); i++)
      out.push([dels[i] ?? null, adds[i] ?? null]);
    dels = [];
    adds = [];
  };
  for (const l of lines) {
    if (l.kind === 'del') dels.push(l);
    else if (l.kind === 'add') adds.push(l);
    else {
      flush();
      out.push([l, l]);
    }
  }
  flush();
  return out;
}

/** The whole file with its changes in place, when the snapshot holds it. */
export const fullLines = (f: Pick<DiffFile, 'patch' | 'full'>): DiffLine[] | null =>
  f.full && f.patch !== null ? parsePatch(f.patch).flatMap((h) => h.lines) : null;

export interface FileSymbol {
  /** null: the lines above the first declaration */
  name: string | null;
  from: number;
  to: number;
  added: number;
}

const DECL =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var|def|func)\s+([\w$]+)/;

/** Top-level declarations of the fixed file, by line; one-line constants are not worth an entry. */
export function fileSymbols(lines: DiffLine[]): FileSymbol[] {
  const now = lines.filter((l) => l.new !== null);
  const last = now.at(-1)?.new ?? 0;
  const starts: { name: string; at: number; variable: boolean }[] = [];
  for (const l of now) {
    const m = DECL.exec(l.text);
    if (m) starts.push({ name: m[2]!, at: l.new!, variable: /^(const|let|var|type)$/.test(m[1]!) });
  }
  const spans = starts
    .map((s, i) => ({ ...s, to: (starts[i + 1]?.at ?? last + 1) - 1 }))
    .filter((s) => !s.variable || s.to - s.at >= 2);
  const added = (from: number, to: number) =>
    now.filter((l) => l.kind === 'add' && l.new! >= from && l.new! <= to).length;
  const head = (spans[0]?.at ?? last + 1) - 1;
  return [
    ...(head > 0 ? [{ name: null, from: 1, to: head, added: added(1, head) }] : []),
    ...spans.map((s) => ({ name: s.name, from: s.at, to: s.to, added: added(s.at, s.to) })),
  ];
}

export interface CodeToken {
  text: string;
  cls?: 'kw' | 'fn' | 'str' | 'cm' | 'nu';
}

const CODE = /\.(?:[cm]?[jt]sx?|vue|json5?|java|kt|go|py|rs|swift|cs|php)$/i;
const KEYWORDS = new Set(
  (
    'abstract as async await break case catch class const continue debugger def default delete do ' +
    'elif else enum export extends false finally for from func function if implements import in ' +
    'instanceof interface is let new null of package private protected public readonly return ' +
    'self static struct super switch this throw true try type typeof undefined var void while ' +
    'with yield None True False'
  ).split(' '),
);
const TOKEN =
  /(\/\/.*$|\/\*.*?(?:\*\/|$)|^\s*\*(?:\s.*)?$)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)/g;

/** Colours for one line; a file of another kind stays plain. */
export function codeTokens(path: string, text: string): CodeToken[] {
  if (!CODE.test(path) || text.length > 1000) return [{ text }];
  const out: CodeToken[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const word = m[4];
    const cls = m[1]
      ? ('cm' as const)
      : m[2]
        ? ('str' as const)
        : m[3]
          ? ('nu' as const)
          : KEYWORDS.has(word!)
            ? ('kw' as const)
            : text[m.index + word!.length] === '('
              ? ('fn' as const)
              : undefined;
    if (!cls) continue;
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], cls });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}
