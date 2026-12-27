// 设置 → 项目 (定稿图 `移动端-设置-项目和全局AI`): how far each project is from starting, and one project's
// conditions and repositories. Read only: they are filled in on the computer (packages/workbench-ui/src/settings.tsx).
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/settings.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';

class ProjectsPage extends ConsumerWidget {
  const ProjectsPage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    return CcReadPage<List<ProjectView>>(
      back: l.setTitle,
      title: l.setNavProjects,
      value: ref.watch(projectViewsProvider),
      onRetry: () => ref.invalidate(projectViewsProvider),
      foot: l.mSetPjNewPc,
      rows: (all) => [
        if (all.isEmpty)
          CcEmptyLine(l.mSetPjNone)
        else
          CcCard(
            children: [
              for (final p in all)
                CcTwoLines(
                  title: p.row.name,
                  dot: p.untouched ? c.text3 : (p.missing.isEmpty ? c.green : c.orange),
                  trailing: _Word(
                    p.untouched ? l.setPjNone : (p.missing.isEmpty ? l.setPjReady : l.setPjMissing(p.missing.length)),
                    p.untouched ? c.text3 : (p.missing.isEmpty ? c.inkGreen : c.inkOrange),
                  ),
                  onTap: () =>
                      Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => ProjectPage(p.row.id))),
                ),
            ],
          ),
      ],
    );
  }
}

class ProjectPage extends ConsumerWidget {
  const ProjectPage(this.id, {super.key});
  final String id;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final all = ref.watch(projectViewsProvider);
    final p = all.value?.where((x) => x.row.id == id).firstOrNull;
    return CcReadPage<List<ProjectView>>(
      back: l.setNavProjects,
      title: p?.row.name ?? l.setNavProjects,
      value: all,
      onRetry: () => ref.invalidate(projectViewsProvider),
      foot: l.mSetPjPc,
      rows: (_) => p == null ? [CcEmptyLine(l.mSetPjNone)] : _rows(l, context.cc, p),
    );
  }

  List<Widget> _rows(L l, CcColors c, ProjectView p) {
    final missing = p.missing;
    return [
      CcCard(
        children: [
          CcTwoLines(
            title: missing.isEmpty ? l.setSumReady : l.setSumMissing(missing.length, p.row.name),
            sub: missing.isEmpty ? l.setSumReadySub(p.row.name) : missing.map((i) => _says(l, i)).join(' · '),
            large: true,
          ),
        ],
      ),
      CcSection(l.mSetPjNeed),
      CcCard(
        children: [
          for (final i in p.readiness.items)
            CcTwoLines(
              title: switch (i.key) {
                ProjectReadinessItemKey.code => l.setRepoTitle,
                ProjectReadinessItemKey.build => l.setBuildTitle,
                ProjectReadinessItemKey.testEnv => l.setEnvTitle,
                ProjectReadinessItemKey.releaseRunner => l.setRunnerTitle,
                _ => i.key.json ?? '',
              },
              sub: _says(l, i),
              trailing: !i.requiredValue
                  ? _Word(l.setOptional, c.text3)
                  : i.ok
                  ? Icon(CupertinoIcons.checkmark, size: 17, color: c.inkGreen)
                  : _Word(l.mSetPjLack, c.inkOrange),
            ),
        ],
      ),
      if (p.repos.isNotEmpty) ...[
        CcSection(l.csRepo, note: l.mSetConnectorsN(p.repos.length)),
        CcCard(
          children: [
            for (final r in p.repos)
              CcTwoLines(
                title: r.path,
                sub: [
                  r.settings?.defaultBranch,
                  if (r.accessMode == RepoRowAccessMode.readWrite) r.settings?.buildCommand?.trim(),
                ].whereType<String>().where((x) => x.isNotEmpty).join(' · '),
                mono: true,
                trailing: r.accessMode == RepoRowAccessMode.readWrite
                    ? CcTag(l.obS2FRw, tone: CcTagTone.blue)
                    : CcTag(l.obS2FRo),
              ),
          ],
        ),
      ],
    ];
  }
}

/// the server's own words for a condition (project-readiness.ts `hint_code`)
String _says(L l, ProjectReadinessItem i) => switch (i.hintCode) {
  'project.readiness.code.ok' => l.projectReadinessCodeOk,
  'project.readiness.code.missing' => l.projectReadinessCodeMissing,
  'project.readiness.build.ok' => l.projectReadinessBuildOk,
  'project.readiness.build.missing' => l.projectReadinessBuildMissing,
  'project.readiness.test_env.ok' => l.projectReadinessTestEnvOk,
  'project.readiness.test_env.missing' => l.projectReadinessTestEnvMissing,
  'project.readiness.test_env.optional' => l.projectReadinessTestEnvOptional,
  'project.readiness.release_runner.ok' => l.projectReadinessReleaseRunnerOk,
  'project.readiness.release_runner.missing' => l.projectReadinessReleaseRunnerMissing,
  'project.readiness.release_runner.optional' => l.projectReadinessReleaseRunnerOptional,
  _ => '',
};

class _Word extends StatelessWidget {
  const _Word(this.text, this.color);
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: color),
  );
}
