// Two workspaces (A, B), each with an owner, one project and one running flow.
import { PLAN_SCHEMA_VERSION, type Plan } from '../src/orchestrator/advance.ts';
import { pgOrchestrator } from '../src/orchestrator/flow.ts';
import { withWorkspaceTx, type Db } from '../src/db/client.ts';
import { projects, users } from '../src/db/schema/index.ts';
import { createWorkspace, insertRow } from '../src/db/write.ts';
import crypto from 'node:crypto';
import type { AccountSettings } from '../src/service/account-service.ts';
import type { SourceSettings } from '../src/service/source-service.ts';
import { loadModules, loadService } from '../src/service/plugins.ts';
import { parseManifest } from '@cloudcraft/core-protocol';
import { startPluginService, type TestPlugin } from '../../../fixtures/plugin-service/index.ts';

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

export async function seedSpace(db: Db, slug: string): Promise<Space> {
  const [user] = await db.orm
    .insert(users)
    .values({ email: `${slug}@test.local`, displayName: slug })
    .returning();
  const { workspaceId, projectId } = await db.orm.transaction(async (tx) => {
    const ctx = await createWorkspace(tx, user!.id, { kind: 'organization', slug, name: slug });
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
 * Serves the test plugins (modules exporting a manifest and handlers) at a plugin service and puts them
 * on offer, the way the official integrations' plugins are (06 §12.5, M2u-4). Returns how to stop it.
 */
export async function servePlugins(
  sources: SourceSettings,
  files: string[],
): Promise<() => Promise<void>> {
  const plugins = await Promise.all(
    files.map(async (f) => ((await import(f)) as { default: TestPlugin }).default),
  );
  const svc = await startPluginService(plugins);
  const { service } = await loadService({ url: svc.url, token: svc.token }, 10_000);
  sources.integrations = service;
  sources.modules = await loadModules([], service);
  return svc.close;
}

/** Puts test plugins' manifests on offer with none of their code reachable: for the lifecycle alone. */
export async function offerManifests(sources: SourceSettings, files: string[]): Promise<void> {
  sources.modules = new Map();
  for (const f of files) {
    const parsed = parseManifest(((await import(f)) as { default: TestPlugin }).default.manifest);
    if (!parsed.ok) throw new Error(`${f}: ${JSON.stringify(parsed.issues)}`);
    sources.modules.set(parsed.manifest.id, parsed.manifest);
  }
}
