// 通用的几项：什么事项都能用。
import 'package:cupertino_ui/cupertino_ui.dart';

import '../../core/evidence.dart';
import '../tab_card.dart';
import 'evidence_parts.dart';

final commonTabs = [
  TabCard(id: 'chat', label: (l) => l.wbTabChat),
  TabCard(
    id: 'evidence',
    label: (l) => l.mTkPageEvidence,
    icon: CupertinoIcons.checkmark_shield,
    has: (d) => evidenceRound(d) != null,
    view: (at) => EvidenceTab(id: at.id, onUnbuilt: at.onUnbuilt),
    round: evidenceRound,
  ),
  TabCard(
    id: 'log',
    label: (l) => l.mTkPageLog,
    icon: CupertinoIcons.text_alignleft,
    has: (d) => d.rounds.isNotEmpty,
    view: (at) => LogTab(id: at.id),
    round: (d) => d.rounds.lastOrNull,
    // Bot 停下来等人：在这里补充信息、再试、说「已经做成了」
    due: canRetry,
  ),
];
