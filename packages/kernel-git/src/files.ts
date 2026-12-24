// Removing files this product made: clones, workspaces, what sandboxed runs leave.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Removes a file or directory, whatever is there. On Windows one a program still has open cannot be
 * removed, and a program lets go a moment after it ended: this tries for some two seconds. (rmSync's
 * own maxRetries does nothing there: Node 24 throws EPERM at once.) Nor is the rest left to rmSync:
 * the one in the Node of the desktop client fails on a read-only file, which every clone has, and
 * looks through the links it comes to (error 448 where Windows forbids that).
 */
export function remove(p: string): void {
  if (process.platform !== 'win32') return fs.rmSync(p, { recursive: true, force: true });
  for (let wait = 25; ; wait *= 2) {
    try {
      return removeEach(p);
    } catch (e) {
      if (wait > 1000) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/** What a link points to is not ours to remove: only the link goes. */
function removeEach(p: string): void {
  // takes an empty directory, and a link to one: never goes into it, where unlink reads where it
  // points first and fails on what AppContainer writes there
  if (gone(() => fs.rmdirSync(p))) return;
  const at = fs.lstatSync(p, { throwIfNoEntry: false });
  if (!at) return;
  if (!at.isDirectory()) return fs.unlinkSync(p);
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    const inside = path.join(p, e.name);
    if (e.isFile()) fs.unlinkSync(inside);
    else removeEach(inside);
  }
  fs.rmdirSync(p);
}

function gone(take: () => void): boolean {
  try {
    take();
    return true;
  } catch {
    return false;
  }
}

/** remove(), where what stays behind is no reason to stop: said in the log, and left for a later sweep. */
export function removeOrSay(p: string, log: (line: string) => void): void {
  try {
    remove(p);
  } catch (e) {
    log(`could not remove ${p}: ${(e as Error).message}`);
  }
}
