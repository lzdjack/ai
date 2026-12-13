// 组织与成员 on the phone (定稿图 `移动端-组织与成员`, 07 M3f): a read-only view of departments and members,
// 停用并交接 and 待确认归属. Changing the organisation itself stays on the PC (设置 → 成员与身份).
// Rules from packages/workbench-ui/src/org-dialogs.tsx (DeactivateDialog) and fixer-dialog.tsx.
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

@immutable
class OrgView {
  const OrgView({
    required this.members,
    required this.units,
    required this.roles,
    required this.projects,
    required this.issues,
    required this.connectors,
    required this.canManage,
  });
  final List<Member> members;
  final List<OrgUnitRow> units;
  final List<RoleRow> roles;
  final List<ProjectRow> projects;

  /// 待确认归属: reports whose assignee matched nobody, still open
  final List<IdentityIssueRow> issues;
  final List<ConnectorRow> connectors;

  /// 停用并交接 needs `core:members:manage`
  final bool canManage;

  String projectName(String id) => projects.where((p) => p.id == id).firstOrNull?.name ?? '';
  String unitName(String? id) => units.where((u) => u.id == id).firstOrNull?.name ?? '';
  String connectorName(String id) => connectors.where((x) => x.id == id).firstOrNull?.name ?? '';

  /// the member's main department (org-dialogs.tsx primaryUnit)
  String? primaryUnit(Member m) =>
      (m.orgUnits.where((u) => u.isPrimary).firstOrNull ?? m.orgUnits.firstOrNull)?.orgUnitId;

  List<Member> inUnit(String? unitId) =>
      unitId == null ? members : members.where((m) => m.orgUnits.any((u) => u.orgUnitId == unitId)).toList();

  /// who can take over from [m]: the other active members
  List<Member> successors(Member m) =>
      members.where((x) => x.status == MemberStatus.active && x.userId != m.userId).toList();
}

final orgProvider = AsyncNotifierProvider.autoDispose<OrgNotifier, OrgView>(OrgNotifier.new);

class OrgNotifier extends AsyncNotifier<OrgView> {
  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<OrgView> build() async {
    ref.watch(authProvider.select((a) => a.workspaceId));
    final api = ref.read(apiProvider);
    final ws = _ws;
    try {
      final (members, units, roles, projects, issues, connectors, detail) = await (
        api.members.getWorkspacesMembers(ws: ws),
        api.orgUnits.getWorkspacesOrgUnits(ws: ws),
        api.roles.getWorkspacesRoles(ws: ws),
        api.projects.getWorkspacesProjects(ws: ws),
        api.identityIssues.getWorkspacesIdentityIssues(ws: ws),
        api.connectors.getWorkspacesConnectors(ws: ws),
        api.workspaces.getWorkspaces(ws: ws),
      ).wait;
      return OrgView(
        members: members.items,
        units: units.items,
        roles: roles.items,
        projects: projects.items,
        issues: issues.items.where((i) => i.status == IdentityIssueRowStatus.open).toList(),
        connectors: connectors.items,
        canManage: detail.actions.manageMembers.allowed,
      );
    } on ParallelWaitError<dynamic, dynamic> catch (e) {
      final first = (e.errors as List).whereType<AsyncError>().firstOrNull?.error ?? e;
      throw ApiFailure.from(first);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 停用并交接: everything of theirs goes to [successorId] and they are signed out everywhere.
  Future<void> deactivate(String userId, String successorId) async {
    try {
      await ref
          .read(apiProvider)
          .members
          .postWorkspacesMembersByUserDeactivate(
            ws: _ws,
            user: userId,
            body: DeactivateMemberRequest(successorUserId: successorId),
          );
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    ref.invalidateSelf();
  }

  /// 待确认归属: the external person is [userId] from now on; a report with no assignee names them for
  /// this ticket only (fixer-dialog.tsx: no id to remember).
  Future<void> assign(IdentityIssueRow issue, String userId) async {
    final body = issue.externalId == null
        ? ResolveIdentityIssueRequestResolveIdentityIssueRequestTempOverride(
            action: ResolveIdentityIssueRequestTempOverrideAction.tempOverride,
            userId: userId,
          )
        : ResolveIdentityIssueRequestResolveIdentityIssueRequestBind(
            action: ResolveIdentityIssueRequestBindAction.bind,
            userId: userId,
          );
    try {
      await ref
          .read(apiProvider)
          .identityIssues
          .postWorkspacesIdentityIssuesByIdResolve(ws: _ws, id: issue.id, body: body);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
    ref.invalidateSelf();
  }
}

/// What a member still has open, read before they are deactivated.
final handoverProvider = FutureProvider.autoDispose.family<MemberHandover, String>((ref, userId) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  try {
    return await ref.read(apiProvider).members.getWorkspacesMembersByUserHandover(ws: ws, user: userId);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});
