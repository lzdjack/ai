// 教它一次（SE8，定稿图 `移动端-AI同事-教它一次`，照 packages/workbench-ui/src/ai-teach.tsx）：对话里纠正一句，AI 照做以后
// 回的结果卡，每件事能撤销，记住的那句能改；改字的弹层「AI 记住的」也用。工单里「这一轮带上了几件记住的事」也在这里。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart' show DateFormat;

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/lessons.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_memory_page.dart';
import 'work_parts.dart' show backLabel;

void openRemembered(BuildContext context, String back) =>
    unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => AiMemoryPage(back: back))));

/// 只改了这一张，没记以后的
bool onlyThisOne(AiTaught? x) => x?.ticket?.state == TaughtTicketState.moved && x!.lesson == null;

/// 别人刚改过：是谁、现在写着什么
class EditClash implements Exception {
  EditClash(this.who, this.now);
  final String who;
  final String now;
}

/// [f] 是别人先改了一步时，[reread] 重读以后说清是谁改的、现在是什么；别的原因照旧
Future<Never> clashOr(ApiFailure f, L l, Future<String?> Function() reread) async {
  if (f.code != 'common.rev_conflict') throw f;
  final now = await reread();
  if (now == null) throw f;
  final data = f.data;
  throw EditClash(data is Map && data['by'] is String ? data['by'] as String : l.rememberedSomeone, now);
}

/// 「改这一句」：没存上时弹层不关、写的字留着；别人刚改过就让人选用哪句
Future<void> showEditSentence(
  BuildContext context, {
  required String text,
  required int max,
  required String hint,
  bool wait = false,
  required Future<void> Function(String text) onSave,
}) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _EditSentence(text: text, max: max, hint: hint, wait: wait, onSave: onSave),
);

class _EditSentence extends StatefulWidget {
  const _EditSentence({
    required this.text,
    required this.max,
    required this.hint,
    required this.wait,
    required this.onSave,
  });
  final String text;
  final int max;

  /// 改完会怎样；[wait]：还要等人点头，标橙
  final String hint;
  final bool wait;
  final Future<void> Function(String text) onSave;

  @override
  State<_EditSentence> createState() => _EditSentenceState();
}

class _EditSentenceState extends State<_EditSentence> {
  late final _text = TextEditingController(text: widget.text);
  var _busy = false;
  String? _error;
  EditClash? _clash;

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

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _error = null;
      _clash = null;
    });
    try {
      await widget.onSave(_text.text.trim());
      if (mounted) Navigator.of(context).pop();
    } on EditClash catch (e) {
      if (mounted) setState(() => _clash = e);
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (!mounted) return;
      final l = L.of(context);
      setState(
        () => _error = f.offline
            ? l.mLoginServerDown
            : f.message.isEmpty
            ? l.teachFailed
            : f.message,
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final said = _text.text.trim();
    final over = said.runes.length > widget.max;
    final clash = _clash;
    return CcSheet(
      children: [
        Text(
          l.mTeachEditTitle,
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 10),
        CcInput(controller: _text, lines: 3, error: over),
        const SizedBox(height: 9),
        if (clash != null) ...[
          Text(l.rememberedChanged(clash.who), style: TextStyle(fontSize: 13, color: c.inkOrange, height: 1.5)),
          const SizedBox(height: 3),
          Text(l.mRememberedNow(clash.now), style: TextStyle(fontSize: 13, color: c.text2, height: 1.5)),
        ] else if (_error != null)
          Text(_error!, style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.5))
        else if (over)
          Text('${said.runes.length} / ${widget.max}', style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.5))
        else
          Text(widget.hint, style: TextStyle(fontSize: 13, color: widget.wait ? c.inkOrange : c.text3, height: 1.5)),
        const SizedBox(height: 12),
        Row(
          children: [
            Expanded(
              child: CcPrimaryButton(
                label: clash == null ? l.rememberedCancel : l.rememberedKeep(clash.who),
                secondary: true,
                onPressed: _busy ? null : () => Navigator.of(context).pop(),
              ),
            ),
            const SizedBox(width: 8),
            Expanded(
              child: CcPrimaryButton(
                label: clash == null ? l.rememberedSave : l.rememberedOverwrite,
                busy: _busy,
                onPressed: said.isEmpty || over ? null : () => unawaited(_save()),
              ),
            ),
          ],
        ),
      ],
    );
  }
}

enum TaughtMark { done, wait, off, failed }

/// 一件事一张小卡：标记、标题、一句说明，右边能点的
class TaughtOne extends StatelessWidget {
  const TaughtOne({super.key, required this.mark, required this.title, this.sub, this.right, this.children = const []});
  final TaughtMark mark;
  final String title;
  final String? sub;
  final Widget? right;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (icon, color) = switch (mark) {
      TaughtMark.done => (CupertinoIcons.checkmark_alt, c.inkGreen),
      TaughtMark.wait => (CupertinoIcons.clock, c.inkOrange),
      TaughtMark.off => (CupertinoIcons.minus, c.text3),
      TaughtMark.failed => (CupertinoIcons.exclamationmark_triangle, c.inkOrange),
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 11),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: c.hair),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 3),
                child: Icon(icon, size: 15, color: color),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text, height: 1.45),
                    ),
                    if (sub case final s?) ...[
                      const SizedBox(height: 2),
                      Text(s, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                    ],
                  ],
                ),
              ),
              ?right,
            ],
          ),
          ...children,
        ],
      ),
    );
  }
}

/// 卡上的蓝字；看着小，点的地方够 44
class _Link extends StatelessWidget {
  const _Link(this.label, {this.onTap});
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Container(
        height: CcSize.mTouch,
        constraints: const BoxConstraints(minWidth: CcSize.mTouch),
        alignment: Alignment.centerLeft,
        child: Text(
          label,
          style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: onTap == null ? c.text3 : c.inkBlue),
        ),
      ),
    );
  }
}

/// 卡下面替人说一句的小按钮：「以后都这样」「就这一张」
class AicSayChip extends StatelessWidget {
  const AicSayChip(this.label, {super.key, required this.onTap});
  final String label;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Align(
      alignment: Alignment.centerLeft,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: Container(
          height: CcSize.mTouch,
          padding: const EdgeInsets.symmetric(horizontal: 16),
          decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                label,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

({TaughtMark mark, String title, String? sub}) _ticketText(TaughtTicket x, TaughtLesson? lesson, L l) {
  final no = x.no;
  final from = x.from?.name ?? l.teachElsewhere;
  final kept = lesson?.id != null && lesson!.state != TaughtLessonState.removed;
  return switch (x.state) {
    TaughtTicketState.undone => (mark: TaughtMark.off, title: l.teachTicketUndone(no, from), sub: null),
    TaughtTicketState.elsewhere => (mark: TaughtMark.off, title: l.teachTicketElsewhere(no), sub: null),
    TaughtTicketState.refused => (
      mark: TaughtMark.failed,
      title: l.teachTicketRefused(no),
      sub: switch (x.refused) {
        'ticket.project_locked' => kept ? l.teachTicketReleasingKept : l.teachTicketReleasing,
        'ticket.already_started' => l.errorTicketAlreadyStarted,
        _ => l.teachFailed,
      },
    ),
    _ => (
      mark: TaughtMark.done,
      title: l.teachTicketMoved(no, x.to?.name ?? l.teachElsewhere),
      sub: lesson == null ? l.teachOnlyThis : l.teachTicketFrom(from),
    ),
  };
}

/// 点完没成的原因是一条一条的：没记上时先说能怎么办
String _refusedText(String? code, L l) => switch (code) {
  'lesson.text_invalid' => l.teachLessonRefusedText,
  'lesson.pending_limit' => l.teachLessonPendingLimit,
  'lesson.active_limit' => l.teachLessonActiveLimit,
  _ => l.teachFailed,
};

({TaughtMark mark, String title, String sub}) _lessonText(TaughtLesson x, L l) => switch (x.state) {
  TaughtLessonState.active => (
    mark: TaughtMark.done,
    title: x.known ? l.teachLessonKnown : l.teachLessonActive,
    sub: x.text,
  ),
  TaughtLessonState.pending => (
    mark: TaughtMark.wait,
    title: x.deciders.isEmpty ? l.teachLessonPendingMe : l.teachLessonPending(decidersText(x.deciders, l)),
    sub: l.teachLessonPendingSub(x.text.replaceFirst(RegExp(r'[。.]$'), '')),
  ),
  TaughtLessonState.unsaid => (
    mark: TaughtMark.wait,
    title: l.teachLessonUnsaid(x.text),
    sub: x.outside ? l.teachLessonUnsaidOutside : l.teachLessonUnsaidUnclear,
  ),
  TaughtLessonState.refused => (
    mark: TaughtMark.failed,
    title: x.text.isEmpty ? l.teachLessonRefusedBare : l.teachLessonRefused(x.text),
    sub: _refusedText(x.refused, l),
  ),
  TaughtLessonState.replaced => (mark: TaughtMark.off, title: l.teachLessonReplaced, sub: x.text),
  _ => (mark: TaughtMark.off, title: l.teachLessonRemoved, sub: x.text),
};

/// 「李娜 11 月教的」
String _taughtBy(Replaced x, L l) {
  final month = DateFormat.MMM(l.localeName)
      .format(x.at.toLocal())
      .replaceFirstMapped(RegExp(r'^\d+'), (m) => '${m[0]} ');
  return x.by == null ? l.teachOldWhen(month) : l.teachOldBy(month, x.by!);
}

/// 纠正一句以后 AI 做了什么：改了哪张单、记住了哪句。卡上是读的那一刻的样子，点完重读这一条
class AicTaught extends ConsumerStatefulWidget {
  const AicTaught({super.key, required this.item, required this.taught, required this.sessionId, this.onAlways});
  final AiItem item;
  final AiTaught taught;
  final String sessionId;

  /// 还能接着说「以后都这样」：这之后人没再说话
  final VoidCallback? onAlways;

  @override
  ConsumerState<AicTaught> createState() => _AicTaughtState();
}

class _AicTaughtState extends ConsumerState<AicTaught> {
  var _busy = false;
  String? _error;

  CcApi get _api => ref.read(apiProvider);
  String get _ws => ref.read(authProvider).workspaceId!;

  /// 这一条和「AI 记住的」重读；没成多半是别人先动过，也重读
  Future<void> _reread() async {
    ref.invalidate(rememberedProvider);
    if (widget.taught.ticket?.ticketId case final id?) ref.invalidate(ticketProvider(id));
    try {
      await ref.read(aiSessionProvider(widget.sessionId).notifier).refresh(widget.item.id);
    } on Object {
      // 连不上：卡先照旧，下次打开再读
    }
  }

  Future<void> _run(Future<void> Function() fn) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (mounted) {
        setState(
          () => _error = f.offline
              ? l.mLoginServerDown
              : f.message.isEmpty
              ? l.teachFailed
              : f.message,
        );
      }
    }
    if (mounted) await _reread();
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _putBack(TaughtTicket t) => _run(
    () => _api.tickets.postWorkspacesTicketsByIdProject(
      ws: _ws,
      id: t.ticketId!,
      body: ChangeTicketProjectRequest(projectId: t.from!.id),
    ),
  );

  Future<void> _forget(TaughtLesson x) =>
      _run(() => _api.lessons.deleteWorkspacesLessonsById(ws: _ws, id: x.id!, rev: x.rev, undo: true));

  /// 卡现在写着的：弹层开着的时候可能重读过
  TaughtLesson? get _now => ref
      .read(aiSessionProvider(widget.sessionId))
      .detail
      ?.items
      .where((i) => i.id == widget.item.id)
      .firstOrNull
      ?.taught
      ?.lesson;

  Future<void> _edit(TaughtLesson x) {
    final l = L.of(context);
    final match = x.match != null;
    final wait = x.state == TaughtLessonState.pending;
    return showEditSentence(
      context,
      text: x.match ?? x.text,
      max: match ? lessonMatchMax : lessonTextMax,
      wait: wait,
      hint: [
        if (match) l.teachEditMatch(x.place ?? ''),
        if (wait)
          x.deciders.isEmpty ? l.rememberedEditHintPending : l.mTeachEditWait(decidersText(x.deciders, l))
        else if (!match)
          l.rememberedEditHint,
      ].join('\n'),
      onSave: (text) async {
        try {
          await _api.lessons.patchWorkspacesLessonsById(
            ws: _ws,
            id: x.id!,
            body: UpdateLessonRequest(rev: (_now ?? x).rev, text: match ? null : text, match: match ? text : null),
          );
        } on Object catch (e) {
          await clashOr(ApiFailure.from(e), l, () async {
            await _reread();
            return mounted ? _now?.match ?? _now?.text : null;
          });
        }
        if (mounted) await _reread();
      },
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final ticket = widget.taught.ticket;
    final lesson = widget.taught.lesson;
    final swapped = lesson?.state == TaughtLessonState.active && !lesson!.known ? lesson.replaced : null;
    final unsaid = lesson?.state == TaughtLessonState.unsaid;
    final tt = ticket == null ? null : _ticketText(ticket, lesson, l);
    final lt = lesson == null ? null : _lessonText(lesson, l);
    final gone = lesson?.state == TaughtLessonState.removed || lesson?.state == TaughtLessonState.replaced;
    Widget words(String t) => Padding(
      padding: const EdgeInsets.only(top: 5),
      child: Text(t, style: TextStyle(fontSize: 14.5, color: gone ? c.text3 : c.text, height: 1.55)),
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        if (tt != null)
          TaughtOne(
            mark: tt.mark,
            title: tt.title,
            sub: tt.sub,
            right: ticket!.canUndo
                ? Padding(
                    padding: const EdgeInsets.only(left: 10),
                    child: Transform.translate(
                      offset: const Offset(0, -2),
                      child: _Link(l.rememberedUndo, onTap: _busy ? null : () => unawaited(_putBack(ticket))),
                    ),
                  )
                : null,
          ),
        if (lt != null)
          TaughtOne(
            mark: lt.mark,
            title: swapped == null ? lt.title : l.teachSwapped,
            children: [
              if (swapped != null)
                Padding(
                  padding: const EdgeInsets.only(top: 5),
                  child: Text.rich(
                    TextSpan(
                      children: [
                        TextSpan(
                          text: swapped.text,
                          style: const TextStyle(decoration: TextDecoration.lineThrough),
                        ),
                        TextSpan(text: '  ${_taughtBy(swapped, l)}', style: const TextStyle(fontSize: 12)),
                      ],
                    ),
                    style: TextStyle(fontSize: 13.5, color: c.text3, height: 1.5),
                  ),
                ),
              words(lt.sub),
              if (unsaid) ...[
                const SizedBox(height: 5),
                Text(l.teachLessonUnsaidWhere, style: TextStyle(fontSize: 12, color: c.text3)),
              ],
              if (swapped != null && swapped.told && swapped.by != null) ...[
                const SizedBox(height: 5),
                Text(l.teachTold(swapped.by!), style: TextStyle(fontSize: 12, color: c.text3)),
              ],
              if (unsaid || lesson!.canEdit || lesson.canUndo)
                Row(
                  spacing: 12,
                  children: [
                    if (unsaid)
                      _Link(l.teachSeeWords, onTap: () => openRemembered(context, backLabel(context)))
                    else if (lesson!.canEdit)
                      _Link(l.rememberedEdit, onTap: _busy ? null : () => unawaited(_edit(lesson))),
                    if (lesson!.canUndo)
                      _Link(
                        unsaid ? l.teachNoNeed : l.rememberedUndo,
                        onTap: _busy ? null : () => unawaited(_forget(lesson)),
                      ),
                  ],
                ),
            ],
          ),
        if (_error case final e?) Text(e, style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.5)),
        if (onlyThisOne(widget.taught) && widget.onAlways != null)
          AicSayChip(l.teachAlways, onTap: _busy ? null : widget.onAlways),
      ],
    );
  }
}

/// 第一屏那一行：团队教过的我都记得，点开就是「AI 记住的」；一件都没有时不出现
class TeamTaughtRow extends ConsumerWidget {
  const TeamTaughtRow({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final n = ref.watch(rememberedProvider).value?.taught ?? 0;
    if (n == 0) return const SizedBox.shrink();
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => openRemembered(context, backLabel(context)),
      child: Container(
        constraints: const BoxConstraints(minHeight: 48),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: c.hair),
        ),
        child: Row(
          children: [
            Icon(CupertinoIcons.book, size: 17, color: c.inkPurple),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                l.teachFirst(n),
                style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
              ),
            ),
            Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
          ],
        ),
      ),
    );
  }
}

/// 工单里一轮开始处：这一轮带上了几件记住的事，点开看是哪几句、谁教的；一件都没带就不出现
class RoundLessons extends StatefulWidget {
  const RoundLessons(this.lessons, {super.key});
  final List<Lessons> lessons;

  @override
  State<RoundLessons> createState() => _RoundLessonsState();
}

class _RoundLessonsState extends State<RoundLessons> {
  var _open = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    if (widget.lessons.isEmpty) return const SizedBox.shrink();
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.symmetric(horizontal: 14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: _open,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _open = !_open),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 52),
                child: Row(
                  children: [
                    Icon(CupertinoIcons.book, size: 16, color: c.inkPurple),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        l.mTeachRound(widget.lessons.length),
                        style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                      ),
                    ),
                    Icon(_open ? CupertinoIcons.chevron_up : CupertinoIcons.chevron_down, size: 15, color: c.text3),
                  ],
                ),
              ),
            ),
          ),
          if (_open)
            for (final x in widget.lessons)
              Container(
                padding: const EdgeInsets.symmetric(vertical: 9),
                decoration: BoxDecoration(
                  border: Border(top: BorderSide(color: c.hair)),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(x.text, style: TextStyle(fontSize: 14, color: c.text, height: 1.5)),
                    if (x.by case final by?) ...[
                      const SizedBox(height: 2),
                      Text(
                        by.me
                            ? l.rememberedByMe
                            : by.left
                            ? l.rememberedByLeft(by.name)
                            : l.rememberedBy(by.name),
                        style: TextStyle(fontSize: 12, color: c.text3),
                      ),
                    ],
                  ],
                ),
              ),
        ],
      ),
    );
  }
}
