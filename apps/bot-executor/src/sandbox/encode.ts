// Where the browser runs' videos are encoded (docs/06 §16.21 第 15 条): the frames are pictures of a page
// this machine does not trust, so with containers ffmpeg runs in one of its own, with no network and
// only the frames; without Docker it is the machine's own ffmpeg, when there is one. A run without a
// video says why and stands all the same.
import { spawn } from 'node:child_process';
import type { Encode } from '@cloudcraft/browser-sandbox';
import type { SlotPool } from '../runner/slots.ts';
import { sh, type Sandbox } from './sandbox.ts';

const FRAMES = { container: '/frames', env: 'CC_FRAMES' } as const;
const TIMEOUT_MS = 3 * 60_000;
/** sh: the command is not there */
const NOT_FOUND = 127;

export function videoEncoder(o: {
  sandbox: Sandbox;
  /** process isolation: the ffmpeg of this machine */
  ffmpeg: string;
  labels?: Record<string, string>;
  /** each encode waits for a transcode slot (06 §5.3a) */
  slots: SlotPool;
}): Encode {
  const inContainer = async (dir: string, args: string[]) => {
    const r = await o.sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [{ host: dir, ...FRAMES }],
      workdir: FRAMES.container,
      script: `ffmpeg ${args.map(sh).join(' ')}`,
      labels: o.labels,
      limits: { memory: '1g', timeoutMs: TIMEOUT_MS },
    });
    return r.exitCode;
  };
  const onHost = (dir: string, args: string[]) =>
    new Promise<number | null>((resolve) => {
      const p = spawn(o.ffmpeg, args, { cwd: dir, stdio: 'ignore', timeout: TIMEOUT_MS });
      p.on('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ENOENT' ? NOT_FOUND : null));
      p.on('exit', (code) => resolve(code));
    });
  return (dir, args) =>
    o.slots.hold('transcode', undefined, async () => {
      const code = await (o.sandbox.isolation === 'container' ? inContainer : onHost)(dir, args);
      return code === 0 ? null : code === NOT_FOUND ? 'no_encoder' : 'encode_failed';
    });
}
