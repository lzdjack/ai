// Text helpers of the Skills page (01 §13): reading an imported file, comparing two versions line
// by line, and telling when an import looks like a Skill that already exists.

/** What the import dialog reads out of a file (01 §13.2): name from the first heading, purpose from
 *  the first paragraph that is not a heading. */
export function readImport(text: string): { name: string; description: string } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const heading = lines.find((l) => /^#{1,6}\s+\S/.test(l));
  const name = heading ? heading.replace(/^#{1,6}\s+/, '').trim() : '';
  const para: string[] = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l || /^#{1,6}\s/.test(l)) {
      if (para.length) break;
      continue;
    }
    if (/^([-*+]|\d+[.)])\s/.test(l) && !para.length) continue;
    para.push(l);
  }
  return { name: name.slice(0, 40), description: para.join(' ').slice(0, 200) };
}

export type DiffKind = 'same' | 'add' | 'del';
export interface DiffLine {
  kind: DiffKind;
  text: string;
  /** line number in the newer text; for a deleted line, where it was in the older one */
  no: number;
}

/** Line diff of two texts (longest common subsequence), in the newer text's order. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ kind: 'same', text: b[j]!, no: j + 1 });
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i]![j + 1]! >= lcs[i + 1]![j]!)) {
      out.push({ kind: 'add', text: b[j]!, no: j + 1 });
      j++;
    } else {
      out.push({ kind: 'del', text: a[i]!, no: i + 1 });
      i++;
    }
  }
  // a changed line reads better as the old line followed by the new one
  for (let k = 0; k + 1 < out.length; k++)
    if (out[k]!.kind === 'add' && out[k + 1]!.kind === 'del') {
      const x = out[k]!;
      out[k] = out[k + 1]!;
      out[k + 1] = x;
    }
  return out;
}

/** Only the changed lines and `context` lines around them; null marks a gap. */
export function changedOnly(lines: DiffLine[], context = 2): (DiffLine | null)[] {
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (l.kind === 'same') return;
    for (let k = i - context; k <= i + context; k++) if (k >= 0 && k < lines.length) keep.add(k);
  });
  const out: (DiffLine | null)[] = [];
  let last = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!keep.has(i)) continue;
    if (last >= 0 && i > last + 1) out.push(null);
    out.push(lines[i]!);
    last = i;
  }
  return out;
}

const grams = (s: string) => {
  const t = s.replace(/\s+/g, '');
  const g = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) g.add(t.slice(i, i + 2));
  return g;
};

/** How alike two texts are, 0–1 (shared character pairs over all pairs). */
export function similarity(a: string, b: string): number {
  const x = grams(a);
  const y = grams(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / (x.size + y.size - both);
}

/** An import this alike an existing Skill is offered as its next version (01 §13.2). */
export const SIMILAR_AT = 0.45;
