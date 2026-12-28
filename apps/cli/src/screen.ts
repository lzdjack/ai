// 终端：回答和结果写到标准输出，提示和进度写到标准错误，这样回答可以直接接给别的程序。
import readline from 'node:readline';
import type { Say } from './words.ts';

export interface Streams {
  input: NodeJS.ReadableStream & { isTTY?: boolean };
  out: NodeJS.WritableStream;
  err: NodeJS.WritableStream & { isTTY?: boolean };
}

export class Screen {
  readonly say: Say;
  /** 有人在看着：能问他，能请他按 y */
  readonly attended: boolean;
  readonly #s: Streams;
  readonly #lines: readline.Interface | undefined;
  /** 光标不在行首 */
  #midway = false;
  /** 按了 Ctrl+C */
  onInterrupt: () => void = () => {};
  readonly #signal = () => this.onInterrupt();

  constructor(s: Streams, say: Say, json: boolean) {
    this.#s = s;
    this.say = say;
    this.attended = !!s.input.isTTY && !!s.err.isTTY && !json;
    if (this.attended) {
      this.#lines = readline.createInterface({ input: s.input, output: s.err, terminal: true });
      this.#lines.setPrompt('');
      this.#lines.on('SIGINT', this.#signal);
    }
    process.on('SIGINT', this.#signal);
  }

  close() {
    process.off('SIGINT', this.#signal);
    this.#lines?.close();
  }

  /** 回答：一段一段接着写。`starts`：新的一段，前面已经换过行的，不再空行 */
  text(words: string, starts: boolean) {
    const s = starts && !this.#midway ? words.replace(/^\n+/, '') : words;
    if (!s) return;
    this.#s.out.write(s);
    this.#midway = !s.endsWith('\n');
  }

  result(line: string) {
    this.endLine();
    this.#s.out.write(`${line}\n`);
  }

  note(line: string) {
    this.endLine();
    this.#s.err.write(`${line}\n`);
  }

  /** 问一句；不等了（signal）或者输入关了就是空 */
  ask(prompt: string, signal?: AbortSignal): Promise<string | null> {
    this.endLine();
    const lines = this.#lines;
    if (!lines || signal?.aborted) return Promise.resolve(null);
    // 问之前随手按的不算回答
    lines.write(null, { ctrl: true, name: 'e' });
    lines.write(null, { ctrl: true, name: 'u' });
    return new Promise((r) => {
      const gone = () => {
        this.#s.err.write('\n');
        end(null);
      };
      const end = (s: string | null) => {
        lines.off('close', gone);
        signal?.removeEventListener('abort', gone);
        r(s);
      };
      lines.once('close', gone);
      signal?.addEventListener('abort', gone);
      lines.question(prompt, signal ? { signal } : {}, (s) => end(s.trim()));
    });
  }

  /** 上一行没写完就换行 */
  endLine() {
    if (this.#midway) this.#s.out.write('\n');
    this.#midway = false;
  }
}
