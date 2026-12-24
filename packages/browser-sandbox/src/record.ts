// The recording of one browser run (docs/06 §5.2): screencast frames as they arrive from the container,
// stamped with the host's clock (the steps are timed on the same clock), encoded into a variable frame
// rate H.264 MP4 by ffmpeg where the executor runs it; and the trace of a run that did not go as
// expected, with what could sign someone in taken out before it leaves the executor.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

/**
 * 06 §5.2: small files of mostly still pages; two threads so a busy executor is not held up. No
 * B-frames: with them the MP4 loses the last frame's duration, and still pages gain nothing.
 */
const ENCODE = [
  '-c:v', 'libx264', '-profile:v', 'main', '-bf', '0', '-pix_fmt', 'yuv420p', '-crf', '27',
  '-preset', 'veryfast', '-tune', 'stillimage', '-movflags', '+faststart', '-an', '-threads', '2',
]; // prettier-ignore

export const sha256Of = (file: string) =>
  crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Why a recorded run has no video; its screenshots and replay.json are there all the same. */
export type NoVideo = 'no_encoder' | 'encode_failed';

/** Runs ffmpeg with these arguments in `dir`, which holds all it reads and writes; null when it worked. */
export type Encode = (dir: string, args: string[]) => Promise<NoVideo | null>;

const LIST = 'frames.txt';
const VIDEO = 'replay.mp4';

export class Recorder {
  private readonly frames: { at: number; file: string }[] = [];
  private t0: number | null = null;

  constructor(private readonly dir: string) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }

  /** the video's clock starts: from here on frames are asked for */
  begin() {
    this.t0 = Date.now();
  }

  get begun() {
    return this.t0 !== null;
  }

  /** ms on the video's clock; 0 before it starts */
  now = () => (this.t0 === null ? 0 : Date.now() - this.t0);

  frame(jpegBase64: string) {
    const file = `f${String(this.frames.length).padStart(6, '0')}.jpg`;
    fs.writeFileSync(path.join(this.dir, file), Buffer.from(jpegBase64, 'base64'));
    this.frames.push({ at: this.now(), file });
  }

  /**
   * Each frame stays until the next one; the first from 0, the last until `end`. Why there is none
   * when it did not work: the run's other evidence does not depend on the video.
   */
  async encode(
    encode: Encode,
    out: string,
    end: number,
  ): Promise<{ file: string; sha256: string } | NoVideo> {
    if (!this.frames.length) return 'encode_failed';
    const lines: string[] = [];
    this.frames.forEach((f, i) => {
      const from = i === 0 ? 0 : f.at;
      const to = Math.max(from + 40, this.frames[i + 1]?.at ?? end);
      lines.push(`file '${f.file}'`, `duration ${((to - from) / 1000).toFixed(3)}`);
    });
    // the concat demuxer takes the last duration only when the file is named once more
    lines.push(`file '${this.frames.at(-1)!.file}'`);
    fs.writeFileSync(path.join(this.dir, LIST), `${lines.join('\n')}\n`);
    const args = [
      '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', LIST,
      '-fps_mode', 'vfr', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2:out_range=tv', ...ENCODE, VIDEO,
    ]; // prettier-ignore
    const made = path.join(this.dir, VIDEO);
    try {
      const why = await encode(this.dir, args);
      if (why) return why;
      if (!fs.existsSync(made)) return 'encode_failed';
      fs.renameSync(made, out);
      return { file: out, sha256: sha256Of(out) };
    } finally {
      fs.rmSync(this.dir, { recursive: true, force: true });
    }
  }
}

const SECRET_HEADER =
  /("name"\s*:\s*"(?:cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|x-xsrf-token|x-auth-token)"\s*,\s*"value"\s*:\s*")(?:[^"\\]|\\.)*/gi;
const COOKIES = /("cookies"\s*:\s*)\[(?:[^[\]]|\[[^\]]*\])*\]/g;

/**
 * A trace without what could sign someone in (06 §5.2): request and response headers that carry a
 * session, cookie lists, and the given secrets wherever they show up in its text files.
 */
export function redactTrace(
  zip: Buffer,
  secrets: string[],
  redactText: (s: string) => string,
): Buffer {
  const files = unzipSync(new Uint8Array(zip));
  const keep = secrets.filter((x) => x.length >= 4);
  for (const [name, data] of Object.entries(files)) {
    // binary resources (images, fonts) stay as they are
    const head = data.subarray(0, 4096);
    if (head.includes(0)) continue;
    let text = strFromU8(data);
    text = redactText(text.replace(SECRET_HEADER, '$1***').replace(COOKIES, '$1[]'));
    for (const x of keep) text = text.split(x).join('***');
    files[name] = strToU8(text);
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}
