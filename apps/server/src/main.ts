// cc-app (HTTP) and cc-sys (background tasks) are one program in two processes (docs/06 §1.2):
// `main.ts app`, `main.ts sys`; `main.ts ai` is the pool of AI session workers (docs/06 §16.4), each a process
// of its own (`ai-worker`, started by the pool). `main.ts vault` is the one the AI workers go to for anything that
// needs a key (06 §16.2 D9): they never hold the master key. Without an argument (pnpm dev) all of it runs in this
// process.
// The database is reached as cc_app, which cannot bypass RLS.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { databaseUrls, llmProxySocket, loadConfig } from '@cloudcraft/config';
import { configureGitAddresses } from '@cloudcraft/kernel-git';
import { runAiPool } from './ai/pool.ts';
import { sessionStreams } from './ai/models.ts';
import { aiReviewer } from './ai/reviewer.ts';
import { relayFrom } from './service/runner-relay.ts';
import { aiToolSet, shownTools } from './ai/tool-set.ts';
import type { Vault } from './service/vault.ts';
import { startAiWorker } from './ai/worker.ts';
import { buildApp } from './app.ts';
import { buildSandboxApp } from './app-sandbox.ts';
import { createDb } from './db/client.ts';
import { notifications } from './realtime/notifications.ts';
import { initInstanceAdmin } from './service/account-service.ts';
import { addressAllowed, configureOutbound } from './service/outbound.ts';
import { modelProxy } from './service/model-proxy.ts';
import { kernelConnectors } from './service/plugins.ts';
import { localVault } from './service/vault.ts';
import { serveVault, vaultClient } from './service/vault-socket.ts';
import {
  accountSettings,
  aiWorkerSettings,
  computerSettings,
  routineSettings,
  waitSettings,
  appSandboxHosts,
  appSandboxSettings,
  joiningSettings,
  oplogSettings,
  opsSettings,
  pluginSettings,
  pushSettings,
  learningLimits,
  offerLimits,
  learningSettings,
  secondReviewSettings,
  moduleSettings,
  sourceSettings,
  codeLookSettings,
  findCodeSettings,
  logLookupSettings,
  sameSettings,
  triageSettings,
} from './service/settings.ts';
import { startSysLoop } from './sys.ts';
import { dockerProvider } from '@cloudcraft/docker-sandbox';
import { k8sProvider } from './service/k8s-provider.ts';
import { configureLearning } from './service/learning-service.ts';
import { configureRoundLessons } from './service/lesson-service.ts';
import { configureSkills } from './service/skill-service.ts';
import { startEgressProxy } from './service/egress-proxy.ts';
import { egressCa } from './service/egress-tls.ts';
import { startEnvController } from './service/env-controller.ts';
import { configureOffers } from './service/offer-service.ts';
import { runnerProvider } from './service/runner-provider.ts';
import { sameGate } from './service/same-judge.ts';

const role = process.argv[2] ?? 'all';
const c = loadConfig();
// the pool only looks after its processes; they open what they need
if (role === 'ai') await runAiPool(c.CC_AI_WORKERS);
const db = createDb(
  databaseUrls(c).app,
  role === 'ai-worker' ? { max: c.CC_AI_SLOTS + c.CC_AI_WORK_SLOTS + 5 } : {},
);

// before anything calls a plugin's service, the integrations service's catalog included
configureOutbound({
  privateOk: c.CC_DEPLOY_MODE === 'self_hosted',
  allow: c.CC_PLUGIN_PRIVATE_ALLOW.split(','),
});
// the generic Git address is judged the same way (06 §12.7 第 9 条)
configureGitAddresses(addressAllowed);
// how much of what the team wrote down a round carries, wherever the round is started (06 §16.20)
configureRoundLessons(c.CC_AI_ROUND_LESSON_TOKENS);
configureLearning(learningLimits(c));
configureOffers(offerLimits(c));
configureSkills({ catalogMax: c.CC_AI_SKILL_CATALOG_MAX, staleDays: c.CC_LEARNING_STALE_DAYS });
// the master key is read only where keys are used: never in an AI worker (06 §16.2 D9)
const sources = role === 'ai-worker' ? null : await sourceSettings(c);
const vaultSocket = path.join(c.CC_DATA_DIR, 'run', 'vault.sock');
if (role === 'vault') await serveVault(vaultSocket, localVault(db, sources!, pluginSettings(c)));
/** 会话用的整套工具；cc-app 也建一份，只给「给 AI 的说明」那一页读说明 */
const toolSet = (vault: Vault) => {
  const evidenceDir = path.join(c.CC_DATA_DIR, 'evidence');
  const proxy = modelProxy(llmProxySocket(c));
  const leaseSettings = aiWorkerSettings(c);
  const find = findCodeSettings(c);
  const connectors = sources?.connectors ?? kernelConnectors();
  return aiToolSet({
    work: {
      db,
      vault,
      connectors,
      plugins: pluginSettings(c),
      evidenceDir,
      proxy,
      attention: routineSettings(c).attention,
      waits: waitSettings(c),
      modules: moduleSettings(c),
      joining: joiningSettings(c),
      oplog: oplogSettings(c),
      askMax: c.CC_AI_TASK_ASK_MAX,
      retry: { times: c.CC_AI_ACTION_RETRIES, waitMs: c.CC_AI_ACTION_RETRY_MS },
      find,
    },
    layout: { timeoutMs: c.CC_LAYOUT_QUERY_TIMEOUT_MS, viewTimeoutMs: c.CC_LAYOUT_VIEW_TIMEOUT_MS },
    taskRecallMax: c.CC_AI_TASK_RECALL_MAX,
    logs: logLookupSettings(c),
    computer: computerSettings(c).tools,
    vault,
    codeLook: codeLookSettings(c),
    findCode: { db, vault, evidenceDir, proxy, find, leaseSettings, connectors },
    triage: { db, triage: triageSettings(c), leaseSettings, connectors },
  });
};
if (role === 'app' || role === 'all') {
  // empty self-hosted instance: the first admin from CC_INIT_ADMIN_* (06 §10.1)
  await initInstanceAdmin(db, {
    email: c.CC_INIT_ADMIN_EMAIL,
    password: c.CC_INIT_ADMIN_PASSWORD,
    workspaceName: c.CC_INIT_WORKSPACE_NAME,
  });
  const app = buildApp({
    db,
    logger: true,
    trustProxy: c.CC_TRUST_PROXY,
    runner: {
      leaseSeconds: c.CC_RUNNER_LEASE_SECONDS,
      pollMs: c.CC_RUNNER_POLL_MS,
      keyDays: c.CC_RUNNER_KEY_DAYS,
    },
    accounts: accountSettings(c),
    sources: sources!,
    egress: computerSettings(c).egress,
    layouts: {
      timeoutMs: c.CC_LAYOUT_QUERY_TIMEOUT_MS,
      viewTimeoutMs: c.CC_LAYOUT_VIEW_TIMEOUT_MS,
      maxTickets: c.CC_LAYOUT_PREVIEW_MAX_TICKETS,
    },
    oplog: oplogSettings(c),
    ops: opsSettings(c),
    modelProxy: modelProxy(llmProxySocket(c)),
    aiTools: shownTools(toolSet(vaultClient(vaultSocket))),
    same: sameSettings(c),
    plugins: pluginSettings(c),
    apps: appSandboxSettings(c),
    evidenceDir: path.join(c.CC_DATA_DIR, 'evidence'),
    artifactDir: path.join(c.CC_DATA_DIR, 'artifacts'),
    gitProxy: {
      cacheDir: path.join(c.CC_DATA_DIR, 'git-proxy'),
      pushLimit: c.CC_GIT_PUSH_LIMIT_MB * 1024 * 1024,
    },
    adminWebDir: c.CC_ADMIN_WEB_DIR ?? fileURLToPath(new URL('../../web/dist', import.meta.url)),
    desktopWebDir:
      c.CC_DESKTOP_WEB_DIR ?? fileURLToPath(new URL('../../desktop/dist', import.meta.url)),
    desktopUpdatesDir: c.CC_DESKTOP_UPDATES_DIR ?? path.join(c.CC_DATA_DIR, 'desktop-updates'),
    runnerBundleDir: c.CC_RUNNER_BUNDLE_DIR ?? path.join(c.CC_DATA_DIR, 'runner-bundles'),
    routines: routineSettings(c),
    mobileHostFile: fileURLToPath(
      new URL('../../../packages/workbench-ui/dist/app-host-mobile.html', import.meta.url),
    ),
  });
  await app.listen({ host: c.CC_APP_HOST, port: c.CC_APP_PORT });
  // plugin interfaces render on an origin of their own (06 §12.2 「两种渲染」)
  await buildSandboxApp({
    hosts: appSandboxHosts(c),
    url: appSandboxSettings(c).url,
    logger: true,
  }).listen({
    host: c.CC_APP_HOST,
    port: c.CC_APP_SANDBOX_PORT,
  });
}
if (role === 'sys' || role === 'all')
  startSysLoop(db, {
    reapIntervalMs: c.CC_SYS_REAP_INTERVAL_MS,
    stepIntervalMs: c.CC_SYS_STEP_INTERVAL_MS,
    sources: sources!,
    // the check runner judges deliveries as its own database account (06 §16.12)
    checker: createDb(databaseUrls(c).checker, { max: 2 }),
    second: secondReviewSettings(c),
    learning: learningSettings(c),
    ops: opsSettings(c),
    plugins: pluginSettings(c),
    push: pushSettings(c),
    evidence: {
      dir: path.join(c.CC_DATA_DIR, 'evidence'),
      traceDays: c.CC_TRACE_KEEP_DAYS,
      draftDays: c.CC_LAYOUT_DRAFT_KEEP_DAYS,
      lookupDays: c.CC_OPLOG_KEEP_DAYS,
      undoDays: c.CC_RECYCLE_KEEP_DAYS,
    },
    domains: {
      dnsServers: accountSettings(c).dnsServers,
      everyHours: c.CC_DOMAIN_RECHECK_HOURS,
    },
    routines: routineSettings(c),
    triage: triageSettings(c),
    find: findCodeSettings(c),
    reports: {
      everyMs: c.CC_AI_REPORT_SCAN_SECONDS * 1000,
      keepDays: c.CC_AI_REPORT_KEEP_DAYS,
    },
    merges: {
      saveMs: c.CC_AI_MERGE_SAVE_MINUTES * 60_000,
      // 有主密钥的进程，直接用自己的
      vault: localVault(db, sources!, pluginSettings(c)),
    },
    models: {
      proxy: modelProxy(llmProxySocket(c)),
      everyMs: c.CC_AI_MODEL_CHECK_SECONDS * 1000,
    },
    sameGate: () => sameGate(sameSettings(c), modelProxy(llmProxySocket(c))),
    onError: (e) => console.error('cc-sys', e),
  });
// the only process that drives the provider: its socket is root on the host (06 §16.14)
const computers = computerSettings(c);
// the egress proxy sits with the controller: the only place the secrets of AI computers are opened. Server
// computers reach it through their relay, the sandbox on a member's own computer through the gateway (AC5-4c)
const ca = role === 'sys' || role === 'all' ? await egressCa(sources!.masterKey) : null;
if (ca) {
  await startEgressProxy({
    db,
    masterKey: sources!.masterKey,
    ca,
    settings: computers.egress,
    onError: (e) => console.error('cc-sys egress', e),
  });
  // cc-sys 经 cc-app 持有的执行器隧道给团队执行器发 env.* 指令（AC8c）
  relayFrom(db);
  // 即使服务端本身不开服务端电脑（CC_COMPUTER_PROVIDER=none），环境控制器也要起，负责团队执行器上的电脑（AC8c）
  startEnvController({
    db,
    provider: computers.provider
      ? computers.provider.kind === 'docker'
        ? dockerProvider(computers.provider.docker)
        : k8sProvider(computers.provider.k8s)
      : null,
    runners: runnerProvider(),
    masterKey: sources!.masterKey,
    ca,
    settings: computers.controller,
    onError: (e) => console.error('cc-sys computers', e),
  });
}
if (role === 'ai-worker' || role === 'all') {
  const proxy = modelProxy(llmProxySocket(c));
  const settings = aiWorkerSettings(c);
  // commands to computers go to the cc-app holding the computer's connection (runner-relay)
  relayFrom(db);
  const vault =
    role === 'all' ? localVault(db, sources!, pluginSettings(c)) : vaultClient(vaultSocket);
  const worker = await startAiWorker({
    db,
    settings,
    notifications: notifications(db),
    tools: toolSet(vault),
    reviewer: aiReviewer(proxy),
    streams: (lease, turnOf) => sessionStreams(db, lease, proxy, settings, turnOf),
    onError: (e, session) => console.error('cc-ai', session, e),
  });
  // a release drains: the step under way is finished, then the session goes back for another process. In
  // development the whole server restarts on every save, so there it only hands the sessions back.
  const stop = () =>
    void worker.stop(role === 'all' ? 1_000 : undefined).finally(() => process.exit(0));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, stop);
  // the pool is gone without having said so
  process.once('disconnect', stop);
}
