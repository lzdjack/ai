// 组织与成员 (定稿图 `移动端-组织与成员`, 07 M3f): departments and members read-only, 停用并交接 in a sheet
// (screen 3) and 待确认归属 (screen 2). Rules from packages/workbench-ui/src/org-dialogs.tsx DeactivateDialog.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/e2e.dart';
import '../core/market.dart';
import '../core/org.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'encryption_page.dart';

String _accessName(L l, OrgUnitProjectGrantAccess a) => switch (a) {
  OrgUnitProjectGrantAccess.write => l.orgAccessWrite,
  OrgUnitProjectGrantAccess.read => l.orgAccessRead,
  _ => l.orgAccessNone,
};

/// The member's roles, by name.
List<String> _roleNames(OrgView o, Member m, L l) => [
  for (final k in m.roles)
    if (o.roles.where((r) => r.key == k).firstOrNull case final r?) roleName(r, l),
];

CcTagTone _roleTone(Member m) => m.roles.contains('external_collab')
    ? CcTagTone.orange
    : m.roles.any((k) => k == 'ws_owner' || k == 'ws_admin' || k == 'proj_lead')
    ? CcTagTone.blue
    : CcTagTone.green;

String _failText(L l, Object? e) =>
    e is ApiFailure && !e.offline && e.message.isNotEmpty ? e.message : l.mLoginServerDown;

class OrgPage extends ConsumerStatefulWidget {
  const OrgPage({super.key});

  @override
  ConsumerState<OrgPage> createState() => _OrgPageState();
}

class _OrgPageState extends ConsumerState<OrgPage> {
  /// the department shown; null = everyone. Starts at the caller's own.
  String? _unit;
  bool _picked = false;

  @override
  void initState() {
    super.initState();
    // 设置 keeps the list alive for its badge; who joined or left since shows on each open
    Future.microtask(() => ref.invalidate(orgProvider));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final org = ref.watch(orgProvider);
    final o = org.value;
    final meId = ref.watch(authProvider).me?.id;
    if (o != null && !_picked) {
      final me = o.members.where((m) => m.userId == meId).firstOrNull;
      _unit = me == null ? null : o.primaryUnit(me);
      _picked = true;
    }
    final unit = o?.units.where((u) => u.id == _unit).firstOrNull;
    final rows = o?.inUnit(unit?.id) ?? const <Member>[];
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.setTitle,
            title: l.mOrgTitle,
            trailing: o == null || o.issues.isEmpty
                ? null
                : GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onTap: () =>
                        Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const IssuePage())),
                    child: Text(
                      l.mOrgPending(o.issues.length),
                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w500, color: c.inkBlue),
                    ),
                  ),
          ),
          Expanded(
            child: o == null
                ? Center(
                    child: org.hasError
                        ? CupertinoButton(onPressed: () => ref.invalidate(orgProvider), child: Text(l.mHomeRetry))
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: Row(
                          children: [
                            CcChip(
                              label: l.orgMemFAll(o.members.length),
                              on: unit == null,
                              onTap: () => setState(() => _unit = null),
                            ),
                            for (final u in o.units) ...[
                              const SizedBox(width: 6),
                              CcChip(
                                label: '${u.name} ${o.inUnit(u.id).length}',
                                on: unit?.id == u.id,
                                onTap: () => setState(() => _unit = u.id),
                              ),
                            ],
                          ],
                        ),
                      ),
                      if (unit != null) ...[const SizedBox(height: 12), _UnitCard(unit: unit, org: o)],
                      CcSection(
                        unit == null ? l.mOrgAllMembers(rows.length) : l.mOrgMembers(rows.length),
                        note: o.canManage ? l.mOrgTap : null,
                      ),
                      if (rows.isEmpty)
                        Padding(
                          padding: const EdgeInsets.all(16),
                          child: Text(l.orgMemNone, style: TextStyle(fontSize: 13, color: c.text3)),
                        )
                      else
                        CcCard(
                          children: [
                            for (final m in rows)
                              _MemberRow(
                                member: m,
                                org: o,
                                onTap: o.canManage && m.status == MemberStatus.active && m.userId != meId
                                    ? () => showHandover(context, m)
                                    : null,
                              ),
                          ],
                        ),
                      const SizedBox(height: 12),
                      // 数据加密: how the workspace keeps accounts and tokens, read only here
                      CcGroup(
                        rows: [
                          CcIconRow(
                            icon: CupertinoIcons.lock_shield_fill,
                            color: c.green,
                            label: l.mE2eTitle,
                            value: switch (ref.watch(encryptionProvider).value?.mode) {
                              EncryptionMode.e2e => l.mE2eOn,
                              null => null,
                              _ => l.mE2eOff,
                            },
                            onTap: () =>
                                Navigator.of(context)
                                    .push(CupertinoPageRoute<void>(builder: (_) => const EncryptionPage())),
                          ),
                        ],
                      ),
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                        decoration: BoxDecoration(
                          color: c.glass2,
                          borderRadius: BorderRadius.circular(CcSize.mGroupR),
                          border: Border.all(color: c.stroke),
                        ),
                        child: Text(l.mOrgFoot, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

/// 「{部门} · 部门默认继承 · 只读概览」: the projects the department's members get.
class _UnitCard extends StatelessWidget {
  const _UnitCard({required this.unit, required this.org});
  final OrgUnitRow unit;
  final OrgView org;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final grants = [
      for (final g in unit.defaultPackage.projects)
        if (org.projectName(g.projectId) case final n when n.isNotEmpty) l.orgUnitGrant(_accessName(l, g.access), n),
    ];
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: tint(c.blue, .07),
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: tint(c.blue, .22)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l.mOrgInherit(unit.name),
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: c.text),
                ),
              ),
              CcTag(l.mOrgReadonly, tone: CcTagTone.blue),
            ],
          ),
          const SizedBox(height: 5),
          Text(
            grants.isEmpty ? l.orgUnitNoGrants : '${grants.join(l.orgSep)}（${l.orgUnitNoPersonal}）',
            style: TextStyle(fontSize: 12, color: c.text2, height: 1.55),
          ),
        ],
      ),
    );
  }
}

class _MemberRow extends StatelessWidget {
  const _MemberRow({required this.member, required this.org, this.onTap});
  final Member member;
  final OrgView org;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final m = member;
    final off = m.status == MemberStatus.disabled;
    final role = _roleNames(org, m, l).firstOrNull;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Row(
          children: [
            Opacity(
              opacity: off ? .5 : 1,
              child: CcAvatar(name: m.displayName, size: 38),
            ),
            const SizedBox(width: 11),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          m.displayName,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                        ),
                      ),
                      const SizedBox(width: 7),
                      if (off) CcTag(l.orgMemDisabled) else if (role != null) CcTag(role, tone: _roleTone(m)),
                    ],
                  ),
                  const SizedBox(height: 3),
                  Text(
                    [m.email, if (org.unitName(org.primaryUnit(m)) case final u when u.isNotEmpty) u].join(' · '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            if (onTap != null) ...[
              Text(
                l.mOrgHandover,
                style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkOrange),
              ),
              Icon(CupertinoIcons.chevron_right, size: 14, color: c.text3),
            ] else
              Text(off ? '' : l.mOrgOk, style: TextStyle(fontSize: 14, color: c.text2)),
          ],
        ),
      ),
    );
  }
}

/// 停用并交接 (screen 3).
Future<void> showHandover(BuildContext context, Member m) => showCupertinoModalPopup<void>(
  context: context,
  builder: (_) => _HandoverSheet(member: m),
);

class _HandoverSheet extends ConsumerStatefulWidget {
  const _HandoverSheet({required this.member});
  final Member member;

  @override
  ConsumerState<_HandoverSheet> createState() => _HandoverSheetState();
}

class _HandoverSheetState extends ConsumerState<_HandoverSheet> {
  String? _to;
  bool _busy = false;
  String? _error;

  Future<void> _go(OrgView o) async {
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(orgProvider.notifier).deactivate(widget.member.userId, _to!);
      if (mounted) Navigator.of(context).pop();
    } on ApiFailure catch (e) {
      // 接替人看不到的项目 (error.member.successor_no_access), as on the PC
      final data = e.data;
      final ids = data is Map && data['project_ids'] is List
          ? (data['project_ids'] as List).whereType<String>()
          : const <String>[];
      final names = ids.map(o.projectName).where((n) => n.isNotEmpty).toList();
      setState(() {
        _busy = false;
        _error = [_failText(l, e), if (names.isNotEmpty) l.orgOffUnseen(names.join(l.orgSep))].join();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final m = widget.member;
    final o = ref.watch(orgProvider).value;
    final h = ref.watch(handoverProvider(m.userId));
    final hv = h.value;
    if (o == null) return const SizedBox.shrink();
    final titles = hv == null
        ? const <String>[]
        : [...hv.tickets.map((t) => t.title), ...hv.retests.map((t) => t.title), ...hv.approvals.map((t) => t.title)];
    final settings = hv == null ? 0 : hv.releaseConfigs.length + hv.orgUnits.length;
    final n = titles.length + settings;
    final successor = o.members.where((x) => x.userId == _to).firstOrNull;
    final unit = o.unitName(o.primaryUnit(m));
    return CcSheet(
      children: [
        Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l.mOrgOffTitle(m.displayName),
                    style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700, color: c.text),
                  ),
                  const SizedBox(height: 3),
                  Text(
                    [if (unit.isNotEmpty) unit, l.mOrgOffSub].join(' · '),
                    style: TextStyle(fontSize: 13, color: c.text2),
                  ),
                ],
              ),
            ),
            if (hv != null && n > 0) CcTag(l.mOrgOffN(n), tone: CcTagTone.orange),
          ],
        ),
        const SizedBox(height: 12),
        if (hv == null)
          Padding(
            padding: const EdgeInsets.all(16),
            child: h.hasError ? CcErrorText(_failText(l, h.error)) : const Center(child: CupertinoActivityIndicator()),
          )
        else ...[
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
            decoration: BoxDecoration(
              color: c.fill,
              borderRadius: BorderRadius.circular(CcSize.rXl),
              border: Border.all(color: c.hair),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final t in titles.take(3))
                  Text(
                    t,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text),
                  ),
                Text(
                  n == 0
                      ? l.orgOffNothing
                      : [
                          if (titles.isNotEmpty) l.mOrgOffMoves(titles.length),
                          if (settings > 0) l.orgOffSettings(hv.releaseConfigs.length, hv.orgUnits.length),
                        ].join(),
                  style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                ),
                if (hv.runners.isNotEmpty)
                  Text(
                    l.orgOffStep2Sub(hv.runners.map((r) => r.name).join(l.orgSep)),
                    style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                  ),
              ],
            ),
          ),
          CcSection(l.mOrgOffTo),
          CcCard(
            children: [
              for (final x in o.successors(m))
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => setState(() => _to = x.userId),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    child: Row(
                      children: [
                        CcAvatar(name: x.displayName, size: 36),
                        const SizedBox(width: 11),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                [
                                  x.displayName,
                                  ..._roleNames(o, x, l).take(1),
                                  if (o.unitName(o.primaryUnit(x)) case final u when u.isNotEmpty) u,
                                ].join(' · '),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                              ),
                              const SizedBox(height: 2),
                              Text(x.email, style: TextStyle(fontSize: 12, color: c.text3)),
                            ],
                          ),
                        ),
                        CcRadio(on: _to == x.userId),
                      ],
                    ),
                  ),
                ),
            ],
          ),
          if (_error != null) CcErrorText(_error!),
          const SizedBox(height: 14),
          CcPrimaryButton(
            danger: true,
            icon: CupertinoIcons.shield,
            busy: _busy,
            label: successor == null ? l.orgOffGoPick : l.orgOffGo(successor.displayName),
            onPressed: successor == null ? null : () => _go(o),
          ),
        ],
      ],
    );
  }
}

/// 待确认归属 (screen 2): the first open report whose assignee matched nobody; the next one after it.
class IssuePage extends ConsumerStatefulWidget {
  const IssuePage({super.key});

  @override
  ConsumerState<IssuePage> createState() => _IssuePageState();
}

class _IssuePageState extends ConsumerState<IssuePage> {
  String? _to;
  bool _busy = false;
  String? _error;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final o = ref.watch(orgProvider).value;
    final issue = o?.issues.firstOrNull;
    if (o != null && issue == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) Navigator.of(context).maybePop();
      });
    }
    final platform = issue == null ? '' : o!.connectorName(issue.connectorId);
    final who = issue?.externalDisplay ?? issue?.externalId;
    final name = issue?.externalDisplay?.split(RegExp(r'[（(\s]')).first.trim() ?? '';
    // same-name members first (定稿图: 两位同名研发)
    final people = o == null
        ? const <Member>[]
        : (o.members.where((m) => m.status == MemberStatus.active).toList()..sort(
            (a, b) =>
                (name.isNotEmpty && b.displayName.contains(name) ? 1 : 0) -
                (name.isNotEmpty && a.displayName.contains(name) ? 1 : 0),
          ));
    final picked = people.where((m) => m.userId == _to).firstOrNull;
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(back: l.mOrgBack, title: l.mOrgIssueTitle),
              Expanded(
                child: issue == null
                    ? const Center(child: CupertinoActivityIndicator())
                    : ListView(
                        padding: const EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom),
                        children: [
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                            decoration: BoxDecoration(
                              color: tint(c.orange, .12),
                              borderRadius: BorderRadius.circular(CcSize.mGroupR),
                              border: Border.all(color: tint(c.orange, .30)),
                            ),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(
                                  children: [
                                    Icon(CupertinoIcons.exclamationmark_circle_fill, size: 18, color: c.inkOrange),
                                    const SizedBox(width: 7),
                                    Expanded(
                                      child: Text(
                                        l.mOrgIssueHead(issue.ticketNo),
                                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                                      ),
                                    ),
                                    CcTag(l.mOrgIssueKept, tone: CcTagTone.orange),
                                  ],
                                ),
                                const SizedBox(height: 6),
                                Text(
                                  who == null ? l.mOrgIssueNobody(platform) : l.mOrgIssueBody(platform, who),
                                  style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                                ),
                              ],
                            ),
                          ),
                          CcSection(issue.externalId == null ? l.mOrgIssuePickOnce : l.mOrgIssuePick),
                          CcCard(
                            children: [
                              for (final m in people)
                                GestureDetector(
                                  behavior: HitTestBehavior.opaque,
                                  onTap: () => setState(() => _to = m.userId),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 10),
                                    child: Row(
                                      children: [
                                        CcAvatar(name: m.displayName, size: 38),
                                        const SizedBox(width: 11),
                                        Expanded(
                                          child: Column(
                                            crossAxisAlignment: CrossAxisAlignment.start,
                                            children: [
                                              Text(
                                                [
                                                  m.displayName,
                                                  if (o!.unitName(o.primaryUnit(m)) case final u when u.isNotEmpty) u,
                                                ].join(' · '),
                                                style: TextStyle(
                                                  fontSize: 15,
                                                  fontWeight: FontWeight.w700,
                                                  color: c.text,
                                                ),
                                              ),
                                              const SizedBox(height: 2),
                                              Text(m.email, style: TextStyle(fontSize: 12, color: c.text3)),
                                            ],
                                          ),
                                        ),
                                        CcRadio(on: _to == m.userId),
                                      ],
                                    ),
                                  ),
                                ),
                            ],
                          ),
                          const SizedBox(height: 12),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 11),
                            decoration: BoxDecoration(
                              color: c.glass2,
                              borderRadius: BorderRadius.circular(CcSize.mGroupR),
                              border: Border.all(color: c.stroke),
                            ),
                            child: Text.rich(
                              TextSpan(
                                style: TextStyle(fontSize: 13, color: c.text2, height: 1.55),
                                children: [
                                  TextSpan(
                                    text: l.mOrgIssueRuleB,
                                    style: TextStyle(fontWeight: FontWeight.w700, color: c.text),
                                  ),
                                  TextSpan(
                                    text: issue.externalId == null
                                        ? l.ikFxTempSubNobody
                                        : l.mOrgIssueRule(issue.externalId!),
                                  ),
                                ],
                              ),
                            ),
                          ),
                          if (_error != null) CcErrorText(_error!),
                        ],
                      ),
              ),
            ],
          ),
          if (issue != null)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: CcDock(
                child: CcPrimaryButton(
                  icon: CupertinoIcons.checkmark_alt,
                  busy: _busy,
                  label: picked == null ? l.mOrgIssuePickFirst : l.mOrgIssueGo(picked.displayName),
                  onPressed: picked == null
                      ? null
                      : () async {
                          setState(() {
                            _busy = true;
                            _error = null;
                          });
                          try {
                            await ref.read(orgProvider.notifier).assign(issue, picked.userId);
                            if (mounted) setState(() => _to = null);
                          } on ApiFailure catch (e) {
                            if (mounted) setState(() => _error = _failText(l, e));
                          }
                          if (mounted) setState(() => _busy = false);
                        },
                ),
              ),
            ),
        ],
      ),
    );
  }
}
