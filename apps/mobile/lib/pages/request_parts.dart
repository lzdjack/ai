// What became of something said (01 §10.21; 定稿图 `移动端-新建工单-说一句` screens 2–6): in 在找代码, 找到了, 拿不准先修,
// 没找到 and the rest. The report's own page, the top of its ticket and the card in the conversation are made of these.
// What each says and when is the PC's (packages/workbench-ui/src/request-view.tsx).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart' show aiSessionsProvider;
import '../core/attachments.dart' show AttachedFile;
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_task_parts.dart' show AicTaskLine;
import 'attachment_parts.dart' show AttachedFiles;
import 'same_parts.dart' show saidBefore;

CcTagTone tagTone(RowTone t) => switch (t) {
  RowTone.red => CcTagTone.red,
  RowTone.orange => CcTagTone.orange,
  RowTone.blue => CcTagTone.blue,
  RowTone.teal => CcTagTone.teal,
  RowTone.green => CcTagTone.green,
  RowTone.gray => CcTagTone.neutral,
};

/// [page] in the place of the one [context] is on: under a menu that is open over it, and not at all once the person
/// has left it. pushReplacement takes whatever is on top, which on the way back is the list underneath.
void swapPage(BuildContext context, Widget page) {
  final here = ModalRoute.of(context);
  if (here == null || !here.isActive) return;
  final next = CupertinoPageRoute<void>(builder: (_) => page);
  final nav = Navigator.of(context);
  here.isCurrent ? nav.pushReplacement(next).ignore() : nav.replace(oldRoute: here, newRoute: next);
}

/// One change at a time, and what went wrong with it.
mixin _Run<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  var busy = false;
  String? error;

  Future<void> run(Future<void> Function() what) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await what();
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (mounted) setState(() => error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }
}

// ---------- 零件 ----------

/// `.dcard`
class _Card extends StatelessWidget {
  const _Card({required this.children, this.ring = false});
  final List<Widget> children;

  /// it waits for a yes
  final bool ring;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      // a link at the end has its own room around the words
      padding: EdgeInsets.fromLTRB(14, 14, 14, children.last is _Link || children.last is _NotHere ? 6 : 14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(20),
        border: ring ? Border.all(color: tint(c.purple, .4), width: 2) : null,
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
    );
  }
}

/// One line of what goes on: a spinner while it does.
class GoingCard extends StatelessWidget {
  const GoingCard({super.key, required this.title, required this.sub});
  final String title;
  final String sub;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      liveRegion: true,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: c.hair),
        ),
        child: Row(
          children: [
            const CupertinoActivityIndicator(radius: 9),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(sub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.4)),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The title and how it stands, nothing else (定稿图 `移动端-新建工单-说一句`, `移动端-工单-一次看完结果`).
class RequestHeader extends StatelessWidget {
  const RequestHeader({super.key, required this.title, required this.state, required this.tone});
  final String title;
  final String state;
  final CcTagTone tone;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 2, 16, 0),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          width: double.infinity,
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: context.cc.text),
          ),
        ),
        const SizedBox(height: 6),
        CcTag(state, tone: tone),
      ],
    ),
  );
}

/// What was said, at the right, and what came along with it.
class SaidBlock extends StatelessWidget {
  const SaidBlock({super.key, required this.text, required this.files, this.note = ''});
  final String text;
  final List<AttachedFile> files;
  final String note;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 10),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.end,
      spacing: 10,
      children: [
        if (text.isNotEmpty)
          Container(
            constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * .8),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              color: context.cc.btnPriBg,
              borderRadius: const BorderRadius.only(
                topLeft: Radius.circular(18),
                topRight: Radius.circular(18),
                bottomLeft: Radius.circular(18),
                bottomRight: Radius.circular(5),
              ),
            ),
            child: Text(text, style: const TextStyle(fontSize: 15, color: Color(0xFFFFFFFF), height: 1.5)),
          ),
        if (files.isNotEmpty) AttachedFiles(files),
        if (note.isNotEmpty) Text(note, style: TextStyle(fontSize: 11.5, color: context.cc.text3)),
      ],
    ),
  );
}

/// A sentence with the repository's name in it, set as code.
TextSpan _withRepo(String Function(Object repo) say, String repo) {
  final [before, after] = say('\n').split('\n');
  return TextSpan(
    children: [
      TextSpan(text: before),
      TextSpan(
        text: repo,
        style: const TextStyle(fontFamily: 'Menlo', fontSize: 14),
      ),
      TextSpan(text: after),
    ],
  );
}

class _Done extends StatelessWidget {
  _Done(String title, {this.sub}) : title = TextSpan(text: title);
  const _Done.span(this.title, {this.sub});
  final TextSpan title;
  final String? sub;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 3),
              child: Icon(CupertinoIcons.checkmark_alt, size: 16, color: c.inkGreen),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: Text.rich(
                title,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text, height: 1.4),
              ),
            ),
          ],
        ),
        if (sub != null && sub!.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(sub!, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
        ],
      ],
    );
  }
}

class CodeFound extends StatelessWidget {
  const CodeFound(this.e, {super.key});
  final RequestEvidence e;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    Widget line(String t, Color color) => Text(
      t,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: color, height: 1.4),
    );
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 3,
        children: [
          line([e.path, e.line].nonNulls.join(':'), c.text3),
          if (e.text != null) line(e.text!.trim(), c.text),
        ],
      ),
    );
  }
}

/// A quiet button of a card, 44 high.
class _Chip extends StatelessWidget {
  const _Chip(this.label, {required this.onTap, this.primary = false, this.small = false});
  final String label;
  final VoidCallback? onTap;
  final bool primary;

  /// beside a line of text, as wide as its own
  final bool small;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      // read on its own, not as part of the card
      container: true,
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Opacity(
          opacity: onTap == null ? .5 : 1,
          child: Container(
            height: CcSize.mTouch,
            padding: const EdgeInsets.symmetric(horizontal: 14),
            decoration: BoxDecoration(color: primary ? c.btnPriBg : c.fill, borderRadius: BorderRadius.circular(14)),
            child: Center(
              widthFactor: 1,
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: small ? 12.5 : 14.5,
                  fontWeight: FontWeight.w600,
                  color: primary ? const Color(0xFFFFFFFF) : c.text2,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Link extends StatelessWidget {
  const _Link(this.label, {required this.onTap});
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      // read on its own, not as part of the card
      container: true,
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch),
          alignment: Alignment.centerLeft,
          child: Text(
            label,
            style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: onTap == null ? c.text3 : c.inkBlue),
          ),
        ),
      ),
    );
  }
}

/// One place with what speaks for it, and a button.
class _Other extends StatelessWidget {
  const _Other({required this.title, this.sub, this.action, this.onTap});
  final String title;
  final String? sub;
  final String? action;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: EdgeInsets.fromLTRB(13, 8, action == null ? 13 : 8, 8),
      constraints: const BoxConstraints(minHeight: 60),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: c.stroke),
      ),
      child: Row(
        children: [
          Expanded(
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(
                    fontSize: 14.5,
                    color: c.text,
                    fontWeight: sub == null ? FontWeight.w400 : FontWeight.w600,
                    height: 1.4,
                  ),
                ),
                if (sub != null) Text(sub!, style: TextStyle(fontSize: 12, color: c.text3, height: 1.45)),
              ],
            ),
          ),
          if (action != null) ...[
            const SizedBox(width: 10),
            ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 160),
              child: _Chip(action!, onTap: onTap, small: true),
            ),
          ],
        ],
      ),
    );
  }
}

// ---------- 在找代码 ----------

class FindingCard extends StatelessWidget {
  const FindingCard(this.r, {super.key});
  final RequestView r;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    // found already: whether somebody said it before (06 §16.22)
    if (r.looking?.forValue == RequestLookingFor.same) {
      return GoingCard(title: l.sameFinding, sub: l.sameFindingSub);
    }
    final at = [
      if ((r.looking?.similar ?? 0) > 0) l.requestFindingSimilar(r.looking!.similar),
      if ((r.looking?.query ?? '').isNotEmpty) l.requestFindingQuery(r.looking!.query!),
    ];
    return GoingCard(title: l.requestFinding, sub: at.isEmpty ? l.requestFindingStart : at.join(l.requestSep));
  }
}

// ---------- 代码在哪：说一句，或直接选一个 ----------

const _shown = 3;

class _Where extends ConsumerStatefulWidget {
  const _Where({
    super.key,
    required this.r,
    required this.busy,
    required this.onPlace,
    required this.onSay,
    this.without,
  });
  final RequestView r;
  final bool busy;
  final ValueChanged<String> onPlace;

  /// null: nobody looks (no quota, no model)
  final ValueChanged<String>? onSay;

  /// the place it is not in
  final String? without;

  @override
  ConsumerState<_Where> createState() => _WhereState();
}

class _WhereState extends ConsumerState<_Where> {
  final _text = TextEditingController();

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

  void _go(List<PlaceRef> places) {
    final q = _text.text.trim();
    if (q.isEmpty || widget.busy) return;
    final same = places.where((x) => x.name.toLowerCase() == q.toLowerCase()).firstOrNull;
    if (same != null) {
      widget.onPlace(same.id);
    } else {
      _say(q);
    }
  }

  void _say(String q) => widget.onSay?.call(q.length > requestSayMax ? q.substring(0, requestSayMax) : q);

  Future<void> _more(List<PlaceRef> rest) async {
    final l = L.of(context);
    final id = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        title: Text(l.requestFPlace),
        actions: [
          for (final x in rest)
            CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(x.id), child: Text(x.name)),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.mkCancel)),
      ),
    );
    if (id != null && mounted) widget.onPlace(id);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final got = ref.watch(placesProvider);
    final places = [
      for (final x in placesFor(widget.r, got.value ?? const []))
        if (x.id != widget.without) x,
    ];
    final idle = widget.onSay == null;
    final q = _text.text.trim();
    final hits = q.isEmpty
        ? const <PlaceRef>[]
        : [
            for (final x in places)
              if (x.name.toLowerCase().contains(q.toLowerCase())) x,
          ];
    final offered = hits.isEmpty ? places : hits;
    final row = offered.length > _shown + 1 ? offered.take(_shown).toList() : offered;
    final rest = offered.skip(row.length).toList();
    final buttons = [
      for (final x in row) _Chip(x.name, onTap: widget.busy ? null : () => widget.onPlace(x.id)),
      if (rest.isNotEmpty) _Chip(l.requestOther, onTap: widget.busy ? null : () => _more(rest)),
    ];
    // three in a row; four stand two by two
    final wide = buttons.length == 4 ? 2 : 3;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (idle && got.hasValue)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              places.isEmpty ? l.requestNoPlace : l.requestPick,
              style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
            ),
          ),
        if (!idle) ...[
          const SizedBox(height: 10),
          CcInput(
            controller: _text,
            placeholder: l.mReqSay,
            enabled: !widget.busy,
            onSubmitted: (_) => _go(places),
            trailing: q.isEmpty
                ? null
                : CupertinoButton(
                    padding: const EdgeInsets.only(left: 8),
                    minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                    onPressed: widget.busy ? null : () => _say(q),
                    child: Text(
                      l.requestSayGo,
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                    ),
                  ),
          ),
        ],
        for (var i = 0; i < buttons.length; i += wide)
          Padding(
            padding: EdgeInsets.only(top: i == 0 ? 12 : 8),
            child: Row(spacing: 8, children: [for (final b in buttons.skip(i).take(wide)) Expanded(child: b)]),
          ),
      ],
    );
  }
}

/// 「不是这里」：指个地方、说一句，或让 AI 再找一遍
class _NotHere extends StatelessWidget {
  const _NotHere({required this.r, required this.busy, required this.onMove});
  final RequestView r;
  final bool busy;
  final void Function({String? place, String? text}) onMove;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(l.requestNotHereAsk, style: TextStyle(fontSize: 13, color: context.cc.text2, height: 1.55)),
        _Where(
          r: r,
          busy: busy,
          without: r.place?.projectId,
          onPlace: (id) => onMove(place: id),
          onSay: (text) => onMove(text: text),
        ),
        const SizedBox(height: 4),
        _Link(l.requestNotHereAgain, onTap: busy ? null : onMove.call),
      ],
    );
  }
}

// ---------- 代码还没接进来（第 40 条） ----------

/// 授权过的不问，接好了说一声
_Done? _added(L l, RequestView r, String? me) {
  final a = r.attach;
  if (a?.state != RequestAttachState.added) return null;
  final by = a!.grantedBy;
  return _Done.span(
    _withRepo(l.requestAttachAdded, a.repo),
    sub: by == null
        ? null
        : by.userId == me
        ? l.requestAttachByMe
        : l.requestAttachBy(by.name),
  );
}

/// 只授权了看的，问能管项目的人
List<Widget> _attachAsk(
  BuildContext context,
  RequestView r, {
  required bool busy,
  required ValueChanged<bool> onAnswer,
}) {
  final l = L.of(context);
  final c = context.cc;
  final code = codeOf(r);
  return [
    Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 24,
          height: 24,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            gradient: const LinearGradient(
              colors: [Color(0xFFC58BFF), Color(0xFF6A3DF0)],
              begin: Alignment(-.36, -1),
              end: Alignment(.36, 1),
            ),
            borderRadius: BorderRadius.circular(7),
          ),
          child: const CcBranchIcon(size: 13, color: Color(0xFFFFFFFF)),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text.rich(
            _withRepo(l.requestAttachAsk, r.attach!.repo),
            style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.45),
          ),
        ),
      ],
    ),
    if (code != null) CodeFound(code),
    const SizedBox(height: 10),
    Text(l.requestAttachAskSub, style: TextStyle(fontSize: 13, color: c.text2, height: 1.6)),
    const SizedBox(height: 12),
    Row(
      spacing: 8,
      children: [
        Expanded(child: _Chip(l.requestAttachNo, onTap: busy ? null : () => onAnswer(false))),
        Expanded(child: _Chip(l.requestAttachYes, primary: true, onTap: busy ? null : () => onAnswer(true))),
      ],
    ),
  ];
}

// ---------- 找到了、拿不准、换了地方 ----------

/// Whether [FoundCard] has something to say: told where, or with one place only, there is none.
bool foundWorthSaying(RequestView r) =>
    r.place != null && r.ticket != null && (r.place!.by == RequestPlaceBy.ai || r.moved != null);

/// 单子开头：AI 在哪找到的，不对就说一声
class FoundCard extends ConsumerStatefulWidget {
  const FoundCard({super.key, required this.r, required this.onNext});
  final RequestView r;

  /// it is looked for elsewhere: it may have left this ticket
  final ValueChanged<RequestView> onNext;

  @override
  ConsumerState<FoundCard> createState() => _FoundCardState();
}

class _FoundCardState extends ConsumerState<FoundCard> with _Run {
  var _asking = false;

  @override
  void didUpdateWidget(FoundCard old) {
    super.didUpdateWidget(old);
    if (old.r.id != widget.r.id || old.r.rev != widget.r.rev) _asking = false;
  }

  void _move({String? place, String? text}) => unawaited(
    run(() async {
      final next = await ref.read(requestProvider(widget.r.id).notifier).notHere(widget.r, place: place, text: text);
      if (mounted) widget.onNext(next);
    }),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final r = widget.r;
    // read by its own id from here on: kept while something is asked of it
    ref.watch(requestProvider(r.id).select((_) => null));
    final names = ref.watch(placeNamesProvider);
    if (!foundWorthSaying(r)) return const SizedBox.shrink();
    final place = names[r.place!.projectId];
    // the names are being read
    if (place == null) return const SizedBox.shrink();
    final code = codeOf(r);
    final guess = r.place!.by == RequestPlaceBy.ai && !r.place!.sure;
    final others = [
      if (guess)
        for (final o in r.others)
          if (names[o.projectId] case final String name) (o: o, name: name),
    ];
    final now = DateTime.now();
    final added = _added(l, r, ref.watch(authProvider.select((a) => a.me?.id)));
    final card = _Card(
      children: [
        if (r.moved case final moved?)
          _Done(
            moved.by == RequestMovedBy.ai ? l.requestFoundMovedAi(place) : l.requestFoundMoved(place),
            sub: l.requestFoundStill(shortTime(moved.at, l, now), r.ticket!.no),
          )
        else
          _Done(guess ? l.requestFoundGuess(place) : l.requestFoundSure(place), sub: whyHere(l, r.evidence)),
        if (code != null && !guess) CodeFound(code),
        for (final (:o, :name) in others)
          _Other(
            title: l.requestOtherPlace(name, o.why),
            action: r.can.move ? l.requestSwitch(name) : null,
            onTap: busy ? null : () => _move(place: o.projectId),
          ),
        if (r.can.move) ...[
          _Link(
            others.isEmpty ? l.requestNotHere : l.requestNeither,
            onTap: busy ? null : () => setState(() => _asking = !_asking),
          ),
          if (_asking) _NotHere(r: r, busy: busy, onMove: _move),
        ],
        if (error != null) CcErrorText(error!),
      ],
    );
    if (added == null) return card;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        _Card(children: [added]),
        card,
      ],
    );
  }
}

// ---------- 没找到、问一句、额度用完、没设置模型、请人看 ----------

/// What it stopped for, and the ways on.
class AskCard extends ConsumerStatefulWidget {
  const AskCard({super.key, required this.r, this.bare = false});
  final RequestView r;

  /// inside another card
  final bool bare;

  @override
  ConsumerState<AskCard> createState() => _AskCardState();
}

class _AskCardState extends ConsumerState<AskCard> with _Run {
  /// 都不是，我来说
  var _say = false;

  @override
  void didUpdateWidget(AskCard old) {
    super.didUpdateWidget(old);
    if (old.r.id != widget.r.id || old.r.rev != widget.r.rev) _say = false;
  }

  RequestNotifier get _n => ref.read(requestProvider(widget.r.id).notifier);
  void _answer({String? place, String? text}) => unawaited(run(() => _n.answer(widget.r, place: place, text: text)));

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final r = widget.r;
    if (r.progress != null) return ProgressCard(r);
    if (r.can.attach && r.attach != null) {
      final ask = [
        ..._attachAsk(
          context,
          r,
          busy: busy,
          onAnswer: (accept) => unawaited(run(() => _n.attachRepo(r, accept: accept))),
        ),
        if (error != null) CcErrorText(error!),
      ];
      return widget.bare
          ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: ask)
          : _Card(ring: true, children: ask);
    }
    final names = ref.watch(placeNamesProvider);
    final people = ref.watch(memberNamesProvider);
    final offered = [
      for (final x in r.question?.candidates ?? const <RequestCandidate>[])
        if (names[x.projectId] case final String name) (id: x.projectId, name: name, why: x.why),
    ];
    // asked for the first time: what fits a little, each with its reason; then anything else
    final choose = r.status == RequestViewStatus.asking && offered.isNotEmpty && !_say;
    final handed = r.reason == RequestViewReason.handedOver;
    final idle = const {
      RequestViewReason.noModel,
      RequestViewReason.quota,
      RequestViewReason.usedUp,
    }.contains(r.reason);
    final unbuilt = r.attach?.state == RequestAttachState.noBuild;
    final said = switch (r.reason) {
      _ when unbuilt => l.mReqNoBuild(r.attach!.repo),
      RequestViewReason.handedOver => l.requestWaitHanded(people[r.createdBy] ?? ''),
      RequestViewReason.quota => l.requestWaitQuota,
      RequestViewReason.usedUp => l.requestWaitUsedUp,
      RequestViewReason.noModel => l.requestWaitNoModel,
      RequestViewReason.failed => l.requestWaitFailed,
      RequestViewReason.skippedTransient => l.requestWaitSkippedTransient,
      _ => whyWaiting(l, r, names),
    };
    // the first sentence is what it is; the rest explains
    final stop = l.requestStop;
    final cut = said.indexOf(stop);
    final end = stop.trim();
    final title = cut < 0
        ? (said.endsWith(end) ? said.substring(0, said.length - end.length) : said)
        : said.substring(0, cut);
    final rest = cut < 0 ? '' : said.substring(cut + stop.length);
    final sub = rest.isEmpty || rest.endsWith(end) ? rest : '$rest$end';
    final helper = r.helper;
    final extra = r.can.restart && (handed || r.reason == RequestViewReason.failed)
        ? (label: handed ? l.requestRestart : l.requestRestartAgain, go: () => _n.restart(r))
        : helper != null
        ? (label: l.requestHandOver(helper.name), go: () => _n.handOver(r))
        : null;
    final body = [
      Text(
        title,
        style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.45),
      ),
      if (sub.isNotEmpty) ...[
        const SizedBox(height: 4),
        Text(sub, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
      ],
      if (r.can.answer)
        if (choose) ...[
          for (final x in offered)
            _Other(
              title: x.name,
              sub: x.why,
              action: l.requestHere,
              onTap: busy ? null : () => _answer(place: x.id),
            ),
          _Link(l.requestNone, onTap: busy ? null : () => setState(() => _say = true)),
        ] else
          _Where(
            key: ValueKey(_say),
            r: r,
            busy: busy,
            onPlace: (id) => _answer(place: id),
            onSay: idle ? null : (text) => _answer(text: text),
          ),
      if (extra != null)
        Padding(
          padding: const EdgeInsets.only(top: 8),
          child: _Chip(extra.label, primary: true, onTap: busy ? null : () => unawaited(run(extra.go))),
        ),
      if (error != null) CcErrorText(error!),
    ];
    return widget.bare ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: body) : _Card(children: body);
  }
}

/// 请人来看以后，提单人看得到的（第 38 条）：五种进度，别的不说
class ProgressCard extends StatelessWidget {
  const ProgressCard(this.r, {super.key});
  final RequestView r;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final s = r.progress!;
    final title = progressText(l, r);
    if (s == RequestProgress.looking) return GoingCard(title: title, sub: l.requestPgLookingSub);
    final over = s == RequestProgress.done || s == RequestProgress.dropped;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        _Card(
          children: [
            _Done(
              l.requestPgSeen(r.handedTo?.name ?? ''),
              sub: r.handedTo?.at == null ? null : shortTime(r.handedTo!.at!, l, DateTime.now()),
            ),
            if (over) ...[const SizedBox(height: 10), _Done(title)],
          ],
        ),
        if (!over)
          GoingCard(title: title, sub: s == RequestProgress.fixing ? l.requestPgFixingSub : l.requestPgReviewSub),
      ],
    );
  }
}

/// Instead of a report that cannot be shown; whether it was deleted or is not theirs to see is one sentence.
class RequestUnread extends StatelessWidget {
  const RequestUnread(this.failure, {super.key, required this.onRetry});
  final Object failure;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final gone = requestGone(failure);
    final f = ApiFailure.from(failure);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              gone
                  ? l.requestGone
                  : f.offline
                  ? l.mLoginServerDown
                  : f.message,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 15, color: context.cc.text2, height: 1.5),
            ),
            if (!gone) CupertinoButton(onPressed: onRetry, child: Text(l.requestRetry)),
          ],
        ),
      ),
    );
  }
}

// ---------- 对话里的结果卡（第 43 条） ----------

class RequestCard extends ConsumerStatefulWidget {
  const RequestCard({super.key, required this.id, required this.onTicket, this.onTask});
  final String id;
  final ValueChanged<String> onTicket;

  /// the task that works on its ticket
  final ValueChanged<String>? onTask;

  @override
  ConsumerState<RequestCard> createState() => _RequestCardState();
}

class _RequestCardState extends ConsumerState<RequestCard> with _Run {
  int? _askedAt;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(requestProvider(widget.id));
    final r = requestGone(async.error) ? null : async.value;
    // gone, not theirs to see, or not read yet: the conversation goes on without it, as on PC
    if (r == null) return const SizedBox.shrink();
    final names = ref.watch(placeNamesProvider);
    final state = requestState(l, r);
    final ticket = r.ticket;
    final place = names[r.place?.projectId];
    final code = codeOf(r);
    final why = whyHere(l, r.evidence);
    final other = r.place != null && !r.place!.sure
        ? r.others.where((o) => names.containsKey(o.projectId)).firstOrNull
        : null;
    final doing = ticket == null || widget.onTask == null
        ? null
        : ref
              .watch(aiSessionsProvider)
              .value
              ?.where((s) => s.task?.workItemId == ticket.id && s.task!.steps.isNotEmpty)
              .firstOrNull;
    final asking = _askedAt == r.rev;
    void move({String? place, String? text}) =>
        unawaited(run(() => ref.read(requestProvider(widget.id).notifier).notHere(r, place: place, text: text)));
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  ticket?.title ?? r.title,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              const SizedBox(width: 8),
              CcTag(state.text, tone: tagTone(state.tone)),
            ],
          ),
          if (r.status == RequestViewStatus.finding) ...[
            const SizedBox(height: 10),
            FindingCard(r),
          ] else if (ticket == null) ...[
            const SizedBox(height: 10),
            AskCard(r: r, bare: true),
          ] else if (r.joined case final joined?) ...[
            const SizedBox(height: 10),
            Text(
              joined.together ? l.sameTogether(ticket.no) : saidBefore(l, joined, state.text),
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text, height: 1.5),
            ),
            const SizedBox(height: 3),
            Text(
              r.files.isEmpty ? l.sameSaidSub : l.sameSaidSubFiles,
              style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
            ),
          ] else if (place != null) ...[
            if (_added(l, r, ref.watch(authProvider.select((a) => a.me?.id))) case final added?) ...[
              const SizedBox(height: 10),
              added,
            ],
            if (r.moved case final moved?) ...[
              const SizedBox(height: 10),
              _Done(
                moved.by == RequestMovedBy.ai ? l.requestFoundMovedAi(place) : l.requestFoundMoved(place),
                sub: l.requestFoundStill(shortTime(moved.at, l, DateTime.now()), ticket.no),
              ),
            ],
            if (code != null) CodeFound(code),
            if (why.isNotEmpty) ...[
              const SizedBox(height: 10),
              Text(l.requestFoundWhere(place, why), style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
            ],
            if (other != null && r.can.move)
              _Other(
                title: l.requestOtherPlace(names[other.projectId]!, other.why),
                action: l.requestSwitch(names[other.projectId]!),
                onTap: busy ? null : () => move(place: other.projectId),
              ),
          ],
          if (doing != null) AicTaskLine(task: doing.task!, onOpen: () => widget.onTask!(doing.id)),
          if (ticket != null) ...[
            const SizedBox(height: 10),
            Row(
              spacing: 8,
              children: [
                Expanded(
                  child: Text(ticket.no, style: TextStyle(fontSize: 12, color: c.text3)),
                ),
                if (r.joined != null && r.can.split)
                  _Chip(l.sameNot, onTap: busy ? null : () => unawaited(run(() => splitRequest(ref, r)))),
                if (r.can.move)
                  _Chip(l.requestNotHere, onTap: busy ? null : () => setState(() => _askedAt = asking ? null : r.rev)),
                _Chip(l.requestGo, onTap: () => widget.onTicket(ticket.id)),
              ],
            ),
            if (asking && r.can.move) ...[const SizedBox(height: 10), _NotHere(r: r, busy: busy, onMove: move)],
          ],
          if (error != null) CcErrorText(error!),
        ],
      ),
    );
  }
}
