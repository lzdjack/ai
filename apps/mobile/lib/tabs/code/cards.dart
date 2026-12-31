// 改代码专用的标签。
import '../../core/ticket.dart';
import '../../core/release.dart';
import '../../l10n/app_localizations.dart';
import '../../pages/release_page.dart';
import '../../pages/review_dock.dart';
import '../tab_card.dart';

final codeTabs = [
  TabCard(
    id: 'code',
    label: (l, n) => l.mTkTabCode(n),
    count: (card) => card == null ? 0 : changeOf(card).files,
    // 手机上代码改动是单子里再点开的一页
    open: (context, at, card) => card == null ? showNote(context, L.of(context).aicTaskChangesNone) : at.onChange(),
  ),
  TabCard(
    id: 'release',
    label: (l, _) => l.wbTabRelease,
    menu: (l) => l.mTkMenuRelease,
    view: (at) => ReleaseTab(id: at.id, onUnbuilt: at.onUnbuilt, onChange: at.onChange),
    refresh: (ref, id) => ref.invalidate(deliveryProvider(id)),
  ),
];
