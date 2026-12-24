// AI 记住的（SE5a，照 packages/workbench-ui/src/ai-memory.tsx）：「话题和任务」最下面一行进来，一个列表。等我点头的
// 排最前，能「不对」「对」；其余点「…」改、删；最下面教它一句。手机自己的界面由 SE8 照定稿图再做。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'review_dock.dart' show showFailure;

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
    if (r.from.kind == RememberedFromKind.review && refs.isNotEmpty)
      l.rememberedLearned(refs.length)
    else if (by != null)
      r.status == RememberedRowStatus.pending && refs.isNotEmpty ? l.rememberedFromTicket(by, refs.first) : by,
    if (used > 0) l.rememberedUsed(used) else if (r.used60d == 0 && old) l.rememberedUnused,
  ].join(' · ');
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
          onTap: () => Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const AiMemoryPage())),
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
  const AiMemoryPage({super.key});

  @override
  ConsumerState<AiMemoryPage> createState() => _AiMemoryPageState();
}

class _AiMemoryPageState extends ConsumerState<AiMemoryPage> {
  var _busy = false;

  /// 刚教完：记住了、换掉了旧的，或者等谁点头
  String? _said;

  Future<void> _act(Future<void> Function(CcApi api, String ws) fn) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _said = null;
    });
    try {
      await fn(ref.read(apiProvider), ref.read(authProvider).workspaceId!);
      ref.invalidate(rememberedProvider);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 写一条或改一条：弹一个输入框，返回写好的字（取消返回 null）
  Future<String?> _typed(String title, {String text = '', int max = 300}) async {
    final l = L.of(context);
    final input = TextEditingController(text: text);
    final typed = await showCupertinoDialog<String>(
      context: context,
      barrierDismissible: true,
      builder: (ctx) => CupertinoAlertDialog(
        title: Text(title),
        content: Padding(
          padding: const EdgeInsets.only(top: 10),
          child: CupertinoTextField(
            controller: input,
            autofocus: true,
            maxLength: max,
            minLines: 2,
            maxLines: 5,
            style: const TextStyle(fontSize: 14),
          ),
        ),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.rememberedCancel)),
          CupertinoDialogAction(
            isDefaultAction: true,
            onPressed: () => Navigator.of(ctx).pop(input.text.trim()),
            child: Text(l.rememberedSave),
          ),
        ],
      ),
    );
    input.dispose();
    return typed == null || typed.isEmpty ? null : typed;
  }

  Future<void> _teach() async {
    final l = L.of(context);
    final text = await _typed(l.rememberedPh);
    if (text == null) return;
    await _act((api, ws) async {
      final x = await api.lessons.postWorkspacesLessons(
        ws: ws,
        body: CreateLessonRequest(text: text),
      );
      final old = x.replaces;
      _said = switch (x.status) {
        CreatedLessonStatus.pending => l.rememberedAsked(decidersText(x.deciders, l)),
        _ when old != null => l.rememberedReplaced(old.text),
        _ => l.rememberedSaved,
      };
    });
  }

  Future<void> _delete(RememberedRow r) => _act(
    (api, ws) => switch (r.ref.kind) {
      RememberedRefKind.shared => api.lessons.deleteWorkspacesLessonsById(ws: ws, id: r.ref.id, rev: r.rev),
      RememberedRefKind.rule => api.ai.deleteWorkspacesAiConstraintsById(ws: ws, id: r.ref.id),
      _ => api.ai.deleteWorkspacesAiMemoriesById(ws: ws, id: r.ref.id),
    },
  );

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
      : _delete(r);

  /// 一条的「…」：改、删；记住的要求改的是什么时候用、用到哪天
  Future<void> _menu(RememberedRow r) async {
    final l = L.of(context);
    if (r.ref.kind == RememberedRefKind.rule) {
      AiConstraint? rule;
      await _act((api, ws) async {
        final all = await api.ai.getWorkspacesAiConstraints(ws: ws);
        rule = all.items.where((x) => x.id == r.ref.id).firstOrNull;
      });
      if (rule case final x? when mounted) await _ruleMenu(x);
      return;
    }
    final pick = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        message: Text(r.text, maxLines: 3, overflow: TextOverflow.ellipsis),
        actions: [
          if (r.can.edit)
            CupertinoActionSheetAction(
              onPressed: () => Navigator.of(ctx).pop('edit'),
              child: Text(l.mRememberedMenuEdit),
            ),
          if (r.can.delete)
            CupertinoActionSheetAction(
              isDestructiveAction: true,
              onPressed: () => Navigator.of(ctx).pop('delete'),
              child: Text(l.rememberedDelete),
            ),
        ],
        cancelButton: CupertinoActionSheetAction(
          onPressed: () => Navigator.of(ctx).pop(),
          child: Text(l.rememberedCancel),
        ),
      ),
    );
    if (!mounted) return;
    if (pick == 'delete') {
      await _delete(r);
    } else if (pick == 'edit') {
      final shared = r.ref.kind == RememberedRefKind.shared;
      final text = await _typed(l.mRememberedMenuEdit, text: r.text, max: shared ? 300 : 500);
      if (text == null || text == r.text) return;
      await _act(
        (api, ws) => shared
            ? api.lessons.patchWorkspacesLessonsById(
                ws: ws,
                id: r.ref.id,
                body: UpdateLessonRequest(text: text, rev: r.rev),
              )
            : api.ai.patchWorkspacesAiMemoriesById(
                ws: ws,
                id: r.ref.id,
                body: SaveAiMemoryRequest(text: text),
              ),
      );
    }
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
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: l.mAicListTitle, title: l.rememberedTitle),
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
                : ListView(
                    padding: const EdgeInsets.fromLTRB(18, 0, 18, 40),
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 2),
                        child: Text(l.rememberedSub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                      ),
                      if (first.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        _Pending(
                          items: [for (final r in first) (r: r, meta: _meta(r, l, me))],
                          busy: _busy,
                          onNo: (r) => unawaited(_no(r)),
                          onYes: (r) => unawaited(_yes(r)),
                        ),
                      ],
                      if (rest.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        CcGlass(
                          radius: 18,
                          padding: const EdgeInsets.fromLTRB(14, 2, 14, 2),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              for (final (i, r) in rest.indexed)
                                _Row(
                                  first: i == 0,
                                  text: r.text,
                                  meta: _meta(r, l, me),
                                  wait: r.status == RememberedRowStatus.pending
                                      ? l.rememberedWait(decidersText(r.deciders, l))
                                      : null,
                                  onMore: r.can.edit || r.can.delete ? () => unawaited(_menu(r)) : null,
                                ),
                            ],
                          ),
                        ),
                      ],
                      if (items.isEmpty)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 32),
                          child: Text(
                            '${l.rememberedEmpty}\n${l.rememberedEmptySub}\n${l.rememberedEmptySub2}',
                            textAlign: TextAlign.center,
                            style: TextStyle(fontSize: 13, color: c.text2, height: 1.6),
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
                      const SizedBox(height: 10),
                      if (_said case final said?)
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 6),
                          child: Text(said, style: TextStyle(fontSize: 13, color: c.text2, height: 1.5)),
                        ),
                      _Add(label: l.rememberedPh, onTap: () => unawaited(_teach())),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

/// 一行：正文、下面一行出处，右边「…」；等别人点头的多一行橙字
class _Row extends StatelessWidget {
  const _Row({required this.first, required this.text, required this.meta, this.onMore, this.wait});
  final bool first;
  final String text;
  final String meta;
  final VoidCallback? onMore;
  final String? wait;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onMore,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 11),
        decoration: BoxDecoration(
          border: first ? null : Border(top: BorderSide(color: c.hair)),
        ),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(text, style: TextStyle(fontSize: 14.5, color: c.text, height: 1.5)),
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
            if (onMore != null) Icon(CupertinoIcons.ellipsis, size: 16, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// 「教它一句」
class _Add extends StatelessWidget {
  const _Add({required this.label, required this.onTap});
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: 44,
        margin: const EdgeInsets.only(top: 8),
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
        child: Row(
          children: [
            Icon(CupertinoIcons.plus, size: 15, color: c.text3),
            const SizedBox(width: 8),
            Text(label, style: TextStyle(fontSize: 13, color: c.text3)),
          ],
        ),
      ),
    );
  }
}

/// 等我点头：橙色描边；每条原话、出处，「不对」「对」
class _Pending extends StatelessWidget {
  const _Pending({required this.items, required this.busy, required this.onNo, required this.onYes});
  final List<({RememberedRow r, String meta})> items;
  final bool busy;
  final void Function(RememberedRow r) onNo;
  final void Function(RememberedRow r) onYes;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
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
                  Text(x.r.text, style: TextStyle(fontSize: 14.5, color: c.text, height: 1.5)),
                  const SizedBox(height: 3),
                  Text(x.meta, style: TextStyle(fontSize: 12, color: c.text3)),
                  const SizedBox(height: 10),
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
