// The ticket's 证据 and 日志 tabs (定稿图 `移动端-证据报错发布` screens 1–2): the screenshots of the round in review
// with what the caller has looked at, what the verification really ran; the round's steps, each attempt's log and
// what went wrong first, with 补充后让 Bot 重试 when the round stopped. The rules follow the computer's tabs
// (packages/workbench-ui/src/tabs/common/ticket-evidence.tsx, ticket-log.tsx).
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../api/export.dart';
import '../../core/attachments.dart' show AttachedFile, TicketFileAttached;
import '../../core/change.dart';
import '../../core/evidence.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../core/ticket.dart';
import '../../core/tickets.dart' show shortTime;
import '../../gen/tokens.dart';
import '../../l10n/app_localizations.dart';
import '../../ui/page_parts.dart';
import '../../ui/widgets.dart';
import '../../pages/attachment_parts.dart' show AttachedPreview, VideoPage, openAttached;
import '../code/preview_page.dart';
import '../../pages/review_dock.dart';

/// A round's record, or why it is not here yet.
Widget _withRound(
  WidgetRef ref,
  BuildContext context,
  RoundKey? key, {
  required String none,
  required String noneHint,
  required Widget Function(RoundView v) child,
}) {
  final l = L.of(context);
  final c = context.cc;
  if (key == null) return Nothing(title: none, hint: noneHint);
  final async = ref.watch(roundProvider(key));
  final v = async.value;
  if (v != null) return child(v);
  return Padding(
    padding: const EdgeInsets.symmetric(vertical: 60),
    child: Center(
      child: async.hasError
          ? Column(
              children: [
                Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                CupertinoButton(onPressed: () => ref.invalidate(roundProvider(key)), child: Text(l.mHomeRetry)),
              ],
            )
          : const CupertinoActivityIndicator(),
    ),
  );
}

/// 证据: what was reported, the screenshots and recordings before and after the fix, the verification.
class EvidenceTab extends ConsumerWidget {
  const EvidenceTab({super.key, required this.id, required this.onUnbuilt});
  final String id;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final d = ref.watch(ticketProvider(id)).requireValue;
    final round = evidenceRound(d);
    return _withRound(
      ref,
      context,
      round == null ? null : (id: id, no: round.roundNo),
      none: l.rvEvNone,
      noneHint: l.rvEvNoneHint,
      child: (v) => _Evidence(id: id, d: d, v: v, onUnbuilt: onUnbuilt),
    );
  }
}

class _Evidence extends ConsumerWidget {
  const _Evidence({required this.id, required this.d, required this.v, required this.onUnbuilt});
  final String id;
  final TicketDetail d;
  final RoundView v;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final r = v.record;
    if (r.deliveredAt == null) return Nothing(title: l.rvEvNone, hint: l.rvEvNoneHint);
    final key = (id: id, no: r.roundNo);
    final rows = verifyRows(r, l, latest: d.rounds.lastOrNull?.roundNo == r.roundNo);
    Future<void> mark(String name, bool seen) async {
      try {
        await ref.read(roundProvider(key).notifier).markEvidence(name, seen);
      } on ApiFailure catch (f) {
        if (context.mounted) await showFailure(context, f);
      }
    }

    void zoom(String? name) => Navigator.of(context).push(
      CupertinoPageRoute<void>(
        builder: (_) => PreviewPage(id: id, image: name),
      ),
    );

    // a recording from the stretch a check is about (M3d-3)
    VoidCallback? play(RoundVideoSide side, [num? from, num? to]) {
      final x = r.videos.where((x) => x.side == side && !x.purged && x.videoId != null).firstOrNull;
      if (x == null) return null;
      return () => Navigator.of(context).push(
        CupertinoPageRoute<void>(
          builder: (_) => VideoPage(
            evidenceId: x.videoId!,
            title: '${l.rvEvVideo} · ${side == RoundVideoSide.after ? l.rvEvTagAfter : l.rvEvTagBefore}',
            fromMs: from,
            toMs: to,
          ),
        ),
      );
    }

    final cards = <Widget>[
      _SourceCard(d: d),
      for (final x in d.attachments) _FileCard(file: x.attached),
      for (final x in r.videos)
        _VideoCard(
          video: x,
          poster: posterOf(r.images, x.side),
          seen: v.seen.contains('evidence:${videoName(x.side)}'),
          onMark: (s) => mark(videoName(x.side), s),
          onPlay: play(x.side) ?? () {},
        ),
      for (final x in r.images)
        _ImageCard(
          image: x,
          seen: v.seen.contains('evidence:${x.name}'),
          onMark: (s) => mark(x.name, s),
          onZoom: () => zoom(x.name),
        ),
      if (_VerifyCard.shows(r)) _VerifyCard(r: r),
    ];
    final x = r.retest;
    final review = reviewable(d);
    final act = x?.outcome == Outcome.pending
        ? _Act.retest(url: x!.entryUrl)
        // a page repro that the Bot can still bring
        : x == null && canAskPage(r.noPage) && review?.roundNo == r.roundNo
        ? _Act.ask(onTap: () => showRejectSheet(context, id, review!, words: l.rvEvTestedAskDraft))
        : null;
    int count(Verdict v) => rows.where((x) => x.verdict == v).length;
    final summary = [
      l.mEvSummary(rows.length, count(Verdict.pass)),
      for (final (n, say) in [
        (count(Verdict.fail) + count(Verdict.untested), l.rvEvSummaryBad),
        (count(Verdict.unproven), l.rvEvSummaryUnproven),
        (count(Verdict.later), l.rvEvSummaryLater),
        (count(Verdict.waiting), l.rvEvSummaryWaiting),
      ])
        if (n > 0) say(n),
    ].join(' · ');
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 12),
        for (var i = 0; i < cards.length; i += 2) ...[
          if (i > 0) const SizedBox(height: 10),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: cards[i]),
              const SizedBox(width: 10),
              Expanded(child: i + 1 < cards.length ? cards[i + 1] : const SizedBox.shrink()),
            ],
          ),
        ],
        ?act,
        CcSection(l.rvEvRecord, note: rows.isEmpty ? null : summary),
        if (rows.isNotEmpty)
          CcGlass(
            padding: const EdgeInsets.all(4),
            child: Column(
              children: [
                for (final (i, x) in rows.indexed) ...[
                  if (i > 0)
                    Padding(
                      padding: const EdgeInsets.only(left: 41),
                      child: Container(height: 1, color: c.hair),
                    ),
                  _VerifyLine(
                    row: x,
                    onEvidence: switch (x.evidence) {
                      LogEvidence() => () => DefaultTabSwitch.of(context)?.call('log'),
                      ReleaseEvidence() => () => DefaultTabSwitch.of(context)?.call('release'),
                      VideoEvidence(:final side, :final from, :final to) => play(side, from, to),
                      ImageEvidence(:final name) when r.images.any((i) => i.name == name) => () => zoom(name),
                      _ => null,
                    },
                    shotLost:
                        x.evidence is ImageEvidence &&
                        !r.images.any((i) => i.name == (x.evidence! as ImageEvidence).name),
                  ),
                ],
              ],
            ),
          ),
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
          child: Text(l.rvEvNote, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
        ),
      ],
    );
  }
}

/// Lets a tab's content switch the ticket to another tab (a verification row's 执行日志 opens 日志).
class DefaultTabSwitch extends InheritedWidget {
  const DefaultTabSwitch({super.key, required this.onTab, required super.child});
  final ValueChanged<String> onTab;

  static ValueChanged<String>? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<DefaultTabSwitch>()?.onTab;

  @override
  bool updateShouldNotify(DefaultTabSwitch old) => old.onTab != onTab;
}

/// `.shw` with what is under it: the evidence's tag, and whether the caller has looked at it.
class _Card extends StatelessWidget {
  const _Card({required this.thumb, required this.tag, this.label, this.seen, this.onMark, this.ring = false});
  final Widget thumb;
  final CcTag tag;
  final String? label;
  final bool? seen;
  final ValueChanged<bool>? onMark;
  final bool ring;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Container(
          height: 92,
          clipBehavior: Clip.antiAlias,
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(10),
            border: ring ? Border.all(color: c.green, width: 2) : null,
          ),
          child: thumb,
        ),
        const SizedBox(height: 4),
        Row(
          children: [
            tag,
            const SizedBox(width: 4),
            Expanded(
              child: Text(
                label ?? '',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11, color: c.text2),
              ),
            ),
            if (seen != null)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => onMark?.call(!seen!),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Text(
                    seen! ? l.wbDeliverySeen : l.wbDeliveryUnseen,
                    style: TextStyle(
                      fontSize: 11,
                      color: seen! ? c.text3 : c.inkBlue,
                      fontWeight: seen! ? FontWeight.w400 : FontWeight.w600,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ],
    );
  }
}

/// A screenshot of the round by its evidence id, cut to fill its box.
class EvidenceImage extends ConsumerWidget {
  const EvidenceImage(this.evidenceId, {super.key, this.fit = BoxFit.cover});
  final String evidenceId;
  final BoxFit fit;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.cc;
    final got = ref.watch(evidenceBytesProvider(evidenceId));
    return Container(
      color: c.well,
      alignment: Alignment.center,
      child: got.when(
        data: (b) => Image.memory(
          b,
          fit: fit,
          alignment: Alignment.topCenter,
          width: double.infinity,
          height: double.infinity,
          gaplessPlayback: true,
        ),
        error: (_, _) => Icon(CupertinoIcons.photo, size: 20, color: c.text3),
        loading: () => const CupertinoActivityIndicator(radius: 8),
      ),
    );
  }
}

/// Why a screenshot or a recording is not here.
class _Gone extends StatelessWidget {
  const _Gone({required this.icon, required this.title});
  final IconData icon;
  final String title;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      color: c.fill,
      alignment: Alignment.center,
      padding: const EdgeInsets.all(8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 18, color: c.text3),
          const SizedBox(height: 4),
          Text(
            title,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
          ),
        ],
      ),
    );
  }
}

class _SourceCard extends StatelessWidget {
  const _SourceCard({required this.d});
  final TicketDetail d;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final url = d.source?.url;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: url == null ? null : () => launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication),
      child: _Card(
        thumb: Container(
          color: c.glass2,
          padding: const EdgeInsets.all(9),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                d.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(height: 3),
              Expanded(
                child: Text(
                  d.body.isEmpty ? l.rvEvNoBody : d.body,
                  overflow: TextOverflow.fade,
                  style: TextStyle(fontSize: 11, color: c.text2, height: 1.4),
                ),
              ),
            ],
          ),
        ),
        tag: CcTag(l.rvEvTagSource),
        label: url == null ? l.rvEvSourceText : l.rvEvOpenSource,
      ),
    );
  }
}

/// A screenshot or recording the ticket was made with (06 §17.1 第 17 条).
class _FileCard extends StatelessWidget {
  const _FileCard({required this.file});
  final AttachedFile file;

  @override
  Widget build(BuildContext context) => GestureDetector(
    behavior: HitTestBehavior.opaque,
    onTap: () => openAttached(context, file),
    child: _Card(thumb: AttachedPreview(file), tag: CcTag(L.of(context).rvEvTagSource), label: file.name),
  );
}

class _ImageCard extends StatelessWidget {
  const _ImageCard({required this.image, required this.seen, required this.onMark, required this.onZoom});
  final RoundImage image;
  final bool seen;
  final ValueChanged<bool> onMark;
  final VoidCallback onZoom;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final x = image;
    final after = x.side == RoundImageSide.after;
    final gone = x.purged
        ? l.rvEvGonePurged
        : x.evidenceId == null
        ? l.rvEvGoneLost
        : null;
    return _Card(
      thumb: gone != null
          ? _Gone(icon: CupertinoIcons.photo, title: gone)
          : GestureDetector(onTap: onZoom, child: EvidenceImage(x.evidenceId!)),
      tag: CcTag(after ? l.rvEvTagAfter : l.rvEvTagBefore, tone: after ? CcTagTone.green : CcTagTone.orange),
      label: imageLabel(x.name, l),
      seen: gone == null ? seen : null,
      onMark: onMark,
      ring: after && !seen && gone == null,
    );
  }
}

/// Under white text on a page's picture, light or dark: `.wb-shot-tag`.
const _onPage = Color(0xCC111114);

class _VideoCard extends StatelessWidget {
  const _VideoCard({
    required this.video,
    required this.poster,
    required this.seen,
    required this.onMark,
    required this.onPlay,
  });
  final RoundVideo video;

  /// the evidence id of what it came to; null: no screenshot of that side
  final String? poster;
  final bool seen;
  final ValueChanged<bool> onMark;
  final VoidCallback onPlay;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = video;
    final after = x.side == RoundVideoSide.after;
    final side = after ? l.rvEvTagAfter : l.rvEvTagBefore;
    final gone = x.purged
        ? l.rvEvVideoGonePurged
        : x.videoId == null
        ? switch (x.noVideo) {
            RoundVideoNoVideo.noEncoder => l.rvPvNoVideoNoEncoder,
            RoundVideoNoVideo.encodeFailed => l.rvPvNoVideoEncodeFailed,
            _ => l.rvEvVideoGoneLost,
          }
        : null;
    return _Card(
      thumb: gone != null
          ? _Gone(icon: CupertinoIcons.play_fill, title: gone)
          : GestureDetector(
              onTap: onPlay,
              child: Stack(
                fit: StackFit.expand,
                children: [
                  if (poster case final p?) EvidenceImage(p) else ColoredBox(color: c.terminalBg),
                  Positioned(
                    left: 6,
                    bottom: 6,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                      decoration: BoxDecoration(
                        color: after ? c.btnOkBg : _onPage,
                        borderRadius: BorderRadius.circular(6),
                      ),
                      child: Text(
                        l.rvEvVideoTag(side, clock(x.durationMs)),
                        style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: Color(0xFFFFFFFF)),
                      ),
                    ),
                  ),
                  Positioned(
                    right: 6,
                    bottom: 6,
                    child: Container(
                      width: 24,
                      height: 24,
                      decoration: BoxDecoration(color: _onPage, shape: BoxShape.circle),
                      child: const Icon(CupertinoIcons.play_fill, size: 11, color: Color(0xFFFFFFFF)),
                    ),
                  ),
                ],
              ),
            ),
      tag: CcTag(side, tone: after ? CcTagTone.green : CcTagTone.orange),
      label: l.rvEvVideo,
      ring: after && !seen && gone == null,
      seen: gone == null ? seen : null,
      onMark: onMark,
    );
  }
}

/// What stands beside or in place of page screenshots (定稿图 `移动端-证据-没在页面上验过`): not shown on a page and why,
/// waiting for the retest in the test environment, or retested there.
class _VerifyCard extends StatelessWidget {
  const _VerifyCard({required this.r});
  final RoundRecord r;

  static bool shows(RoundRecord r) =>
      r.retest?.outcome == Outcome.pending ||
      r.retest?.outcome == Outcome.passed ||
      (!shownOnPage(r) && r.repos.isNotEmpty);

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = r.retest;
    final version = x?.version == null ? null : l.rvEvRetestVersion(x!.version!);
    Widget box({
      required Color bg,
      required Color edge,
      bool dashed = false,
      required IconData icon,
      required Color ink,
      required String title,
      required String sub,
    }) {
      final body = Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
        decoration: BoxDecoration(
          color: bg,
          borderRadius: BorderRadius.circular(10),
          border: dashed ? null : Border.all(color: edge, width: edge == c.hair ? 1 : 1.5),
        ),
        alignment: Alignment.center,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 18, color: ink),
            const SizedBox(height: 3),
            Text(
              title,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: edge == c.hair ? c.text : ink),
            ),
            if (sub.isNotEmpty) ...[
              const SizedBox(height: 3),
              Text(
                sub,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 11, color: c.text2, height: 1.3),
              ),
            ],
          ],
        ),
      );
      return dashed ? CustomPaint(foregroundPainter: DashedEdge(edge, 10, width: 1.5), child: body) : body;
    }

    if (x?.outcome == Outcome.pending) {
      return _Card(
        thumb: box(
          bg: tint(c.blue, .06),
          edge: tint(c.blue, .5),
          dashed: true,
          icon: CupertinoIcons.desktopcomputer,
          ink: c.inkBlue,
          title: l.mEvSent,
          sub: version ?? '',
        ),
        tag: CcTag(x!.mine ? l.rvEvRetestTagMine : l.rvEvRetestTag, tone: CcTagTone.blue),
        label: x.mine
            ? l.rvEvRetestNotifiedMine(shortTime(x.sentAt, l, DateTime.now()))
            : l.rvEvRetestNotified(shortTime(x.sentAt, l, DateTime.now()), x.tester),
      );
    }
    if (x?.outcome == Outcome.passed) {
      return _Card(
        thumb: box(
          bg: tint(c.green, .07),
          edge: tint(c.green, .55),
          icon: CupertinoIcons.checkmark_alt,
          ink: c.inkGreen,
          title: l.rvEvRetestPassed,
          sub: '${x!.tester} · ${_dayTime(x.decidedAt ?? x.sentAt)}',
        ),
        tag: CcTag(l.rvEvRetestTagPassed, tone: CcTagTone.green),
        label: version ?? l.rvEvRetestByHand,
      );
    }
    final pageable = r.browserRepos.any((n) => r.repos.any((x) => x.repo == n));
    final noPage = r.noPage;
    final tested = noPage == null || provenByTests(r);
    final title = tested ? l.rvEvTestedTitle : l.rvEvTestedNone;
    final rejected = x?.outcome == Outcome.rejected;
    return _Card(
      thumb: box(
        bg: c.well,
        edge: c.hair,
        icon: tested ? CupertinoIcons.checkmark_alt : CupertinoIcons.desktopcomputer,
        ink: tested ? c.inkGreen : c.text3,
        title: title,
        sub: noPage == null
            ? (pageable ? l.mEvTestedRound : l.rvEvTestedNoPage)
            : !tested && noPage.code == NoPageCode.aiSkipped
            ? noPage.note ??
                  '' // the title says the rest
            : noPageText(l, noPage),
      ),
      tag: rejected
          ? CcTag(l.rvEvRetestTagRejected, tone: CcTagTone.red)
          : r.retestPlanned
          ? CcTag(l.rvEvTagLater, tone: CcTagTone.blue)
          : tested
          ? CcTag(l.mEvTestedTag, tone: CcTagTone.green)
          : CcTag(noPage.code == NoPageCode.aiSkipped ? l.rvEvVerdictUntested : l.rvEvVerdictUnproven),
      label: rejected ? (x!.comment ?? '') : (r.retestPlanned ? l.mEvLaterLabel : title),
    );
  }
}

/// 12-09 15:42
String _dayTime(String iso) {
  final d = DateTime.parse(iso).toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.month)}-${two(d.day)} ${two(d.hour)}:${two(d.minute)}';
}

/// The line under the evidence cards: open the test environment to retest, or send the round back for a page check.
class _Act extends StatelessWidget {
  const _Act.retest({required String this.url}) : onTap = null;
  const _Act.ask({required VoidCallback this.onTap}) : url = null;
  final String? url;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: CcGlass(
        radius: 14,
        child: Container(
          constraints: const BoxConstraints(minHeight: CcSize.mRowH),
          padding: const EdgeInsets.fromLTRB(14, 4, 8, 4),
          child: Row(
            children: url == null
                ? [
                    Expanded(
                      child: Text(l.mEvAskPage, style: TextStyle(fontSize: 13, color: c.text2)),
                    ),
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: onTap,
                      child: Container(
                        constraints: const BoxConstraints(minHeight: 44),
                        alignment: Alignment.center,
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        child: Text(
                          l.mEvAskGo,
                          style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkBlue),
                        ),
                      ),
                    ),
                  ]
                : [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            l.rvEvRetestSteps,
                            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text),
                          ),
                          Text(l.mEvRetestWhere, style: TextStyle(fontSize: 11, color: c.text3, height: 1.4)),
                        ],
                      ),
                    ),
                    const SizedBox(width: 10),
                    GestureDetector(
                      behavior: HitTestBehavior.opaque,
                      onTap: () => launchUrl(Uri.parse(url!), mode: LaunchMode.externalApplication),
                      child: Container(
                        height: 44,
                        alignment: Alignment.center,
                        child: Container(
                          height: 36,
                          padding: const EdgeInsets.symmetric(horizontal: 14),
                          decoration: BoxDecoration(color: c.btnPriBg, borderRadius: BorderRadius.circular(11)),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Text(
                                l.rvEvRetestOpen,
                                style: const TextStyle(
                                  fontSize: 13,
                                  fontWeight: FontWeight.w600,
                                  color: Color(0xFFFFFFFF),
                                ),
                              ),
                              const SizedBox(width: 5),
                              const Icon(CupertinoIcons.arrow_up_right_square, size: 13, color: Color(0xFFFFFFFF)),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
          ),
        ),
      ),
    );
  }
}

/// `.ir` of 验证记录: the verdict's mark, the plan (and what really happened when it did not hold), the evidence.
class _VerifyLine extends StatelessWidget {
  const _VerifyLine({required this.row, required this.onEvidence, required this.shotLost});
  final VerifyRow row;
  final VoidCallback? onEvidence;
  final bool shotLost;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final x = row;
    final (bg, fg, mark) = switch (x.verdict) {
      Verdict.pass => (c.btnOkBg, const Color(0xFFFFFFFF), '✓'),
      Verdict.fail => (c.btnDangerBg, const Color(0xFFFFFFFF), '!'),
      Verdict.untested => (tint(c.orange, .18), c.inkOrange, '!'),
      Verdict.unproven => (c.fill, c.text2, '–'),
      Verdict.later || Verdict.waiting => (c.btnPriBg, const Color(0xFFFFFFFF), ''),
    };
    // the retest row always says what happened there (who passed it, or with what)
    final retest = x.key == 'retest';
    final timed = x.verdict == Verdict.later || x.verdict == Verdict.waiting;
    final link = switch (x.evidence) {
      LogEvidence() => l.rvEvSeeLog,
      ReleaseEvidence() => l.rvEvSeeRelease,
      null when x.verdict == Verdict.later => l.rvEvVerdictLater,
      null when x.verdict == Verdict.unproven => l.rvEvVerdictUnproven,
      VideoEvidence(:final from, :final to) => l.rvEvSeeVideo(clock(from), clock(to < from + 1000 ? from + 1000 : to)),
      ImageEvidence(:final label) => shotLost ? l.rvEvShotLost : l.rvEvSeeShot(label),
      null => null,
    };
    return Container(
      constraints: const BoxConstraints(minHeight: CcSize.mRowH),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      child: Row(
        children: [
          Container(
            width: 18,
            height: 18,
            alignment: Alignment.center,
            decoration: BoxDecoration(color: bg, shape: BoxShape.circle),
            child: timed
                ? Icon(CupertinoIcons.clock, size: 12, color: fg)
                : Text(
                    mark,
                    style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: fg, height: 1),
                  ),
          ),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  x.plan,
                  style: TextStyle(
                    fontSize: 13.5,
                    color: x.verdict == Verdict.fail
                        ? c.inkRed
                        : x.verdict == Verdict.untested
                        ? c.inkOrange
                        : c.text,
                    fontWeight: x.verdict == Verdict.pass && !retest ? FontWeight.w400 : FontWeight.w600,
                  ),
                ),
                if (x.verdict != Verdict.pass || retest) ...[
                  const SizedBox(height: 2),
                  Text(x.actual, style: TextStyle(fontSize: 12, color: c.text3, height: 1.4)),
                ],
              ],
            ),
          ),
          if (link != null) ...[
            const SizedBox(width: 8),
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: onEvidence,
              child: Text(link, style: TextStyle(fontSize: 13, color: onEvidence == null ? c.text3 : c.inkBlue)),
            ),
          ],
        ],
      ),
    );
  }
}

/// 日志: the round's steps, and the picked one's attempts.
class LogTab extends ConsumerWidget {
  const LogTab({super.key, required this.id});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final d = ref.watch(ticketProvider(id)).requireValue;
    final round = d.rounds.lastOrNull;
    return _withRound(
      ref,
      context,
      round == null ? null : (id: id, no: round.roundNo),
      none: l.rvLogNone,
      noneHint: l.rvLogNoneHint,
      child: (v) => _Log(id: id, d: d, record: v.record),
    );
  }
}

class _Log extends StatefulWidget {
  const _Log({required this.id, required this.d, required this.record});
  final String id;
  final TicketDetail d;
  final RoundRecord record;

  @override
  State<_Log> createState() => _LogState();
}

class _LogState extends State<_Log> {
  String? _picked;
  var _open = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final steps = widget.record.steps;
    final step = steps.where((s) => s.key == (_picked ?? openingStep(steps))).firstOrNull;
    if (step == null) return Nothing(title: l.rvLogNone, hint: l.rvLogNoneHint);
    // the steps that ended well before the first that did not, in one line (定稿图: 「收单 · 复现 · 定位 · 改代码」)
    var done = 0;
    while (done < steps.length && logTone(steps[done].status) == LogTone.ok) {
      done++;
    }
    final fold = !_open && done > 1 && done < steps.length;
    final lines = <Widget>[];
    void add(Widget w) => lines.add(w);
    if (fold) {
      final first = steps.first.attempts.firstOrNull?.startedAt;
      final last = steps[done - 1].attempts.lastOrNull?.finishedAt;
      add(
        _StepLine(
          tone: LogTone.ok,
          mark: '',
          title: [for (final s in steps.take(done)) stepTitle(l, s.key, s.title)].join(' · '),
          sub: first != null && last != null ? '${_hm(first)} – ${_hm(last)}' : '',
          on: steps.take(done).contains(step),
          rail: true,
          onTap: () => setState(() => _open = true),
        ),
      );
    }
    for (final (i, s) in steps.indexed) {
      if (fold && i < done) continue;
      final tone = logTone(s.status);
      final last = s.attempts.lastOrNull;
      final kept = last == null ? null : inheritedRound(last);
      final bad = last != null && tone == LogTone.err ? last : null;
      add(
        _StepLine(
          tone: tone,
          mark: '${i + 1}',
          title: stepTitle(l, s.key, s.title),
          sub: kept != null
              ? l.rvLogKept(kept)
              : s.status == 'skipped'
              ? l.rvLogSkipped
              : bad != null
              ? l.rvLogAttempt(bad.startedAt == null ? '' : shortTimeOf(bad.startedAt!, l), bad.attemptNo)
              : tone == LogTone.run
              ? l.rvLogRunning
              : tone == LogTone.ok && last?.finishedAt != null
              ? shortTimeOf(last!.finishedAt!, l)
              : s.status == 'cancelled'
              ? l.rvLogCancelled
              : l.rvLogWaiting,
          on: s.key == step.key,
          rail: i < steps.length - 1,
          onTap: () => setState(() => _picked = s.key),
        ),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        const SizedBox(height: 12),
        Container(
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.mGroupR),
            border: Border.all(color: c.stroke),
          ),
          child: Column(children: lines),
        ),
        _StepDetail(key: ValueKey(step.key), id: widget.id, d: widget.d, round: widget.record.roundNo, step: step),
      ],
    );
  }
}

String _hm(String iso) {
  final t = DateTime.parse(iso).toLocal();
  return '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
}

String _hms(String iso) {
  final t = DateTime.parse(iso).toLocal();
  return '${_hm(iso)}:${t.second.toString().padLeft(2, '0')}';
}

/// `.vs`: a step with its dot and the line down to the next one.
/// A step's round mark: a check, a red 「!」, a spinner while it runs, or its number while it waits (日志 and 发布).
class StepDot extends StatelessWidget {
  const StepDot({super.key, required this.tone, required this.mark});
  final LogTone tone;
  final String mark;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    const white = Color(0xFFFFFFFF);
    final (bg, halo) = switch (tone) {
      LogTone.ok => (c.btnOkBg, null),
      LogTone.err => (c.btnDangerBg, tint(c.red, .2)),
      LogTone.run => (c.btnRunBg, tint(c.teal, .22)),
      LogTone.wait => (c.fill, null),
    };
    return Container(
      width: 22,
      height: 22,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: bg,
        shape: BoxShape.circle,
        boxShadow: halo == null ? null : [BoxShadow(color: halo, spreadRadius: 4)],
      ),
      child: switch (tone) {
        LogTone.ok => const Icon(CupertinoIcons.checkmark_alt, size: 13, color: white),
        LogTone.err => const Text(
          '!',
          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: white),
        ),
        LogTone.run => const CupertinoActivityIndicator(radius: 6, color: white),
        LogTone.wait => Text(
          mark,
          style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, color: c.text3),
        ),
      },
    );
  }
}

class _StepLine extends StatelessWidget {
  const _StepLine({
    required this.tone,
    required this.mark,
    required this.title,
    required this.sub,
    required this.on,
    required this.rail,
    required this.onTap,
  });
  final LogTone tone;
  final String mark;
  final String title;
  final String sub;
  final bool on;
  final bool rail;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: IntrinsicHeight(
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            SizedBox(
              width: 22,
              child: Column(
                children: [
                  StepDot(tone: tone, mark: mark),
                  if (rail)
                    Expanded(
                      child: Container(
                        width: 2,
                        constraints: const BoxConstraints(minHeight: 10),
                        margin: const EdgeInsets.symmetric(vertical: 3),
                        color: tone == LogTone.ok ? c.green : c.hair,
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Padding(
                padding: EdgeInsets.only(bottom: rail ? 12 : 0),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: on ? FontWeight.w700 : FontWeight.w600,
                        color: tone == LogTone.err ? c.inkRed : c.text,
                      ),
                    ),
                    if (sub.isNotEmpty) Text(sub, style: TextStyle(fontSize: 12, color: c.text3)),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// The picked step: its attempt's key log lines in the dark block, copy, the whole log, the screenshots taken
/// when it failed, the attempts before.
class _StepDetail extends ConsumerStatefulWidget {
  const _StepDetail({super.key, required this.id, required this.d, required this.round, required this.step});
  final String id;
  final TicketDetail d;
  final int round;
  final RoundLogStep step;

  @override
  ConsumerState<_StepDetail> createState() => _StepDetailState();
}

class _StepDetailState extends ConsumerState<_StepDetail> {
  int? _no;
  var _all = false;
  var _shots = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final step = widget.step;
    final list = step.attempts;
    final a = list.where((x) => x.attemptNo == _no).firstOrNull ?? list.lastOrNull;
    if (a == null) {
      return Padding(
        padding: const EdgeInsets.only(top: 12),
        child: _NoteCard(step.status == 'skipped' ? l.rvLogSkipped : l.rvLogNotStarted),
      );
    }
    final got = a.logId == null ? null : ref.watch(stepLogProvider(a.logId!));
    final log = got?.value;
    final failed = logTone(a.status) == LogTone.err;
    final exit = log?.sections.where((s) => s.ok == false).firstOrNull?.exitCode;
    final rows = log == null ? const <LogRow>[] : logRows(log.sections);
    final omitted = log?.sections.fold<int>(0, (n, s) => n + s.omitted) ?? 0;
    final kept = inheritedRound(a);
    final shown = log == null
        ? const <({StepLogSection section, List<StepLogLine> lines, int hidden})>[]
        : keyLines(log.sections);
    final took = a.startedAt == null || a.finishedAt == null
        ? null
        : () {
            final s = DateTime.parse(a.finishedAt!).difference(DateTime.parse(a.startedAt!)).inSeconds;
            return '${(s ~/ 60).toString().padLeft(2, '0')}:${(s % 60).toString().padLeft(2, '0')}';
          }();
    final mono = TextStyle(fontFamily: 'Menlo', fontSize: 11, height: 18 / 11, color: c.terminalText);
    final dim = mono.copyWith(color: tint(c.terminalText, .55));
    String attemptName(RoundLogAttempt x) {
      final at = x.startedAt == null ? '' : shortTimeOf(x.startedAt!, l);
      return x.autoRetry
          ? l.rvLogAttemptAuto(at, x.attemptNo)
          : x.returned
          ? l.rvLogAttemptReturned(at, x.attemptNo)
          : l.rvLogAttempt(at, x.attemptNo);
    }

    void copy() {
      final parts = [
        for (final x in shown)
          '[${sectionName(x.section.kind, l)}${x.section.repo != null ? ' ${x.section.repo}' : ''}]\n${x.lines.map((y) => y.text).join('\n')}',
        if (a.output != null) a.output!,
        if (a.error != null) reasonText(a.error!, l),
      ];
      Clipboard.setData(ClipboardData(text: parts.join('\n\n')));
    }

    final block = <Widget>[
      if (got != null && got.isLoading) Text(l.rvLoading, style: dim),
      if (got != null && got.hasError) Text(l.rvLogReadFailed, style: mono.copyWith(color: c.orange)),
      if (got == null && a.output != null)
        Text(a.output!, style: mono)
      else if (got == null)
        Text(a.status == 'running' ? l.rvLogWhileRunning : l.rvLogNoLog, style: dim),
      for (final x in shown) ...[
        Text(
          '# ${sectionName(x.section.kind, l)}${x.section.repo != null ? ' · ${x.section.repo}' : ''}'
          '${x.section.exitCode != null ? ' · ${l.rvLogExit(x.section.exitCode!)}' : ''}',
          style: dim,
        ),
        for (final y in x.lines)
          Text.rich(
            TextSpan(
              children: [
                if (y.at != null) TextSpan(text: '[${_hms(y.at!)}] ', style: dim),
                TextSpan(
                  text: y.text.isEmpty ? ' ' : y.text,
                  style: y.level == StepLogLineLevel.error
                      ? mono.copyWith(color: c.red)
                      : y.level == StepLogLineLevel.warn
                      ? mono.copyWith(color: c.orange)
                      : mono,
                ),
              ],
            ),
          ),
        if (x.hidden > 0) Text(l.rvLogHidden(x.hidden), style: dim),
      ],
      if (a.error != null)
        Text.rich(
          TextSpan(
            children: [
              TextSpan(
                text: reasonText(a.error!, l),
                style: mono.copyWith(color: failed ? c.red : c.orange),
              ),
              if (took != null) TextSpan(text: ' ${l.rvLogAfter(took)}', style: dim),
            ],
          ),
        ),
    ];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(2, 12, 2, 6),
          child: Row(
            children: [
              Flexible(
                child: Text(
                  failed ? l.mLogErrorTitle : stepTitle(l, step.key, step.title),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: failed ? c.inkRed : c.text),
                ),
              ),
              if (exit != null && failed) ...[const SizedBox(width: 6), CcTag(l.rvLogExit(exit), tone: CcTagTone.red)],
              const Spacer(),
              if (kept == null) ...[
                CcChip(
                  label: l.rvLogCopy,
                  icon: CupertinoIcons.doc_on_doc,
                  onTap: shown.isEmpty && a.error == null && a.output == null ? null : copy,
                ),
                if (rows.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  CcChip(
                    label: l.mLogContext,
                    icon: CupertinoIcons.chevron_left_slash_chevron_right,
                    on: _all,
                    onTap: () => setState(() => _all = !_all),
                  ),
                ],
              ],
            ],
          ),
        ),
        if (list.length > 1)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                for (final x in list.reversed)
                  CcChip(
                    label: attemptName(x),
                    on: x.attemptNo == a.attemptNo,
                    onTap: () => setState(() {
                      _no = x.attemptNo;
                      _all = false;
                      _shots = false;
                    }),
                  ),
              ],
            ),
          ),
        if (a.skipReason == 'human_takeover')
          Padding(padding: const EdgeInsets.only(bottom: 8), child: _NoteCard(l.rvLogSkippedHuman)),
        if (kept != null)
          _NoteCard(l.rvLogKeptNote(kept))
        else ...[
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: c.terminalBg,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: tint(c.terminalText, .08)),
            ),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: block),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(2, 8, 2, 0),
            child: Row(
              children: [
                if (a.images.isNotEmpty) ...[
                  CcChip(
                    label: failed ? l.rvLogShotsFailed(a.images.length) : l.rvLogShots(a.images.length),
                    icon: CupertinoIcons.photo,
                    on: _shots,
                    onTap: () => setState(() => _shots = !_shots),
                  ),
                  const SizedBox(width: 8),
                ],
                if (took != null) Text(l.rvLogTook(took), style: TextStyle(fontSize: 11, color: c.text3)),
                const Spacer(),
                Flexible(
                  child: Text(
                    l.rvLogMasked,
                    textAlign: TextAlign.right,
                    style: TextStyle(fontSize: 11, color: c.text3),
                  ),
                ),
              ],
            ),
          ),
          if (_shots)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final x in a.images)
                    SizedBox(
                      width: 110,
                      height: 72,
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(10),
                        child: x.purged || x.evidenceId == null
                            ? _Gone(icon: CupertinoIcons.photo, title: l.rvEvGonePurged)
                            : GestureDetector(
                                onTap: () => Navigator.of(context).push(
                                  CupertinoPageRoute<void>(
                                    fullscreenDialog: true,
                                    builder: (_) => Lightbox(
                                      evidenceId: x.evidenceId!,
                                      name: x.name,
                                      failed: failed,
                                      source: l.mPvShotFrom(
                                        a.attemptNo,
                                        widget.round,
                                        stepTitle(l, step.key, step.title),
                                      ),
                                      at: x.capturedAt,
                                      retry: failed && canRetry(widget.d)
                                          ? () => showRetrySheet(context, widget.id)
                                          : null,
                                    ),
                                  ),
                                ),
                                child: EvidenceImage(x.evidenceId!),
                              ),
                      ),
                    ),
                ],
              ),
            ),
          if (_all)
            Container(
              margin: const EdgeInsets.only(top: 10),
              padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
              decoration: BoxDecoration(
                color: c.glass2,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: c.stroke),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          l.rvLogContext(a.attemptNo),
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                        ),
                      ),
                      Text(
                        [l.rvLogLines(rows.length), if (omitted > 0) l.rvLogOmitted(omitted)].join(' · '),
                        style: TextStyle(fontSize: 11, color: c.text3),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  SizedBox(
                    height: 360,
                    child: ListView.builder(
                      itemCount: rows.length,
                      itemBuilder: (context, i) {
                        final x = rows[i];
                        final t = TextStyle(
                          fontFamily: 'Menlo',
                          fontSize: 10.5,
                          height: 17 / 10.5,
                          color: x.line.level == StepLogLineLevel.error
                              ? c.inkRed
                              : x.line.level == StepLogLineLevel.warn
                              ? c.inkOrange
                              : c.text2,
                        );
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (x.first)
                              Padding(
                                padding: const EdgeInsets.only(top: 4, bottom: 2),
                                child: Text(
                                  sectionName(x.section, l),
                                  style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: c.text3),
                                ),
                              ),
                            Text.rich(
                              TextSpan(
                                children: [
                                  TextSpan(
                                    text: '${x.no}  ',
                                    style: t.copyWith(color: c.text3),
                                  ),
                                  if (x.line.at != null)
                                    TextSpan(
                                      text: '${_hms(x.line.at!)}  ',
                                      style: t.copyWith(color: c.text3),
                                    ),
                                  TextSpan(text: x.line.text, style: t),
                                ],
                              ),
                            ),
                          ],
                        );
                      },
                    ),
                  ),
                ],
              ),
            ),
        ],
        for (final x in list.where((x) => x != a).toList().reversed)
          Container(
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
            decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      attemptName(x),
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                    ),
                    const SizedBox(width: 6),
                    CcTag(
                      attemptStatus(l, x),
                      tone: logTone(x.status) == LogTone.ok ? CcTagTone.green : CcTagTone.orange,
                    ),
                    const Spacer(),
                    Text(l.rvLogKeep, style: TextStyle(fontSize: 11, color: c.text3)),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  x.error == null ? l.rvLogNoError : reasonText(x.error!, l).split('\n').take(3).join(' '),
                  style: TextStyle(fontSize: 12, color: c.text2, height: 1.45),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _NoteCard extends StatelessWidget {
  const _NoteCard(this.text);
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

/// Nothing to show yet, and when it will be there.
class Nothing extends StatelessWidget {
  const Nothing({super.key, required this.title, required this.hint});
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

/// 人工接手 and 补充后让 Bot 重试 at the bottom of 日志 while the round stopped (定稿图 screen 2).
class RetryDock extends StatelessWidget {
  const RetryDock({super.key, required this.id, required this.onTakeover});
  final String id;
  final VoidCallback onTakeover;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcDock(
      child: Row(
        children: [
          Expanded(
            flex: 2,
            child: GestureDetector(
              onTap: onTakeover,
              child: Container(
                height: CcSize.mBtnH,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
                child: Text(
                  l.rvLogTakeover,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                ),
              ),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            flex: 3,
            child: CcPrimaryButton(
              icon: CupertinoIcons.arrow_clockwise,
              label: l.mLogRetry,
              onPressed: () => showRetrySheet(context, id),
            ),
          ),
        ],
      ),
    );
  }
}

/// 需要你: what the Bot was missing, and a retry of the step that stopped.
Future<void> showRetrySheet(BuildContext context, String id) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _RetrySheet(id: id),
);

class _RetrySheet extends ConsumerStatefulWidget {
  const _RetrySheet({required this.id});
  final String id;

  @override
  ConsumerState<_RetrySheet> createState() => _RetrySheetState();
}

class _RetrySheetState extends ConsumerState<_RetrySheet> {
  final _text = TextEditingController();
  var _busy = false;
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _go({bool done = false}) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ticketProvider(widget.id).notifier).retry(_text.text.trim(), done: done);
      final d = ref.read(ticketProvider(widget.id)).value;
      if (d != null && d.rounds.isNotEmpty) ref.invalidate(roundProvider((id: widget.id, no: d.rounds.last.roundNo)));
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (f) {
      if (mounted) setState(() => _error = f.offline ? L.of(context).mLoginServerDown : f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final unsure = pluginUnsure(ref.watch(ticketProvider(widget.id).select((t) => t.value?.rounds.lastOrNull?.reason)));
    return CcSheet(
      children: [
        Text(
          l.rvLogNeedTitle,
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: c.text),
        ),
        const SizedBox(height: 12),
        CupertinoTextField(
          controller: _text,
          autofocus: true,
          minLines: 3,
          maxLines: 6,
          maxLength: 2000,
          placeholder: l.rvLogNeedPlaceholder,
          padding: const EdgeInsets.all(14),
          style: TextStyle(fontSize: 16, color: c.text, height: 1.5),
          placeholderStyle: TextStyle(fontSize: 16, color: c.text3, height: 1.5),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.rXl),
            border: Border.all(color: c.focusRing, width: 1.5),
          ),
        ),
        const SizedBox(height: 16),
        CcPrimaryButton(icon: CupertinoIcons.arrow_clockwise, label: l.rvLogRetry, busy: _busy, onPressed: _go),
        if (unsure)
          CupertinoButton(
            onPressed: _busy ? null : () => _go(done: true),
            child: Text(l.rvLogAlreadyDone, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600)),
          ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
        Text(
          unsure ? l.rvLogAlreadyDoneSub : l.rvLogRetryHint,
          style: TextStyle(fontSize: 12, color: c.text3, height: 1.5),
        ),
      ],
    );
  }
}
