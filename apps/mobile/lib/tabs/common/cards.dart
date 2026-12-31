// 通用的标签：什么事项都能用。
import '../../core/evidence.dart';
import '../tab_card.dart';
import 'evidence_parts.dart';

final commonTabs = [
  TabCard(id: 'chat', label: (l, _) => l.wbTabChat),
  TabCard(
    id: 'evidence',
    label: (l, n) => l.mTkTabEvidence(n),
    count: (card) => card?.screenshots.length ?? 0,
    menu: (l) => l.mTkMenuEvidence,
    view: (at) => EvidenceTab(id: at.id, onUnbuilt: at.onUnbuilt),
    round: evidenceRound,
  ),
  TabCard(
    id: 'log',
    label: (l, _) => l.mTkTabLog,
    menu: (l) => l.mTkMenuLog,
    view: (at) => LogTab(id: at.id),
    round: (d) => d.rounds.lastOrNull,
    // Bot 停下来等人：在这里补充信息、再试、说「已经做成了」
    due: canRetry,
  ),
];
