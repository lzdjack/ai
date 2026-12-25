// Connectors of connector types a plugin's service implements (docs/06 §12.5, §12.7 第 6 条): a type in a
// plugin's manifest (`contributes.connectors`) stands here as a connector plugin under its id, so connectors,
// repositories and release settings made with it keep working. The service keeps nothing: each call
// brings the connector's settings and credentials in `_meta["cloudcraft/connection"]`. Only the server
// calls it; the release executor has its steps on such a connector done here (provider-call).
import {
  COMMENT_ERROR_FIELD,
  COMMENT_ERRORS,
  CommentFailed,
  CONNECTION_META,
  hasSealed,
  isSealed,
  SEAL_ANSWER,
  MERGE_REFUSAL_FIELD,
  MergeRefused,
  REQUIRED_SLOTS,
  ROLLBACK_SLOTS,
  SLOT_SCHEMAS,
  fillTemplate,
  isSlot,
  type ArtifactLink,
  type CodeSourceConnector,
  type CommentErrorCode,
  type ConnectorManifest,
  type ConnectorPlugin,
  type ConnectorType,
  type MergeRefusal,
  type ReleaseContext,
  type ReleaseProviderConnector,
  type ServiceSlot,
  type SlotArgs,
  type SlotResult,
  type TicketSourceConnector,
} from '@cloudcraft/core-protocol';
import type { TSchema } from 'typebox';
import Value from 'typebox/value';
import { mcpCall, McpError, type McpTarget, type RemoteTool } from './mcp-client.ts';

type Obj = Record<string, unknown>;
const REFUSALS: MergeRefusal[] = [
  'conflict',
  'head_changed',
  'forbidden',
  'not_open',
  'dirty_checkout',
  'other',
];
/** a page of reports with their descriptions is larger than a tool's answer to a person */
const SLOT_ANSWER_LIMIT = 1_500_000;

/** Connectors the release executor can't call itself: its steps on them are done by the server. */
const served = new WeakSet<ConnectorPlugin>();
export const isServed = (p: ConnectorPlugin) => served.has(p);
/** a connector of the core's own whose steps the server does too (本机代码目录, local-folders.ts) */
export function serveOnServer<T extends ConnectorPlugin>(p: T): T {
  served.add(p);
  return p;
}

/** A release connector of a service publishes by links to the built files, not by their bytes. */
export interface ServedRelease extends ReleaseProviderConnector {
  publishLinks(
    ctx: ReleaseContext,
    a: { version: string; commit: string; files: ArtifactLink[] },
  ): Promise<{ location: Obj; uploaded: number; skipped: number }>;
}

interface Connection {
  config: Obj;
  credential: Obj;
  personal?: Obj;
  target?: Obj;
}

const ofCtx = (ctx: ReleaseContext): Connection => ({
  config: ctx.config,
  credential: ctx.credential,
  personal: ctx.personal,
  target: ctx.target,
});

/** Where the service is for one call: a plugin's own is reached with a credential signed for it. */
export type Reach = () => McpTarget;

function caller(reach: Reach, timeoutMs: number, tools: Map<ServiceSlot, string>) {
  return async <S extends ServiceSlot>(
    slot: S,
    c: Connection,
    args: SlotArgs<S>,
  ): Promise<SlotResult<S>> => {
    const name = tools.get(slot);
    if (!name) throw new Error(`the connector service does not fill ${slot}`);
    // 数据加密 (M3r): the way to the code made with a sealed token comes back sealed by the executor
    const sealAnswer = slot === 'code.git_auth@1' && hasSealed(c);
    let r;
    try {
      r = await mcpCall(
        reach(),
        timeoutMs,
        name,
        args as Obj,
        { [CONNECTION_META]: c, ...(sealAnswer ? { [SEAL_ANSWER]: true } : {}) },
        SLOT_ANSWER_LIMIT,
      );
    } catch (e) {
      if (!(e instanceof McpError)) throw e;
      throw new Error(`connector service ${e.code}: ${e.message}`, { cause: e });
    }
    if (r.isError) {
      // the platform's own words, as the in-process connector threw them ("401 …")
      const text = r.content.map((x) => x.text).join('\n') || `${slot} failed`;
      const why = r.structuredContent?.[MERGE_REFUSAL_FIELD] as MergeRefusal | undefined;
      if (slot === 'code.merge@1' && why && REFUSALS.includes(why))
        throw new MergeRefused(why, text);
      const commentErr = r.structuredContent?.[COMMENT_ERROR_FIELD] as CommentErrorCode | undefined;
      if (
        slot === 'tickets.comment@1' &&
        commentErr &&
        (COMMENT_ERRORS as readonly string[]).includes(commentErr)
      )
        throw new CommentFailed(commentErr, text);
      throw new Error(text);
    }
    if (sealAnswer && isSealed(r.structuredContent)) return r.structuredContent as never;
    if (!Value.Check(SLOT_SCHEMAS[slot][1], r.structuredContent))
      throw new Error(`the connector service answered ${slot} with something else`);
    return r.structuredContent as SlotResult<S>;
  };
}

const none = { config: {}, credential: {} };

function manifestOf(t: ConnectorType): ConnectorManifest {
  return {
    id: t.id,
    name: t.name,
    category: t.category,
    ...(t.icon ? { icon: t.icon } : {}),
    configSchema: t.configSchema as TSchema,
    authSchema: t.authSchema as TSchema,
    ...(t.personalAuthSchema ? { personalAuthSchema: t.personalAuthSchema as TSchema } : {}),
    ...(t.targetSchema ? { targetSchema: t.targetSchema as TSchema } : {}),
    ...(t.capabilities ? { capabilities: t.capabilities } : {}),
    ...(t.recommend ? { recommend: t.recommend } : {}),
  };
}

type Call = ReturnType<typeof caller>;

function codeSource(t: ConnectorType, call: Call, has: (s: ServiceSlot) => boolean) {
  const p: CodeSourceConnector = {
    manifest: manifestOf(t),
    ...(has('code.list_repos@1') ? { listsRepos: true } : {}),
    verify: (config, credential) => call('code.verify@1', { config, credential }, {}),
    listRepos: (config, credential, q) =>
      call(
        'code.list_repos@1',
        { config, credential },
        { ...(q.search ? { search: q.search } : {}), page: q.page, per_page: q.perPage },
      ),
    getRepo: (config, credential, repo) =>
      call('code.get_repo@1', { config, credential }, { repo }),
    readFile: async (config, credential, repo, path, ref) =>
      (await call('code.read_file@1', { config, credential }, { repo, path, ref })).text,
    ...(has('code.read_link@1')
      ? {
          readLink: async (config: Obj, credential: Obj, url: string) =>
            (await call('code.read_link@1', { config, credential }, { url })).file,
        }
      : {}),
    ...(has('code.search@1')
      ? {
          searchCode: async (
            config: Obj,
            credential: Obj,
            repo: string,
            q: { ref: string; query: string; limit: number },
          ) => (await call('code.search@1', { config, credential }, { repo, ...q })).items,
        }
      : {}),
    listBranches: async (config, credential, repo, q) =>
      (
        await call(
          'code.list_branches@1',
          { config, credential },
          { repo, ...(q.search ? { search: q.search } : {}), per_page: q.perPage },
        )
      ).items,
    branchHead: async (config, credential, repo, branch) =>
      (await call('code.branch_head@1', { config, credential }, { repo, branch })).commit,
    gitAuth: (credential) => call('code.git_auth@1', { config: {}, credential }, {}),
    openMergeRequest: (config, credential, repo, mr) =>
      call('code.open_mr@1', { config, credential }, { repo, ...mr }),
    getMergeRequest: (config, credential, repo, iid) =>
      call('code.get_mr@1', { config, credential }, { repo, iid }),
    mergeMergeRequest: (config, credential, repo, iid, o) =>
      call('code.merge@1', { config, credential }, { repo, iid, ...o }),
    // optional: without them the core's record is what counts and the platform keeps the request
    closeMergeRequest: async (config, credential, repo, iid) => {
      if (has('code.close_mr@1'))
        await call('code.close_mr@1', { config, credential }, { repo, iid });
    },
    deleteBranch: async (config, credential, repo, branch) => {
      if (has('code.delete_branch@1'))
        await call('code.delete_branch@1', { config, credential }, { repo, branch });
    },
    isAncestor: async (config, credential, repo, ancestor, descendant) =>
      (await call('code.is_ancestor@1', { config, credential }, { repo, ancestor, descendant }))
        .is_ancestor,
  };
  return p;
}

function ticketSource(t: ConnectorType, call: Call, has: (s: ServiceSlot) => boolean) {
  const p: TicketSourceConnector = {
    manifest: { ...manifestOf(t), triggerSchema: (t.triggerSchema ?? {}) as TSchema },
    verify: (config, credential) => call('tickets.verify@1', { config, credential }, {}),
    listRemoteProjects: async (config, credential) =>
      (await call('tickets.list_projects@1', { config, credential }, {})).items,
    queryText: async (condition) => (await call('tickets.query_text@1', none, { condition })).text,
    collect: (config, credential, q) => call('tickets.pull@1', { config, credential }, q),
    ...(has('tickets.states@1')
      ? {
          states: async (config: Obj, credential: Obj, ids: string[], fields?: string[]) =>
            (
              await call(
                'tickets.states@1',
                { config, credential },
                { external_ids: ids, ...(fields?.length ? { fields } : {}) },
              )
            ).items,
        }
      : {}),
    ...(has('tickets.fields@1')
      ? {
          fields: async (config: Obj, credential: Obj) =>
            (await call('tickets.fields@1', { config, credential }, {})).items,
        }
      : {}),
    ...(has('tickets.comment@1')
      ? {
          comment: (
            config: Obj,
            credential: Obj,
            req: { external_id: string; body: string; idempotency_key: string },
          ) => call('tickets.comment@1', { config, credential }, req),
        }
      : {}),
  };
  return p;
}

function release(t: ConnectorType, call: Call, has: (s: ServiceSlot) => boolean) {
  const scope = t.rollbackScope;
  const p: ServedRelease = {
    manifest: manifestOf(t),
    verify: (config, credential) => call('release.verify@1', { config, credential }, {}),
    verifyPersonal: (config, personal) =>
      call('release.verify_personal@1', { config, credential: {}, personal }, {}),
    publish: () => {
      throw new Error('a connector service publishes by links (publishLinks)');
    },
    publishLinks: (ctx, a) => call('release.publish@1', ofCtx(ctx), a),
    release: (ctx, r) => call('release.release@1', ofCtx(ctx), r),
    current: async (ctx, env) => (await call('release.current@1', ofCtx(ctx), { env })).live,
    ...(scope && ROLLBACK_SLOTS.every(has)
      ? {
          rollback: {
            scopeOf: (target: Obj) => ({
              scope: fillTemplate(scope.scope, target),
              keys: scope.keys.map((k) => fillTemplate(k, target)).filter(Boolean),
              ...(scope.labels ? { labels: scope.labels.map((k) => fillTemplate(k, target)) } : {}),
            }),
            history: async (ctx: ReleaseContext, env: string, limit: number) =>
              (await call('release.history@1', ofCtx(ctx), { env, limit })).items,
            snapshot: async (ctx: ReleaseContext, env: string, revision: string | null) =>
              (await call('release.snapshot@1', ofCtx(ctx), { env, revision })).snapshot,
            rollback: (
              ctx: ReleaseContext,
              r: { env: string; to_revision: string; title: string; reason: string },
            ) => call('release.rollback@1', ofCtx(ctx), r),
          },
        }
      : {}),
  };
  return p;
}

/**
 * Each connector type as a connector plugin calling the service's tools that fill its slots: those
 * naming it in `_meta["cloudcraft/connector"]`.
 */
export function typeConnectors(
  types: readonly ConnectorType[],
  tools: readonly Pick<RemoteTool, 'name' | 'slot' | 'connector'>[],
  reach: Reach,
  timeoutMs: number,
): ConnectorPlugin[] {
  return types.map((t) => {
    const own = new Map<ServiceSlot, string>();
    for (const x of tools)
      if (x.connector === t.id && x.slot && isSlot(x.slot)) own.set(x.slot, x.name);
    const has = (s: ServiceSlot) => own.has(s);
    const call = caller(reach, timeoutMs, own);
    const p =
      t.category === 'code_source'
        ? codeSource(t, call, has)
        : t.category === 'ticket_source'
          ? ticketSource(t, call, has)
          : release(t, call, has);
    served.add(p);
    return p;
  });
}

/** The slots of a connector type its service does not fill, of those it must (REQUIRED_SLOTS). */
export function missingSlots(
  t: ConnectorType,
  tools: readonly Pick<RemoteTool, 'slot' | 'connector'>[],
): ServiceSlot[] {
  const own = new Set(tools.filter((x) => x.connector === t.id).map((x) => x.slot));
  const rollback = ROLLBACK_SLOTS.filter((x) => own.has(x));
  return [
    ...REQUIRED_SLOTS[t.category].filter((x) => !own.has(x)),
    // rollback is all of its slots or none
    ...(rollback.length ? ROLLBACK_SLOTS.filter((x) => !own.has(x)) : []),
  ];
}

export const isServedRelease = (p: ConnectorPlugin): p is ServedRelease =>
  served.has(p) && 'publishLinks' in p;
