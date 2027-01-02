// 一次看完结果 on the phone (01 §10.22, 定稿图 `移动端-工单-一次看完结果` screens 2–3): what a round that waits for its
// reviewer came to — what changed, what was checked, what was settled for them, what waits for a nod — and what a
// round that really stopped is missing. The words and the rules are the computer's (ticket-result.tsx).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart' show AiRefused;
import '../core/change.dart' show roundProvider;
import '../core/evidence.dart' show ImagePair, imagePairs;
import '../core/logs.dart';
import '../core/presence.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import '../tabs/common/evidence_parts.dart' show EvidenceImage;
import 'ai_colleague_parts.dart' show aicError;
import 'review_dock.dart' show FailedChecks, NoPageLine;

/// Two of the acceptance check's runs say one thing to the reviewer (ticket-map.ts ACCEPTANCE_RUNS).
const _acceptanceRuns = {'acceptance_fails_before', 'acceptance_passes_after'};

/// What was checked and held, in the reviewer's words.
List<String> resultChecks(L l, TicketRound r) {
  final c = r.delivery!;
  final a = r.acceptance;
  final proven =
      a != null &&
          a.checks.before == AcceptanceCheckRunsBefore.failed &&
          a.checks.after == AcceptanceCheckRunsAfter.passed
      ? a.expected
      : null;
  final second = r.secondReview;
  return [
    if (proven != null) l.wbResultProven(proven),
    for (final k in c.checks)
      if (k.ok && !(proven != null && _acceptanceRuns.contains(k.key))) checkLabel(l, k.key),
    if (c.diagnosis == null && second != null && second.status == SecondReviewStatus.done && second.findings.isEmpty)
      l.wbSecondClean,
  ];
}

class _Panel extends StatelessWidget {
  const _Panel({required this.children, this.line});
  final List<Widget> children;

  /// the border, when it asks for something
  final Color? line;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: EdgeInsets.symmetric(horizontal: 14, vertical: line == null ? 4 : 14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: line ?? c.stroke),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children, this.first = false, this.big = false});
  final String title;
  final List<Widget> children;
  final bool first;

  /// 整张卡的第一句
  final bool big;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 10),
      decoration: BoxDecoration(
        border: first ? null : Border(top: BorderSide(color: c.hair)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title,
            style: big
                ? TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text)
                : TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: c.text3),
          ),
          SizedBox(height: big ? 8 : 3),
          ...children,
        ],
      ),
    );
  }
}

/// `.chip`: the small gray button at the end of a line.
class _Chip extends StatelessWidget {
  const _Chip(this.label, {this.onTap, this.busy = false});
  final String label;
  final VoidCallback? onTap;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: busy ? null : onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch, minWidth: CcSize.mTouch),
          padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 8),
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
          child: Center(
            widthFactor: 1,
            heightFactor: 1,
            child: busy
                ? const CupertinoActivityIndicator(radius: 7)
                : Text(
                    label,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
                  ),
          ),
        ),
      ),
    );
  }
}

/// A line of what was settled or left alone: what, why, and what can be done with it.
class _Line extends StatelessWidget {
  const _Line({required this.title, required this.sub, this.note, this.end});
  final String title;
  final String sub;
  final (String, Color)? note;
  final Widget? end;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      constraints: const BoxConstraints(minHeight: 50),
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text, height: 1.4),
                ),
                const SizedBox(height: 1),
                Text(sub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.4)),
                if (note case (final text, final ink)) ...[
                  const SizedBox(height: 2),
                  Text(
                    text,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: ink, height: 1.4),
                  ),
                ],
              ],
            ),
          ),
          if (end != null) ...[const SizedBox(width: 10), end!],
        ],
      ),
    );
  }
}

/// One thing settled for the reviewer: 改 opens the other choices and a line to write in, right here.
class _Decision extends StatefulWidget {
  const _Decision({super.key, required this.d, required this.to, this.onChange});
  final DeliveryDecision d;
  final String? to;

  /// null takes the change back; left out: only to read
  final void Function(String? to)? onChange;

  @override
  State<_Decision> createState() => _DecisionState();
}

class _DecisionState extends State<_Decision> {
  final _text = TextEditingController();
  var _open = false;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _pick(String v) {
    final to = v.trim();
    if (to.isEmpty) return;
    widget.onChange?.call(to);
    _text.clear();
    setState(() => _open = false);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = widget.d;
    final to = widget.to;
    final others = d.options.where((o) => o != d.chose).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Line(
          title: d.chose,
          sub: d.why ?? d.question,
          note: to == null ? null : (l.wbResultChangedTo(to), c.inkBlue),
          end: widget.onChange == null
              ? null
              : _open
              ? _Chip(l.obCancel, onTap: () => setState(() => _open = false))
              : to == null
              ? _Chip(l.wbResultChange, onTap: () => setState(() => _open = true))
              : _Chip(l.wbResultUndo, onTap: () => widget.onChange!(null)),
        ),
        if (_open)
          Padding(
            padding: const EdgeInsets.only(top: 4, bottom: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (d.why != null) ...[
                  Text(d.question, style: TextStyle(fontSize: 12, color: c.text3, height: 1.4)),
                  const SizedBox(height: 8),
                ],
                if (others.isNotEmpty) ...[
                  Wrap(spacing: 8, runSpacing: 8, children: [for (final o in others) _Chip(o, onTap: () => _pick(o))]),
                  const SizedBox(height: 8),
                ],
                Row(
                  children: [
                    Expanded(
                      child: CupertinoTextField(
                        controller: _text,
                        placeholder: l.wbResultChangePh,
                        maxLength: 300,
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
                        style: TextStyle(fontSize: 15, color: c.text),
                        placeholderStyle: TextStyle(fontSize: 15, color: c.text3),
                        decoration: BoxDecoration(
                          color: c.glass2,
                          borderRadius: BorderRadius.circular(14),
                          border: Border.all(color: c.stroke),
                        ),
                        textInputAction: TextInputAction.done,
                        onSubmitted: _pick,
                      ),
                    ),
                    const SizedBox(width: 8),
                    _Chip(l.wbResultChangeOk, onTap: _text.text.trim().isEmpty ? null : () => _pick(_text.text)),
                  ],
                ),
              ],
            ),
          ),
      ],
    );
  }
}

/// One action it left alone while nobody was there: 做 lets that one through, once.
class _Later extends ConsumerStatefulWidget {
  const _Later({super.key, required this.id, required this.a});
  final String id;
  final LaterAction a;

  @override
  ConsumerState<_Later> createState() => _LaterState();
}

class _LaterState extends ConsumerState<_Later> {
  var _busy = false;
  String? _error;

  /// Why it did not go through; null: it did.
  Future<String?> _go(L l) async {
    final a = widget.a;
    if (a.strongAuth) {
      final presence = ref.read(userPresenceProvider);
      if (await presence.kind() == null) return l.mAicCardVerifyNone;
      if (!await presence.verify(l.aicCardVerifyReason(a.action))) return l.aicCardVerifyFailed;
    }
    try {
      await ref.read(ticketProvider(widget.id).notifier).doLater(a.id, strong: a.strongAuth);
      return null;
    } on ApiFailure catch (f) {
      return f.offline
          ? l.mLoginServerDown
          : f.message.isEmpty
          ? l.wbResultLaterWrong
          : f.message;
    }
  }

  Future<void> _press() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    final wrong = await _go(L.of(context));
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = wrong;
    });
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final a = widget.a;
    Widget state(String text, Color ink) => Text(
      text,
      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: ink),
    );
    return _Line(
      title: a.action,
      sub: a.detail.isEmpty ? l.wbResultLaterWhy : a.detail,
      note: _error == null ? null : (_error!, c.inkRed),
      end: switch (a.state) {
        LaterActionState.todo when a.pcOnly => state(l.mTkLaterPc, c.text3),
        LaterActionState.todo => _Chip(l.wbResultDo, busy: _busy, onTap: () => unawaited(_press())),
        LaterActionState.doing => state(l.wbResultLaterDoing, c.inkBlue),
        LaterActionState.done => state(l.wbResultLaterDone, c.inkGreen),
        LaterActionState.failed => state(l.wbResultLaterFailed, c.inkRed),
        LaterActionState.$unknown => null,
      },
    );
  }
}

/// What the round came to. When no code has to change the conclusion has its own card, and this only holds what was
/// settled and what waits for a nod.
class ResultCard extends ConsumerWidget {
  const ResultCard({
    super.key,
    required this.d,
    required this.round,
    required this.onCode,
    required this.onLog,
    required this.onEvidence,
  });
  final TicketDetail d;
  final TicketRound round;
  final VoidCallback onCode;
  final VoidCallback onLog;
  final VoidCallback onEvidence;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final card = round.delivery!;
    final noCode = card.diagnosis != null;
    // 审过以后只能看
    final waiting = resultRound(d) == round;
    final failed = card.failedChecks ?? const <FailedCheck>[];
    final changes = ref.watch(resultChangesProvider(d.id));
    final files = changeOf(card).files;
    final say = TextStyle(fontSize: 14.5, color: c.text, height: 1.55);
    // it looked at the servers' logs and never got to read one (01 §10.25)
    final missed = lookupNotSeen(d, round, ref.watch(ticketLookupsProvider(d.id)).value ?? const []);
    final unseen = missed == null
        ? null
        : Padding(
            padding: const EdgeInsets.symmetric(vertical: 3),
            child: Text(
              l.logsNeverLooked(lookupWhy(l, missed)),
              style: TextStyle(fontSize: 13, color: c.text3, height: 1.4),
            ),
          );
    final sections = <Widget Function(bool first)>[
      if (!noCode) ...[
        if (waiting || card.screenshots.isNotEmpty)
          (first) => _Section(
            title: failed.isNotEmpty
                ? l.mTkResultUnchecked(failed.length)
                : waiting
                ? l.mTkResult
                : l.mTkResultDone,
            first: first,
            big: true,
            children: [if (card.screenshots.isNotEmpty) ResultShot(id: d.id, round: round.roundNo, onOpen: onEvidence)],
          ),
        if (card.rootCause.trim().isNotEmpty)
          (first) => _Section(
            title: l.mTkWhy,
            first: first,
            children: [Text(card.rootCause, style: say)],
          ),
        (first) => _Section(
          title: l.mTkDid,
          first: first,
          children: [
            if (card.summary.trim().isNotEmpty) Text(card.summary, style: say),
            if (files > 0)
              Align(
                alignment: Alignment.centerLeft,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: onCode,
                  child: Container(
                    constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                    alignment: Alignment.centerLeft,
                    child: Text(
                      l.mTkFilesSee(files),
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                    ),
                  ),
                ),
              ),
          ],
        ),
      ],
      if (card.decisions.isNotEmpty)
        (first) => _Section(
          title: l.wbResultDecided(card.decisions.length),
          first: first,
          children: [
            for (final (i, x) in card.decisions.indexed)
              _Decision(
                key: ValueKey('${card.deliveryDigest}$i'),
                d: x,
                to: changes[i],
                onChange: waiting && d.isAssignee
                    ? (to) => ref.read(resultChangesProvider(d.id).notifier).put(i, to)
                    : null,
              ),
          ],
        ),
      if (card.notDone.isNotEmpty)
        (first) => _Section(
          title: l.wbResultNotDone(card.notDone.length),
          first: first,
          children: [
            for (final x in card.notDone)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 3),
                child: Text(x, style: TextStyle(fontSize: 13, color: context.cc.text2, height: 1.4)),
              ),
          ],
        ),
      if (!noCode)
        (first) => _Section(
          title: l.wbResultChecked,
          first: first,
          children: [
            for (final x in resultChecks(l, round)) _Checked(x),
            if (card.repro.noPage case final x?) NoPageLine(noPageLine(l, x)),
            ?unseen,
            if (failed.isNotEmpty) ...[
              const SizedBox(height: 8),
              FailedChecks(failed, note: l.wbCheckFailedWhy, onLog: onLog),
            ],
          ],
        ),
      if (round.later.isNotEmpty)
        (first) => _Section(
          title: l.wbResultLater(round.later.length),
          first: first,
          children: [for (final a in round.later) _Later(key: ValueKey(a.id), id: d.id, a: a)],
        ),
    ];
    // nothing was changed or checked: under the panel's other lines, if any
    final alone = noCode ? unseen : null;
    if (sections.isEmpty && alone == null) return const SizedBox.shrink();
    return _Panel(children: [for (final (i, s) in sections.indexed) s(i == 0), ?alone]);
  }
}

/// 修之前和修好后的同一张图：点上面的两个字切换，点图看大图和别的证据
class ResultShot extends ConsumerStatefulWidget {
  const ResultShot({super.key, required this.id, required this.round, required this.onOpen});
  final String id;
  final int round;
  final VoidCallback onOpen;

  @override
  ConsumerState<ResultShot> createState() => _ResultShotState();
}

class _ResultShotState extends ConsumerState<ResultShot> {
  var _after = true;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final images = ref.watch(roundProvider((id: widget.id, no: widget.round))).value?.record.images;
    final pairs = images == null ? const <ImagePair>[] : imagePairs(images, l);
    final pair = pairs.where((x) => x.before != null && x.after != null).firstOrNull ?? pairs.firstOrNull;
    if (pair == null) return const SizedBox.shrink();
    final both = pair.before != null && pair.after != null;
    final shown = both ? (_after ? pair.after! : pair.before!) : pair.after ?? pair.before!;
    final evidence = shown.evidenceId;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        if (both)
          CcSegmented<bool>(
            items: [(false, Text(l.mTkBefore)), (true, Text(l.mTkAfter))],
            value: _after,
            onChanged: (v) => setState(() => _after = v),
          ),
        Semantics(
          button: true,
          label: l.mTkPageEvidence,
          child: GestureDetector(
            onTap: widget.onOpen,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(CcSize.rXl),
              child: SizedBox(
                height: 180,
                width: double.infinity,
                child: evidence == null || shown.purged
                    ? ColoredBox(
                        color: context.cc.fill,
                        child: const Center(child: Icon(CupertinoIcons.photo)),
                      )
                    : EvidenceImage(evidence),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _Checked extends StatelessWidget {
  const _Checked(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Icon(CupertinoIcons.checkmark_alt, size: 14, color: c.inkGreen),
          ),
          const SizedBox(width: 6),
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 13, color: c.text, height: 1.4)),
          ),
        ],
      ),
    );
  }
}

/// 停下了，缺 ×××: what is done, the one thing that is missing and where to add it.
class HaltedCard extends ConsumerStatefulWidget {
  const HaltedCard({super.key, required this.d, required this.h, required this.onAddAccount});
  final TicketDetail d;
  final Halted h;
  final Future<void> Function() onAddAccount;

  @override
  ConsumerState<HaltedCard> createState() => _HaltedCardState();
}

class _HaltedCardState extends ConsumerState<HaltedCard> {
  /// the button on its way
  String? _busy;
  String? _error;

  Future<void> _run(String which, Future<void> Function() fn) async {
    final l = L.of(context);
    setState(() {
      _busy = which;
      _error = null;
    });
    String? wrong;
    try {
      await fn();
    } on ApiFailure catch (f) {
      wrong = f.offline || f.message.isEmpty ? l.mLoginServerDown : f.message;
    } on AiRefused catch (e) {
      wrong = aicError(l, e);
    }
    if (!mounted) return;
    setState(() {
      _busy = null;
      _error = wrong;
    });
  }

  Future<void> _say(String text) => ref.read(ticketProvider(widget.d.id).notifier).answerHalted(text);

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final h = widget.h;
    Widget button(String label, Future<void> Function() fn, {bool pri = false}) => Padding(
      padding: const EdgeInsets.only(top: 8),
      child: CcPrimaryButton(
        label: label,
        secondary: !pri,
        busy: _busy == label,
        onPressed: _busy != null && _busy != label ? null : () => unawaited(_run(label, fn)),
      ),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _Panel(
          line: tint(c.orange, .4),
          children: [
            Text(
              l.mHaltNeed(h.what!),
              style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.45),
            ),
            if (h.why case final why? when why.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(why, style: TextStyle(fontSize: 13, color: c.text2, height: 1.6)),
            ],
            if (widget.d.isAssignee) ...[
              const SizedBox(height: 2),
              if (h.access) button(l.wbHaltAddAccount, widget.onAddAccount, pri: true),
              for (final o in h.options) button(o, () => _say(o)),
              if (h.session == null) button(l.wbHaltGoOn, () => _say(l.wbHaltGoOnSay)),
              if (!h.options.contains(l.wbHaltSkip)) button(l.wbHaltSkip, () => _say(l.wbHaltSkipSay)),
            ],
            if (_error != null) CcErrorText(_error!),
          ],
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
          child: Text(l.wbHaltOthers, style: TextStyle(fontSize: 12, color: c.text3, height: 1.6)),
        ),
      ],
    );
  }
}
