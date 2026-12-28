// 登录信息和上一次的话题，存在本人的目录里，只有本人能读写。钥匙和它是哪个地址给的存在一起，只发给那个地址。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface SignedIn {
  url: string;
  key: string;
  workspace: string;
}

const LOGIN = 'login.json';
const LAST = 'last.json';

export class Saved {
  readonly #dir: string;

  constructor(env: NodeJS.ProcessEnv) {
    this.#dir = env.CLOUDCRAFT_HOME || path.join(os.homedir(), '.cloudcraft');
  }

  signedIn(): SignedIn | null {
    const s = this.#read<Partial<SignedIn>>(LOGIN);
    return s?.url && s.key ? { url: s.url, key: s.key, workspace: s.workspace ?? '' } : null;
  }

  signIn(s: SignedIn) {
    this.#write(LOGIN, s);
    fs.rmSync(path.join(this.#dir, LAST), { force: true });
  }

  signOut() {
    for (const f of [LOGIN, LAST]) fs.rmSync(path.join(this.#dir, f), { force: true });
  }

  /** 上一次的话题 */
  last(): string | null {
    return this.#read<{ session?: string }>(LAST)?.session ?? null;
  }

  keep(session: string) {
    if (this.last() !== session) this.#write(LAST, { session });
  }

  #read<T>(name: string): T | null {
    const file = path.join(this.#dir, name);
    try {
      // 被改宽了就收回来
      if (fs.statSync(file).mode & 0o077 && process.platform !== 'win32') fs.chmodSync(file, 0o600);
      return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
      return null;
    }
  }

  /** 先写好再换上，写到一半断了也不会剩半份 */
  #write(name: string, x: object) {
    fs.mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(this.#dir, 0o700);
    const file = path.join(this.#dir, name);
    const half = `${file}.${process.pid}`;
    fs.rmSync(half, { force: true });
    fs.writeFileSync(half, JSON.stringify(x), { mode: 0o600, flag: 'wx' });
    fs.renameSync(half, file);
  }
}
