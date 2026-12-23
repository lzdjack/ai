// 谁能用上 (定稿图 `移动端-插件推荐发布与安装策略` screen 3; 06 §12.6 第 3 条): 成员自己在市场里装, or 替这些人装好 for
// the roles and departments chosen; what the plugin asks for, which no existing role gets by itself. Saved with
// `PUT …/modules/:id/install-policy`, as the computer's PolicyDialog (packages/workbench-ui/src/plugin-install.tsx).
// From the install sheet it only picks: the policy goes with the install.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/market.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'market_detail_page.dart' show failText;
import 'market_page.dart' show sourceTag;

class InstallPolicyPage extends ConsumerStatefulWidget {
  const InstallPolicyPage({super.key, required this.id, this.pick, this.back});
  final String id;

  /// set when installing: the policy so far; 保存 hands the choice back instead of saving it
  final InstallPolicy? pick;

  /// the back label when it is not 插件详情
  final String? back;

  @override
  ConsumerState<InstallPolicyPage> createState() => _InstallPolicyPageState();
}

class _InstallPolicyPageState extends ConsumerState<InstallPolicyPage> {
  InstallPolicy? _v;
  var _busy = false;
  String? _error;

  InstallPolicy _now(ModuleRow m) => _v ?? widget.pick ?? m.installPolicy ?? everybody;

  void _set(InstallPolicy v) => setState(() => _v = v);

  Future<void> _choose(ModuleRow m, Audience a) async {
    final l = L.of(context);
    final v = _now(m);
    InstallPolicy flip(InstallPolicy v, {String? role, String? unit}) => InstallPolicy(
      mode: v.mode,
      roleIds: role == null
          ? v.roleIds
          : (v.roleIds.contains(role) ? (v.roleIds.toList()..remove(role)) : [...v.roleIds, role]),
      departmentIds: unit == null
          ? v.departmentIds
          : (v.departmentIds.contains(unit) ? (v.departmentIds.toList()..remove(unit)) : [...v.departmentIds, unit]),
    );
    final next = await showCupertinoModalPopup<InstallPolicy>(
      context: context,
      builder: (context) {
        Widget item(String name, IconData icon, bool on, InstallPolicy Function() to) => CupertinoActionSheetAction(
          onPressed: () => Navigator.of(context).pop(to()),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 16),
              const SizedBox(width: 6),
              Text(name),
              if (on) ...[const SizedBox(width: 6), const Icon(CupertinoIcons.checkmark_alt, size: 16)],
            ],
          ),
        );
        return CupertinoActionSheet(
          title: Text(l.mMkPick),
          actions: [
            for (final d in a.departments)
              item(d.name, CupertinoIcons.person_2, v.departmentIds.contains(d.id), () => flip(v, unit: d.id)),
            for (final r in a.roles)
              item(roleName(r, l), CupertinoIcons.person, v.roleIds.contains(r.id), () => flip(v, role: r.id)),
          ],
          cancelButton: CupertinoActionSheetAction(
            onPressed: () => Navigator.of(context).pop(),
            child: Text(l.mkCancel),
          ),
        );
      },
    );
    if (next != null) _set(next);
  }

  Future<void> _save(ModuleRow m) async {
    final v = _now(m);
    if (widget.pick != null) return Navigator.of(context).pop(v);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(marketRowProvider(widget.id).notifier).setPolicy(m, v);
      if (mounted) Navigator.of(context).pop();
    } on Object catch (e) {
      if (mounted) setState(() => _error = failText(e, L.of(context)));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final m = ref.watch(marketRowProvider(widget.id)).value;
    final a = ref.watch(audienceProvider).value ?? const Audience(roles: [], departments: []);
    final back = widget.back ?? l.mMkDetail;
    if (m == null) {
      return CcPushedPage(
        child: Column(
          children: [
            CcNavBar(back: back, title: l.mkPolicyTitle),
            const Expanded(child: Center(child: CupertinoActivityIndicator())),
          ],
        ),
      );
    }
    final v = _now(m);
    InstallPolicy mode(InstallPolicyMode x) =>
        InstallPolicy(mode: x, roleIds: v.roleIds, departmentIds: v.departmentIds);
    final chips = Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Wrap(
        spacing: 6,
        runSpacing: 6,
        children: [
          for (final id in v.departmentIds)
            if (a.departments.where((d) => d.id == id).firstOrNull case final d?)
              CcChip(label: d.name, icon: CupertinoIcons.person_2, on: true, onTap: () => _choose(m, a)),
          for (final id in v.roleIds)
            if (a.roles.where((r) => r.id == id).firstOrNull case final r?)
              CcChip(label: roleName(r, l), icon: CupertinoIcons.person, on: true, onTap: () => _choose(m, a)),
          CcChip(label: l.ikCdAdd, onTap: () => _choose(m, a)),
        ],
      ),
    );
    final none = v.roleIds.isEmpty && v.departmentIds.isEmpty;
    Widget held() => Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        chips,
        if (none)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(l.mkPolicyNoneAll, style: TextStyle(fontSize: 12, color: c.text3)),
          ),
      ],
    );
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(back: back, title: l.mkPolicyTitle),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom + 20),
                  children: [
                    Row(
                      children: [
                        CcPluginMark(moduleId: m.id, name: m.name, svg: m.icon, size: 40),
                        const SizedBox(width: 12),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                m.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                              ),
                              const SizedBox(height: 3),
                              ?sourceTag(m, l),
                            ],
                          ),
                        ),
                      ],
                    ),
                    CcSection(l.mMkPolicyLead),
                    CcOption(
                      on: v.mode == InstallPolicyMode.self,
                      title: l.mkPolicySelf,
                      sub: l.mkPolicySelfSub,
                      onTap: () => _set(mode(InstallPolicyMode.self)),
                      child: v.mode == InstallPolicyMode.self ? held() : null,
                    ),
                    const SizedBox(height: 8),
                    CcOption(
                      on: v.mode != InstallPolicyMode.self,
                      title: l.mkPolicyAuto,
                      sub: l.mkPolicyAutoSub,
                      onTap: () => _set(mode(InstallPolicyMode.auto)),
                      child: v.mode != InstallPolicyMode.self ? held() : null,
                    ),
                    CcSection(l.mMkPerms, note: l.mkInstPermsSub),
                    CcCard(
                      children: [
                        if (m.permissions.isEmpty)
                          _Perm(name: l.mkPermNone, kind: null)
                        else
                          for (final p in m.permissions)
                            _Perm(
                              name: p.name,
                              kind: readsOnly(m, p) ? l.ownMcpRead : l.mkCapsWrite,
                              high: p.riskLevel == ModulePermissionRowRiskLevel.high ? l.mkPermHigh : null,
                            ),
                      ],
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(2, 8, 2, 0),
                      child: Text(l.mMkPermsFoot, style: TextStyle(fontSize: 12, color: c.text3, height: 1.5)),
                    ),
                    if (_error != null) CcErrorText(_error!),
                  ],
                ),
              ),
            ],
          ),
          Positioned(
            left: 0,
            right: 0,
            bottom: 0,
            child: CcDock(
              child: CcPrimaryButton(
                label: l.mkPolicySave,
                busy: _busy,
                onPressed: m.manage.allowed ? () => _save(m) : null,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// `.mkv`: a permission and whether it only reads.
class _Perm extends StatelessWidget {
  const _Perm({required this.name, required this.kind, this.high});
  final String name;
  final String? kind;
  final String? high;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return SizedBox(
      height: 46,
      child: Row(
        children: [
          Expanded(
            child: Text(
              name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 13,
                fontWeight: kind == null ? FontWeight.w400 : FontWeight.w600,
                color: kind == null ? c.text3 : c.text,
              ),
            ),
          ),
          if (high != null) ...[CcTag(high!, tone: CcTagTone.red), const SizedBox(width: 6)],
          if (kind != null) Text(kind!, style: TextStyle(fontSize: 12, color: c.text3)),
        ],
      ),
    );
  }
}
