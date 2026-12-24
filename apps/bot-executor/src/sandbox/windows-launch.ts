// Starts one run on Windows, as sandbox-exec does on macOS (docs/06 §5.3): the executor starts this in
// place of the shell, with the run's launch file as its argument; the run has this process's stdio and
// its exit code. Node builtins and koffi only: it runs without the executor's loader.
//
// Everything started here is in a job this process holds, and libuv has this process in a job of the
// executor's: whoever ends, everything below ends with it, in the kernel.
//
// A run with its own container goes through two of these. The first gives the container what it may
// touch and opens a logon session; the second, in that session, maps the run's drives — seen by
// nobody else — and starts the shell in the AppContainer. The drives are what makes programs work
// there: Node looks at every folder above a file it loads, and a container may not look at the ones
// above its own; on a drive of its own there are none. In the same way `\\.\pipe\` leads to the
// container's own pipes, the only ones it may make.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as win from './windows-api.ts';
import type { Launch } from './windows.ts';

const [file, inside] = process.argv.slice(2) as [string, string | undefined];

function icacls(...args: string[]) {
  execFileSync('icacls', [...args, '/q'], { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** What the container may touch. An access list already right is left alone: it is kept with the files. */
function grant(c: NonNullable<Launch['container']>) {
  for (const g of c.grants) {
    const has = win.fileAccess(g.path);
    if (has.includes(g.sid)) continue;
    // installed programs: every app may already read them
    if (g.rights === 'RX' && /\(A;[^)]*;(0x1200a9|FA|GA|GXGR);;;(AC|S-1-15-2-1)\)/.test(has))
      continue;
    icacls(g.path, '/grant', `*${g.sid}:(OI)(CI)(${g.rights})`);
  }
  // a refusal does not count against a container's grants: the file stops inheriting them instead
  for (const l of c.locks) {
    const inherit = fs.statSync(l.path).isDirectory() ? '(OI)(CI)' : '';
    icacls(l.path, '/inheritance:d');
    icacls(l.path, '/remove:g', `*${l.sid}`);
    icacls(l.path, '/grant', `*${l.sid}:${inherit}(RX)`);
  }
}

function run(): number {
  const l = JSON.parse(fs.readFileSync(file, 'utf8')) as Launch;
  const c = l.container;
  if (inside && c) {
    const sid = win.containerSid(c.name);
    for (const [letter, dir] of Object.entries(c.drives))
      win.defineDevice(`${letter}:`, `\\??\\${dir}`);
    win.openPipes();
    return win.waitFor(
      win.startInJob(l, win.createJob(l.limits, true), {
        sid: sid.ptr,
        capabilities: c.capabilities,
      }),
    );
  }
  if (!c) return win.waitFor(win.startInJob(l, win.createJob(l.limits, l.limits !== null)));

  grant(c);
  win.createContainer(c.name);
  const all = win.createJob();
  win.openDesktop();
  const second = win.startInOwnSession({
    argv: [process.execPath, fileURLToPath(import.meta.url), file, 'inside'],
    cwd: process.cwd(),
    env: process.env as Record<string, string>,
  });
  try {
    win.assign(all, second.process);
  } catch (e) {
    win.terminate(second);
    throw e;
  }
  win.resume(second);
  const code = win.waitFor(second);
  // of a run that is killed instead, whoever started it takes this back
  win.deleteContainer(c.name);
  return code;
}

try {
  process.exitCode = run();
} catch (e) {
  fs.writeSync(2, `cloudcraft sandbox: ${(e as Error).message}\n`);
  process.exitCode = 126;
}
