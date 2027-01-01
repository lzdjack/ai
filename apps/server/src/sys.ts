import { purgeLayoutDrafts } from './repo/layout-repo.ts';
import { purgeLogLookups } from './repo/log-repo.ts';
import { purgeActionUndos } from './repo/own-repo.ts';
// cc-sys background loop (docs/06 §1.2, §2.12). E1: lease_reaper on a timer; P2: the change-stream
// relay (numbers committed changes per workspace, then NOTIFYs cc_change for the WebSocket hubs);
// P4: round deliveries (fact check against the code platform, then the delivery card); P6: the
// delivery segment's cc-sys steps (open MRs, notify) and interrupted release steps; P7: ticket collection;
// Q1: the ops watch (health numbers past their thresholds go to workspace admins); P10c: the summary
// of notices held back by someone's quiet hours, when they end; M1a: the daily 待原平台确认 digest;
// M2v-5: external plugin markets read again once a day; M3o: verified mail domains checked again.
// AC7a: AI routines fired on time and their runs watched until they end.
// M2b: events handed to the plugins subscribed to them, on their own so a plugin holds nothing up;
// M2b-3: the plugin steps of flows, and plugin calls whose process went down, in the same pool.
// Dispatch, collection and the other system tasks join this loop with their own steps.
import os from 'node:os';
import type { Db } from './db/client.ts';
import { reapExpiredLeases } from './orchestrator/effects.ts';
import { assignStreamSeq, assignUserSeq } from './repo/account-repo.ts';
import type { SourceSettings } from './service/source-service.ts';
import { runDeliveryNodes } from './service/delivery-service.ts';
import { ensureDomainRechecks, runDomainRechecks } from './service/domain-service.ts';
import { purgeExpiredEvidence } from './service/evidence-service.ts';
import { runAttaching } from './service/find-code-attach.ts';
import { runFindCode, type FindCodeSettings } from './service/find-code-service.ts';
import { runLearning, type LearningSettings } from './service/learning-service.ts';
import { runCollections } from './service/intake-service.ts';
import { runInfoRequests } from './service/info-request-service.ts';
import { ensureOpsWatch, runOpsWatch, type OpsSettings } from './service/ops-service.ts';
import { startAiNodes } from './service/ai-node-service.ts';
import { startPluginSteps } from './service/plugin-call-service.ts';
import { startOutboxDeliveries, type PluginSettings } from './service/plugin-event-service.ts';
import { runReports, type ReportSettings } from './service/opened-item-service.ts';
import { runMerges, type MergeSettings } from './service/merge-service.ts';
import { runNotifyDigests } from './service/notify-service.ts';
import { runRoutines, type RoutineSettings } from './service/ai-routine-service.ts';
import {
  DEFAULT_TRIAGE_SETTINGS,
  runTriage,
  type TriageSettings,
} from './service/triage-service.ts';
import { aiWaker } from './ai/wake.ts';
import { runPhonePushes } from './service/device-service.ts';
import { pushChannels, type PushSettings } from './service/push-channels.ts';
import { startCodeFetches } from './service/code-search-service.ts';
import { runMarketSyncs } from './service/plugin-market-service.ts';
import { syncPresetMarket } from './service/preset-market-service.ts';
import { ensureDigests, runDigests } from './service/platform-digest-service.ts';
import { deliveryStepInterrupted } from './service/release-step-service.ts';
import { runSecondReviews, type SecondReviewSettings } from './service/second-review-service.ts';
import { deliverRounds, roundStepFinished } from './service/ticket-service.ts';
import { runModelChecks, type ModelHealthSettings } from './service/model-health-service.ts';
import { relayFrom } from './service/runner-relay.ts';
import type { SameGate } from './service/same-judge.ts';

/** how many repositories are fetched at once */
const CODE_FETCHES = 4;

export interface SysLoop {
  stop(): Promise<void>;
}

export function startSysLoop(
  db: Db,
  o: {
    reapIntervalMs: number;
    streamIntervalMs?: number;
    /** how often cc-sys looks for flow steps, delivery checks, second reviews and plugin steps to do */
    stepIntervalMs?: number;
    /** how often cc-sys looks for due collections (each connector has its own period) */
    collectIntervalMs?: number;
    /** needed to check deliveries against the code platforms (round_deliver) */
    sources?: SourceSettings;
    /**
     * the check runner's own connection (cc_checker): it alone writes evidence and verdicts (06 §16.12);
     * the loop closes it when it stops
     */
    checker?: Db;
    /** another model's look at deliveries (06 §5.7 item 6); without it none is asked for */
    second?: SecondReviewSettings;
    /** 从打回里学着写一句（06 §16.20.1 第 26 条）；没有就不学 */
    learning?: LearningSettings;
    /** health numbers and their alerts (06 §13.5); without it nothing is watched */
    ops?: OpsSettings;
    /** how often cc-sys looks for due ops watch items (each workspace has its own period) */
    opsIntervalMs?: number;
    /** how often cc-sys looks for quiet hours that ended (their held notices' summary) and due digests */
    digestIntervalMs?: number;
    /** where phone pushes go (06 §3.7); without it queued pushes are dropped */
    push?: PushSettings;
    /** how often cc-sys sends queued phone pushes */
    pushIntervalMs?: number;
    /** where evidence files are and how long failure traces stay (06 §2.10); without it none expire */
    evidence?: {
      dir: string;
      traceDays: number;
      draftDays?: number;
      lookupDays?: number;
      undoDays?: number;
    };
    /** how often cc-sys looks for external markets due for their read (each has its own day) */
    marketIntervalMs?: number;
    /** how often cc-sys looks for copies of repositories' code due to be fetched (06 §16.20.1 第 34 条) */
    codeIntervalMs?: number;
    /** hands events to plugins (06 §12.3); without it none are delivered */
    plugins?: PluginSettings;
    /** verified mail domains checked again (M3o); without it none are */
    domains?: { dnsServers?: string[]; everyHours: number };
    /** how often cc-sys looks for workspaces due for that check */
    domainIntervalMs?: number;
    /** AI routines and proactive checks (06 §16.2 D13): fired on time, their results watched; without it none run */
    routines?: RoutineSettings;
    /** how often cc-sys looks for routines due and runs that ended */
    routineIntervalMs?: number;
    /** 团队同事收单分诊（06 §16.18.5、§16.18.10）：认领 ai_triage / triage_watch / triage_wait_timeout */
    triage?: TriageSettings;
    /** 自己找代码（06 §16.20.1 第 33 条）：认领 find_code / find_code_watch */
    find?: FindCodeSettings;
    /** 没有回答的模型隔一会儿试一次（10 §13.5）；没有就不试 */
    models?: ModelHealthSettings;
    /** 从对话里开的事到哪了，回那段对话说（10 §17.13）；没有就不看 */
    reports?: ReportSettings & { everyMs: number };
    /** 两件合成一件做，先保住停掉那件的代码（10 §17.13 第 30 条）；没有就不做 */
    merges?: MergeSettings;
    /** 收来的先看有没有人提过（06 §16.22 第 35 条）；没有就直接建单 */
    sameGate?: () => Promise<SameGate>;
    /** how often cc-sys looks for triage work items */
    triageIntervalMs?: number;
    onError?: (e: unknown) => void;
  },
): SysLoop {
  const owner = `cc-sys:${os.hostname()}:${process.pid}`;
  const stepIntervalMs = o.stepIntervalMs ?? 500;
  // plugin steps and events may call services on executors, whose tunnels cc-app holds (M3t)
  const unrelay = relayFrom(db);
  let running: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    running = running.then(() =>
      reapExpiredLeases(db, {
        owner,
        onInterrupted: deliveryStepInterrupted,
        onStepLost: (tx, ctx, flowId, nodeRunId, retries) =>
          roundStepFinished(tx, ctx, flowId, nodeRunId, 'failed', { retries }),
      }).catch((e: unknown) => o.onError?.(e)),
    );
  }, o.reapIntervalMs);
  // deliveries waiting for their fact check (06 §5.7): often, they are what a reviewer waits for
  let delivering: Promise<unknown> = Promise.resolve();
  if (o.sources && !o.checker)
    throw new Error('deliveries are judged by the check runner: pass checker');
  const deliver = o.sources
    ? setInterval(() => {
        delivering = delivering.then(async () => {
          await deliverRounds(db, o.checker!, o.sources!, owner, o.second, o.evidence?.dir).catch(
            (e: unknown) => o.onError?.(e),
          );
          // delivery segment steps cc-sys runs: opening MRs, notifications (06 §3.3)
          await runDeliveryNodes(db, o.sources!, owner).catch((e: unknown) => o.onError?.(e));
        });
      }, stepIntervalMs)
    : null;
  // a round's AI steps (06 §16.2 D6): open the task that does one, or stop it; quick, a few at a time
  let noding: Promise<unknown> = Promise.resolve();
  const node = setInterval(() => {
    noding = noding.then(async () => {
      try {
        await Promise.all(
          (await startAiNodes(db, owner, 8)).map((p) => p.catch((e: unknown) => o.onError?.(e))),
        );
      } catch (e) {
        o.onError?.(e);
      }
    });
  }, stepIntervalMs);
  // the second look at deliveries (06 §5.7 item 6): slow, so nothing above waits for it
  let looking: Promise<unknown> = Promise.resolve();
  const look = o.second
    ? setInterval(() => {
        looking = looking.then(() =>
          runSecondReviews(db, o.second!, owner).catch((e: unknown) => o.onError?.(e)),
        );
      }, stepIntervalMs)
    : null;
  // 从打回里学（06 §16.20.1 第 26 条）：要等模型，自己一条线
  let studying: Promise<unknown> = Promise.resolve();
  const study = o.learning
    ? setInterval(() => {
        studying = studying.then(() =>
          runLearning(db, o.learning!, owner).catch((e: unknown) => o.onError?.(e)),
        );
      }, stepIntervalMs)
    : null;
  // ticket collection (06 §4.1): each connector's pull is a work item that queues its next one
  let collecting: Promise<unknown> = Promise.resolve();
  const collect = o.sources
    ? setInterval(() => {
        collecting = collecting.then(() =>
          runCollections(db, o.sources!, owner, o.sameGate).catch((e: unknown) => o.onError?.(e)),
        );
      }, o.collectIntervalMs ?? 5000)
    : null;
  // ops watch (06 §13.5): every workspace has one watch item; a new workspace gets one within a minute
  let watching: Promise<unknown> = Promise.resolve();
  const watch = o.ops
    ? setInterval(() => {
        watching = watching.then(async () => {
          try {
            await ensureOpsWatch(db);
            await runOpsWatch(db, o.ops!, owner);
          } catch (e) {
            o.onError?.(e);
          }
        });
      }, o.opsIntervalMs ?? 60_000)
    : null;
  // notices held back by do-not-disturb (06 §3.7 D10): one summary when the quiet hours end
  let digesting: Promise<unknown> = Promise.resolve();
  const digest = setInterval(() => {
    digesting = digesting.then(async () => {
      await runNotifyDigests(db, owner).catch((e: unknown) => o.onError?.(e));
      // 待原平台确认, once a day at each person's hour (05 step 13)
      try {
        await ensureDigests(db);
        await runDigests(db, owner);
      } catch (e) {
        o.onError?.(e);
      }
    });
  }, o.digestIntervalMs ?? 30_000);
  // phone pushes queued by notify() (06 §3.7 D10, M3e): sent outside any transaction
  const channels = pushChannels(o.push ?? { apnsTopic: '', timeoutMs: 10_000 });
  let pushing: Promise<unknown> = Promise.resolve();
  const push = setInterval(() => {
    pushing = pushing.then(() =>
      runPhonePushes(db, owner, channels).catch((e: unknown) => o.onError?.(e)),
    );
  }, o.pushIntervalMs ?? 2_000);
  // evidence past its keeping time (06 §2.10): every 15 minutes, so each project's purge hour is
  // seen a few times even when the clock of this loop drifts
  let purging: Promise<unknown> = Promise.resolve();
  const { evidence } = o;
  const purge = evidence
    ? setInterval(() => {
        purging = purging.then(() =>
          Promise.all([
            purgeExpiredEvidence(db, evidence.dir, evidence),
            purgeLayoutDrafts(db, evidence.draftDays ?? 30),
            purgeLogLookups(db, evidence.lookupDays ?? 180),
            purgeActionUndos(db, evidence.undoDays ?? 30),
          ]).catch((e: unknown) => o.onError?.(e)),
        );
      }, 15 * 60_000)
    : null;
  // external plugin markets (06 §12.6 第 2 条): each market's read queues its next one a day later
  let syncing: Promise<unknown> = Promise.resolve();
  const sync = o.sources
    ? setInterval(() => {
        syncing = syncing.then(() =>
          runMarketSyncs(db, o.sources!, owner).catch((e: unknown) => o.onError?.(e)),
        );
      }, o.marketIntervalMs ?? 60_000)
    : null;
  // the copies of repositories' code that are searched (06 §16.20.1 第 34 条): several at a time, a large
  // repository holds up none of the others
  const copying = new Set<Promise<void>>();
  let claiming: Promise<unknown> = Promise.resolve();
  const copy = o.sources?.codeSearch
    ? setInterval(() => {
        claiming = claiming.then(async () => {
          try {
            const free = CODE_FETCHES - copying.size;
            for (const p of await startCodeFetches(db, o.sources!, owner, free)) {
              const run: Promise<void> = p
                .catch((e: unknown) => o.onError?.(e))
                .finally(() => copying.delete(run));
              copying.add(run);
            }
          } catch (e) {
            o.onError?.(e);
          }
        });
      }, o.codeIntervalMs ?? 1_000)
    : null;
  // verified mail domains (M3o): each workspace's check queues its next one CC_DOMAIN_RECHECK_HOURS later
  let rechecking: Promise<unknown> = Promise.resolve();
  const { domains } = o;
  const recheck = domains
    ? setInterval(() => {
        rechecking = rechecking.then(async () => {
          try {
            await ensureDomainRechecks(db);
            await runDomainRechecks(db, domains, owner);
          } catch (e) {
            o.onError?.(e);
          }
        });
      }, o.domainIntervalMs ?? 60_000)
    : null;
  // AI routines (06 §16.2 D13): due ones write to their session; ended runs are noted and told
  let routining: Promise<unknown> = Promise.resolve();
  const { routines } = o;
  const routine = routines
    ? setInterval(() => {
        routining = routining.then(() =>
          runRoutines(db, routines, owner).catch((e: unknown) => o.onError?.(e)),
        );
      }, o.routineIntervalMs ?? 2_000)
    : null;
  // 团队同事收单分诊（06 §16.18.5、§16.18.10）：每小时上限、等待超时与分诊结束放行
  let triaging: Promise<unknown> = Promise.resolve();
  const triageWaker = aiWaker(db);
  const triageCfg = o.triage ?? DEFAULT_TRIAGE_SETTINGS;
  const triage = setInterval(() => {
    triaging = triaging.then(async () => {
      await runTriage(db, triageCfg, owner, triageWaker).catch((e: unknown) => o.onError?.(e));
      await runFindCode(db, o.find, owner, triageWaker).catch((e: unknown) => o.onError?.(e));
      if (o.sources)
        await runInfoRequests(db, o.sources, owner).catch((e: unknown) => o.onError?.(e));
    });
  }, o.triageIntervalMs ?? 2_000);
  // 没有回答的模型（10 §13.5）：要等模型，自己一条线
  let trying: Promise<unknown> = Promise.resolve();
  const { models } = o;
  const health = models
    ? setInterval(() => {
        trying = trying.then(() =>
          runModelChecks(db, models, owner).catch((e: unknown) => o.onError?.(e)),
        );
      }, o.triageIntervalMs ?? 2_000)
    : null;
  // 找到的代码还没接进来的（06 §16.20.1 第 40 条）：要等代码平台，自己一条线，不耽误上面的
  let connecting: Promise<unknown> = Promise.resolve();
  const connect = o.sources
    ? setInterval(() => {
        connecting = connecting.then(() =>
          runAttaching(db, o.sources!, owner, o.onError).catch((e: unknown) => o.onError?.(e)),
        );
      }, o.triageIntervalMs ?? 2_000)
    : null;
  // 从对话里开的事到哪了（10 §17.13）：任务、单子、发布的代码里都不另外通知，只有这一处看
  let reporting: Promise<unknown> = Promise.resolve();
  const { reports } = o;
  const report = reports
    ? setInterval(() => {
        reporting = reporting.then(() =>
          runReports(db, reports, triageWaker, o.onError).catch((e: unknown) => o.onError?.(e)),
        );
      }, reports.everyMs)
    : null;
  // 两件合成一件做（10 §17.13 第 30 条）：要等电脑，自己一条线
  let merging: Promise<unknown> = Promise.resolve();
  const { merges } = o;
  const merge = merges
    ? setInterval(() => {
        merging = merging.then(() =>
          runMerges(db, merges, owner, o.onError).catch((e: unknown) => o.onError?.(e)),
        );
      }, stepIntervalMs)
    : null;
  // the deployment's market (06 §12.5): after start, then every CC_MARKET_SYNC_HOURS; unreachable,
  // again a minute later — the core runs meanwhile, only its plugins are missing
  let presetting: Promise<unknown> = Promise.resolve();
  let preset: NodeJS.Timeout | null = null;
  let stopped = false;
  const readPreset = () => {
    presetting = (async () => {
      let wait = 60_000;
      try {
        const r = await syncPresetMarket(db, o.sources!);
        if (r.problems.length)
          o.onError?.(new Error(`preset market: ${JSON.stringify(r.problems)}`));
        if (r.read) wait = (o.sources!.marketSyncHours ?? 24) * 3_600_000;
      } catch (e) {
        o.onError?.(e);
      }
      if (!stopped) preset = setTimeout(readPreset, wait);
    })();
  };
  if (o.sources?.presetMarket) readPreset();
  // plugin events: several at a time, none waited for by the loops above
  const handling = new Set<Promise<void>>();
  let handing: Promise<unknown> = Promise.resolve();
  const { plugins, sources } = o;
  const hand =
    plugins && sources
      ? setInterval(() => {
          handing = handing.then(async () => {
            try {
              const free = plugins.concurrency - handling.size;
              const steps = await startPluginSteps(db, sources, plugins, owner, free);
              const events = await startOutboxDeliveries(
                db,
                sources,
                plugins,
                owner,
                free - steps.length,
              );
              for (const p of [...steps, ...events]) {
                const run: Promise<void> = p
                  .catch((e: unknown) => o.onError?.(e))
                  .finally(() => handling.delete(run));
                handling.add(run);
              }
            } catch (e) {
              o.onError?.(e);
            }
          });
        }, stepIntervalMs)
      : null;
  let relaying: Promise<unknown> = Promise.resolve();
  const relay = setInterval(() => {
    relaying = relaying.then(async () => {
      try {
        for (const ws of await assignStreamSeq(db.orm))
          await db.pool.query('select pg_notify($1, $2)', ['cc_change', ws]);
        for (const u of await assignUserSeq(db.orm))
          await db.pool.query('select pg_notify($1, $2)', [
            'cc_user_change',
            `${u.workspace_id}:${u.user_id}`,
          ]);
      } catch (e) {
        o.onError?.(e);
      }
    });
  }, o.streamIntervalMs ?? 200);
  return {
    async stop() {
      await unrelay();
      clearInterval(timer);
      clearInterval(relay);
      if (deliver) clearInterval(deliver);
      clearInterval(node);
      if (look) clearInterval(look);
      if (study) clearInterval(study);
      if (collect) clearInterval(collect);
      if (watch) clearInterval(watch);
      clearInterval(digest);
      clearInterval(push);
      if (hand) clearInterval(hand);
      if (purge) clearInterval(purge);
      if (recheck) clearInterval(recheck);
      if (sync) clearInterval(sync);
      if (copy) clearInterval(copy);
      if (routine) clearInterval(routine);
      clearInterval(triage);
      if (connect) clearInterval(connect);
      if (health) clearInterval(health);
      if (report) clearInterval(report);
      if (merge) clearInterval(merge);
      stopped = true;
      if (preset) clearTimeout(preset);
      await presetting;
      await purging;
      await syncing;
      await claiming;
      await Promise.all(copying);
      await rechecking;
      await routining;
      await triaging;
      await connecting;
      await trying;
      await reporting;
      await merging;
      await handing;
      await Promise.all(handling);
      await running;
      await digesting;
      await pushing;
      await watching;
      await collecting;
      await relaying;
      await delivering;
      await noding;
      await looking;
      await studying;
      await o.checker?.close();
    },
  };
}
