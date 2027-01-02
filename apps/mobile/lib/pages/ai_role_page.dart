// 设置 → 全局 AI →「给 AI 的说明」里的一个岗位（docs/06 §16.26，定稿图 `移动端-设置-给AI的说明`）：怎么做、系统固定做的、
// 能用的工具。只看；改和看原文在电脑上（packages/workbench-ui/src/settings-ai-roles.tsx）。
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';

final aiRolesProvider = FutureProvider.autoDispose<List<AiRoleView>>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    return (await ref.read(apiProvider).aiRoles.getWorkspacesAiRoles(ws: ws)).items;
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// 默认 / 改过 / 固定
class AiRoleTag extends StatelessWidget {
  const AiRoleTag(this.role, {super.key});
  final AiRoleView role;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    return switch (role.skill?.builtin) {
      null => CcTag(l.airTagFixed),
      true => CcTag(l.airTagDefault),
      false => CcTag(l.airTagOwn, tone: CcTagTone.blue),
    };
  }
}

class AiRolePage extends ConsumerWidget {
  const AiRolePage(this.role, {super.key});
  final String role;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final value = ref.watch(aiRolesProvider);
    final name = value.value?.where((x) => x.role == role).firstOrNull?.name ?? l.airTitle;
    Widget text(String s) => Align(
      alignment: Alignment.centerLeft,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Text(s, style: TextStyle(fontSize: 14, height: 1.55, color: c.text)),
      ),
    );
    return CcReadPage<List<AiRoleView>>(
      back: l.setNavAi,
      title: name,
      value: value,
      onRetry: () => ref.invalidate(aiRolesProvider),
      foot: l.airFoot,
      rows: (all) {
        final r = all.firstWhere((x) => x.role == role);
        final s = r.skill;
        final body = r.body;
        final tools = r.groups.fold(0, (n, g) => n + g.tools.length);
        return [
          CcCard(
            children: [CcTwoLines(title: r.name, sub: r.description, large: true, trailing: AiRoleTag(r))],
          ),
          if (s != null && body != null) ...[
            CcSection(l.airHow, note: l.airHowFrom(s.versionNo, s.skillName)),
            CcCard(children: [text(body)]),
          ],
          for (final (i, g) in r.groups.indexed) ...[
            CcSection(i == 0 ? l.airFixed : g.title ?? '', note: i == 0 ? g.title : null),
            CcCard(children: [for (final x in g.rules) text(x.enforced ? '${x.label}${l.airEnforced}' : x.label)]),
          ],
          if (tools > 0) ...[
            CcSection(l.airTools(tools)),
            CcCard(
              children: [
                for (final g in r.groups)
                  if (g.tools.isNotEmpty)
                    g.title == null
                        ? text(g.tools.map((x) => x.label).join('\n'))
                        : CcTwoLines(title: g.title!, sub: g.tools.map((x) => x.label).join('\n')),
              ],
            ),
          ],
        ];
      },
    );
  }
}
