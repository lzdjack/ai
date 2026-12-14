// 凭据宿主（docs/06 §16.2 D9、§16.13，AC4d-1）：AI 回合里要用到密钥的事只在这里做——以本人身份准备插件调用
// （解开它的配置）、调插件的服务、读仓库里的说明文件。回合进程（ai-worker）不拿主密钥，经本机 socket 找它
// （vault-socket.ts），只拿回结果；插件答回来的东西里出现这次发出去的密钥值，一律抹掉再交给模型。
import type { McpToolResult } from '@cloudcraft/core-protocol';
import type { Db } from '../db/client.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import {
  assistantCatalog,
  needPlugins,
  prepareAssistantCall,
  runCall,
} from './plugin-call-service.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import { repoGuides, type RepoFile } from './skill-assist-service.ts';
import type { SourceSettings } from './source-service.ts';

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
}

/** What the plugin answered, or why it did not succeed; the keys sent with it already taken out. */
export type VaultPluginOutcome =
  { result: McpToolResult; error: null } | { result: null; error: string };

export interface Vault {
  pluginCall(c: VaultPluginCall): Promise<VaultPluginOutcome>;
  /** the guides kept in the repositories of the projects this person manages */
  repoGuides(ws: string, userId: string): Promise<RepoFile[]>;
}

/** What a secret is replaced with. */
export const HIDDEN = '[hidden]';

/** Shorter than this it is not told apart from ordinary words, and taking it out would garble the answer. */
const MIN_SECRET = 6;

/** Every occurrence of the given values taken out, wherever in `x` they stand. */
export function scrub<T>(x: T, secrets: string[]): T {
  const known = [...new Set(secrets)]
    .filter((v) => v.length >= MIN_SECRET)
    .sort((a, b) => b.length - a.length);
  if (!known.length) return x;
  const text = JSON.stringify(x);
  let out = text;
  // as it stands inside a JSON string, so a value with quotes or line breaks is found too
  for (const v of known) out = out.split(JSON.stringify(v).slice(1, -1)).join(HIDDEN);
  return out === text ? x : (JSON.parse(out) as T);
}

/** The vault at work in this process: the one with the master key. */
export function localVault(
  db: Db,
  sources: SourceSettings,
  plugins: PluginSettings | undefined,
): Vault {
  return {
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
          return prepareAssistantCall(tx, ctx, sources, o, c.userId, c.target, c.request);
        },
        undefined,
        c.requestId ? { clientSource: 'ai', requestId: c.requestId } : {},
      );
      const limit = c.timeoutMs
        ? { ...o, stepTimeoutMs: Math.min(o.stepTimeoutMs, c.timeoutMs) }
        : o;
      const out = await runCall(db, limit, job);
      const outcome: VaultPluginOutcome =
        out.error === null
          ? { result: out.result!, error: null }
          : { result: null, error: out.error };
      return scrub(outcome, job.secrets);
    },
    repoGuides: (ws, userId) => repoGuides(db, sources, userId, ws),
  };
}
