// AI 同事的记忆与规则（AC7c，图「移动端-AI同事-记忆与规则」两屏）：「话题和任务」最下面一行进来。待你确认的
// 排最前（AI 在读过外部内容的那一轮记下的），然后是记住的要求（全部列出）、记忆、团队知识。批准团队知识要在电脑上。
// 照 packages/workbench-ui/src/ai-memory.tsx。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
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

String _memoryMeta(AiMemory m, L l, DateTime now) {
  final at = shortTime(m.updatedAt.toIso8601String(), l, now);
  if (m.scope == AiMemoryScope.space) {
    if (m.status == AiMemoryStatus.pendingConfirm) return l.aicMemTeamAsked(m.author ?? l.aicMemSomeone);
    final who = m.author;
    return who != null ? l.aicMemTeamBy(at, who) : l.aicMemTeamApproved(at);
  }
  if (m.by == AiMemoryBy.ai) {
    final t = m.sourceTitle;
    return t != null ? l.aicMemByAiIn(at, t) : l.aicMemByAi(at);
  }
  return l.aicMemByMe(at);
}

/// 「话题和任务」最下面那一行：记住的要求几条，有待你确认的标橙
class AiMemoryEntry extends ConsumerWidget {
  const AiMemoryEntry({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final book = ref.watch(aiMemoryBookProvider).value;
    final pending = book == null ? 0 : aiMemoryPending(book.memories);
    final n = book?.rules.length ?? 0;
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
                        l.aicMemTitle,
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        pending > 0 ? l.aicMemRowPending(pending, n) : l.aicMemRow(n),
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

  Future<void> _act(Future<void> Function(AiClient ai, String ws) fn) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      await fn(ref.read(apiProvider).ai, ref.read(authProvider).workspaceId!);
      ref.invalidate(aiMemoryBookProvider);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure.from(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// 写一条或改一条：弹一个输入框，返回写好的字（取消返回 null）
  Future<String?> _typed(String title, String placeholder, {String text = ''}) async {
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
            maxLength: 500,
            minLines: 2,
            maxLines: 5,
            placeholder: placeholder,
            style: const TextStyle(fontSize: 14),
          ),
        ),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.aicMemCancel)),
          CupertinoDialogAction(
            isDefaultAction: true,
            onPressed: () => Navigator.of(ctx).pop(input.text.trim()),
            child: Text(l.aicMemSave),
          ),
        ],
      ),
    );
    input.dispose();
    return typed == null || typed.isEmpty ? null : typed;
  }

  Future<void> _add(CreateAiMemoryRequestScope scope) async {
    final l = L.of(context);
    final team = scope == CreateAiMemoryRequestScope.space;
    final can = ref.read(aiMemoryBookProvider).value?.memories.canApprove ?? false;
    final text = await _typed(
      team ? (can ? l.aicMemTeamAdd : l.aicMemTeamAsk) : l.mAicMemWriteTitle,
      team ? l.aicMemTeamAdd : l.aicMemAdd,
    );
    if (text == null) return;
    await _act(
      (ai, ws) => ai.postWorkspacesAiMemories(
        ws: ws,
        body: CreateAiMemoryRequest(scope: scope, text: text),
      ),
    );
  }

  /// 一条记忆的「…」：改、删
  Future<void> _memoryMenu(AiMemory m) async {
    final l = L.of(context);
    final pick = await showCupertinoModalPopup<String>(
      context: context,
      builder: (ctx) => CupertinoActionSheet(
        message: Text(m.text, maxLines: 3, overflow: TextOverflow.ellipsis),
        actions: [
          CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop('edit'), child: Text(l.mAicMemEditTitle)),
          CupertinoActionSheetAction(
            isDestructiveAction: true,
            onPressed: () => Navigator.of(ctx).pop('delete'),
            child: Text(l.aicRuleForget),
          ),
        ],
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.aicMemCancel)),
      ),
    );
    if (!mounted) return;
    if (pick == 'delete') {
      await _act((ai, ws) => ai.deleteWorkspacesAiMemoriesById(ws: ws, id: m.id));
    } else if (pick == 'edit') {
      final text = await _typed(l.mAicMemEditTitle, l.aicMemAdd, text: m.text);
      if (text == null || text == m.text) return;
      await _act(
        (ai, ws) => ai.patchWorkspacesAiMemoriesById(
          ws: ws,
          id: m.id,
          body: UpdateAiMemoryRequest(text: text),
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
        cancelButton: CupertinoActionSheetAction(onPressed: () => Navigator.of(ctx).pop(), child: Text(l.aicMemCancel)),
      ),
    );
    if (pick == null || !mounted) return;
    if (pick == 'delete') {
      await _act((ai, ws) => ai.deleteWorkspacesAiConstraintsById(ws: ws, id: r.id));
      return;
    }
    final scope = switch ((pick, r.scope)) {
      ('scope', AiConstraintScope.session) => UpdateAiConstraintRequestScope.user,
      ('scope', _) => UpdateAiConstraintRequestScope.session,
      (_, AiConstraintScope.session) => UpdateAiConstraintRequestScope.session,
      _ => UpdateAiConstraintRequestScope.user,
    };
    await _act(
      (ai, ws) => ai.patchWorkspacesAiConstraintsById(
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
    final now = DateTime.now();
    final book = ref.watch(aiMemoryBookProvider);
    final b = book.value;
    final items = b?.memories.items ?? const <AiMemory>[];
    final pending = [
      for (final m in items)
        if (m.scope == AiMemoryScope.user && m.status == AiMemoryStatus.pendingConfirm) m,
    ];
    final mine = [
      for (final m in items)
        if (m.scope == AiMemoryScope.user && m.status == AiMemoryStatus.active) m,
    ];
    final team = [
      for (final m in items)
        if (m.scope == AiMemoryScope.space) m,
    ];
    final can = b?.memories.canApprove ?? false;
    return CcPushedPage(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcNavBar(back: l.mAicListTitle, title: l.aicMemTitle),
          Expanded(
            child: b == null
                ? Center(
                    child: book.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(aiMemoryBookProvider),
                            child: Text(l.aicFailed, style: TextStyle(fontSize: 14, color: c.text2)),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(18, 0, 18, 40),
                    children: [
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 2),
                        child: Text(l.mAicMemHead, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                      ),
                      if (pending.isNotEmpty) ...[
                        const SizedBox(height: 10),
                        _Pending(
                          items: [for (final m in pending) (m: m, meta: _memoryMeta(m, l, now))],
                          busy: _busy,
                          onNo: (m) => unawaited(_act((ai, ws) => ai.deleteWorkspacesAiMemoriesById(ws: ws, id: m.id))),
                          onYes: (m) =>
                              unawaited(_act((ai, ws) => ai.postWorkspacesAiMemoriesByIdConfirm(ws: ws, id: m.id))),
                        ),
                      ],
                      const SizedBox(height: 10),
                      _Sec(
                        title: l.aicRuleTitle,
                        sub: l.aicMemRulesSub,
                        count: b.rules.length,
                        children: [
                          if (b.rules.isEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text(l.aicRuleNone, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                            ),
                          for (final r in b.rules)
                            _Row(
                              text: l.aicRuleQuote(r.text),
                              meta:
                                  '${switch ((r.scope, r.sessionTitle)) {
                                    (AiConstraintScope.session, final t?) => l.aicRuleScopeIn(t),
                                    (AiConstraintScope.session, null) => l.aicRuleScopeSession,
                                    _ => l.aicRuleScopeUser,
                                  }} · ${switch (r.expiresAt) {
                                    final at? => l.aicRuleUntil(shortTime(at.toIso8601String(), l, now)),
                                    null => l.aicRuleForever,
                                  }}',
                              onMore: () => unawaited(_ruleMenu(r)),
                            ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      _Sec(
                        title: l.aicMemMine,
                        sub: l.aicMemMineSub(b.memories.keeps),
                        count: mine.length,
                        children: [
                          for (final m in mine)
                            _Row(text: m.text, meta: _memoryMeta(m, l, now), onMore: () => unawaited(_memoryMenu(m))),
                          _Add(label: l.mAicMemWrite, onTap: () => unawaited(_add(CreateAiMemoryRequestScope.user))),
                        ],
                      ),
                      const SizedBox(height: 10),
                      _Sec(
                        title: l.aicMemTeam,
                        sub: l.aicMemTeamSub,
                        count: team.length,
                        children: [
                          for (final m in team)
                            _Row(
                              text: m.text,
                              meta: _memoryMeta(m, l, now),
                              tag: m.status == AiMemoryStatus.pendingConfirm ? l.mAicMemWait : null,
                              onMore: can || (m.mine && m.status == AiMemoryStatus.pendingConfirm)
                                  ? () => unawaited(_memoryMenu(m))
                                  : null,
                            ),
                          _Add(
                            label: can ? l.aicMemTeamAdd : l.aicMemTeamAsk,
                            onTap: () => unawaited(_add(CreateAiMemoryRequestScope.space)),
                          ),
                        ],
                      ),
                      const SizedBox(height: 10),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(12)),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Padding(
                              padding: const EdgeInsets.only(top: 2),
                              child: Icon(CupertinoIcons.lock, size: 13, color: c.text3),
                            ),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(l.mAicMemFoot, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

/// 一块：标题、条数、说明，下面是各行
class _Sec extends StatelessWidget {
  const _Sec({required this.title, required this.sub, required this.count, required this.children});
  final String title;
  final String sub;
  final int count;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      radius: 18,
      padding: const EdgeInsets.fromLTRB(14, 13, 14, 13),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Text(
                title,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(width: 8),
              CcCount(count),
            ],
          ),
          const SizedBox(height: 3),
          Text(sub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
          const SizedBox(height: 4),
          ...children,
        ],
      ),
    );
  }
}

/// 一行：正文、下面一行出处，右边「…」或「待批准」
class _Row extends StatelessWidget {
  const _Row({required this.text, required this.meta, this.onMore, this.tag});
  final String text;
  final String meta;
  final VoidCallback? onMore;
  final String? tag;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onMore,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 11),
        decoration: BoxDecoration(
          border: Border(top: BorderSide(color: c.hair)),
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
                ],
              ),
            ),
            const SizedBox(width: 10),
            if (tag case final t?)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(
                  color: c.orange.withValues(alpha: .14),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  t,
                  style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: c.inkOrange),
                ),
              )
            else if (onMore != null)
              Icon(CupertinoIcons.ellipsis, size: 16, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// 「写一条」「提一条团队知识」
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

/// 待你确认：橙色描边、橙色条数；每条原话、出处，「不对，删掉」「对，记下」
class _Pending extends StatelessWidget {
  const _Pending({required this.items, required this.busy, required this.onNo, required this.onYes});
  final List<({AiMemory m, String meta})> items;
  final bool busy;
  final void Function(AiMemory m) onNo;
  final void Function(AiMemory m) onYes;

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
          Row(
            children: [
              Text(
                l.aicMemPending,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                decoration: BoxDecoration(
                  color: c.orange.withValues(alpha: .14),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Text(
                  '${items.length}',
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkOrange),
                ),
              ),
            ],
          ),
          const SizedBox(height: 3),
          Text(l.aicMemPendingSub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
          for (final (i, x) in items.indexed)
            Container(
              padding: EdgeInsets.only(top: i == 0 ? 8 : 12),
              margin: EdgeInsets.only(top: i == 0 ? 0 : 12),
              decoration: BoxDecoration(
                border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(x.m.text, style: TextStyle(fontSize: 14.5, color: c.text, height: 1.5)),
                  const SizedBox(height: 3),
                  Text(x.meta, style: TextStyle(fontSize: 12, color: c.text3)),
                  const SizedBox(height: 10),
                  Row(
                    children: [
                      Expanded(
                        child: CcPrimaryButton(
                          label: l.aicMemPendingNo,
                          secondary: true,
                          onPressed: busy ? null : () => onNo(x.m),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: CcPrimaryButton(label: l.aicMemPendingYes, onPressed: busy ? null : () => onYes(x.m)),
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
