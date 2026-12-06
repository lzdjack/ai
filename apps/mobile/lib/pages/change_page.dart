// 代码改动 (定稿图 `移动端-代码与审核` screen 1): one file of the round's change at a time, against where the fix
// started or the round before; a picked line can be asked about (问 AI), handed to the Bot through 本单 AI (发给 Bot)
// or go with the send-back; a file is marked seen when gone through (what lets the phone approve L2 when the project
// allows it). The rules follow the computer's code tab
// (packages/workbench-ui/src/ticket-code.tsx).
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai.dart';
import '../core/change.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'ai_parts.dart';
import 'preview_page.dart';
import 'review_dock.dart';

class ChangePage extends ConsumerStatefulWidget {
  const ChangePage({super.key, required this.id, this.file, required this.onUnbuilt});
  final String id;

  /// the file to open on (`<repo>/<path>`, as a source of 本单 AI names it); the first one otherwise
  final String? file;
  final VoidCallback onUnbuilt;

  @override
  ConsumerState<ChangePage> createState() => _ChangePageState();
}

class _ChangePageState extends ConsumerState<ChangePage> {
  var _vs = DiffBase.base;
  late String? _file = widget.file;

  /// the picked line: `<file key>@<old>:<new>`
  String? _line;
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
            style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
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
                  border: Border(top: BorderSide(color: i == 0 ? const Color(0x00000000) : c.hair)),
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
                          fontWeight: i == at ? FontWeight.w700 : FontWeight.w400,
                          color: c.text,
                        ),
                      ),
                    ),
                    if (f.diff != null) ...[
                      const SizedBox(width: 8),
                      Text('+${f.diff!.added}', style: TextStyle(fontSize: 12, color: c.inkGreen)),
                      const SizedBox(width: 4),
                      Text('−${f.diff!.deleted}', style: TextStyle(fontSize: 12, color: c.inkRed)),
                    ],
                    if (ref.read(roundProvider(_key!)).value?.seen.contains('file:${f.key}') ?? false) ...[
                      const SizedBox(width: 8),
                      Icon(CupertinoIcons.checkmark_alt, size: 16, color: c.inkGreen),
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
    final round = d == null ? null : reviewable(d) ?? d.rounds.where((r) => r.delivery != null).lastOrNull;
    _key = round == null ? null : (id: widget.id, no: round.roundNo);
    final async = _key == null ? null : ref.watch(roundProvider(_key!));
    final view = async?.value;
    final nav = CcNavBar(
      back: l.wbListTitle,
      title: l.mCodeTitle,
      trailing: CcNavButton(icon: CupertinoIcons.ellipsis, onTap: () => showTicketMenu(context, ref, widget.id)),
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
                          Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                          CupertinoButton(
                            onPressed: () => ref.invalidate(roundProvider(_key!)),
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
    final repo = tree.where((x) => x.repo == file?.repo).firstOrNull ?? tree.firstOrNull;
    final reviewing = d != null && reviewable(d)?.roundNo == r.roundNo;
    final mono = TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text3);

    final body = <Widget>[];
    if (r.repos.isEmpty) {
      body.add(
        _Nothing(
          title: r.deliveredAt != null ? l.rvCodeConcluded : l.rvCodeNone,
          hint: r.deliveredAt != null ? l.rvCodeConcludedHint : l.rvCodeNoneHint,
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
                      style: TextStyle(fontFamily: 'Menlo', fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                  Text('${(at < 0 ? 0 : at) + 1} / ${files.length}', style: TextStyle(fontSize: 13, color: c.text3)),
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
                items: [(DiffBase.base, Text(l.mCodeVsBase)), (DiffBase.prev, Text(l.mCodeVsPrev))],
                value: vs,
                // the first round has no round before it to compare with
                onChanged: (v) => r.prevRoundNo == null
                    ? null
                    : setState(() {
                        _vs = v;
                        _line = null;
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
                    await ref.read(roundProvider(_key!).notifier).markSeen(file.key, v);
                  } on ApiFailure catch (f) {
                    if (context.mounted) await showFailure(context, f);
                  }
                },
                label: l.mCodeSeenFile,
              ),
              const Spacer(),
              Text(l.mCodeSeenCount(view.files.length, view.seenCount), style: TextStyle(fontSize: 12, color: c.text3)),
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
                child: ListView(padding: EdgeInsets.fromLTRB(16, 2, 16, reviewDockRoom(d)), children: body),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: ReviewDock(id: widget.id, onSent: () => Navigator.of(context).maybePop()),
          ),
        ],
      ),
    );
  }

  /// The file's lines, or why there are none to show (never shown as "no change").
  Widget _content(L l, CcColors c, RoundRecord r, DiffBase vs, ChangeRepo? repo, ChangeFile? file, bool reviewing) {
    if (repo == null) return const SizedBox.shrink();
    switch (repo.state) {
      case RepoState.loading:
        return const Padding(padding: EdgeInsets.all(30), child: CupertinoActivityIndicator());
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
    if (file == null) return _Note(vs == DiffBase.prev ? l.rvCodeSame(r.prevRoundNo ?? 0) : l.rvCodeNoChange);
    final diff = file.diff;
    if (diff == null || diff.patch == null) {
      return _Note(switch (diff?.notLoaded) {
        DiffNotLoaded.binary => l.rvCodeFileMissingBinary,
        DiffNotLoaded.tooLarge => l.rvCodeFileMissingTooLarge,
        _ => l.rvCodeFileMissingSnapshot,
      });
    }
    String keyOf(DiffLine x) => '${file.key}@${x.oldNo ?? ''}:${x.newNo ?? ''}';
    final rows = <Widget>[];
    DiffLine? picked;
    for (final b in diffBlocks(diff)) {
      final open = !b.fold || _open.contains(b.id);
      if (b.fold && b.header.isNotEmpty) rows.add(DiffHunkRow(b.header));
      if (b.fold && !open && b.lines.isNotEmpty) {
        rows.add(
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => setState(() => _open.add(b.id)),
            child: DiffHunkRow('⋯  ${l.rvCodeUnfold(b.lines.length)}', link: true),
          ),
        );
      }
      if (!open) continue;
      for (final x in b.lines) {
        final on = _line == keyOf(x);
        if (on) picked = x;
        rows.add(
          DiffLineRow(path: file.path, line: x, on: on, onTap: () => setState(() => _line = on ? null : keyOf(x))),
        );
      }
    }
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
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows),
        ),
        if (picked != null) ...[
          const SizedBox(height: 10),
          _LineCard(
            id: widget.id,
            round: r.roundNo,
            ask: '${r.roundNo}|${vs.name}|$_line',
            loc: locationOf(file.repo, file.path, file.status, picked),
            line: picked,
            reviewing: reviewing,
            onClose: () => setState(() => _line = null),
            // the snapshot holds the whole file: it opens on the picked line (定稿图 `移动端-完整文件与证据预览`)
            onFullFile: diff.full
                ? () => Navigator.of(context).push(
                    CupertinoPageRoute<void>(
                      builder: (_) => PreviewPage(id: widget.id, file: file.key, line: picked!.newNo, fromCode: true),
                    ),
                  )
                : null,
            onSource: (s) => openSource(
              s,
              onChange: (f) => setState(() {
                if (f != null) _file = f;
                _line = null;
              }),
              onUnbuilt: widget.onUnbuilt,
            ),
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
  const DiffLineRow({super.key, required this.path, required this.line, required this.on, required this.onTap});
  final String path;
  final DiffLine line;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    const size = 11.5;
    final base = TextStyle(fontFamily: 'Menlo', fontSize: size, height: 21 / size, color: c.text);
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

/// Under the picked line: what it is, what 本单 AI says of it once asked (问 AI), 发给 Bot (into 本单 AI, which makes
/// a card to confirm), and 附到打回 while the caller reviews the round.
class _LineCard extends ConsumerStatefulWidget {
  const _LineCard({
    required this.id,
    required this.round,
    required this.ask,
    required this.loc,
    required this.line,
    required this.reviewing,
    required this.onClose,
    this.onFullFile,
    required this.onSource,
  });
  final String id;
  final int round;

  /// what the line's question is remembered by: the round, the comparison and the line
  final String ask;
  final CodeLocation loc;
  final DiffLine line;
  final bool reviewing;
  final VoidCallback onClose;
  final VoidCallback? onFullFile;
  final ValueChanged<Citation> onSource;

  @override
  ConsumerState<_LineCard> createState() => _LineCardState();
}

class _LineCardState extends ConsumerState<_LineCard> {
  var _asking = false;

  String get _code {
    final t = widget.loc.text;
    return t.length > 160 ? '${t.substring(0, 160)}…' : t;
  }

  Future<void> _ask() async {
    final l = L.of(context);
    final loc = widget.loc;
    final file = '${loc.repo}/${loc.path}';
    final text = loc.line != null
        ? l.mCodeAskLine(_code, file, loc.line!, widget.round)
        : l.mCodeAskRemoved(_code, file, widget.round);
    setState(() => _asking = true);
    try {
      final q = await ref.read(ticketAiProvider(widget.id).notifier).ask(text);
      if (q != null) ref.read(lineAskedProvider(widget.id).notifier).put(widget.ask, q);
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    } finally {
      if (mounted) setState(() => _asking = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final id = widget.id;
    final loc = widget.loc;
    final line = widget.line;
    final on = ref.watch(attachedProvider(id)) == loc;
    final thread = ref.watch(ticketAiProvider(id)).value;
    final asked = ref.watch(lineAskedProvider(id))[widget.ask];
    final answer = thread == null || asked == null ? null : answerTo(thread, asked);
    // one question at a time: the AI is still answering another one
    final busy = _asking || (thread?.busy ?? false);
    final again = answer?.status == AssistantMessageStatus.failed;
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
              Text(
                line.newNo != null ? l.rvCodeLine(line.newNo!) : l.rvCodeLineRemoved(line.oldNo!),
                style: TextStyle(fontSize: 12, color: c.text3),
              ),
              const Spacer(),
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
          const SizedBox(height: 8),
          if (answer == null && !_asking)
            Text(
              loc.text,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: 'Menlo', fontSize: 12, color: c.text2, height: 1.5),
            )
          else
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const AiMark(size: 22),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (answer == null)
                        Row(
                          children: [
                            const CupertinoActivityIndicator(radius: 7),
                            const SizedBox(width: 8),
                            Text(l.mCodeAiThinking, style: TextStyle(fontSize: 14, color: c.text3)),
                          ],
                        )
                      else
                        AiAnswerText(answer, thinking: l.mCodeAiThinking),
                      if (answer != null && citationsOf(answer).isNotEmpty) ...[
                        const SizedBox(height: 6),
                        AiSources(citationsOf(answer), onTap: widget.onSource),
                      ],
                    ],
                  ),
                ),
              ],
            ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              if (answer == null || again)
                _Pill(
                  icon: CupertinoIcons.sparkles,
                  label: l.mCodeAskAi,
                  fg: c.inkPurple,
                  bg: tint(c.purple, .12),
                  onTap: busy ? null : _ask,
                ),
              _Pill(
                icon: CupertinoIcons.paperplane,
                label: l.mCodeToBot,
                fg: c.text2,
                bg: c.fill,
                onTap: () => ref.read(composerDraftProvider(id).notifier).put(l.mCodeToBotPrefix(loc.short, _code)),
              ),
              if (widget.reviewing)
                _Pill(
                  icon: on ? CupertinoIcons.xmark : CupertinoIcons.arrow_uturn_left,
                  label: on ? l.rvCodeDetach : l.mCodeAttach,
                  fg: on ? c.text2 : c.inkRed,
                  bg: on ? c.fill : tint(c.red, .12),
                  onTap: () => ref.read(attachedProvider(id).notifier).set(on ? null : loc),
                ),
            ],
          ),
          if (widget.reviewing && on) ...[
            const SizedBox(height: 8),
            Text(l.mTkAttachedNote, style: TextStyle(fontSize: 12, color: c.text3)),
          ],
        ],
      ),
    );
  }
}

/// A small action under the picked line.
class _Pill extends StatelessWidget {
  const _Pill({required this.icon, required this.label, required this.fg, required this.bg, this.onTap});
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
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(15)),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 12, color: fg),
            const SizedBox(width: 5),
            Text(
              label,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: fg),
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
      child: Text(text, style: TextStyle(fontSize: 13, color: c.text2, height: 1.55)),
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
            style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text),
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
