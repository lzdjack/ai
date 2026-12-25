// AI 记住的（SE5a、SE8，定稿图 `移动端-AI同事-AI记住的`，照 packages/workbench-ui/src/ai-memory.tsx）：「话题和任务」最下面
// 一行进来，一个列表，能搜。等我点头的排最前，能「不对」「对」；其余点开看从哪来，能改能删；最下面教它一句。
import 'dart:async';
import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/lessons.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart' show AicInputBar, AicSendButton;
import 'ai_teach.dart' show clashOr, showEditSentence;
import 'review_dock.dart' show showFailure;

/// 只有我用的一条最多多长（ai-memory.tsx MAX.mine）
const _mineMax = 500;

/// 有效期的三个选项（ai-memory.tsx expiryAt）
DateTime? _expiryAt(String e) {
  final now = DateTime.now();
  return switch (e) {
    'today' => DateTime(now.year, now.month, now.day, 23, 59),
    'week' => now.add(const Duration(days: 7)),
    _ => null,
  };
}

String _date(DateTime at, L l) {
  final d = at.toLocal();
  return l.rememberedDate(d.day, d.month);
}

/// 句子下面那行小字：谁用、谁教的、用没用上（ai-memory.tsx metaOf）
String _meta(RememberedRow r, L l, String? me) {
  if (r.ref.kind != RememberedRefKind.shared) {
    final until = r.expiresAt;
    return '${r.scopeText} · ${until == null ? _date(r.updatedAt, l) : l.rememberedUntil(_date(until, l))}';
  }
  final refs = r.from.ticketRefs;
  final by = switch (r.by) {
    null => null,
    final x when x.userId == me => l.rememberedByMe,
    final x when x.left => l.rememberedByLeft(x.name),
    final x => l.rememberedBy(x.name),
  };
  final used = r.used60d ?? 0;
  final old = DateTime.now().difference(r.updatedAt).inDays >= 60;
  return [
    r.scopeText,
    if (r.from.kind == RememberedFromKind.feedback && refs.isNotEmpty)
      l.rememberedLearned(refs.length)
    else if (by != null)
      r.status == RememberedRowStatus.pending && refs.isNotEmpty ? l.rememberedFromTicket(by, refs.first) : by,
    if (used > 0) l.rememberedUsed(used) else if (r.used60d == 0 && old) l.rememberedUnused,
  ].join(' · ');
}

/// 点开以后的两行：给谁用、谁哪天从哪张单教的；用没用上
String _whence(RememberedRow r, L l, String? me) {
  if (r.ref.kind != RememberedRefKind.shared) return _meta(r, l, me);
  final refs = r.from.ticketRefs;
  final at = _date(r.updatedAt, l);
  final who = switch (r.by) {
    null => null,
    final x when x.userId == me => l.mRememberedMe,
    final x when x.left => l.mRememberedWhoLeft(x.name),
    final x => x.name,
  };
  final used = r.used60d ?? 0;
  return [
    [
      r.scopeText,
      if (r.from.kind == RememberedFromKind.feedback && refs.isNotEmpty)
        l.rememberedLearned(refs.length)
      else if (who != null)
        refs.isEmpty ? l.mRememberedOn(at, who) : l.mRememberedOnTicket(at, refs.first, who),
    ].join(' · '),
    if (r.from.said.isNotEmpty)
      for (final x in r.from.said)
        '${x.ticketRef}${l.rememberedSaid(_date(x.at, l), x.text, x.by.userId == me ? l.mRememberedMe : x.by.name)}'
    else if (r.from.kind == RememberedFromKind.feedback && refs.isNotEmpty)
      refs.join(l.rememberedNamesSep),
    if (used > 0) l.mRememberedUsed60d(used),
  ].join('\n');
}

/// 「话题和任务」最下面那一行：一共几条，有等我点头的标橙
class AiMemoryEntry extends ConsumerWidget {
  const AiMemoryEntry({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final book = ref.watch(rememberedProvider).value;
    final pending = book?.toDecide ?? 0;
    final n = book?.total ?? 0;
    return Padding(
      padding: const EdgeInsets.only(top: 14),
      child: CcGlass(
        radius: 18,
        padding: const EdgeInsets.all(4),
        child: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () =>
              Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => AiMemoryPage(back: l.mAicListTitle))),
          child: Container(
            constraints: const BoxConstraints(minHeight: 56),
            padding: const EdgeInsets.all(10),
            child: Row(
              children: [
                Container(
                  width: 28,
                  height: 28,
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                  child: Icon(CupertinoIcons.book, size: 14, color: c.text2),
                ),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.rememberedTitle,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        pending > 0 ? l.rememberedRowPending(pending, n) : l.rememberedRow(n),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 12.5,
                          color: pending > 0 ? c.inkOrange : c.text3,
                          fontWeight: pending > 0 ? FontWeight.w600 : null,
                        ),
                      ),
                    ],
                  ),
                ),
                Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class AiMemoryPage extends ConsumerStatefulWidget {
  const AiMemoryPage({super.key, required this.back});

  /// 从哪儿进来的
  final String back;

  @override
  ConsumerState<AiMemoryPage> createState() => _AiMemoryPageState();
}

class _AiMemoryPageState extends ConsumerState<AiMemoryPage> {
  var _busy = false;
  final _search = TextEditingController();
  final _teachText = TextEditingController();
  Timer? _typing;
  Timer? _undoable;

  /// 刚教完：记住了、换掉了旧的，或者等谁点头
  CreatedLesson? _done;
  String? _teachError;
  var _teaching = false;

  /// 离开这一页时用：那时不能再用 ref
  late final _query = ref.read(rememberedQueryProvider.notifier);
  late final _forgotten = ref.read(forgottenProvider.notifier);

  @override
  void initState() {
    super.initState();
    _query;
    _forgotten;
    _teachText.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _typing?.cancel();
    _undoable?.cancel();
    _search.dispose();
    _teachText.dispose();
    // 刚删的这时真的删；搜索的字清掉。页面拆的时候不能改状态，等它拆完
    unawaited(
      Future.microtask(() {
        _query.set('');
        return _forgotten.settle().catchError((Object _) {});
      }),
    );
    super.dispose();
  }

  void _searched(String q) {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 250), () => _query.set(q.trim()));
  }

  Future<void> _act(Future<void> Function(CcApi api, String ws) fn) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await fn(ref.read(apiProvider), ref.read(authProvider).workspaceId!);
      ref.invalidate(rememberedProvider);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _teach(CreateLessonRequest body, {bool clear = false}) async {
    if (_teaching) return;
    final l = L.of(context);
    setState(() {
      _teaching = true;
      _teachError = null;
      _done = null;
    });
    try {
      final x = await ref
          .read(apiProvider)
          .lessons
          .postWorkspacesLessons(ws: ref.read(authProvider).workspaceId!, body: body);
      ref.invalidate(rememberedProvider);
      if (!mounted) return;
      if (clear) _teachText.clear();
      setState(() => _done = x);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (mounted) {
        setState(
          () => _teachError = f.offline
              ? l.mLoginServerDown
              : f.message.isEmpty
              ? l.teachFailed
              : f.message,
        );
      }
    } finally {
      if (mounted) setState(() => _teaching = false);
    }
  }

  /// 删：先藏起来，几秒后真的删；上一条还没删完的现在就删
  Future<void> _delete(RememberedRow r) async {
    _undoable?.cancel();
    final before = _settle();
    _forgotten.put(r);
    _undoable = Timer(const Duration(seconds: 6), () => unawaited(_settle()));
    await before;
  }

  Future<void> _settle() async {
    try {
      await _forgotten.settle();
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    }
  }

  Future<void> _yes(RememberedRow r) => _act(
    (api, ws) => r.ref.kind == RememberedRefKind.shared
        ? api.lessons.postWorkspacesLessonsByIdApprove(
            ws: ws,
            id: r.ref.id,
            body: ApproveLessonRequest(rev: r.rev),
          )
        : api.ai.postWorkspacesAiMemoriesByIdConfirm(ws: ws, id: r.ref.id),
  );

  Future<void> _no(RememberedRow r) => r.ref.kind == RememberedRefKind.shared
      ? _act(
          (api, ws) => api.lessons.postWorkspacesLessonsByIdReject(
            ws: ws,
            id: r.ref.id,
            body: RejectLessonRequest(rev: r.rev),
          ),
        )
      : _act((api, ws) => api.ai.deleteWorkspacesAiMemoriesById(ws: ws, id: r.ref.id));

  /// 点开一条：从哪来，能改能删；记住的要求改的是什么时候用、用到哪天
  Future<void> _open(RememberedRow r) async {
    final l = L.of(context);
    final c = context.cc;
    if (r.ref.kind == RememberedRefKind.rule) {
      AiConstraint? rule;
      await _act((api, ws) async {
        final all = await api.ai.getWorkspacesAiConstraints(ws: ws);
        rule = all.items.where((x) => x.id == r.ref.id).firstOrNull;
      });
      if (rule case final x? when mounted) await _ruleMenu(x);
      return;
    }
    final me = ref.read(authProvider).me?.id;
    final wait = r.status == RememberedRowStatus.pending && !r.can.decide ? decidersText(r.deciders, l) : null;
    final pick = await showCupertinoModalPopup<String>(
      context: context,
      builder: (sheet) => CcSheet(
        children: [
          Text(
            r.text,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text, height: 1.4),
          ),
          const SizedBox(height: 6),
          Text(_whence(r, l, me), style: TextStyle(fontSize: 13, color: c.text3, height: 1.6)),
          if (wait != null)
            Text(
              r.can.edit ? l.rememberedWait(wait) : l.rememberedWaitNote(wait),
              style: TextStyle(fontSize: 13, color: c.inkOrange, height: 1.6),
            ),
          if (r.can.edit || r.can.delete) ...[
            const SizedBox(height: 16),
            Row(
              spacing: 8,
              children: [
                if (r.can.delete)
                  Expanded(
                    child: CcPrimaryButton(
                      label: l.mRememberedForget,
                      secondary: true,
                      danger: true,
                      onPressed: () => Navigator.of(sheet).pop('delete'),
                    ),
                  ),
                if (r.can.edit)
                  Expanded(
                    child: CcPrimaryButton(label: l.mRememberedEdit, onPressed: () => Navigator.of(sheet).pop('edit')),
                  ),
              ],
            ),
          ],
          if (r.can.delete) ...[
            const SizedBox(height: 10),
            Text(
              l.mRememberedForgetNote,
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 12, color: c.text3),
            ),
          ],
        ],
      ),
    );
    if (!mounted) return;
    if (pick == 'delete') await _delete(r);
    if (pick == 'edit') await _edit(r);
  }

  Future<void> _edit(RememberedRow r) {
    final l = L.of(context);
    final shared = r.ref.kind == RememberedRefKind.shared;
    // 等我点头的：保存就算点头
    final decide = shared && r.can.decide;
    final wait = r.status == RememberedRowStatus.pending && !decide;
    // 弹层开着的时候可能重读过：版本号用现在的
    RememberedRow? now() => ref
        .read(rememberedProvider)
        .value
        ?.items
        .where((x) => x.ref.kind == r.ref.kind && x.ref.id == r.ref.id)
        .firstOrNull;
    return showEditSentence(
      context,
      text: r.text,
      max: shared ? lessonTextMax : _mineMax,
      wait: wait,
      hint: !shared
          ? l.rememberedEditHintMine
          : decide
          ? l.rememberedEditHintYes
          : wait
          ? l.mTeachEditWait(decidersText(r.deciders, l))
          : l.rememberedEditHint,
      onSave: (text) async {
        final was = now() ?? r;
        if (text == was.text && !decide) return;
        final api = ref.read(apiProvider);
        final ws = ref.read(authProvider).workspaceId!;
        try {
          if (decide) {
            await api.lessons.postWorkspacesLessonsByIdApprove(
              ws: ws,
              id: r.ref.id,
              body: ApproveLessonRequest(rev: was.rev, text: text),
            );
          } else if (shared) {
            await api.lessons.patchWorkspacesLessonsById(
              ws: ws,
              id: r.ref.id,
              body: UpdateLessonRequest(text: text, rev: was.rev),
            );
          } else {
            await api.ai.patchWorkspacesAiMemoriesById(
              ws: ws,
              id: r.ref.id,
              body: SaveAiMemoryRequest(text: text),
            );
          }
        } on Object catch (e) {
          await clashOr(ApiFailure.from(e), l, () async {
            ref.invalidate(rememberedProvider);
            await ref.read(rememberedProvider.future);
            return mounted ? now()?.text : null;
          });
        }
        if (mounted) ref.invalidate(rememberedProvider);
      },
    );
  }

  /// 一条记住的要求的「…」：改范围、改有效期、删除（原话不能改）
  Future<void> _ruleMenu(AiConstraint r) async {
    final l = L.of(context);
    final toUser = r.scope == AiConstraintScope.session;
    final pick = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        message: Text(l.aicRuleQuote(r.text), maxLines: 3, overflow: TextOverflow.ellipsis),
        actions: [
          CupertinoActionSheetAction(
            onPressed: () => Navigator.of(ctx).pop('scope'),
            child: Text(toUser ? l.mAicRuleToUser : l.mAicRuleToSession),
          ),
          for (final (k, label) in [
            ('never', l.aicRuleExpiryNever),
            ('today', l.aicRuleExpiryToday),
            ('week', l.aicRuleExpiryWeek),
          ])
            CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(k), child: Text(label)),
          CupertinoActionSheetAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop('delete'),
            child: Text(l.aicRuleForget),
          ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(l.rememberedCancel),
        ),
      ),
    );
    if (pick == null || !mounted) return;
    if (pick == 'delete') {
      await _act((api, ws) => api.ai.deleteWorkspacesAiConstraintsById(ws: ws, id: r.id));
      return;
    }
    final scope = switch ((pick, r.scope)) {
      ('scope', AiConstraintScope.session) => UpdateAiConstraintRequestScope.user,
      ('scope', _) => UpdateAiConstraintRequestScope.session,
      (_, AiConstraintScope.session) => UpdateAiConstraintRequestScope.session,
      _ => UpdateAiConstraintRequestScope.user,
    };
    await _act(
      (api, ws) => api.ai.patchWorkspacesAiConstraintsById(
        ws: ws,
        id: r.id,
        body: UpdateAiConstraintRequest(scope: scope, expiresAt: pick == 'scope' ? r.expiresAt : _expiryAt(pick)),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider.select((a) => a.me?.id));
    final gone = ref.watch(forgottenProvider);
    final q = ref.watch(rememberedQueryProvider);
    final list = ref.watch(rememberedProvider);
    final b = list.value;
    final items = b?.items ?? const <RememberedRow>[];
    final first = [
      for (final r in items)
        if (r.can.decide) r,
    ];
    final rest = [
      for (final r in items)
        if (!r.can.decide) r,
    ];
    final typed = _teachText.text.trim();
    final teach = typed.isEmpty || _teaching
        ? null
        : () => unawaited(_teach(CreateLessonRequest(text: typed), clear: true));
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: widget.back, title: l.rememberedTitle),
          Expanded(
            child: b == null
                ? Center(
                    child: list.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(rememberedProvider),
                            child: Text(l.rememberedFailed, style: TextStyle(fontSize: 14, color: c.text2)),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ShaderMask(
                    blendMode: BlendMode.dstIn,
                    // 下面还有：到输入框跟前淡出去
                    shaderCallback: (r) => LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: const [Color(0xFF000000), Color(0x00000000)],
                      stops: [1 - 28 / r.height, 1],
                    ).createShader(r),
                    child: ListView(
                      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                      padding: const EdgeInsets.fromLTRB(16, 4, 16, 28),
                      children: [
                        _Search(controller: _search, onChanged: _searched),
                        if (first.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          _Pending(
                            items: [for (final r in first) (r: r, meta: _meta(r, l, me))],
                            busy: _busy,
                            onOpen: (r) => unawaited(_open(r)),
                            onNo: (r) => unawaited(_no(r)),
                            onYes: (r) => unawaited(_yes(r)),
                          ),
                        ],
                        if (rest.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          CcGlass(
                            radius: 18,
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 3),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.stretch,
                              children: [
                                for (final (i, r) in rest.indexed)
                                  if (gone?.ref.kind == r.ref.kind && gone?.ref.id == r.ref.id)
                                    _Gone(first: i == 0, row: r, onUndo: _forgotten.undo)
                                  else
                                    _Row(
                                      first: i == 0,
                                      text: r.text,
                                      meta: _meta(r, l, me),
                                      wait: r.status == RememberedRowStatus.pending
                                          ? l.rememberedWait(decidersText(r.deciders, l))
                                          : null,
                                      onOpen: () => unawaited(_open(r)),
                                    ),
                              ],
                            ),
                          ),
                        ],
                        if (items.isEmpty)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 40),
                            child: Column(
                              spacing: 6,
                              children: [
                                Text(
                                  q.isEmpty ? l.rememberedEmpty : l.rememberedNone(q),
                                  textAlign: TextAlign.center,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                                ),
                                Text(
                                  q.isEmpty ? '${l.rememberedEmptySub}\n${l.rememberedEmptySub2}' : l.rememberedNoneSub,
                                  textAlign: TextAlign.center,
                                  style: TextStyle(fontSize: 13, color: c.text2, height: 1.6),
                                ),
                              ],
                            ),
                          ),
                        if (b.hasMore)
                          CupertinoButton(
                            onPressed: () => unawaited(
                              ref.read(rememberedProvider.notifier).more().catchError((Object e) async {
                                if (context.mounted) await showFailure(context, ApiFailure.from(e));
                              }),
                            ),
                            child: Text(l.rememberedMore, style: TextStyle(fontSize: 14, color: c.inkBlue)),
                          ),
                      ],
                    ),
                  ),
          ),
          if (b != null)
            Padding(
              padding: EdgeInsets.fromLTRB(
                14,
                0,
                14,
                12 + math.max(MediaQuery.paddingOf(context).bottom, MediaQuery.viewInsetsOf(context).bottom),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (_teachError case final e?)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(4, 0, 4, 8),
                      child: Text(e, style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.5)),
                    ),
                  if (_done case final x?)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: Row(
                        children: [
                          Expanded(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(vertical: 6),
                              child: Semantics(
                                liveRegion: true,
                                child: Text(
                                  taughtText(x, l),
                                  style: TextStyle(
                                    fontSize: 13,
                                    color: x.status == CreatedLessonStatus.pending ? c.inkOrange : c.text2,
                                    height: 1.5,
                                  ),
                                ),
                              ),
                            ),
                          ),
                          if (x.replaces case final old? when x.status == CreatedLessonStatus.active)
                            CupertinoButton(
                              padding: const EdgeInsets.only(left: 10),
                              minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                              onPressed: _teaching ? null : () => unawaited(_teach(KeepBothRequest(text: old.text))),
                              child: Text(
                                l.rememberedKeepBoth,
                                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                              ),
                            ),
                        ],
                      ),
                    ),
                  AicInputBar(
                    controller: _teachText,
                    placeholder: l.mRememberedPh,
                    maxLength: lessonTextMax,
                    onSubmitted: () => teach?.call(),
                    button: AicSendButton(label: l.rememberedTeach, busy: _teaching, lit: teach != null, onTap: teach),
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// 「搜一搜」
class _Search extends StatelessWidget {
  const _Search({required this.controller, required this.onChanged});
  final TextEditingController controller;
  final ValueChanged<String> onChanged;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: CcSize.mTouch,
      padding: const EdgeInsets.symmetric(horizontal: 12),
      decoration: BoxDecoration(
        color: c.well,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: c.hair),
      ),
      child: Row(
        children: [
          Icon(CupertinoIcons.search, size: 17, color: c.text3),
          const SizedBox(width: 8),
          Expanded(
            child: CupertinoTextField(
              controller: controller,
              onChanged: onChanged,
              placeholder: L.of(context).rememberedSearch,
              placeholderStyle: TextStyle(fontSize: 14, color: c.text3),
              style: TextStyle(fontSize: 14, color: c.text),
              decoration: null,
              padding: EdgeInsets.zero,
              textInputAction: TextInputAction.search,
              clearButtonMode: OverlayVisibilityMode.editing,
            ),
          ),
        ],
      ),
    );
  }
}

/// 刚删的那条：几秒里能撤销
class _Gone extends StatelessWidget {
  const _Gone({required this.first, required this.row, required this.onUndo});
  final bool first;
  final RememberedRow row;
  final VoidCallback onUndo;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 5),
      decoration: BoxDecoration(
        border: first ? null : Border(top: BorderSide(color: c.hair)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(l.rememberedForgot(row.text), style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
              ),
              CupertinoButton(
                padding: const EdgeInsets.only(left: 10),
                minimumSize: const Size(CcSize.mTouch, CcSize.mTouch),
                onPressed: onUndo,
                child: Text(
                  l.rememberedUndo,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                ),
              ),
            ],
          ),
          if (row.ref.kind == RememberedRefKind.shared && row.status == RememberedRowStatus.active)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Text(l.rememberedForgotNote, style: TextStyle(fontSize: 12, color: c.text3)),
            ),
        ],
      ),
    );
  }
}

/// 一行：正文、下面一行出处，右边「…」；等别人点头的多一行橙字
class _Row extends StatelessWidget {
  const _Row({required this.first, required this.text, required this.meta, required this.onOpen, this.wait});
  final bool first;
  final String text;
  final String meta;
  final VoidCallback onOpen;
  final String? wait;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onOpen,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 11),
        decoration: BoxDecoration(
          border: first ? null : Border(top: BorderSide(color: c.hair)),
        ),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(text, style: TextStyle(fontSize: 15, color: c.text, height: 1.5)),
                  const SizedBox(height: 3),
                  Text(meta, style: TextStyle(fontSize: 12, color: c.text3)),
                  if (wait case final w?) ...[
                    const SizedBox(height: 3),
                    Text(w, style: TextStyle(fontSize: 12, color: c.inkOrange)),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 10),
            Icon(CupertinoIcons.ellipsis, size: 17, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// 等我点头：橙色描边；每条原话、出处，「不对」「对」；点那句话看是从哪来的
class _Pending extends StatelessWidget {
  const _Pending({
    required this.items,
    required this.busy,
    required this.onOpen,
    required this.onNo,
    required this.onYes,
  });
  final List<({RememberedRow r, String meta})> items;
  final bool busy;
  final void Function(RememberedRow r) onOpen;
  final void Function(RememberedRow r) onNo;
  final void Function(RememberedRow r) onYes;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: c.glass,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: Color.lerp(c.stroke, c.orange, .4)!),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, x) in items.indexed)
            Container(
              padding: EdgeInsets.only(top: i == 0 ? 0 : 12),
              margin: EdgeInsets.only(top: i == 0 ? 0 : 12),
              decoration: BoxDecoration(
                border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => onOpen(x.r),
                    child: Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(x.r.text, style: TextStyle(fontSize: 15, color: c.text, height: 1.5)),
                          const SizedBox(height: 3),
                          Text(x.meta, style: TextStyle(fontSize: 12, color: c.text3)),
                        ],
                      ),
                    ),
                  ),
                  Row(
                    children: [
                      Expanded(
                        child: CcPrimaryButton(
                          label: l.rememberedNo,
                          secondary: true,
                          onPressed: busy ? null : () => onNo(x.r),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: CcPrimaryButton(label: l.rememberedYes, onPressed: busy ? null : () => onYes(x.r)),
                      ),
                    ],
                  ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
