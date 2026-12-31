// Releases on the phone (M3d-2, M3d-4; 定稿图 `移动端-发布` screens 1–3, `移动端-大包与紧急回滚` screen 1,
// `移动端-证据报错发布` screen 3): the Dock「发布」list, one release (the same content as a ticket's 发布 tab, with
// the ticket it belongs to on top), a bundle's units, and the dock with what the caller may do. The view model is
// lib/core/release.dart; a rollback past this ticket's release links to the rollback plugin's page when one is on.
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/evidence.dart' show LogTone;
import '../core/plugins.dart';
import '../core/release.dart';
import '../core/release_account.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'account_sheet.dart';
import 'always.dart';
import '../tabs/code/change_page.dart';
import '../tabs/common/evidence_parts.dart' show StepDot;
import 'round_reopen.dart';
import 'review_dock.dart' show TintButton, showFailure, showTicketMenu;
import 'shell_page.dart' show shellTabProvider;

const _white = Color(0xFFFFFFFF);
const _mono = 'Menlo';

/// 「看回滚详情 ›」: back to the tab bar, the rollback page in the extension slot, opened on this rollback.
void openRollback(BuildContext context, WidgetRef ref, String id) {
  final page = ref.read(rollbackPageProvider);
  if (page == null) return;
  ref.read(pluginTabProvider.notifier).choose(page.key, focus: id);
  ref.read(shellTabProvider.notifier).select(CcTab.plugin);
  Navigator.of(context).popUntil((r) => r.isFirst);
}

(Color, Color) _tagColors(CcColors c, TagTone t) => switch (t) {
  TagTone.blue => (c.inkBlue, tint(c.blue, .13)),
  TagTone.green => (c.inkGreen, tint(c.green, .14)),
  TagTone.orange => (c.inkOrange, tint(c.orange, .14)),
  TagTone.red => (c.inkRed, tint(c.red, .14)),
  TagTone.teal => (c.inkTeal, tint(c.teal, .14)),
  TagTone.gray => (c.text2, c.fill),
};

/// `.tag` in a release's colours (teal included, which the plain tags do not have).
class RelTag extends StatelessWidget {
  const RelTag(this.tag, {super.key, this.big = false});
  final Tagged tag;
  final bool big;

  @override
  Widget build(BuildContext context) {
    final (ink, bg) = _tagColors(context.cc, tag.tone);
    return Container(
      height: big ? 26 : 20,
      padding: EdgeInsets.symmetric(horizontal: big ? 9 : 7),
      decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(big ? 8 : CcSize.rXs)),
      child: Center(
        widthFactor: 1,
        child: Text(
          tag.text,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontSize: big ? 13 : 11, fontWeight: FontWeight.w600, color: ink, height: 1),
        ),
      ),
    );
  }
}

LogTone _logTone(StepTone t) => switch (t) {
  StepTone.ok => LogTone.ok,
  StepTone.err => LogTone.err,
  StepTone.run => LogTone.run,
  _ => LogTone.wait,
};

// —— the Dock list ——

/// 还没有发布 (定稿图 `移动端-空状态` screen 2; release-list.tsx `ReleaseEmpty`): the way a release goes, and which
/// project's release settings are still to fill in on the computer.
class _NoReleases extends ConsumerWidget {
  const _NoReleases();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final todo = ref.watch(releaseTodoProvider).value;
    return Padding(
      padding: const EdgeInsets.only(top: 34),
      child: Column(
        children: [
          Container(
            width: 60,
            height: 60,
            decoration: BoxDecoration(color: c.blue, borderRadius: BorderRadius.circular(18)),
            child: const Icon(CupertinoIcons.rocket, size: 28, color: _white),
          ),
          const SizedBox(height: 14),
          Text(
            l.relEmptyTitle,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w800, color: c.text),
          ),
          const SizedBox(height: 6),
          Text(
            l.relEmptySub,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, height: 1.6, color: c.text2),
          ),
          const SizedBox(height: 16),
          Wrap(
            alignment: WrapAlignment.center,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 5,
            runSpacing: 8,
            children: [
              for (final (i, t) in [l.relEmptyApproved, l.relEmptyTest, l.relEmptyRetest, l.relEmptyProd].indexed) ...[
                if (i > 0) Text('→', style: TextStyle(fontSize: 12, color: c.text3)),
                Container(
                  height: 26,
                  padding: const EdgeInsets.symmetric(horizontal: 9),
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(999)),
                  child: Center(
                    widthFactor: 1,
                    child: Text(
                      t,
                      style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.text2),
                    ),
                  ),
                ),
              ],
            ],
          ),
          if (todo != null) ...[
            const SizedBox(height: 12),
            CcNotice(icon: CupertinoIcons.exclamationmark_triangle, title: l.mRelTodo(todo), sub: l.mRelTodoSub),
          ],
        ],
      ),
    );
  }
}

/// Dock「发布」: every ticket's releases in one list, in progress, waiting for you, finished.
class ReleasesPage extends ConsumerWidget {
  const ReleasesPage({super.key, required this.onTicket, required this.onUnbuilt});
  final void Function(String id) onTicket;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(releasesProvider);
    final list = async.value;
    final groups = list == null
        ? const <(ReleaseRowGroup, List<ReleaseRowVM>)>[]
        : groupReleases(list, l, DateTime.now());
    return CustomScrollView(
      physics: const BouncingScrollPhysics(parent: AlwaysScrollableScrollPhysics()),
      slivers: [
        CupertinoSliverRefreshControl(onRefresh: ref.read(releasesProvider.notifier).reload),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(18, 12, 18, 0),
          sliver: SliverList.list(
            children: [
              Text(
                l.relListTitle,
                style: TextStyle(fontSize: 34, fontWeight: FontWeight.w800, color: c.text, height: 1.15),
              ),
              const SizedBox(height: 8),
              if (list == null && !async.hasError)
                const Padding(padding: EdgeInsets.only(top: 40), child: CupertinoActivityIndicator())
              else if (list == null)
                Padding(
                  padding: const EdgeInsets.only(top: 40),
                  child: Column(
                    children: [
                      Text(l.mHomeLoadFailed, style: TextStyle(fontSize: 15, color: c.text2)),
                      CupertinoButton(onPressed: ref.read(releasesProvider.notifier).reload, child: Text(l.mHomeRetry)),
                    ],
                  ),
                )
              else if (groups.isEmpty)
                const _NoReleases(),
              for (final (g, rows) in groups) ...[
                Padding(
                  padding: const EdgeInsets.fromLTRB(6, 14, 4, 8),
                  child: Row(
                    children: [
                      Text(
                        releaseGroupTitle(l, g),
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text2),
                      ),
                      const SizedBox(width: 8),
                      CcCount(rows.length),
                    ],
                  ),
                ),
                CcGlass(
                  raised: true,
                  padding: const EdgeInsets.all(4),
                  child: Column(
                    children: [
                      for (final (i, r) in rows.indexed) ...[
                        if (i > 0)
                          Container(height: 1, margin: const EdgeInsets.symmetric(horizontal: 12), color: c.hair),
                        _ReleaseTile(
                          r,
                          onTap: () => Navigator.of(context).push(
                            CupertinoPageRoute<void>(
                              builder: (_) => ReleasePage(
                                ticketId: r.row.ticketId,
                                stage: r.row.stage,
                                onTicket: onTicket,
                                onUnbuilt: onUnbuilt,
                              ),
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ],
              // room for the floating tab bar
              const SizedBox(height: 120),
            ],
          ),
        ),
      ],
    );
  }
}

class _ReleaseTile extends StatelessWidget {
  const _ReleaseTile(this.r, {required this.onTap});
  final ReleaseRowVM r;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final (dot, _) = _tagColors(c, r.tone);
    final noteInk = r.noteTone == null ? c.text2 : _tagColors(c, r.noteTone!).$1;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            CcAvatar(name: r.person, dot: r.tone == TagTone.gray ? c.text3 : dot),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          r.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 16.5, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      if (r.time != null) ...[
                        const SizedBox(width: 8),
                        Text(r.time!, style: TextStyle(fontSize: 13, color: c.text3)),
                      ],
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text(
                    r.note,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, color: noteInk),
                  ),
                  if (r.progress != null) ...[
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(2),
                      child: SizedBox(
                        height: 4,
                        child: Stack(
                          children: [
                            Container(color: c.fill),
                            FractionallySizedBox(
                              widthFactor: r.progress!.clamp(0, 1),
                              child: Container(color: c.teal),
                            ),
                          ],
                        ),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// —— one release ——

/// The view model of a ticket's release, once both reads are in.
ReleaseVM? watchReleaseVM(WidgetRef ref, String ticketId, L l, ReleaseStage? stage) {
  final d = ref.watch(deliveryProvider(ticketId)).value;
  final t = ref.watch(ticketProvider(ticketId)).value;
  final me = ref.watch(authProvider.select((a) => a.me?.id)) ?? '';
  if (d == null || t == null) return null;
  return releaseVM(d, ticket: t, me: me, l: l, stage: stage);
}

/// Dock「发布」→ one release: the ticket it belongs to on top, then the same content as the ticket's 发布 tab.
class ReleasePage extends ConsumerWidget {
  const ReleasePage({
    super.key,
    required this.ticketId,
    required this.stage,
    required this.onTicket,
    required this.onUnbuilt,
  });
  final String ticketId;
  final ReleaseStage stage;
  final void Function(String id) onTicket;
  final VoidCallback onUnbuilt;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final t = ref.watch(ticketProvider(ticketId)).value;
    final failed = ref.watch(deliveryProvider(ticketId)).hasError || ref.watch(ticketProvider(ticketId)).hasError;
    final vm = watchReleaseVM(ref, ticketId, l, stage);
    final dock = vm == null ? null : ReleaseDock(id: ticketId, vm: vm, reopen: t?.reopen);
    final running = vm != null && vm.pill.tone == TagTone.teal;
    final meta = vm == null
        ? ''
        : running
        ? l.mRelMetaRunning(vm.round)
        : vm.passed != null && vm.stage == ReleaseStage.production
        ? l.mRelMetaPassed(vm.passed!.at, vm.round, vm.passed!.who)
        : l.mRelMetaRound(vm.round);
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(
                back: l.relListTitle,
                title: t?.no ?? '',
                trailing: t == null
                    ? null
                    : CcNavButton(icon: CupertinoIcons.ellipsis, onTap: () => showTicketMenu(context, ref, ticketId)),
              ),
              Expanded(
                child: vm == null || t == null
                    ? Center(
                        child: failed
                            ? CupertinoButton(
                                onPressed: () {
                                  ref.invalidate(deliveryProvider(ticketId));
                                  ref.invalidate(ticketProvider(ticketId));
                                },
                                child: Text(l.mHomeRetry),
                              )
                            : const CupertinoActivityIndicator(),
                      )
                    : CustomScrollView(
                        physics: const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics()),
                        slivers: [
                          CupertinoSliverRefreshControl(
                            onRefresh: () => ref.read(deliveryProvider(ticketId).notifier).reload(),
                          ),
                          SliverPadding(
                            padding: EdgeInsets.fromLTRB(16, 4, 16, dock!.room),
                            sliver: SliverList.list(
                              children: [
                                Row(
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  children: [
                                    Expanded(
                                      child: Column(
                                        crossAxisAlignment: CrossAxisAlignment.start,
                                        children: [
                                          Text(meta, style: TextStyle(fontSize: 14, color: c.text2)),
                                          const SizedBox(height: 2),
                                          Text(
                                            vm.trunk != null
                                                ? vm.trunk!.title
                                                : vm.stage == ReleaseStage.test
                                                ? l.relStepReleaseTest
                                                : l.relStepReleaseProd,
                                            style: TextStyle(
                                              fontSize: vm.trunk != null ? 24 : 30,
                                              fontWeight: FontWeight.w800,
                                              color: c.text,
                                              height: 1.2,
                                            ),
                                          ),
                                        ],
                                      ),
                                    ),
                                    Padding(
                                      padding: const EdgeInsets.only(bottom: 8),
                                      child: RelTag(vm.pill, big: true),
                                    ),
                                  ],
                                ),
                                const SizedBox(height: 12),
                                _TicketRow(t: t, onOpen: () => onTicket(ticketId)),
                                const SizedBox(height: 12),
                                ReleaseBody(
                                  id: ticketId,
                                  vm: vm,
                                  onUnbuilt: onUnbuilt,
                                  onChange: () => Navigator.of(context).push(
                                    CupertinoPageRoute<void>(
                                      builder: (_) => ChangePage(
                                        id: ticketId,
                                        back: l.relListTitle,
                                        onUnbuilt: onUnbuilt,
                                        // the change page closes itself after this
                                        onLog: () =>
                                            WidgetsBinding.instance.addPostFrameCallback((_) => onTicket(ticketId)),
                                      ),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
              ),
            ],
          ),
          if (dock != null && dock.has) Positioned(left: 0, right: 0, bottom: 0, child: dock),
        ],
      ),
    );
  }
}

/// The ticket a release belongs to, and 「进入工单 ›」.
class _TicketRow extends StatelessWidget {
  const _TicketRow({required this.t, required this.onOpen});
  final TicketDetail t;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final src = t.source?.connectorId;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onOpen,
      child: CcGlass(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        child: Row(
          children: [
            Container(
              width: 28,
              height: 28,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                gradient: LinearGradient(colors: [c.blue, c.btnPriBg]),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                (src == null || src.isEmpty ? t.no : src).characters.first.toUpperCase(),
                style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: _white),
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                t.title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
              ),
            ),
            const SizedBox(width: 8),
            Text(
              '${l.mRelOpenTicket} ›',
              style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.inkBlue),
            ),
          ],
        ),
      ),
    );
  }
}

/// A ticket's 发布 tab: the round and environment with where it stands, then the release.
class ReleaseTab extends ConsumerWidget {
  const ReleaseTab({super.key, required this.id, required this.onUnbuilt, required this.onChange});
  final String id;
  final VoidCallback onUnbuilt;
  final VoidCallback onChange;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final async = ref.watch(deliveryProvider(id));
    final vm = watchReleaseVM(ref, id, l, null);
    if (vm == null) {
      return Padding(
        padding: const EdgeInsets.only(top: 60),
        child: Center(
          child: async.hasError
              ? CupertinoButton(onPressed: () => ref.invalidate(deliveryProvider(id)), child: Text(l.mHomeRetry))
              : const CupertinoActivityIndicator(),
        ),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 12, 0, 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      vm.title,
                      style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                    ),
                  ),
                  const SizedBox(width: 8),
                  RelTag(vm.pill, big: true),
                ],
              ),
              if (vm.trunk != null) ...[
                const SizedBox(height: 4),
                Text(vm.trunk!.subtitle, style: TextStyle(fontSize: 13, color: c.text2, height: 1.4)),
              ],
            ],
          ),
        ),
        ReleaseBody(id: id, vm: vm, onUnbuilt: onUnbuilt, onChange: onChange),
      ],
    );
  }
}

/// What a release shows under its header: the rollback, the environments, the five steps, a bundle, the package,
/// and who tests or reviews it.
class ReleaseBody extends ConsumerWidget {
  const ReleaseBody({super.key, required this.id, required this.vm, required this.onUnbuilt, required this.onChange});
  final String id;
  final ReleaseVM vm;
  final VoidCallback onUnbuilt;

  /// 看改动: the ticket's change
  final VoidCallback onChange;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final rb = vm.rollback;
    final canSee = ref.watch(rollbackPageProvider) != null;
    final side = vm.side;
    final b = vm.bundle;
    final ap = vm.approval;
    final trunk = vm.trunk;
    final wb = vm.waitBanner;
    final outdated = ref.watch(ticketProvider(id).select((t) => t.value?.reopen?.outdated ?? false));
    final notice = [
      if (outdated) ...[
        CcNotice(
          icon: CupertinoIcons.exclamationmark_triangle,
          blue: true,
          title: l.wbReopenOutdated,
          sub: l.wbReopenHint,
        ),
        const SizedBox(height: 12),
      ],
    ];

    if (trunk != null) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          ...notice,
          if (wb != null) ...[
            CcNotice(icon: CupertinoIcons.clock_fill, title: wb.title, sub: wb.body),
            const SizedBox(height: 12),
          ],
          if (ap != null) ...[
            _ApprovalCard(ap),
            if (ap.records.isNotEmpty) ...[
              CcSection(l.relRecApprovalTitle, note: '${ap.records.length}'),
              _ApprovalRecords(ap.records),
            ],
            const SizedBox(height: 12),
          ],
          _TrunkStepsCard(steps: trunk.steps),
          if (trunk.repos.isNotEmpty) ...[const SizedBox(height: 12), _TrunkReposCard(repos: trunk.repos)],
          if (vm.pkg case PkgFailure(:final title, :final lines, :final copy)) ...[
            Padding(
              padding: const EdgeInsets.fromLTRB(4, 14, 0, 7),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      title,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.inkRed),
                    ),
                  ),
                  CupertinoButton(
                    padding: const EdgeInsets.symmetric(horizontal: 10),
                    minimumSize: const Size(44, 32),
                    onPressed: () => Clipboard.setData(ClipboardData(text: copy)),
                    child: Text(l.mRelCopy, style: TextStyle(fontSize: 13, color: c.inkBlue)),
                  ),
                ],
              ),
            ),
            _Terminal([for (final x in lines) (text: x.text, err: x.err)]),
          ],
          if (side is SideReview) ...[
            const SizedBox(height: 12),
            _PersonCard(
              name: side.reviewer,
              title: '${l.relReviewTitle} · ${side.waiting}',
              sub: '${side.reviewer} · ${side.sub}',
            ),
          ],
          if (trunk.merged) ...[const SizedBox(height: 12), _TrunkCompleteCard(id: id, trunk: trunk)],
        ],
      );
    }

    // what an approver decides on is read line by line: the words go under their title
    final stacked = ap != null;
    final steps = CcGlass(
      raised: true,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      child: Column(
        children: [for (final (i, s) in vm.steps.indexed) _StepRow(s, n: i + 1, rail: i < vm.steps.length - 1)],
      ),
    );
    final pkg = switch (vm.pkg) {
      PkgRows(:final title, :final ref, :final rows) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          CcSection(title, note: ref.isEmpty ? null : ref),
          CcGlass(
            raised: true,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
            child: Column(
              children: [
                for (final (i, r) in rows.indexed) ...[
                  if (stacked && i > 0) Container(height: 1, margin: const EdgeInsets.only(left: 32), color: c.hair),
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    child: Row(
                      crossAxisAlignment: stacked ? CrossAxisAlignment.center : CrossAxisAlignment.start,
                      children: [
                        StepDot(tone: r.ok ? LogTone.ok : LogTone.wait, mark: '·'),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text.rich(
                            TextSpan(
                              children: [
                                TextSpan(
                                  text: r.title,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                                ),
                                TextSpan(
                                  text: '${stacked ? '\n' : '  '}${r.sub}',
                                  style: TextStyle(fontSize: 13, color: stacked ? c.text2 : c.text3),
                                ),
                              ],
                            ),
                            style: stacked ? const TextStyle(height: 1.45) : null,
                          ),
                        ),
                        if (r.change)
                          GestureDetector(
                            behavior: HitTestBehavior.opaque,
                            onTap: onChange,
                            child: ConstrainedBox(
                              constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                              child: Center(
                                widthFactor: 1,
                                heightFactor: 1,
                                child: Text(
                                  l.relPkgOpenChange,
                                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.inkBlue),
                                ),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
      PkgFailure(:final title, :final lines, :final copy) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 14, 0, 7),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    title,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.inkRed),
                  ),
                ),
                CupertinoButton(
                  padding: const EdgeInsets.symmetric(horizontal: 10),
                  minimumSize: const Size(44, 32),
                  onPressed: () => Clipboard.setData(ClipboardData(text: copy)),
                  child: Text(l.mRelCopy, style: TextStyle(fontSize: 13, color: c.inkBlue)),
                ),
              ],
            ),
          ),
          _Terminal([for (final x in lines) (text: x.text, err: x.err)]),
        ],
      ),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        ...notice,
        if (wb != null) ...[
          CcNotice(icon: CupertinoIcons.clock_fill, title: wb.title, sub: wb.body),
          const SizedBox(height: 12),
        ],
        if (rb != null) ...[
          CcNotice(
            icon: CupertinoIcons.arrow_counterclockwise,
            title: rb.title,
            sub: rb.sub,
            red: true,
            // only while a plugin that rolls back is on (01 §15.2)
            link: canSee ? (l.relRbDetail, () => openRollback(context, ref, rb.id)) : null,
          ),
          const SizedBox(height: 12),
        ],
        _EnvCard(vm: vm),
        if (ap != null) ...[
          // an approval waits: who decides and what it is about come before the steps it holds up
          const SizedBox(height: 12),
          _ApprovalCard(ap),
          if (ap.records.isNotEmpty) ...[
            CcSection(l.relRecApprovalTitle, note: '${ap.records.length}'),
            _ApprovalRecords(ap.records),
          ],
          pkg,
        ],
        const SizedBox(height: 12),
        steps,
        if (b != null) ...[
          const SizedBox(height: 12),
          GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTap: () => Navigator.of(context).push(
              CupertinoPageRoute<void>(
                builder: (_) => BundlePage(id: id, stage: vm.stage),
              ),
            ),
            child: CcGlass(
              padding: const EdgeInsets.fromLTRB(14, 12, 12, 12),
              child: Row(
                children: [
                  Icon(CupertinoIcons.cube_box, size: 18, color: c.text2),
                  const SizedBox(width: 8),
                  Text(
                    l.bundleTitle(b.no),
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Align(alignment: Alignment.centerLeft, child: RelTag(b.pill)),
                  ),
                  const SizedBox(width: 8),
                  Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                ],
              ),
            ),
          ),
        ],
        if (ap == null) ...[
          pkg,
          const SizedBox(height: 12),
          switch (side) {
            SideTester() => _PersonCard(
              name: side.name,
              title: l.mRelTester(side.name),
              sub: side.sub,
              entry: side.entry,
              link: vm.history > 0 ? (l.relHistory(vm.history), onUnbuilt) : null,
            ),
            SideReview() => _PersonCard(
              name: side.reviewer,
              title: '${l.relReviewTitle} · ${side.waiting}',
              sub: '${side.reviewer} · ${side.sub}',
            ),
            _ => const SizedBox.shrink(),
          },
        ],
      ],
    );
  }
}

/// Single-trunk 4-step list card (01 §10.18, 定稿图 `移动端-工单-确认验收检查与手动建单` screen 4).
class _TrunkStepsCard extends StatelessWidget {
  const _TrunkStepsCard({required this.steps});
  final List<TrunkStepVM> steps;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
      child: Column(
        children: [
          for (final (i, s) in steps.indexed) ...[
            if (i > 0) Container(height: 1, margin: const EdgeInsets.only(left: 34), color: c.hair),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Row(
                children: [
                  StepDot(tone: _logTone(s.tone), mark: '${i + 1}'),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          s.name,
                          style: TextStyle(
                            fontSize: 15.5,
                            fontWeight: FontWeight.w600,
                            color: s.tone == StepTone.err ? c.inkRed : c.text,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          s.sub,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontFamily: s.mono ? _mono : null,
                            fontSize: 12.5,
                            color: s.tone == StepTone.err ? c.inkRed : c.text3,
                          ),
                        ),
                      ],
                    ),
                  ),
                  if (s.tag != null) ...[const SizedBox(width: 8), RelTag(s.tag!)],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Several repositories merged one after another: who reviews each one's MR and where it stands.
class _TrunkReposCard extends StatelessWidget {
  const _TrunkReposCard({required this.repos});
  final List<({String name, String sub, Tagged tag})> repos;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
      child: Column(
        children: [
          for (final (i, r) in repos.indexed) ...[
            if (i > 0) Container(height: 1, color: c.hair),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          r.name,
                          style: TextStyle(fontFamily: _mono, fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                        ),
                        const SizedBox(height: 2),
                        Text(r.sub, style: TextStyle(fontSize: 12.5, color: c.text3)),
                      ],
                    ),
                  ),
                  const SizedBox(width: 8),
                  RelTag(r.tag),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Single-trunk delivery completion card with explicit 「修复完成」 button (01 §10.18, never auto-closes).
class _TrunkCompleteCard extends ConsumerStatefulWidget {
  const _TrunkCompleteCard({required this.id, required this.trunk});
  final String id;
  final TrunkVM trunk;

  @override
  ConsumerState<_TrunkCompleteCard> createState() => _TrunkCompleteCardState();
}

class _TrunkCompleteCardState extends ConsumerState<_TrunkCompleteCard> {
  var _busy = false;
  String? _error;

  Future<void> _complete() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(ticketProvider(widget.id).notifier).complete();
    } on ApiFailure catch (f) {
      if (mounted) {
        final l = L.of(context);
        final msg = f.offline ? l.mLoginServerDown : f.message;
        setState(() => _error = l.ticketActionFailed(msg));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l.relTrunkDoneTitle,
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              if (widget.trunk.completed) RelTag(Tagged(TagTone.green, l.wbStatusDone)),
            ],
          ),
          const SizedBox(height: 6),
          Text(l.relTrunkDoneBody, style: TextStyle(fontSize: 13.5, color: c.text2, height: 1.5)),
          if (widget.trunk.canComplete) ...[
            const SizedBox(height: 14),
            CcPrimaryButton(
              icon: CupertinoIcons.checkmark_alt,
              label: l.wbRailCompleteBtn,
              busy: _busy,
              onPressed: _complete,
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 10),
            CcToast(icon: CupertinoIcons.exclamationmark_circle_fill, iconColor: c.inkRed, text: _error!, danger: true),
          ],
        ],
      ),
    );
  }
}

/// The shown environment: live → new version; the other one on the line under it.
class _EnvCard extends StatelessWidget {
  const _EnvCard({required this.vm});
  final ReleaseVM vm;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final e = vm.envs[0];
    final o = vm.envs[1];
    final side = vm.side;
    final entry = side is SideTester ? side.entry : null;
    final ver = TextStyle(fontFamily: _mono, fontSize: 19, fontWeight: FontWeight.w700, color: c.text);
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Text(
                e.name,
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
              ),
              const SizedBox(width: 8),
              RelTag(e.tag),
              const SizedBox(width: 8),
              Expanded(
                child: FittedBox(
                  fit: BoxFit.scaleDown,
                  alignment: Alignment.centerRight,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        e.from,
                        style: ver.copyWith(
                          decoration: e.fromStruck ? TextDecoration.lineThrough : null,
                          color: e.fromStruck ? c.text3 : c.text,
                        ),
                      ),
                      if (e.to != null) ...[
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 6),
                          child: Icon(CupertinoIcons.arrow_right, size: 14, color: c.text3),
                        ),
                        Text(
                          e.to!.text,
                          style: e.to!.mono
                              ? ver.copyWith(
                                  color: e.to!.struck ? c.text3 : c.inkBlue,
                                  decoration: e.to!.struck ? TextDecoration.lineThrough : null,
                                )
                              : TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.inkBlue),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ],
          ),
          Container(height: 1, margin: const EdgeInsets.symmetric(vertical: 10), color: c.hair),
          if (entry != null) ...[
            _KeyValue(k: l.relTesterEntry, v: entry, mono: true, link: true),
          ] else
            Row(
              children: [
                Text('${o.name} ${o.from}', style: TextStyle(fontSize: 13, color: c.text2)),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    o.tag.tone == TagTone.green ? '✓ ${o.tag.text}' : o.note,
                    textAlign: TextAlign.right,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, color: o.tag.tone == TagTone.green ? c.inkGreen : c.text2),
                  ),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

class _KeyValue extends StatelessWidget {
  const _KeyValue({required this.k, required this.v, this.mono = false, this.link = false});
  final String k;
  final String v;
  final bool mono;
  final bool link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Row(
      children: [
        Text(k, style: TextStyle(fontSize: 13, color: c.text2)),
        const SizedBox(width: 12),
        Expanded(
          child: Text(
            link ? '$v ↗' : v,
            textAlign: TextAlign.right,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontFamily: mono ? _mono : null, fontSize: 13, color: link ? c.inkBlue : c.text),
          ),
        ),
      ],
    );
  }
}

/// One of the five steps: its mark, name, and what it did at the right.
class _StepRow extends StatelessWidget {
  const _StepRow(this.s, {required this.n, required this.rail});
  final StepVM s;
  final int n;
  final bool rail;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 22,
            child: Column(
              children: [
                StepDot(tone: _logTone(s.tone), mark: '$n'),
                if (rail)
                  Expanded(
                    child: Container(
                      width: 2,
                      constraints: const BoxConstraints(minHeight: 14),
                      margin: const EdgeInsets.symmetric(vertical: 3),
                      color: s.tone == StepTone.ok ? c.green : c.hair,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: rail ? 14 : 0),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    s.name,
                    style: TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w600,
                      color: s.tone == StepTone.err ? c.inkRed : c.text,
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text(
                        s.sub,
                        textAlign: TextAlign.right,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: s.tone == StepTone.err ? c.inkRed : c.text3),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// The dark block of a failed step's last lines.
class _Terminal extends StatelessWidget {
  const _Terminal(this.lines);
  final List<({String text, bool err})> lines;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final mono = TextStyle(fontFamily: _mono, fontSize: 12, height: 1.55, color: c.terminalText);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: c.terminalBg,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: tint(c.terminalText, .08)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [for (final x in lines) Text(x.text, style: x.err ? mono.copyWith(color: c.red) : mono)],
      ),
    );
  }
}

/// The approval step waiting now (定稿图 `移动端-发布-负责人审批`), outlined in orange as on the computer.
class _ApprovalCard extends StatelessWidget {
  const _ApprovalCard(this.ap);
  final ApprovalVM ap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return DecoratedBox(
      position: DecorationPosition.foreground,
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.orange.withValues(alpha: .6), width: 1.5),
      ),
      child: CcGlass(
        raised: true,
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    ap.title,
                    style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                  ),
                ),
                const SizedBox(width: 8),
                RelTag(Tagged(TagTone.orange, ap.waiting)),
              ],
            ),
            if (ap.desc.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(ap.desc, style: TextStyle(fontSize: 13, color: c.text2, height: 1.45)),
            ],
            Container(height: 1, margin: const EdgeInsets.symmetric(vertical: 10), color: c.hair),
            Row(
              children: [
                CcAvatar(name: ap.avatar, size: 36),
                const SizedBox(width: 11),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        ap.who,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                      ),
                      const SizedBox(height: 2),
                      Text(ap.sub, style: TextStyle(fontSize: 12.5, color: c.text2)),
                    ],
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// 审批记录: what approvers said on this ticket before, with why they sent it back.
class _ApprovalRecords extends StatelessWidget {
  const _ApprovalRecords(this.records);
  final List<({Tagged tag, String version, String who, String comment})> records;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      raised: true,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final (i, r) in records.indexed) ...[
            if (i > 0) Container(height: 1, color: c.hair),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      RelTag(r.tag),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          r.version,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontFamily: _mono, fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Text(r.who, style: TextStyle(fontSize: 13, color: c.text3)),
                    ],
                  ),
                  if (r.comment.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text('“${r.comment}”', style: TextStyle(fontSize: 14, color: c.text2, height: 1.5)),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// `.who`: the tester or the MR's reviewer.
class _PersonCard extends StatelessWidget {
  const _PersonCard({required this.name, required this.title, required this.sub, this.entry, this.link});
  final String name;
  final String title;
  final String sub;
  final String? entry;
  final (String, VoidCallback)? link;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return CcGlass(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      child: Row(
        children: [
          CcAvatar(name: name, size: 36),
          const SizedBox(width: 11),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                ),
                const SizedBox(height: 2),
                Text(sub, maxLines: 2, style: TextStyle(fontSize: 12.5, color: c.text2)),
              ],
            ),
          ),
          if (link != null)
            GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: link!.$2,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                child: Center(
                  child: Text(
                    '${link!.$1} ›',
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.inkBlue),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

// —— the dock ——

/// What the caller may do with this release, at the bottom: 复测, an approval step, the MR's review, a retry, 发布到测试, 合回主分支
/// or 发布到正式环境 — one of them, in that order, as the computer's rail and side card offer them.
class ReleaseDock extends ConsumerStatefulWidget {
  const ReleaseDock({super.key, required this.id, required this.vm, this.reopen});
  final String id;
  final ReleaseVM vm;

  /// 重新开一轮, beside the button that starts the delivery
  final TicketReopen? reopen;

  /// false: nothing to do here (the ticket's tab keeps 本单 AI at the bottom)
  bool get has =>
      reopen != null ||
      vm.retest != null ||
      (vm.approval?.canAct ?? false) ||
      (vm.side is SideReview && (vm.side as SideReview).canAct && vm.reviewHead != null) ||
      vm.retryKey != null ||
      vm.waitBanner?.retry != null ||
      (vm.side is SideTester && (vm.side as SideTester).start != null) ||
      vm.trunk?.start != null ||
      vm.mainRequest != null ||
      vm.prod.enabled;

  /// how much room it leaves under the page's content
  double get room => has ? ccDockRoom + 30 : 40;

  @override
  ConsumerState<ReleaseDock> createState() => _ReleaseDockState();
}

class _ReleaseDockState extends ConsumerState<ReleaseDock> {
  var _busy = false;

  DeliveryNotifier get _n => ref.read(deliveryProvider(widget.id).notifier);

  /// [label]: the button's words. The action needs the caller's own account and there is none yet: it is asked for
  /// here, then the action goes on (release-tab.tsx `act`).
  Future<void> _run(String label, Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      while (true) {
        try {
          return await action();
        } on ApiFailure catch (f) {
          final connector = missingAccount(f);
          if (!mounted) return;
          if (connector == null) return await showFailure(context, f);
          if (!await askAccount(context, connector, label) || !mounted) return;
        }
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _note(String left, [String? right]) {
    final c = context.cc;
    return Padding(
      padding: const EdgeInsets.fromLTRB(8, 2, 8, 10),
      child: Row(
        children: [
          Expanded(
            child: Text(
              left,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 13, color: c.text2),
            ),
          ),
          if (right != null) Text(right, style: TextStyle(fontSize: 13, color: c.text2)),
        ],
      ),
    );
  }

  Widget _pair({required String reject, required VoidCallback onReject, required Widget approve}) => Row(
    children: [
      Expanded(
        flex: 2,
        child: TintButton(icon: CupertinoIcons.arrow_uturn_left, label: reject, onTap: _busy ? null : onReject),
      ),
      const SizedBox(width: 10),
      Expanded(flex: 3, child: approve),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final vm = widget.vm;
    final side = vm.side;
    final rollback = ref.watch(rollbackPageProvider) != null;
    final Widget body;
    String? under;
    if (vm.retest case final r?) {
      body = Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          _note([l.mRelRetestOn(r.sha, r.version)].join(), l.mRelYouTest),
          _pair(
            reject: l.mTkReject,
            onReject: () => _comment(
              l.relRecRejectTitle(r.version),
              (text) => _n.retest(r.taskId, pass: false, comment: text),
              always: true,
            ),
            approve: _GreenButton(
              label: l.relPillRetestPassed,
              busy: _busy,
              onPressed: () => _run(l.relPillRetestPassed, () => _n.retest(r.taskId, pass: true)),
            ),
          ),
        ],
      );
    } else if (vm.approval case final ap? when ap.canAct) {
      body = Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          _note(ap.note),
          _pair(
            reject: l.relReviewReject,
            onReject: () =>
                _comment(l.relApprovalRejectTitle(ap.title), (text) => _n.approval(approve: false, comment: text)),
            approve: CcPrimaryButton(
              icon: CupertinoIcons.checkmark_alt,
              label: l.relRecPass,
              busy: _busy,
              onPressed: () => _run(l.relRecPass, () => _n.approval(approve: true)),
            ),
          ),
        ],
      );
    } else if (side is SideReview && side.canAct && vm.reviewHead != null) {
      final head = vm.reviewHead!;
      body = Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          _note(side.note),
          _pair(
            reject: l.relReviewReject,
            onReject: () =>
                _comment(l.relReviewRejectTitle, (text) => _n.mergeReview(head, approve: false, comment: text)),
            approve: CcPrimaryButton(
              icon: CupertinoIcons.checkmark_alt,
              label: l.relReviewApprove,
              busy: _busy,
              onPressed: () => _run(l.relReviewApprove, () => _n.mergeReview(head, approve: true)),
            ),
          ),
        ],
      );
    } else if (vm.retryKey case final key?) {
      final retry = side is SideRetry ? side : null;
      body = CcPrimaryButton(
        icon: CupertinoIcons.arrow_clockwise,
        label: retry?.label ?? l.mLogRetry,
        busy: _busy,
        onPressed: () => _run(retry?.label ?? l.mLogRetry, () => _n.retry(key)),
      );
      under = retry?.note;
    } else if (vm.waitBanner case WaitBannerVM(retry: final key?, :final unsure)) {
      body = Row(
        children: [
          if (unsure) ...[
            Expanded(child: _plain(l.rvLogAlreadyDone, () => _n.retry(key, done: true))),
            const SizedBox(width: 10),
          ],
          Expanded(
            child: CcPrimaryButton(
              icon: CupertinoIcons.arrow_clockwise,
              label: l.releasePluginRetry,
              busy: _busy,
              onPressed: () => _run(l.releasePluginRetry, () => _n.retry(key)),
            ),
          ),
        ],
      );
      under = unsure ? l.rvLogAlreadyDoneSub : null;
    } else if (side is SideTester && side.start != null) {
      final s = side.start!;
      body = _beside(
        l,
        CcPrimaryButton(
          icon: CupertinoIcons.rocket,
          label: s.label,
          busy: _busy,
          onPressed: s.enabled ? () => _run(s.label, () => _n.startTest(vm.round)) : null,
        ),
      );
      under = s.missing ?? s.who;
    } else if (vm.trunk?.start case final s?) {
      body = _beside(
        l,
        CcPrimaryButton(
          icon: CupertinoIcons.arrow_merge,
          label: s.label,
          busy: _busy,
          onPressed: () => _run(s.label, () => _n.startTest(vm.round)),
        ),
      );
      under = s.note;
    } else if (vm.mainRequest case final m?) {
      body = _beside(
        l,
        CcPrimaryButton(
          icon: CupertinoIcons.arrow_merge,
          label: m.label,
          busy: _busy,
          onPressed: () => _run(m.label, _n.requestMain),
        ),
      );
      under = m.note;
    } else if (vm.prod.enabled) {
      final missing = vm.gates.where((g) => !g.ok).map((g) => g.label).toList();
      body = Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          _note(
            [
              missing.isEmpty ? l.mRelGatesOk : l.mRelGatesMissing(missing.join(l.obListSep)),
              // the line has room for one more: what the click does besides, else who may click
              vm.prod.merges ? l.relGateMainWithProd : vm.prod.who.split(' · ').first,
            ].join(' · '),
            rollback ? l.mRelCanRollback : null,
          ),
          CcPrimaryButton(
            icon: CupertinoIcons.rocket,
            label: l.relGateTitle,
            busy: _busy,
            onPressed: () => _run(l.relGateTitle, _n.releaseProd),
          ),
        ],
      );
    } else if (widget.reopen != null) {
      body = _reopen(l)!;
    } else {
      return const SizedBox.shrink();
    }
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 22),
      child: CcGlass(
        blur: true,
        shadow: true,
        radius: CcSize.mBarR,
        padding: const EdgeInsets.all(10),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            body,
            if (under != null) ...[
              const SizedBox(height: 8),
              Text(
                under,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: c.text3),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget? _reopen(L l) {
    final r = widget.reopen;
    if (r == null) return null;
    return CcPrimaryButton(
      secondary: true,
      icon: CupertinoIcons.arrow_2_circlepath,
      label: l.wbReopenBtn,
      onPressed: _busy
          ? null
          : () async {
              if (await showReopenSheet(context, widget.id, widget.vm.round, r)) {
                ref.invalidate(deliveryProvider(widget.id));
              }
            },
    );
  }

  /// the main button, with 重新开一轮 at its left while the delivery has not started
  /// The second of two buttons side by side.
  Widget _plain(String label, Future<void> Function() action) {
    final c = context.cc;
    return GestureDetector(
      onTap: _busy ? null : () => _run(label, action),
      child: Container(
        height: CcSize.mBtnH,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(14)),
        child: Text(
          label,
          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
        ),
      ),
    );
  }

  Widget _beside(L l, Widget main) {
    final reopen = _reopen(l);
    if (reopen == null) return main;
    return Row(
      children: [
        Expanded(flex: 5, child: reopen),
        const SizedBox(width: 10),
        Expanded(flex: 6, child: main),
      ],
    );
  }

  /// 打回 with what is wrong: the words go to the fixer and the Bot.
  /// [always]: 复测打回能勾「以后修…都这样」
  Future<void> _comment(String title, Future<void> Function(String text) send, {bool always = false}) =>
      showCupertinoModalPopup<void>(
        context: context,
        builder: (_) => _CommentSheet(title: title, send: send, alwaysOf: always ? widget.id : null),
      );
}

/// `.btn-ok`: 复测通过 in green.
class _GreenButton extends StatelessWidget {
  const _GreenButton({required this.label, required this.onPressed, required this.busy});
  final String label;
  final VoidCallback onPressed;
  final bool busy;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      onTap: busy ? null : onPressed,
      child: Container(
        height: CcSize.mBtnH,
        alignment: Alignment.center,
        decoration: BoxDecoration(color: c.btnOkBg, borderRadius: BorderRadius.circular(16)),
        child: busy
            ? const CupertinoActivityIndicator(color: _white)
            : Row(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const Icon(CupertinoIcons.checkmark_alt, size: 18, color: _white),
                  const SizedBox(width: 6),
                  Text(
                    label,
                    style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: _white),
                  ),
                ],
              ),
      ),
    );
  }
}

class _CommentSheet extends ConsumerStatefulWidget {
  const _CommentSheet({required this.title, required this.send, this.alwaysOf});
  final String title;
  final Future<void> Function(String text) send;

  /// 哪张单：意见能顺手记成以后都这样；空：不出这一行
  final String? alwaysOf;

  @override
  ConsumerState<_CommentSheet> createState() => _CommentSheetState();
}

class _CommentSheetState extends ConsumerState<_CommentSheet> {
  final _text = TextEditingController();
  var _always = false;
  var _busy = false;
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

  Future<void> _go() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.send(_text.text.trim());
      if (!mounted) return;
      if (widget.alwaysOf case final id? when _always) {
        rememberAlways(ref, L.of(context), ticketId: id, text: _text.text);
      }
      Navigator.of(context).pop();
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
    final ready = _text.text.trim().isNotEmpty && !_busy;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                widget.title,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l.mkCancel, style: TextStyle(color: c.inkBlue)),
            ),
          ],
        ),
        const SizedBox(height: 12),
        CupertinoTextField(
          controller: _text,
          autofocus: true,
          minLines: 3,
          maxLines: 6,
          placeholder: l.mRelRejectPlaceholder,
          padding: const EdgeInsets.all(14),
          style: TextStyle(fontSize: 16, color: c.text, height: 1.5),
          placeholderStyle: TextStyle(fontSize: 16, color: c.text3, height: 1.5),
          decoration: BoxDecoration(
            color: c.glass2,
            borderRadius: BorderRadius.circular(CcSize.rXl),
            border: Border.all(color: c.focusRing, width: 1.5),
          ),
        ),
        if (widget.alwaysOf case final id?)
          AlwaysRow(ticketId: id, on: _always, text: _text.text, onChanged: (v) => setState(() => _always = v)),
        const SizedBox(height: 16),
        GestureDetector(
          onTap: ready ? _go : null,
          child: AnimatedOpacity(
            duration: CcDur.fast,
            opacity: ready || _busy ? 1 : .5,
            child: Container(
              height: CcSize.mBtnH,
              alignment: Alignment.center,
              decoration: BoxDecoration(color: c.btnDangerBg, borderRadius: BorderRadius.circular(16)),
              child: _busy
                  ? const CupertinoActivityIndicator(color: _white)
                  : Text(
                      l.wbRejectSubmit,
                      style: const TextStyle(color: _white, fontSize: 16, fontWeight: FontWeight.w600),
                    ),
            ),
          ),
        ),
        if (_error != null) CcErrorText(_error!),
        const SizedBox(height: 10),
      ],
    );
  }
}

// —— a bundle ——

/// 大包明细: the units of a cross-repo bundle in dependency order, the failed one with its last lines, the notice to
/// the tester, and 从…重试 at the bottom.
class BundlePage extends ConsumerStatefulWidget {
  const BundlePage({super.key, required this.id, required this.stage});
  final String id;
  final ReleaseStage stage;

  @override
  ConsumerState<BundlePage> createState() => _BundlePageState();
}

class _BundlePageState extends ConsumerState<BundlePage> {
  var _busy = false;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final t = ref.watch(ticketProvider(widget.id)).value;
    final vm = watchReleaseVM(ref, widget.id, l, widget.stage);
    final b = vm?.bundle;
    final retry = vm?.retryKey;
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(back: l.relListTitle, title: l.mRelBundleTitle),
              Expanded(
                child: b == null || t == null
                    ? const Center(child: CupertinoActivityIndicator())
                    : ListView(
                        padding: EdgeInsets.fromLTRB(
                          16,
                          4,
                          16,
                          b.failed != null && retry != null ? ccDockRoom + 30 : 40,
                        ),
                        children: [
                          Text(
                            t.title,
                            style: TextStyle(fontSize: 28, fontWeight: FontWeight.w800, color: c.text, height: 1.2),
                          ),
                          const SizedBox(height: 8),
                          Row(
                            children: [
                              Flexible(child: RelTag(b.pill)),
                              const SizedBox(width: 8),
                              Text(b.meta, style: TextStyle(fontSize: 13, color: c.text2)),
                            ],
                          ),
                          const SizedBox(height: 14),
                          CcGlass(
                            raised: true,
                            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                            child: Column(
                              children: [
                                for (final (i, u) in b.units.indexed)
                                  _UnitRow(
                                    u,
                                    n: i + 1,
                                    rail: i < b.units.length - 1,
                                    lines: b.failed?.unit == u.id ? b.failedLines : const [],
                                  ),
                              ],
                            ),
                          ),
                          if (b.relay != null) ...[
                            const SizedBox(height: 12),
                            CcNotice(icon: CupertinoIcons.person_2, title: b.relay!, sub: '', blue: true),
                          ],
                          const SizedBox(height: 12),
                          CcGlass(
                            padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                            child: Row(
                              children: [
                                Container(
                                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(8)),
                                  child: Text(
                                    l.bundleNotifyTitle,
                                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: c.text2),
                                  ),
                                ),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    b.notify.text,
                                    style: TextStyle(fontSize: 14, color: b.notify.sent ? c.inkGreen : c.text2),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
              ),
            ],
          ),
          if (b?.failed != null && retry != null)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: CcDock(
                note: b!.failed!.note,
                child: CcPrimaryButton(
                  icon: CupertinoIcons.arrow_clockwise,
                  label: b.failed!.retry,
                  busy: _busy,
                  onPressed: () async {
                    setState(() => _busy = true);
                    try {
                      await ref.read(deliveryProvider(widget.id).notifier).retry(retry);
                    } on ApiFailure catch (f) {
                      if (context.mounted) await showFailure(context, f);
                    } finally {
                      if (mounted) setState(() => _busy = false);
                    }
                  },
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _UnitRow extends StatelessWidget {
  const _UnitRow(this.u, {required this.n, required this.rail, required this.lines});
  final BundleUnitVM u;
  final int n;
  final bool rail;
  final List<String> lines;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final err = u.tone == StepTone.err;
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 22,
            child: Column(
              children: [
                StepDot(tone: _logTone(u.tone), mark: '$n'),
                if (rail)
                  Expanded(
                    child: Container(
                      width: 2,
                      constraints: const BoxConstraints(minHeight: 14),
                      margin: const EdgeInsets.symmetric(vertical: 3),
                      color: u.tone == StepTone.ok ? c.green : c.hair,
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: rail ? 16 : 0),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    '${u.name} · ${u.kind}',
                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: err ? c.inkRed : c.text),
                  ),
                  const SizedBox(height: 3),
                  Text('${u.ver} · ${u.tag.text}', style: TextStyle(fontSize: 13, color: c.text2)),
                  if (lines.isNotEmpty) ...[
                    const SizedBox(height: 10),
                    _Terminal([for (final x in lines) (text: x, err: x == lines.last)]),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}
