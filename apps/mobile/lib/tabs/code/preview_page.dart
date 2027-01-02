// 完整文件与证据预览 (定稿图 `移动端-完整文件与证据预览`): the whole fixed file with its sections to jump to and what
// 本单 AI said of the picked line, the round's screenshots before and after the fix one under the other, and a
// screenshot by itself to pinch and zoom. 复制引用, 标为已查阅 and 附到打回 at the bottom. The rules follow the
// computer's preview (packages/workbench-ui/src/tabs/code/preview-dialog.tsx); where they differ, the computer is right.
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../api/export.dart';
import '../../core/ai_colleague.dart';
import '../../core/ai_text.dart';
import '../../core/change.dart';
import '../../core/evidence.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../core/ticket.dart';
import '../../core/work_detail.dart';
import '../../gen/tokens.dart';
import '../../l10n/app_localizations.dart';
import '../../ui/page_parts.dart';
import '../../ui/widgets.dart';
import 'change_page.dart';
import '../common/evidence_parts.dart';
import '../../pages/review_dock.dart';

enum _Mode { code, images }

class PreviewPage extends ConsumerStatefulWidget {
  const PreviewPage({super.key, required this.id, this.file, this.line, this.fromCode = false, this.image});
  final String id;

  /// the file to show (`<repo>/<path>`); the first one the snapshot holds whole otherwise
  final String? file;

  /// the line to open on, in the fixed file
  final int? line;

  /// opened from the change page (back says 代码) rather than from 证据
  final bool fromCode;

  /// the screenshot to open on, by its evidence name
  final String? image;

  @override
  ConsumerState<PreviewPage> createState() => _PreviewPageState();
}

class _PreviewPageState extends ConsumerState<PreviewPage> {
  _Mode? _mode;

  /// the picked line: `<old>:<new>`
  String? _line;

  /// the line to pick once the file is here
  late int? _openOn = widget.line;
  List<DiffLine> _lines = const [];
  late String? _target = widget.image;
  final _symbolKeys = <int, GlobalKey>{};
  final _lineKey = GlobalKey();
  var _scrolled = false;

  String _keyOf(DiffLine x) => '${x.oldNo ?? ''}:${x.newNo ?? ''}';

  void _show(GlobalKey k) {
    final ctx = k.currentContext;
    if (ctx != null) Scrollable.ensureVisible(ctx, alignment: .2, duration: const Duration(milliseconds: 250));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final d = ref.watch(ticketProvider(widget.id)).value;
    final round = d == null ? null : evidenceRound(d);
    final key = round == null ? null : (id: widget.id, no: round.roundNo);
    final view = key == null ? null : ref.watch(roundProvider(key)).value;
    final back = widget.fromCode ? l.mPvBackCode : l.mPvBackEvidence;
    if (d == null || view == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: back, title: ''),
            Expanded(
              child: key == null
                  ? Nothing(title: l.rvEvNone, hint: l.rvEvNoneHint)
                  : const Center(child: CupertinoActivityIndicator()),
            ),
          ],
        ),
      );
    }
    final r = view.record;
    final files = [for (final x in changeTree(r, DiffBase.base, (id) => ref.watch(diffProvider(id)))) ...x.files]
        .where((f) => f.diff?.full == true && f.diff?.patch != null)
        .toList();
    final file = files.where((f) => f.key == widget.file).firstOrNull ?? files.firstOrNull;
    final images = r.images;
    final mode = _mode ?? (widget.image == null && (widget.fromCode || images.isEmpty) ? _Mode.code : _Mode.images);
    final reviewing = reviewable(d)?.roundNo == r.roundNo;
    final pairs = imagePairs(images, l);
    final shots = [
      for (final p in pairs) ...[?p.before, ?p.after],
    ];
    final target =
        shots.where((x) => x.name == _target).firstOrNull ??
        shots.where((x) => !view.seen.contains('evidence:${x.name}')).firstOrNull ??
        shots.firstOrNull;
    _lines = file == null ? const [] : [for (final h in parsePatch(file.diff!.patch!)) ...h.lines];

    final Widget title;
    final Widget? tag;
    if (mode == _Mode.code) {
      title = Text(
        file?.path.split('/').last ?? '',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontFamily: 'Menlo', fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
      );
      final n = _lines.where((x) => x.newNo != null).length;
      tag = file == null ? null : CcTag(l.mPvLines(n));
    } else {
      title = Text(
        l.rvPvImages,
        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
      );
      tag = target == null ? null : CcTag('${shots.indexOf(target) + 1} / ${shots.length}', tone: CcTagTone.blue);
    }

    final body = <Widget>[
      if (file != null && images.isNotEmpty) ...[
        CcSegmented<_Mode>(
          items: [(_Mode.code, Text(l.rvPvCode)), (_Mode.images, Text(l.rvPvImagesN(images.length)))],
          value: mode,
          onChanged: (v) => setState(() => _mode = v),
        ),
        const SizedBox(height: 8),
      ],
      if (mode == _Mode.code) ..._code(l, c, d, r, file) else ..._images(l, c, view, pairs, target),
    ];

    final Widget dock = mode == _Mode.code
        ? _codeDock(l, c, d, file, reviewing)
        : _imageDock(l, c, d, key!, view, target, reviewing);

    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              _Nav(back: back, title: title, tag: tag),
              Expanded(
                child: SingleChildScrollView(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: body),
                ),
              ),
            ],
          ),
          Positioned(left: 0, right: 0, bottom: 0, child: dock),
        ],
      ),
    );
  }

  List<Widget> _code(L l, CcColors c, TicketDetail d, RoundRecord r, ChangeFile? file) {
    if (file == null) {
      return [Nothing(title: l.mPvNoFile, hint: l.mPvNoFileHint)];
    }
    if (_openOn != null) {
      _line = _lines.where((x) => x.newNo == _openOn).map(_keyOf).firstOrNull;
      _openOn = null;
    }
    final symbols = fileSymbols(_lines);
    final picked = _lines.where((x) => _keyOf(x) == _line).firstOrNull;
    final at = picked?.newNo;
    final active =
        symbols.where((s) => at != null && at >= s.from && at <= s.to).firstOrNull ??
        symbols.where((s) => s.added > 0).firstOrNull ??
        symbols.firstOrNull;
    final rows = <Widget>[];
    for (final x in _lines) {
      final i = symbols.indexWhere((s) => s.from == x.newNo);
      if (i >= 0) {
        final s = symbols[i];
        rows.add(
          DiffHunkRow(l.mPvSection(s.from, s.name ?? l.rvPvTop, s.to), key: _symbolKeys.putIfAbsent(i, GlobalKey.new)),
        );
      }
      final on = _keyOf(x) == _line;
      rows.add(
        DiffLineRow(
          key: on ? _lineKey : null,
          path: file.path,
          line: x,
          on: on,
          onTap: () => setState(() => _line = on ? null : _keyOf(x)),
        ),
      );
    }
    if (!_scrolled && picked != null) {
      _scrolled = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _show(_lineKey));
    }
    // what the ticket's AI said of the picked line, asked on the change page
    final topic = ref.watch(workTalkProvider(ticketWork(widget.id)));
    final view = topic == null ? null : ref.watch(aiSessionProvider(topic));
    final loc = picked == null ? null : locationOf(file.repo, file.path, file.status, picked);
    final answer = view == null || loc == null
        ? null
        : askedAbout(view, (x) {
            final w = x.location;
            return x.kind == AiRefKind.code &&
                x.roundNo == r.roundNo &&
                w != null &&
                w.repo == loc.repo &&
                w.path == loc.path &&
                w.line == loc.line &&
                w.endLine == null &&
                (w.line != null || w.text == loc.text);
          }).where((x) => x.answer.isNotEmpty).lastOrNull?.answer;
    return [
      if (symbols.length > 1)
        SizedBox(
          height: 26,
          child: ListView(
            scrollDirection: Axis.horizontal,
            children: [
              for (final (i, s) in symbols.indexed) ...[
                if (i > 0) const SizedBox(width: 6),
                _SymbolChip(
                  label: '${s.name ?? l.rvPvTop}${s == active ? ' :${s.from}–${s.to}' : ''}',
                  on: s == active,
                  onTap: () => _show(_symbolKeys.putIfAbsent(i, GlobalKey.new)),
                ),
              ],
            ],
          ),
        ),
      const SizedBox(height: 8),
      Container(
        clipBehavior: Clip.antiAlias,
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(14),
          border: Border.all(color: c.stroke),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: rows),
      ),
      if (answer != null && picked != null) ...[
        const SizedBox(height: 8),
        Container(
          padding: const EdgeInsets.fromLTRB(11, 8, 11, 8),
          decoration: BoxDecoration(
            color: tint(c.purple, .09),
            border: Border(left: BorderSide(color: c.purple, width: 3)),
            borderRadius: const BorderRadius.horizontal(right: Radius.circular(12)),
          ),
          child: Text.rich(
            TextSpan(
              style: TextStyle(fontSize: 12.5, height: 1.55, color: c.text2),
              children: [
                TextSpan(
                  text: '${l.mPvAiNote(picked.newNo ?? picked.oldNo!)}　',
                  style: TextStyle(fontWeight: FontWeight.w700, color: c.inkPurple),
                ),
                ...aiTextSpans(answer),
              ],
            ),
          ),
        ),
      ],
    ];
  }

  Widget _codeDock(L l, CcColors c, TicketDetail d, ChangeFile? file, bool reviewing) {
    final picked = _lines.where((x) => _keyOf(x) == _line).firstOrNull;
    final ready = file != null && picked != null;
    return CcDock(
      note: ready ? null : l.rvPvPickLine,
      child: Row(
        children: [
          Expanded(
            child: _DockButton(
              icon: CupertinoIcons.doc_on_doc,
              label: picked?.newNo != null ? l.rvPvCopy(picked!.newNo!) : l.rvCodeCopyRef,
              onTap: ready
                  ? () => Clipboard.setData(
                      ClipboardData(
                        text: '${file.path}${picked.newNo != null ? ':${picked.newNo}' : ''}\n${picked.text}',
                      ),
                    )
                  : null,
            ),
          ),
          if (reviewing) ...[
            const SizedBox(width: 8),
            Expanded(
              child: _DockButton(
                icon: CupertinoIcons.arrow_uturn_left,
                label: l.rvPvReject,
                red: true,
                onTap: ready
                    ? () {
                        ref
                            .read(attachedProvider(widget.id).notifier)
                            .set(locationOf(file.repo, file.path, file.status, picked));
                        showRejectSheet(context, widget.id, reviewable(d)!);
                      }
                    : null,
              ),
            ),
          ],
        ],
      ),
    );
  }

  List<Widget> _images(L l, CcColors c, RoundView view, List<ImagePair> pairs, RoundImage? target) {
    if (pairs.isEmpty) return [Nothing(title: l.rvEvNone, hint: l.rvEvNoneHint)];
    final key = (id: widget.id, no: view.record.roundNo);
    return [
      for (final p in pairs)
        for (final x in [?p.before, ?p.after]) ...[
          const SizedBox(height: 10),
          Padding(
            padding: const EdgeInsets.only(bottom: 5),
            child: Row(
              children: [
                CcTag(
                  x.side == RoundImageSide.after ? l.rvEvTagAfter : l.rvEvTagBefore,
                  tone: x.side == RoundImageSide.after ? CcTagTone.green : CcTagTone.orange,
                ),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    p.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w600,
                      color: x.side == RoundImageSide.after ? c.inkGreen : c.text,
                    ),
                  ),
                ),
                if (!x.purged && x.evidenceId != null)
                  GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () => _mark(key, x.name, !view.seen.contains('evidence:${x.name}')),
                    child: Text(
                      view.seen.contains('evidence:${x.name}') ? l.wbDeliverySeen : l.wbDeliveryUnseen,
                      style: TextStyle(
                        fontSize: 11,
                        color: view.seen.contains('evidence:${x.name}') ? c.text3 : c.inkBlue,
                      ),
                    ),
                  ),
              ],
            ),
          ),
          GestureDetector(
            onTap: x.purged || x.evidenceId == null
                ? null
                : () {
                    setState(() => _target = x.name);
                    Navigator.of(context).push(
                      CupertinoPageRoute<void>(
                        fullscreenDialog: true,
                        builder: (_) => Lightbox(
                          evidenceId: x.evidenceId!,
                          name: x.name,
                          source: l.mPvShotSide(
                            view.record.roundNo,
                            x.side == RoundImageSide.after ? l.rvEvTagAfter : l.rvEvTagBefore,
                          ),
                          at: x.capturedAt,
                        ),
                      ),
                    );
                  },
            child: Container(
              height: 178,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(14),
                border: x == target ? Border.all(color: c.green, width: 2) : Border.all(color: c.stroke),
              ),
              child: x.purged || x.evidenceId == null
                  ? Center(
                      child: Text(
                        x.purged ? l.rvEvGonePurged : l.rvEvGoneLost,
                        style: TextStyle(fontSize: 13, color: c.text3),
                      ),
                    )
                  : EvidenceImage(x.evidenceId!, fit: BoxFit.contain),
            ),
          ),
        ],
    ];
  }

  Future<void> _mark(RoundKey key, String name, bool seen) async {
    try {
      await ref.read(roundProvider(key).notifier).markEvidence(name, seen);
    } on ApiFailure catch (f) {
      if (mounted) await showFailure(context, f);
    }
  }

  Widget _imageDock(L l, CcColors c, TicketDetail d, RoundKey key, RoundView view, RoundImage? target, bool reviewing) {
    final usable = target != null && !target.purged && target.evidenceId != null;
    final seen = target != null && view.seen.contains('evidence:${target.name}');
    final side = target?.side == RoundImageSide.after ? l.rvEvTagAfter : l.rvEvTagBefore;
    return CcDock(
      child: Row(
        children: [
          Expanded(
            flex: 23,
            child: seen
                ? _DockButton(
                    icon: CupertinoIcons.arrow_uturn_left,
                    label: l.rvEvUnsee,
                    onTap: () => _mark(key, target.name, false),
                  )
                : CcPrimaryButton(
                    icon: CupertinoIcons.checkmark_alt,
                    label: l.rvEvSee,
                    onPressed: usable ? () => _mark(key, target.name, true) : null,
                  ),
          ),
          if (reviewing) ...[
            const SizedBox(width: 8),
            Expanded(
              flex: 20,
              child: _DockButton(
                icon: CupertinoIcons.arrow_uturn_left,
                label: l.rvPvReject,
                red: true,
                onTap: target == null
                    ? null
                    : () => showRejectSheet(
                        context,
                        widget.id,
                        reviewable(d)!,
                        words: l.rvAboutImage('$side · ${imageLabel(target.name, l)}'),
                        // the screenshot itself goes along (M3d-3)
                        picture: target.evidenceId == null || target.purged
                            ? null
                            : (id: target.evidenceId!, name: target.name),
                      ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// `.nav` with the title in the middle and a tag at the right.
class _Nav extends StatelessWidget {
  const _Nav({required this.back, required this.title, this.tag});
  final String back;
  final Widget title;
  final Widget? tag;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return SizedBox(
      height: CcSize.mNavH,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 12),
        child: Row(
          children: [
            Expanded(
              child: Align(
                alignment: Alignment.centerLeft,
                child: GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(context).maybePop(),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(CupertinoIcons.chevron_left, size: 20, color: c.inkBlue),
                        const SizedBox(width: 2),
                        Text(
                          back,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.inkBlue),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
            Flexible(flex: 2, child: title),
            Expanded(
              child: Align(alignment: Alignment.centerRight, child: tag ?? const SizedBox.shrink()),
            ),
          ],
        ),
      ),
    );
  }
}

/// A section of the file to jump to; the one the picked line is in, solid.
class _SymbolChip extends StatelessWidget {
  const _SymbolChip({required this.label, required this.on, required this.onTap});
  final String label;
  final bool on;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 26,
        alignment: Alignment.center,
        padding: const EdgeInsets.symmetric(horizontal: 10),
        decoration: BoxDecoration(
          color: on ? c.btnPriBg : c.glass,
          borderRadius: BorderRadius.circular(13),
          border: on ? null : Border.all(color: c.stroke),
        ),
        child: Text(
          label,
          style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: on ? const Color(0xFFFFFFFF) : c.text2),
        ),
      ),
    );
  }
}

/// `.abtn`: a button of the dock; grey, or red for 附到打回.
class _DockButton extends StatelessWidget {
  const _DockButton({required this.icon, required this.label, this.red = false, this.onTap});
  final IconData icon;
  final String label;
  final bool red;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final fg = red ? const Color(0xFFFFFFFF) : c.text;
    return GestureDetector(
      onTap: onTap,
      child: Opacity(
        opacity: onTap == null ? .5 : 1,
        child: Container(
          height: CcSize.mBtnH,
          padding: const EdgeInsets.symmetric(horizontal: 12),
          decoration: BoxDecoration(color: red ? c.btnDangerBg : c.fill, borderRadius: BorderRadius.circular(14)),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 15, color: fg),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: fg),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// A screenshot by itself on dark (定稿图 screen 3): pinch to zoom, where it came from, and 补充后让 Bot 重试 when it
/// was taken as the step failed.
class Lightbox extends StatelessWidget {
  const Lightbox({
    super.key,
    required this.evidenceId,
    required this.name,
    required this.source,
    this.at,
    this.failed = false,
    this.retry,
  });
  final String evidenceId;
  final String name;
  final String source;
  final String? at;
  final bool failed;
  final VoidCallback? retry;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final fg = c.terminalText;
    final t = at == null ? null : DateTime.tryParse(at!)?.toLocal();
    String two(int n) => n.toString().padLeft(2, '0');
    return CupertinoPageScaffold(
      backgroundColor: c.terminalBg,
      child: CcPhoneWidth(
        child: SafeArea(
          child: Stack(
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  SizedBox(
                    height: CcSize.mNavH,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: Row(
                        children: [
                          Expanded(
                            child: Align(
                              alignment: Alignment.centerLeft,
                              child: GestureDetector(
                                behavior: HitTestBehavior.opaque,
                                onTap: () => Navigator.of(context).maybePop(),
                                child: ConstrainedBox(
                                  constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                                  child: Row(
                                    mainAxisSize: MainAxisSize.min,
                                    children: [
                                      Icon(CupertinoIcons.chevron_left, size: 20, color: c.blue),
                                      const SizedBox(width: 2),
                                      Text(
                                        l.obClose,
                                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.blue),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                            ),
                          ),
                          Flexible(
                            flex: 2,
                            child: Text(
                              name,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontFamily: 'Menlo',
                                fontSize: 14,
                                fontWeight: FontWeight.w600,
                                color: fg,
                              ),
                            ),
                          ),
                          const Expanded(child: SizedBox.shrink()),
                        ],
                      ),
                    ),
                  ),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
                      child: Container(
                        clipBehavior: Clip.antiAlias,
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: tint(fg, .05),
                          borderRadius: BorderRadius.circular(16),
                          border: Border.all(color: failed ? tint(c.red, .55) : tint(fg, .08), width: 1.5),
                        ),
                        child: InteractiveViewer(
                          maxScale: 5,
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(12),
                            child: EvidenceImage(evidenceId, fit: BoxFit.contain),
                          ),
                        ),
                      ),
                    ),
                  ),
                  Container(
                    margin: EdgeInsets.fromLTRB(16, 12, 16, retry != null ? ccDockRoom - 20 : 16),
                    padding: const EdgeInsets.fromLTRB(13, 11, 13, 11),
                    decoration: BoxDecoration(
                      color: tint(fg, .06),
                      borderRadius: BorderRadius.circular(14),
                      border: Border.all(color: tint(fg, .08)),
                    ),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(source, style: TextStyle(fontSize: 12, color: tint(fg, .85))),
                        ),
                        if (t != null)
                          Text(
                            '${two(t.hour)}:${two(t.minute)}:${two(t.second)}',
                            style: TextStyle(fontSize: 12, color: tint(fg, .85)),
                          ),
                      ],
                    ),
                  ),
                ],
              ),
              if (retry != null)
                Positioned(
                  left: 10,
                  right: 10,
                  bottom: 0,
                  child: Container(
                    padding: const EdgeInsets.all(10),
                    decoration: BoxDecoration(
                      color: tint(c.terminalBg, .88),
                      borderRadius: BorderRadius.circular(CcSize.mBarR),
                      border: Border.all(color: tint(fg, .1)),
                    ),
                    child: CcPrimaryButton(icon: CupertinoIcons.arrow_clockwise, label: l.mLogRetry, onPressed: retry),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
