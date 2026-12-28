// 让别的程序找云匠的 AI 同事（docs/10 §9.2～§9.4）。只做四件事：说一句话、收回答和进度、人工确认、喊停；没有「指明做
// 哪个操作」。底下就是电脑和手机在用的接口：说话和喊停是 POST …/ai/commands，确认是 POST …/ai/approvals/:id/decision，
// 回答从 /v1/ws 推过来；断了自己重连，从收到的地方接着收。接口的类型只在这里面用，不漏到给人用的类型里。
import type {
  AccessKeySelf,
  AiApprovalCard,
  AiApprovalOutcome,
  AiCommand,
  AiDone,
  AiReceipt,
  AiRef,
  AiSessionDetail,
  AiSessionSummary,
  AiWsEvent,
  ApiError,
  TicketAttachment,
  WsTicket,
} from '@cloudcraft/core-protocol';

export interface ConnectOptions {
  /** 云匠的地址 */
  url: string;
  /** 登录钥匙，在「设置 → 我的账号」新建 */
  key: string;
  /** 接着上次的对话说（上次的 `cc.session`）；不写就开一个新的 */
  session?: string;
  /** 这边能显示什么：只能显示字，还是念出来。不写就是只能显示字；接着上次的对话时照上次的 */
  show?: 'text' | 'voice';
  /** 说的是哪张单，例如 `M-8`；跟着第一句话一起告诉 AI */
  about?: string;
}

/** 截图、录像，或者一份文字（日志）：文件的路径，或名字加内容 */
export type SdkFile = string | { name: string; data: Uint8Array | string };

export interface SayOptions {
  files?: SdkFile[];
  about?: string;
}

/** 回答，一边想一边出。replace：前面这一段不算了，从这里重新写 */
export interface TextEvent {
  type: 'text';
  text: string;
  replace?: true;
}
/** 做了一件事，一句话 */
export interface ProgressEvent {
  type: 'progress';
  text: string;
}
/** 一样能打开看的东西：名字和地址 */
export interface CardEvent {
  type: 'card';
  name: string;
  link: string;
}
/** 要人确认。写的是什么由系统按要做的事写，不是 AI 的话 */
export interface ConfirmEvent {
  type: 'confirm';
  text: string;
  fields: { label: string; value: string }[];
  expires_at: string;
  /** 这把钥匙能不能答；不能的在本人的手机或电脑上点 */
  can_answer: boolean;
  approve(): Promise<void>;
  reject(): Promise<void>;
}
/** AI 缺一样东西，等回答；不回答这一次就到这里 */
export interface AskEvent {
  type: 'ask';
  text: string;
  why: string | null;
  /** 可以选的，也可以自己写 */
  options: string[];
  answer(text: string, o?: SayOptions): Promise<void>;
}
/** later：要钥匙的主人点头，先记下来没做 */
export type Outcome = 'done' | 'failed' | 'in_doubt' | 'not_run' | 'later';
/** 结束了。做了哪几件、各自成没成由系统给，不是 AI 说的 */
export interface DoneEvent {
  type: 'done';
  /** 没答完就结束的原因（喊停是 stopped）；答完了为空 */
  reason: string | null;
  actions: { what: string; outcome: Outcome }[];
}
export type TurnEvent = TextEvent | ProgressEvent | CardEvent | ConfirmEvent | AskEvent | DoneEvent;

/** 一次说话：`for await` 一件一件收，收到 done 为止；只能从一处收 */
export interface Turn extends AsyncIterable<TurnEvent> {
  /** 喊停：还没读到的收回，正在做的停下 */
  stop(): Promise<void>;
}

export interface Cloudcraft {
  say(text: string, o?: SayOptions): Promise<Turn>;
  /** 现在这个对话的编号，还没说过话是空的；记下来，下次 connect 时能接着说 */
  readonly session: string | null;
  /** 不再收了；AI 那边照旧做完 */
  close(): void;
}

/** 云匠没接，或者这一次做不下去了：`code` 是「领域.原因」 */
export class CloudcraftError extends Error {
  override name = 'CloudcraftError';
  code: string;
  /** HTTP 状态；不是接口退回的为 0 */
  status: number;
  constructor(code: string, message: string, status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const CALL_MS = 30_000;
const UPLOAD_MS = 300_000;
/** 这么久没收到推送，就自己去读一次 */
const QUIET_MS = 20_000;
const RETRY_MS = [300, 1000, 2000, 5000, 10_000];
/** 文字附件写进话里，太长的只留最后这么多字 */
const TEXT_FILE_CHARS = 40_000;
const MEDIA: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** 再试也没用的：钥匙不行了、没有这个空间或对话 */
const isFinal = (e: unknown): e is CloudcraftError =>
  e instanceof CloudcraftError && [401, 403, 404].includes(e.status);

export function connect(o: ConnectOptions): Cloudcraft {
  return new Conversation(o);
}

/** 会话里新来的一批：推送和自己去读，都整理成这个样子 */
type News = Pick<AiSessionDetail, 'items' | 'head_seq' | 'turn' | 'queued' | 'approvals' | 'done'>;

class Conversation implements Cloudcraft {
  session: string | null;
  readonly #o: ConnectOptions;
  readonly #base: string;
  #about: string | undefined;
  #self: Promise<AccessKeySelf> | undefined;
  #ready: Promise<string> | undefined;
  readonly #turns = new Set<Said>();
  readonly #writing = new Writing((e) => this.#turns.forEach((t) => t.push(e)));
  /** 收到第几号 */
  #seq = 0;
  #running: AiSessionDetail['turn'] = null;
  #socket: WebSocket | undefined;
  #listening = false;
  #heard = 0;

  constructor(o: ConnectOptions) {
    this.#o = o;
    this.#base = o.url.replace(/\/+$/, '');
    this.#about = o.about;
    this.session = o.session ?? null;
  }

  async say(text: string, o: SayOptions = {}): Promise<Turn> {
    const turn: Said = new Said(
      (t, x) => this.#send(turn, t, x),
      () => this.#stop(turn),
    );
    await this.#send(turn, text, o);
    return turn;
  }

  close() {
    for (const t of this.#turns) t.fail(new CloudcraftError('sdk.closed', 'closed'));
    this.#turns.clear();
    this.#socket?.close();
  }

  // ---------- 调接口 ----------

  async call<T>(method: string, path: string, body?: unknown, type?: string): Promise<T> {
    const raw = type !== undefined;
    const r = await fetch(this.#base + path, {
      method,
      headers: {
        authorization: `Bearer ${this.#o.key}`,
        ...(body === undefined ? {} : { 'content-type': type ?? 'application/json' }),
      },
      ...(body === undefined ? {} : { body: raw ? (body as BodyInit) : JSON.stringify(body) }),
      signal: AbortSignal.timeout(raw ? UPLOAD_MS : CALL_MS),
    });
    if (r.ok) return (r.status === 204 ? undefined : await r.json()) as T;
    const e = (await r.json().catch(() => null)) as Partial<ApiError> | null;
    throw new CloudcraftError(e?.code ?? 'sdk.http', e?.message ?? `HTTP ${r.status}`, r.status);
  }

  /** 这把钥匙是哪个空间的、能不能点确认 */
  #who() {
    this.#self ??= this.call<AccessKeySelf>('GET', '/v1/access-key').catch((e: unknown) => {
      this.#self = undefined;
      throw e;
    });
    return this.#self;
  }

  async #at(path: string) {
    return `/v1/workspaces/${(await this.#who()).workspace_id}${path}`;
  }

  /** 第一次说话时才开对话；接着上次的，先读到最后一号 */
  #open() {
    this.#ready ??= (async () => {
      const id =
        this.session ??
        (
          await this.call<AiSessionSummary>('POST', await this.#at('/ai/sessions'), {
            show: this.#o.show ?? 'text',
          })
        ).id;
      this.#seq = (await this.#read(id, 1)).head_seq;
      this.session = id;
      return id;
    })().catch((e: unknown) => {
      this.#ready = undefined;
      throw e;
    });
    return this.#ready;
  }

  async #read(id: string, limit: number) {
    return this.call<AiSessionDetail>('GET', await this.#at(`/ai/sessions/${id}?limit=${limit}`));
  }

  /** 送到一半断了就再送：同一个编号，云匠只收一次 */
  async #command(c: AiCommand): Promise<AiReceipt> {
    const path = await this.#at('/ai/commands');
    for (let i = 0; ; i++) {
      try {
        return await this.call<AiReceipt>('POST', path, c);
      } catch (e) {
        if (e instanceof CloudcraftError || i >= 2) throw e;
        await wait(RETRY_MS[i]!);
      }
    }
  }

  // ---------- 说话、喊停、确认 ----------

  async #send(turn: Said, text: string, o: SayOptions) {
    const session_id = await this.#open();
    const refs: AiRef[] = [];
    const about = o.about ?? this.#about;
    if (about) refs.push({ kind: 'ticket', ticket_no: about });
    let words = text;
    for (const f of o.files ?? []) {
      const file = await readFile(f);
      if ('text' in file) words += `\n\n[${file.name}]\n${file.text}`;
      else
        refs.push({
          kind: 'file',
          file_id: (
            await this.call<TicketAttachment>(
              'POST',
              await this.#at(`/request-files?name=${encodeURIComponent(file.name)}`),
              file.data,
              file.type,
            )
          ).id,
        });
    }
    const id = `sdk:${crypto.randomUUID()}`;
    turn.waiting.add(id);
    turn.stopped = false;
    this.#turns.add(turn);
    try {
      const r = await this.#command({
        type: 'send',
        mode: 'auto',
        session_id,
        client_msg_id: id,
        text: words,
        ...(refs.length ? { refs } : {}),
      });
      if (r.status === 'rejected') throw rejected(r);
    } catch (e) {
      turn.waiting.delete(id);
      this.#leave(turn);
      throw e;
    }
    this.#about = undefined;
    void this.#listen();
  }

  async #stop(turn: Said) {
    if (!turn.waiting.size || !this.session) return;
    const session_id = this.session;
    turn.stopped = true;
    // 收到的可能慢半拍，先读一次现在在做哪一轮
    this.#take(await this.#read(session_id, 1), false);
    const id = () => `sdk:${crypto.randomUUID()}`;
    for (const target_client_msg_id of turn.waiting)
      await this.#command({
        type: 'withdraw',
        session_id,
        client_msg_id: id(),
        target_client_msg_id,
      });
    if (this.#running)
      await this.#command({
        type: 'stop',
        session_id,
        client_msg_id: id(),
        turn_id: this.#running.id,
      });
    await this.#settle();
  }

  async #confirmOf(c: AiApprovalCard): Promise<ConfirmEvent> {
    const { can_confirm } = await this.#who();
    const decide = async (decision: 'approved' | 'denied') => {
      const r = await this.call<AiApprovalOutcome>(
        'POST',
        await this.#at(`/ai/approvals/${c.id}/decision`),
        { decision },
      );
      if (r.status !== 'done' && r.status !== decision)
        throw new CloudcraftError(`approval.${r.status}`, `the confirmation is ${r.status}`);
    };
    return {
      type: 'confirm',
      text: c.description,
      fields: c.fields,
      expires_at: c.expires_at,
      can_answer: can_confirm && !c.strong_auth,
      approve: () => decide('approved'),
      reject: () => decide('denied'),
    };
  }

  // ---------- 收 ----------

  /** 有没答完的就一直连着：断了重连，从收到的地方接着收；很久没动静就自己去读一次 */
  async #listen() {
    if (this.#listening) return;
    this.#listening = true;
    const quiet = setInterval(() => {
      if (Date.now() - this.#heard > QUIET_MS) void this.#refresh();
    }, QUIET_MS / 2);
    try {
      for (let failed = 0; this.#turns.size;) {
        try {
          const { workspace_id } = await this.#who();
          const { ticket } = await this.call<WsTicket>('POST', '/v1/ws-ticket', { workspace_id });
          if (!this.#turns.size) break;
          if (await this.#follow(ticket)) failed = 0;
        } catch (e) {
          if (isFinal(e)) return this.#fail(e);
        }
        if (this.#turns.size) await wait(RETRY_MS[Math.min(failed++, RETRY_MS.length - 1)]!);
      }
    } finally {
      clearInterval(quiet);
      this.#listening = false;
    }
  }

  /** 跟着一条连接收到它断；连上过没有 */
  #follow(ticket: string) {
    return new Promise<boolean>((over) => {
      const ws = new WebSocket(`${this.#base.replace(/^http/, 'ws')}/v1/ws?ticket=${ticket}`);
      this.#socket = ws;
      let up = false;
      ws.onmessage = (m) => {
        this.#heard = Date.now();
        const e = JSON.parse(String(m.data)) as AiWsEvent | { op: 'hello' };
        if (e.op !== 'hello') return this.#hear(e);
        up = true;
        ws.send(
          JSON.stringify({
            op: 'ai.watch',
            sessions: [
              { session_id: this.session, last_seq: this.#seq, ...this.#writing.position() },
            ],
          }),
        );
      };
      ws.onerror = () => {};
      ws.onclose = () => {
        if (this.#socket === ws) this.#socket = undefined;
        over(up);
      };
      if (!this.#turns.size) ws.close();
    });
  }

  #hear(e: AiWsEvent) {
    if (!('session_id' in e.data) || e.data.session_id !== this.session) return;
    if (e.op === 'ai.ev') this.#take(e.data);
    else if (e.op === 'ai.delta') this.#writing.delta(e.data);
    else if (e.op === 'ai.snapshot') this.#writing.snapshot(e.data);
    else if (e.op === 'ai.resync') void this.#refresh();
  }

  async #refresh() {
    if (!this.session || !this.#turns.size) return;
    try {
      this.#take(await this.#read(this.session, 200));
      this.#heard = Date.now();
    } catch (e) {
      if (isFinal(e)) this.#fail(e);
    }
  }

  #take(d: News, settle = true) {
    const news = d.items.filter((x) => x.seq > this.#seq);
    this.#seq = Math.max(this.#seq, d.head_seq);
    this.#running = d.turn;
    for (const x of news) {
      if (x.kind === 'assistant') this.#writing.whole(x.text);
      for (const t of this.#turns) {
        if (x.tool?.did) t.push({ type: 'progress', text: x.tool.did });
        // 自己定了做法的（chose）不用回答
        if (x.question && !x.question.chose) t.asked = x.question;
      }
    }
    for (const c of d.approvals)
      for (const t of this.#turns)
        if (!t.cards.has(c.id)) {
          t.cards.add(c.id);
          t.push(this.#confirmOf(c));
        }
    for (const t of this.#turns)
      for (const x of d.done ?? [])
        if (t.done(x)) {
          this.#leave(t);
          break;
        }
    // 没在答、也没在排队，却没有自己那句的结果：被退回了，或者还没轮到
    if (settle && !d.turn && this.#turns.size) void this.#settle(d.queued);
  }

  async #settle(queued: AiSessionDetail['queued'] = []) {
    for (const t of this.#turns)
      for (const id of t.waiting) {
        if (queued.some((q) => q.client_msg_id === id)) continue;
        const r = await this.#at(`/ai/inbox/${encodeURIComponent(id)}?session_id=${this.session}`)
          .then((path) => this.call<AiReceipt>('GET', path))
          .catch(() => null);
        if (r?.status !== 'rejected' || !t.waiting.has(id)) continue;
        if (r.reason !== 'withdrawn') t.fail(rejected(r));
        else if (!t.done({ client_msg_ids: [id], reason: 'stopped', actions: [], cards: [] }))
          continue;
        this.#leave(t);
        break;
      }
  }

  #fail(e: CloudcraftError) {
    for (const t of this.#turns) t.fail(e);
    this.#turns.clear();
    this.#socket?.close();
  }

  /** 都收完了就断开，免得程序一直不退出 */
  #leave(t: Said) {
    this.#turns.delete(t);
    if (!this.#turns.size) this.#socket?.close();
  }
}

const rejected = (r: AiReceipt) =>
  new CloudcraftError(`ai.${r.reason ?? 'rejected'}`, `not taken: ${r.reason ?? 'rejected'}`);

async function readFile(
  f: SdkFile,
): Promise<{ name: string; text: string } | { name: string; data: Uint8Array; type: string }> {
  const { name, data } =
    typeof f === 'string'
      ? {
          name: f.replace(/^.*[\\/]/, ''),
          data: await (await import('node:fs/promises')).readFile(f),
        }
      : f;
  const type = MEDIA[/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? ''];
  if (type)
    return { name, data: typeof data === 'string' ? new TextEncoder().encode(data) : data, type };
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  if (text.includes('\0'))
    throw new CloudcraftError(
      'sdk.file_type',
      `${name}: only pictures (png, jpg), recordings (mp4, mov, webm) and text`,
    );
  return {
    name,
    text: text.length > TEXT_FILE_CHARS ? `…\n${text.slice(-TEXT_FILE_CHARS)}` : text,
  };
}

/**
 * 正在写的这一段：逐字推来的和写完以后的全文对上，同一段字只给一次。推送和会话记录走两条路，谁先到都行：
 * 上一段的全文还没到就来了下一段的字，先放着；全文已经给过的，晚到的字不要。
 */
class Writing {
  readonly #emit: (e: TextEvent) => void;
  #gen: { key: string; at: object; text: string } | undefined;
  /** 这一段已经给出去的字，和它是哪一次写的 */
  #shown = '';
  #from: string | undefined;
  /** 上一段的全文 */
  #last = '';
  #first = true;

  constructor(emit: (e: TextEvent) => void) {
    this.#emit = emit;
  }

  delta(d: Extract<AiWsEvent, { op: 'ai.delta' }>['data']) {
    const key = keyOf(d);
    const had = this.#gen?.key === key ? this.#gen.text : '';
    // 中间缺了一段：等全文
    if (d.offset > had.length) return;
    this.#at(d, had.slice(0, d.offset) + d.text);
  }

  snapshot(d: Extract<AiWsEvent, { op: 'ai.snapshot' }>['data']) {
    this.#at(d, d.text);
  }

  whole(text: string) {
    if (text) this.#show(text);
    if (this.#shown) this.#first = false;
    this.#last = text || this.#last;
    this.#shown = '';
    this.#from = undefined;
    this.#live();
  }

  /** 重连时说收到哪了 */
  position() {
    return this.#gen ? { ...this.#gen.at, offset: this.#gen.text.length } : {};
  }

  #at(d: { turn_id: number; attempt: number; run_epoch: number }, text: string) {
    const { turn_id, attempt, run_epoch } = d;
    this.#gen = { key: keyOf(d), at: { turn_id, attempt, run_epoch }, text };
    this.#live();
  }

  #live() {
    const g = this.#gen;
    if (!g || this.#last.startsWith(g.text)) return;
    if (this.#shown && this.#from !== g.key) return;
    this.#from = g.key;
    this.#show(g.text);
  }

  #show(full: string) {
    const gap = this.#first ? '' : '\n\n';
    if (full.startsWith(this.#shown)) {
      const text = full.slice(this.#shown.length);
      if (text) this.#emit({ type: 'text', text: this.#shown ? text : gap + text });
    } else this.#emit({ type: 'text', text: gap + full, replace: true });
    this.#shown = full;
  }
}
const keyOf = (d: { turn_id: number; attempt: number; run_epoch: number }) =>
  `${d.turn_id}:${d.attempt}:${d.run_epoch}`;

/** 答完了没有要看还有没有没答的；回答了 AI 的问题，就接着收下一段 */
const SETTLED = Symbol('settled');
type Queued = TurnEvent | Promise<ConfirmEvent> | typeof SETTLED;

class Said implements Turn {
  /** 说了还没答的那几句 */
  readonly waiting = new Set<string>();
  readonly cards = new Set<string>();
  stopped = false;
  asked: { text: string; why: string | null; options: string[] } | undefined;
  stop: () => Promise<void>;
  readonly #answer: (text: string, o: SayOptions) => Promise<void>;
  readonly #queue: Queued[] = [];
  #error: Error | undefined;
  #wake: (() => void) | undefined;
  #reason: string | null = null;
  readonly #actions: DoneEvent['actions'] = [];
  readonly #links = new Map<string, CardEvent>();
  readonly #events: AsyncGenerator<TurnEvent>;

  constructor(answer: (text: string, o: SayOptions) => Promise<void>, stop: () => Promise<void>) {
    this.#answer = answer;
    this.stop = stop;
    this.#events = this.#run();
  }

  [Symbol.asyncIterator]() {
    return this.#events;
  }

  push(e: Queued) {
    // 拿不到确认卡的样子（断线、钥匙作废）就让收的人在那里看到，不在别处报
    if (e instanceof Promise) e.catch(() => {});
    this.#queue.push(e);
    this.#wake?.();
  }

  fail(e: Error) {
    this.#error = e;
    this.#wake?.();
  }

  /** 是不是自己的；都答完了为真 */
  done(d: Omit<AiDone, 'turn_id'>): boolean {
    const mine = d.client_msg_ids.filter((id) => this.waiting.delete(id));
    if (!mine.length) return false;
    this.#reason = d.reason;
    this.#actions.push(...d.actions);
    for (const c of d.cards) this.#links.set(c.link, { type: 'card', ...c });
    if (this.waiting.size) return false;
    const { asked } = this;
    this.asked = undefined;
    if (asked && !d.reason)
      this.push({
        type: 'ask',
        text: asked.text,
        why: asked.why,
        options: asked.options,
        answer: (text, o = {}) => this.#answer(text, o),
      });
    this.push(SETTLED);
    return true;
  }

  async *#run(): AsyncGenerator<TurnEvent> {
    for (;;) {
      const e = this.#queue.shift();
      if (e === SETTLED) {
        if (this.waiting.size) continue;
        yield* this.#links.values();
        yield { type: 'done', reason: this.#reason, actions: this.#actions };
        return;
      }
      if (e) yield await e;
      else if (this.#error) throw this.#error;
      else await new Promise<void>((r) => (this.#wake = r));
    }
  }
}
