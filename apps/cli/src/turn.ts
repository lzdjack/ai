// 说一句话，收到做完为止：一件一件显示，要确认的请本人按 y，缺内容的问；最后给一个数字。
import type {
  AskEvent,
  Cloudcraft,
  ConfirmEvent,
  DoneEvent,
  SayOptions,
  Turn,
} from '@cloudcraft/sdk';
import type { Screen } from './screen.ts';
import { clean, indent, oneLine } from './words.ts';

/** 退出时的数字（10 §9.5），脚本靠它判断 */
export const EXIT = { done: 0, failed: 1, waiting: 2, signedOut: 3 } as const;
export type Exit = (typeof EXIT)[keyof typeof EXIT];

type Card = Pick<ConfirmEvent, 'text' | 'fields' | 'expires_at'>;
type Question = Pick<AskEvent, 'text' | 'why' | 'options'>;

export interface Heard {
  exit: Exit;
  text: string;
  reason: string | null;
  actions: DoneEvent['actions'];
  links: { name: string; link: string }[];
  /** 停下来等人的：等什么 */
  waiting: ({ type: 'confirm' } & Card) | ({ type: 'ask' } & Question) | null;
}

export interface TurnOptions extends SayOptions {
  /** 没有人看着时，碰到要确认的也等 */
  wait: boolean;
  /** 给程序读：字不往屏幕上写 */
  quiet: boolean;
  /** 说出去了：这时知道是哪个对话 */
  onSaid: () => void;
}

const PER_ACTION = { done: '✓', failed: '✗', in_doubt: '?', not_run: '–', later: '…' } as const;

export async function talk(
  cc: Cloudcraft,
  screen: Screen,
  words: string,
  o: TurnOptions,
): Promise<Heard> {
  const { say } = screen;
  const parts: string[] = [];
  const heard: Heard = {
    exit: EXIT.done,
    text: '',
    reason: null,
    actions: [],
    links: [],
    waiting: null,
  };
  const line = (s: string) => (o.quiet ? screen.note(s) : screen.result(s));

  let turn: Turn | undefined = undefined;
  let stopping = false;
  /** 按了 Ctrl+C 就不再问了 */
  const asking = new AbortController();
  const quit = new AbortController();
  screen.onInterrupt = () => {
    if (stopping || !turn) return quit.abort();
    stopping = true;
    asking.abort();
    screen.note(say('cli.stop.now'));
    turn.stop().catch(() => {});
  };
  const quitted = new Promise<never>((_, no) =>
    quit.signal.addEventListener('abort', () => no(new Quit())),
  );
  quitted.catch(() => {});

  turn = await Promise.race([cc.say(words, o.files ? { files: o.files } : {}), quitted]);
  o.onSaid();
  const events = turn[Symbol.asyncIterator]();
  for (;;) {
    const { value: e, done } = await Promise.race([events.next(), quitted]);
    if (done) break;
    if (e.type === 'text') {
      if (e.replace && parts[e.part] && !o.quiet) screen.note(say('cli.rewrite'));
      const starts = parts[e.part] === undefined || e.replace;
      parts[e.part] = e.replace ? e.text : (parts[e.part] ?? '') + e.text;
      if (!o.quiet) screen.text(clean(e.text), !!starts);
    } else if (e.type === 'progress') screen.note(`· ${oneLine(e.text)}`);
    else if (e.type === 'card') {
      heard.links.push({ name: e.name, link: e.link });
      line(`${oneLine(e.name)}  ${oneLine(e.link)}`);
    } else if (e.type === 'confirm') {
      showCard(screen, e);
      if (screen.attended) {
        if (!e.can_answer) {
          screen.note(say('cli.confirm.phone'));
          continue;
        }
        if (await Promise.race([decide(screen, e, asking.signal), quitted])) continue;
      }
      if (o.wait) screen.note(say('cli.confirm.waiting'));
      else {
        screen.note(say('cli.confirm.left'));
        const { text, fields, expires_at } = e;
        heard.waiting = { type: 'confirm', text, fields, expires_at };
        break;
      }
    } else if (e.type === 'ask') {
      const { text, why, options } = e;
      heard.waiting = { type: 'ask', text, why, options };
      const answer = await Promise.race([question(screen, e, asking.signal), quitted]);
      if (!answer) {
        screen.note(say('cli.ask.left'));
        continue;
      }
      await Promise.race([e.answer(answer), quitted]);
      heard.waiting = null;
    } else {
      heard.reason = e.reason;
      heard.actions = e.actions;
      for (const a of e.actions)
        line(`${PER_ACTION[a.outcome]} ${say(`cli.did.${a.outcome}`, { what: oneLine(a.what) })}`);
      if (e.reason) screen.note(say(`cli.end.${e.reason}`));
    }
  }
  screen.endLine();
  heard.text = parts.join('').trim();
  heard.exit = exitOf(heard);
  return heard;
}

/** 又按了一次 Ctrl+C：不等了 */
export class Quit extends Error {}

/** 同一件事先没做成、后来做成了，按后来的算 */
function exitOf(h: Heard): Exit {
  if (h.waiting) return EXIT.waiting;
  if (h.reason) return EXIT.failed;
  const last = [...new Map(h.actions.map((a) => [a.what, a.outcome])).values()];
  if (last.some((x) => x !== 'done' && x !== 'later')) return EXIT.failed;
  return last.includes('later') ? EXIT.waiting : EXIT.done;
}

/** 卡上的字是系统写的；里面有人填的内容，换行以后缩进去，冒充不了另一行 */
function showCard(screen: Screen, e: Card) {
  screen.note(`${screen.say('cli.confirm.title')}${indent(e.text, '  ')}`);
  for (const f of e.fields)
    screen.note(
      screen.say('cli.confirm.field', {
        label: oneLine(f.label),
        value: indent(f.value, '    '),
      }),
    );
}

/** 答了，或者不用答了为真；输入关了、答不了为假 */
async function decide(screen: Screen, e: ConfirmEvent, stopped: AbortSignal) {
  const elsewhere = new AbortController();
  void e.answered.then(() => elsewhere.abort());
  const signal = AbortSignal.any([stopped, elsewhere.signal]);
  for (;;) {
    const s = (await screen.ask(screen.say('cli.confirm.prompt'), signal))?.toLowerCase();
    if (s === undefined) {
      if (elsewhere.signal.aborted && !stopped.aborted)
        screen.note(screen.say('cli.confirm.elsewhere'));
      return signal.aborted;
    }
    if (!['y', 'yes', 'n', 'no'].includes(s)) continue;
    try {
      await (s.startsWith('y') ? e.approve() : e.reject());
    } catch (x) {
      if (!String((x as { code?: string }).code).startsWith('approval.')) throw x;
      screen.note(screen.say('cli.confirm.elsewhere'));
    }
    return true;
  }
}

/** 填编号，或者直接说；没有人看着，或者不想答了，就是空 */
async function question(screen: Screen, e: AskEvent, stopped: AbortSignal) {
  const { say } = screen;
  screen.note(`? ${indent(e.text, '  ')}`);
  if (e.why) screen.note(`  ${say('cli.ask.why', { why: indent(e.why, '  ') })}`);
  e.options.forEach((x, i) => screen.note(`  ${i + 1}. ${oneLine(x)}`));
  const s = await screen.ask(
    say(e.options.length ? 'cli.ask.prompt' : 'cli.ask.prompt_free'),
    stopped,
  );
  return s && /^\d+$/.test(s) ? (e.options[Number(s) - 1] ?? s) : s;
}
