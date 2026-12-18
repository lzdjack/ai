// Two workspaces (A, B), each with an owner, one project and one running flow.
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { withWorkspaceTx, type Db } from '../src/db/client.ts';
import { aiAgentProfiles, projects, users } from '../src/db/schema/index.ts';
import { and, eq } from 'drizzle-orm';
import { createWorkspace, insertRow } from '../src/db/write.ts';
import crypto from 'node:crypto';
import type { AccountSettings } from '../src/service/account-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { presetKey } from '../src/service/custom-plugins.ts';
import { syncPresetMarket } from '../src/service/preset-market-service.ts';
import {
  startPluginService,
  type PluginService,
  type TestPlugin,
} from '../../../fixtures/plugin-service/index.ts';

export const PLAN: Plan = {
  plan_schema_version: PLAN_SCHEMA_VERSION,
  nodes: [
    { key: 'fix', kind: 'auto' },
    { key: 'review', kind: 'human' },
    { key: 'deploy', kind: 'auto' },
  ],
};

export interface Space {
  userId: string;
  workspaceId: string;
  projectId: string;
  flowId: string;
}

export async function seedSpace(db: Db, slug: string, o?: { triage?: boolean }): Promise<Space> {
  const [user] = await db.orm
    .insert(users)
    .values({ email: `${slug}@test.local`, displayName: slug })
    .returning();
  const { workspaceId, projectId } = await db.orm.transaction(async (tx) => {
    const ctx = await createWorkspace(tx, user!.id, { kind: 'organization', slug, name: slug });
    if (!o?.triage) {
      // 非分诊测试不跑团队同事 AI 进程：关掉自动分诊，避免新单排 waiting_triage 挡住测试（生产 createWorkspace 默认开着）
      const [team] = await tx
        .select({ id: aiAgentProfiles.id, settings: aiAgentProfiles.settings })
        .from(aiAgentProfiles)
        .where(
          and(eq(aiAgentProfiles.workspaceId, ctx.workspaceId), eq(aiAgentProfiles.kind, 'team')),
        );
      if (team) {
        const cur = (team.settings as Record<string, unknown> | null) ?? {};
        await tx
          .update(aiAgentProfiles)
          .set({ settings: { ...cur, enabled: false } })
          .where(eq(aiAgentProfiles.id, team.id));
      }
    }
    const p = await insertRow(tx, ctx, projects, { name: `${slug} project`, slug: 'main' });
    return { workspaceId: ctx.workspaceId, projectId: p.id };
  });
  // a new transaction re-resolves the visible projects, now including the new one
  const flowId = await withWorkspaceTx(db, { userId: user!.id, workspaceId }, (tx, ctx) =>
    pgOrchestrator.startFlow(tx, ctx, { projectId, kind: 'round', plan: PLAN }),
  );
  return { userId: user!.id, workspaceId, projectId, flowId };
}

/** Account settings for tests: fixed secrets, mail kept in memory, no practical rate limit. */
export function testAccounts(over: Partial<AccountSettings> = {}) {
  const mails: { to: string; subject: string; text: string }[] = [];
  const settings: AccountSettings = {
    authSecret: 'test-auth-secret-0123456789abcdef',
    otpPepper: 'test-otp-pepper-0123456789abcdef',
    rateLimitPerHour: 1000,
    ipRateLimitPerHour: 1000,
    loginLock: { failures: 5, minutes: 15 },
    mailer: { send: async (m) => void mails.push(m) },
    publicUrl: 'http://cloudcraft.test',
    deployMode: 'self_hosted',
    registerMode: 'open',
    smtpEnabled: true,
    ...over,
  };
  return { settings, mails };
}

/** Credential store and connector plugins for tests: a throwaway master key; plugins on request. */
export function testSources(connectors: SourceSettings['connectors'] = new Map()): SourceSettings {
  return { masterKey: crypto.randomBytes(32), connectors };
}

/**
 * Serves the test plugins (modules exporting a manifest and handlers) at a plugin service and takes it
 * as the deployment's preset market, the way the official integrations' plugins are (06 §12.5,
 * M2w-4). Returns how to stop the service.
 */
export async function servePlugins(
  db: Db,
  sources: SourceSettings,
  files: string[],
): Promise<() => Promise<void>> {
  const plugins = await Promise.all(
    files.map(async (f) => ((await import(f)) as { default: TestPlugin }).default),
  );
  return serveTestPlugins(db, sources, plugins);
}

/**
 * each test file's plugin service, by its sources; started again, at the address it had: a plugin taken
 * again is the same plugin
 */
const services = new Map<SourceSettings, PluginService>();
const ports = new Map<SourceSettings, number>();

/** servePlugins for plugins made in the test; called again, the service serves these instead */
export async function serveTestPlugins(
  db: Db,
  sources: SourceSettings,
  plugins: TestPlugin[],
): Promise<() => Promise<void>> {
  let svc = services.get(sources);
  if (svc) svc.set(plugins);
  else {
    svc = await startPluginService(plugins, {
      signingKey: presetKey(sources.masterKey),
      port: ports.get(sources),
    });
    services.set(sources, svc);
    ports.set(sources, Number(new URL(svc.url).port));
  }
  sources.presetMarket = svc.market;
  const r = await syncPresetMarket(db, sources);
  if (!r.read || r.problems.length) throw new Error(`preset market: ${JSON.stringify(r.problems)}`);
  const stop = svc;
  return async () => {
    services.delete(sources);
    await stop.close();
  };
}
