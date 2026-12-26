// One run on a computer, outliving the executor that started it (docs/06 §16.8: a run survives the
// executor's restart). The executor starts this detached, with the run's folder as its argument; it
// starts the command in a process group of its own with its output going straight to out.log, kills
// the group when the time is up or it printed too much (on Windows the command is the sandbox's launcher, whose end is the
// end of everything below it, sandbox/windows-launch.ts), and writes exit.json last. Node builtins only,
// also in what it imports: it runs without the executor's loader.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { processMark } from '../sandbox/process-mark.ts';

interface Spec {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  timeout_ms: number;
  /** most out.log may hold */
  output_bytes: number;
  /** in a server computer the executor is root and every run is the ordinary user's */
  uid?: number;
  gid?: number;
}

const WINDOWS = process.platform === 'win32';
const dir = process.argv[2]!;
const spec = JSON.parse(fs.readFileSync(path.join(dir, 'spec.json'), 'utf8')) as Spec;
const out = fs.openSync(path.join(dir, 'out.log'), 'a');

const put = (name: string, data: unknown) => {
  const file = path.join(dir, name);
  const fd = fs.openSync(`${file}.tmp`, 'w');
  fs.writeSync(fd, JSON.stringify(data));
  fs.fsyncSync(fd);
  fs.closeSync(fd);
  fs.renameSync(`${file}.tmp`, file);
};

let timedOut = false;
let tooMuch = false;
const [command, ...args] = spec.argv as [string, ...string[]];
const child = spawn(command, args, {
  cwd: spec.cwd,
  env: spec.env,
  detached: !WINDOWS,
  windowsHide: true,
  stdio: ['ignore', out, out],
  ...(spec.uid === undefined ? {} : { uid: spec.uid, gid: spec.gid }),
});
child.on('error', (e) => {
  fs.writeSync(out, `${e.message}\n`);
  put('exit.json', { code: 127, signal: null, timed_out: false });
  process.exit(0);
});
// the watcher's own pid too: exit.json is there once the watcher is gone, not once the run is
if (child.pid)
  put('pid.json', {
    pid: child.pid,
    watcher: process.pid,
    mark: processMark(process.pid),
    life: process.env.CC_COMPUTER_LIFE ?? '',
  });
const end = () => {
  try {
    process.kill(WINDOWS ? child.pid! : -child.pid!, 'SIGKILL');
  } catch {
    // gone already
  }
};
const timer = setTimeout(() => {
  timedOut = true;
  end();
}, spec.timeout_ms);
// looked at from outside, not passed through here: what the command leaves running goes on printing
// after this ends
const size = setInterval(() => {
  if (timedOut || fs.fstatSync(out).size <= spec.output_bytes) return;
  tooMuch = true;
  clearInterval(size);
  end();
}, 1_000);
child.on('exit', (code, signal) => {
  clearTimeout(timer);
  clearInterval(size);
  if (tooMuch)
    fs.writeSync(
      out,
      `\nStopped: it printed more than ${Math.round(spec.output_bytes / 1024 ** 2)} MB.\n`,
    );
  // ended by the executor, which on Windows shows only as an exit code
  const sent = path.join(dir, 'signal');
  const by =
    timedOut || tooMuch ? 'SIGKILL' : fs.existsSync(sent) ? fs.readFileSync(sent, 'utf8') : null;
  put(
    'exit.json',
    WINDOWS && by
      ? { code: null, signal: by, timed_out: timedOut }
      : { code, signal, timed_out: timedOut },
  );
  process.exit(0);
});
