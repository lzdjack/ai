// 设置 → 连接器 and one ticket platform's 来源采集 (定稿图 `移动端-设置-来源采集和连接器`): what each connection is
// doing. The phone only looks, except 立即采集; tokens and 收单规则 are changed on the computer
// (packages/workbench-ui/src/settings-connectors.tsx, intake-sources.tsx).
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/settings.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

const _mono = 'Menlo';

int? _cutMinutes(CollectStatus? s) =>
    s?.lastOkAt == null ? null : DateTime.now().difference(DateTime.parse(s!.lastOkAt!)).inMinutes;

class ConnectorsPage extends ConsumerWidget {
  const ConnectorsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final sources = ref.watch(intakeSourcesProvider).value ?? const <CollectStatus>[];
    return CcReadPage<List<ConnectorRow>>(
      back: l.setTitle,
      title: l.setNavConnectors,
      value: ref.watch(connectorsProvider),
      onRetry: () => ref.invalidate(connectorsProvider),
      foot: l.mSetCnPc,
      rows: (all) {
        final groups = [
          (l.cnGCode, all.where((c) => c.category == 'code_source')),
          (l.cnGTicket, all.where((c) => c.category == 'ticket_source')),
          (l.cnGOther, all.where((c) => c.category != 'code_source' && c.category != 'ticket_source')),
        ];
        return [
          if (all.isEmpty) CcEmptyLine(l.mSetCnNone),
          for (final (title, rows) in groups)
            if (rows.isNotEmpty) ...[
              CcSection(title),
              CcCard(
                children: [
                  for (final x in rows) _Connector(x, sources.where((s) => s.connectorId == x.id).firstOrNull),
                ],
              ),
            ],
        ];
      },
    );
  }
}

class _Connector extends StatelessWidget {
  const _Connector(this.x, this.source);
  final ConnectorRow x;
  final CollectStatus? source;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = source;
    final off = x.status == 'disabled';
    final bad = !off && x.authFailed == true;
    final cut = _cutMinutes(s);
    final u = x.usage;
    final token = '${l.cnToken} ${x.credentialHint}';
    final address = addressOf(x.config);
    final detail = bad
        ? (cut == null ? l.cnCutNever : l.cnCut(cut))
        : off
        ? l.cnOffNote
        : switch (x.category) {
            'ticket_source' =>
              s == null ? l.cnTicketNone : l.cnTicket((s.pollIntervalSec / 60).round(), u?.triggers ?? 0),
            'code_source' => '$token${l.cnCode(u?.repos ?? 0)}',
            _ => '$token${(u?.releaseConfigs ?? 0) > 0 ? l.cnRelease(u!.releaseConfigs) : ''}',
          };
    final foot = bad
        ? l.cnFootBad
        : x.category == 'ticket_source' && s?.lastOkAt != null
        ? l.cnFootSync(ago(l, s!.lastOkAt!))
        : (u?.projects ?? 0) > 0
        ? l.cnFootProjects(u!.projects)
        : l.cnFootUnused;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: s == null
          ? null
          : () =>
                Navigator.of(context)
                    .push(CupertinoPageRoute<void>(builder: (_) => SourcePage(x.id, back: l.setNavConnectors))),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    x.name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                  ),
                ),
                const SizedBox(width: 8),
                off
                    ? CcTag(l.cnOff)
                    : bad
                    ? CcTag(l.cnExpired, tone: CcTagTone.red)
                    : CcTag(l.cnOk, tone: CcTagTone.green),
                if (s != null) ...[
                  const SizedBox(width: 8),
                  Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                ],
              ],
            ),
            if (address != null) ...[
              const SizedBox(height: 2),
              Text(
                address,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12, fontFamily: _mono, color: c.text3),
              ),
            ],
            const SizedBox(height: 6),
            Text(detail, style: TextStyle(fontSize: 12, height: 1.5, color: bad ? c.inkRed : c.text2)),
            const SizedBox(height: 2),
            Text(foot, style: TextStyle(fontSize: 12, color: c.text3)),
          ],
        ),
      ),
    );
  }
}

/// 来源采集 of one ticket platform: whether its reports come in, what went wrong, and what each project collects.
class SourcePage extends ConsumerStatefulWidget {
  const SourcePage(this.connectorId, {super.key, required this.back});
  final String connectorId;
  final String back;

  @override
  ConsumerState<SourcePage> createState() => _SourcePageState();
}

class _SourcePageState extends ConsumerState<SourcePage> {
  var _queued = false;
  String? _error;

  Future<void> _collect() async {
    setState(() {
      _queued = true;
      _error = null;
    });
    try {
      await ref
          .read(apiProvider)
          .connectors
          .postWorkspacesConnectorsByIdCollect(ws: ref.read(authProvider).workspaceId!, id: widget.connectorId);
      // the run is queued: read its outcome again shortly, like the PC
      await Future<void>.delayed(const Duration(seconds: 3));
      if (!mounted) return;
      ref.invalidate(intakeSourcesProvider);
      ref.invalidate(connectorsProvider);
    } on Object catch (e) {
      if (mounted) setState(() => _error = ApiFailure.from(e).message);
    } finally {
      if (mounted) setState(() => _queued = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final all = ref.watch(intakeSourcesProvider);
    final s = all.value?.where((x) => x.connectorId == widget.connectorId).firstOrNull;
    final hint = ref
        .watch(connectorsProvider)
        .value
        ?.where((x) => x.id == widget.connectorId)
        .firstOrNull
        ?.credentialHint;
    final rules = ref.watch(intakeRulesProvider).value?[widget.connectorId] ?? const <IntakeRule>[];
    final names = {for (final p in ref.watch(projectsProvider).value ?? const <ProjectRow>[]) p.id: p.name};
    final may = ref.watch(mayManageConnectorsProvider).value ?? false;
    final failed = s != null && sourceState(s) == SourceState.failed;
    return CcReadPage<List<CollectStatus>>(
      back: widget.back,
      title: s?.name ?? l.ikSrcTitle,
      value: all,
      onRetry: () => ref.invalidate(intakeSourcesProvider),
      foot: l.mSetSrcPc,
      dock: s == null || !may
          ? null
          : CcPrimaryButton(
              label: _queued ? l.ikSrcQueued : (failed ? l.ikSrcRetryNow : l.ikSrcCollect),
              icon: CupertinoIcons.arrow_2_circlepath,
              onPressed: _queued ? null : _collect,
            ),
      rows: (_) => s == null
          ? [CcEmptyLine(l.mSetCnNone)]
          : [
              _facts(l, c, s, hint),
              if (failed) _why(l, c, s),
              if (_error != null) CcErrorText(_error!),
              if (rules.isNotEmpty) ...[
                CcSection(l.ikRulesTitle),
                CcCard(
                  children: [
                    for (final r in rules)
                      CcTwoLines(title: r.projectId == null ? l.ikCdAny : names[r.projectId] ?? '', sub: r.text(l)),
                  ],
                ),
              ],
            ],
    );
  }

  Widget _facts(L l, CcColors c, CollectStatus s, String? hint) {
    final state = sourceState(s);
    final run = s.lastRun;
    final cut = _cutMinutes(s);
    final address = addressOf(s.config);
    return CcCard(
      children: [
        switch (state) {
          SourceState.failed => CcKv(l.mSetState, l.ikSrcFailed, tone: c.inkRed),
          SourceState.stale => CcKv(l.mSetState, l.ikSrcStale, tone: c.inkOrange),
          SourceState.never => CcKv(l.mSetState, l.ikSrcNever, tone: c.text3),
          SourceState.ok => CcKv(l.mSetState, l.ikSrcOk, tone: c.inkGreen),
        },
        if (cut == null)
          CcKv(l.ikSrcLastOk, l.ikSrcLastOkNone)
        else if (state == SourceState.failed)
          CcKv(l.ikSrcLastOk, l.ikSrcCut(cut), tone: c.inkRed)
        else
          CcKv(l.ikSrcLastOk, l.ikSrcLastOkV(ago(l, s.lastOkAt!), run?.created ?? 0)),
        if (state == SourceState.failed && run != null)
          CcKv(
            l.ikSrcRetry,
            s.nextRunAt == null
                ? l.ikSrcRetryVNonext(run.attempts)
                : l.ikSrcRetryV(shortTime(s.nextRunAt!, l, DateTime.now()), run.attempts),
          ),
        CcKv(l.ikSrcEvery, l.ikSrcEveryV((s.pollIntervalSec / 60).round())),
        if (address != null) CcKv(l.ikSrcAddr, address, mono: true, strong: false),
        if (hint != null && hint.isNotEmpty) CcKv(l.ikSrcToken, hint, mono: true, strong: false),
      ],
    );
  }

  Widget _why(L l, CcColors c, CollectStatus s) {
    final run = s.lastRun;
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(color: tint(c.red, .07), borderRadius: BorderRadius.circular(CcSize.rLg)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            s.authFailed ? l.ikSrcAuthNote : l.ikSrcErrNote,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.inkRed),
          ),
          if (run?.error != null) ...[
            const SizedBox(height: 4),
            Text(
              '${shortTime(run!.finishedAt ?? run.startedAt, l, DateTime.now())} ${run.error}',
              style: TextStyle(fontSize: 12, height: 1.5, fontFamily: _mono, color: c.text2),
            ),
          ],
        ],
      ),
    );
  }
}
