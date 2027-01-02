// 这张单放到哪个项目（docs/10 §17.16 第 27 条；定稿图 `移动端-项目-子任务和回报` 第 4 屏）：AI 觉得像的排在前面，别的搜着选，
// 选好马上开始修；不用修的直接去掉。两个人同时选，后一个看到已经放到哪了。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/work.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'review_dock.dart' show showNote;
import 'work_parts.dart';

Future<void> showPlace(BuildContext context, WorkRow row) async {
  final app = ProviderScope.containerOf(context, listen: false);
  final said = await showCupertinoModalPopup<String>(context: context, builder: (_) => PlaceSheet(row));
  app.invalidate(workProvider);
  // 别人先放好了，说一声放到哪
  if (said != null && context.mounted) await showNote(context, said);
}

class PlaceSheet extends ConsumerStatefulWidget {
  const PlaceSheet(this.row, {super.key});
  final WorkRow row;

  @override
  ConsumerState<PlaceSheet> createState() => _PlaceSheetState();
}

class _PlaceSheetState extends ConsumerState<PlaceSheet> {
  late String? _at = widget.row.places?.firstOrNull?.id;
  final _q = TextEditingController();
  var _others = false;
  var _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _q.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function(RequestNotifier n, RequestView r) fn) async {
    final r = ref.read(requestProvider(widget.row.ref.id)).value;
    if (_busy || r == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn(ref.read(requestProvider(r.id).notifier), r);
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      // 晚了一步：这张已经不用选了
      if (const {'place.taken', 'place.taken_unseen', 'request.not_found'}.contains(f.code)) {
        return Navigator.of(context).pop(f.code == 'request.not_found' ? L.of(context).mPlaceGone : f.message);
      }
      setState(() {
        _busy = false;
        _error = f.offline ? L.of(context).mLoginServerDown : f.message;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final row = widget.row;
    final read = ref.watch(requestProvider(row.ref.id));
    final r = read.value;
    final like = row.places ?? const <Places>[];
    final all = _others ? ref.watch(placesProvider) : null;
    final q = _q.text.trim().toLowerCase();
    final rest = [
      for (final p in all?.value ?? const <PlaceRef>[])
        if (!like.any((x) => x.id == p.id) && (q.isEmpty || p.name.toLowerCase().contains(q))) p,
    ];
    final name = like.where((x) => x.id == _at).firstOrNull?.name ?? rest.where((x) => x.id == _at).firstOrNull?.name;
    Widget option(String id, String title, String sub) => Semantics(
      button: true,
      inMutuallyExclusiveGroup: true,
      selected: _at == id,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => setState(() => _at = id),
        child: Container(
          constraints: const BoxConstraints(minHeight: 60),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: c.hair)),
          ),
          child: Row(
            children: [
              ProjectTile(title, size: 34),
              const SizedBox(width: 12),
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      if (sub.isNotEmpty) Text(sub, style: TextStyle(fontSize: 12.5, height: 1.4, color: c.text3)),
                    ],
                  ),
                ),
              ),
              if (_at == id) Icon(CupertinoIcons.checkmark_alt, size: 20, color: c.inkBlue),
            ],
          ),
        ),
      ),
    );
    return CcSheet(
      footer: Padding(
        padding: const EdgeInsets.only(top: 12),
        child: Row(
          children: [
            Expanded(
              child: CcPrimaryButton(
                label: l.placeDrop,
                secondary: true,
                onPressed: _busy || r == null ? null : () => unawaited(_run((n, r) => n.drop(r))),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              flex: 2,
              child: CcPrimaryButton(
                label: name == null ? l.placeTitle : l.mPlaceGo(name),
                busy: _busy,
                onPressed: name == null || r == null ? null : () => unawaited(_run((n, r) => n.answer(r, place: _at))),
              ),
            ),
          ],
        ),
      ),
      children: [
        Text(
          row.title,
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
        ),
        if ([?row.by, ?(r?.source?.key ?? row.no)].join(' · ') case final who when who.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: Text(who, style: TextStyle(fontSize: 12.5, color: c.text3)),
          ),
        if (r != null && r.text.trim().isNotEmpty && r.text.trim() != row.title)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(
              '「${r.text.trim()}」',
              maxLines: 8,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 15, height: 1.6, color: c.text),
            ),
          ),
        if (read.hasError && r == null)
          RequestReadFailed(read.error!, onRetry: ref.read(requestProvider(row.ref.id).notifier).reload),
        Padding(
          padding: const EdgeInsets.only(top: 8, bottom: 8),
          child: Text(l.placeTitle, style: TextStyle(fontSize: 14, color: c.text2)),
        ),
        for (final p in like) option(p.id, p.name, p.why),
        if (!_others)
          Semantics(
            button: true,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _others = true),
              child: Container(
                constraints: const BoxConstraints(minHeight: 56),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.hair)),
                ),
                child: Row(
                  children: [
                    SizedBox(width: 34, child: Icon(CupertinoIcons.search, size: 18, color: c.text2)),
                    const SizedBox(width: 12),
                    Text(
                      l.placeOther,
                      style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: c.text),
                    ),
                  ],
                ),
              ),
            ),
          )
        else ...[
          WorkSearch(controller: _q, placeholder: l.placeSearch, autofocus: true),
          const SizedBox(height: 8),
          if (all!.hasError && !all.hasValue)
            CupertinoButton(
              onPressed: () => ref.invalidate(placesProvider),
              child: Text(l.mPjFailed, style: TextStyle(fontSize: 14, color: c.inkBlue)),
            )
          else if (!all.hasValue)
            const Padding(padding: EdgeInsets.all(14), child: CupertinoActivityIndicator())
          else if (rest.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 14),
              child: Text(l.placeNone, style: TextStyle(fontSize: 14, color: c.text3)),
            ),
          for (final p in rest) option(p.id, p.name, ''),
        ],
        if (_error case final e?) CcErrorText(e),
      ],
    );
  }
}

/// 这张单没读到：说原因，能重试
class RequestReadFailed extends StatelessWidget {
  const RequestReadFailed(this.failure, {super.key, required this.onRetry});
  final Object failure;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final f = ApiFailure.from(failure);
    final gone = requestGone(failure);
    return Row(
      children: [
        Expanded(
          child: CcErrorText(
            gone
                ? l.mPlaceGone
                : f.offline
                ? l.mLoginServerDown
                : f.message,
          ),
        ),
        if (!gone)
          CupertinoButton(
            padding: const EdgeInsets.only(left: 10),
            minimumSize: const Size(0, CcSize.mTouch),
            onPressed: onRetry,
            child: Text(l.mWorkAgain, style: TextStyle(fontSize: 14, color: context.cc.inkBlue)),
          ),
      ],
    );
  }
}
