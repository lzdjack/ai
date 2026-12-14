// What the AI colleague's pages share (定稿图 `移动端` screen 1, `移动端-AI同事-话题与任务` screen 3): one session's
// conversation and the input under it. What each item shows follows the computer's AiConversation
// (packages/workbench-ui/src/ai-colleague.tsx); where the two differ, the computer is right.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart' show ccAiTones;

const _white = Color(0xFFFFFFFF);

/// Why a command or an answer to a card did not go through, in the reader's words.
String aicError(L l, Object e) => switch (e) {
  AiRefused(reason: 'turn_changed') => l.aicRefusedTurnChanged,
  AiRefused(reason: 'already_read') => l.aicRefusedAlreadyRead,
  AiRefused(reason: 'not_found') => l.aicRefusedNotFound,
  AiRefused(reason: 'not_read_only') => l.aicRefusedNotReadOnly,
  AiRefused(reason: 'busy') => l.aicRefusedBusy,
  ApiFailure(offline: true) => l.mLoginServerDown,
  _ => l.aicRefusedOther,
};

/// `.aid`: the AI colleague's mark before a line.
class AicMark extends StatelessWidget {
  const AicMark({super.key, this.size = 22});
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * .32),
        gradient: LinearGradient(colors: [c.blue, c.purple], begin: Alignment.topLeft, end: Alignment.bottomRight),
      ),
      child: Icon(CupertinoIcons.sparkles, size: size * .55, color: _white),
    );
  }
}

/// `.orb`: the AI colleague's round mark (第一次打开).
class AicOrb extends StatelessWidget {
  const AicOrb({super.key, this.size = 60});
  final double size;

  @override
  Widget build(BuildContext context) => Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      shape: BoxShape.circle,
      gradient: SweepGradient(colors: [...ccAiTones, ccAiTones.first]),
    ),
    child: Icon(CupertinoIcons.sparkles, size: size * .43, color: _white),
  );
}

/// `AI 同事 · 14:11`
class AicLine extends StatelessWidget {
  const AicLine(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Row(
    children: [
      const AicMark(),
      const SizedBox(width: 8),
      Expanded(
        child: Text(text, style: TextStyle(fontSize: 12, color: context.cc.text3)),
      ),
    ],
  );
}

/// `.ubub`: the caller's words, at the right.
/// 「代码改动 · group-list.tsx 第 42–46 行 · 第 2 轮」 (ai-refs.tsx refLabel)
String refLabel(AiRef r, L l) {
  String place() {
    final x = r.location;
    if (r.kind == AiRefKind.code && x != null) {
      final file = x.path.split('/').last;
      if (x.line == null) return l.aiRefCodeRemoved(file);
      return x.endLine != null ? l.aiRefCodeLines(file, x.line!, x.endLine!) : l.aiRefCodeLine(file, x.line!);
    }
    if (r.kind == AiRefKind.log) return l.aiRefLog(r.attemptNo ?? 1, r.stepTitle ?? r.stepKey ?? '');
    if (r.kind == AiRefKind.skill) return r.title ?? '';
    return switch (r.setupStep) {
      AiRefSetupStep.repos => l.aiRefSetup(2, l.obS2Name),
      AiRefSetupStep.envs => l.aiRefSetup(3, l.obS3Name),
      AiRefSetupStep.check => l.aiRefSetup(4, l.obS4Name),
      _ => l.aiRefSetup(1, l.obS1Name),
    };
  }

  final kind = switch (r.kind) {
    AiRefKind.code => l.aiRefKindCode,
    AiRefKind.log => l.aiRefKindLog,
    AiRefKind.skill => l.aiRefKindSkill,
    _ => l.aiRefKindSetup,
  };
  return [kind, place(), if (r.roundNo != null) l.aiRefRound(r.roundNo!)].where((x) => x.isNotEmpty).join(' · ');
}

/// The reference above the caller's words in a topic (ai-refs.tsx RefQuote): what it is, and the lines asked about.
class AicRefQuote extends StatelessWidget {
  const AicRefQuote(this.r, {super.key});
  final AiRef r;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final text = r.kind == AiRefKind.code ? (r.location?.text ?? '') : '';
    final lines = text.isEmpty ? const <String>[] : text.split('\n');
    final icon = switch (r.kind) {
      AiRefKind.code => CupertinoIcons.chevron_left_slash_chevron_right,
      AiRefKind.log => CupertinoIcons.square_list,
      AiRefKind.skill => CupertinoIcons.doc_text,
      _ => CupertinoIcons.square_stack_3d_up,
    };
    return FractionallySizedBox(
      widthFactor: .78,
      alignment: Alignment.centerRight,
      child: Container(
        padding: const EdgeInsets.fromLTRB(11, 8, 11, 8),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: c.stroke),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(icon, size: 12, color: c.text3),
                const SizedBox(width: 6),
                Text(
                  l.aiRefHead,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    refLabel(r, l),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ),
              ],
            ),
            if (lines.isNotEmpty) ...[
              const SizedBox(height: 6),
              for (final x in lines.take(6))
                Text(
                  x,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontFamily: 'Menlo', color: c.text2, height: 1.5),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class AicBubble extends StatelessWidget {
  const AicBubble(this.text, {super.key, this.dim = false});
  final String text;

  /// still waiting in line
  final bool dim;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Align(
      alignment: Alignment.centerRight,
      child: FractionallySizedBox(
        widthFactor: .78,
        alignment: Alignment.centerRight,
        child: Align(
          alignment: Alignment.centerRight,
          child: Opacity(
            opacity: dim ? .7 : 1,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
              decoration: BoxDecoration(
                borderRadius: const BorderRadius.only(
                  topLeft: Radius.circular(18),
                  topRight: Radius.circular(18),
                  bottomLeft: Radius.circular(18),
                  bottomRight: Radius.circular(6),
                ),
                gradient: LinearGradient(
                  colors: [c.btnPriBg, c.btnPriActive],
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                ),
              ),
              child: Text(text, style: const TextStyle(fontSize: 14.5, color: _white, height: 1.4)),
            ),
          ),
        ),
      ),
    );
  }
}

/// A card waiting for the caller (06 §16.10): what would be done, written by the system; 取消 / 确认. Only the first
/// answer counts, from the phone or the computer; a card the phone may not answer says to confirm it there.
class AicCard extends StatefulWidget {
  const AicCard({super.key, required this.card, required this.onDecide});
  final AiApprovalCard card;

  /// null: the answer counted; otherwise what to say instead
  final Future<String?> Function(bool approve) onDecide;

  @override
  State<AicCard> createState() => _AicCardState();
}

class _AicCardState extends State<AicCard> {
  var _busy = false;
  String? _note;

  Future<void> _go(bool approve) async {
    setState(() {
      _busy = true;
      _note = null;
    });
    final l = L.of(context);
    try {
      final note = await widget.onDecide(approve);
      if (mounted) setState(() => _note = note);
    } on Object catch (e) {
      if (mounted) setState(() => _note = aicError(l, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final p = widget.card;
    final left = (DateTime.parse(p.expiresAt).difference(DateTime.now()).inSeconds / 60).round().clamp(0, 1 << 30);
    final valid = left >= 120 ? l.aicCardValidH((left / 60).round()) : l.aicCardValidM(left < 1 ? 1 : left);
    Widget button(String label, bool approve, int flex) => Expanded(
      flex: flex,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _busy ? null : () => unawaited(_go(approve)),
        child: Container(
          height: 40,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            color: approve ? null : c.fill,
            gradient: approve
                ? LinearGradient(
                    colors: [c.btnPriBg, c.btnPriActive],
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                  )
                : null,
          ),
          child: Text(
            label,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: approve ? _white : c.text),
          ),
        ),
      ),
    );
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: tint(c.blue, .35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Text(
                  p.description,
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w700, color: c.text, height: 1.4),
                ),
              ),
              const SizedBox(width: 8),
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text(valid, style: TextStyle(fontSize: 11, color: c.text3)),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            _note ?? (p.mobileAllowed ? l.aicCardNote : l.mAicCardPc),
            style: TextStyle(fontSize: 13, color: _note != null || !p.mobileAllowed ? c.inkOrange : c.text2),
          ),
          if (p.mobileAllowed) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                button(l.aicCardDeny, false, 10),
                const SizedBox(width: 8),
                button(l.aicCardApprove, true, 14),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// What to say after answering a card; null when the answer counted (the computer's decidedNote).
String? decidedNote(AiApprovalOutcome out, L l) {
  final by = out.decidedByName;
  return switch (out.status) {
    AiApprovalOutcomeStatus.done => null,
    AiApprovalOutcomeStatus.approved when by != null => l.aicCardByApproved(by),
    AiApprovalOutcomeStatus.denied when by != null => l.aicCardByDenied(by),
    AiApprovalOutcomeStatus.approved => l.aicCardGoneApproved,
    AiApprovalOutcomeStatus.denied => l.aicCardGoneDenied,
    AiApprovalOutcomeStatus.expired => l.aicCardGoneExpired,
    AiApprovalOutcomeStatus.voided => l.aicCardGoneVoided,
    AiApprovalOutcomeStatus.notAllowed => l.aicCardGoneNotAllowed,
    _ => l.aicCardGoneOther,
  };
}

String _tool(L l, String name) => switch (name) {
  'find_tickets' => l.aicToolFindTickets,
  'read_ticket' => l.aicToolReadTicket,
  'list_releases' => l.aicToolListReleases,
  'intake_status' => l.aicToolIntakeStatus,
  'send_back' => l.aicToolSendBack,
  'tell_bot' => l.aicToolTellBot,
  'search_tools' => l.aicToolSearchTools,
  'plugin_read' => l.aicToolPluginRead,
  'plugin_act' => l.aicToolPluginAct,
  'search_history' => l.aicToolSearchHistory,
  'start_topic' => l.aicToolStartTopic,
  _ => l.aicToolOther,
};

/// Under an answer: which of the caller's words it answers (重答, versions); only under the last part of one answer.
typedef _AnswerEnd = ({AiItem? user, int forkAt});

Map<int, _AnswerEnd> _answerEnds(List<AiItem> items) {
  final out = <int, _AnswerEnd>{};
  AiItem? user;
  AiItem? last;
  void close() {
    if (last != null) out[last!.id] = (user: user, forkAt: last!.id);
    last = null;
  }

  for (final x in items) {
    switch (x.kind) {
      case AiItemKind.user:
        close();
        user = x;
      case AiItemKind.assistant:
        last = x;
      case AiItemKind.segment:
        close();
        user = null;
      default:
    }
  }
  close();
  return out;
}

/// One session's conversation, newest at the bottom; it scrolls up for what came before.
class AicFeed extends ConsumerStatefulWidget {
  const AicFeed({super.key, required this.sessionId, required this.onForked, this.hello = false, this.bottom = 0});
  final String sessionId;
  final void Function(String id) onForked;

  /// the main conversation: an empty one says who the AI colleague is
  final bool hello;

  /// room left under the last item (the input and the tab bar over it)
  final double bottom;

  @override
  ConsumerState<AicFeed> createState() => _AicFeedState();
}

class _AicFeedState extends ConsumerState<AicFeed> {
  String? _error;

  AiSessionNotifier get _n => ref.read(aiSessionProvider(widget.sessionId).notifier);

  Future<void> _run(Future<void> Function() fn) async {
    final l = L.of(context);
    setState(() => _error = null);
    try {
      await fn();
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, e));
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(aiSessionProvider(widget.sessionId));
    final d = v.detail;
    final items = d?.items ?? const <AiItem>[];
    final ends = _answerEnds(items);
    final now = DateTime.now();
    final running = v.running;
    final small = TextStyle(fontSize: 12, color: c.text3);
    Widget act(IconData icon, String label, VoidCallback? onTap) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 12, color: onTap == null ? tint(c.text3, .5) : c.text3),
            const SizedBox(width: 4),
            Text(label, style: small.copyWith(color: onTap == null ? tint(c.text3, .5) : c.text3)),
          ],
        ),
      ),
    );
    Widget divider(String text, {VoidCallback? onTap}) => GestureDetector(
      onTap: onTap,
      child: Row(
        children: [
          Expanded(child: Container(height: 1, color: c.hair)),
          const SizedBox(width: 10),
          Flexible(
            flex: 4,
            child: Text(
              text,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 11.5, color: c.text3),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(child: Container(height: 1, color: c.hair)),
        ],
      ),
    );
    final say = TextStyle(fontSize: 14.5, color: c.text, height: 1.6);
    final flow = <Widget>[
      if (v.failed && d == null) Text(l.aicFailed, style: TextStyle(fontSize: 13, color: c.text3)),
      if (d != null && d.hasMore && items.firstOrNull?.kind != AiItemKind.compaction)
        Center(
          child: CupertinoButton(
            padding: EdgeInsets.zero,
            minimumSize: const Size(0, CcSize.mTouch),
            onPressed: () => unawaited(_run(_n.older)),
            child: Text(l.aicOlder, style: TextStyle(fontSize: 12, color: c.inkBlue)),
          ),
        ),
      if (widget.hello && d != null && items.isEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 40),
          child: Column(
            children: [
              const AicMark(size: 52),
              const SizedBox(height: 12),
              Text(
                l.aicHello,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 4),
              Text(
                l.aicHelloSub,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13, color: c.text3),
              ),
            ],
          ),
        ),
      for (final x in items)
        switch (x.kind) {
          AiItemKind.segment => divider(x.text),
          AiItemKind.compaction => divider(
            l.aicCompacted(x.covered ?? 0),
            onTap: d!.hasMore ? () => unawaited(_run(_n.older)) : null,
          ),
          AiItemKind.user => Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              for (final r in x.refs ?? const <AiRef>[]) ...[AicRefQuote(r), const SizedBox(height: 6)],
              AicBubble(x.text),
            ],
          ),
          AiItemKind.tool => Row(
            children: [
              Icon(
                x.tool?.failed ?? false ? CupertinoIcons.exclamationmark_triangle : CupertinoIcons.checkmark_alt,
                size: 12,
                color: x.tool?.failed ?? false ? c.inkOrange : c.text3,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  '${_tool(l, x.tool?.name ?? '')}${x.tool?.failed ?? false ? ' · ${l.aicToolFailed}' : ''}',
                  style: small,
                ),
              ),
            ],
          ),
          AiItemKind.turnEnd when x.end != null => Row(
            children: [
              Icon(CupertinoIcons.exclamationmark_triangle, size: 12, color: c.inkOrange),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  [
                    aicEndReason(l, x.end!.reason),
                    if (x.end!.calls.where((k) => k.outcome == AiCallOutcome.notRun).length case final n when n > 0)
                      l.aicEndNotRun(n),
                    if (x.end!.calls.where((k) => k.outcome == AiCallOutcome.inDoubt).length case final n when n > 0)
                      l.aicEndInDoubt(n),
                  ].join(' · '),
                  style: small.copyWith(color: c.inkOrange),
                ),
              ),
            ],
          ),
          AiItemKind.assistant => Builder(
            builder: (_) {
              final e = ends[x.id];
              final u = e?.user;
              final ver = u?.versions;
              final readOnly = u?.readOnly ?? false;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AicLine(
                    [
                      l.aicWho,
                      if (x.at != null) shortTime(x.at!, l, now),
                      if (ver != null) l.aicVersion(ver.at),
                    ].join(' · '),
                  ),
                  const SizedBox(height: 8),
                  Text.rich(
                    TextSpan(
                      text: x.text,
                      children: [
                        if (x.aborted ?? false)
                          TextSpan(
                            text: ' ${l.aicAborted}',
                            style: TextStyle(color: c.text3),
                          ),
                      ],
                    ),
                    style: say,
                  ),
                  if (e != null)
                    Wrap(
                      spacing: 12,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (ver != null && u != null)
                          Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              act(
                                CupertinoIcons.chevron_left,
                                '',
                                running || ver.at <= 1
                                    ? null
                                    : () => unawaited(_run(() => _n.selectAttempt(u.id, ver.at - 1))),
                              ),
                              Text('${ver.at} / ${ver.of}', style: small),
                              act(
                                CupertinoIcons.chevron_right,
                                '',
                                running || ver.at >= ver.of
                                    ? null
                                    : () => unawaited(_run(() => _n.selectAttempt(u.id, ver.at + 1))),
                              ),
                            ],
                          ),
                        if (readOnly)
                          act(
                            CupertinoIcons.refresh,
                            l.aicActRegenerate,
                            running ? null : () => unawaited(_run(() => _n.regenerate(u!.id))),
                          ),
                        act(
                          CupertinoIcons.arrow_branch,
                          l.aicActFork,
                          () => unawaited(_run(() async => widget.onForked(await _n.fork(e.forkAt)))),
                        ),
                        if (u != null && !readOnly) Text(l.aicActNoRegenerate, style: small),
                      ],
                    ),
                ],
              );
            },
          ),
          _ => const SizedBox.shrink(),
        },
      if (running)
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AicLine(l.aicAnswering),
            const SizedBox(height: 8),
            if (v.streaming?.text.isNotEmpty ?? false)
              Text(v.streaming!.text, style: v.streaming!.live ? say : say.copyWith(color: c.text3))
            else
              Row(
                children: [
                  const CupertinoActivityIndicator(radius: 6),
                  const SizedBox(width: 6),
                  Text(v.turnWaiting ? l.aicWaitingCard : l.aicThinking, style: small),
                ],
              ),
            if (v.streaming != null && !v.streaming!.live) ...[
              const SizedBox(height: 6),
              Row(
                children: [
                  CupertinoActivityIndicator(radius: 6, color: c.inkOrange),
                  const SizedBox(width: 6),
                  Text(
                    l.aicRetrying,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkOrange),
                  ),
                ],
              ),
            ],
          ],
        ),
      for (final p in d?.approvals ?? const <AiApprovalCard>[])
        AicCard(
          key: ValueKey(p.id),
          card: p,
          onDecide: (approve) async => decidedNote(await _n.decide(p.id, approve), l),
        ),
      for (final q in d?.queued ?? const <AiQueued>[])
        Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            AicBubble(q.text, dim: true),
            const SizedBox(height: 4),
            Text.rich(
              TextSpan(
                children: [
                  if (q.clientMsgId case final id?) ...[
                    TextSpan(text: '${l.mAicQueuedLead} '),
                    WidgetSpan(
                      alignment: PlaceholderAlignment.middle,
                      child: GestureDetector(
                        onTap: () => unawaited(_run(() => _n.withdraw(id))),
                        child: Text(
                          l.aicWithdraw,
                          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: c.inkBlue),
                        ),
                      ),
                    ),
                  ] else
                    TextSpan(text: l.aicQueuedRead),
                ],
              ),
              style: TextStyle(fontSize: 11, color: c.text3),
            ),
          ],
        ),
      for (final s in v.sent)
        if (!(d?.queued.any((q) => q.clientMsgId == s.clientMsgId) ?? false))
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              AicBubble(s.text, dim: true),
              const SizedBox(height: 4),
              Text(l.aicSending, style: TextStyle(fontSize: 11, color: c.text3)),
            ],
          ),
      if (_error != null) Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
    ];
    // newest at the bottom: the list grows upwards from it
    return ShaderMask(
      blendMode: BlendMode.dstIn,
      shaderCallback: (r) => LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: const [Color(0x00000000), Color(0xFF000000)],
        stops: [4 / r.height, 24 / r.height],
      ).createShader(r),
      child: ListView.separated(
        reverse: true,
        padding: EdgeInsets.fromLTRB(18, 24, 18, widget.bottom),
        itemCount: flow.length,
        separatorBuilder: (_, _) => const SizedBox(height: 10),
        itemBuilder: (_, i) => flow[flow.length - 1 - i],
      ),
    );
  }
}

/// `.aicmp`: the input with the AI's colors around it; while an answer is on its way it steers, and the red
/// button stops it.
class AicComposer extends ConsumerStatefulWidget {
  const AicComposer({super.key, required this.sessionId, required this.placeholder, this.plain = false});
  final String sessionId;
  final String placeholder;

  /// `.cmp` of 第一次打开: a plain edge, the blue button
  final bool plain;

  @override
  ConsumerState<AicComposer> createState() => _AicComposerState();
}

class _AicComposerState extends ConsumerState<AicComposer> {
  final _text = TextEditingController();
  final _focus = FocusNode();
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() fn, {bool clear = false}) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
      if (clear) _text.clear();
    } on Object catch (e) {
      if (mounted) setState(() => _error = aicError(l, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(aiSessionProvider(widget.sessionId));
    final n = ref.read(aiSessionProvider(widget.sessionId).notifier);
    ref.listen(aiDraftProvider(widget.sessionId), (_, t) {
      if (t == null) return;
      _text.value = TextEditingValue(
        text: t,
        selection: TextSelection.collapsed(offset: t.length),
      );
      _focus.requestFocus();
      ref.read(aiDraftProvider(widget.sessionId).notifier).taken();
    });
    final running = v.running;
    final words = _text.text.trim();
    final canSend = !_busy && words.isNotEmpty && v.detail != null;
    void send() {
      if (canSend) unawaited(_run(() => n.send(words), clear: true));
    }

    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(left: 6, bottom: 6),
            child: Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
          ),
        CustomPaint(
          foregroundPainter: widget.plain ? null : _AiEdge(),
          child: Container(
            constraints: const BoxConstraints(minHeight: CcSize.mInputH),
            padding: EdgeInsets.fromLTRB(widget.plain ? 14 : 16, 4, 4, 4),
            decoration: BoxDecoration(
              color: widget.plain ? c.well : c.glass2,
              borderRadius: BorderRadius.circular(widget.plain ? 16 : 18),
              border: widget.plain ? Border.all(color: c.hair) : null,
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                Expanded(
                  child: CupertinoTextField(
                    controller: _text,
                    focusNode: _focus,
                    placeholder: running ? l.aicPhSteer : widget.placeholder,
                    placeholderStyle: TextStyle(fontSize: 14.5, color: c.text3, overflow: TextOverflow.ellipsis),
                    style: TextStyle(fontSize: 14.5, color: c.text),
                    decoration: null,
                    padding: const EdgeInsets.symmetric(vertical: 9),
                    minLines: 1,
                    maxLines: _text.text.isEmpty ? 1 : 4,
                    maxLength: 100000,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (_) => send(),
                  ),
                ),
                const SizedBox(width: 8),
                Semantics(
                  button: true,
                  label: running && words.isEmpty ? l.aicStop : l.aicSend,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    // while answering, words written are said in between; with none the button stops it
                    onTap: running
                        ? (_busy
                              ? null
                              : words.isEmpty
                              ? () => unawaited(_run(n.stop))
                              : () => unawaited(_run(() => n.send(words), clear: true)))
                        : (canSend ? send : null),
                    child: Container(
                      width: widget.plain ? 34 : 38,
                      height: widget.plain ? 34 : 38,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(13),
                        color: running && words.isEmpty
                            ? c.btnDangerBg
                            : widget.plain
                            ? (canSend ? c.btnPriBg : tint(c.btnPriBg, .45))
                            : null,
                        gradient: running && words.isEmpty || widget.plain
                            ? null
                            : LinearGradient(
                                colors: [for (final x in ccAiTones) canSend || running ? x : tint(x, .45)],
                                stops: const [0, .55, 1],
                                begin: Alignment.topLeft,
                                end: Alignment.bottomRight,
                              ),
                      ),
                      child: running && words.isEmpty
                          ? Center(
                              child: Container(
                                width: 11,
                                height: 11,
                                decoration: BoxDecoration(color: _white, borderRadius: BorderRadius.circular(3)),
                              ),
                            )
                          : _busy
                          ? const CupertinoActivityIndicator(color: _white, radius: 8)
                          : const Icon(CupertinoIcons.arrow_up, size: 17, color: _white),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// `.aicmp::before`: a 1.5 px edge in the AI's colors.
class _AiEdge extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final r = RRect.fromRectAndRadius(Offset.zero & size, const Radius.circular(18)).inflate(.75);
    canvas.drawRRect(
      r,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.5
        ..shader = const LinearGradient(colors: ccAiTones).createShader(Offset.zero & size),
    );
  }

  @override
  bool shouldRepaint(_AiEdge old) => false;
}
