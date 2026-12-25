// 找到的代码在没接进来的仓库里（docs/06 §16.20.1 第 40 条，SE7b）：接仓库 → 开可修改 → 建单，一步一步做，做到哪一步
// 记在 `place.attach`，断了从那一步接着做，重复做仓库、项目、工单都只有一份。访问代码平台都在事务外。
// 每一步动手前重看一次授权：「看和修」的按给授权的那个人接，「只看」的停下来问能管项目的人，授权收回了就重新找。
import type { RequestCandidate, RequestEvidence } from '@cloudcraft/core-protocol';
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  LeaseLostError,
  withLeaseTx,
  type ActorCtx,
  type Db,
  type Lease,
  type Tx,
} from '../db/client.ts';
import { connectors, projects, repos, repoTargets } from '../db/schema/index.ts';
import type { StoredAttach, StoredPlace } from '../db/schema/intake.ts';
import { claimWork, completeWork, enqueueWork } from '../orchestrator/queue.ts';
import {
  grantedBy,
  grantedConnectors,
  levelOf,
  PERM_MANAGE,
  remoteKey,
  type CodePlace,
  type RequestRow,
} from '../repo/find-code-repo.ts';
import { ApiFailure } from './errors.ts';
import {
  findAgain,
  lockRequest,
  saveRequest,
  settleFound,
  tookSince,
  waitFor,
  type FoundPlace,
  type SubmittedFields,
} from './find-code-service.ts';
import { LIST_PLACES_TOOL } from './find-code-check.ts';
import { tr } from './i18n.ts';
import { membersWith } from './iam-service.ts';
import { notify, settleRequestNotices } from './notify-service.ts';
import { filesOf, requestTitle } from './request-ticket.ts';
import { attachRepos, updateRepo, type ConnectVia, type SourceSettings } from './source-service.ts';

export const FIND_CODE_ATTACH_WORK = 'find_code_attach';
/** 一次要访问代码平台好几回，租约放长一点；进程断了，过了这么久换一个接着做 */
const LEASE_SECONDS = 180;
/** 接不成的隔一会儿再试，试完这几次就停下来，人点「再试一次」从断的那一步接着做 */
const RETRY_MS = [5_000, 30_000, 120_000];

type Placed = RequestRow & { place: StoredPlace & { attach: StoredAttach } };

/** 找到的在没接进来的仓库里：记下来，排着去接 */
export async function foundRemote(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  f: FoundPlace,
  at: CodePlace,
): Promise<void> {
  const took = await tookSince(tx, f.sessionId);
  const attach: StoredAttach = {
    step: 'repo',
    connector_id: at.remote!.connectorId,
    remote_id: at.remote!.remoteId,
    path: at.repoPath,
    found: {
      sure: f.best.sure,
      // 还没有项目，算不出能派给谁
      fields: { ...f.fields, assignee: undefined },
      session_id: f.sessionId,
      turn: f.turn,
      calls: [...f.calls].flatMap(([id, c]) =>
        c.ok && (c.tool === LIST_PLACES_TOOL || c.tool === 'read_ticket') ? [[id, c.tool]] : [],
      ),
      began_at: took.began.toISOString(),
      took_sec: took.sec,
    },
  };
  await saveRequest(tx, ctx, r.id, {
    place: { project_id: null, by: null, sure: false, ...r.place, searched: true, attach },
    leads: {
      ...(r.leads?.clues ? { clues: r.leads.clues } : {}),
      evidence: f.best.evidence,
      others: f.others,
      ...(f.phrase ? { phrase: f.phrase } : {}),
    },
  });
  await queueAttach(tx, ctx, r.id);
}

const queueAttach = (tx: Tx, ctx: ActorCtx, id: string, runAfter?: Date) =>
  enqueueWork(tx, ctx, {
    kind: FIND_CODE_ATTACH_WORK,
    singletonKey: `${FIND_CODE_ATTACH_WORK}:${id}`,
    payload: { request_id: id },
    runAfter,
  });

/** 接着做：有人在卡上点了「加进来」（`by`），或者接不成停下以后点了「再试一次」 */
export async function goOnAttaching(
  tx: Tx,
  ctx: ActorCtx,
  r: RequestRow,
  by?: string,
): Promise<RequestRow> {
  const attach = { ...r.place!.attach!, ...(by ? { accepted_by: by } : {}) };
  delete attach.tries;
  delete attach.no_build;
  const row = await saveRequest(tx, ctx, r.id, {
    status: 'finding',
    reason: null,
    askedUserId: null,
    place: { ...r.place!, attach },
  });
  await queueAttach(tx, ctx, r.id);
  await settleRequestNotices(tx, ctx, r.id);
  return row;
}

/** 「不是这个」：以后不再找到它，重新找 */
export const notThatOne = (tx: Tx, ctx: ActorCtx, r: RequestRow) => {
  const { connector_id, remote_id } = r.place!.attach!;
  const excluded = [...(r.place!.excluded ?? []), remoteKey(connector_id, remote_id)];
  return findAgain(tx, ctx, r, { place: { ...r.place!, excluded: [...new Set(excluded)] } });
};

/** 现在能不能接、按谁的名义接。`ask`：要先问；`gone`：授权没了，当它不存在 */
type Verdict = { go: string; granted?: string } | 'ask' | 'gone';

async function mayAttach(
  tx: Tx,
  scopeUserId: string | null,
  a: StoredAttach,
  path = a.path,
): Promise<Verdict> {
  const c = (await grantedConnectors(tx, scopeUserId)).find((x) => x.id === a.connector_id);
  const level = c && levelOf(c.aiAccess, path);
  if (!level) return 'gone';
  const managers = await membersWith(tx, PERM_MANAGE);
  if (a.accepted_by && managers.includes(a.accepted_by)) return { go: a.accepted_by };
  const by = level === 'fix' ? await grantedBy(tx, a.connector_id) : null;
  return by && managers.includes(by) ? { go: by, granted: by } : 'ask';
}

/** 写之前发现授权已经不是刚才看的那样了；`path` 是平台上现在的路径 */
class NotAllowedNow extends Error {
  constructor(readonly path: string) {
    super('the grant changed');
  }
}

/** cc-sys 定时调用：接着做排着的 */
export async function runAttaching(
  db: Db,
  s: SourceSettings,
  owner = 'cc-sys',
  onError?: (e: unknown) => void,
): Promise<number> {
  const leases = await claimWork(db, {
    kinds: [FIND_CODE_ATTACH_WORK],
    limit: 5,
    owner,
    leaseSeconds: LEASE_SECONDS,
  });
  await Promise.all(leases.map((l) => attachOne(db, s, l).catch((e: unknown) => onError?.(e))));
  return leases.length;
}

async function attachOne(db: Db, s: SourceSettings, lease: Lease): Promise<void> {
  try {
    // 每圈做一步；授权、路径在中途改了会多转几圈，转不完的当没接成
    for (let i = 0; i < 8; i++) if (await oneStep(db, s, lease)) return;
    throw new ApiFailure(409, 'request.place_unavailable');
  } catch (e) {
    if (e instanceof LeaseLostError) throw e;
    await withLeaseTx(db, lease, (tx, ctx) => failed(tx, ctx, lease, e));
    if (!(e instanceof ApiFailure)) throw e;
  }
}

/** 做一步；答这份活是不是完了 */
async function oneStep(db: Db, s: SourceSettings, lease: Lease): Promise<boolean> {
  const job = await withLeaseTx(db, lease, (tx, ctx) => look(tx, ctx, lease, s));
  if (!job) return true;
  const { r, actor, granted } = job;
  const a = r.place.attach;
  const via: ConnectVia = {
    ...(granted ? { clientSource: 'ai' } : {}),
    still: async (tx, repo) => {
      // 和改授权的排好先后：这边写完之前那边改不了
      await tx
        .select({ id: connectors.id })
        .from(connectors)
        .where(eq(connectors.id, repo.connectorId))
        .for('share');
      const now = await mayAttach(tx, r.scopeUserId, a, repo.path);
      if (typeof now === 'string' || now.go !== actor) throw new NotAllowedNow(repo.path);
    },
  };
  try {
    const done = await connect(db, s, r.workspaceId, actor, a, via);
    await withLeaseTx(db, lease, (tx, ctx) =>
      record(tx, ctx, r.id, { ...done, granted_by: granted, tries: undefined }),
    );
    return false;
  } catch (e) {
    if (!(e instanceof NotAllowedNow)) throw e;
    return withLeaseTx(db, lease, (tx, ctx) => moved(tx, ctx, lease, r.id, e.path));
  }
}

/** 去代码平台做这一步，答做完以后记什么 */
async function connect(
  db: Db,
  s: SourceSettings,
  ws: string,
  actor: string,
  a: StoredAttach,
  via: ConnectVia,
): Promise<Partial<StoredAttach>> {
  if (a.step === 'repo') {
    const req = { connector_id: a.connector_id, remote_ids: [a.remote_id] };
    const [row] = (await attachRepos(db, s, actor, ws, req, via)).items;
    return { step: 'write', repo_id: row!.id, path: row!.path };
  }
  const row = await updateRepo(db, s, actor, ws, a.repo_id!, { access_mode: 'read_write' }, via);
  return { step: 'ticket', project_id: row.project_id ?? undefined };
}

/** 看这一行到哪了。要去代码平台的答该谁去做；不用去的当场做完 */
async function look(tx: Tx, ctx: ActorCtx, lease: Lease, s: SourceSettings) {
  const r = await attaching(tx, lease);
  if (!r) {
    await completeWork(tx, lease, 'done');
    return null;
  }
  const a = r.place.attach;
  // 已经有项目的（上次做到这里断了，别人先接了）直接建单，不再看授权：代码已经在里面了
  const at = await placedAt(tx, a);
  if (at) {
    await completeWork(tx, lease, 'done');
    await ticketIn(tx, ctx, r, at, s);
    return null;
  }
  // 做过的那一步后来被人删了：从没有的那一步重做
  const repo = a.repo_id ? await liveRepo(tx, a.repo_id) : null;
  const step = repo ? 'write' : 'repo';
  const verdict = await mayAttach(tx, r.scopeUserId, a);
  if (typeof verdict === 'object') {
    const now = { ...r, place: { ...r.place, attach: { ...a, step } as StoredAttach } };
    return { r: now, actor: verdict.go, granted: verdict.granted };
  }
  await completeWork(tx, lease, 'done');
  if (verdict === 'gone') await findAgain(tx, ctx, r);
  else await askToAttach(tx, ctx, r);
  return null;
}

/** 这份活要接的那一行；已经不用接了的是空 */
async function attaching(tx: Tx, lease: Lease): Promise<Placed | null> {
  const { rows } = await tx.execute<{ id: string }>(
    sql`select payload ->> 'request_id' as id from work_items where id = ${lease.workItemId}`,
  );
  const r = await lockRequest(tx, rows[0]!.id);
  return r?.status === 'finding' && r.place?.attach ? (r as Placed) : null;
}

const liveRepo = async (tx: Tx, id: string) =>
  (
    await tx
      .select({ id: repos.id })
      .from(repos)
      .where(and(eq(repos.id, id), isNull(repos.deletedAt)))
  )[0];

/** 这个仓库现在在哪个项目里；没有是还没接完 */
async function placedAt(tx: Tx, a: StoredAttach) {
  const [t] = await tx
    .select({ repoId: repos.id, projectId: projects.id })
    .from(repoTargets)
    .innerJoin(repos, eq(repos.id, repoTargets.repoId))
    .innerJoin(projects, eq(projects.id, repoTargets.projectId))
    .where(
      and(
        eq(repos.connectorId, a.connector_id),
        eq(repos.remoteRepoId, a.remote_id),
        isNull(repos.deletedAt),
        isNull(repoTargets.deletedAt),
        isNull(projects.deletedAt),
      ),
    )
    .orderBy(repoTargets.createdAt)
    .limit(1);
  return t ?? null;
}

async function record(tx: Tx, ctx: ActorCtx, id: string, done: Partial<StoredAttach>) {
  const r = await lockRequest(tx, id);
  if (!r?.place?.attach) return;
  const attach = { ...r.place.attach, ...done };
  await saveRequest(tx, ctx, id, { place: { ...r.place, attach } });
}

/**
 * 没让接：路径在平台上变了的，记下新的再看一次，已经不在授权的分组里的，以后找的时候也不再列它；路径没变的是
 * 授权改了，回去重看就知道。答这份活是不是完了
 */
async function moved(tx: Tx, ctx: ActorCtx, lease: Lease, id: string, path: string) {
  const r = await lockRequest(tx, id);
  if (!r?.place?.attach || r.place.attach.path === path) return false;
  if ((await mayAttach(tx, r.scopeUserId, r.place.attach, path)) === 'gone') {
    await completeWork(tx, lease, 'done');
    await notThatOne(tx, ctx, r);
    return true;
  }
  await record(tx, ctx, id, { path });
  return false;
}

async function failed(tx: Tx, ctx: ActorCtx, lease: Lease, e: unknown) {
  const r = await attaching(tx, lease);
  await completeWork(tx, lease, 'failed', (e as Error).message.slice(0, 500));
  if (!r) return;
  const tries = r.place.attach.tries ?? 0;
  // 认不出怎么构建的，再试也一样，等人在代码仓设置里填
  const hopeless = e instanceof ApiFailure && e.code === 'repo.not_probed';
  const wait = hopeless ? undefined : RETRY_MS[tries];
  if (wait === undefined) {
    const attach = { ...r.place.attach, ...(hopeless ? { no_build: true } : {}) };
    await waitFor(tx, ctx, { ...r, place: { ...r.place, attach } }, 'failed');
    return;
  }
  await record(tx, ctx, r.id, { tries: tries + 1 });
  await queueAttach(tx, ctx, r.id, new Date(Date.now() + wait));
}

/** 「只看」的先问能管项目的人（第 40 条）：替谁找的问谁，收单来的都告诉 */
async function askToAttach(tx: Tx, ctx: ActorCtx, r: Placed) {
  const attach = { ...r.place.attach };
  delete attach.accepted_by;
  const row = await saveRequest(tx, ctx, r.id, {
    status: 'waiting',
    reason: 'not_connected',
    question: null,
    askedUserId: r.scopeUserId,
    place: { ...r.place, attach },
  });
  const title = requestTitle(row, await filesOf(tx, r.id));
  const repo = attach.path.split('/').pop()!;
  for (const userId of r.scopeUserId ? [r.scopeUserId] : await membersWith(tx, PERM_MANAGE))
    await notify(tx, ctx, userId, {
      eventType: 'request_asking',
      dedupeKey: `request_asking:${r.id}`,
      refType: 'request',
      refId: r.id,
      title: tr('notify.request_attach.title', { repo }),
      body: tr('notify.request_attach.body', { title }),
    });
}

/** 接好了，在它的项目里建单 */
async function ticketIn(
  tx: Tx,
  ctx: ActorCtx,
  r: Placed,
  at: { repoId: string; projectId: string },
  s: SourceSettings,
) {
  const { found, ...a } = r.place.attach;
  const key = remoteKey(a.connector_id, a.remote_id);
  // 依据记的是没接进来时的编号，换成真的项目
  const own = <T extends RequestEvidence | RequestCandidate>(x: T): T =>
    x.project_id === key ? { ...x, project_id: at.projectId } : x;
  const attach: StoredAttach = {
    ...a,
    found,
    step: 'done',
    repo_id: at.repoId,
    project_id: at.projectId,
  };
  await settleFound(
    tx,
    ctx,
    { ...r, place: { ...r.place, attach } },
    {
      best: {
        projectId: at.projectId,
        rank: 0,
        sure: found.sure,
        evidence: (r.leads?.evidence ?? []).map(own),
      },
      others: r.leads?.others ?? [],
      phrase: r.leads?.phrase,
      fields: found.fields as SubmittedFields,
      calls: new Map(found.calls.map(([id, tool]) => [id, { tool, ok: true, text: '' }])),
      sessionId: found.session_id,
      turn: found.turn,
      took: { began: new Date(found.began_at), sec: found.took_sec },
    },
    s.connectors,
  );
}
