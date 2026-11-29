// The change a round delivers, as the reviewer reads it (docs/06 §6.2): one snapshot per repository,
// taken from the executor's checkout so the page needs no code platform. Files come with their whole
// text as context; a big one with three lines around each change; past that, or binary, it is listed
// with the reason and never passed off as unchanged.
import type { DiffFile, DiffSnapshot } from '@cloudcraft/core-protocol';
import { git } from './git.ts';

/** one file's patch, and all patches of a snapshot (JSON escaping keeps it under EVIDENCE_LIMIT) */
const FILE_LIMIT = 400_000;
const TOTAL_LIMIT = 2_000_000;
const DIFF = ['--literal-pathspecs', 'diff', '--no-renames', '--no-color', '--no-ext-diff'];

export async function diffSnapshot(
  dir: string,
  o: { repo: string; vs: 'base' | 'prev'; from: string; to: string },
): Promise<DiffSnapshot> {
  const numstat = (await git(dir, [...DIFF, '--numstat', '-z', o.from, o.to])).split('\0');
  const status = (await git(dir, [...DIFF, '--name-status', '-z', o.from, o.to])).split('\0');
  const kind = new Map<string, DiffFile['status']>();
  for (let i = 0; i + 1 < status.length; i += 2) {
    const s = status[i]!;
    kind.set(status[i + 1]!, s === 'A' || s === 'D' ? s : 'M');
  }
  const patchOf = async (path: string, context: number) => {
    // a patch over git()'s buffer is too large to show either way
    const raw = await git(dir, [
      ...DIFF,
      '--no-textconv',
      `-U${context}`,
      o.from,
      o.to,
      '--',
      path,
    ]).catch(() => null);
    if (raw === null) return null;
    const at = raw.search(/^@@ /m);
    return at < 0 ? '' : raw.slice(at);
  };
  const files: DiffFile[] = [];
  let left = TOTAL_LIMIT;
  for (const line of numstat) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
    if (!m) continue;
    const path = m[3]!;
    const f: DiffFile = {
      path,
      status: kind.get(path) ?? 'M',
      added: Number(m[1]) || 0,
      deleted: Number(m[2]) || 0,
      patch: null,
      full: false,
      not_loaded: null,
    };
    files.push(f);
    if (m[1] === '-') {
      f.not_loaded = 'binary';
      continue;
    }
    const limit = Math.min(FILE_LIMIT, left);
    for (const context of [1_000_000, 3]) {
      const patch = await patchOf(path, context);
      if (patch !== null && Buffer.byteLength(patch) <= limit) {
        f.patch = patch;
        f.full = context !== 3;
        break;
      }
    }
    if (f.patch === null) f.not_loaded = 'too_large';
    else left -= Buffer.byteLength(f.patch);
  }
  return { schema: 1, repo: o.repo, vs: o.vs, from_sha: o.from, to_sha: o.to, files };
}
