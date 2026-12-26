// What the AI searched for in the servers' logs, in a conversation (定稿图 `移动端-工单-查了服务器日志`): one line for each
// time it looked, and 看原文 in a sheet for who may read it.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart' show toBeginningOfSentenceCase;

import '../api/export.dart';
import '../core/logs.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

Future<void> showLookupEntries(BuildContext context, LogLookup x) =>
    showCupertinoModalPopup<void>(context: context, builder: (_) => _EntriesSheet(x));

/// One look at a log: what was searched for, where, over what time and what came of it.
class LookupRow extends StatelessWidget {
  const LookupRow(this.x, {super.key, this.goesOn = false});
  final LogLookup x;

  /// a round's: when the log could not be read it goes on without, and the result says so
  final bool goesOn;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final read = lookupRead(x);
    final raw = x.outcome == LogLookupOutcome.found && x.canSeeRaw;
    final sub = [
      if (!read && !goesOn) l.logsSearched(x.query),
      if (read || !goesOn) lookupWhere(l, x) else l.logsGoOn,
      if (read) toBeginningOfSentenceCase(lookupResult(l, x)),
    ].join('\n');
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13),
      decoration: BoxDecoration(
        color: read ? c.glass2 : Color.alphaBlend(tint(c.orange, .08), c.glass2),
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 2),
            child: CcTerminalIcon(size: 16, color: read ? c.text2 : c.inkOrange),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  read ? l.logsSearched(x.query) : lookupResult(l, x),
                  style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w600, color: c.text, height: 1.45),
                ),
                const SizedBox(height: 3),
                Text(sub, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
              ],
            ),
          ),
          if (raw) ...[
            const SizedBox(width: 8),
            Semantics(
              button: true,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => unawaited(showLookupEntries(context, x)),
                child: Container(
                  constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                  alignment: Alignment.topRight,
                  child: Text(
                    l.logsRawOpen,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue, height: 1.5),
                  ),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Under the lookups whose records the reader may not see.
class LookupHiddenNote extends StatelessWidget {
  const LookupHiddenNote({super.key});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 6),
    child: Text(L.of(context).mLogsHidden, style: TextStyle(fontSize: 12, color: context.cc.text3, height: 1.55)),
  );
}

class _EntriesSheet extends ConsumerWidget {
  const _EntriesSheet(this.x);
  final LogLookup x;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final entries = ref.watch(lookupEntriesProvider(x.id));
    final managers = ref.watch(onlyManagersReadProvider(x.ticketId)).value ?? false;
    final small = TextStyle(fontSize: 12, color: c.text3, height: 1.55);
    final mono = TextStyle(fontFamily: 'Menlo', fontSize: 12.5, height: 1.6, color: c.text);
    final items = entries.value;
    return CcSheet(
      children: [
        Text(
          lookupResult(l, x),
          style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text, height: 1.4),
        ),
        Text(lookupWhere(l, x), style: TextStyle(fontSize: 13, color: c.text3, height: 1.5)),
        const SizedBox(height: 4),
        if (items == null)
          entries.hasError
              ? CcErrorText(switch (entries.error) {
                  ApiFailure(offline: true) => l.mLoginServerDown,
                  ApiFailure(:final message) when message.isNotEmpty => message,
                  _ => l.mHomeLoadFailed,
                })
              : const Padding(
                  padding: EdgeInsets.symmetric(vertical: 24),
                  child: Center(child: CupertinoActivityIndicator()),
                )
        else if (items.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 11),
            child: Text(l.mLogsSheetNone, style: TextStyle(fontSize: 14, color: c.text2)),
          )
        else ...[
          for (final (i, e) in items.indexed)
            Container(
              padding: const EdgeInsets.symmetric(vertical: 11),
              decoration: BoxDecoration(
                border: i == 0 ? null : Border(top: BorderSide(color: c.hair)),
              ),
              child: Builder(
                builder: (_) {
                  final p = entryParts(e, x);
                  return Text.rich(
                    TextSpan(
                      children: [
                        if (p.at.isNotEmpty) TextSpan(text: '${p.at} '),
                        TextSpan(text: p.before),
                        if (p.level.isNotEmpty)
                          TextSpan(
                            text: p.level,
                            style: TextStyle(fontWeight: FontWeight.w700, color: p.bad ? c.inkRed : c.inkOrange),
                          ),
                        TextSpan(text: p.after),
                      ],
                    ),
                    style: mono,
                  );
                },
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(top: 6, bottom: 4),
            child: Text(
              [l.mLogsMasked, if (managers) l.mLogsManagers].join(l.localeName == 'zh' ? '' : ' '),
              style: small,
            ),
          ),
        ],
      ],
    );
  }
}
