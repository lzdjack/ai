// 代码改动 (定稿图 `移动端-代码与审核` screen 1, `移动端-代码改动-选中几行问AI`, `移动端-代码改动-问AI的其他状态`): one
// file of the round's change at a time, against where the fix started or the round before. A tap picks a line, a
// long press on another stretches the pick over the lines between; the picked lines can be asked about or the Bot told
// how to change them, in one input that goes to 本单 AI, and go with the send-back. A file is marked seen when gone
// through (what lets the phone approve L2 when the project allows it). The rules follow the computer's code tab
// (packages/workbench-ui/src/ticket-code.tsx).
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/ai_text.dart';
import '../core/change.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart' show AicCard;
import 'ai_parts.dart';
import 'preview_page.dart';
import 'review_dock.dart';

class ChangePage extends ConsumerStatefulWidget {
  const ChangePage({
    super.key,
    required this.id,
    this.file,
    this.back,
    required this.onUnbuilt,
    required this.onLog,
  });
  final String id;

  /// the page under this one, by name; the ticket otherwise
  final String? back;

  /// the file to open on (`<repo>/<path>`, as a source of 本单 AI names it); the first one otherwise
  final String? file;
  final VoidCallback onUnbuilt;

  /// the ticket under this page turned to 日志
  final VoidCallback onLog;

  @override
  ConsumerState<ChangePage> createState() => _ChangePageState();
}

class _ChangePageState extends ConsumerState<ChangePage> {
  var _vs = DiffBase.base;
  late String? _file = widget.file;

  /// the picked lines, like an editor: where the pick started and where it ends (`<file key>@<old>:<new>`)
  String? _from;
  String? _to;

  void _unpick() {
    _from = null;
    _to = null;
  }

  final _open = <int>{};

  void _pickFile(List<ChangeFile> files, int at) async {
    final l = L.of(context);
    final c = context.cc;
    final picked = await showCupertinoModalPopup<String>(
      context: context,
      builder: (context) => CcSheet(
        children: [
          Text(
            l.mCodePickTitle,
            style: TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w700,
              color: c.text,
            ),
          ),
          const SizedBox(height: 12),
          for (final (i, f) in files.indexed)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => Navigator.of(context).pop(f.key),
              child: Container(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                padding: const EdgeInsets.symmetric(vertical: 8),
                decoration: BoxDecoration(
                  border: Border(
                    top: BorderSide(
                      color: i == 0 ? const Color(0x00000000) : c.hair,
                    ),
                  ),
                ),
                child: Row(
                  children: [
                    FileBadge(f.status),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        f.path,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontFamily: 'Menlo',
                          fontSize: 13,
                          fontWeight: i == at
                              ? FontWeight.w700
                              : FontWeight.w400,
                          color: c.text,
                        ),
                      ),
                    ),
                    if (f.diff != null) ...[
                      const SizedBox(width: 8),
                      Text(
                        '+${f.diff!.added}',
                        style: TextStyle(fontSize: 12, color: c.inkGreen),
                      ),
                      const SizedBox(width: 4),
                      Text(
                        '−${f.diff!.deleted}',
                        style: TextStyle(fontSize: 12, color: c.inkRed),
                      ),
                    ],
                    if (ref
                            .read(roundProvider(_key!))
                            .value
                            ?.seen
                            .contains('file:${f.key}') ??
                        false) ...[
                      const SizedBox(width: 8),
                      Icon(
                        CupertinoIcons.checkmark_alt,
                        size: 16,
                        color: c.inkGreen,
                      ),
                    ],
                  ],
                ),
              ),
            ),
        ],
      ),
    );
    if (picked != null) setState(() => _file = picked);
  }

  RoundKey? _key;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = ref.watch(ticketProvider(widget.id)).value;
    // the round in review; otherwise the last one delivered
    final round = d == null
        ? null
        : reviewable(d) ?? d.rounds.where((r) => r.delivery != null).lastOrNull;
    _key = round == null ? null : (id: widget.id, no: round.roundNo);
    final async = _key == null ? null : ref.watch(roundProvider(_key!));
    final view = async?.value;
    final nav = CcNavBar(
      back: widget.back ?? l.wbListTitle,
      title: l.mCodeTitle,
      trailing: CcNavButton(
        icon: CupertinoIcons.ellipsis,
        onTap: () => showTicketMenu(context, ref, widget.id),
      ),
    );
    if (view == null) {
      return CcPushedPage(
        child: Column(
          children: [
            nav,
            Expanded(
              child: Center(
                child: async == null
                    ? _Nothing(title: l.rvCodeNone, hint: l.rvCodeNoneHint)
                    : async.hasError
                    ? Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            l.mHomeLoadFailed,
                            style: TextStyle(fontSize: 15, color: c.text2),
                          ),
                          CupertinoButton(
                            onPressed: () =>
                                ref.invalidate(roundProvider(_key!)),
                            child: Text(l.mHomeRetry),
                          ),
                        ],
                      )
                    : const CupertinoActivityIndicator(),
              ),
            ),
          ],
        ),
      );
    }
    final r = view.record;
    final vs = r.prevRoundNo == null ? DiffBase.base : _vs;
    final tree = changeTree(r, vs, (id) => ref.watch(diffProvider(id)));
    final files = [for (final x in tree) ...x.files];
    final at = files.indexWhere((f) => f.key == _file);
    final file = files.isEmpty ? null : files[at < 0 ? 0 : at];
    final repo =
        tree.where((x) => x.repo == file?.repo).firstOrNull ?? tree.firstOrNull;
    final reviewing = d != null && reviewable(d)?.roundNo == r.roundNo;
    final mono = TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text3);

    final body = <Widget>[];
    if (r.repos.isEmpty) {
      body.add(
        _Nothing(
          title: r.deliveredAt != null ? l.rvCodeConcluded : l.rvCodeNone,
          hint: r.deliveredAt != null
              ? l.rvCodeConcludedHint
              : l.rvCodeNoneHint,
        ),
      );
    } else {
      if (file != null) {
        body.add(
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => _pickFile(files, at < 0 ? 0 : at),
            child: Container(
              height: CcSize.mTouch + 4,
              padding: const EdgeInsets.symmetric(horizontal: 12),
              decoration: BoxDecoration(
                color: c.glass2,
                borderRadius: BorderRadius.circular(CcSize.rXl),
                border: Border.all(color: c.stroke),
              ),
              child: Row(
                children: [
                  FileBadge(file.status),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(
                      file.path.split('/').last,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: 'Menlo',
                        fontSize: 15,
                        fontWeight: FontWeight.w700,
                        color: c.text,
                      ),
                    ),
                  ),
                  Text(
                    '${(at < 0 ? 0 : at) + 1} / ${files.length}',
                    style: TextStyle(fontSize: 13, color: c.text3),
                  ),
                  const SizedBox(width: 6),
                  Icon(CupertinoIcons.chevron_down, size: 14, color: c.text2),
                ],
              ),
            ),
          ),
        );
      }
      body.add(const SizedBox(height: 8));
      body.add(
        Row(
          children: [
            Expanded(
              child: CcSegmented<DiffBase>(
                items: [
                  (DiffBase.base, Text(l.mCodeVsBase)),
                  (DiffBase.prev, Text(l.mCodeVsPrev)),
                ],
                value: vs,
                // the first round has no round before it to compare with
                onChanged: (v) => r.prevRoundNo == null
                    ? null
                    : setState(() {
                        _vs = v;
                        _unpick();
                      }),
              ),
            ),
            if (repo != null && repo.to.length >= 7) ...[
              const SizedBox(width: 10),
              Text(repo.to.substring(0, 7), style: mono),
            ],
          ],
        ),
      );
      body.add(const SizedBox(height: 10));
      body.add(_content(l, c, r, vs, repo, file, reviewing));
      if (file != null) {
        final seen = view.seen.contains('file:${file.key}');
        body.add(const SizedBox(height: 12));
        body.add(
          Row(
            children: [
              CcCheckbox(
                value: seen,
                onChanged: (v) async {
                  try {
                    await ref
                        .read(roundProvider(_key!).notifier)
                        .markSeen(file.key, v);
                  } on ApiFailure catch (f) {
                    if (context.mounted) await showFailure(context, f);
                  }
                },
                label: l.mCodeSeenFile,
              ),
              const Spacer(),
              Text(
                l.mCodeSeenCount(view.files.length, view.seenCount),
                style: TextStyle(fontSize: 12, color: c.text3),
              ),
            ],
          ),
        );
      }
    }

    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              nav,
              Expanded(
                child: ListView(
                  padding: EdgeInsets.fromLTRB(16, 2, 16, reviewDockRoom(d)),
                  children: body,
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: ReviewDock(
              id: widget.id,
              onSent: () => Navigator.of(context).maybePop(),
              onLog: () {
                widget.onLog();
                Navigator.of(context).maybePop();
              },
            ),
          ),
        ],
      ),
    );
  }

  /// The file's lines, or why there are none to show (never shown as "no change").
  Widget _content(
    L l,
    CcColors c,
    RoundRecord r,
    DiffBase vs,
    ChangeRepo? repo,
    ChangeFile? file,
    bool reviewing,
  ) {
    if (repo == null) return const SizedBox.shrink();
    switch (repo.state) {
      case RepoState.loading:
        return const Padding(
          padding: EdgeInsets.all(30),
          child: CupertinoActivityIndicator(),
        );
      case RepoState.failed:
        return _Note(l.rvCodeMissingFailed);
      case RepoState.isNew:
        return _Note(l.rvCodeMissingNew(r.prevRoundNo ?? 0));
      case RepoState.missing:
        return _Note(
          vs == DiffBase.base
              ? l.rvCodeMissingMissingBase(repo.files.length)
              : l.rvCodeMissingMissingPrev(r.prevRoundNo ?? 0),
        );
      case RepoState.ok:
        break;
    }
    if (file == null)
      return _Note(
        vs == DiffBase.prev
            ? l.rvCodeSame(r.prevRoundNo ?? 0)
            : l.rvCodeNoChange,
      );
    final diff = file.diff;
    if (diff == null || diff.patch == null) {
      return _Note(switch (diff?.notLoaded) {
        DiffNotLoaded.binary => l.rvCodeFileMissingBinary,
        DiffNotLoaded.tooLarge => l.rvCodeFileMissingTooLarge,
        _ => l.rvCodeFileMissingSnapshot,
      });
    }
    String keyOf(DiffLine x) => '${file.key}@${x.oldNo ?? ''}:${x.newNo ?? ''}';
    final blocks = diffBlocks(diff);
    final all = [for (final b in blocks) ...b.lines];
    final a = all.indexWhere((x) => keyOf(x) == _from);
    final b = all.indexWhere((x) => keyOf(x) == _to);
    final lo = a < 0 || b < 0 ? -1 : (a < b ? a : b);
    final hi = a < 0 || b < 0 ? -1 : (a < b ? b : a);
    final rows = <Widget>[];
    final picked = <DiffLine>[];
    var i = 0;
    for (final b in blocks) {
      final open = !b.fold || _open.contains(b.id);
      if (b.fold && b.header.isNotEmpty) rows.add(DiffHunkRow(b.header));
      if (b.fold && !open && b.lines.isNotEmpty) {
        rows.add(
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _open.add(b.id)),
            child: DiffHunkRow(
              '⋯  ${l.rvCodeUnfold(b.lines.length)}',
              link: true,
            ),
          ),
        );
      }
      // a folded block in the middle of a pick is not part of it
      if (!open) {
        i += b.lines.length;
        continue;
      }
      for (final x in b.lines) {
        final on = i >= lo && i <= hi;
        i++;
        if (on) picked.add(x);
        final k = keyOf(x);
        rows.add(
          DiffLineRow(
            path: file.path,
            line: x,
            on: on,
            // a tap picks this line alone (again: none)
            onTap: () => setState(() {
              if (_from == k && _to == k) {
                _unpick();
              } else {
                _from = k;
                _to = k;
              }
            }),
            // a long press stretches the pick to here
            onLongPress: () {
              HapticFeedback.selectionClick();
              setState(() {
                if (lo < 0) _from = k;
                _to = k;
              });
            },
          ),
        );
      }
    }
    final at = picked.map((x) => x.newNo).nonNulls.firstOrNull;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: c.stroke),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: rows,
          ),
        ),
        if (picked.isNotEmpty) ...[
          const SizedBox(height: 10),
          _LineCard(
            key: ValueKey('${file.key}@$lo~$hi'),
            id: widget.id,
            round: r.roundNo,
            file: file,
            lines: picked,
            reviewing: reviewing,
            onClose: () => setState(_unpick),
            // the snapshot holds the whole file: it opens on the first picked line (定稿图 `移动端-完整文件与证据预览`)
            onFullFile: diff.full
                ? () => Navigator.of(context).push(
                    CupertinoPageRoute<void>(
                      builder: (_) => PreviewPage(
                        id: widget.id,
                        file: file.key,
                        line: at,
                        fromCode: true,
                      ),
                    ),
                  )
                : null,
          ),
        ],
      ],
    );
  }
}

/// `.cd .hk`: a hunk's header, or a fold to open.
class DiffHunkRow extends StatelessWidget {
  const DiffHunkRow(this.text, {super.key, this.link = false});
  final String text;
  final bool link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      color: tint(c.blue, .06),
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
      child: Text(
        text,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontFamily: link ? null : 'Menlo',
          fontSize: 11,
          height: 18 / 11,
          color: link ? c.inkBlue : c.text3,
        ),
      ),
    );
  }
}

/// `.cd .l`: one line of the change with its number and sign; picked: blue with a bar at its left.
class DiffLineRow extends StatelessWidget {
  const DiffLineRow({
    super.key,
    required this.path,
    required this.line,
    required this.on,
    required this.onTap,
    this.onLongPress,
  });
  final String path;
  final DiffLine line;
  final bool on;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    const size = 11.5;
    final base = TextStyle(
      fontFamily: 'Menlo',
      fontSize: size,
      height: 21 / size,
      color: c.text,
    );
    final bg = on
        ? tint(c.blue, .16)
        : switch (line.kind) {
            LineKind.add => tint(c.green, .13),
            LineKind.del => tint(c.red, .12),
            LineKind.ctx => const Color(0x00000000),
          };
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      onLongPress: onLongPress,
      child: Container(
        decoration: BoxDecoration(
          color: bg,
          border: on ? Border(left: BorderSide(color: c.blue, width: 3)) : null,
        ),
        padding: EdgeInsets.only(left: on ? 0 : 3),
        child: Row(
          children: [
            SizedBox(
              width: 28,
              child: Padding(
                padding: const EdgeInsets.only(right: 7),
                child: Text(
                  '${line.newNo ?? line.oldNo}',
                  textAlign: TextAlign.right,
                  style: base.copyWith(color: tint(c.text3, .75)),
                ),
              ),
            ),
            SizedBox(
              width: 12,
              child: Text(
                switch (line.kind) {
                  LineKind.add => '+',
                  LineKind.del => '−',
                  LineKind.ctx => '',
                },
                style: base.copyWith(
                  color: switch (line.kind) {
                    LineKind.add => c.inkGreen,
                    LineKind.del => c.inkRed,
                    LineKind.ctx => c.text3,
                  },
                ),
              ),
            ),
            Expanded(
              child: Text.rich(
                TextSpan(
                  style: base,
                  children: [
                    for (final (t, k) in codeTokens(path, line.text))
                      TextSpan(
                        text: t,
                        style: switch (k) {
                          TokenKind.kw => TextStyle(color: c.inkPurple),
                          TokenKind.fn => TextStyle(color: c.inkBlue),
                          TokenKind.cm => TextStyle(color: c.text3),
                          TokenKind.plain => null,
                        },
                      ),
                  ],
                ),
                maxLines: 1,
                softWrap: false,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Under the picked lines (ticket-code.tsx LineCard): what was asked of them and what 本单 AI said, one input to ask
/// it more or say how the Bot should change them (it decides: an answer, or a card to confirm), and 附到打回 while
/// the caller reviews the round.
class _LineCard extends ConsumerStatefulWidget {
  const _LineCard({
    super.key,
    required this.id,
    required this.round,
    required this.file,
    required this.lines,
    required this.reviewing,
    required this.onClose,
    this.onFullFile,
  });
  final String id;
  final int round;
  final ChangeFile file;
  final List<DiffLine> lines;
  final bool reviewing;
  final VoidCallback onClose;
  final VoidCallback? onFullFile;

  @override
  ConsumerState<_LineCard> createState() => _LineCardState();
}

class _LineCardState extends ConsumerState<_LineCard> {
  final _text = TextEditingController();
  var _sending = false;
  String? _error;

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

  CodeLocation get _loc => rangeOf(
    widget.file.repo,
    widget.file.path,
    widget.file.status,
    widget.lines,
  );
  bool get _one => widget.lines.length == 1;

  /// 「选中第 48 行」「选中第 45–49 行 · 5 行」「选中删掉的 2 行」
  String _title(L l, CodeLocation loc) {
    final lines = widget.lines;
    if (_one) {
      final x = lines.first;
      return x.newNo != null
          ? l.rvCodeLine(x.newNo!)
          : l.rvCodeLineRemoved(x.oldNo!);
    }
    if (loc.line == null) return l.rvCodeLinesRemoved(lines.length);
    return loc.endLine != null
        ? l.mCodeLines(loc.line!, lines.length, loc.endLine!)
        : l.rvCodeLine(loc.line!);
  }

  /// the reference: where in which round; the server reads the lines from the delivery (06 §16.1)
  AiRef get _ref => AiRef(
    kind: AiRefKind.code,
    workItemId: widget.id,
    roundNo: widget.round,
    location: _loc.wire,
  );

  /// questions asked about these lines in this round (ticket-code.tsx LineCard)
  bool _here(AiRef r) {
    final x = r.location;
    final loc = _loc;
    return r.kind == AiRefKind.code &&
        r.roundNo == widget.round &&
        x != null &&
        x.repo == loc.repo &&
        x.path == loc.path &&
        x.line == loc.line &&
        x.endLine == loc.endLine &&
        (x.line != null || x.text == loc.text);
  }

  Future<void> _send(String q) async {
    final words = q.trim();
    final topic = ref.read(workItemTopicProvider(widget.id));
    final busy =
        topic != null &&
        ref.read(aiSessionProvider(topic)).detail?.turn != null;
    if (words.isEmpty || busy || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await ref
          .read(workItemTopicProvider(widget.id).notifier)
          .ask(words, refs: [_ref]);
      _text.clear();
    } on ApiFailure catch (f) {
      if (mounted)
        setState(
          () => _error = f.offline ? L.of(context).mLoginServerDown : f.message,
        );
    } on AiRefused catch (f) {
      if (mounted) setState(() => _error = f.toString());
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final id = widget.id;
    final loc = _loc;
    final gone = widget.lines.every((x) => x.newNo == null);
    final on = ref.watch(attachedProvider(id)) == loc;
    final me = ref.watch(authProvider).me?.displayName ?? '';
    final topic = ref.watch(workItemTopicProvider(id));
    final view = topic == null ? null : ref.watch(aiSessionProvider(topic));
    final d = view?.detail;
    final talk = view == null ? const <AiAsked>[] : askedAbout(view, _here);
    // cards wait in the topic: they show here while the last thing asked was about these lines
    final lastUser = d?.items
        .where((x) => x.kind == AiItemKind.user)
        .lastOrNull;
    final cards = talk.isNotEmpty && talk.last.q.id == lastUser?.id
        ? d!.approvals
        : const <AiApprovalCard>[];
    // one question at a time: the AI is still answering another one
    final busy = _sending || d?.turn != null;
    final can = !busy && _text.text.trim().isNotEmpty;
    final why = _one
        ? (gone ? l.rvCodeWhyRemoved : l.rvCodeWhyLine)
        : (gone ? l.rvCodeWhyRemovedLines : l.rvCodeWhyLines);

    Widget answer(AiAsked a, bool last) {
      if (a.pending && a.answer.isEmpty) {
        return Row(
          children: [
            const CupertinoActivityIndicator(radius: 7),
            const SizedBox(width: 8),
            Text(
              _one ? l.rvCodeAiThinking : l.rvCodeAiThinkingLines,
              style: TextStyle(fontSize: 13, color: c.text3),
            ),
          ],
        );
      }
      final failed = a.failed;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (a.answer.isNotEmpty)
            Text.rich(
              TextSpan(children: aiTextSpans(a.answer)),
              style: TextStyle(fontSize: 13.5, color: c.text, height: 1.5),
            ),
          if (failed != null)
            Text(
              aicEndReason(l, failed),
              style: TextStyle(fontSize: 13, color: c.inkRed),
            ),
          if (failed != null && last && !busy) ...[
            const SizedBox(height: 8),
            _Pill(
              icon: CupertinoIcons.arrow_clockwise,
              label: l.rvCodeAskAgain,
              fg: c.inkPurple,
              bg: tint(c.purple, .12),
              onTap: () => a.q.readOnly == true
                  ? ref
                        .read(aiSessionProvider(topic!).notifier)
                        .regenerate(a.q.id)
                  : _send(a.q.text),
            ),
          ],
        ],
      );
    }

    return Container(
      padding: const EdgeInsets.fromLTRB(12, 11, 12, 12),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: c.stroke),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  _title(l, loc),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: c.text3),
                ),
              ),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: widget.onFullFile ?? widget.onClose,
                child: Text(
                  widget.onFullFile != null ? l.mCodeFullFile : l.rvCodeUnpick,
                  style: TextStyle(fontSize: 12, color: c.inkBlue),
                ),
              ),
            ],
          ),
          for (final (k, a) in talk.indexed) ...[
            const SizedBox(height: 9),
            Row(
              children: [
                CcAvatar(name: me, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        a.q.text,
                        style: TextStyle(
                          fontSize: 13.5,
                          color: c.text,
                          height: 1.45,
                        ),
                      ),
                      if (a.q.masked ?? false)
                        Text(
                          l.requestMasked,
                          style: TextStyle(fontSize: 11, color: c.text3),
                        ),
                    ],
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  shortTimeOf(a.q.at ?? '', l),
                  style: TextStyle(fontSize: 11, color: c.text3),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const AiMark(size: 20),
                const SizedBox(width: 8),
                Expanded(child: answer(a, k == talk.length - 1)),
              ],
            ),
          ],
          for (final x in cards) ...[
            const SizedBox(height: 10),
            AicCard(key: ValueKey(x.id), card: x, sessionId: topic!),
          ],
          const SizedBox(height: 10),
          Container(
            height: 40,
            padding: const EdgeInsets.only(left: 6, right: 5),
            decoration: BoxDecoration(
              color: c.fill,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Expanded(
                  child: CupertinoTextField.borderless(
                    controller: _text,
                    enabled: !busy,
                    decoration: const BoxDecoration(),
                    placeholder: busy
                        ? l.wbAiPlaceholderBusy
                        : talk.isNotEmpty
                        ? l.rvCodeAskPhMore
                        : _one
                        ? l.rvCodeAskPh
                        : l.rvCodeAskPhLines,
                    placeholderStyle: TextStyle(
                      fontSize: 13.5,
                      color: c.text3,
                      overflow: TextOverflow.ellipsis,
                    ),
                    style: TextStyle(fontSize: 13.5, color: c.text),
                    padding: const EdgeInsets.symmetric(
                      horizontal: 4,
                      vertical: 8,
                    ),
                    maxLength: 600,
                    textInputAction: TextInputAction.send,
                    onSubmitted: (v) => _send(v),
                  ),
                ),
                Semantics(
                  button: true,
                  label: l.wbAiSend,
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: can ? () => _send(_text.text) : null,
                    child: Container(
                      width: 30,
                      height: 30,
                      decoration: BoxDecoration(
                        color: can ? c.btnPriBg : tint(c.btnPriBg, .45),
                        borderRadius: BorderRadius.circular(9),
                      ),
                      child: _sending
                          ? const CupertinoActivityIndicator(
                              color: Color(0xFFFFFFFF),
                              radius: 7,
                            )
                          : const Icon(
                              CupertinoIcons.arrow_up,
                              size: 15,
                              color: Color(0xFFFFFFFF),
                            ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 6),
            Text(_error!, style: TextStyle(fontSize: 12, color: c.inkRed)),
          ],
          if (talk.isEmpty || widget.reviewing) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (talk.isEmpty)
                  _Pill(
                    icon: CupertinoIcons.sparkles,
                    label: why,
                    fg: c.inkPurple,
                    bg: tint(c.purple, .12),
                    onTap: busy ? null : () => _send(why),
                  ),
                if (widget.reviewing)
                  _Pill(
                    icon: on
                        ? CupertinoIcons.xmark
                        : CupertinoIcons.arrow_uturn_left,
                    label: on ? l.rvCodeDetach : l.mCodeAttach,
                    fg: on ? c.text2 : c.inkRed,
                    bg: on ? c.fill : tint(c.red, .12),
                    onTap: () => ref
                        .read(attachedProvider(id).notifier)
                        .set(on ? null : loc),
                  ),
              ],
            ),
          ],
          if (widget.reviewing && on) ...[
            const SizedBox(height: 8),
            Text(
              l.mTkAttachedNote,
              style: TextStyle(fontSize: 12, color: c.text3),
            ),
          ],
        ],
      ),
    );
  }
}

/// A small action under the picked line.
class _Pill extends StatelessWidget {
  const _Pill({
    required this.icon,
    required this.label,
    required this.fg,
    required this.bg,
    this.onTap,
  });
  final IconData icon;
  final String label;
  final Color fg;
  final Color bg;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => GestureDetector(
    behavior: HitTestBehavior.opaque,
    onTap: onTap,
    child: Opacity(
      opacity: onTap == null ? .5 : 1,
      child: Container(
        height: 30,
        padding: const EdgeInsets.symmetric(horizontal: 12),
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(15),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 12, color: fg),
            const SizedBox(width: 5),
            Text(
              label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w600,
                color: fg,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}

/// Why there is nothing to show; never worded as "no change".
class _Note extends StatelessWidget {
  const _Note(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.rXl),
        border: Border.all(color: c.stroke),
      ),
      child: Text(
        text,
        style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
      ),
    );
  }
}

class _Nothing extends StatelessWidget {
  const _Nothing({required this.title, required this.hint});
  final String title;
  final String hint;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 60, horizontal: 20),
      child: Column(
        children: [
          Text(
            title,
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 16,
              fontWeight: FontWeight.w600,
              color: c.text,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            hint,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, color: c.text3),
          ),
        ],
      ),
    );
  }
}
