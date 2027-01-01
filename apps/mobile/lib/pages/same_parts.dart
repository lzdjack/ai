// Several people said the same problem and one ticket fixes it (06 §16.22, 01 §10.24; 定稿图
// `移动端-工单-同一个问题只修一遍`): what became of what the reader said, who else said it, and the tickets that may be the
// same one. The rules and the words are the PC's (packages/workbench-ui/src/same-view.tsx).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'attachment_parts.dart' show AttachedPreview, openAttached;

/// What just happened to the ticket on screen because of a tap or an old link.
sealed class SameNote {
  const SameNote();
}

class SameMovedNote extends SameNote {
  const SameMovedNote({required this.was, required this.no});
  final String was;
  final String no;
}

class SameSplitNote extends SameNote {
  const SameSplitNote({required this.no, required this.from});
  final String no;
  final String from;
}

/// Fixed for real: people can use it. A cancelled one is over too, and nothing was fixed.
bool _usable(TicketDetail d) =>
    d.cancelled == null &&
    (d.status == TicketDetailStatus.done ||
        (d.status == TicketDetailStatus.approved && (d.completion?.delivered ?? false)));

String _stateOf(L l, TicketDetail d) => switch (d.status) {
  TicketDetailStatus.approved => l.sameStApproved,
  TicketDetailStatus.inReview => l.sameStInReview,
  TicketDetailStatus.needsHelp => l.sameStNeedsHelp,
  TicketDetailStatus.pending => l.sameStPending,
  _ => l.sameStFixing,
};

/// 李娜昨天已经提过这个问题，正在修
String saidBefore(L l, RequestJoined j, String state) {
  final d = DateTime.parse(j.first.at).toLocal();
  final now = DateTime.now();
  final days = DateTime(now.year, now.month, now.day).difference(DateTime(d.year, d.month, d.day)).inHours / 24;
  final day = switch (days.round()) {
    0 => l.sameDayToday,
    1 => l.sameDayYesterday,
    _ => l.sameDayOn(d.day, d.month),
  };
  final name = j.first.name;
  return j.first.me
      ? l.sameSaidByYou(day, state)
      : name == null
      ? l.sameSaidSomeone(day, state)
      : l.sameSaid(day, name, state);
}

/// `.dcard` with an icon before its words, tinted by what it is about; [actions] under them.
class SameBox extends StatelessWidget {
  const SameBox({super.key, required this.icon, required this.title, this.sub, this.tone, this.actions});
  final IconData icon;
  final String title;
  final String? sub;

  /// null: plain
  final ({Color fill, Color ink})? tone;
  final Widget? actions;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final fill = tone?.fill;
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: fill == null ? c.glass2 : Color.alphaBlend(fill.withValues(alpha: .08), c.glass2),
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: fill == null ? c.stroke : fill.withValues(alpha: .2)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Icon(icon, size: 17, color: tone?.ink ?? c.inkGreen),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.45),
                    ),
                    if (sub != null && sub!.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(sub!, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
                    ],
                  ],
                ),
              ),
            ],
          ),
          ?actions,
        ],
      ),
    );
  }
}

class _Link extends StatelessWidget {
  const _Link(this.label, {required this.onTap, this.end = false});
  final String label;

  /// 靠右放
  final bool end;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => Semantics(
    container: true,
    button: true,
    child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        constraints: const BoxConstraints(minHeight: CcSize.mTouch, minWidth: CcSize.mTouch),
        alignment: end ? Alignment.centerRight : Alignment.centerLeft,
        child: Text(
          label,
          style: TextStyle(
            fontSize: 14,
            fontWeight: FontWeight.w600,
            color: onTap == null ? context.cc.text3 : context.cc.inkBlue,
          ),
        ),
      ),
    ),
  );
}

/// What became of what the reader said, and the tickets that may be the same one.
class SameSection extends ConsumerStatefulWidget {
  const SameSection({super.key, required this.d, required this.reports, required this.onOpen, this.note});
  final TicketDetail d;

  /// everything people said that it answers, the earliest first
  final List<RequestView> reports;

  /// another ticket goes on with it, or what was said is looked for again
  final void Function(RequestView? said, String? ticket, SameNote? note) onOpen;
  final SameNote? note;

  @override
  ConsumerState<SameSection> createState() => _SameSectionState();
}

class _SameSectionState extends ConsumerState<SameSection> {
  var _busy = false;
  String? _error;

  String get _no => widget.d.source?.externalKey ?? widget.d.no;

  Future<void> _run(Future<void> Function() what) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await what();
    } on Object catch (e) {
      // someone was first, or it is too late: said, and what is on screen is read again
      final f = ApiFailure.from(e);
      if (!mounted) return;
      setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
      if (!f.offline) {
        ref.invalidate(ticketProvider(widget.d.id), asReload: true);
        ref.invalidate(reportsProvider(widget.d.id), asReload: true);
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _split(RequestView r) => _run(() async {
    final next = await splitRequest(ref, r);
    if (!mounted) return;
    final t = next.ticket;
    widget.onOpen(next, t?.id, t == null ? null : SameSplitNote(no: t.no, from: _no));
  });

  Future<void> _merge(MaybeSame m) => _run(() async {
    final next = await ref.read(ticketProvider(widget.d.id).notifier).merge(m.ticketId);
    if (!mounted) return;
    widget.onOpen(null, next.id, SameMovedNote(was: _no, no: next.source?.externalKey ?? next.no));
  });

  Future<void> _people() async {
    final split = await showCupertinoModalPopup<RequestView>(
      context: context,
      builder: (_) => _PeopleSheet(d: widget.d, reports: widget.reports),
    );
    if (split != null && mounted) await _split(split);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = widget.d;
    final blue = (fill: c.blue, ink: c.inkBlue);
    final orange = (fill: c.orange, ink: c.inkOrange);
    final me = ref.watch(authProvider.select((a) => a.me?.id));
    final mine = mineOf(widget.reports, me);
    final j = mine?.joined;
    final n = reportersOf(widget.reports);
    // one person's two reports elsewhere: shown too, or they could not be taken apart
    final times = widget.reports.length;
    final can = mine?.can.split ?? false;
    VoidCallback? tap(VoidCallback go) => _busy ? null : go;
    Widget one(String label) => Padding(
      padding: const EdgeInsets.only(top: 12),
      child: CcPrimaryButton(label: label, secondary: true, busy: _busy, onPressed: tap(() => _split(mine!))),
    );
    // `counted`: the title has said how many
    Widget? links(String? label, {bool counted = false}) => label == null && times < 2
        ? null
        : Row(
            children: [
              if (label != null) _Link(label, onTap: tap(() => _split(mine!))),
              const Spacer(),
              if (times > 1)
                _Link(
                  '${counted
                      ? l.sameRailSee
                      : n > 1
                      ? l.sameRowPeople(n)
                      : l.sameRailTimes(times)} ›',
                  onTap: tap(() => unawaited(_people())),
                ),
            ],
          );
    final at = j == null ? '' : shortTimeOf(j.at, l);
    final cancelled = d.cancelled;
    final again = can && _usable(d);
    final own = cancelled != null || again || j != null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        switch (widget.note) {
          SameMovedNote(:final was, :final no) => SameBox(
            icon: CupertinoIcons.link,
            title: l.sameMoved(no, was),
            sub: l.sameMovedSub,
          ),
          SameSplitNote(:final no, :final from) => SameBox(
            icon: CupertinoIcons.checkmark_alt,
            title: l.sameSplit,
            sub: l.sameSplitSub(from, no),
          ),
          null => const SizedBox.shrink(),
        },
        if (cancelled != null)
          SameBox(
            icon: CupertinoIcons.exclamationmark_triangle,
            tone: orange,
            title: mine == null ? l.sameDropped(d.title) : l.sameDroppedMine(mine.title),
            sub: [
              if (cancelled.byName case final String name)
                l.sameDroppedBy(shortTimeOf(cancelled.at, l), name)
              else
                l.sameDroppedAt(shortTimeOf(cancelled.at, l)),
              ?cancelled.reason,
              if (can) l.sameDroppedAsk,
            ].join(' · '),
            actions: can ? one(l.sameDroppedSplit) : null,
          )
        else if (again)
          SameBox(
            icon: CupertinoIcons.checkmark_alt,
            title: l.sameUsable,
            sub: l.sameUsableSub,
            actions: one(l.sameUsableSplit),
          )
        else if (j != null)
          SameBox(
            icon: j.by == SameBy.fix ? CupertinoIcons.search : CupertinoIcons.person_2,
            tone: blue,
            title: switch (j.by) {
              SameBy.fix => l.sameFix(_no),
              SameBy.person => l.sameMerged(_no),
              _ => saidBefore(l, j, _stateOf(l, d)),
            },
            sub: switch (j.by) {
              SameBy.fix => l.sameFixSub(at),
              SameBy.person => j.byName == null ? l.sameMergedSubNobody(at) : l.sameMergedSub(at, j.byName!),
              _ => mine!.files.isEmpty ? l.sameSaidSub : l.sameSaidSubFiles,
            },
            actions: links(
              !can
                  ? null
                  : j.by == SameBy.fix || j.by == SameBy.person
                  ? l.sameApart
                  : l.sameNot,
            ),
          ),
        // whoever did not say it later than somebody else sees who did all the same
        if (times > 1 && !(own && cancelled == null && !again))
          SameBox(
            icon: CupertinoIcons.person_2,
            tone: blue,
            title: n > 1 ? l.sameRailPeople(n) : l.sameRailTimes(times),
            sub: n < 2 || _usable(d) || cancelled != null ? null : l.sameRailAfterBody(n),
            actions: links(null, counted: true),
          ),
        for (final m in d.maybeSame)
          SameBox(
            key: ValueKey(m.ticketId),
            icon: CupertinoIcons.person_2,
            tone: orange,
            title: l.sameMaybe(m.title),
            sub: d.can.merge && m.canMerge ? l.sameMaybeSub(m.no) : l.sameMaybeSubNoRight(m.no),
            actions: Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Row(
                spacing: 8,
                children: [
                  Expanded(
                    child: CcPrimaryButton(
                      label: l.sameMaybeNo,
                      secondary: true,
                      onPressed: !d.can.merge
                          ? null
                          : tap(
                              () => unawaited(_run(() => ref.read(ticketProvider(d.id).notifier).notSame(m.ticketId))),
                            ),
                    ),
                  ),
                  Expanded(
                    child: CcPrimaryButton(
                      label: l.sameMerge,
                      secondary: true,
                      busy: _busy,
                      onPressed: d.can.merge && m.canMerge ? tap(() => unawaited(_merge(m))) : null,
                    ),
                  ),
                ],
              ),
            ),
          ),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 10), child: CcErrorText(_error!)),
      ],
    );
  }
}

/// 几个人都遇到了: who said it, when, in what words; what was put here later can be taken off again.
class _PeopleSheet extends ConsumerWidget {
  const _PeopleSheet({required this.d, required this.reports});
  final TicketDetail d;
  final List<RequestView> reports;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider.select((a) => a.me?.id));
    final over = d.cancelled != null || _usable(d);
    final n = reportersOf(reports);
    return CcSheet(
      children: [
        Text(
          n > 1 ? l.sameRailPeople(n) : l.sameRailTimes(reports.length),
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 4),
        for (final (i, r) in reports.indexed)
          Container(
            padding: const EdgeInsets.symmetric(vertical: 12),
            decoration: BoxDecoration(
              border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                CcAvatar(name: r.saidBy ?? l.sameSomeone, size: 36),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text.rich(
                              TextSpan(
                                text: r.saidBy ?? l.sameSomeone,
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                                children: [
                                  TextSpan(
                                    text:
                                        '  ${[shortTimeOf(r.createdAt, l), if (i == 0) l.sameRailFirst, if (r.source?.key case final String key) key, if (_isMine(r, me)) l.sameYou].join(' · ')}',
                                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w400, color: c.text3),
                                  ),
                                ],
                              ),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          if (r.joined != null && r.can.split && !over)
                            _Link(l.sameApart, end: true, onTap: () => Navigator.of(context).pop(r)),
                        ],
                      ),
                      const SizedBox(height: 2),
                      Text(
                        r.text.isEmpty ? r.title : r.text,
                        maxLines: 8,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 14, color: c.text2, height: 1.5),
                      ),
                      if (r.joined?.filled case final filled? when filled.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 4),
                          child: Text(
                            l.sameFilled(filled.map((x) => '${x.name} ${x.text}').join(l.obListSep)),
                            style: TextStyle(fontSize: 12, color: c.text3, height: 1.5),
                          ),
                        ),
                      if (r.files.isNotEmpty) ...[
                        const SizedBox(height: 6),
                        Wrap(
                          spacing: 6,
                          runSpacing: 6,
                          children: [
                            for (final x in r.files)
                              Semantics(
                                label: x.name,
                                image: true,
                                child: GestureDetector(
                                  onTap: () => openAttached(context, x.attached),
                                  child: ClipRRect(
                                    borderRadius: BorderRadius.circular(12),
                                    child: SizedBox.square(dimension: 52, child: AttachedPreview(x.attached)),
                                  ),
                                ),
                              ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          ),
        if (!over && n > 1)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Text(l.sameRailAfterBody(n), style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
          ),
      ],
    );
  }
}

bool _isMine(RequestView r, String? me) => r.origin != RequestViewOrigin.collect && r.createdBy == me;

/// The reader's own: of several the newest that was put here, as that is what they came for.
RequestView? mineOf(List<RequestView> reports, String? me) {
  final own = reports.where((r) => me != null && _isMine(r, me));
  return own.where((r) => r.joined != null).lastOrNull ?? own.lastOrNull;
}

/// 做完以后又有人提: what the result does not answer; [onRedo] sends it back with those words.
class LateReports extends StatelessWidget {
  const LateReports({super.key, required this.d, required this.reports, required this.onRedo});
  final TicketDetail d;
  final List<RequestView> reports;
  final ValueChanged<String>? onRedo;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Column(
      children: [
        for (final r in reports)
          if (d.lateReports.contains(r.id))
            SameBox(
              icon: CupertinoIcons.person_2,
              tone: (fill: c.orange, ink: c.inkOrange),
              title: l.sameLate(r.saidBy ?? l.sameSomeone),
              sub: l.sameLateSub(r.text.isEmpty ? r.title : r.text),
              actions: onRedo == null
                  ? null
                  : Padding(
                      padding: const EdgeInsets.only(top: 12),
                      child: CcPrimaryButton(
                        label: l.sameLateRedo,
                        secondary: true,
                        onPressed: () =>
                            onRedo!(l.sameLateReason(r.saidBy ?? l.sameSomeone, r.text.isEmpty ? r.title : r.text)),
                      ),
                    ),
            ),
      ],
    );
  }
}

/// Under a notice that what the reader said can be used, or is not fixed: the one thing they may still want.
class SameNoticeActions extends ConsumerStatefulWidget {
  const SameNoticeActions({super.key, required this.request, required this.dropped, required this.onOpen});
  final String request;
  final bool dropped;
  final VoidCallback onOpen;

  @override
  ConsumerState<SameNoticeActions> createState() => _SameNoticeActionsState();
}

class _SameNoticeActionsState extends ConsumerState<SameNoticeActions> {
  var _busy = false;
  String? _error;

  Future<void> _split(RequestView r) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await splitRequest(ref, r);
      if (mounted) widget.onOpen();
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = ref.watch(requestProvider(widget.request)).value;
    // done already, or not theirs to have fixed again
    if (r == null || !r.can.split) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 10),
        Row(
          spacing: 8,
          children: [
            Expanded(
              child: CcPrimaryButton(
                label: widget.dropped ? l.sameDroppedSplit : l.sameUsableSplit,
                secondary: true,
                busy: _busy,
                onPressed: _busy ? null : () => unawaited(_split(r)),
              ),
            ),
            if (!widget.dropped)
              Expanded(
                child: CcPrimaryButton(label: l.mSameSee, onPressed: widget.onOpen),
              ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          widget.dropped ? l.mSameDroppedHint : l.sameUsableSub,
          style: TextStyle(fontSize: 12, color: c.text3, height: 1.55),
        ),
        if (_error != null) CcErrorText(_error!),
      ],
    );
  }
}
