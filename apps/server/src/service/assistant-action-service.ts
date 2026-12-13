// Confirm cards (docs/06 §2.8 assistant_actions, §11.3): a write the model of the global assistant or of
// a ticket's AI asked for waits here until its person confirms it.
//   made:      one card per answer; what the ticket looked like is kept per item (digest) and over the
//              whole card (state_digest); the token is derived on the server, only its hash is stored,
//              and the model never sees it
//   confirmed: in one transaction — the card and its tickets locked, the state read again and compared,
//              every item run in its own savepoint by the service a person's click runs. So pressing
//              twice runs it once, a changed ticket is refused, and what failed can be tried again with
//              a new token for the items left
//   a plugin:  its tool runs outside the transaction, which only makes the work item it runs under; cut
//              off with the service, the call is handed over again like a button's (plugin-call-service)
import crypto from 'node:crypto';
import {
  ASSISTANT_ACTION_STATUSES,
  type AssistantActionItem,
  type AssistantActionStatus,
  type AssistantActionType,
  type AssistantActionView,
  type AssistantPluginCall,
  type BotInstructWay,
  type ResolveAssistantActionRequest,
} from '@cloudcraft/core-protocol';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { ActorCtx, Db, Tx } from '../db/client.ts';
import {
  assistantActions,
  botQuestions,
  flowInstances,
  projects,
  rounds,
  ticketAssignees,
  tickets,
  workItems,
  type StoredActionItem,
  type StoredPluginCall,
} from '../db/schema/index.ts';
import { recordEvent } from '../db/write.ts';
import { ApiFailure } from './errors.ts';
import { inWorkspace } from './iam-service.ts';
import { tr } from './i18n.ts';
import { moduleRows } from './module-keys.ts';
import {
  needPlugins,
  prepareAssistantCall,
  runCall,
  textOf,
  type Prepared,
} from './plugin-call-service.ts';
import type { PluginSettings } from './plugin-event-service.ts';
import type { ConnectorSources } from './workspace-connectors.ts';
import type { SourceSettings } from './source-service.ts';
import { addSupplement } from './supplement-service.ts';
import { retryIn, reviewIn, ticketNo } from './ticket-service.ts';

/** 06 §11.3: a card holds 20 items at most and can be confirmed for 15 minutes. */
export const ACTION_ITEMS = 20;
const ACTION_TTL_MS = 15 * 60_000;
/** what a plugin said, as kept on its card */
const OUTPUT_CHARS = 4_000;

/** The ticket changed after the card was made: this item cannot be confirmed any more. */
const CHANGED = 'assistant_action.changed';

type Action = typeof assistantActions.$inferSelect;
type Ticket = typeof tickets.$inferSelect;
type Round = typeof rounds.$inferSelect;

const sha = (v: unknown) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const tokenOf = (secret: string, id: string, rev: number) =>
  crypto.createHmac('sha256', secret).update(`assistant_action:${id}:${rev}`).digest('base64url');
const hashOf = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
const expiry = () => new Date(Date.now() + ACTION_TTL_MS);

/** What people call a ticket: its number on the platform it was collected from, else ours. */
export const ticketName = (t: { seqNo: number | null; externalKey: string | null }) =>
  t.externalKey ?? ticketNo(t.seqNo);

/** One writer at a time per person: two answers never make two cards for the same ticket. */
export const lockAssistant = (tx: Tx, ws: string, userId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('cc:assistant'), hashtext(${`${ws}:${userId}`}))`,
  );

/** What a card's tickets look like now; a ticket the caller cannot see (any more) is missing. */
async function statesOf(tx: Tx, ids: string[], lock = false) {
  if (!ids.length) return new Map<string, { r: Round | null; digest: string }>();
  if (lock)
    await tx
      .select({ id: tickets.id })
      .from(tickets)
      .where(inArray(tickets.id, ids))
      .orderBy(tickets.id)
      .for('update');
  const rows = await tx
    .select({ t: tickets, r: rounds })
    .from(tickets)
    .leftJoin(
      rounds,
      and(eq(rounds.ticketId, tickets.id), eq(rounds.roundNo, tickets.currentRound)),
    )
    .where(and(inArray(tickets.id, ids), isNull(tickets.deletedAt)));
  return new Map(
    rows.map(({ t, r }) => [
      t.id,
      {
        r,
        digest: sha([
          t.rev,
          t.status,
          t.currentRound,
          r?.status ?? null,
          r?.deliveryDigest ?? null,
          r?.reviewRev ?? null,
        ]),
      },
    ]),
  );
}

/**
 * What a card's items look like now, by item. A plugin's tool is also about the plugin: switched off or
 * upgraded, the card is not for what would run.
 */
async function digestsOf(tx: Tx, items: StoredActionItem[], lock = false) {
  const about = (i: StoredActionItem) => (i.plugin ? i.plugin.ticket_id : i.target_id);
  const states = await statesOf(tx, [...new Set(items.flatMap((i) => about(i) ?? []))], lock);
  const calls = items.filter((i) => i.plugin);
  const modules = new Map(
    (calls.length ? await moduleRows(tx) : []).map((m) => [m.moduleId, m] as const),
  );
  const seen = calls.length
    ? new Set(
        (
          await tx
            .select({ id: projects.id })
            .from(projects)
            .where(
              and(
                inArray(
                  projects.id,
                  calls.map((i) => i.plugin!.project_id),
                ),
                isNull(projects.deletedAt),
              ),
            )
        ).map((p) => p.id),
      )
    : new Set<string>();
  return new Map(
    items.flatMap((i): [string, string][] => {
      const ticket = about(i) ? states.get(about(i)!)?.digest : null;
      if (ticket === undefined) return [];
      if (!i.plugin) return [[i.target_id, ticket!]];
      const m = modules.get(i.plugin.module_id);
      return seen.has(i.plugin.project_id)
        ? [[i.target_id, sha([m?.status ?? null, m?.manifestSha256 ?? null, ticket])]]
        : [];
    }),
  );
}

/** The request a stored call makes. */
export const callTarget = (p: StoredPluginCall) => ({
  ...(p.ticket_id ? { ticket_id: p.ticket_id } : { project_id: p.project_id }),
  arguments: JSON.parse(p.arguments) as Record<string, unknown>,
});

/** The card's fingerprint: whose it is, what it does, to what, and how that looked. */
const fingerprint = (
  a: { actorUserId: string; actionType: string },
  items: StoredActionItem[],
): string =>
  sha([
    a.actorUserId,
    a.actionType,
    items
      .filter((i) => i.included)
      .map((i) => [
        i.target_id,
        i.digest,
        i.round_no ?? null,
        i.delivery_digest ?? null,
        i.review_rev ?? null,
        i.comment ?? null,
        ...(i.how ? [i.how] : []),
        ...(i.plugin
          ? [i.plugin.module_id, i.plugin.tool, i.plugin.project_id, i.plugin.arguments]
          : []),
      ]),
  ]);

/** Still to run when the card is confirmed. */
const open = (i: StoredActionItem) =>
  // a plugin's call that was started is never started again: what it did by then nobody knows
  i.included &&
  !i.call_id &&
  (i.result === 'pending' || (i.result === 'failed' && i.error !== CHANGED));

export interface DraftAction {
  type: AssistantActionType;
  items: StoredActionItem[];
}

/** The question named tickets, and this is not one of them. */
function offTarget(question: string) {
  const named = new Set((question.match(/[a-z][a-z0-9]*-\d+/gi) ?? []).map((x) => x.toUpperCase()));
  return (t: Ticket) =>
    named.size > 0 &&
    !named.has(ticketNo(t.seqNo)) &&
    !named.has((t.externalKey ?? '').toUpperCase());
}

/**
 * The card for sending tickets back on their code review. A ticket that is not in review or not the
 * caller's to review is held out with the reason; a ticket the question did not name, though it named
 * others, is marked off target.
 */
export async function draftReviewReject(
  tx: Tx,
  userId: string,
  found: Ticket[],
  comment: string,
  question: string,
): Promise<DraftAction> {
  const states = await statesOf(
    tx,
    found.map((t) => t.id),
  );
  const mine = new Set(
    (
      await tx
        .select({ id: ticketAssignees.ticketId })
        .from(ticketAssignees)
        .where(
          and(
            eq(ticketAssignees.userId, userId),
            inArray(
              ticketAssignees.ticketId,
              found.map((t) => t.id),
            ),
          ),
        )
    ).map((x) => x.id),
  );
  const off = offTarget(question);
  return {
    type: 'review_reject',
    items: found.map((t) => {
      const r = states.get(t.id)?.r;
      const why = !mine.has(t.id)
        ? 'review.not_assignee'
        : t.status !== 'in_review' || r?.status !== 'delivered' || !r.deliveryDigest
          ? 'review.not_in_review'
          : null;
      return {
        target_id: t.id,
        label: `${ticketName(t)} ${t.title}`,
        included: !why,
        off_target: off(t),
        result: why ? 'skipped' : 'pending',
        error: why,
        digest: states.get(t.id)?.digest ?? '',
        ...(r && !why
          ? {
              round_no: r.roundNo,
              delivery_digest: r.deliveryDigest!,
              review_rev: r.reviewRev,
              comment,
            }
          : {}),
      };
    }),
  };
}

/** How the Bot can be told something about this ticket now; null: it cannot, with why. */
export async function botWayOf(
  tx: Tx,
  userId: string,
  t: Ticket,
): Promise<{ how: BotInstructWay; round: Round } | { how: null; why: string }> {
  const no = (why: string) => ({ how: null, why: `bot_instruct.${why}` }) as const;
  const [mine] = await tx
    .select({ id: ticketAssignees.id })
    .from(ticketAssignees)
    .where(and(eq(ticketAssignees.ticketId, t.id), eq(ticketAssignees.userId, userId)));
  if (!mine) return no('not_assignee');
  const [round] = await tx
    .select()
    .from(rounds)
    .where(and(eq(rounds.ticketId, t.id), eq(rounds.roundNo, t.currentRound)));
  if (!round) return no('not_now');
  if (round.executorType === 'human') return no('taken_over');
  if (t.status === 'fixing' && round.status === 'fixing') return { how: 'supplement', round };
  if (t.status === 'in_review' && round.status === 'delivered' && round.deliveryDigest)
    return { how: 'reject', round };
  if (t.status === 'needs_help' && round.status === 'needs_help' && round.flowInstanceId) {
    const [asked] = await tx
      .select({ id: botQuestions.id })
      .from(botQuestions)
      .where(and(eq(botQuestions.roundId, round.id), eq(botQuestions.status, 'open')));
    if (asked) return no('question_open');
    const [flow] = await tx
      .select({ status: flowInstances.status })
      .from(flowInstances)
      .where(eq(flowInstances.id, round.flowInstanceId));
    if (flow?.status === 'running') return { how: 'retry', round };
  }
  return no('not_now');
}

/** The card for telling the Bot what to do next with a ticket; null when it cannot be told now. */
export async function draftBotInstruct(
  tx: Tx,
  userId: string,
  t: Ticket,
  text: string,
): Promise<DraftAction | null> {
  const way = await botWayOf(tx, userId, t);
  if (!way.how) return null;
  const states = await statesOf(tx, [t.id]);
  return {
    type: 'bot_instruct',
    items: [
      {
        target_id: t.id,
        label: `${ticketName(t)} ${t.title}`,
        included: true,
        off_target: false,
        result: 'pending',
        error: null,
        digest: states.get(t.id)?.digest ?? '',
        how: way.how,
        round_no: way.round.roundNo,
        comment: text,
        ...(way.how === 'reject'
          ? { delivery_digest: way.round.deliveryDigest!, review_rev: way.round.reviewRev }
          : {}),
      },
    ],
  };
}

/** The card for running one tool of a plugin. */
export async function draftPluginCall(
  tx: Tx,
  call: StoredPluginCall,
  label: string,
  question: string,
): Promise<DraftAction> {
  const [t] = call.ticket_id
    ? await tx.select().from(tickets).where(eq(tickets.id, call.ticket_id))
    : [];
  const item: StoredActionItem = {
    target_id: call.ticket_id ?? call.project_id,
    label,
    included: true,
    off_target: !!t && offTarget(question)(t),
    result: 'pending',
    error: null,
    digest: '',
    plugin: call,
  };
  const digest = (await digestsOf(tx, [item])).get(item.target_id);
  return { type: 'plugin_call', items: digest ? [{ ...item, digest }] : [] };
}

/** Runs one item of a confirmed card with the service a person's click runs. */
export async function runItem(
  tx: Tx,
  ctx: ActorCtx,
  connectors: ConnectorSources,
  userId: string,
  i: StoredActionItem,
) {
  if (i.how === 'supplement')
    return addSupplement(tx, ctx, userId, i.target_id, i.round_no!, i.comment!);
  if (i.how === 'retry') return retryIn(tx, ctx, userId, i.target_id, { note: i.comment! });
  return reviewIn(
    tx,
    ctx,
    userId,
    i.target_id,
    {
      decision: 'reject',
      round_no: i.round_no!,
      delivery_digest: i.delivery_digest!,
      review_rev: i.review_rev!,
      comment: i.comment!,
    },
    connectors,
  );
}

/**
 * Stores the card, or gives back the one already waiting for the same ticket (06 §11.3
 * ALREADY_PENDING): asking again in words never makes a second one. Call under lockAssistant.
 */
export async function holdAction(
  tx: Tx,
  o: {
    secret: string;
    workspaceId: string;
    userId: string;
    messageId: string;
    blockId: string;
    toolCallId: string;
    draft: DraftAction;
  },
): Promise<{ id: string; existing: boolean }> {
  const keyOf = (i: StoredActionItem) =>
    i.plugin
      ? sha([i.target_id, i.plugin.module_id, i.plugin.tool, i.plugin.arguments])
      : i.target_id;
  const targets = new Set(o.draft.items.filter((i) => i.included).map(keyOf));
  const waiting = await tx
    .select()
    .from(assistantActions)
    .where(
      and(
        eq(assistantActions.actorUserId, o.userId),
        eq(assistantActions.actionType, o.draft.type),
        inArray(assistantActions.status, ['pending', 'partial_failed']),
      ),
    )
    .for('update');
  for (const a of waiting) {
    const left = a.items.filter(open);
    if (!left.some((i) => targets.has(keyOf(i)))) continue;
    if (a.expiresAt.getTime() > Date.now()) {
      const now = await digestsOf(tx, left);
      if (left.every((i) => now.get(i.target_id) === i.digest)) return { id: a.id, existing: true };
    }
    // it can no longer be confirmed; a fresh card takes its place
    if (a.status === 'pending') await save(tx, a, { status: 'expired' });
  }
  const id = crypto.randomUUID();
  const included = o.draft.items.filter((i) => i.included);
  await tx.insert(assistantActions).values({
    id,
    workspaceId: o.workspaceId,
    messageId: o.messageId,
    blockId: o.blockId,
    toolCallId: o.toolCallId,
    actorUserId: o.userId,
    actionType: o.draft.type,
    targetId: included.length === 1 ? included[0]!.target_id : null,
    items: o.draft.items,
    tokenHash: hashOf(tokenOf(o.secret, id, 0)),
    stateDigest: fingerprint({ actorUserId: o.userId, actionType: o.draft.type }, o.draft.items),
    opId: crypto.randomUUID(),
    expiresAt: expiry(),
  });
  return { id, existing: false };
}

const save = (tx: Tx, a: Action, patch: Partial<typeof assistantActions.$inferInsert>) =>
  tx
    .update(assistantActions)
    .set({ ...patch, rev: a.rev + 1, updatedAt: new Date() })
    .where(eq(assistantActions.id, a.id));

const FAILED_CALL = 'capability.failed';

/** How started calls ended, as their work items say; the ones still going are left out. */
async function endedCalls(tx: Tx, ids: string[]) {
  const rows = ids.length
    ? await tx
        .select({ id: workItems.id, status: workItems.status })
        .from(workItems)
        .where(inArray(workItems.id, ids))
    : [];
  return new Map(
    rows.flatMap((w): [string, 'done' | 'failed'][] =>
      w.status === 'queued' || w.status === 'leased'
        ? []
        : [[w.id, w.status === 'done' ? 'done' : 'failed']],
    ),
  );
}

/** What a plugin_call card runs, for who still sees what it is about. */
function pluginView(
  a: Action,
  now: Map<string, string>,
  ended: Map<string, 'done' | 'failed'>,
): { plugin?: AssistantPluginCall } {
  const i = a.items[0];
  if (!i?.plugin) return {};
  const call = i.plugin;
  const args = JSON.parse(call.arguments) as Record<string, unknown>;
  return {
    plugin: {
      module_name: i.plugin.module_name,
      title: i.plugin.title,
      read_only: i.plugin.read_only,
      about: i.plugin.ticket_id ? 'ticket' : 'project',
      arguments: now.has(i.target_id)
        ? Object.entries(args).map(([name, v]) => ({
            name: call.titles[name] ?? name,
            value: typeof v === 'string' ? v : JSON.stringify(v),
          }))
        : [],
      running: !!i.call_id && i.result === 'pending' && !ended.has(i.call_id),
    },
  };
}

/** The cards as their person sees them, from the database as it is now. */
export async function actionViews(
  tx: Tx,
  secret: string,
  ids: string[],
): Promise<Map<string, AssistantActionView>> {
  const rows = ids.length
    ? await tx.select().from(assistantActions).where(inArray(assistantActions.id, ids))
    : [];
  const ended = await endedCalls(
    tx,
    rows.flatMap((a) => a.items.flatMap((i) => i.call_id ?? [])),
  );
  const states: Awaited<ReturnType<typeof digestsOf>>[] = [];
  for (const a of rows) states.push(await digestsOf(tx, a.items));
  return new Map(
    rows.map((a, n) => {
      const now = states[n]!;
      const left = a.items.filter(open);
      const late = a.expiresAt.getTime() <= Date.now();
      const stored = ASSISTANT_ACTION_STATUSES.find((s) => s === a.status)!;
      const status: AssistantActionStatus = stored === 'pending' && late ? 'expired' : stored;
      const live =
        (status === 'pending' || status === 'partial_failed') && !late && left.length > 0;
      return [
        a.id,
        {
          id: a.id,
          action_type: a.actionType as AssistantActionType,
          status,
          comment: a.items.find((i) => i.comment)?.comment ?? null,
          items: a.items.map((i): AssistantActionItem => {
            // the service went down before the plugin's answer was written on the card
            const late = i.result === 'pending' ? ended.get(i.call_id ?? '') : undefined;
            return {
              target_id: i.target_id,
              label: now.has(i.target_id) ? i.label : tr('assistant_action.hidden'),
              included: i.included,
              off_target: i.off_target,
              result: late ?? i.result,
              error: late === 'failed' ? FAILED_CALL : i.error,
              ...(i.output && now.has(i.target_id) ? { output: i.output } : {}),
              ...(i.how ? { how: i.how } : {}),
            };
          }),
          ...pluginView(a, now, ended),
          expires_at: a.expiresAt.toISOString(),
          token: live ? tokenOf(secret, a.id, a.rev) : null,
          drifted: live && left.some((i) => now.get(i.target_id) !== i.digest),
        },
      ];
    }),
  );
}

/** Confirms or cancels a card. Confirming a card that already ran gives its result again. */
export async function resolveAction(
  db: Db,
  o: {
    secret: string;
    connectors: ConnectorSources;
    sources: SourceSettings;
    plugins: PluginSettings | undefined;
  },
  userId: string,
  ws: string,
  id: string,
  req: ResolveAssistantActionRequest,
): Promise<AssistantActionView> {
  // a plugin's call, made in the transaction and run after it
  let job: Prepared | null = null;
  const held = await inWorkspace(db, userId, ws, async (tx) => {
    const [a] = await tx
      .select({ opId: assistantActions.opId, type: assistantActions.actionType })
      .from(assistantActions)
      .where(eq(assistantActions.id, id));
    if (!a) throw new ApiFailure(404, 'assistant_action.not_found');
    return a;
  });
  const refused = await inWorkspace(
    db,
    userId,
    ws,
    async (tx, ctx): Promise<ApiFailure | null> => {
      const [a] = await tx
        .select()
        .from(assistantActions)
        .where(eq(assistantActions.id, id))
        .for('update');
      if (!a) throw new ApiFailure(404, 'assistant_action.not_found');
      const given = Buffer.from(hashOf(req.token));
      if (!crypto.timingSafeEqual(given, Buffer.from(a.tokenHash)))
        throw new ApiFailure(403, 'assistant_action.token_invalid');
      if (a.status === 'executed' && req.decision === 'confirm') return null;
      if (a.status === 'cancelled' && req.decision === 'cancel') return null;
      if (a.status !== 'pending' && a.status !== 'partial_failed')
        throw new ApiFailure(409, 'assistant_action.closed');
      if (req.decision === 'cancel') {
        await save(tx, a, { status: 'cancelled' });
        return null;
      }
      if (a.expiresAt.getTime() <= Date.now()) {
        if (a.status === 'pending') await save(tx, a, { status: 'expired' });
        return new ApiFailure(409, 'assistant_action.expired');
      }

      const todo = a.items.filter(open);
      const now = await digestsOf(tx, todo, true);
      const moved = new Set(
        todo.filter((i) => now.get(i.target_id) !== i.digest).map((i) => i.target_id),
      );
      if (moved.size || fingerprint(a, a.items) !== a.stateDigest || !todo.length) {
        const items = a.items.map((i) =>
          open(i) && (moved.has(i.target_id) || !moved.size)
            ? { ...i, result: 'failed' as const, error: CHANGED }
            : i,
        );
        // what is left of a card that ran in part stays confirmable, with a new token
        await save(tx, a, {
          items,
          ...(a.status === 'pending' ? { status: 'expired' } : {}),
          tokenHash: hashOf(tokenOf(o.secret, a.id, a.rev + 1)),
        });
        return new ApiFailure(409, CHANGED, { items: [...moved] });
      }

      const results = new Map<string, string | null>();
      for (const i of todo)
        try {
          // a savepoint that fails leaves no call to run
          job = await tx.transaction(async (sp): Promise<Prepared | null> => {
            if (!i.plugin) {
              await runItem(sp, ctx, o.connectors, userId, i);
              return null;
            }
            const call = await prepareAssistantCall(
              sp,
              ctx,
              o.sources,
              needPlugins(o.plugins),
              userId,
              { moduleId: i.plugin.module_id, tool: i.plugin.tool },
              callTarget(i.plugin),
            );
            await recordEvent(sp, ctx, {
              action: 'create',
              entityType: 'assistant_actions',
              entityId: a.id,
              projectId: i.plugin.project_id,
              display: `${i.plugin.module_name} · ${i.plugin.title}`,
              after: {
                module_id: i.plugin.module_id,
                tool: i.plugin.tool,
                about: i.label,
                arguments: i.plugin.arguments,
              },
            });
            return call;
          });
          results.set(i.target_id, null);
        } catch (e) {
          if (!(e instanceof ApiFailure)) console.error('assistant action', (e as Error).message);
          results.set(
            i.target_id,
            e instanceof ApiFailure ? e.code : 'assistant_action.item_failed',
          );
        }
      const failed = [...results.values()].some(Boolean);
      await save(tx, a, {
        status: failed ? 'partial_failed' : 'executed',
        items: a.items.map((i) =>
          results.has(i.target_id)
            ? {
                ...i,
                result: results.get(i.target_id)
                  ? ('failed' as const)
                  : job
                    ? ('pending' as const)
                    : ('done' as const),
                error: results.get(i.target_id) ?? null,
                ...(job ? { call_id: (job as Prepared).lease.workItemId } : {}),
              }
            : i,
        ),
        executedBy: userId,
        executedAt: new Date(),
        // the items left need a new press: a new token, and time to press it
        ...(failed
          ? { tokenHash: hashOf(tokenOf(o.secret, a.id, a.rev + 1)), expiresAt: expiry() }
          : {}),
      });
      return null;
    },
    undefined,
    {
      clientSource: held.type === 'bot_instruct' ? 'ticket_ai' : 'global_ai',
      requestId: held.opId,
    },
  );
  if (refused) throw refused;
  if (job) await runHeld(db, o.sources, needPlugins(o.plugins), userId, ws, id, job);
  return inWorkspace(db, userId, ws, async (tx) =>
    (await actionViews(tx, o.secret, [id])).get(id)!,
  );
}

/** Runs a confirmed plugin call and writes on the card how it ended. */
async function runHeld(
  db: Db,
  s: SourceSettings,
  o: PluginSettings,
  userId: string,
  ws: string,
  id: string,
  job: Prepared,
) {
  const out = await runCall(db, o, job);
  await inWorkspace(db, userId, ws, async (tx) => {
    const [a] = await tx
      .select()
      .from(assistantActions)
      .where(eq(assistantActions.id, id))
      .for('update');
    if (!a) return;
    await save(tx, a, {
      ...(out.error === null ? {} : { status: 'partial_failed' }),
      items: a.items.map((i) => ({
        ...i,
        result: out.error === null ? ('done' as const) : ('failed' as const),
        error: out.error === null ? null : FAILED_CALL,
        output: (out.error ?? textOf(out.result!)).slice(0, OUTPUT_CHARS),
      })),
    });
  });
}
