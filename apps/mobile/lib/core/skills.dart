// Skills on the phone (定稿图 `移动端-Skills与设置` screens 1–2, 07 M3f): the list (我的 + 平台内置), and a
// Skill's draft, picked up where the PC left it, saved, then 启用到项目. Rules from
// packages/workbench-ui/src/skills-page.tsx: a new Skill starts as a draft (`load_mode: on_demand`), a
// built-in one is copied before it is changed, and enabling publishes the draft as the next version.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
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
  Future<SkillDetail> save({
    required String name,
    required SaveSkillDraftRequestKind kind,
    required String description,
    required String body,
  }) {
    final d = state.value;
    final desc = description.trim();
    if (d == null) {
      return _put(
        (api) => api.skills.postWorkspacesSkills(
          ws: _ws,
          body: CreateSkillRequest(
            name: name.trim(),
            kind: kind == SaveSkillDraftRequestKind.verify
                ? CreateSkillRequestKind.verify
                : CreateSkillRequestKind.coding,
            description: desc,
            summary: desc.isEmpty ? null : (desc.length > 120 ? desc.substring(0, 120) : desc),
            body: body,
            loadMode: CreateSkillRequestLoadMode.onDemand,
            draft: true,
            origin: const Origin(via: Via.online),
          ),
        ),
      );
    }
    return _put(
      (api) => api.skills.putWorkspacesSkillsBySidDraft(
        ws: _ws,
        sid: d.id,
        body: SaveSkillDraftRequest(name: name.trim(), kind: kind, description: desc, body: body, rev: d.rev),
      ),
    );
  }

  /// 复制一份来改: the caller's own copy of a built-in rule.
  Future<SkillDetail> copy(String sid) => _put((api) => api.skills.postWorkspacesSkillsBySidCopy(ws: _ws, sid: sid));

  /// 启用到项目: publishes the draft as the next version where something is turned on, and turns the
  /// Skill on in [on] and off in [off]; rounds running now keep their versions.
  Future<SkillDetail> rollout({required List<String> on, required List<String> off}) {
    final d = state.value!;
    return _put(
      (api) => api.skills.postWorkspacesSkillsBySidRollout(
        ws: _ws,
        sid: d.id,
        body: SkillRolloutRequest(
          rev: d.rev,
          publishDraft: d.draft != null && on.isNotEmpty ? true : null,
          projects: [
            for (final p in on) Projects(projectId: p, enabled: true),
            for (final p in off) Projects(projectId: p, enabled: false),
          ],
        ),
      ),
    );
  }
}
