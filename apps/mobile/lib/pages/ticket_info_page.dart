// 工单信息 (定稿图 `移动端-工单自定义字段` screen 1, 01 §10.19), opened from the ticket's title: who handles it, the fields
// brought from the report (read only, changed on the platform), and where it came from.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/logs.dart';
import '../core/market.dart' show seenAt;
import '../core/release.dart' show deliveryProvider;
import '../core/settings.dart' show connectorsProvider, platformNamesProvider;
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/ticket_filter.dart' show valuesText;
import '../core/tickets.dart' show shortTime;
import '../core/triage.dart' show triageProjectsProvider;
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import 'log_parts.dart' show showLookupEntries;

class TicketInfoPage extends ConsumerWidget {
  const TicketInfoPage({super.key, required this.id});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final d = ref.watch(ticketProvider(id)).value;
    if (d == null) {
      return CcPushedPage(
        child: Column(
          children: [CcNavBar(back: l.wbTabChat, title: l.mTiTitle)],
        ),
      );
    }
    final project = (ref.watch(triageProjectsProvider).value ?? const <ProjectRow>[])
        .where((p) => p.id == d.projectId)
        .firstOrNull
        ?.name;
    // the connector's name (公司 Jira), and its platform's as the plugin calls it (Jira)
    final src = d.source;
    final conn = src == null
        ? null
        : ref.watch(connectorsProvider).value?.where((x) => x.id == src.connectorId).firstOrNull;
    final platform = (conn == null ? null : ref.watch(platformNamesProvider).value?[conn.pluginId]) ?? conn?.name ?? '';
    final delivery = ref.watch(deliveryProvider(id)).value;
    final tester = delivery?.people[delivery.testerId];
    final fixers = d.assignees.map((x) => x.displayName).join(l.ikSep);
    final began = d.rounds.firstOrNull?.startedAt;
    final at = began == null ? null : seenAt(DateTime.parse(began), l);
    final sf = d.sourceFields;
    final url = Uri.tryParse(src?.url ?? '');
    final link = url != null && (url.isScheme('https') || url.isScheme('http')) ? url : null;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.wbTabChat, title: l.mTiTitle),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                Text(
                  d.title,
                  style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: c.text, height: 1.35),
                ),
                const SizedBox(height: 3),
                Text(
                  [src?.externalKey ?? d.no, d.priority, ?project].join(' · '),
                  style: TextStyle(fontSize: 13, color: c.text3),
                ),
                _Group(
                  title: l.wbRailWho,
                  rows: [
                    _Row(
                      l.wbRailFixer,
                      fixers.isNotEmpty
                          ? fixers
                          : d.missingFixer
                          ? l.wbRailNobody
                          : l.wbRailNone,
                      dim: fixers.isEmpty,
                    ),
                    if (tester != null) _Row(l.wbRailTester, tester),
                  ],
                ),
                if (sf != null) ...[
                  _Group(
                    title: l.wbRailSourceFields,
                    note: conn == null ? null : l.wbRailSourceFrom(conn.name),
                    rows: [
                      for (final f in sf.items)
                        _Row(
                          f.name,
                          valuesText(l, f.values.isEmpty ? const [''] : f.values.map((v) => v.text)),
                          dim: f.values.isEmpty,
                        ),
                    ],
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
                    child: Text(
                      // a finished ticket no longer follows its report
                      d.status == TicketDetailStatus.done || platform.isEmpty
                          ? l.wbRailSourceAtDone(shortTime(sf.updatedAt, l, DateTime.now()))
                          : l.mTiAt(shortTime(sf.updatedAt, l, DateTime.now()), platform),
                      style: TextStyle(fontSize: 12, color: c.text3, height: 1.6),
                    ),
                  ),
                ],
                _Group(
                  title: l.logsLookRail,
                  rows: [
                    for (final x in ref.watch(ticketLookupsProvider(id)).value ?? const <LogLookup>[])
                      _Row(
                        x.query,
                        x.outcome == LogLookupOutcome.found && !x.truncated
                            ? l.logsLookCount(x.found)
                            : lookupResult(l, x),
                        dim: x.outcome != LogLookupOutcome.found,
                        onTap: x.outcome == LogLookupOutcome.found && x.canSeeRaw
                            ? () => unawaited(showLookupEntries(context, x))
                            : null,
                      ),
                  ],
                ),
                _Group(
                  title: l.mTiFrom,
                  rows: src == null
                      ? [
                          if (d.createdByName case final name?) _Row(l.mTiReporter, name),
                          if (at != null) _Row(l.mTiCreated, at),
                        ]
                      : [
                          if (link != null)
                            _Row(
                              l.wbRailUsedMaterialSource,
                              l.mTiOpen(platform),
                              onTap: () => unawaited(launchUrl(link, mode: LaunchMode.externalApplication)),
                            )
                          else if (src.externalKey case final key?)
                            _Row(l.wbRailUsedMaterialSource, key),
                          if (at != null) _Row(l.mTiCollected, at),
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

/// A quiet title over its rows; nothing to say, nothing shown.
class _Group extends StatelessWidget {
  const _Group({required this.title, required this.rows, this.note});
  final String title;
  final String? note;
  final List<Widget> rows;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    if (rows.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 16, 4, 7),
          child: Row(
            children: [
              Expanded(
                child: Text(title, style: TextStyle(fontSize: 13, color: c.text3)),
              ),
              if (note != null) Text(note!, style: TextStyle(fontSize: 12, color: c.text3)),
            ],
          ),
        ),
        CcCard(children: rows),
      ],
    );
  }
}

/// A name and what it holds; a long value wraps, a blue one opens.
class _Row extends StatelessWidget {
  const _Row(this.name, this.value, {this.dim = false, this.onTap});
  final String name;
  final String value;
  final bool dim;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final row = Container(
      constraints: const BoxConstraints(minHeight: 44),
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Row(
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 150),
            child: Text(name, style: TextStyle(fontSize: 15, color: c.text)),
          ),
          const SizedBox(width: 16),
          Expanded(
            child: Text(
              value,
              textAlign: TextAlign.right,
              style: TextStyle(
                fontSize: 15,
                color: onTap != null
                    ? c.inkBlue
                    : dim
                    ? c.text3
                    : c.text2,
              ),
            ),
          ),
        ],
      ),
    );
    if (onTap == null) return MergeSemantics(child: row);
    return MergeSemantics(
      child: Semantics(
        link: true,
        child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: onTap, child: row),
      ),
    );
  }
}
