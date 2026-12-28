// cloudcraft 命令行（docs/10 §9.5）：login、logout、stop 三个命令，别的都是说话。不给每个操作做命令。
import { CloudcraftError, connect, type Cloudcraft } from '@cloudcraft/sdk';
import { login } from '@cloudcraft/sdk/login';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { Saved, type SignedIn } from './saved.ts';
import { Screen, type Streams } from './screen.ts';
import { EXIT, Quit, talk, type Exit, type Heard } from './turn.ts';
import { jsonOf, languageOf, oneLine, wordsIn, type Language, type Say } from './words.ts';

export interface Terminal extends Streams {
  env: NodeJS.ProcessEnv;
  /** 用浏览器打开一个地址；打不开也没关系，地址会写在屏幕上 */
  browse(url: string): void;
}

/** 写错了，或者做不下去：给人看的一句话 */
class Failure extends Error {
  exit: Exit;
  constructor(message: string, exit: Exit = EXIT.failed) {
    super(message);
    this.exit = exit;
  }
}

interface Asked {
  command: 'login' | 'logout' | 'stop' | 'talk' | 'help';
  words: string;
  files: string[];
  goOn: boolean;
  json: boolean;
  wait: boolean;
  url?: string | undefined;
}

function read(argv: string[], say: Say): Asked {
  const wrong = (s: string) => new Failure(`${s}\n${say('cli.usage.see')}`);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        continue: { type: 'boolean', short: 'c' },
        file: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        wait: { type: 'boolean' },
        url: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw wrong(say('cli.usage.options', { detail: oneLine((e as Error).message) }));
  }
  const { values: v, positionals } = parsed;
  const words = positionals.join(' ').trim();
  const command = v.help
    ? 'help'
    : words === 'login' || words === 'logout' || words === 'stop'
      ? words
      : 'talk';
  if (v.url !== undefined && command !== 'login') throw wrong(say('cli.usage.url'));
  if (command !== 'talk' && command !== 'help' && (v.continue || v.file || v.json || v.wait))
    throw wrong(say('cli.usage.only', { command }));
  return {
    command,
    words,
    files: v.file ?? [],
    goOn: !!v.continue,
    json: !!v.json,
    wait: !!v.wait,
    url: v.url,
  };
}

export async function run(argv: string[], term: Terminal): Promise<Exit> {
  const language = languageOf(term.env);
  const say = wordsIn(language);
  const json = argv.includes('--json');
  const screen = new Screen(term, say, json);
  const saved = new Saved(term.env);
  const me = saved.signedIn();
  let heard: Heard | undefined;
  let session: string | null = null;
  const end = (exit: Exit, error: { code: string; message: string } | null) => {
    if (json)
      term.out.write(
        `${jsonOf({
          ok: exit === EXIT.done,
          exit,
          session,
          text: heard?.text ?? '',
          reason: heard?.reason ?? null,
          actions: heard?.actions ?? [],
          links: heard?.links ?? [],
          waiting: heard?.waiting ?? null,
          error,
        })}\n`,
      );
    return exit;
  };
  try {
    const q = read(argv, say);
    if (q.command === 'help') {
      screen.result(say('cli.help'));
      return EXIT.done;
    }
    if (q.command === 'login') return await signIn(q.url, screen, term, saved, language);
    if (!me) throw new Failure(say('cli.login.needed'), EXIT.signedOut);
    if (q.command === 'logout') return await signOut(me, screen, saved, language);
    const last = saved.last();
    if (q.command === 'stop') {
      const cc = connect({ ...me, language, ...(last ? { session: last } : {}) });
      screen.note(say((await cc.stop()) ? 'cli.stop.done' : 'cli.stop.none'));
      return EXIT.done;
    }
    if (q.goOn && !last) throw new Failure(say('cli.chat.none_before'));
    if (!q.words && !screen.attended) throw new Failure(say('cli.usage.say_something'));
    const cc = connect({ ...me, language, ...(q.goOn && last ? { session: last } : {}) });
    const speak = (words: string, files: string[]) =>
      talk(cc, screen, words, {
        files,
        wait: q.wait,
        quiet: json,
        onSaid: () => {
          session = cc.session;
          if (session) saved.keep(session);
        },
      });
    try {
      if (!q.words) return await chat(cc, me, screen, q.files, speak, explain);
      heard = await speak(q.words, q.files);
      return end(heard.exit, null);
    } finally {
      cc.close();
    }
  } catch (e) {
    const { exit, code, message } = explain(e);
    if (message) screen.note(message);
    return end(exit, { code, message });
  } finally {
    screen.close();
  }

  /** 出了什么错、退出时给几 */
  function explain(e: unknown): { exit: Exit; code: string; message: string } {
    const url = me?.url ?? '';
    const as = (code: string, message: string, exit: Exit = EXIT.failed) => ({
      exit,
      code,
      message,
    });
    if (e instanceof Failure) return as('cli.failed', e.message, e.exit);
    if (e instanceof Quit) return as('cli.quit', '');
    const { code = '', message: detail } = e as NodeJS.ErrnoException;
    if (e instanceof CloudcraftError) {
      if (e.status === 401) return as(e.code, say('cli.login.dead'), EXIT.signedOut);
      if (e.code === 'sdk.file_type')
        return as(e.code, say('cli.error.file_type', { file: oneLine(detail.split(':')[0]!) }));
      if (e.status === 404 && !session) return as(e.code, say('cli.chat.gone'));
      if (e.code.startsWith('ai.') && !e.status) return as(e.code, say('cli.error.not_taken'));
      return as(e.code, oneLine(detail) || say('cli.error.other', { detail: e.code }));
    }
    if (code === 'ENOENT' || code === 'EISDIR' || code === 'EACCES')
      return as(
        'cli.file',
        say('cli.error.file', { file: oneLine((e as NodeJS.ErrnoException).path ?? detail) }),
      );
    if (e instanceof TypeError || (e as Error).name === 'TimeoutError')
      return as('cli.offline', say('cli.error.offline', { url }));
    return as('cli.other', say('cli.error.other', { detail: oneLine(detail) }));
  }
}

/** 一直聊：没在做的时候按 Ctrl+C 就走 */
async function chat(
  cc: Cloudcraft,
  me: SignedIn,
  screen: Screen,
  files: string[],
  speak: (words: string, files: string[]) => Promise<Heard>,
  explain: (e: unknown) => { exit: Exit; message: string },
): Promise<Exit> {
  screen.note(screen.say('cli.chat.hello', { space: oneLine(me.workspace) }));
  let first = files;
  for (;;) {
    const leave = new AbortController();
    screen.onInterrupt = () => leave.abort();
    const words = await screen.ask('\n> ', leave.signal);
    if (words === null) break;
    if (!words) continue;
    try {
      await speak(words, first);
      first = [];
    } catch (e) {
      const { exit, message } = explain(e);
      if (message) screen.note(message);
      if (e instanceof Quit) break;
      if (exit === EXIT.signedOut) return exit;
    }
  }
  if (cc.session) screen.note(screen.say('cli.chat.bye'));
  return EXIT.done;
}

/** 只要地址里到端口为止的那一段；写成 cloudcraft.example.com 也认 */
function serverUrl(s: string, say: Say) {
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(s);
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `${local ? 'http' : 'https'}://${s}`);
    if (u.hostname && !u.username && !u.password && !/\s/.test(s)) return u;
  } catch {
    // 下面说
  }
  throw new Failure(say('cli.usage.bad_url', { url: oneLine(s) }));
}

async function signIn(
  given: string | undefined,
  screen: Screen,
  term: Terminal,
  saved: Saved,
  language: Language,
): Promise<Exit> {
  const { say } = screen;
  const before = saved.signedIn();
  const quit = new AbortController();
  screen.onInterrupt = () => quit.abort();
  const typed = given ?? before?.url ?? (await screen.ask(say('cli.login.which'), quit.signal));
  if (quit.signal.aborted) return EXIT.failed;
  if (!typed) throw new Failure(say('cli.login.need_url'));
  const at = serverUrl(typed.trim(), say);
  const url = at.origin;
  if (at.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(at.hostname))
    screen.note(say('cli.login.plain'));
  let got;
  try {
    got = await login({
      url,
      device: os.hostname().replace(/\.local$/, '') || '?',
      language,
      signal: quit.signal,
      open: (page) => {
        screen.note(say('cli.login.number', { number: page.number }));
        screen.note(say('cli.login.opened'));
        screen.note(`  ${page.url}`);
        term.browse(page.url);
      },
    });
  } catch (e) {
    if (quit.signal.aborted) return EXIT.failed;
    const { code } = e as CloudcraftError;
    if (code === 'sdk.login_cancelled') throw new Failure(say('cli.login.cancelled'));
    if (code === 'sdk.login_timeout') throw new Failure(say('cli.login.timeout'));
    // 短码不行也是 401，那不是钥匙的事
    if (e instanceof CloudcraftError) throw new Failure(oneLine(e.message));
    throw new Failure(say('cli.error.offline', { url }));
  }
  const mine: SignedIn = { url, key: got.key, workspace: got.workspace };
  try {
    saved.signIn(mine);
  } catch (e) {
    // 存不下来，这把钥匙谁也用不了，别留着
    await endKey(mine, language).catch(() => {});
    throw new Failure(say('cli.error.saved', { detail: oneLine((e as Error).message) }));
  }
  screen.result(
    say('cli.login.done', {
      space: oneLine(got.workspace),
      url,
      date: new Date(got.expires_at).toLocaleDateString('sv-SE'),
    }),
  );
  // 上一把留着也没有人用了；它是哪个地址给的，就只告诉那个地址
  if (before && !(await endKey(before, language).catch(() => false)))
    screen.note(say('cli.login.old_left'));
  return EXIT.done;
}

/** 作废一把钥匙；本来就不能用了也算 */
const endKey = (k: SignedIn, language: Language) =>
  connect({ ...k, language })
    .endKey()
    .then(
      () => true,
      (e: unknown) => {
        if (e instanceof CloudcraftError && e.status === 401) return true;
        throw e;
      },
    );

async function signOut(me: SignedIn, screen: Screen, saved: Saved, language: Language) {
  try {
    await endKey(me, language);
  } catch {
    throw new Failure(screen.say('cli.logout.failed'));
  }
  saved.signOut();
  screen.result(screen.say('cli.logout.done'));
  return EXIT.done;
}
