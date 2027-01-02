// 任务页的几块（docs/10 §17.16 第 33～37、40 条；定稿图 移动端-项目-看任务、移动端-项目-进行中与发布、
// 移动端-项目-子任务和回报）：右上角「打开」和它的浮层、标题下面那行、人的原话、做到第几步、拆出去的几件，
// 和「打开」里每一项自己的那一页。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/ai_text.dart';
import '../core/attachments.dart' show AttachedFile;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/work_detail.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart';
import 'ai_task_parts.dart';
import 'attachment_parts.dart' show AttachedFiles;
import 'review_dock.dart' show showFailure;
import 'work_parts.dart';

/// 底栏压在内容上面：量出它多高，内容下面就留多少
class DockedPage extends StatefulWidget {
  const DockedPage({super.key, required this.builder, required this.dock});
  final Widget Function(double room) builder;
  final Widget dock;

  @override
  State<DockedPage> createState() => _DockedPageState();
}

class _DockedPageState extends State<DockedPage> {
  var _room = 0.0;

  @override
  Widget build(BuildContext context) => Stack(
    children: [
      Positioned.fill(child: widget.builder(_room + 16)),
      Positioned(
        left: 0,
        right: 0,
        bottom: 0,
        child: _Measured(
          onSize: (h) => WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted && h != _room) setState(() => _room = h);
          }),
          child: widget.dock,
        ),
      ),
    ],
  );
}

class _Measured extends SingleChildRenderObjectWidget {
  const _Measured({required this.onSize, required super.child});
  final ValueChanged<double> onSize;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderMeasured(onSize);

  @override
  void updateRenderObject(BuildContext context, _RenderMeasured render) => render.onSize = onSize;
}

class _RenderMeasured extends RenderProxyBox {
  _RenderMeasured(this.onSize);
  ValueChanged<double> onSize;
  double? _was;

  @override
  void performLayout() {
    super.performLayout();
    if (size.height != _was) onSize(_was = size.height);
  }
}

/// 右上角的「打开 ⌄」
class OpenPill extends StatelessWidget {
  const OpenPill({super.key, required this.onTap});
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: CcSize.mTouch),
          child: Center(
            widthFactor: 1,
            child: Container(
              height: 36,
              padding: const EdgeInsets.symmetric(horizontal: 14),
              decoration: BoxDecoration(
                color: c.glass,
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: c.stroke),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    L.of(context).mTkOpen,
                    style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(width: 5),
                  Icon(CupertinoIcons.chevron_down, size: 13, color: c.text2),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// 「打开」里的一项；[from] 是哪个插件带来的
typedef OpenRow = ({IconData icon, String name, String? from, VoidCallback onTap});

/// 「打开」：从底部出来，自带的在上面，自己搭的和插件带来的隔开放在下面
Future<void> showOpenSheet(BuildContext context, {required List<OpenRow> own, List<OpenRow> more = const []}) {
  final l = L.of(context);
  return showCupertinoModalPopup<void>(
    context: context,
    builder: (sheet) {
      final c = sheet.cc;
      Widget line(OpenRow x) => DataLine(
        icon: x.icon,
        title: x.name,
        sub: x.from == null ? '' : l.mTkFromPlugin(x.from!),
        onTap: () {
          Navigator.of(sheet).pop();
          x.onTap();
        },
      );
      return CcSheet(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 2, 4, 10),
            child: Text(
              l.mTkOpen,
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
            ),
          ),
          CcCard(children: [for (final x in own) line(x)]),
          if (more.isNotEmpty) ...[
            const SizedBox(height: 12),
            CcCard(children: [for (final x in more) line(x)]),
          ],
        ],
      );
    },
  );
}

/// 「打开」里每一项自己的一页：返回写「结果」，中间是这一项的名字，下面居中写是哪件任务
class TaskSubPage extends StatelessWidget {
  const TaskSubPage({super.key, required this.name, required this.title, required this.child, this.trailing});
  final String name;
  final String title;
  final Widget child;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) => CcPushedPage(
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        CcNavBar(back: L.of(context).mTkBack, title: name, trailing: trailing),
        Padding(
          padding: const EdgeInsets.fromLTRB(24, 0, 24, 8),
          child: Text(
            title,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, color: context.cc.text3),
          ),
        ),
        Expanded(child: child),
      ],
    ),
  );
}

CcTagTone groupTone(WorkRowGroup g) => switch (g) {
  WorkRowGroup.needsYou => CcTagTone.blue,
  WorkRowGroup.going => CcTagTone.teal,
  WorkRowGroup.stopped => CcTagTone.orange,
  _ => CcTagTone.green,
};

/// 标题，下面是在哪一组、谁提的、谁在修
class TaskTitle extends StatelessWidget {
  const TaskTitle({super.key, required this.title, this.tag, this.tone = CcTagTone.neutral, this.who = ''});
  final String title;
  final String? tag;
  final CcTagTone tone;
  final String who;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 4, 2, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Semantics(
            header: true,
            child: Text(
              title,
              style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text, height: 1.35),
            ),
          ),
          const SizedBox(height: 7),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (tag case final t? when t.isNotEmpty) CcTag(t, tone: tone),
              if (who.isNotEmpty) Text(who, style: TextStyle(fontSize: 13, color: c.text2)),
            ],
          ),
        ],
      ),
    );
  }
}

/// 谁提的、谁在修
String whoLine(L l, WorkRow? row, {required String? by, required String platform, required String me}) => [
  if (by == null && platform.isNotEmpty)
    l.mTkFromPlatform(platform)
  else if (by != null)
    by == me
        ? l.mTkByYou
        : platform.isEmpty
        ? l.mTkBy(by)
        : l.mTkByIn(by, platform),
  if (row?.fixer case final f? when !f.me) l.mTkFixing(f.name),
].join(' · ');

/// 人的原话：本人的在右边，别人的在左边写着是谁、从哪来
class SaidWords extends StatefulWidget {
  const SaidWords({super.key, required this.text, this.by, this.files = const [], this.note = '', this.footer});
  final String text;

  /// 空的是本人
  final String? by;
  final List<AttachedFile> files;
  final String note;
  final Widget? footer;

  @override
  State<SaidWords> createState() => _SaidWordsState();
}

class _SaidWordsState extends State<SaidWords> {
  static const _lines = 8;
  var _all = false;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final by = widget.by;
    final mine = by == null;
    final ink = mine ? const Color(0xFFFFFFFF) : c.text;
    final style = TextStyle(fontSize: 15, color: ink, height: 1.45);
    final side = mine ? CrossAxisAlignment.end : CrossAxisAlignment.start;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Column(
        crossAxisAlignment: side,
        children: [
          if (!mine)
            Padding(
              padding: const EdgeInsets.only(bottom: 6),
              child: Row(
                children: [
                  CcAvatar(name: by, size: 22),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      [by, if (widget.note.isNotEmpty) widget.note].join(' · '),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, color: c.text3),
                    ),
                  ),
                ],
              ),
            ),
          if (widget.text.trim().isNotEmpty)
            LayoutBuilder(
              builder: (context, box) {
                final wide = box.maxWidth * (mine ? .82 : .9);
                final long = (TextPainter(
                  text: TextSpan(text: widget.text, style: style),
                  textDirection: Directionality.of(context),
                  textScaler: MediaQuery.textScalerOf(context),
                  maxLines: _lines,
                )..layout(maxWidth: wide - 30)).didExceedMaxLines;
                return GestureDetector(
                  onTap: long ? () => setState(() => _all = !_all) : null,
                  child: Container(
                    constraints: BoxConstraints(maxWidth: wide),
                    padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 10),
                    decoration: BoxDecoration(
                      gradient: mine
                          ? LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [c.blue, c.btnPriBg],
                            )
                          : null,
                      color: mine ? null : c.fill,
                      borderRadius: BorderRadius.only(
                        topLeft: Radius.circular(mine ? 18 : 6),
                        topRight: const Radius.circular(18),
                        bottomLeft: const Radius.circular(18),
                        bottomRight: Radius.circular(mine ? 6 : 18),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          widget.text.trim(),
                          maxLines: _all ? null : _lines,
                          overflow: _all ? null : TextOverflow.ellipsis,
                          style: style,
                        ),
                        if (long)
                          Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Text(
                              _all ? L.of(context).uisLess : L.of(context).uisAll,
                              style: TextStyle(
                                fontSize: 13,
                                fontWeight: FontWeight.w600,
                                color: mine ? ink : c.inkBlue,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                );
              },
            ),
          if (widget.files.isNotEmpty) ...[const SizedBox(height: 6), AttachedFiles(widget.files)],
          if (widget.footer case final foot?)
            Padding(padding: const EdgeInsets.only(top: 4), child: foot)
          else if (mine && widget.note.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(widget.note, style: TextStyle(fontSize: 11.5, color: c.text3)),
            ),
        ],
      ),
    );
  }
}

/// AI 说的：彩色的圆和「AI 同事」，下面是它的话
class AiWords extends StatelessWidget {
  const AiWords(this.text, {super.key, this.at = ''});
  final String text;
  final String at;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        AicLine([L.of(context).aicWho, if (at.isNotEmpty) at].join(' · ')),
        const SizedBox(height: 6),
        Text.rich(
          TextSpan(children: aiTextSpans(text)),
          style: TextStyle(fontSize: 15, color: context.cc.text, height: 1.55),
        ),
      ],
    ),
  );
}

/// 做到第几步：在做的整列摊开，做完的、停下的收成一行，点开再看
class TaskSteps extends StatefulWidget {
  const TaskSteps({super.key, required this.steps, required this.state});
  final List<AiTaskStep> steps;
  final AiTaskStateT state;

  @override
  State<TaskSteps> createState() => _TaskStepsState();
}

class _TaskStepsState extends State<TaskSteps> {
  bool? _open;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final steps = widget.steps;
    if (steps.isEmpty) return const SizedBox.shrink();
    final now = aiStepNow(steps);
    final going = const [AiTaskStateT.running, AiTaskStateT.queued, AiTaskStateT.stuck].contains(widget.state);
    final list = Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.mGroupR)),
      child: AicStepList(steps: steps, state: widget.state),
    );
    if (going && now != null) {
      return Padding(padding: const EdgeInsets.only(bottom: 14), child: list);
    }
    final open = _open ?? false;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            button: true,
            expanded: open,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => setState(() => _open = !open),
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: 36),
                child: Row(
                  children: [
                    Icon(open ? CupertinoIcons.chevron_down : CupertinoIcons.chevron_right, size: 13, color: c.text3),
                    const SizedBox(width: 6),
                    Expanded(
                      child: Text(
                        now == null
                            ? l.workLineStepsDone(steps.length)
                            : now.n == 1
                            ? l.mTkStepsFirst(now.title)
                            : l.mTkStepsAt(now.n - 1, now.title),
                        style: TextStyle(fontSize: 14, color: c.text2),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (open) list,
        ],
      ),
    );
  }
}

/// 「分成 3 件同时做」：每件一行，点开在原地看它的步骤、说过的话，能答它问的；同时只展开一件（第 35 条）
class TaskChildren extends StatefulWidget {
  const TaskChildren(this.children, {super.key, this.at});
  final List<WorkChild> children;

  /// 先展开哪一件；没有时展开在问人的那件
  final String? at;

  @override
  State<TaskChildren> createState() => _TaskChildrenState();
}

class _TaskChildrenState extends State<TaskChildren> {
  late String? _open = widget.at ?? widget.children.where((x) => x.state == AiTaskStateT.asking).firstOrNull?.sessionId;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 0, 4, 7),
            child: Text(
              l.workChildren(widget.children.length),
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text2),
            ),
          ),
          CcCard(
            children: [
              for (final x in widget.children)
                Column(
                  key: ValueKey(x.sessionId),
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Semantics(
                      button: true,
                      expanded: _open == x.sessionId,
                      child: GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: () => setState(() => _open = _open == x.sessionId ? null : x.sessionId),
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
                          child: Row(
                            children: [
                              _ChildMark(x.state),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Padding(
                                  padding: const EdgeInsets.symmetric(vertical: 10),
                                  child: Text(
                                    x.name,
                                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              Text(
                                x.state == AiTaskStateT.asking || x.steps.total == 0
                                    ? aiTaskStateLabel(x.state, l)
                                    : l.workChildSteps(x.steps.done, x.steps.total),
                                style: TextStyle(
                                  fontSize: 13,
                                  color: x.state == AiTaskStateT.asking ? c.inkOrange : c.text3,
                                ),
                              ),
                              const SizedBox(width: 6),
                              Icon(
                                _open == x.sessionId ? CupertinoIcons.chevron_up : CupertinoIcons.chevron_down,
                                size: 13,
                                color: c.text3,
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    if (_open == x.sessionId) _ChildBody(x),
                  ],
                ),
            ],
          ),
        ],
      ),
    );
  }
}

class _ChildMark extends StatelessWidget {
  const _ChildMark(this.state);
  final AiTaskStateT state;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return SizedBox(
      width: 18,
      child: switch (state) {
        AiTaskStateT.running || AiTaskStateT.queued => const CupertinoActivityIndicator(radius: 7),
        AiTaskStateT.done ||
        AiTaskStateT.review => Icon(CupertinoIcons.checkmark_circle_fill, size: 18, color: c.inkGreen),
        AiTaskStateT.asking => Icon(CupertinoIcons.question_circle_fill, size: 18, color: c.inkOrange),
        _ => Icon(CupertinoIcons.exclamationmark_circle_fill, size: 18, color: c.inkOrange),
      },
    );
  }
}

class _ChildBody extends ConsumerStatefulWidget {
  const _ChildBody(this.x);
  final WorkChild x;

  @override
  ConsumerState<_ChildBody> createState() => _ChildBodyState();
}

class _ChildBodyState extends ConsumerState<_ChildBody> {
  final _text = TextEditingController();
  var _busy = false;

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

  Future<void> _say(String words) async {
    final text = words.trim();
    if (text.isEmpty || _busy) return;
    setState(() => _busy = true);
    try {
      await ref.read(aiSessionProvider(widget.x.sessionId).notifier).send(text);
      _text.clear();
      ref.invalidate(workDetailProvider);
    } on Object catch (e) {
      if (mounted) await showFailure(context, ApiFailure('app.error', aicError(L.of(context), e)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = widget.x;
    final task = ref.watch(aiTaskProvider(x.sessionId));
    final v = ref.watch(aiSessionProvider(x.sessionId));
    final items = v.detail?.items ?? const <AiItem>[];
    final said = [
      for (final i in items)
        if ((i.kind == AiItemKind.user || i.kind == AiItemKind.assistant) && i.text.trim().isNotEmpty) i,
    ];
    final asks = x.state == AiTaskStateT.asking ? items.where((i) => i.question != null).lastOrNull : null;
    final steps = task.value?.task.steps ?? const <AiTaskStep>[];
    final loading = task.isLoading && !task.hasValue && v.detail == null;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        spacing: 10,
        children: [
          if (loading) const CupertinoActivityIndicator(),
          if (!loading && steps.isEmpty && said.isEmpty && asks == null)
            Text(
              v.failed || task.hasError ? l.mTkFailed : l.workLineDoing,
              style: TextStyle(fontSize: 13.5, color: c.text3),
            ),
          if (steps.isNotEmpty)
            Container(
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rXl)),
              child: AicStepList(steps: steps, state: x.state),
            ),
          // 它的任务单不在这里重复，只留最近几句
          for (final i in said.length > 6 ? said.sublist(said.length - 6) : said)
            Text.rich(
              TextSpan(
                children: [
                  TextSpan(
                    text: '${i.kind == AiItemKind.user ? l.wbResultYou : l.aicWho}  ',
                    style: TextStyle(fontWeight: FontWeight.w600, color: c.text),
                  ),
                  ...aiTextSpans(i.text),
                ],
              ),
              style: TextStyle(fontSize: 14, color: c.text2, height: 1.5),
            ),
          if (asks != null)
            AicTaskQuestion(
              item: asks,
              state: AicQuestionState.live,
              busy: _busy || !x.answerable,
              onAnswer: (o) => unawaited(_say(o)),
            ),
          if (x.answerable)
            AicInputBar(
              controller: _text,
              placeholder: asks == null ? l.workSayMore : l.mTkAnswerPh,
              maxLength: 2000,
              plain: true,
              onSubmitted: () => unawaited(_say(_text.text)),
              button: AicSendButton(
                label: l.aicSend,
                plain: true,
                busy: _busy,
                lit: _text.text.trim().isNotEmpty,
                onTap: _busy ? null : () => unawaited(_say(_text.text)),
              ),
            ),
        ],
      ),
    );
  }
}

/// 看不到的、没读到的、还在读的，任务页和它的几页都这样（第 37 条）
class TaskNone extends StatelessWidget {
  const TaskNone({super.key, required this.error, required this.onRetry});

  /// 空的是还在读
  final Object? error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final f = error == null ? null : ApiFailure.from(error!);
    final gone = const ['ticket.not_found', 'work.not_found', 'auth.forbidden', 'ai.session_not_found'];
    return f == null
        ? const WorkSkeleton()
        : gone.contains(f.code)
        ? Column(
            children: [
              Expanded(
                child: CenterSay(
                  icon: CupertinoIcons.lock,
                  title: l.mTkGone,
                  sub: l.mTkGoneSub,
                  action: (l.mTkGoneBack, () => Navigator.of(context).maybePop()),
                ),
              ),
              const _Account(),
            ],
          )
        : CenterSay(
            icon: CupertinoIcons.exclamationmark_triangle,
            title: l.mTkFailed,
            sub: f.offline ? l.mLoginServerDown : f.message,
            action: (l.mWorkAgain, onRetry),
          );
  }
}

/// 登录的是哪个账号：换了账号再点开推送的，在这里换回去
class _Account extends ConsumerWidget {
  const _Account();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider).me;
    if (me == null) return const SizedBox.shrink();
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 12, 16 + MediaQuery.paddingOf(context).bottom),
      child: Row(
        children: [
          Expanded(
            child: Text(
              '${l.mNaCurrent} ${me.email}',
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13, color: c.text3),
            ),
          ),
          CupertinoButton(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            onPressed: () async {
              Navigator.of(context).popUntil((r) => r.isFirst);
              await ref.read(authProvider.notifier).logout();
            },
            child: Text(
              l.mNaSwitch,
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
            ),
          ),
        ],
      ),
    );
  }
}

/// 做之前问一句，[go] 是按钮上的字
Future<bool> confirmDo(BuildContext context, String go, String body, {bool danger = false, String? title}) async =>
    await showCupertinoDialog<bool>(
      context: context,
      builder: (context) => CupertinoAlertDialog(
        title: Text(title ?? go),
        content: Text(body),
        actions: [
          CupertinoDialogAction(onPressed: () => Navigator.of(context).pop(false), child: Text(L.of(context).obCancel)),
          CupertinoDialogAction(
            isDestructiveAction: danger,
            isDefaultAction: !danger,
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(go),
          ),
        ],
      ),
    ) ??
    false;
