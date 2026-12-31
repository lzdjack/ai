// 设置 → 全局 AI →「能做的操作」（docs/10 §3.5，定稿图 `移动端-设置-能做的操作`）：说一句话 AI 就能替人做的事，按页面分组、
// 能搜索，插件的按插件分；点开看什么时候用、例子、权限、要不要确认。照 packages/workbench-ui/src/settings-ai-actions.tsx。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

final aiActionsProvider = FutureProvider.autoDispose<List<ActionView>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return (await ref.read(apiProvider).actions.getWorkspacesActions(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 直接做 / 做完能撤回 / 先确认；关掉的只写「不让 AI 做」
class _LevelTag extends StatelessWidget {
  const _LevelTag(this.a);
  final ActionView a;

  @override
  Widget build(BuildContext context) => a.off
      ? CcTag(L.of(context).airActIsOff)
      : CcTag(
          a.levelName,
          tone: switch (a.level) {
            ActionViewLevel.direct => CcTagTone.green,
            ActionViewLevel.undoable => CcTagTone.blue,
            _ => CcTagTone.orange,
          },
        );
}

class AiActionsPage extends ConsumerStatefulWidget {
  const AiActionsPage({super.key});

  @override
  ConsumerState<AiActionsPage> createState() => _AiActionsPageState();
}

class _AiActionsPageState extends ConsumerState<AiActionsPage> {
  final _q = TextEditingController();

  @override
  void initState() {
    super.initState();
    _q.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  bool _has(ActionView a) {
    final text = [a.title, a.description, ?a.useWhen, a.page.title, ...a.says].join('\n').toLowerCase();
    return _q.text.trim().toLowerCase().split(RegExp(r'\s+')).every(text.contains);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcReadPage<List<ActionView>>(
      back: l.setNavAi,
      title: l.airAct,
      value: ref.watch(aiActionsProvider),
      onRetry: () => ref.invalidate(aiActionsProvider),
      foot: l.mAirActFoot,
      rows: (all) {
        final found = all.where(_has).toList();
        final pages = {for (final a in found) a.page.key: a};
        return [
          CcInput(controller: _q, icon: CupertinoIcons.search, placeholder: l.airActFind),
          for (final MapEntry(:key, :value) in pages.entries) ...[
            CcSection(value.page.title, note: value.plugin == null ? null : l.airActPlugin),
            CcCard(
              children: [
                for (final a in found)
                  if (a.page.key == key)
                    CcTwoLines(
                      title: a.title,
                      sub: a.description,
                      trailing: _LevelTag(a),
                      onTap: () =>
                          Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => _AiActionPage(a))),
                    ),
              ],
            ),
          ],
          if (found.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 40, bottom: 20),
              child: Text(
                l.airActNone,
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 14, color: c.text3),
              ),
            ),
        ];
      },
    );
  }
}

class _AiActionPage extends StatelessWidget {
  const _AiActionPage(this.a);
  final ActionView a;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    List<Widget> part(String title, Iterable<String> lines) => [
      CcSection(title),
      CcCard(
        children: [
          for (final x in lines)
            Align(
              alignment: Alignment.centerLeft,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Text(x, style: TextStyle(fontSize: 14, height: 1.55, color: c.text)),
              ),
            ),
        ],
      ),
    ];
    return CcReadPage<ActionView>(
      back: l.airAct,
      title: a.title,
      value: AsyncData(a),
      onRetry: () {},
      foot: a.levelNote,
      rows: (_) => [
        CcCard(
          children: [
            CcTwoLines(
              title: a.title,
              sub: a.plugin == null ? a.page.title : '${a.page.title} · ${l.airActPlugin}',
              large: true,
              trailing: _LevelTag(a),
            ),
          ],
        ),
        // 插件的清单里还没写的几项不列
        if (a.description.isNotEmpty) ...part(l.mAirActDoes, [a.description]),
        if (a.useWhen case final x?) ...part(l.airActUseWhen, [x]),
        if (a.notFor case final x?) ...part(l.airActNotFor, [x]),
        if (a.says.isNotEmpty) ...part(l.airActSays, a.says.map(l.airActSay)),
        CcSection(l.mAirActRights),
        CcCard(
          children: [
            CcKv(l.airActWho, a.who),
            CcKv(l.airActLevel, a.levelName),
            if (a.plugin == null) CcKv(l.airActOn, a.off ? l.mAirActOff : l.mAirActOn),
          ],
        ),
      ],
    );
  }
}
