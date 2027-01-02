// 改代码专用的几项。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../../api/export.dart';
import '../../core/release.dart';
import '../../pages/release_page.dart';
import '../tab_card.dart';

final codeTabs = [
  TabCard(
    id: 'code',
    label: (l) => l.mTkPageCode,
    icon: CupertinoIcons.chevron_left_slash_chevron_right,
    has: (d) => d.rounds.any((r) => r.delivery?.repos.any((x) => x.files.isNotEmpty) ?? false),
    // 代码改动一次看一个文件，自己是一页
    open: (at) => at.onChange(),
  ),
  TabCard(
    id: 'release',
    label: (l) => l.mTkPageRelease,
    icon: CupertinoIcons.paperplane,
    // 不用改代码的没有可发的
    has: (d) =>
        d.closeReason != 'no_code_fix' &&
        (d.status == TicketDetailStatus.approved ||
            d.status == TicketDetailStatus.done ||
            (d.rounds.lastOrNull?.delivery != null && d.rounds.last.delivery!.diagnosis == null)),
    view: (at) => ReleaseTab(id: at.id, onUnbuilt: at.onUnbuilt, onChange: at.onChange),
    refresh: (ref, id) => ref.invalidate(deliveryProvider(id)),
  ),
];
