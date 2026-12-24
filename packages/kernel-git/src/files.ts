// Removing files this product made: clones, workspaces, what sandboxed runs leave.
import fs from 'node:fs';
import path from 'node:path';

/**
 * Removes a file or directory, whatever is there. On Windows one a program still has open cannot be
 * removed, and a program lets go a moment after it ended: this tries for some two seconds. (rmSync's
 * own maxRetries does nothing there: Node 24 throws EPERM at once.) The links in it go first, each
 * by itself: the Node of the desktop client looks through a link rmSync comes to (error 448 where
 * Windows forbids that), and what a link points to is not ours to remove.
 */
export function remove(p: string): void {
  if (process.platform !== 'win32') return fs.rmSync(p, { recursive: true, force: true });
  for (let wait = 25; ; wait *= 2) {
    try {
      if (!dropLink(p)) {
        removeLinks(p);
        fs.rmSync(p, { recursive: true, force: true });
      }
      return;
    } catch (e) {
      if (wait > 1000) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

/**
 * Takes a link to a directory away (or an empty directory), and says whether it did. rmdir never
 * goes into it; unlink reads where it points first, and fails on what AppContainer writes there.
 */
function dropLink(p: string): boolean {
  try {
    fs.rmdirSync(p);
    return true;
  } catch {
    return false;
  }
}

function removeLinks(dir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    // a file, or nothing there
    return;
  }
  for (const e of entries) {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) removeLinks(at);
    else if (e.isSymbolicLink() && !dropLink(at)) fs.unlinkSync(at);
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
