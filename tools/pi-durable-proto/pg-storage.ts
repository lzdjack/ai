/* eslint-disable @typescript-eslint/no-explicit-any -- 原型：pi-durable 的记录类型没有逐个写出，正式实现不沿用 */
// pi-durable 的 PostgreSQL 存储：实现它公开的 Storage 接口。
// 每次提交先锁会话行并核对租约令牌；令牌不对就整批失败，失去会话的旧进程因此写不进任何东西。
import { apply, type Op } from '@earendil-works/chord/delta';
import { StorageRequestError, type Storage } from '@earendil-works/pi-durable';
import type { Pool, PoolClient } from 'pg';

export class LeaseLost extends Error {}

type Any = any;
const num = (v: Any) => (v === null || v === undefined ? undefined : Number(v));
const scopeKey = (s: Any) =>
  s.kind === 'session' ? 's' : s.kind === 'conversation' ? `c${s.conversationId}` : `t${s.taskId}`;
// JSON 文本里控制字符和落单的代理项都是转义形式，PostgreSQL 的 text 存得下
const enc = (v: unknown) => JSON.stringify(v);
const addressKey = (a: Any) =>
  enc([a.kind, scopeKey(a.scope), a.key === undefined ? 0 : 1, a.key ?? '']);
const currentOnly = (r: Any) => r.scope.kind !== 'conversation' || r.history === 'latest';
const claimOf = (w: Any): [number, string] | undefined =>
  w.type === 'document.create' || w.type === 'document.copy'
    ? [w.record.id, 'document']
    : w.type === 'document.change' || w.type === 'document.retire'
      ? undefined
      : [w.value.id, w.type];

function scanStart(requested: Any, cursor: Any, fallback: 'ascending' | 'descending') {
  const valid = (o: Any) => o === 'ascending' || o === 'descending';
  if (requested !== undefined && !valid(requested))
    throw new StorageRequestError(`Invalid scan order: ${requested}`);
  if (cursor === undefined)
    return { order: requested ?? fallback, after: undefined as number | undefined };
  if (!Number.isSafeInteger(cursor.after) || (cursor.order !== undefined && !valid(cursor.order)))
    throw new StorageRequestError('Invalid storage cursor');
  const order = cursor.order ?? fallback;
  if (requested !== undefined && requested !== order)
    throw new StorageRequestError(
      `The cursor continues a ${order} scan; the query asks for ${requested}`,
    );
  return { order, after: cursor.after as number };
}
const page = (items: Any[], limit: number, order = 'ascending') =>
  items.length <= limit
    ? { items }
    : { items: items.slice(0, limit), next: { after: items[limit - 1].id, order } };

type Action = { create?: Any; content?: Any; copy?: Any; retire: boolean };

function documentActions(writes: readonly Any[]) {
  const actions = new Map<number, Action>();
  for (const w of writes) {
    if (!w.type.startsWith('document.')) continue;
    const id = w.record?.id ?? w.id;
    const a = actions.get(id) ?? { retire: false };
    actions.set(id, a);
    if (w.type === 'document.retire') {
      if (a.retire) throw new Error(`Document ${id} is retired more than once`);
      a.retire = true;
      continue;
    }
    if (a.create || a.content || a.copy)
      throw new Error(`Document ${id} has more than one content command`);
    if (w.type !== 'document.change') a.create = w.record;
    if (w.type === 'document.copy') a.copy = w.source;
    else a.content = w.content;
  }
  return actions;
}

export interface SessionRef {
  pool: Pool;
  workspaceId: string;
  sessionId: string;
  leaseToken: number;
}

export class PgStorage {
  #ref: SessionRef;
  #nextId: number;
  #closed = false;
  #inflight = new Set<Promise<unknown>>();
  /** 测量用：提交次数和每次耗时 */
  readonly commitMs: number[] = [];

  private constructor(ref: SessionRef, nextId: number) {
    this.#ref = ref;
    this.#nextId = nextId;
  }

  static async open(ref: SessionRef): Promise<PgStorage & Storage> {
    const s = new PgStorage(ref, 0);
    const { rows } = await s.#tx('', (c) =>
      c.query('select next_id from pd.sessions where session_id = $1 and lease_token = $2', [
        ref.sessionId,
        ref.leaseToken,
      ]),
    );
    if (!rows[0]) throw new LeaseLost(`lease of ${ref.sessionId} is gone`);
    s.#nextId = Number(rows[0].next_id);
    return s as Any;
  }

  async #tx<T>(mode: string, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error('PgStorage is closed');
    const run = (async () => {
      const c = await this.#ref.pool.connect();
      let broken: Error | undefined;
      try {
        await c.query(`begin ${mode}`);
        await c.query("select set_config('app.workspace_id', $1, true)", [this.#ref.workspaceId]);
        const r = await fn(c);
        await c.query('commit');
        return r;
      } catch (e) {
        await c.query('rollback').catch((x) => (broken = x));
        throw e;
      } finally {
        c.release(broken);
      }
    })();
    this.#inflight.add(run);
    try {
      return await run;
    } finally {
      this.#inflight.delete(run);
    }
  }
  /** 单条查询；sql 里 $1 固定是会话号 */
  #rows(sql: string, ...params: unknown[]): Promise<Any[]> {
    return this.#tx(
      'read only',
      async (c) => (await c.query(sql, [this.#ref.sessionId, ...params])).rows,
    );
  }
  /** 多条查询要看到同一个已提交状态 */
  #snapshot<T>(fn: (q: Query) => Promise<T>) {
    return this.#tx('isolation level repeatable read read only', (c) => fn(this.#query(c)));
  }
  #query(c: PoolClient): Query {
    return async (sql, ...params) => (await c.query(sql, [this.#ref.sessionId, ...params])).rows;
  }

  async commit(
    batches: readonly (readonly Any[])[],
    receive: (i: number, seq: Any) => void,
  ): Promise<Any> {
    const started = performance.now();
    const seqs: number[] = [];
    let refused: { error: unknown } | undefined;
    let nextId = this.#nextId;
    await this.#tx('', async (c) => {
      const q = this.#query(c);
      const [session] = await q(
        'select next_id, next_seq from pd.sessions where session_id = $1 and lease_token = $2 for update',
        this.#ref.leaseToken,
      );
      if (!session) throw new LeaseLost(`lease of ${this.#ref.sessionId} is gone`);
      let seq = Number(session.next_seq);
      const state = await CommitState.read(q, batches);
      for (const writes of batches) {
        let actions: Map<number, Action>;
        try {
          actions = documentActions(writes);
          state.check(writes, actions);
        } catch (error) {
          refused = { error };
          break;
        }
        const copyError = await this.#resolveCopies(q, actions);
        if (copyError) {
          refused = { error: copyError };
          break;
        }
        state.apply(writes, actions, seq);
        await this.#write(c, writes, actions, seq, state);
        for (const w of writes) nextId = Math.max(nextId, (claimOf(w)?.[0] ?? 0) + 1);
        seqs.push(seq++);
      }
      if (seqs.length > 0)
        await q(
          'update pd.sessions set next_id = greatest(next_id, $2), next_seq = $3 where session_id = $1',
          nextId,
          seq,
        );
    });
    this.#nextId = Math.max(this.#nextId, nextId);
    this.commitMs.push(performance.now() - started);
    seqs.forEach((s, i) => receive(i, s));
    return refused
      ? { kind: 'refused', stored: seqs.length, refused: refused.error }
      : { kind: 'stored', stored: seqs.length };
  }

  /** 数据库出错照常抛出（整批回滚）；只有复制源不合规才算拒绝 */
  async #resolveCopies(q: Query, actions: Map<number, Action>): Promise<Error | undefined> {
    for (const [id, a] of actions) {
      if (!a.copy) continue;
      const refuse = (why: unknown) =>
        new Error(`Document copy ${id} was rejected`, { cause: why });
      let stored: Any;
      try {
        stored = await materialize(q, a.copy.id, a.copy.at);
      } catch (e) {
        if (e instanceof StorageRequestError) return refuse(e);
        throw e;
      }
      if (!stored) return refuse(new Error(`Fork source document ${a.copy.id} cannot be read`));
      const { record: from } = stored;
      const to = a.create;
      const same = ['kind', 'key', 'history', 'fork'].every((k) => from[k] === to[k]);
      if (from.scope.kind !== 'conversation' || to.scope.kind !== 'conversation' || !same)
        return refuse(
          new Error(`Fork source document ${a.copy.id} does not match the copied record`),
        );
      a.content = { kind: 'base', version: stored.version, value: stored.value };
    }
    return undefined;
  }

  async #write(
    c: PoolClient,
    writes: readonly Any[],
    actions: Map<number, Action>,
    seq: number,
    state: CommitState,
  ) {
    const { sessionId, workspaceId } = this.#ref;
    const insert = async (
      table: string,
      columns: [string, string][],
      rows: unknown[][],
      conflict = '',
    ) => {
      if (rows.length === 0) return;
      const names = columns.map(([n]) => n).join(', ');
      const casts = columns
        .map(([, t], i) => `$${i + 3}::${t === 'json' ? 'text' : t}[]`)
        .join(', ');
      const cells = columns.map(([n, t]) => (t === 'json' ? `r.${n}::json` : `r.${n}`)).join(', ');
      await c.query(
        `insert into pd.${table} (session_id, workspace_id, ${names})
         select $1, $2, ${cells} from unnest(${casts}) as r(${names}) ${conflict}`,
        [sessionId, workspaceId, ...columns.map((_, i) => rows.map((r) => r[i]))],
      );
    };
    const of = (type: string) => [
      ...new Map(writes.filter((w) => w.type === type).map((w) => [w.value.id, w.value])).values(),
    ];
    const claims = new Map(writes.flatMap((w) => (claimOf(w) ? [claimOf(w)!] : [])));
    await insert(
      'record_ids',
      [
        ['id', 'bigint'],
        ['record_type', 'text'],
      ],
      [...claims],
      'on conflict do nothing',
    );
    await insert(
      'conversations',
      [
        ['id', 'bigint'],
        ['owner_conversation_id', 'bigint'],
        ['owner_task_id', 'bigint'],
        ['record', 'json'],
      ],
      of('conversation').map((v) => [
        v.id,
        v.owner?.conversationId ?? null,
        v.owner?.taskId ?? null,
        enc(v),
      ]),
    );
    await insert(
      'entries',
      [
        ['id', 'bigint'],
        ['conversation_id', 'bigint'],
        ['head', 'bigint'],
        ['commit_seq', 'bigint'],
        ['record', 'json'],
      ],
      of('entry').map((v) => [v.id, v.conversationId, v.head ?? null, seq, enc(v)]),
    );
    await insert(
      'tasks',
      [
        ['id', 'bigint'],
        ['conversation_id', 'bigint'],
        ['kind', 'text'],
        ['status', 'text'],
        ['abort_requested', 'boolean'],
        ['background', 'boolean'],
        ['record', 'json'],
      ],
      of('task').map((v) => [
        v.id,
        v.conversationId,
        enc(v.kind),
        v.state.status,
        !!v.abortRequested,
        !!v.background,
        enc(v),
      ]),
      `on conflict (session_id, id) do update set conversation_id = excluded.conversation_id, kind = excluded.kind,
       status = excluded.status, abort_requested = excluded.abort_requested, background = excluded.background, record = excluded.record`,
    );
    await insert(
      'submissions',
      [
        ['id', 'bigint'],
        ['conversation_id', 'bigint'],
        ['request_id', 'text'],
        ['status', 'text'],
        ['record', 'json'],
      ],
      of('submission').map((v) => [
        v.id,
        v.conversationId,
        v.requestId === undefined ? null : enc(v.requestId),
        v.status,
        enc(v),
      ]),
      `on conflict (session_id, id) do update set conversation_id = excluded.conversation_id,
       request_id = excluded.request_id, status = excluded.status, record = excluded.record`,
    );
    const changed = [...actions]
      .filter(([, a]) => a.create || a.retire)
      .map(([id]) => state.documents.get(id));
    await insert(
      'documents',
      [
        ['id', 'bigint'],
        ['address', 'text'],
        ['scope', 'text'],
        ['kind', 'text'],
        ['created_at', 'bigint'],
        ['retired_at', 'bigint'],
        ['record', 'json'],
      ],
      changed.map((r) => [
        r.id,
        addressKey(r),
        scopeKey(r.scope),
        enc(r.kind),
        r.createdAt,
        r.retiredAt ?? null,
        enc(r),
      ]),
      'on conflict (session_id, id) do update set retired_at = excluded.retired_at, record = excluded.record',
    );
    // 只留当前值的文档：写新基线或退役时清掉旧版本
    const cleared = [...actions].filter(
      ([id, a]) => currentOnly(state.documents.get(id)) && (a.content?.kind === 'base' || a.retire),
    );
    if (cleared.length > 0)
      await c.query(
        'delete from pd.document_revisions where session_id = $1 and document_id = any($2::bigint[])',
        [sessionId, cleared.map(([id]) => id)],
      );
    await insert(
      'document_revisions',
      [
        ['document_id', 'bigint'],
        ['seq', 'bigint'],
        ['kind', 'text'],
        ['version', 'int'],
        ['content', 'json'],
      ],
      [...actions]
        .filter(([id, a]) => a.content && !(a.retire && currentOnly(state.documents.get(id))))
        .map(([id, a]) => [
          id,
          seq,
          a.content.kind,
          a.content.version,
          enc(a.content.kind === 'base' ? a.content.value : a.content.ops),
        ]),
    );
  }

  async mintId(): Promise<Any> {
    if (this.#closed) throw new Error('PgStorage is closed');
    if (!Number.isSafeInteger(this.#nextId)) throw new Error('ID space is exhausted');
    return this.#nextId++;
  }

  async conversation(id: number) {
    return (
      await this.#rows('select record from pd.conversations where session_id = $1 and id = $2', id)
    )[0]?.record;
  }
  async task(id: number) {
    return (
      await this.#rows('select record from pd.tasks where session_id = $1 and id = $2', id)
    )[0]?.record;
  }
  async submission(id: number) {
    return (
      await this.#rows('select record from pd.submissions where session_id = $1 and id = $2', id)
    )[0]?.record;
  }
  async submissionByRequest(conversationId: number, requestId: string) {
    const rows = await this.#rows(
      'select record from pd.submissions where session_id = $1 and conversation_id = $2 and request_id = $3',
      conversationId,
      enc(requestId),
    );
    return rows[0]?.record;
  }
  async #scan(table: string, query: Any, limit: number, cursor: Any, filters: [string, unknown][]) {
    const { order, after } = scanStart(query.order, cursor, 'ascending');
    const params: unknown[] = [];
    const where = ['session_id = $1'];
    const add = (clause: string, v: unknown) => where.push(`${clause} $${params.push(v) + 1}`);
    if (after !== undefined) add(order === 'ascending' ? 'id >' : 'id <', after);
    for (const [column, v] of filters) if (v !== undefined) add(`${column} =`, v);
    params.push(limit + 1);
    const rows = await this.#rows(
      `select record from pd.${table} where ${where.join(' and ')} order by id ${order === 'ascending' ? 'asc' : 'desc'} limit $${params.length + 1}`,
      ...params,
    );
    return page(
      rows.map((r) => r.record),
      limit,
      order,
    );
  }
  async scanConversations(query: Any, limit: number, cursor: Any) {
    return this.#scan('conversations', query, limit, cursor, [
      ['owner_conversation_id', query.ownerConversationId],
      ['owner_task_id', query.ownerTaskId],
    ]);
  }
  async scanTasks(query: Any, limit: number, cursor: Any) {
    return this.#scan('tasks', query, limit, cursor, [
      ['conversation_id', query.conversationId],
      ['kind', query.kind === undefined ? undefined : enc(query.kind)],
      ['status', query.status],
      ['abort_requested', query.abortRequested],
      ['background', query.background],
    ]);
  }
  async scanSubmissions(query: Any, limit: number, cursor: Any) {
    return this.#scan('submissions', query, limit, cursor, [
      ['conversation_id', query.conversationId],
      ['status', query.status],
    ]);
  }

  entry(a: number, b: Any, context?: unknown): Promise<Any> {
    const scoped = context !== undefined;
    const id = scoped ? b : a;
    if (!Number.isSafeInteger(id))
      return Promise.reject(new StorageRequestError('Storage.entry() requires an entry ID'));
    return this.#snapshot(async (q) => {
      const lineage = scoped ? await ancestry(q, a, undefined) : undefined;
      const [row] = await q(
        'select record, commit_seq from pd.entries where session_id = $1 and id = $2',
        id,
      );
      if (!row) return undefined;
      if (lineage) {
        const at = lineage.find((s) => s.id === row.record.conversationId);
        if (!at || (at.upper !== undefined && id > at.upper)) return undefined;
      }
      return { entry: row.record, commitSeq: Number(row.commit_seq) };
    });
  }
  findLatestHeadMarker(conversationId: number, upTo: number | undefined): Promise<Any> {
    return this.#snapshot(async (q) => {
      for (const s of await ancestry(q, conversationId, upTo)) {
        const [row] = await q(
          `select record from pd.entries where session_id = $1 and conversation_id = $2 and head is not null
           and id <= $3 order by id desc limit 1`,
          s.id,
          s.upper ?? Number.MAX_SAFE_INTEGER,
        );
        if (row) return row.record;
      }
      return undefined;
    });
  }
  async scanEntries(query: Any, limit: number, cursor: Any): Promise<Any> {
    const { order, after } = scanStart(query.order, cursor, 'descending');
    const asc = order === 'ascending';
    return this.#snapshot(async (q) => {
      const segments = await ancestry(q, query.conversationId, query.maxEntryId);
      if (asc) segments.reverse();
      let low = query.minEntryId ?? 0;
      let high = Number.MAX_SAFE_INTEGER;
      if (after !== undefined && asc) low = Math.max(low, after + 1);
      if (after !== undefined && !asc) high = after - 1;
      const items: Any[] = [];
      for (const s of segments) {
        const rows = await q(
          `select record from pd.entries where session_id = $1 and conversation_id = $2 and id >= $3 and id <= $4
           order by id ${asc ? 'asc' : 'desc'} limit $5`,
          s.id,
          low,
          Math.min(high, s.upper ?? high),
          limit + 1 - items.length,
        );
        items.push(...rows.map((r) => r.record));
        if (items.length > limit) break;
      }
      return page(items, limit, order);
    });
  }

  async findDocument(address: Any, at: Any): Promise<Any> {
    const alive =
      at === 'current'
        ? 'retired_at is null'
        : 'created_at <= $3 and (retired_at is null or retired_at > $3)';
    const rows = await this.#rows(
      `select record from pd.documents where session_id = $1 and address = $2 and ${alive} order by created_at desc limit 1`,
      addressKey(address),
      ...(at === 'current' ? [] : [at]),
    );
    return rows[0]?.record;
  }
  document(id: number, at: Any): Promise<Any> {
    return this.#snapshot((q) => materialize(q, id, at));
  }
  async scanDocuments(query: Any, limit: number, cursor: Any): Promise<Any> {
    if (cursor !== undefined && !Number.isSafeInteger(cursor.after))
      throw new StorageRequestError('Invalid storage cursor');
    const params: unknown[] = [scopeKey(query.scope), cursor?.after ?? -1];
    const where = ['session_id = $1', 'scope = $2', 'id > $3'];
    if (query.kind !== undefined) where.push(`kind = $${params.push(enc(query.kind)) + 1}`);
    if (query.at === 'current') where.push('retired_at is null');
    else {
      const p = `$${params.push(query.at) + 1}`;
      where.push(`created_at <= ${p} and (retired_at is null or retired_at > ${p})`);
    }
    params.push(limit + 1);
    const rows = await this.#rows(
      `select record from pd.documents where ${where.join(' and ')} order by id limit $${params.length + 1}`,
      ...params,
    );
    return page(
      rows.map((r) => r.record),
      limit,
    );
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled([...this.#inflight]);
  }
}

type Query = (sql: string, ...params: unknown[]) => Promise<Any[]>;

/** 会话分叉链：从自己到根，每段带「看得到哪条为止」 */
async function ancestry(q: Query, id: number, upper: number | undefined) {
  const chain: { id: number; upper: number | undefined }[] = [];
  let next: number | undefined = id;
  while (next !== undefined) {
    const [row] = await q(
      'select record from pd.conversations where session_id = $1 and id = $2',
      next,
    );
    if (!row) throw new StorageRequestError(`Unknown conversation: ${next}`);
    chain.push({ id: next, upper });
    const parent = row.record.parent;
    if (parent) upper = upper === undefined ? parent.at : Math.min(upper, parent.at);
    next = parent?.conversationId;
  }
  return chain;
}

async function materialize(q: Query, id: number, at: Any): Promise<Any> {
  const [row] = await q('select record from pd.documents where session_id = $1 and id = $2', id);
  if (!row) return undefined;
  const record = row.record;
  if (at !== 'current') {
    if (currentOnly(record))
      throw new StorageRequestError(`Document ${id} does not retain historical content`);
    if (record.createdAt > at || (record.retiredAt !== undefined && at >= record.retiredAt))
      return undefined;
  } else if (record.retiredAt !== undefined) return undefined;
  const revisions = await q(
    `select seq, kind, version, content from pd.document_revisions where session_id = $1 and document_id = $2 and seq <= $3
     and seq >= (select max(seq) from pd.document_revisions where session_id = $1 and document_id = $2 and kind = 'base' and seq <= $3)
     order by seq`,
    id,
    at === 'current' ? Number.MAX_SAFE_INTEGER : at,
  );
  const [base, ...tail] = revisions;
  if (!base) throw new Error(`Document ${id} is missing a required base`);
  let value = base.content;
  for (const r of tail) {
    if (r.kind !== 'delta' || r.version !== base.version)
      throw new Error(`Document ${id} crosses a stored version boundary without a base`);
    value = apply(value, r.content as Op[]);
  }
  return { record, version: base.version, value, deltasSinceBase: tail.length };
}

/** 一次提交的检查状态：开始时读一遍库，每接受一批就在内存里往前推 */
class CommitState {
  ids = new Map<number, string>();
  documents = new Map<number, Any>();
  versions = new Map<number, number>();
  current = new Map<string, number | undefined>();

  static async read(q: Query, batches: readonly (readonly Any[])[]) {
    const s = new CommitState();
    const writes = batches.flat();
    const ids = writes.flatMap((w) => claimOf(w)?.[0] ?? []);
    const docs = writes
      .filter((w) => w.type.startsWith('document.'))
      .map((w) => w.record?.id ?? w.id);
    const addresses = writes.filter((w) => w.record).map((w) => addressKey(w.record));
    if (ids.length > 0)
      for (const r of await q(
        'select id, record_type from pd.record_ids where session_id = $1 and id = any($2::bigint[])',
        ids,
      ))
        s.ids.set(Number(r.id), r.record_type);
    if (docs.length > 0) {
      const rows = await q(
        `select d.id, d.record, (select version from pd.document_revisions r where r.session_id = d.session_id
           and r.document_id = d.id order by seq desc limit 1) as version
         from pd.documents d where d.session_id = $1 and d.id = any($2::bigint[])`,
        docs,
      );
      for (const r of rows) {
        s.documents.set(Number(r.id), r.record);
        if (num(r.version) !== undefined) s.versions.set(Number(r.id), Number(r.version));
      }
    }
    if (addresses.length > 0)
      for (const r of await q(
        'select id, address from pd.documents where session_id = $1 and retired_at is null and address = any($2::text[])',
        addresses,
      ))
        s.current.set(r.address, Number(r.id));
    return s;
  }

  check(writes: readonly Any[], actions: Map<number, Action>) {
    const claimed = new Map<number, string>();
    for (const w of writes) {
      const claim = claimOf(w);
      if (!claim) continue;
      const [id, type] = claim;
      const before = this.ids.get(id);
      const earlier = claimed.get(id);
      // 任务和提交可以反复写，其余类型的编号只能用一次
      const rewritable = type === 'task' || type === 'submission';
      if (before !== undefined && !(rewritable && before === type))
        throw new Error(`ID ${id} already belongs to ${before}`);
      if (earlier !== undefined && !(rewritable && earlier === type))
        throw new Error(`ID ${id} is written more than once`);
      claimed.set(id, type);
    }
    const live = new Map<string, number>();
    for (const [id, a] of actions) {
      if (a.copy && actions.has(a.copy.id))
        throw new Error(`Document copy ${id} source is changed in the copy batch`);
      const existing = this.documents.get(id);
      if (!a.create && !existing) throw new Error(`Unknown document: ${id}`);
      if (a.create && existing) throw new Error(`Document ${id} already exists`);
      if (existing?.retiredAt !== undefined) throw new Error(`Document ${id} is retired`);
      if (a.content?.kind === 'delta') {
        const previous = this.versions.get(id);
        if (previous === undefined) throw new Error(`Document ${id} delta has no base`);
        if (previous !== a.content.version)
          throw new Error(`Document ${id} version transition requires a base`);
      }
      if (!a.create && !a.retire) continue;
      const key = addressKey(a.create ?? existing);
      let n = live.get(key) ?? (this.current.get(key) === undefined ? 0 : 1);
      if (a.retire && existing) n--;
      if (a.create && !a.retire) n++;
      live.set(key, n);
    }
    for (const n of live.values())
      if (n > 1) throw new Error('Document address already has a current incarnation');
  }

  apply(writes: readonly Any[], actions: Map<number, Action>, seq: number) {
    for (const w of writes) {
      const claim = claimOf(w);
      if (claim) this.ids.set(...claim);
    }
    for (const [id, a] of actions) {
      if (a.create) {
        const record = { ...a.create, createdAt: seq, ...(a.retire ? { retiredAt: seq } : {}) };
        this.documents.set(id, record);
        if (!a.retire) this.current.set(addressKey(record), id);
      } else if (a.retire) {
        const record = { ...this.documents.get(id), retiredAt: seq };
        this.documents.set(id, record);
        if (this.current.get(addressKey(record)) === id)
          this.current.set(addressKey(record), undefined);
      }
      if (a.content) this.versions.set(id, a.content.version);
    }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any -- 与文件开头成对 */
