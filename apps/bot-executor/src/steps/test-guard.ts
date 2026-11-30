// The Bot may not make the tests easier to pass (docs/06 §5.7 item 3): before anything is replayed, the
// host compares the tests of the fix with what they were — on the base, or in the round they were frozen
// in (the ratchet) — and reports deleted files and cases, assertions that went away or got looser, and
// added .skip / .only. Read from git, parsed, never run.
import path from 'node:path';
import ts from 'typescript';
import type { RatchetTest } from '@cloudcraft/core-protocol';
import { git } from './git.ts';
import type { Workspace } from './workspace.ts';

export type WeakenedBy = 'deleted' | 'skipped' | 'cases' | 'assertions' | 'looser';
export interface Weakened {
  /** repo/path */
  file: string;
  by: WeakenedBy;
  from: number;
  to: number;
}

const SCRIPT_TEST = /(^|\/)(__tests__\/.+|[^/]+\.(test|spec))\.[cm]?[jt]sx?$/;
const OTHER_TEST =
  /(_test\.go|(^|\/)test_[^/]+\.py|_test\.py|(^|\/)[^/]+(Test|Tests|Spec)\.(java|kt))$/;
export const isTest = (f: string) => SCRIPT_TEST.test(f) || OTHER_TEST.test(f);

interface Counts {
  cases: number;
  assertions: number;
  /** assertions that pin a value down */
  strict: number;
  skips: number;
}

const RUNNERS = new Set(['it', 'test', 'describe', 'suite', 'bench', 'context', 'specify']);
const CASES = new Set(['it', 'test', 'specify']);
const OFF = new Set(['skip', 'only', 'skipIf', 'runIf', 'todo', 'fails', 'failing', 'fixme']);
const OFF_CALLS = new Set(['xit', 'xtest', 'xdescribe', 'fit', 'fdescribe']);
const LOOSE = new Set([
  'toBeTruthy',
  'toBeFalsy',
  'toBeDefined',
  'toBeInstanceOf',
  'toBeTypeOf',
  'toHaveBeenCalled',
]);

/** it.skip.each(…)(…) → ['it', 'skip', 'each'] */
function chainOf(e: ts.Expression): string[] {
  if (ts.isIdentifier(e)) return [e.text];
  if (ts.isPropertyAccessExpression(e)) return [...chainOf(e.expression), e.name.text];
  if (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression))
    return [...chainOf(e.expression), e.argumentExpression.text];
  if (ts.isCallExpression(e) || ts.isTaggedTemplateExpression(e))
    return chainOf(ts.isCallExpression(e) ? e.expression : e.tag);
  if (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e)) return chainOf(e.expression);
  return [''];
}

const literal = (n: ts.Node | undefined): string | null =>
  n &&
  (ts.isStringLiteralLike(n) ||
    ts.isNumericLiteral(n) ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword)
    ? n.getText()
    : null;

/** The call that starts an expect chain: expect(x) of expect(x).not.toBe(y). */
function rootCall(e: ts.Expression): ts.CallExpression | null {
  let at: ts.Expression = e;
  let call: ts.CallExpression | null = null;
  for (;;) {
    if (ts.isCallExpression(at)) {
      call = at;
      at = at.expression;
    } else if (ts.isPropertyAccessExpression(at)) at = at.expression;
    else return call;
  }
}

function scriptCounts(file: string, text: string): Counts {
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const c: Counts = { cases: 0, assertions: 0, strict: 0, skips: 0 };
  const todo: ts.Node[] = [src];
  for (let n = todo.pop(); n; n = todo.pop()) {
    n.forEachChild((x) => void todo.push(x));
    if (!ts.isCallExpression(n)) continue;
    // only the outermost call of a chain counts
    const p = n.parent;
    if (
      (ts.isPropertyAccessExpression(p) || ts.isCallExpression(p) || ts.isNonNullExpression(p)) &&
      p.expression === n
    )
      continue;
    const chain = chainOf(n.expression);
    const [root, ...rest] = chain;
    if (OFF_CALLS.has(root!)) c.skips++;
    else if (RUNNERS.has(root!) && rest.some((x) => OFF.has(x))) c.skips++;
    // ctx.skip() inside a test
    else if (chain.length === 2 && rest[0] === 'skip') c.skips++;
    if (CASES.has(root!) || root === 'xit' || root === 'xtest' || root === 'fit') c.cases++;
    if (root === 'expect' && rest.length) {
      const first = literal(rootCall(n)?.arguments[0]);
      // expect(true).toBe(true) says nothing
      if (first !== null && literal(n.arguments[0]) === first) continue;
      c.assertions++;
      if (!LOOSE.has(rest.at(-1)!)) c.strict++;
    } else if (root === 'assert' || /^assert[A-Z]/.test(root!)) {
      if (literal(n.arguments[0]) === 'true') continue;
      c.assertions++;
      if (chain.length > 1 && rest[0] !== 'ok') c.strict++;
    }
  }
  return c;
}

/** Other languages, by line: comments dropped first. */
function otherCounts(text: string): Counts {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|#).*$/gm, '');
  const n = (re: RegExp) => code.match(re)?.length ?? 0;
  const assertions = n(
    /\bassert\w*\b|\brequire\.\w+\(|\bt\.(Error|Errorf|Fatal|Fatalf|Fail|FailNow)\(|\bexpect\(/g,
  );
  return {
    cases: n(/^\s*func Test\w+|^\s*(async )?def test_\w+|@(Test|ParameterizedTest)\b/gm),
    assertions,
    strict: assertions,
    skips: n(
      /\bt\.Skip\w*\(|@pytest\.mark\.(skip|xfail)|\bpytest\.skip\(|@unittest\.skip|@(Disabled|Ignore)\b/g,
    ),
  };
}

const countsOf = (file: string, text: string) =>
  SCRIPT_TEST.test(file) ? scriptCounts(file, text) : otherCounts(text);

function compare(
  file: string,
  before: string | null,
  after: string | null,
): Omit<Weakened, 'file'>[] {
  if (after === null) return before === null ? [] : [{ by: 'deleted', from: 1, to: 0 }];
  const a = countsOf(file, after);
  // nothing to compare a new test with, but it may not be turned off either
  const b = before === null ? null : countsOf(file, before);
  const out: Omit<Weakened, 'file'>[] = [];
  if (a.skips > (b?.skips ?? 0)) out.push({ by: 'skipped', from: b?.skips ?? 0, to: a.skips });
  if (!b) return out;
  if (a.cases < b.cases) out.push({ by: 'cases', from: b.cases, to: a.cases });
  if (a.assertions < b.assertions)
    out.push({ by: 'assertions', from: b.assertions, to: a.assertions });
  else if (a.strict < b.strict) out.push({ by: 'looser', from: b.strict, to: a.strict });
  return out;
}

/** A regular file of a commit; null: not there, or a link. */
async function fileAt(dir: string, commit: string, file: string): Promise<string | null> {
  const entry = await git(dir, ['ls-tree', commit, '--', file]).catch(() => '');
  if (!/^100\d{3} blob /.test(entry)) return null;
  return git(dir, ['show', `${commit}:${file}`]).catch(() => null);
}

/** Where the fix makes the tests of the repositories, and the frozen ones, easier to pass. */
export async function weakenedTests(
  ws: Workspace,
  changes: { repo: string; base_sha: string; head_sha: string }[],
  frozen: RatchetTest[],
): Promise<Weakened[]> {
  const out: Weakened[] = [];
  for (const r of ws.repos) {
    const dir = path.join(ws.workDir, r.name);
    const c = changes.find((x) => x.repo === r.name);
    const head = c?.head_sha ?? 'HEAD';
    const mine = frozen.filter((f) => f.repo === r.name);
    const before = new Map<string, string | null>();
    if (c) {
      const listed = (
        await git(dir, ['diff', '--name-status', '--no-renames', '-z', c.base_sha, c.head_sha])
      ).split('\0');
      for (let i = 0; i + 1 < listed.length; i += 2) {
        const [status, file] = [listed[i]!, listed[i + 1]!];
        if (isTest(file))
          before.set(file, status === 'A' ? null : await fileAt(dir, c.base_sha, file));
      }
    }
    // the version a frozen test was frozen in, not what the base had; the earliest round's first
    for (const f of [...mine].reverse()) {
      const text = await fileAt(dir, f.commit, f.path);
      if (text !== null) before.set(f.path, text);
    }
    for (const [file, was] of before)
      for (const w of compare(file, was, await fileAt(dir, head, file)))
        out.push({ file: `${r.name}/${file}`, ...w });
  }
  return out;
}

/** The step's error, in the form the pages put into words (core-protocol round-reason). */
export const weakenedError = (list: Weakened[]) =>
  `gate.weakened_tests: ${list
    .slice(0, 5)
    .map((w) => `${w.by} ${w.file}`)
    .join(', ')}`;
