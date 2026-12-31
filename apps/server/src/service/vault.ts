// 凭据宿主（docs/06 §16.2 D9、§16.13，AC4d-1）：AI 回合里要用到密钥的事只在这里做——以本人身份准备插件调用
// （解开它的配置）、调插件的服务、读仓库里的说明文件。回合进程（ai-worker）不拿主密钥，经本机 socket 找它
// （vault-socket.ts），只拿回结果；插件答回来的东西里出现这次发出去的密钥值，一律抹掉再交给模型。
import type { McpToolResult } from '@cloudcraft/core-protocol';
import { inFolder, insidePath } from '@cloudcraft/kernel-git/search';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import { withAiSessionTx } from '../ai/sessions.ts';
import { placeForSession, requestForSession } from '../repo/find-code-repo.ts';
import {
  readCode,
  searchCode,
  type As,
  type CodeRead,
  type CodeSearch,
} from './code-search-service.ts';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { aiTasks, flowInstances, nodeRuns, repos, users } from '../db/schema/index.ts';
import type { Plan } from '../orchestrator/advance.ts';
import { ApiFailure } from './errors.ts';
import { taskGitAccess } from './git-proxy.ts';
import { inWorkspace } from './iam-service.ts';
import {
  logServiceOf,
  nobodyLooked,
  openLogs,
  searchService,
  type LogAsk,
  type Looked,
} from './log-search.ts';
import { remotePlaces, type RemoteList } from './remote-places.ts';
import { preparedBranch } from './runner-service.ts';
import {
  assistantCatalog,
  goesOn,
  needPlugins,
  prepareAssistantCall,
  runCall,
} from './plugin-call-service.ts';
import type { ChatCall } from './plugin-chat.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import { scrub } from './scrub.ts';
import { repoGuides, type RepoFile } from './skill-assist-service.ts';
import { repoDirs } from './repo-dirs.ts';
import type { SourceSettings } from './source-service.ts';
import {
  SETTING_JOBS,
  type SettingAnswer,
  type SettingAsk,
  type SettingJob,
  type SettingWho,
} from './vault-settings.ts';
import { branchToTake, headsToHandIn } from './takeover-service.ts';

export interface VaultPluginCall {
  ws: string;
  userId: string;
  target: { moduleId: string; tool: string };
  request: { ticket_id?: string; project_id?: string; arguments: Record<string, unknown> };
  /** a reading tool run without a card: refused unless the plugin still says it may be */
  direct: boolean;
  /** the AI tool call it is for: the operation log says the AI colleague did it (06 §16.16) */
  requestId?: string;
  /** a shorter limit than the plugin's own */
  timeoutMs?: number;
  /** a chat's: past its short wait the call goes on by itself and is told there (docs/10 §12.6) */
  chat?: ChatCall;
}

/** What the plugin answered, or why it did not succeed; the keys sent with it already taken out. */
export type VaultPluginOutcome =
  | { result: McpToolResult; error: null }
  /** `unsure`: it may have been done; nobody knows */
  | { result: null; error: string; unsure?: true }
  /** it takes long: it goes on, and the chat is told when it ends */
  | { result: null; error: null };

/**
 * One repository of a task as its task workspace reaches it (AC6-2): through the Git proxy; a member's
 * code folder (AC6-7f) from the folder itself, on the computer it is on.
 */
export type TaskRepoAccess = {
  repo_id: string;
  /** the repository's path on its platform, e.g. group/app; a code folder's name */
  path: string;
  /** its folder in the task's working folder; the name the step's plan gives it when there is one */
  dir: string;
  default_branch: string;
} & (
  | {
      /** where on the server the Git proxy serves it, and the header with the task's token */
      url_path: string;
      header: string;
    }
  | {
      /** the code folder on the member's computer */
      local_path: string;
    }
);

export interface TaskGit {
  branch: string;
  /**
   * the branch a new task branch starts from; none: the repository's default branch. A task that
   * writes the acceptance check blind starts from the round's branch, not changed yet (06 §16.12)
   */
  from?: string;
  repos: TaskRepoAccess[];
  /** who the commits are written as: the task's owner, through the AI colleague */
  author: { name: string; email: string };
}

/**
 * A search or a read while a request's code is looked for (06 §16.20.1 第 33、38 条): the session asking, by
 * the lease it holds, and the place by the number it was given.
 */
export interface VaultCodeAsk extends VaultSession {
  place: string;
}
export interface VaultSession {
  ws: string;
  session: { id: string; token: number };
}

/** One of the logs a service has (06 §16.23.1 第 6 条), by the row that says where it is. */
export interface VaultLogAsk extends LogAsk {
  ws: string;
  userId: string;
  project_id: string;
  source_id: string;
}

export interface Vault {
  /**
   * The repositories not attached yet that this session's person may look in (第 39 条). Someone who does not
   * manage projects has none, and no platform is asked anything for them.
   */
  remotePlaces(a: VaultSession): Promise<RemoteList>;
  /**
   * Whose session it is and what that person may look at is worked out here again, each time; null: no such
   * place, whether it does not exist or they do not see it — then nothing is searched. `names_only`: not
   * attached, on a platform that cannot search.
   */
  searchPlace(
    a: VaultCodeAsk,
    query: string,
    limit: number,
  ): Promise<CodeSearch | 'names_only' | null>;
  readPlace(a: VaultCodeAsk, path: string, from: number, to: number): Promise<CodeRead | null>;
  pluginCall(c: VaultPluginCall): Promise<VaultPluginOutcome>;
  /**
   * Looks in a service's log; whether it is turned on and this person sees its project is asked again here;
   * null: not any more. `signal`: nobody waits for it now, the service is left at once.
   */
  searchLog(a: VaultLogAsk, signal?: AbortSignal): Promise<Looked | null>;
  /** the guides kept in the repositories of the projects this person manages */
  repoGuides(ws: string, userId: string): Promise<RepoFile[]>;
  /** an open task of this person's, its repositories and branch; null: no such task or no repository */
  taskGit(ws: string, userId: string, taskId: string): Promise<TaskGit | null>;
  /** 改设置的操作要用密钥、要连外面平台的一步（vault-settings.ts） */
  setting<K extends SettingJob>(who: SettingWho, job: K, ask: SettingAsk<K>): SettingAnswer<K>;
  /** 「我来接手」: the branch this person would go on with */
  branchToTake(ws: string, userId: string, ticketId: string): Promise<string>;
  /** 「提交人工代码」: what this person pushed on it, by repository */
  headsToHandIn(ws: string, userId: string, ticketId: string): Promise<Record<string, string>>;
}

type AsSession = Extract<As, { inTx: unknown }>;

/** what a chat waits when nothing else is set */
const CHAT_WAIT_MS = 10_000;

/** Whether `run` ends, one way or the other, within `ms`. */
async function inTime(run: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), ms)));
  const ended = run.then(
    () => true,
    () => true,
  );
  return Promise.race([ended, late]).finally(() => clearTimeout(timer));
}

/** The vault at work in this process: the one with the master key. */
export function localVault(
  db: Db,
  sources: SourceSettings,
  plugins: PluginSettings | undefined,
): Vault {
  const remote = remotePlaces(sources);
  const asSession = (a: VaultSession): AsSession => {
    const lease = { workspaceId: a.ws, durableSessionId: a.session.id, token: a.session.token };
    return {
      workspaceId: a.ws,
      inTx: (fn) =>
        withAiSessionTx(db, lease, (orm) =>
          fn(orm as unknown as Tx, {
            workspaceId: a.ws,
            actorUserId: null,
            clientSource: 'ai',
          } satisfies ActorCtx),
        ),
    };
  };
  const furtherFor = async (tx: Tx, a: VaultSession) => {
    const x = await requestForSession(tx, a.session.id);
    return x ? remote.scopes(tx, x.row) : [];
  };
  /** the attached place it is, or where to look for it among those not attached */
  const placeOf = (as: AsSession, a: VaultCodeAsk) =>
    as.inTx(async (tx) => {
      const p = await placeForSession(tx, a.session.id, a.place);
      return p ? { p } : { further: await furtherFor(tx, a) };
    });
  return {
    async remotePlaces(a) {
      return remote.list(await asSession(a).inTx((tx) => furtherFor(tx, a)));
    },
    async searchPlace(a, query, limit) {
      const as = asSession(a);
      const { p, further } = await placeOf(as, a);
      if (!p) return remote.search(further, a.place, query, limit);
      // one repository of several projects: only this project's own folder is searched and read
      return searchCode({ db, sources }, as, p.repoId, query, limit, p.packageDir);
    },
    async readPlace(a, path, from, to) {
      const as = asSession(a);
      const { p, further } = await placeOf(as, a);
      if (!p) return remote.read(further, a.place, path, from, to);
      const file = insidePath(path);
      if (!file || !inFolder(file, p.packageDir))
        return { looked: true, found: false, why: 'missing' };
      return readCode({ db, sources }, as, p.repoId, file, from, to);
    },
    async pluginCall(c) {
      const o = needPlugins(plugins);
      const job = await inWorkspace(
        db,
        c.userId,
        c.ws,
        async (tx, ctx) => {
          if (c.direct) {
            const now = (await assistantCatalog(tx, c.userId)).find(
              (x) => x.m.moduleId === c.target.moduleId && x.c.name === c.target.tool,
            );
            if (!now?.direct) throw new ApiFailure(403, 'capability.not_found');
          }
          return prepareAssistantCall(tx, ctx, sources, o, c.userId, c.target, {
            ...c.request,
            chat: c.chat,
          });
        },
        undefined,
        c.requestId ? { clientSource: 'ai', requestId: c.requestId } : {},
      );
      const limit = c.timeoutMs
        ? { ...o, stepTimeoutMs: Math.min(o.stepTimeoutMs, c.timeoutMs) }
        : o;
      const run = runCall(db, limit, job);
      if (c.chat && !(await inTime(run, o.chatWaitMs ?? CHAT_WAIT_MS)) && (await goesOn(db, job))) {
        // cut off here it is picked up like any call whose process went down (startPluginSteps)
        run.catch((e: unknown) => console.error('cc-vault plugin call', e));
        return { result: null, error: null };
      }
      const out = await run;
      const outcome: VaultPluginOutcome =
        out.error === null
          ? { result: out.result!, error: null }
          : { result: null, error: out.error, ...(out.unsure ? { unsure: true } : {}) };
      return scrub(outcome, job.secrets);
    },
    async searchLog({ ws, userId, project_id, source_id, ...ask }, signal) {
      const at = await inWorkspace(db, userId, ws, async (tx) => {
        const { logs, fields } = await openLogs(tx, userId, project_id);
        const s = logs.find((x) => x.s.id === source_id && x.s.kind === 'service')?.s;
        if (!s) return null;
        try {
          const svc = await logServiceOf(tx, sources.masterKey, ws, s.moduleId!);
          return { svc, source: s.remoteSource!, fields };
        } catch (e) {
          // turned off, removed or not filling the slot any more
          if (e instanceof ApiFailure) return { gone: true as const };
          throw e;
        }
      });
      if (!at) return null;
      if ('gone' in at) return nobodyLooked('failed');
      const r = await searchService(at.svc, at.source, ask, at.fields, signal);
      return scrub(r, at.svc.reach.token ? [at.svc.reach.token] : []);
    },
    setting: <K extends SettingJob>(who: SettingWho, job: K, ask: SettingAsk<K>) =>
      (SETTING_JOBS[job] as (...x: unknown[]) => unknown)(
        { db, sources },
        who,
        ask,
      ) as SettingAnswer<K>,
    repoGuides: (ws, userId) => repoGuides(db, sources, userId, ws),
    branchToTake: (ws, userId, ticketId) => branchToTake(db, sources, userId, ws, ticketId),
    headsToHandIn: (ws, userId, ticketId) => headsToHandIn(db, sources, userId, ws, ticketId),
    taskGit: (ws, userId, taskId) =>
      inWorkspace(db, userId, ws, async (tx) => {
        // only an open task of this person's (the owner's row is all they see of ai_tasks)
        const [task] = await tx
          .select()
          .from(aiTasks)
          .where(
            and(
              eq(aiTasks.id, taskId),
              eq(aiTasks.ownerUserId, userId),
              eq(aiTasks.status, 'active'),
            ),
          );
        if (!task?.branch || !task.repos.length) return null;
        const rows = await tx
          .select()
          .from(repos)
          .where(and(inArray(repos.id, task.repos), isNull(repos.deletedAt)));
        const [me] = await tx
          .select({ name: users.displayName, email: users.email })
          .from(users)
          .where(eq(users.id, userId));
        const [flow] = task.workflowInstanceId
          ? await tx
              .select({ plan: flowInstances.plan })
              .from(flowInstances)
              .where(eq(flowInstances.id, task.workflowInstanceId))
          : [];
        // what the AI hands in names a repository by its folder: the plan's name for it
        const planned = (flow?.plan as Plan | undefined)?.repos ?? [];
        const dirs = new Map(planned.map((x) => [x.id, x.name]));
        const rest = task.repos.flatMap((id) => {
          const r = dirs.has(id) ? undefined : rows.find((x) => x.id === id);
          return r ? [r] : [];
        });
        const free = repoDirs(
          rest.map((r) => r.path),
          [...dirs.values()],
        );
        rest.forEach((r, i) => dirs.set(r.id, free[i]!));
        // a trial merge's conflict (06 §6.5): the port/ branch is cut from the reviewed fix/ branch
        const [trial] = task.nodeRunId
          ? await tx
              .select({ out: nodeRuns.structuredOutput })
              .from(nodeRuns)
              .where(eq(nodeRuns.id, task.nodeRunId))
          : [];
        const port = (trial?.out ?? {}) as { port_branch?: string; fix_branch?: string };
        const from =
          port.port_branch === task.branch && port.fix_branch
            ? port.fix_branch
            : flow && task.kind === 'acceptance'
              ? await preparedBranch(tx, task.workflowInstanceId!, flow.plan as Plan)
              : null;
        return {
          branch: task.branch,
          ...(from ? { from } : {}),
          repos: rows.map((r): TaskRepoAccess => ({
            repo_id: r.id,
            path: r.path,
            dir: dirs.get(r.id)!,
            default_branch: r.defaultBranch,
            ...(r.sourceType === 'local' && r.localPath
              ? { local_path: r.localPath }
              : (({ path, header }) => ({ url_path: path, header }))(
                  taskGitAccess(sources.masterKey, {
                    workspaceId: ws,
                    ownerUserId: userId,
                    taskId,
                    repoId: r.id,
                  }),
                )),
          })),
          author: { name: me!.name, email: me!.email },
        };
      }),
  };
}
