// A repository bound to a service (docs/06 §12.5, M2u-1): the code slots the service fills are called
// on it — a ticked tool of the workspace's own MCP plugin that names the slot — and the rest are done by
// the core's own Git with the way to the code the service gives (code.git_access). The core never asks
// which service it is: it only looks at which slots are filled. Only a service reached with one account
// for everybody (or none) can be bound: the core calls it with nobody's name.
import {
  CODE_SLOTS,
  KERNEL_GIT,
  MERGE_REFUSAL_FIELD,
  MergeRefused,
  REQUIRED_CODE_SLOT,
  SLOT_SCHEMAS,
  isCodeSource,
  isSlot,
  type CodeSlot,
  type CodeSourceConnector,
  type GitAccess,
  type MergeRefusal,
  type MergeRequestInfo,
  type RemoteBranch,
  type RemoteRepo,
  type ServiceSlot,
} from '@cloudcraft/core-protocol';
import Value from 'typebox/value';
import type { Tx } from '../db/client.ts';
import { installedRow, installedRows, mcpOf, reachOf } from './custom-plugins.ts';
import { ApiFailure } from './errors.ts';
import { tr } from './i18n.ts';
import { mcpCall, McpError, type McpTarget } from './mcp-client.ts';
import { manifestOf, moduleRows } from './module-keys.ts';
import { settingsFor } from './plugin-settings-service.ts';
import type { ConnectorRegistry } from './plugins.ts';

const SLOT_TIMEOUT_MS = 30_000;
const REFUSALS: MergeRefusal[] = [
  'conflict',
  'head_changed',
  'forbidden',
  'not_open',
  'dirty_checkout',
  'other',
];

/** A service filling slots, ready to be called (outside any write transaction). */
export interface FilledService<S extends ServiceSlot> {
  moduleId: string;
  /** the slots it fills, with the tool's name at the service */
  tools: Map<S, string>;
  reach: McpTarget;
}
/** The one a repository is bound to. */
export interface SlotService extends FilledService<CodeSlot> {
  repo: string;
}

export interface ServiceBinding {
  module_id: string;
  repo: string;
}

export const bindingOf = (config: Record<string, unknown>): ServiceBinding | null => {
  const b = config.service as ServiceBinding | null | undefined;
  return b && typeof b.module_id === 'string' && typeof b.repo === 'string' ? b : null;
};

/** Which of `slots` a plugin of the workspace's own fills, by its ticked tools; null: not such a plugin. */
export async function filledSlots<S extends ServiceSlot>(
  tx: Tx,
  moduleId: string,
  slots: readonly S[],
) {
  const row = await installedRow(tx, moduleId);
  if (!row || row.kind !== 'mcp') return null;
  const spec = mcpOf(row);
  const tools = new Map<S, string>();
  // a slot of one of its connector types is that type's, not this service's
  for (const t of spec.tools)
    if (!t.connector && isSlot(t.slot) && (slots as readonly string[]).includes(t.slot))
      tools.set(t.slot as S, t.remote);
  return { spec, tools };
}

/** The services of the workspace that fill `needed`, reached with one account for all, enabled now. */
export async function servicesFilling<S extends ServiceSlot>(
  tx: Tx,
  slots: readonly S[],
  needed: S,
) {
  const enabled = new Map(
    (await moduleRows(tx)).filter((m) => m.status === 'enabled').map((m) => [m.moduleId, m]),
  );
  const out: { moduleId: string; name: string; who: 'none' | 'shared'; slots: S[] }[] = [];
  for (const r of await installedRows(tx)) {
    const m = enabled.get(r.moduleId);
    if (!m || r.kind !== 'mcp') continue;
    const f = await filledSlots(tx, r.moduleId, slots);
    if (!f || f.spec.who === 'person' || !f.tools.has(needed)) continue;
    out.push({
      moduleId: r.moduleId,
      name: manifestOf(m).name,
      who: f.spec.who,
      slots: [...f.tools.keys()],
    });
  }
  return out;
}

/** Everything needed to call a service that fills `needed`; 409 when it can no longer be. */
export async function serviceOf<S extends ServiceSlot>(
  tx: Tx,
  masterKey: Buffer,
  workspaceId: string,
  moduleId: string,
  slots: readonly S[],
  needed: S,
): Promise<FilledService<S>> {
  const m = (await moduleRows(tx)).find((x) => x.moduleId === moduleId);
  if (!m || m.status === 'uninstalled')
    throw new ApiFailure(409, 'code_slot.service_gone', { module_id: moduleId });
  if (m.status !== 'enabled') throw new ApiFailure(409, 'module.disabled');
  const f = await filledSlots(tx, moduleId, slots);
  if (!f) throw new ApiFailure(409, 'code_slot.service_gone', { module_id: moduleId });
  if (f.spec.who === 'person') throw new ApiFailure(409, 'code_slot.personal_service');
  if (!f.tools.has(needed))
    throw new ApiFailure(
      409,
      needed === REQUIRED_CODE_SLOT ? 'code_slot.no_git_access' : 'code_slot.not_filled',
      { slot: needed },
    );
  const settings = await settingsFor(tx, masterKey, m, null, null);
  const reach = await reachOf(tx, masterKey, workspaceId, moduleId, f.spec, settings, null);
  return { moduleId, tools: f.tools, reach };
}

/** The service a repository is bound to. */
export const slotServiceOf = async (
  tx: Tx,
  masterKey: Buffer,
  workspaceId: string,
  b: ServiceBinding,
): Promise<SlotService> => ({
  ...(await serviceOf(tx, masterKey, workspaceId, b.module_id, CODE_SLOTS, REQUIRED_CODE_SLOT)),
  repo: b.repo,
});

/**
 * One slot called on the service; its answer checked against the slot's contract. A service that did
 * not answer: `error_kind` of the failure says how (McpError).
 */
export async function callSlot<T, S extends ServiceSlot = CodeSlot>(
  svc: FilledService<S> & { repo?: string },
  slot: S,
  args: Record<string, unknown>,
  o: { timeoutMs?: number; maxChars?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const remote = svc.tools.get(slot);
  if (!remote) throw new ApiFailure(409, 'code_slot.not_filled', { slot });
  let r;
  try {
    r = await mcpCall(
      svc.reach,
      o.timeoutMs ?? SLOT_TIMEOUT_MS,
      remote,
      { ...(svc.repo === undefined ? {} : { repo: svc.repo }), ...args },
      undefined,
      o.maxChars,
      undefined,
      o.signal,
    );
  } catch (e) {
    if (!(e instanceof McpError)) throw e;
    throw new ApiFailure(502, 'code_slot.failed', {
      slot,
      error: tr(`mcp.err.${e.code}`),
      error_kind: e.code,
    });
  }
  if (r.isError) {
    const why = r.structuredContent?.[MERGE_REFUSAL_FIELD] as MergeRefusal | undefined;
    const text = r.content
      .map((c) => c.text)
      .join('\n')
      .slice(0, 500);
    if (slot === 'code.merge@1' && why && REFUSALS.includes(why)) throw new MergeRefused(why, text);
    throw new ApiFailure(502, 'code_slot.failed', { slot, error: text });
  }
  if (!Value.Check(SLOT_SCHEMAS[slot][1], r.structuredContent))
    throw new ApiFailure(502, 'code_slot.bad_result', { slot });
  return r.structuredContent as T;
}

/** The core's own Git, which every installation has. */
export function kernelOf(reg: ConnectorRegistry): CodeSourceConnector {
  const k = reg.get(KERNEL_GIT);
  if (!k || !isCodeSource(k)) throw new Error('the core Git connector is not registered');
  return k;
}

/** The way to the code the service gives now, as the core's own Git takes it. */
export async function accessOf(svc: SlotService) {
  const a = await callSlot<GitAccess>(svc, 'code.git_access@1', {});
  return {
    access: a,
    config: { url: a.clone_url } as Record<string, unknown>,
    credential: { token: a.token, ...(a.username ? { username: a.username } : {}) },
  };
}

// The number of a change request the service opened, with its pair of branches, so the core's own Git
// can still look at it or merge it when the service fills only opening.
const wrapIid = (source: string, target: string, iid: string) =>
  Buffer.from(JSON.stringify([source, target, iid])).toString('base64url');
function unwrapIid(iid: string): { source: string; target: string; own: string | null } {
  try {
    const p = JSON.parse(Buffer.from(iid, 'base64url').toString()) as unknown;
    if (
      Array.isArray(p) &&
      (p.length === 2 || p.length === 3) &&
      p.every((x) => typeof x === 'string')
    ) {
      const [source, target, own] = p as string[];
      return { source: source!, target: target!, own: own ?? null };
    }
  } catch {
    /* fall through */
  }
  throw new ApiFailure(409, 'code_slot.unknown_change_request');
}
const kernelIid = (source: string, target: string) =>
  Buffer.from(JSON.stringify([source, target])).toString('base64url');

/**
 * The bound repository as a code source: the config and credential passed in are ignored (the
 * service's are used), so it can stand where a connector's plugin stands.
 */
export function slotConnector(svc: SlotService, kernel: CodeSourceConnector): CodeSourceConnector {
  const has = (s: CodeSlot) => svc.tools.has(s);
  let cached: ReturnType<typeof accessOf> | null = null;
  const access = () => (cached ??= accessOf(svc));
  const repoOf = async (): Promise<RemoteRepo> => {
    const a = (await access()).access;
    return {
      remote_id: svc.repo,
      path: svc.repo,
      name: svc.repo.split('/').pop()!,
      description: null,
      default_branch: a.default_branch,
      clone_url: a.clone_url,
      web_url: null,
    };
  };
  const wrapped = (source: string, target: string, mr: MergeRequestInfo): MergeRequestInfo => ({
    ...mr,
    iid: wrapIid(source, target, mr.iid),
  });
  return {
    manifest: kernel.manifest,
    async verify() {
      const t0 = Date.now();
      try {
        const a = await access();
        return { ...(await kernel.verify(a.config, a.credential)), visible_repo_count: 1 };
      } catch (e) {
        return {
          ok: false,
          latency_ms: Date.now() - t0,
          identity: null,
          scopes: [],
          has_merge_perm: null,
          visible_repo_count: null,
          error_raw: (e as Error).message,
        };
      }
    },
    listRepos: async () => ({ items: [await repoOf()], has_more: false }),
    getRepo: () => repoOf(),
    async readFile(_c, _k, _r, file, ref) {
      const a = await access();
      return kernel.readFile(a.config, a.credential, svc.repo, file, ref);
    },
    async listBranches(_c, _k, _r, q) {
      if (has('code.list_branches@1'))
        return (
          await callSlot<{ items: RemoteBranch[] }>(svc, 'code.list_branches@1', {
            ...(q.search ? { search: q.search } : {}),
          })
        ).items.slice(0, q.perPage);
      const a = await access();
      return kernel.listBranches(a.config, a.credential, svc.repo, q);
    },
    async branchHead(_c, _k, _r, branch) {
      if (has('code.branch_head@1'))
        return (await callSlot<{ commit: string | null }>(svc, 'code.branch_head@1', { branch }))
          .commit;
      const a = await access();
      return kernel.branchHead(a.config, a.credential, svc.repo, branch);
    },
    gitAuth: (credential) => kernel.gitAuth(credential),
    async openMergeRequest(_c, _k, _r, mr) {
      if (has('code.open_mr@1'))
        return wrapped(mr.source, mr.target, await callSlot(svc, 'code.open_mr@1', { ...mr }));
      const a = await access();
      return kernel.openMergeRequest(a.config, a.credential, svc.repo, mr);
    },
    async getMergeRequest(_c, _k, _r, iid) {
      const p = unwrapIid(iid);
      if (p.own !== null && has('code.get_mr@1'))
        return wrapped(p.source, p.target, await callSlot(svc, 'code.get_mr@1', { iid: p.own }));
      const a = await access();
      const k = await kernel.getMergeRequest(
        a.config,
        a.credential,
        svc.repo,
        kernelIid(p.source, p.target),
      );
      return { ...k, iid };
    },
    async mergeMergeRequest(_c, _k, _r, iid, o) {
      const p = unwrapIid(iid);
      if (p.own !== null && has('code.merge@1'))
        return wrapped(
          p.source,
          p.target,
          await callSlot(svc, 'code.merge@1', { iid: p.own, ...o }),
        );
      const a = await access();
      const k = await kernel.mergeMergeRequest(
        a.config,
        a.credential,
        svc.repo,
        kernelIid(p.source, p.target),
        o,
      );
      return { ...k, iid };
    },
    async closeMergeRequest(_c, _k, _r, iid) {
      const p = unwrapIid(iid);
      if (p.own !== null && has('code.close_mr@1'))
        await callSlot(svc, 'code.close_mr@1', { iid: p.own });
    },
    async deleteBranch(_c, _k, _r, branch) {
      if (has('code.delete_branch@1'))
        return void (await callSlot(svc, 'code.delete_branch@1', { branch }));
      const a = await access();
      return kernel.deleteBranch(a.config, a.credential, svc.repo, branch);
    },
    async isAncestor(_c, _k, _r, ancestor, descendant) {
      if (has('code.is_ancestor@1'))
        return (
          await callSlot<{ is_ancestor: boolean }>(svc, 'code.is_ancestor@1', {
            ancestor,
            descendant,
          })
        ).is_ancestor;
      const a = await access();
      return kernel.isAncestor(a.config, a.credential, svc.repo, ancestor, descendant);
    },
  };
}
