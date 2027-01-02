// 任务页的底栏（docs/10 §17.16 第 24、25 条；定稿图 移动端-项目-看任务、移动端-项目-进行中与发布）：在等谁的一句话、最多一个
// 主按钮、下面一个输入框。按钮是哪个、要带什么、这句话去哪都由服务端定，这里只管照着点。代码、证据这几页和任务页用同一个。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart' hide Key;
import '../core/ai_colleague.dart';
import '../core/change.dart' show attachedProvider;
import '../core/composer.dart';
import '../core/outbox.dart';
import '../core/push.dart' show newUuid;
import '../core/release.dart';
import '../core/release_account.dart' show missingAccount;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/triage.dart';
import '../core/work_detail.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'account_sheet.dart' show askAccount;
import 'ai_colleague_parts.dart';
import 'ai_task_parts.dart' show confirmTaskStop;
import 'outbox_parts.dart' show keepRefusal;
import 'release_page.dart' show watchReleaseVM;
import 'review_dock.dart';
import 'task_second.dart' show doubtsDraft;

class WorkDock extends ConsumerStatefulWidget {
  const WorkDock({super.key, required this.at, this.onLog, this.onSent, this.placeholder});
  final WorkKey at;

  /// 去看执行日志（没过的检查是哪几项）
  final VoidCallback? onLog;

  /// 说出去了：看不见对话的那几页回到任务页
  final VoidCallback? onSent;

  /// 代码页的灰字另有一句
  final String? placeholder;

  @override
  ConsumerState<WorkDock> createState() => _WorkDockState();
}

class _WorkDockState extends ConsumerState<WorkDock> {
  var _busy = false;
  String? _error;

  String get _id => widget.at.id;
  bool get _ticket => widget.at.type == WorkRefType.ticket;
  TicketNotifier get _n => ref.read(ticketProvider(_id).notifier);
  DeliveryNotifier get _d => ref.read(deliveryProvider(_id).notifier);

  /// 做一下，没做成的写在按钮下面；发布的那几步要本人的账号，没有就先配上再接着做
  Future<void> _run(String label, Future<void> Function() act) async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      while (true) {
        try {
          await act();
          break;
        } on ApiFailure catch (f) {
          final connector = missingAccount(f);
          if (!mounted) return;
          if (connector == null) {
            setState(() => _error = f.offline ? l.mLoginServerDown : f.message);
            break;
          }
          if (!await askAccount(context, connector, label) || !mounted) return;
        } on AiRefused catch (e) {
          if (mounted) setState(() => _error = aicError(l, e));
          break;
        }
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
        ref.invalidate(workDetailProvider(widget.at));
      }
    }
  }

  Future<void> _press(WorkDetail w, String label) async {
    final args = w.foot.args;
    String arg(String k) => '${args[k]}';
    switch (w.foot.action?.json) {
      case 'task.agree_plan':
        final session = w.sessionId ?? w.say?.to.id;
        if (session == null) return;
        await _run(label, () async {
          try {
            await ref.read(aiTaskProvider(session).notifier).agree((args['version'] as num).toInt());
          } finally {
            ref
              ..invalidate(aiTaskProvider(session))
              ..invalidate(aiSessionsProvider);
            if (_ticket) ref.invalidate(ticketProvider(_id));
          }
        });
      case 'item.change':
        await _run(label, () async {
          final view = await ref.read(ticketTriageProvider(_id).future);
          final result = view?.latest?.id;
          if (result == null) return _n.reload();
          await ref.read(ticketTriageProvider(_id).notifier).change(result, TriageFieldKey.assignee, arg('value'));
        });
      case 'release.to_test':
        await _run(label, () => _d.startTest((args['round'] as num).toInt()));
      case 'release.approve_merge':
        await _run(label, () => _d.mergeReview(arg('head'), approve: true));
      case 'release.retest':
        await _run(label, () => _d.retest(arg('release_task_id'), pass: true));
      case 'release.approve':
        await _run(label, () => _d.approval(approve: true));
      case 'release.merge_main':
        await _run(label, _d.requestMain);
      case 'release.to_production':
        if (await confirmProduction(context, _id) && mounted) await _run(label, _d.releaseProd);
      case 'release.retry':
        await _run(label, () => _d.retry(arg('node_key')));
      case 'item.platform_done':
        await _run(label, () => _n.platformDone(arg('report')));
      case 'item.hand_in':
        await showHandIn(context, _id);
      case 'item.stop':
        if (await confirmTaskStop(context) && mounted) await _run(label, _n.stop);
      case 'task.stop':
        if (await confirmTaskStop(context) && mounted) {
          await _run(label, () => ref.read(aiSessionProvider(arg('session_id')).notifier).stop());
        }
    }
  }

  /// 通过：检查都过了的一点就过；有没过的、高危的先在浮层里勾过
  Future<void> _approve(TicketRound r, {required bool l2, required String label}) async {
    if (!l2 && r.delivery!.checks.every((x) => x.ok)) return _run(label, () => _n.review(approve: true));
    await showApproveSheet(context, _id, r, l2: l2, onLog: widget.onLog ?? () {});
    if (mounted) ref.invalidate(workDetailProvider(widget.at));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final w = ref.watch(workDetailProvider(widget.at)).value;
    final d = _ticket ? ref.watch(ticketProvider(_id)).value : null;
    // 点的时候还在，才不会做到一半没了
    if (_ticket && (w?.foot.action?.json?.startsWith('release.') ?? false)) ref.watch(deliveryProvider(_id));
    if (_ticket && w?.foot.action?.json == 'item.change') ref.watch(ticketTriageProvider(_id));
    final attached = _ticket ? ref.watch(attachedProvider(_id)) : null;
    final changes = _ticket ? ref.watch(resultChangesProvider(_id)) : const <int, String>{};
    final online = ref.watch(onlineProvider);
    final review = d == null ? null : reviewable(d);
    final action = w?.foot.action;
    // 读到的单子已经不在等审核了：等下一次读到的按钮
    final stale = action?.json == 'item.approve' && review == null;
    final label = w == null || stale ? null : workDoText(l, action);
    final approving = label != null && action!.json == 'item.approve';
    final l2 = approving && review!.delivery!.riskLevel == RiskLevel.l2;
    final noCode = approving && review!.delivery!.diagnosis != null;
    final stop = const ['item.stop', 'task.stop'].contains(action?.json);

    final Widget? button;
    final String? note;
    if (label == null) {
      button = null;
      note = w == null ? null : workNoteText(l, w.foot.note, DateTime.now());
    } else if (approving && !online) {
      button = LockedButton(l.mOfflineReviewLocked, icon: CupertinoIcons.wifi_slash);
      note = null;
    } else if (approving && changes.isNotEmpty) {
      button = CcPrimaryButton(
        label: l.wbResultRedo,
        busy: _busy,
        onPressed: () => unawaited(
          _run(
            l.wbResultRedo,
            () => _n.review(approve: false, comment: redoText(l, review!.delivery!.decisions, changes)),
          ),
        ),
      );
      note = l.wbResultAfterRedo(changes.length);
    } else if (l2 && !d!.mobileL2Approve) {
      button = CcPrimaryButton(
        icon: CupertinoIcons.desktopcomputer,
        label: l.mTkSendToPc,
        secondary: true,
        onPressed: () => unawaited(sendToPc(context, ref, _id)),
      );
      note = l.mTkL2Locked;
    } else if (approving) {
      final pass = noCode
          ? l.wbDiagnosisClose
          : d!.afterApprove?.goes == AfterApproveGoes.main
          ? l.wbResultApproveMain
          : label;
      button = CcPrimaryButton(
        icon: CupertinoIcons.checkmark_alt,
        label: pass,
        busy: _busy,
        onPressed: () => unawaited(_approve(review!, l2: l2, label: pass)),
      );
      note = noCode ? null : afterApproveText(l, d!);
    } else {
      button = CcPrimaryButton(
        label: label,
        busy: _busy,
        secondary: stop,
        onPressed: online ? () => unawaited(_press(w!, label)) : null,
      );
      note = workNoteText(l, w!.foot.note, DateTime.now()) ?? (stop ? l.mTkStopNote : null);
    }
    // 键盘起来以后只留输入框
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    final says = w == null ? d != null : w.say != null;
    final bare = button == null && (note == null || note.isEmpty) && _error == null;
    if (bare && !says) return const SizedBox.shrink();
    final composer = says
        ? _Composer(
            at: widget.at,
            placeholder: widget.placeholder ?? workSayText(l, w?.say?.hint),
            plain: button != null,
            no: button == null ? w?.row.no ?? d?.no : null,
            onSent: widget.onSent,
          )
        : null;
    return Padding(
      padding: EdgeInsets.fromLTRB(10, 0, 10, typing ? 8 : 22),
      child: bare
          ? CcGlass(blur: true, shadow: true, radius: 18, child: composer!)
          : CcGlass(
              blur: true,
              shadow: true,
              radius: CcSize.mBarR,
              padding: const EdgeInsets.all(10),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (!typing) ...[
                    if (note != null && note.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 2, bottom: 8),
                        child: Text(
                          note,
                          textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 12.5, color: c.text2, height: 1.45),
                        ),
                      ),
                    ?button,
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      CcToast(
                        icon: CupertinoIcons.exclamationmark_circle_fill,
                        iconColor: c.inkRed,
                        text: _error!,
                        danger: true,
                      ),
                    ],
                    // 代码里附上了一行：打回时带着它
                    if (attached != null && review != null) ...[
                      const SizedBox(height: 10),
                      AttachedChip(attached, onRemove: () => ref.read(attachedProvider(_id).notifier).set(null)),
                      const SizedBox(height: 8),
                      TintButton(
                        icon: CupertinoIcons.arrow_uturn_left,
                        label: l.mTkReject,
                        onTap: _busy
                            ? null
                            : () => unawaited(showRejectSheet(context, _id, review, words: doubtsDraft(l, review))),
                      ),
                    ],
                    if (composer != null && (button != null || _error != null || attached != null))
                      const SizedBox(height: 10),
                  ],
                  ?composer,
                ],
              ),
            ),
    );
  }
}

/// 底部的输入框：话去哪由服务端定，没联网时先存着（core/outbox.dart）
class _Composer extends ConsumerStatefulWidget {
  const _Composer({required this.at, required this.placeholder, required this.plain, this.no, this.onSent});
  final WorkKey at;
  final String placeholder;
  final bool plain;

  /// 没有主按钮时左边写着是哪件
  final String? no;
  final VoidCallback? onSent;

  @override
  ConsumerState<_Composer> createState() => _ComposerState();
}

class _ComposerState extends ConsumerState<_Composer> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  var _sending = false;

  /// the AI changed the ticket while this was being written
  var _touched = false;

  String get _id => widget.at.id;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() => _touched = _touched && _text.text.trim().isNotEmpty));
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  /// Without network the words wait under the conversation and go out once there is one (core/outbox.dart).
  Future<void> _queue(String v, String id, List<AiRef> refs) async {
    final l = L.of(context);
    if (widget.at.type != WorkRefType.ticket) return showFailure(context, ApiFailure('app.error', l.mLoginServerDown));
    final refused = await ref.read(outboxProvider.notifier).put(_id, v, id: id, refs: refs);
    if (!mounted) return;
    if (refused != null) return showFailure(context, ApiFailure('outbox.refused', keepRefusal(l, refused)));
    _sent();
  }

  void _sent() {
    _text.clear();
    _focus.unfocus();
    ref.read(composerRefProvider(_id).notifier).put(null);
  }

  Future<void> _send() async {
    final v = _text.text.trim();
    if (v.isEmpty || _sending) return;
    final id = newUuid();
    final refs = [?ref.read(composerRefProvider(_id))];
    if (!ref.read(onlineProvider)) return _queue(v, id, refs);
    setState(() => _sending = true);
    try {
      await ref.read(workTalkProvider(widget.at).notifier).ask(v, refs: refs, as: id);
      if (!mounted) return;
      _sent();
      widget.onSent?.call();
    } on ApiFailure catch (f) {
      if (!mounted) return;
      // the network went as it was sent: it waits like the rest
      if (f.offline) return await _queue(v, id, refs);
      await showFailure(context, f);
    } on AiRefused catch (e) {
      if (mounted) await showFailure(context, ApiFailure('app.error', aicError(L.of(context), e)));
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    // 送出去以前它得在
    ref.watch(workTalkProvider(widget.at));
    // words put in from the page; only the input of the page on top takes them
    ref.listen(composerDraftProvider(_id), (_, v) {
      if (v == null || !(ModalRoute.of(context)?.isCurrent ?? true)) return;
      _text.value = TextEditingValue(
        text: v,
        selection: TextSelection.collapsed(offset: v.length),
      );
      _focus.requestFocus();
      ref.read(composerDraftProvider(_id).notifier).taken();
    });
    final at = ref.watch(composerRefProvider(_id));
    ref.listen(composerRefProvider(_id), (_, x) {
      if (x != null && (ModalRoute.of(context)?.isCurrent ?? true)) _focus.requestFocus();
    });
    ref.listen(aiEditsProvider(_id), (_, _) {
      if (_text.text.trim().isNotEmpty) setState(() => _touched = true);
    });
    final online = ref.watch(onlineProvider);
    final can = !_sending && _text.text.trim().isNotEmpty;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_touched)
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 8, 6),
            child: Row(
              children: [
                Icon(CupertinoIcons.sparkles, size: 12, color: c.text3),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(l.wbAiTouched, style: TextStyle(fontSize: 12, color: c.text3)),
                ),
              ],
            ),
          ),
        if (at != null)
          Row(
            children: [
              const SizedBox(width: 8),
              Icon(CupertinoIcons.square_stack_3d_up, size: 13, color: c.inkBlue),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  refLabel(at, l),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13, color: c.text2),
                ),
              ),
              Semantics(
                button: true,
                label: l.uisTakeOff(at.title ?? ''),
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => ref.read(composerRefProvider(_id).notifier).put(null),
                  child: SizedBox.square(
                    dimension: CcSize.mTouch,
                    child: Icon(CupertinoIcons.xmark, size: 13, color: c.text3),
                  ),
                ),
              ),
            ],
          ),
        AicInputBar(
          controller: _text,
          focusNode: _focus,
          placeholder: online ? widget.placeholder : l.mOfflinePlaceholder,
          maxLength: 2000,
          plain: widget.plain,
          lead: widget.no == null
              ? null
              : Container(
                  margin: const EdgeInsets.symmetric(vertical: 6),
                  padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(9)),
                  child: Text(
                    widget.no!,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text2),
                  ),
                ),
          onSubmitted: () => unawaited(_send()),
          button: AicSendButton(
            label: l.wbAiSend,
            plain: widget.plain,
            busy: _sending,
            lit: can,
            onTap: can ? () => unawaited(_send()) : null,
          ),
        ),
      ],
    );
  }
}

/// 「发布到正式环境？」：要发哪几个服务、各到哪一版，点「发布」才发（第 24 条）
Future<bool> confirmProduction(BuildContext context, String id) async =>
    await showCupertinoModalPopup<bool>(
      context: context,
      builder: (_) => _ProductionSheet(id: id),
    ) ??
    false;

class _ProductionSheet extends ConsumerWidget {
  const _ProductionSheet({required this.id});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final vm = watchReleaseVM(ref, id, l, null);
    final d = ref.watch(deliveryProvider(id)).value;
    final live = d?.environments.where((x) => x.tier == 'production').firstOrNull?.liveVersion;
    final to = d?.releaseTasks.lastOrNull;
    final units = [
      if (vm?.bundle case final b?)
        for (final u in b.units) (u.name, u.ver)
      else if (to != null)
        (to.repo, [?live, to.version].join(' → ')),
    ];
    final missing = [
      for (final g in vm?.gates ?? const <({String label, bool ok})>[])
        if (!g.ok) g.label,
    ];
    return CcSheet(
      children: [
        Text(
          l.mTkProdTitle,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 6),
        Text(
          l.workNoteProduction,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 14, color: c.text2),
        ),
        const SizedBox(height: 14),
        if (vm == null)
          const Padding(padding: EdgeInsets.all(20), child: CupertinoActivityIndicator())
        else if (units.isNotEmpty)
          CcCard(children: [for (final (i, (name, ver)) in units.indexed) CcKv('${i + 1}  $name', ver, mono: true)]),
        if (vm != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
            child: Text(
              [
                missing.isEmpty ? l.mRelGatesOk : l.mRelGatesMissing(missing.join(l.obListSep)),
                if (vm.prod.merges) l.relGateMainWithProd,
              ].join(' · '),
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12.5, color: c.text3),
            ),
          ),
        const SizedBox(height: 16),
        Row(
          children: [
            Expanded(
              child: CcPrimaryButton(
                label: l.obCancel,
                secondary: true,
                onPressed: () => Navigator.of(context).pop(false),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: CcPrimaryButton(
                label: l.mTkProdGo,
                onPressed: vm == null ? null : () => Navigator.of(context).pop(true),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

/// 「交给 AI 检查」：本人改好推上去了，写清根因、改了什么、怎么试的
Future<void> showHandIn(BuildContext context, String id) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _HandInSheet(id: id),
);

class _HandInSheet extends ConsumerStatefulWidget {
  const _HandInSheet({required this.id});
  final String id;

  @override
  ConsumerState<_HandInSheet> createState() => _HandInSheetState();
}

class _HandInSheetState extends ConsumerState<_HandInSheet> {
  final _all = [for (var i = 0; i < 3; i++) TextEditingController()];
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final x in _all) {
      x.addListener(() => setState(() {}));
    }
  }

  @override
  void dispose() {
    for (final x in _all) {
      x.dispose();
    }
    super.dispose();
  }

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final [cause, summary, tried] = [for (final x in _all) x.text.trim()];
    try {
      await ref
          .read(ticketProvider(widget.id).notifier)
          .handIn(SelfDeliveryRequest(rootCause: cause, summary: summary, verification: tried));
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    ref.watch(ticketProvider(widget.id));
    final ready = _all.every((x) => x.text.trim().isNotEmpty);
    return CcSheet(
      children: [
        Text(
          l.workDoItemHandIn,
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 4),
        Text(l.mTkHandInSub, style: TextStyle(fontSize: 13, color: c.text3, height: 1.5)),
        for (final (i, (name, hint)) in [
          (l.wbTakeoverRootCause, l.wbTakeoverRootCauseHint),
          (l.wbTakeoverSummary, l.wbTakeoverSummaryHint),
          (l.wbTakeoverVerification, l.wbTakeoverVerificationHint),
        ].indexed) ...[
          const SizedBox(height: 14),
          Text(
            name,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
          ),
          const SizedBox(height: 6),
          CupertinoTextField(
            controller: _all[i],
            autofocus: i == 0,
            minLines: 2,
            maxLines: 5,
            maxLength: 2000,
            placeholder: hint,
            padding: const EdgeInsets.all(12),
            style: TextStyle(fontSize: 15, color: c.text, height: 1.45),
            placeholderStyle: TextStyle(fontSize: 15, color: c.text3, height: 1.45),
            decoration: BoxDecoration(
              color: c.glass2,
              borderRadius: BorderRadius.circular(CcSize.rXl),
              border: Border.all(color: c.stroke),
            ),
          ),
        ],
        const SizedBox(height: 16),
        CcPrimaryButton(label: l.workDoItemHandIn, busy: _busy, onPressed: ready ? () => unawaited(_go()) : null),
        if (_error != null) CcErrorText(_error!),
      ],
    );
  }
}
