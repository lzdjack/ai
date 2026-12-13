// pi-durable 的 PostgreSQL 存储：实现它公开的 Storage 接口，读写 ai_record_* 一组表和 ai_durable_sessions 的
// 两个计数（docs/06 §16.3）。租约、隔离和连接由调用方给的 SessionTransaction 管：每次提交先锁会话行、核对令牌，
// 不对就抛错，整批不落库，pi-durable 随之停掉这个会话。
import { apply } from '@earendil-works/chord/delta';
import {
  StorageRequestError,
  type CommitResult,
  type ConversationId,
  type ConversationQuery,
  type ConversationRecord,
  type Cursor,
  type DocumentAddress,
  type DocumentContent,
  type DocumentCopySource,
  type DocumentCreate,
  type DocumentId,
  type DocumentPoint,
  type DocumentQuery,
  type DocumentRecord,
  type EntryId,
  type EntryQuery,
  type EntryRecord,
  type Id,
  type JsonObject,
  type Page,
  type ScanOrder,
  type Seq,
  type Storage,
  type StorageWrite,
  type StoredDocument,
  type SubmissionId,
  type SubmissionQuery,
  type SubmissionRecord,
  type TaskId,
  type TaskQuery,
} from '@earendil-works/pi-durable';

export interface SqlClient {
  query(sql: string, params: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}
/** commit 锁会话行再写；read 读一条；snapshot 的几条查询看到同一个已提交状态 */
export type TxMode = 'commit' | 'read' | 'snapshot';
export type SessionTransaction = <T>(
  mode: TxMode,
  fn: (client: SqlClient) => Promise<T>,
) => Promise<T>;

type AnyTask = Awaited<ReturnType<Storage['task']>> & object;
interface Values {
  conversation: ConversationRecord;
  entry: EntryRecord;
  task: AnyTask;
  submission: SubmissionRecord;
}
type Delta = Extract<DocumentContent, { kind: 'delta' }>;
type Ops = Delta['ops'];
type HeadMarker = EntryRecord & { readonly head: EntryId };
type Query = <R = { record: unknown }>(sql: string, ...params: unknown[]) => Promise<R[]>;

/** JSON 文本里控制字符和落单的代理项都是转义形式，text 列存得下 */
const enc = (v: unknown) => JSON.stringify(v);
const scopeKey = (s: DocumentRecord['scope']) =>
  s.kind === 'session' ? 's' : s.kind === 'conversation' ? `c${s.conversationId}` : `t${s.taskId}`;
const addressKey = (a: DocumentAddress) =>
  enc([a.kind, scopeKey(a.scope), a.key === undefined ? 0 : 1, a.key ?? '']);
/** 只留当前值的文档，没有历史版本 */
const currentOnly = (r: DocumentCreate) =>
  r.scope.kind !== 'conversation' || r.history === 'latest';
/** 这条写入新占用或再次写的编号，和它属于哪类记录 */
const claimOf = (w: StorageWrite): [number, string] | undefined => {
  switch (w.type) {
    case 'document.create':
    case 'document.copy':
      return [w.record.id, 'document'];
    case 'document.change':
    case 'document.retire':
      return undefined;
    default:
      return [w.value.id, w.type];
  }
};

function scanStart(
  requested: ScanOrder | undefined,
  cursor: Cursor | undefined,
  fallback: ScanOrder,
): { order: ScanOrder; after: number | undefined } {
  const valid = (o: unknown): o is ScanOrder => o === 'ascending' || o === 'descending';
  if (requested !== undefined && !valid(requested))
    throw new StorageRequestError(`Invalid scan order: ${String(requested)}`);
  if (cursor === undefined) return { order: requested ?? fallback, after: undefined };
  const { after, order: given } = cursor;
  if (!Number.isSafeInteger(after) || (given !== undefined && !valid(given)))
    throw new StorageRequestError('Invalid storage cursor');
  const order = valid(given) ? given : fallback;
  if (requested !== undefined && requested !== order)
    throw new StorageRequestError(
      `The cursor continues a ${order} scan; the query asks for ${requested}`,
    );
  return { order, after: after as number };
}

/** 多读一条来判断还有没有下一页 */
function page<T extends { id: number }>(
  items: T[],
  limit: number,
  order: ScanOrder,
): Page<T, Cursor> {
  const last = items[limit - 1];
  if (items.length <= limit || !last) return { items };
  return { items: items.slice(0, limit), next: { after: last.id, order } };
}

/** 一批写入里对同一个文档的动作，合成一条 */
interface Action {
  create?: DocumentCreate;
  content?: DocumentContent;
  copy?: DocumentCopySource;
  retire: boolean;
}

function documentActions(writes: readonly StorageWrite[]): Map<number, Action> {
  const actions = new Map<number, Action>();
  for (const w of writes) {
    if (
      w.type !== 'document.create' &&
      w.type !== 'document.copy' &&
      w.type !== 'document.change' &&
      w.type !== 'document.retire'
    )
      continue;
    const id = 'record' in w ? w.record.id : w.id;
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

export class PgStorage implements Storage {
  readonly #sessionId: string;
  readonly #workspaceId: string;
  readonly #transaction: SessionTransaction;
  #nextId: number;
  #closed = false;
  readonly #inflight = new Set<Promise<unknown>>();

  private constructor(
    session: { workspaceId: string; durableSessionId: string },
    transaction: SessionTransaction,
    nextId: number,
  ) {
    this.#workspaceId = session.workspaceId;
    this.#sessionId = session.durableSessionId;
    this.#transaction = transaction;
    this.#nextId = nextId;
  }

  static async open(
    session: { workspaceId: string; durableSessionId: string },
    transaction: SessionTransaction,
  ): Promise<PgStorage> {
    const { rows } = await transaction('read', (c) =>
      c.query('select next_id from ai_durable_sessions where id = $1', [session.durableSessionId]),
    );
    if (!rows[0]) throw new Error(`AI session ${session.durableSessionId} is not readable`);
    return new PgStorage(session, transaction, Number(rows[0].next_id));
  }

  async #tx<T>(mode: TxMode, fn: (q: Query) => Promise<T>): Promise<T> {
    if (this.#closed) throw new Error('PgStorage is closed');
    const run = this.#transaction(mode, (c) =>
      fn(
        // $1 固定是会话号；返回的列由各处的 SQL 决定
        async <R>(sql: string, ...params: unknown[]) =>
          (await c.query(sql, [this.#sessionId, ...params])).rows as R[],
      ),
    );
    this.#inflight.add(run);
    try {
      return await run;
    } finally {
      this.#inflight.delete(run);
    }
  }
  async #record<T>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const [row] = await this.#tx('read', (q) => q(sql, ...params));
    return row?.record as T | undefined;
  }

  async commit(
    batches: readonly (readonly StorageWrite[])[],
    receive: (index: number, seq: Seq) => void,
  ): Promise<CommitResult> {
    const seqs: number[] = [];
    let refused: { error: unknown } | undefined;
    let nextId = this.#nextId;
    await this.#tx('commit', async (q) => {
      const [session] = await q<{ next_seq: string }>(
        'select next_seq from ai_durable_sessions where id = $1',
      );
      if (!session) throw new Error(`AI session ${this.#sessionId} is gone`);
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
        const copyError = await resolveCopies(q, actions);
        if (copyError) {
          refused = { error: copyError };
          break;
        }
        state.apply(writes, actions, seq);
        await this.#write(q, writes, actions, seq, state);
        for (const w of writes) nextId = Math.max(nextId, (claimOf(w)?.[0] ?? 0) + 1);
        seqs.push(seq++);
      }
      if (seqs.length > 0)
        await q(
          'update ai_durable_sessions set next_id = greatest(next_id, $2), next_seq = $3 where id = $1',
          nextId,
          seq,
        );
    });
    this.#nextId = Math.max(this.#nextId, nextId);
    seqs.forEach((s, i) => receive(i, s as Seq));
    return refused
      ? { kind: 'refused', stored: seqs.length, refused: refused.error }
      : { kind: 'stored', stored: seqs.length };
  }

  async #write(
    q: Query,
    writes: readonly StorageWrite[],
    actions: Map<number, Action>,
    seq: number,
    state: CommitState,
  ) {
    /** 一类记录一条 INSERT；columns 是「列名 类型」 */
    const insert = async (table: string, columns: string[], rows: unknown[][], conflict = '') => {
      if (rows.length === 0) return;
      const cols = columns.map((c) => c.split(' ') as [string, string]);
      const names = cols.map(([n]) => n).join(', ');
      const casts = cols.map(([, t], i) => `$${i + 3}::${t === 'json' ? 'text' : t}[]`).join(', ');
      const cells = cols.map(([n, t]) => (t === 'json' ? `r.${n}::json` : `r.${n}`)).join(', ');
      await q(
        `insert into ${table} (durable_session_id, workspace_id, ${names})
         select $1::uuid, $2::uuid, ${cells} from unnest(${casts}) as r(${names}) ${conflict}`,
        this.#workspaceId,
        ...cols.map((_, i) => rows.map((r) => r[i])),
      );
    };
    /** 同一批里同一个编号写了多次，只留最后一次 */
    const of = <K extends keyof Values>(type: K): Values[K][] => {
      const last = new Map<number, Values[K]>();
      for (const w of writes)
        if (w.type === type && 'value' in w) last.set(w.value.id, w.value as Values[K]);
      return [...last.values()];
    };

    const claims = new Map(writes.map(claimOf).filter((c) => c !== undefined));
    await insert(
      'ai_record_ids',
      ['id bigint', 'record_type text'],
      [...claims],
      'on conflict do nothing',
    );
    await insert(
      'ai_record_conversations',
      ['id bigint', 'owner_conversation_id bigint', 'owner_task_id bigint', 'record json'],
      of('conversation').map((v) => [
        v.id,
        v.owner?.conversationId ?? null,
        v.owner?.taskId ?? null,
        enc(v),
      ]),
    );
    await insert(
      'ai_record_entries',
      ['id bigint', 'conversation_id bigint', 'head bigint', 'commit_seq bigint', 'record json'],
      of('entry').map((v) => [v.id, v.conversationId, v.head ?? null, seq, enc(v)]),
    );
    await insert(
      'ai_record_tasks',
      [
        'id bigint',
        'conversation_id bigint',
        'kind text',
        'status text',
        'abort_requested boolean',
        'background boolean',
        'record json',
      ],
      of('task').map((v) => [
        v.id,
        v.conversationId,
        enc(v.kind),
        v.state.status,
        v.abortRequested,
        v.background,
        enc(v),
      ]),
      `on conflict (durable_session_id, id) do update set conversation_id = excluded.conversation_id,
       kind = excluded.kind, status = excluded.status, abort_requested = excluded.abort_requested,
       background = excluded.background, record = excluded.record`,
    );
    await insert(
      'ai_record_submissions',
      ['id bigint', 'conversation_id bigint', 'request_id text', 'status text', 'record json'],
      of('submission').map((v) => [
        v.id,
        v.conversationId,
        v.requestId === undefined ? null : enc(v.requestId),
        v.status,
        enc(v),
      ]),
      `on conflict (durable_session_id, id) do update set conversation_id = excluded.conversation_id,
       request_id = excluded.request_id, status = excluded.status, record = excluded.record`,
    );
    await insert(
      'ai_record_documents',
      [
        'id bigint',
        'address text',
        'scope text',
        'kind text',
        'created_seq bigint',
        'retired_seq bigint',
        'record json',
      ],
      [...actions]
        .filter(([, a]) => a.create || a.retire)
        .map(([id]) => state.document(id))
        .map((r) => [
          r.id,
          addressKey(r),
          scopeKey(r.scope),
          enc(r.kind),
          r.createdAt,
          r.retiredAt ?? null,
          enc(r),
        ]),
      `on conflict (durable_session_id, id) do update set retired_seq = excluded.retired_seq,
       record = excluded.record`,
    );
    // 只留当前值的文档：写新基线或退役时清掉旧版本
    const cleared = [...actions].filter(
      ([id, a]) => currentOnly(state.document(id)) && (a.content?.kind === 'base' || a.retire),
    );
    if (cleared.length > 0)
      await q(
        `delete from ai_record_document_revisions
         where durable_session_id = $1 and document_id = any($2::bigint[])`,
        cleared.map(([id]) => id),
      );
    await insert(
      'ai_record_document_revisions',
      ['document_id bigint', 'seq bigint', 'kind text', 'version int', 'content json'],
      [...actions].flatMap(([id, { content, retire }]) =>
        content && !(retire && currentOnly(state.document(id)))
          ? [
              [
                id,
                seq,
                content.kind,
                content.version,
                enc(content.kind === 'base' ? content.value : content.ops),
              ],
            ]
          : [],
      ),
    );
  }

  async mintId<I extends Id<string>>(): Promise<I> {
    if (this.#closed) throw new Error('PgStorage is closed');
    if (!Number.isSafeInteger(this.#nextId)) throw new Error('ID space is exhausted');
    return this.#nextId++ as I;
  }

  conversation(id: ConversationId): Promise<ConversationRecord | undefined> {
    return this.#record(
      'select record from ai_record_conversations where durable_session_id = $1 and id = $2',
      id,
    );
  }
  task(id: TaskId): Promise<AnyTask | undefined> {
    return this.#record(
      'select record from ai_record_tasks where durable_session_id = $1 and id = $2',
      id,
    );
  }
  submission(id: SubmissionId): Promise<SubmissionRecord | undefined> {
    return this.#record(
      'select record from ai_record_submissions where durable_session_id = $1 and id = $2',
      id,
    );
  }
  submissionByRequest(
    conversationId: ConversationId,
    requestId: string,
  ): Promise<SubmissionRecord | undefined> {
    return this.#record(
      `select record from ai_record_submissions
       where durable_session_id = $1 and conversation_id = $2 and request_id = $3`,
      conversationId,
      enc(requestId),
    );
  }

  async #scan<T extends { id: number }>(
    table: string,
    requested: ScanOrder | undefined,
    limit: number,
    cursor: Cursor | undefined,
    filters: Record<string, unknown>,
  ): Promise<Page<T, Cursor>> {
    const { order, after } = scanStart(requested, cursor, 'ascending');
    const params: unknown[] = [];
    const where = ['durable_session_id = $1'];
    const add = (clause: string, v: unknown) => where.push(`${clause} $${params.push(v) + 1}`);
    if (after !== undefined) add(order === 'ascending' ? 'id >' : 'id <', after);
    for (const [column, v] of Object.entries(filters)) if (v !== undefined) add(`${column} =`, v);
    params.push(limit + 1);
    const rows = await this.#tx('read', (q) =>
      q(
        `select record from ${table} where ${where.join(' and ')}
         order by id ${order === 'ascending' ? 'asc' : 'desc'} limit $${params.length + 1}`,
        ...params,
      ),
    );
    return page(
      rows.map((r) => r.record as T),
      limit,
      order,
    );
  }
  scanConversations(query: ConversationQuery, limit: number, cursor: Cursor | undefined) {
    return this.#scan<ConversationRecord>('ai_record_conversations', query.order, limit, cursor, {
      owner_conversation_id: query.ownerConversationId,
      owner_task_id: query.ownerTaskId,
    });
  }
  scanTasks(query: TaskQuery, limit: number, cursor: Cursor | undefined) {
    return this.#scan<AnyTask>('ai_record_tasks', query.order, limit, cursor, {
      conversation_id: query.conversationId,
      kind: query.kind === undefined ? undefined : enc(query.kind),
      status: query.status,
      abort_requested: query.abortRequested,
      background: query.background,
    });
  }
  scanSubmissions(query: SubmissionQuery, limit: number, cursor: Cursor | undefined) {
    return this.#scan<SubmissionRecord>('ai_record_submissions', query.order, limit, cursor, {
      conversation_id: query.conversationId,
      status: query.status,
    });
  }

  /** 两种调用法：entry(id, ctx)；entry(conversationId, id, ctx) 只给这条对话看得到的 */
  async entry(
    first: EntryId | ConversationId,
    second: unknown,
    third?: unknown,
  ): Promise<{ entry: EntryRecord; commitSeq: Seq } | undefined> {
    const scoped = third !== undefined;
    const id = scoped ? second : first;
    if (!Number.isSafeInteger(id))
      throw new StorageRequestError('Storage.entry() requires an entry ID');
    return this.#tx('snapshot', async (q) => {
      const lineage = scoped ? await ancestry(q, first, undefined) : undefined;
      const [row] = await q<{ record: EntryRecord; commit_seq: string }>(
        'select record, commit_seq from ai_record_entries where durable_session_id = $1 and id = $2',
        id,
      );
      if (!row) return undefined;
      if (lineage) {
        const at = lineage.find((s) => s.id === row.record.conversationId);
        if (!at || (at.upper !== undefined && row.record.id > at.upper)) return undefined;
      }
      return { entry: row.record, commitSeq: Number(row.commit_seq) as Seq };
    });
  }
  findLatestHeadMarker(
    conversationId: ConversationId,
    upTo: EntryId | undefined,
  ): Promise<HeadMarker | undefined> {
    return this.#tx('snapshot', async (q) => {
      for (const s of await ancestry(q, conversationId, upTo)) {
        const [row] = await q<{ record: HeadMarker }>(
          `select record from ai_record_entries
           where durable_session_id = $1 and conversation_id = $2 and head is not null and id <= $3
           order by id desc limit 1`,
          s.id,
          s.upper ?? Number.MAX_SAFE_INTEGER,
        );
        if (row) return row.record;
      }
      return undefined;
    });
  }
  async scanEntries(
    query: EntryQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<EntryRecord, Cursor>> {
    const { order, after } = scanStart(query.order, cursor, 'descending');
    const asc = order === 'ascending';
    return this.#tx('snapshot', async (q) => {
      const segments = await ancestry(q, query.conversationId, query.maxEntryId);
      if (asc) segments.reverse();
      let low: number = query.minEntryId ?? 0;
      let high = Number.MAX_SAFE_INTEGER;
      if (after !== undefined && asc) low = Math.max(low, after + 1);
      if (after !== undefined && !asc) high = after - 1;
      const items: EntryRecord[] = [];
      for (const s of segments) {
        const rows = await q<{ record: EntryRecord }>(
          `select record from ai_record_entries
           where durable_session_id = $1 and conversation_id = $2 and id >= $3 and id <= $4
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

  findDocument(address: DocumentAddress, at: DocumentPoint): Promise<DocumentRecord | undefined> {
    const alive =
      at === 'current'
        ? 'retired_seq is null'
        : 'created_seq <= $3 and (retired_seq is null or retired_seq > $3)';
    return this.#record(
      `select record from ai_record_documents where durable_session_id = $1 and address = $2 and ${alive}
       order by created_seq desc limit 1`,
      addressKey(address),
      ...(at === 'current' ? [] : [at]),
    );
  }
  document(id: DocumentId, at: DocumentPoint): Promise<StoredDocument | undefined> {
    return this.#tx('snapshot', (q) => materialize(q, id, at));
  }
  async scanDocuments(
    query: DocumentQuery,
    limit: number,
    cursor: Cursor | undefined,
  ): Promise<Page<DocumentRecord, Cursor>> {
    if (cursor !== undefined && !Number.isSafeInteger(cursor.after))
      throw new StorageRequestError('Invalid storage cursor');
    const params: unknown[] = [scopeKey(query.scope), cursor?.after ?? -1];
    const where = ['durable_session_id = $1', 'scope = $2', 'id > $3'];
    if (query.kind !== undefined) where.push(`kind = $${params.push(enc(query.kind)) + 1}`);
    if (query.at === 'current') where.push('retired_seq is null');
    else {
      const p = `$${params.push(query.at) + 1}`;
      where.push(`created_seq <= ${p} and (retired_seq is null or retired_seq > ${p})`);
    }
    params.push(limit + 1);
    const rows = await this.#tx('read', (q) =>
      q<{ record: DocumentRecord }>(
        `select record from ai_record_documents where ${where.join(' and ')}
         order by id limit $${params.length + 1}`,
        ...params,
      ),
    );
    return page(
      rows.map((r) => r.record),
      limit,
      'ascending',
    );
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.allSettled([...this.#inflight]);
  }
}

/** 会话分叉链：从自己到根，每段带「看得到哪条为止」 */
async function ancestry(q: Query, id: number, upper: number | undefined) {
  const chain: { id: number; upper: number | undefined }[] = [];
  let next: number | undefined = id;
  while (next !== undefined) {
    const [row]: { record: ConversationRecord }[] = await q<{ record: ConversationRecord }>(
      'select record from ai_record_conversations where durable_session_id = $1 and id = $2',
      next,
    );
    if (!row) throw new StorageRequestError(`Unknown conversation: ${next}`);
    chain.push({ id: next, upper });
    const parent: ConversationRecord['parent'] = row.record.parent;
    if (parent) upper = upper === undefined ? parent.at : Math.min(upper, parent.at);
    next = parent?.conversationId;
  }
  return chain;
}

/** 某一时刻的文档：最近的基线加上它之后的增量 */
async function materialize(
  q: Query,
  id: number,
  at: DocumentPoint,
): Promise<StoredDocument | undefined> {
  const [row] = await q<{ record: DocumentRecord }>(
    'select record from ai_record_documents where durable_session_id = $1 and id = $2',
    id,
  );
  if (!row) return undefined;
  const { record } = row;
  if (at === 'current') {
    if (record.retiredAt !== undefined) return undefined;
  } else {
    if (currentOnly(record))
      throw new StorageRequestError(`Document ${id} does not retain historical content`);
    if (record.createdAt > at || (record.retiredAt !== undefined && at >= record.retiredAt))
      return undefined;
  }
  const [base, ...tail] = await q<{ kind: string; version: number; content: unknown }>(
    `select kind, version, content from ai_record_document_revisions
     where durable_session_id = $1 and document_id = $2 and seq <= $3
       and seq >= (select max(seq) from ai_record_document_revisions
                   where durable_session_id = $1 and document_id = $2 and kind = 'base' and seq <= $3)
     order by seq`,
    id,
    at === 'current' ? Number.MAX_SAFE_INTEGER : at,
  );
  if (!base) throw new Error(`Document ${id} is missing a required base`);
  let value = base.content as JsonObject;
  for (const r of tail) {
    if (r.kind !== 'delta' || r.version !== base.version)
      throw new Error(`Document ${id} crosses a stored version boundary without a base`);
    value = apply(value, r.content as Ops) as JsonObject;
  }
  return { record, version: base.version, value, deltasSinceBase: tail.length };
}

/** 把「从别的文档复制」换成实际内容。数据库出错照常抛出（整批回滚），只有复制源不合规才算拒绝 */
async function resolveCopies(q: Query, actions: Map<number, Action>): Promise<Error | undefined> {
  for (const [id, a] of actions) {
    if (!a.copy || !a.create) continue;
    const refuse = (cause: unknown) => new Error(`Document copy ${id} was rejected`, { cause });
    let stored: StoredDocument | undefined;
    try {
      stored = await materialize(q, a.copy.id, a.copy.at);
    } catch (e) {
      if (e instanceof StorageRequestError) return refuse(e);
      throw e;
    }
    if (!stored) return refuse(new Error(`Fork source document ${a.copy.id} cannot be read`));
    const from = stored.record;
    const to = a.create;
    const same =
      from.kind === to.kind &&
      from.key === to.key &&
      from.history === to.history &&
      from.fork === to.fork;
    if (from.scope.kind !== 'conversation' || to.scope.kind !== 'conversation' || !same)
      return refuse(
        new Error(`Fork source document ${a.copy.id} does not match the copied record`),
      );
    a.content = { kind: 'base', version: stored.version, value: stored.value };
  }
  return undefined;
}

/** 一次提交的检查状态：开始时读一遍库，每接受一批就在内存里往前推 */
class CommitState {
  readonly #ids = new Map<number, string>();
  readonly #documents = new Map<number, DocumentRecord>();
  readonly #versions = new Map<number, number>();
  /** 每个地址当前在用的文档 */
  readonly #current = new Map<string, number>();

  static async read(q: Query, batches: readonly (readonly StorageWrite[])[]): Promise<CommitState> {
    const s = new CommitState();
    const writes = batches.flat();
    const ids = writes.flatMap((w) => claimOf(w)?.[0] ?? []);
    const docs = writes.flatMap((w) => ('record' in w ? [w.record.id] : 'id' in w ? [w.id] : []));
    const addresses = writes.flatMap((w) => ('record' in w ? [addressKey(w.record)] : []));
    if (ids.length > 0)
      for (const r of await q<{ id: string; record_type: string }>(
        'select id, record_type from ai_record_ids where durable_session_id = $1 and id = any($2::bigint[])',
        ids,
      ))
        s.#ids.set(Number(r.id), r.record_type);
    if (docs.length > 0)
      for (const r of await q<{ id: string; record: DocumentRecord; version: number | null }>(
        `select d.id, d.record,
           (select version from ai_record_document_revisions r
            where r.durable_session_id = d.durable_session_id and r.document_id = d.id
            order by seq desc limit 1) as version
         from ai_record_documents d where d.durable_session_id = $1 and d.id = any($2::bigint[])`,
        docs,
      )) {
        s.#documents.set(Number(r.id), r.record);
        if (r.version !== null) s.#versions.set(Number(r.id), r.version);
      }
    if (addresses.length > 0)
      for (const r of await q<{ id: string; address: string }>(
        `select id, address from ai_record_documents
         where durable_session_id = $1 and retired_seq is null and address = any($2::text[])`,
        addresses,
      ))
        s.#current.set(r.address, Number(r.id));
    return s;
  }

  document(id: number): DocumentRecord {
    const r = this.#documents.get(id);
    if (!r) throw new Error(`Unknown document: ${id}`);
    return r;
  }

  check(writes: readonly StorageWrite[], actions: Map<number, Action>) {
    const claimed = new Map<number, string>();
    for (const w of writes) {
      const claim = claimOf(w);
      if (!claim) continue;
      const [id, type] = claim;
      const before = this.#ids.get(id);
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
      const existing = this.#documents.get(id);
      const record = a.create ?? existing;
      if (!record) throw new Error(`Unknown document: ${id}`);
      if (a.create && existing) throw new Error(`Document ${id} already exists`);
      if (existing?.retiredAt !== undefined) throw new Error(`Document ${id} is retired`);
      if (a.content?.kind === 'delta') {
        const previous = this.#versions.get(id);
        if (previous === undefined) throw new Error(`Document ${id} delta has no base`);
        if (previous !== a.content.version)
          throw new Error(`Document ${id} version transition requires a base`);
      }
      if (!a.create && !a.retire) continue;
      const key = addressKey(record);
      let n = live.get(key) ?? (this.#current.has(key) ? 1 : 0);
      if (a.retire && existing) n--;
      if (a.create && !a.retire) n++;
      live.set(key, n);
    }
    for (const n of live.values())
      if (n > 1) throw new Error('Document address already has a current incarnation');
  }

  apply(writes: readonly StorageWrite[], actions: Map<number, Action>, at: number) {
    const seq = at as Seq;
    for (const w of writes) {
      const claim = claimOf(w);
      if (claim) this.#ids.set(...claim);
    }
    for (const [id, a] of actions) {
      if (a.create || a.retire) {
        const record: DocumentRecord = {
          ...(a.create ? { ...a.create, createdAt: seq } : this.document(id)),
          ...(a.retire ? { retiredAt: seq } : {}),
        };
        const key = addressKey(record);
        this.#documents.set(id, record);
        if (!a.retire) this.#current.set(key, id);
        else if (this.#current.get(key) === id) this.#current.delete(key);
      }
      if (a.content) this.#versions.set(id, a.content.version);
    }
  }
}
