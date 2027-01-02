// The open ticket's release tab on the delivery API (P6b): the tab's panel and rail follow the server
// while the tab is open, every action goes through the server's ActionGate, and an action that needs
// the caller's own account (409 delivery.account_missing) asks for it right there and then continues
// (design PC-第一次发布-配账号).
import type {
  DeliveryView,
  Me,
  PersonalAccountRow,
  ReleaseStage,
  TicketDetail,
  StartTestReleaseRequest,
  WorkMainAction,
} from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import {
  AccountDialog,
  LaterWait,
  RejectDialog,
  releaseTab,
  type ReleaseActions,
  type ReleaseVM,
  type useAlways,
} from '@cloudcraft/workbench-ui';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, deliveryCalls } from './api.ts';
import { aboutTicket, type Live } from './live.ts';

type Pending = { connectorId: string; action: string; run: () => Promise<unknown> } | null;

export function useReleaseTab(o: {
  ws: string;
  me: Me;
  live: Live;
  detail: TicketDetail | null;
  active: boolean;
  /** the ticket changed (a send-back starts the next round): reload the list and the conversation */
  onChanged: () => void;
  /** the Dock opens one round and one environment of it; the ticket tab shows the one under way */
  roundNo?: number;
  stage?: ReleaseStage;
  /** the Dock draws the round, environment and state in its own header */
  bare?: boolean;
  /** 任务页最下面那一个按钮现在是哪一步：面板里同一步的按钮就不放了，右边那栏接在下面 */
  foot?: WorkMainAction | null;
  /** 看回滚详情 ›: open the emergency rollback page on a rollback (absent when its plugin is off) */
  onRollback?: ((id: string) => void) | null;
  /** 进入工单看第 N 轮 ›: the ticket's conversation */
  onOpenTicket?: (() => void) | null;
  /** 看改动 ›: the ticket's change */
  onOpenChange?: (() => void) | null;
  /** workspace connectors so MR links name the actual code platform */
  connectors?: { id: string; name: string }[];
  /** closes the approved ticket from the single-trunk delivery rail */
  onComplete?: ((confirmed: boolean) => Promise<void>) | null;
  /** 重新开一轮: opens its dialog */
  onReopen?: (() => void) | null;
  /** 去设置 · 执行器 ›: opens Settings → Executors */
  onOpenExecutors?: (() => void) | null;
  /** 去设置 ›: opens Settings → Projects on this project */
  onOpenProject?: ((projectId: string) => void) | null;
  /** the name of the ticket's project */
  place: string;
  /** 复测打回时勾了「以后都这样」 */
  onAlways: ReturnType<typeof useAlways>['remember'];
}): {
  panel: ReactNode;
  rail: ReactNode;
  dialogs: ReactNode;
  vm: ReleaseVM | null;
  busy: boolean;
  /** 最下面那个按钮点了什么：交回去的是服务端给的那几样；选过的测试负责人照这里选的 */
  press: (action: WorkMainAction, args: Record<string, unknown>, label: string) => void;
} {
  const t = useT();
  const tab = releaseTab.use(o.active);
  const calls = useMemo(() => deliveryCalls(o.ws), [o.ws]);
  const ticketId = o.detail?.id ?? null;
  const [view, setView] = useState<DeliveryView | null>(null);
  const [accounts, setAccounts] = useState<PersonalAccountRow[]>([]);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [tester, setTester] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  // 发测试没收到回应：再点还是同一个编号，不会发两遍
  const unsettled = useRef<{ about: string; key: string } | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [reject, setReject] = useState<
    { kind: 'mr' } | { kind: 'approval'; step: string } | { kind: 'test'; task: string } | null
  >(null);

  // an answer for a ticket (or round) that is no longer open is dropped
  const { roundNo } = o;
  const key = ticketId ? `${ticketId}:${roundNo ?? ''}` : null;
  const openKey = useRef(key);
  openKey.current = key;
  const load = useCallback(async () => {
    if (!ticketId) return;
    const asked = `${ticketId}:${roundNo ?? ''}`;
    const v = await calls.view(ticketId, roundNo);
    if (asked === openKey.current) setView(v);
  }, [calls, ticketId, roundNo]);
  useEffect(() => {
    setView(null);
    setTester(null);
    setError(null);
  }, [key]);
  const { live } = o;
  useEffect(() => {
    if (!o.active || !ticketId) return;
    return live.follow(load, aboutTicket(ticketId));
  }, [o.active, ticketId, load, live]);
  const loadAccounts = useCallback(() => calls.accounts().then(setAccounts), [calls]);
  useEffect(() => {
    if (!o.active) return;
    void loadAccounts().catch(() => {});
    void calls.members().then(setMembers);
  }, [o.active, calls, loadAccounts]);

  /** Runs an action; a missing personal account opens the dialog and the action continues after it. */
  const act = async (action: string, run: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await run();
      await load();
      o.onChanged();
    } catch (e) {
      const ids =
        (e instanceof ApiError && e.code === 'delivery.account_missing'
          ? (e.data?.connector_ids as string[] | undefined)
          : undefined) ?? [];
      if (ids[0]) {
        await loadAccounts().catch(() => {});
        setPending({ connectorId: ids[0], action, run });
      } else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const id = ticketId ?? '';
  const startOnce = async (body: StartTestReleaseRequest) => {
    const about = JSON.stringify([id, body]);
    if (unsettled.current?.about !== about) unsettled.current = { about, key: crypto.randomUUID() };
    try {
      await calls.startTest(id, body, unsettled.current.key);
      unsettled.current = null;
    } catch (e) {
      if (e instanceof ApiError) unsettled.current = null;
      throw e;
    }
  };
  const press = (action: WorkMainAction, args: Record<string, unknown>, label: string) => {
    const { detail } = o;
    if (!detail) return;
    const run: Partial<Record<WorkMainAction, () => Promise<unknown>>> = {
      'release.to_test': () => {
        const who = tester ?? view?.tester_id;
        return startOnce({
          round_no: Number(args.round ?? detail.current_round),
          ...(who ? { tester_id: who } : {}),
        });
      },
      'release.approve_merge': () =>
        calls.reviewMerge(id, {
          decision: 'approve',
          expected_head_sha: String(args.head ?? ''),
        }),
      'release.retest': async () => {
        const records = (view ?? (await calls.view(id))).test_records;
        const one =
          args.release_task_id ?? records.find((x) => x.result === 'pending')?.release_task_id;
        await calls.retest(id, { decision: 'pass', release_task_id: String(one ?? '') });
      },
      'release.approve': () => calls.approve(id, { decision: 'approve' }),
      'release.merge_main': () => calls.requestMain(id),
      'release.to_production': () => calls.releaseProd(id),
      'release.retry': () => calls.retry(id, String(args.node_key ?? '')),
    };
    if (run[action]) void act(label, run[action]);
  };
  if (!o.detail || !view || view.ticket_id !== o.detail.id || !tab.value)
    return {
      // 点了按钮、还没读到就没成的，先把原因写出来
      panel: error ? (
        <div className="wb-err wb-rel">{error}</div>
      ) : o.active ? (
        <LaterWait failed={tab.failed} />
      ) : null,
      rail: null,
      dialogs: null,
      vm: null,
      busy,
      press,
    };
  const { BundlePanel, ReleasePanel, ReleaseRail, releaseVM, SideCard } = tab.value;
  const vm = releaseVM(view, {
    ticket: o.detail,
    me: o.me.id,
    accounts,
    ...(o.connectors ? { connectors: o.connectors } : {}),
    members,
    tester,
    t,
    ...(o.stage ? { stage: o.stage } : {}),
  });
  const round = view.flow?.round_no ?? o.detail.current_round;
  const startLabel =
    vm.side.kind === 'tester' && vm.side.start ? vm.side.start.label : t('rel.prod');
  const a: ReleaseActions = {
    below: o.foot ?? null,
    busy,
    error,
    onTester: setTester,
    onStart: () =>
      act(startLabel, () =>
        startOnce({
          round_no: o.detail!.current_round,
          ...((tester ?? view.tester_id) ? { tester_id: (tester ?? view.tester_id)! } : {}),
        }),
      ),
    onApproveMr: () =>
      act(t('rel.review.approve'), () =>
        calls.reviewMerge(id, { decision: 'approve', expected_head_sha: vm.reviewHead ?? '' }),
      ),
    onRejectMr: () => setReject({ kind: 'mr' }),
    onRetry: () =>
      act(vm.side.kind === 'retry' ? vm.side.label : '', () => calls.retry(id, vm.retryKey ?? '')),
    onPluginStep: (key, done) =>
      act(t(done ? 'rv.log.already_done' : 'release.plugin.retry'), () =>
        calls.retry(id, key, done),
      ),
    onPass: (task) =>
      act(t('rel.rec.pass'), () => calls.retest(id, { decision: 'pass', release_task_id: task })),
    onRejectTest: (task) => setReject({ kind: 'test', task }),
    onApprove: () => act(t('rel.rec.pass'), () => calls.approve(id, { decision: 'approve' })),
    onRejectApproval: () =>
      setReject({ kind: 'approval', step: vm.side.kind === 'approval' ? vm.side.title : '' }),
    onRequestMain: () => act(t('rel.main_request'), () => calls.requestMain(id)),
    onReleaseProd: () => act(t('rel.prod'), () => calls.releaseProd(id)),
    ...(o.onRollback ? { onRollback: o.onRollback } : {}),
    ...(o.onOpenTicket ? { onOpenTicket: o.onOpenTicket } : {}),
    ...(o.onOpenChange ? { onOpenChange: o.onOpenChange } : {}),
    ...(o.onComplete ? { onComplete: o.onComplete } : {}),
    ...(o.onReopen && o.detail?.reopen
      ? { reopen: { outdated: o.detail.reopen.outdated, onOpen: o.onReopen } }
      : {}),
    ...(o.onOpenExecutors ? { onOpenExecutors: o.onOpenExecutors } : {}),
    ...(o.onOpenProject && o.detail
      ? { onOpenProject: () => o.onOpenProject!(o.detail!.project_id) }
      : {}),
    onAccount: (which) => {
      const c =
        which === 'provider' ? view.config?.provider_connector_id : view.config?.code_connector_id;
      if (c) setEdit(c);
    },
  };

  const dialogAccount = (connectorId: string) =>
    accounts.find((x) => x.connector_id === connectorId) ?? null;
  const pendingAccount = pending ? dialogAccount(pending.connectorId) : null;
  const editAccount = edit ? dialogAccount(edit) : null;
  const purpose = (x: PersonalAccountRow) => (x.category === 'release' ? 'release' : 'merge');
  const testerName = view.people[tester ?? view.tester_id ?? ''] ?? '';
  const sha = o.detail.rounds.find((r) => r.round_no === round)?.delivery?.repos[0]?.head_sha;

  const dialogs = (
    <>
      {pending && pendingAccount ? (
        <AccountDialog
          account={pendingAccount}
          purpose={purpose(pendingAccount)}
          action={pending.action}
          footnote={
            testerName && purpose(pendingAccount) === 'release'
              ? t('rel.acct.footnote', { who: testerName })
              : undefined
          }
          onClose={() => setPending(null)}
          onSave={async (credential) => {
            await calls.saveAccount(pending.connectorId, credential);
            await loadAccounts();
            const next = pending;
            setPending(null);
            await act(next.action, next.run);
          }}
        />
      ) : null}
      {edit && editAccount ? (
        <AccountDialog
          account={editAccount}
          purpose={purpose(editAccount)}
          onClose={() => setEdit(null)}
          onSave={async (credential) => {
            await calls.saveAccount(edit, credential);
            await loadAccounts();
            await load();
            setEdit(null);
          }}
        />
      ) : null}
      {reject ? (
        <RejectDialog
          title={
            reject.kind === 'mr'
              ? t('rel.review.reject_title')
              : reject.kind === 'approval'
                ? t('rel.approval.reject_title', { step: reject.step })
                : t('rel.rec.reject_title', {
                    version:
                      view.test_records.find((r) => r.release_task_id === reject.task)?.version ??
                      '',
                  })
          }
          ticketNo={o.detail.no}
          round={round}
          sha={sha?.slice(0, 7) ?? ''}
          restart={view.restart}
          {...(reject.kind === 'test' ? { place: o.place } : {})}
          onClose={() => setReject(null)}
          onSubmit={async (v) => {
            const from = v.restart_from ? { restart_from: v.restart_from } : {};
            if (reject.kind === 'mr')
              await calls.reviewMerge(id, {
                decision: 'reject',
                expected_head_sha: vm.reviewHead ?? '',
                comment: v.comment,
                ...from,
              });
            else if (reject.kind === 'approval')
              await calls.approve(id, { decision: 'reject', comment: v.comment, ...from });
            else
              await calls.retest(id, {
                decision: 'reject',
                release_task_id: reject.task,
                comment: v.comment,
                ...from,
              });
            if (v.always)
              o.onAlways({ text: v.comment, projectId: o.detail!.project_id, ticketId: id });
            setReject(null);
            await load();
            o.onChanged();
          }}
        />
      ) : null}
    </>
  );
  // the Dock opens a bundle on its own page (design PC-大包明细): the action card sits beside it
  const bundlePage = o.bare && vm.bundle;
  return {
    panel: bundlePage ? (
      <BundlePanel vm={vm} a={a} side={<SideCard vm={vm} a={a} />} />
    ) : (
      <ReleasePanel
        vm={vm}
        a={a}
        bare={o.bare}
        after={o.bare ? undefined : <ReleaseRail vm={vm} a={a} inside />}
      />
    ),
    rail: bundlePage || !o.bare ? null : <ReleaseRail vm={vm} a={a} />,
    dialogs,
    vm,
    busy,
    press,
  };
}
