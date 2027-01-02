// 「打开 › 任务信息」（docs/10 §17.16 第 34 条；图 PC-项目-任务信息）：原来工单页右栏的全部内容和不常用的操作。放哪几块、先后照团队的
// 页面配置（`side`），没有内容的不显示；最下面一排是操作，做不了但值得说的写原因。
import {
  KEPT_SIDE,
  placedEntries,
  type AcceptanceCheckView,
  type ItemPage,
  type SideBlock,
} from '@cloudcraft/core-protocol';
import {
  Button,
  Card,
  CheckBoldIcon,
  CheckIcon,
  ExternalIcon,
  EyeIcon,
  LockIcon,
  Pill,
  useT,
} from '@cloudcraft/ui-kit';
import { Fragment, useState, type ReactNode } from 'react';
import { LogRailCards } from './log-lookups.tsx';
import { Dialog } from './review-dialogs.tsx';
import { ReopenCard } from './round-reopen.tsx';
import { shortTime } from './ticket-map.ts';
import type { ResultStepVM, TicketDetailVM } from './types.ts';

const BUL: Record<string, string> = {
  blue: 'var(--blue)',
  green: 'var(--green)',
  red: 'var(--red)',
  orange: 'var(--orange)',
  teal: 'var(--teal)',
  gray: 'var(--text-3)',
};

/** 最下面那一排里的一个 */
export interface InfoAct {
  key: string;
  label: string;
  /** 现在做不了：为什么 */
  why?: string | null;
  run?: () => void;
  quiet?: boolean;
}

/** 插件的一样东西，和它在页面配置里的编号 */
export interface Placed {
  id: string;
  node: ReactNode;
}

export function WorkInfo({
  page,
  ticket,
  waiting,
  onComplete,
  onPlatformConfirm,
  onTakeover,
  onStop,
  onRestart,
  onReopen,
  onRelease,
  cards,
  team,
  same,
  triage,
  tools,
  acts,
}: {
  /** 事项的页面配置：放哪几块、怎么排 */
  page: ItemPage;
  ticket: TicketDetailVM;
  /** plugins' cards (ticket.sidebar.cards) */
  cards?: Placed[] | undefined;
  /** the team's own block */
  team?: ReactNode;
  /** 几个人都遇到了, on top of the others (06 §16.22) */
  same?: ReactNode;
  /** 负责人、类型、标签这些，能改 */
  triage?: ReactNode;
  /** 插件的按钮（ticket.actions） */
  tools?: Placed[] | undefined;
  /** 不在上面哪一块里的操作 */
  acts?: InfoAct[] | undefined;
  /** the other tickets that wait for the caller: how many, and the next one */
  waiting?: { count: number; title: string; onNext: () => void } | undefined;
  /** closes the approved ticket; confirmed: the caller saw what is not done yet and goes on */
  onComplete?: ((confirmed: boolean) => Promise<void>) | undefined;
  /** 我已在原单确认 (05 step 13) */
  onPlatformConfirm?: ((externalId: string) => Promise<void>) | undefined;
  /** 我来接手 (asks first) */
  onTakeover?: (() => void) | undefined;
  /** 停止本轮 (asks once more on the same button), 重新开始 after it (06 §3.1) */
  onStop?: (() => Promise<void>) | undefined;
  onRestart?: (() => Promise<void>) | undefined;
  /** 重新开一轮 (opens the dialog) */
  onReopen?: (() => void) | undefined;
  /** opens the 发布 tab, where what waits for the caller is answered */
  onRelease?: (() => void) | undefined;
}) {
  const { rail } = ticket;
  const t = useT();
  const [confirming, setConfirming] = useState(false);
  // 团队给「去原单看」改过名、或者去掉了
  const source = page.actions.find((e) => e.id === 'open_source');
  const confirm = () => {
    const one = rail.progress.confirm;
    if (!onPlatformConfirm || !one || confirming) return;
    setConfirming(true);
    onPlatformConfirm(one.id)
      .catch(() => {})
      .finally(() => setConfirming(false));
  };
  /** 自带的块：放哪些、先后看配置；现在没有内容的是空的 */
  const blocks: Partial<Record<SideBlock, ReactNode>> = {
    same,
    result: rail.result ? (
      <>
        <StepsCard title={rail.result.title} steps={rail.result.steps} />
        <StepsCard title={t('wb.rail.next')} steps={rail.result.next} />
        {waiting ? (
          <Card style={{ padding: '12px 14px' }}>
            <div className="wb-mini">{t('wb.result.more', { n: waiting.count })}</div>
            <div className="row g8" style={{ marginTop: 4 }}>
              <span className="f13 grow ell">{waiting.title}</span>
              <button
                type="button"
                className="f12 w6 wb-link rv-plain"
                style={{ flex: 'none' }}
                onClick={waiting.onNext}
              >
                {t('wb.result.next_one')}
              </button>
            </div>
          </Card>
        ) : null}
      </>
    ) : null,
    logs: rail.logs ? <LogRailCards logs={rail.logs} /> : null,
    acceptance: rail.acceptance ? <AcceptanceCard check={rail.acceptance} /> : null,
    complete:
      rail.completion && onComplete ? (
        <CompleteCard facts={rail.completion} onComplete={onComplete} />
      ) : null,
    who: (
      <>
        <Card style={{ padding: '8px 14px' }}>
          <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
            {t('wb.rail.who')}
          </div>
          <div className="wb-kv">
            <span className="t2">{t('wb.rail.fixer')}</span>
            {rail.who.fixer ? (
              <span className="f12">{rail.who.fixer}</span>
            ) : (
              <span className="f12" style={{ color: 'var(--ink-red)' }}>
                {t('wb.rail.pending')}
              </span>
            )}
          </div>
          {ticket.about.yours ? <div className="f12 t3">{t('wb.meta.yours')}</div> : null}
          {rail.who.owner ? (
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.source_owner')}</span>
              <span className="f12 ell" style={{ marginLeft: 12 }}>
                {rail.who.owner}
              </span>
            </div>
          ) : null}
          {rail.who.suggested ? (
            <div className="wb-kv">
              <span className="t2">{t('wb.rail.triage_suggested')}</span>
              <span className="f12 w6" style={{ color: 'var(--ink-blue)' }}>
                {rail.who.suggested}
              </span>
            </div>
          ) : null}
          <div className="wb-kv">
            <span className="t2">{t('wb.rail.tester')}</span>
            <span className="f12">{rail.env.tester}</span>
          </div>
          {rail.who.by ? (
            <div className="wb-kv">
              <span className="t2">{t('pj.info.by')}</span>
              <span className="f12 ell" style={{ marginLeft: 12 }}>
                {rail.who.by}
              </span>
            </div>
          ) : null}
        </Card>
        {triage}
      </>
    ),
    came_from: (
      <Card style={{ padding: '12px 14px' }}>
        <div className="row g8">
          <span className="wb-mini grow" style={{ marginBottom: 0 }}>
            {t('ip.side.came_from')}
          </span>
          {ticket.source?.url && source && !source.off ? (
            <a className="f12 w6 wb-link" href={ticket.source.url} target="_blank" rel="noreferrer">
              {source.name ?? t('wb.open_source', { source: ticket.source.platform })}
            </a>
          ) : null}
        </div>
        {(
          [
            ['no', ticket.id],
            ['from', ticket.source?.name ?? t('wb.meta.manual')],
            ['kind', ticket.about.kind],
            ['priority', ticket.about.priority],
            ['labels', ticket.about.labels.join(t('triage.sep'))],
          ] as const
        ).map(([key, value]) =>
          value ? (
            <div key={key} className="wb-kv">
              <span className="t2">{t(`pj.info.${key}`)}</span>
              <span className={`f12 ell wb-kv-v${key === 'no' ? ' mono' : ''}`}>{value}</span>
            </div>
          ) : null,
        )}
      </Card>
    ),
    source_fields: rail.sourceFields ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="row g8">
          <span className="wb-mini grow" style={{ marginBottom: 0 }}>
            {t('wb.rail.source_fields')}
          </span>
          <span className="f11 t3 ell">{rail.sourceFields.from}</span>
        </div>
        {rail.sourceFields.items.map((f) => (
          <div key={f.name} className="wb-kv">
            <span className="t2 ell" title={f.name}>
              {f.name}
            </span>
            <span
              className={`f12 ell wb-kv-v${f.value === null ? ' t3' : ''}`}
              title={f.value ?? undefined}
            >
              {f.value ?? t('sf.not_filled')}
            </span>
          </div>
        ))}
        <div className="f11 t3" style={{ marginTop: 6, lineHeight: 1.6 }}>
          {rail.sourceFields.note}
        </div>
      </Card>
    ) : null,
    plugin_data: rail.pluginData ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('ip.side.plugin_data')}</div>
        {rail.pluginData.map((x) => (
          <div key={x.key} className="wb-pd">
            <div className="row g8 f13">
              <span className="grow t2">{x.name}</span>
              {x.long ? null : <span className="w6">{x.value}</span>}
            </div>
            {x.long ? <div className="f13 wb-pd-long">{x.value}</div> : null}
            <div className="f11 t3">{x.note}</div>
          </div>
        ))}
      </Card>
    ) : null,
    history: (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.history')}</div>
        {rail.timeline.map((e, i) => (
          <div key={i} className="wb-tl">
            <div className="wb-tl-rail">
              <span
                className={`wb-tl-bul${e.current ? ' is-current' : ''}`}
                style={{ background: BUL[e.tone] }}
              />
              {i < rail.timeline.length - 1 ? <i /> : null}
            </div>
            <div style={i < rail.timeline.length - 1 ? { paddingBottom: 8 } : undefined}>
              <div
                className="f13 w6"
                style={
                  e.current
                    ? {
                        color:
                          e.tone === 'red' || e.tone === 'orange'
                            ? `var(--ink-${e.tone})`
                            : 'var(--ink-blue)',
                      }
                    : undefined
                }
              >
                {e.title}
              </div>
              <div className="f12 t3">{e.sub}</div>
            </div>
          </div>
        ))}
      </Card>
    ),
    fixer_tip: rail.fixerTip ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.tip')}</div>
        <div className="f12 t2" style={{ lineHeight: 1.65 }}>
          {t('wb.rail.tip.body')}
        </div>
      </Card>
    ) : null,
    env: (
      <Card style={{ padding: '8px 14px' }}>
        <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
          {t('wb.rail.env')}
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.env_test')}</span>
          <span className="mono f12">
            {rail.env.test}{' '}
            {rail.env.testNote ? <span className="t3">· {rail.env.testNote}</span> : null}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.env_prod')}</span>
          <span className="mono f12">{rail.env.prod}</span>
        </div>
      </Card>
    ),
    progress: (
      <Card style={{ padding: '8px 14px' }}>
        <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
          {t('wb.rail.progress')}
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.code_review')}</span>
          {rail.progress.codeReviewWaiting ? (
            <Pill tone="blue" style={{ height: 22 }}>
              {t('wb.rail.waiting_you')}
            </Pill>
          ) : (
            <span className="f12 t3">{rail.progress.codeReview ?? t('wb.rail.not_started')}</span>
          )}
        </div>
        {rail.progress.second ? (
          <div className="wb-kv">
            <span className="t2">{t('wb.rail.second')}</span>
            <span
              className={`f12${rail.progress.second.tone === 'muted' ? ' t3' : ' w6'}`}
              style={
                rail.progress.second.tone === 'muted'
                  ? undefined
                  : { color: `var(--ink-${rail.progress.second.tone})` }
              }
            >
              {rail.progress.second.text}
            </span>
          </div>
        ) : null}
        <div className="wb-kv">
          <span className="t2">
            {t(rail.progress.trunk ? 'rel.step.merge_main' : 'wb.rail.release')}
          </span>
          {rail.progress.releaseLocked ? (
            <span className="row g4 f12 w6" style={{ color: 'var(--ink-orange)' }}>
              <LockIcon width={12} height={12} />
              {rail.progress.release}
            </span>
          ) : rail.progress.releaseMine && onRelease ? (
            <button
              type="button"
              className="f12 w6 rv-plain"
              style={{ color: 'var(--ink-orange)' }}
              onClick={onRelease}
            >
              {rail.progress.release} ›
            </button>
          ) : (
            <span className="f12 t3">{rail.progress.release}</span>
          )}
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.platform')}</span>
          <span
            className={`f12${rail.progress.platformPending ? '' : ' t3'}`}
            style={rail.progress.platformPending ? { color: 'var(--ink-purple)' } : undefined}
          >
            {rail.progress.platform}
          </span>
        </div>
        {rail.progress.confirm && onPlatformConfirm ? (
          <div className="row g8" style={{ padding: '8px 0 4px' }}>
            <Button
              size="sm"
              className="grow"
              style={{ justifyContent: 'center' }}
              disabled={confirming}
              onClick={confirm}
            >
              {t('wb.rail.confirmed_on_source')}
            </Button>
            {rail.progress.confirm.url ? (
              <a
                className="cc-btn cc-btn-sec cc-btn-sm"
                style={{ padding: '0 10px' }}
                href={rail.progress.confirm.url}
                target="_blank"
                rel="noreferrer"
                aria-label={t('wb.rail.open_source')}
              >
                <ExternalIcon />
              </a>
            ) : null}
          </div>
        ) : null}
      </Card>
    ),
    used: rail.used ? (
      <Card style={{ padding: '8px 14px' }}>
        <div className="wb-mini" style={{ margin: '4px 0 2px' }}>
          {t('wb.rail.used')}
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.used.material')}</span>
          <span className="f12 t3">{rail.used.material}</span>
        </div>
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.used.env')}</span>
          <span className="f12 ell" style={{ marginLeft: 12 }}>
            {rail.used.env.text}
          </span>
        </div>
        {rail.used.env.warn ? <div className="f12 wb-env-warn">{rail.used.env.warn}</div> : null}
        <div className="wb-kv">
          <span className="t2">{t('wb.rail.used.mine')}</span>
          <span
            className={`f12${rail.used.mine.tone === 'ok' ? '' : ' t3'}`}
            style={rail.used.mine.tone === 'ok' ? { color: 'var(--ink-green)' } : undefined}
          >
            {rail.used.mine.text}
          </span>
        </div>
        {rail.used.rules ? (
          <div className="wb-kv">
            <span className="t2">{t('wb.rail.used.rules')}</span>
            <span className="f12 ell" style={{ marginLeft: 12 }}>
              {rail.used.rules}
            </span>
          </div>
        ) : null}
      </Card>
    ) : null,
    next: rail.next ? (
      <NextCard next={rail.next} onTakeover={onTakeover} onStop={onStop} onRestart={onRestart} />
    ) : null,
    reopen:
      rail.reopen && onReopen ? (
        <ReopenCard outdated={rail.reopen.outdated} onOpen={onReopen} />
      ) : null,
    recall_tip: rail.recallTip ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.recall_tip')}</div>
        <div className="f12 t2" style={{ lineHeight: 1.7 }}>
          <b style={{ color: 'var(--text)' }}>{t('wb.recall.keep')}</b>
          {t('wb.rail.recall_tip.keep')}
          <br />
          <b style={{ color: 'var(--text)' }}>{t('wb.recall.cancel')}</b>
          {t('wb.rail.recall_tip.cancel')}
          <br />
          {t('wb.rail.recall_tip.closed')}
        </div>
      </Card>
    ) : null,
    doubt_tip: rail.doubtTip ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.doubt_tip')}</div>
        <div className="f12 t2" style={{ lineHeight: 1.7 }}>
          {t('wb.rail.doubt_tip.body')}
        </div>
      </Card>
    ) : null,
    after_confirm: rail.afterConfirm ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.after_confirm')}</div>
        <div className="f12 t2" style={{ lineHeight: 1.7, whiteSpace: 'pre-line' }}>
          {t('wb.rail.after_confirm.body', { platform: rail.afterConfirm })}
        </div>
      </Card>
    ) : null,
    triage_tip: rail.triageTip ? (
      <Card style={{ padding: '12px 14px' }}>
        <div className="wb-mini">{t('wb.rail.triage_tip')}</div>
        <div className="f12 t2" style={{ lineHeight: 1.65 }}>
          {t('wb.rail.triage_tip.body')}
        </div>
      </Card>
    ) : null,
    team,
  };
  const can = acts?.filter((x) => x.run) ?? [];
  const cannot = acts?.filter((x) => !x.run && x.why) ?? [];
  const placed = placedEntries(
    page.actions,
    [],
    (tools ?? []).map((x) => x.id),
  );
  return (
    <div className="wp-info">
      {placedEntries(
        page.side,
        KEPT_SIDE,
        (cards ?? []).map((x) => x.id),
      ).map((e) => (
        <Fragment key={e.id}>
          {blocks[e.id as SideBlock] ?? cards?.find((x) => x.id === e.id)?.node}
        </Fragment>
      ))}
      <div className="row g8 wrap">
        {can.map((x) => (
          <Button key={x.key} variant={x.quiet ? 'ghost' : 'sec'} onClick={x.run}>
            {x.label}
          </Button>
        ))}
        {placed.map((e) => (
          <Fragment key={e.id}>{tools?.find((x) => x.id === e.id)?.node}</Fragment>
        ))}
      </div>
      {cannot.map((x) => (
        <div key={x.key} className="f12 t3">
          {t('pj.info.cannot', { what: x.label, why: x.why! })}
        </div>
      ))}
    </div>
  );
}

/** 昨晚自己走完的 / 接下来 (PC-工单-一次看完结果): steps as a line of dots */
function StepsCard({ title, steps }: { title: string; steps: ResultStepVM[] }) {
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{title}</div>
      {steps.map((s, i) => {
        const more = i < steps.length - 1;
        return (
          <div key={i} className="wb-tl">
            <div className="wb-tl-rail">
              <span className="wb-tl-bul" style={{ background: BUL[s.tone] }} />
              {more ? <i /> : null}
            </div>
            <div style={more ? { paddingBottom: 9 } : undefined}>
              <div className="f13 w6">{s.title}</div>
              {s.sub ? (
                <div className="f12 t3" style={{ lineHeight: 1.5 }}>
                  {s.sub}
                </div>
              ) : null}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

/** 「修复完成 · 由你点」 (design PC-工单-待原平台确认, 05 step 14). Not live in production: one reminder. */
function CompleteCard({
  facts,
  onComplete,
}: {
  facts: NonNullable<TicketDetailVM['rail']['completion']>;
  onComplete: (confirmed: boolean) => Promise<void>;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const unconfirmed = facts.platformConfirmed === false;
  const delivered = facts.delivered || facts.prodLive;
  // 流程里没有正式这一段：合回主分支就是最后一步
  const trunk = !facts.hasProd;
  const go = async (confirmed: boolean) => {
    if ((!delivered || unconfirmed) && !confirmed) return setAsking(true);
    setBusy(true);
    setFailed(null);
    try {
      await onComplete(confirmed);
    } catch (e) {
      setFailed(e instanceof Error && e.message ? e.message : t('wb.rail.complete_failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('wb.rail.complete')}</div>
      {trunk ? (
        <>
          <div className="row g8 f13" style={{ padding: '6px 0' }}>
            <span className="wb-ck is-ok">
              <CheckIcon width={12} height={12} />
            </span>
            <span className="grow">{t('rel.trunk.rail_reviewed')}</span>
          </div>
          <div
            className="row g8 f13"
            style={{ padding: '6px 0', borderTop: '1px solid var(--hair)' }}
          >
            <span className={`wb-ck is-${delivered ? 'ok' : 'off'}`}>
              {delivered ? <CheckIcon width={12} height={12} /> : null}
            </span>
            <span className="grow">
              {t(delivered ? 'rel.trunk.rail_merged' : 'rel.trunk.rail_pending')}
            </span>
          </div>
        </>
      ) : (
        <div className="row g8 f13" style={{ padding: '6px 0' }}>
          <span className={`wb-ck is-${facts.prodLive ? 'ok' : 'off'}`}>
            {facts.prodLive ? <CheckIcon width={12} height={12} /> : null}
          </span>
          <span className="grow">{t('wb.rail.complete_prod')}</span>
          <span className="f12 t3">
            {t(
              facts.prodLive
                ? 'wb.rail.complete_prod_live'
                : facts.releasing
                  ? 'wb.rail.complete_releasing'
                  : 'wb.rail.complete_prod_waiting',
            )}
          </span>
        </div>
      )}
      {facts.platformConfirmed === undefined ? null : (
        <div
          className="row g8 f13"
          style={{ padding: '6px 0', borderTop: '1px solid var(--hair)' }}
        >
          <span className={`wb-ck is-${facts.platformConfirmed ? 'ok' : 'off'}`}>
            {facts.platformConfirmed ? <CheckIcon width={12} height={12} /> : null}
          </span>
          <span className="grow">{t('wb.rail.complete_platform')}</span>
          <span
            className={`f12${facts.platformConfirmed ? ' t3' : ''}`}
            style={facts.platformConfirmed ? undefined : { color: 'var(--ink-purple)' }}
          >
            {t(
              facts.platformConfirmed
                ? 'wb.rail.complete_platform_done'
                : 'wb.rail.complete_platform_waiting',
            )}
          </span>
        </div>
      )}
      {asking ? (
        <>
          <div
            className="f12"
            style={{ marginTop: 8, lineHeight: 1.5, color: 'var(--ink-orange)' }}
          >
            {t(
              !delivered && unconfirmed
                ? trunk
                  ? 'wb.rail.complete_remind_trunk_both'
                  : 'wb.rail.complete_remind_both'
                : unconfirmed
                  ? 'wb.rail.complete_remind_platform'
                  : trunk
                    ? 'wb.rail.complete_remind_trunk'
                    : 'wb.rail.complete_remind',
            )}
          </div>
          <div className="row g8" style={{ marginTop: 8 }}>
            <Button variant="pri" className="grow" disabled={busy} onClick={() => void go(true)}>
              {t('wb.rail.complete_anyway')}
            </Button>
            <Button disabled={busy} onClick={() => setAsking(false)}>
              {t('wb.rail.complete_cancel')}
            </Button>
          </div>
        </>
      ) : (
        <Button
          variant={trunk && delivered && !unconfirmed ? 'pri' : undefined}
          className="wb-complete"
          disabled={busy || facts.releasing}
          onClick={() => void go(false)}
        >
          <CheckIcon width={14} height={14} />
          {t('wb.rail.complete_btn')}
        </Button>
      )}
      {failed ? (
        <div className="f12" style={{ marginTop: 7, color: 'var(--ink-red)' }}>
          {failed}
        </div>
      ) : null}
      <div className="f12 t3" style={{ marginTop: 7, lineHeight: 1.5 }}>
        {t(trunk ? 'wb.rail.complete_trunk_hint' : 'wb.rail.complete_hint')}
      </div>
    </Card>
  );
}

/** 这一轮的验收检查：谁写的、系统跑过几遍、谁看过；点「通过」就算看过（01 §10.22），这里只看 */
function AcceptanceCard({ check }: { check: AcceptanceCheckView }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const confirmed = Boolean(check.confirmed_by);
  const runText = (v: 'passed' | 'failed' | 'skipped') => t(`ticket.acceptance.run.${v}`);
  const summary = t('ticket.acceptance.runs_summary', {
    before: runText(check.checks.before),
    after: runText(check.checks.after),
    reversed: runText(check.checks.reversed),
  });
  return (
    <>
      <Card style={{ padding: '12px 14px' }}>
        <div className="row g8" style={{ marginBottom: 6 }}>
          <span className="wb-mini grow" style={{ marginBottom: 0 }}>
            {t('ticket.acceptance.title')}
          </span>
          {confirmed ? (
            <span className="wb-tag is-green">{t('ticket.acceptance.confirmed_badge')}</span>
          ) : null}
        </div>
        <div className="f13 wb-acc-exp">
          {t('ticket.acceptance.expected', { text: check.expected })}
        </div>
        <div className="wb-kv">
          <span className="t2">{t('ticket.acceptance.author')}</span>
          <span className="f12 t2 ell" style={{ marginLeft: 10 }}>
            {t(`ticket.acceptance.author.${check.author_kind}`)}
          </span>
        </div>
        {check.tests.length ? (
          <div className="wb-kv">
            <span className="t2" style={{ flex: 'none' }}>
              {t('ticket.acceptance.files')}
            </span>
            <span
              className="mono f11 t3 ell"
              style={{ marginLeft: 10 }}
              title={check.tests.join('\n')}
            >
              {check.tests.map((f) => f.split('/').pop() ?? f).join(', ')}
            </span>
          </div>
        ) : null}
        <div className="wb-kv">
          <span className="t2" style={{ flex: 'none' }}>
            {t('ticket.acceptance.runs')}
          </span>
          <span className="f11 t2 ell" style={{ marginLeft: 8 }} title={summary}>
            {summary}
          </span>
        </div>
        <div className="wb-kv">
          <span className="t2" style={{ flex: 'none' }}>
            {t('ticket.acceptance.confirmed_by')}
          </span>
          <span
            className="f12 ell"
            style={{
              marginLeft: 10,
              color: confirmed ? 'var(--ink-green)' : 'var(--text-3)',
              fontWeight: confirmed ? 600 : undefined,
            }}
          >
            {confirmed
              ? [check.confirmed_by, check.confirmed_at ? shortTime(check.confirmed_at, t) : '']
                  .filter(Boolean)
                  .join(' · ')
              : t('ticket.acceptance.unconfirmed')}
          </span>
        </div>
        <div className="row g8" style={{ marginTop: 10 }}>
          <Button
            size="sm"
            variant="sec"
            className="grow"
            style={{ justifyContent: 'center' }}
            onClick={() => setOpen(true)}
          >
            <EyeIcon width={13} height={13} />
            {t('ticket.acceptance.view')}
          </Button>
        </div>
      </Card>
      {open ? <AcceptanceDialog check={check} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function AcceptanceDialog({ check, onClose }: { check: AcceptanceCheckView; onClose: () => void }) {
  const t = useT();
  const confirmed = Boolean(check.confirmed_by);
  const runRows: {
    label: string;
    result: 'passed' | 'failed' | 'skipped';
    ok: boolean;
    text: string;
  }[] = [
    {
      label: t('ticket.acceptance.run.before_label'),
      result: check.checks.before,
      ok: check.checks.before === 'failed',
      text:
        check.checks.before === 'failed'
          ? t('ticket.acceptance.run.before_failed')
          : t(`ticket.acceptance.run.${check.checks.before}`),
    },
    {
      label: t('ticket.acceptance.run.after_label'),
      result: check.checks.after,
      ok: check.checks.after === 'passed',
      text: t(`ticket.acceptance.run.${check.checks.after}`),
    },
    {
      label: t('ticket.acceptance.run.reversed_label'),
      result: check.checks.reversed,
      ok: check.checks.reversed === 'failed',
      text:
        check.checks.reversed === 'failed'
          ? t('ticket.acceptance.run.reversed_failed')
          : t(`ticket.acceptance.run.${check.checks.reversed}`),
    },
  ];
  return (
    <Dialog
      width={560}
      icon={<CheckBoldIcon width={16} height={16} />}
      iconClass="is-blue"
      title={t('ticket.acceptance.title')}
      sub={t('ticket.acceptance.dialog_sub')}
      onClose={onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {confirmed
              ? [check.confirmed_by, check.confirmed_at ? shortTime(check.confirmed_at, t) : '']
                  .filter(Boolean)
                  .join(' · ')
              : t('ticket.acceptance.unconfirmed')}
          </span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={onClose}>
            {t('ob.close')}
          </button>
        </>
      }
    >
      <div className="col g12" style={{ marginTop: 14 }}>
        <div className="wb-acc-box">
          <div className="wb-flabel" style={{ marginBottom: 4 }}>
            {t('ticket.acceptance.expected_label')}
          </div>
          <div className="mono f12" style={{ lineHeight: 1.65, overflowWrap: 'anywhere' }}>
            {check.expected}
          </div>
        </div>
        <div className="wb-acc-group">
          <div className="wb-kv">
            <span className="t2">{t('ticket.acceptance.author')}</span>
            <span className="f13">{t(`ticket.acceptance.author.${check.author_kind}`)}</span>
          </div>
          {check.tests.length ? (
            <div className="wb-kv" style={{ alignItems: 'flex-start', padding: '8px 0' }}>
              <span className="t2" style={{ flex: 'none' }}>
                {t('ticket.acceptance.files')}
              </span>
              <div
                className="col g4"
                style={{ alignItems: 'flex-end', minWidth: 0, marginLeft: 12 }}
              >
                {check.tests.map((f) => (
                  <span key={f} className="mono f12 t2" style={{ wordBreak: 'break-all' }}>
                    {f}
                  </span>
                ))}
              </div>
            </div>
          ) : null}
        </div>
        <div className="col g6">
          <div className="wb-flabel" style={{ marginBottom: 0 }}>
            {t('ticket.acceptance.runs')}
          </div>
          <div className="wb-acc-group">
            {runRows.map((r) => (
              <div key={r.label} className="wb-kv">
                <span className="t2">{r.label}</span>
                <span
                  className={`wb-tag ${r.result === 'skipped' ? 'is-gray' : r.ok ? 'is-green' : 'is-red'}`}
                >
                  {r.text}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** 接下来: what happens next, and the ways the fixer has (我来接手 · 停止本轮, or 重新开始). */
function NextCard({
  next,
  onTakeover,
  onStop,
  onRestart,
}: {
  next: NonNullable<TicketDetailVM['rail']['next']>;
  onTakeover?: (() => void) | undefined;
  onStop?: (() => Promise<void>) | undefined;
  onRestart?: (() => Promise<void>) | undefined;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  const run = (go: (() => Promise<void>) | undefined) => {
    if (!go || busy) return;
    setBusy(true);
    go()
      .catch(() => {})
      .finally(() => {
        setBusy(false);
        setSure(false);
      });
  };
  const stop = () => (sure ? run(onStop) : setSure(true));
  const stoppedNow = next.now === 'stopped';
  if (stoppedNow ? !onRestart : !onTakeover && !onStop) return null;
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('wb.rail.next')}</div>
      <div className="f12 t2" style={{ lineHeight: 1.7, whiteSpace: 'pre-line' }}>
        {t(`wb.rail.next_${next.now}`, { round: next.round })}
      </div>
      {stoppedNow ? (
        <Button className="wb-next-btn" disabled={busy} onClick={() => run(onRestart)}>
          {t('wb.stop.restart')}
        </Button>
      ) : (
        <div className="row g8 wb-next-row">
          {onTakeover ? <Button onClick={onTakeover}>{t('wb.takeover.btn')}</Button> : null}
          {onStop ? (
            <Button
              disabled={busy}
              onClick={stop}
              style={sure ? { color: 'var(--ink-red)' } : undefined}
            >
              {t(sure ? 'wb.stop.sure' : 'wb.stop.btn')}
            </Button>
          ) : null}
        </div>
      )}
    </Card>
  );
}
