// 点了结果卡或团队界面上的按钮（docs/10 §4.3，packages/workbench-ui/src/card-press.ts）：登记过的操作直接做，不经过 AI；
// 还差人写的（打回的意见）就地填，要人先看清再点的（发测试）打开那张单；别的照旧交给 AI。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/push.dart' show newUuid;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/ticket.dart';
import '../core/tickets.dart' show ticketsProvider;
import '../core/work.dart';
import 'review_dock.dart' show showRejectSheet;
import 'open_work.dart';

/// 没拿到结果的那次再点还是同一个编号，不会做两遍
final _unsettled = <String, String>{};

/// 做完了给一句话，到别处接着办的给 null
Future<String?> pressCard(
  BuildContext context,
  WidgetRef ref,
  AiRef at, {
  required Future<void> Function() ask,
  required VoidCallback onUnbuilt,
}) async {
  final which = '${at.toJson()}';
  final key = _unsettled[which] ??= newUuid();
  final CardPressResult r;
  try {
    r = await ref
        .read(apiProvider)
        .cardPress
        .postWorkspacesCardPress(
          ws: ref.read(authProvider).workspaceId!,
          idempotencyKey: key,
          body: CardPressRequest(ref: at),
        );
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
  _unsettled.remove(which);
  if (r.outcome == CardPressResultOutcome.ask) {
    await ask();
  } else if (r.outcome == CardPressResultOutcome.fill) {
    if (!context.mounted) return null;
    if (r.action == 'item.send_back') {
      await sendBackHere(context, ref, r.ticketId!, onUnbuilt: onUnbuilt);
    } else {
      // 要人先看清再点的（发测试）：打开那张单，发布的到「发布」标签
      final tab = r.action!.startsWith('release.') ? 'release' : 'chat';
      unawaited(
        openWork(
          context,
          WorkRef(type: WorkRefType.ticket, id: r.ticketId!),
          tab: tab,
          onUnbuilt: onUnbuilt,
        ),
      );
    }
  } else {
    ref.invalidate(ticketsProvider);
    ref.invalidate(workProvider);
  }
  return r.text;
}

/// 在别的页面上打回一张单：等审核的这一轮出打回浮层；不等审核了就打开工单
Future<void> sendBackHere(BuildContext context, WidgetRef ref, String id, {required VoidCallback onUnbuilt}) async {
  final round = reviewable(await ref.read(ticketProvider(id).future));
  if (!context.mounted) return;
  if (round != null) return showRejectSheet(context, id, round);
  unawaited(
    openWork(
      context,
      WorkRef(type: WorkRefType.ticket, id: id),
      onUnbuilt: onUnbuilt,
    ),
  );
}

/// 直接做完了的那一句
class CardDone extends StatelessWidget {
  const CardDone(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Row(
      children: [
        Icon(CupertinoIcons.checkmark_alt, size: 14, color: c.inkGreen),
        const SizedBox(width: 6),
        Expanded(
          child: Text(text, style: TextStyle(fontSize: 13, color: c.text2)),
        ),
      ],
    );
  }
}
