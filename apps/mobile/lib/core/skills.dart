// Skills on the phone (定稿图 `移动端-Skills与设置` screens 1–2, 07 M3f): the list (我的 + 平台内置), and a
// Skill's draft, picked up where the PC left it, saved, then 启用到项目. Rules from
// packages/workbench-ui/src/skills-page.tsx: a new Skill starts as a draft (`load_mode: on_demand`), a
// built-in one is copied before it is changed, and enabling publishes the draft as the next version.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../l10n/app_localizations.dart';
import 'session.dart';

final skillsProvider = AsyncNotifierProvider.autoDispose<SkillsNotifier, SkillList>(SkillsNotifier.new);

class SkillsNotifier extends AsyncNotifier<SkillList> {
  @override
  Future<SkillList> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
    try {
      return await ref.read(apiProvider).skills.getWorkspacesSkills(ws: ws);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }
}

/// A built-in rule: copied, never changed.
bool isBuiltin(SkillListItem s) => s.provenance == SkillListItemProvenance.official;

/// 正在用在哪 (skills-page.tsx placesOf): projects the caller sees by name, the others counted.
String skillPlaces(SkillListItem s, L l) {
  final u = s.usedIn;
  final names = s.usage.map((x) => x.projectName).join(l.obListSep);
  final hidden = u.projects - s.usage.length;
  final places = [
    if (s.everywhere)
      l.skUseEverywhere
    else if (names.isNotEmpty)
      hidden > 0 ? l.skUseProjectsMore(hidden, names) : l.skUseProjects(names)
    else if (hidden > 0)
      l.skUseProjectsN(hidden),
    for (final x in u.stages)
      switch (x) {
        'triage' => l.skUseStageTriage,
        'layout' => l.skUseStageLayout,
        'colleague' => l.skUseStageColleague,
        'routine' => l.skUseStageRoutine,
        'same' => l.skUseStageSame,
        'second_review' => l.skUseStageSecondReview,
        'learning' => l.skUseStageLearning,
        _ => x,
      },
    if (u.workflows > 0) l.skUseWorkflows(u.workflows),
    if (u.schedules > 0) l.skUseSchedules(u.schedules),
  ];
  return places.isEmpty ? l.skUseNone : places.join(' · ');
}

/// One Skill as its editor holds it; null while it is a new one not saved yet.
final skillProvider = AsyncNotifierProvider.autoDispose.family<SkillNotifier, SkillDetail?, String?>(SkillNotifier.new);

class SkillNotifier extends AsyncNotifier<SkillDetail?> {
  SkillNotifier(this.id);
  final String? id;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<SkillDetail?> build() async {
    if (id == null) return null;
    try {
      return await ref.read(apiProvider).skills.getWorkspacesSkillsBySid(ws: _ws, sid: id!);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  Future<SkillDetail> _put(Future<SkillDetail> Function(CcApi api) f) async {
    try {
      final d = await f(ref.read(apiProvider));
      state = AsyncData(d);
      ref.invalidate(skillsProvider);
      return d;
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 保存: the draft of this Skill, or a new draft Skill.
  /// [lessons]：AI 写进这一版的那几条，启用以后它们不再单独带上；空 = 还是原来那几条
  Future<SkillDetail> save({
    required String name,
    required String description,
    required String body,
    List<String>? lessons,
  }) {
    final d = state.value;
    final desc = description.trim();
    if (d == null) {
      return _put(
        (api) => api.skills.postWorkspacesSkills(
          ws: _ws,
          body: CreateSkillRequest(
            name: name.trim(),
            description: desc,
            summary: desc.isEmpty ? null : (desc.length > 120 ? desc.substring(0, 120) : desc),
            body: body,
            loadMode: CreateSkillRequestLoadMode.onDemand,
            draft: true,
            origin: const CreateSkillRequestOrigin(via: CreateSkillRequestOriginVia.online),
          ),
        ),
      );
    }
    return _put(
      (api) => api.skills.putWorkspacesSkillsBySidDraft(
        ws: _ws,
        sid: d.id,
        body: SaveSkillDraftRequest(name: name.trim(), description: desc, body: body, rev: d.rev, lessonIds: lessons),
      ),
    );
  }

  /// 复制一份来改: the caller's own copy of a built-in rule.
  Future<SkillDetail> copy(String sid) => _put((api) => api.skills.postWorkspacesSkillsBySidCopy(ws: _ws, sid: sid));

  /// 启用到项目: turns the Skill on in [on] and off in [off]; rounds running now keep their versions. The draft goes
  /// out as the next version when something is turned on, or when nothing changes: then it is only published.
  Future<SkillDetail> rollout({required List<String> on, required List<String> off}) {
    final d = state.value!;
    return _put(
      (api) => api.skills.postWorkspacesSkillsBySidRollout(
        ws: _ws,
        sid: d.id,
        body: SkillRolloutRequest(
          rev: d.rev,
          publishDraft: d.draft != null && (on.isNotEmpty || off.isEmpty) ? true : null,
          projects: [
            for (final p in on) Projects(projectId: p, enabled: true),
            for (final p in off) Projects(projectId: p, enabled: false),
          ],
        ),
      ),
    );
  }
}

/// A line of the difference between two texts (skill-text.ts DiffLine).
typedef TextLine = ({String kind, String text, int no});

/// Line diff of two texts (longest common subsequence), in the newer text's order (skill-text.ts lineDiff).
List<TextLine> lineDiff(String before, String after) {
  final a = before.split('\n');
  final b = after.split('\n');
  final n = a.length;
  final m = b.length;
  final lcs = List.generate(n + 1, (_) => List.filled(m + 1, 0));
  for (var i = n - 1; i >= 0; i--) {
    for (var j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] == b[j]
          ? lcs[i + 1][j + 1] + 1
          : (lcs[i + 1][j] > lcs[i][j + 1] ? lcs[i + 1][j] : lcs[i][j + 1]);
    }
  }
  final out = <TextLine>[];
  var i = 0;
  var j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] == b[j]) {
      out.add((kind: 'same', text: b[j], no: j + 1));
      i++;
      j++;
    } else if (j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      out.add((kind: 'add', text: b[j], no: j + 1));
      j++;
    } else {
      out.add((kind: 'del', text: a[i], no: i + 1));
      i++;
    }
  }
  // a changed line reads better as the old line followed by the new one
  for (var k = 0; k + 1 < out.length; k++) {
    if (out[k].kind == 'add' && out[k + 1].kind == 'del') {
      final x = out[k];
      out[k] = out[k + 1];
      out[k + 1] = x;
    }
  }
  return out;
}
