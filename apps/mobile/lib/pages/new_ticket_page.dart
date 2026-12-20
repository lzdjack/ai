// Manual ticket creation page (01 §10.18, 06 §17.1 #1, 定稿图 `移动端-工单-确认验收检查与手动建单` screen 3).
// Opened from the top-right 「+」 button on the ticket list. Returns the newly created ticket ID on success.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

class NewTicketPage extends ConsumerStatefulWidget {
  const NewTicketPage({super.key});

  @override
  ConsumerState<NewTicketPage> createState() => _NewTicketPageState();
}

class _NewTicketPageState extends ConsumerState<NewTicketPage> {
  final _title = TextEditingController();
  final _steps = TextEditingController();
  final _titleFocus = FocusNode();
  final _stepsFocus = FocusNode();

  List<ProjectRow> _projects = const [];
  var _loadingProjects = true;
  String? _projectId;

  /// projects a ticket can be fixed in (a read-write repo: the readiness `code` item, as on PC)
  Set<String> _ready = const {};

  /// each project's test environment, where Bot reproduces the problem
  Map<String, EnvironmentRow?> _envs = const {};

  List<ProjectFixer> _fixers = const [];
  var _loadingFixers = false;
  String? _assigneeId;

  var _kind = CreateTicketRequestKind.bug;
  var _priority = CreateTicketRequestPriority.p1;
  var _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _title.addListener(() => setState(() {}));
    _titleFocus.addListener(() => setState(() {}));
    _stepsFocus.addListener(() => setState(() {}));
    _loadProjects();
  }

  @override
  void dispose() {
    _title.dispose();
    _steps.dispose();
    _titleFocus.dispose();
    _stepsFocus.dispose();
    super.dispose();
  }

  Future<void> _loadProjects() async {
    final ws = ref.read(authProvider).workspaceId;
    if (ws == null) return;
    setState(() {
      _loadingProjects = true;
      _error = null;
    });
    try {
      final api = ref.read(apiProvider).projects;
      final res = await api.getWorkspacesProjects(ws: ws);
      final facts = await Future.wait(
        res.items.map(
          (p) => Future.wait<Object>([
            api.getWorkspacesProjectsByIdReadiness(ws: ws, id: p.id),
            api.getWorkspacesProjectsByIdEnvironments(ws: ws, id: p.id),
          ]),
        ),
      );
      if (!mounted) return;
      final ready = <String>{};
      final envs = <String, EnvironmentRow?>{};
      for (final (i, p) in res.items.indexed) {
        final readiness = facts[i][0] as ProjectReadiness;
        final env = facts[i][1] as EnvironmentList;
        if (readiness.items.any((x) => x.key == ProjectReadinessItemKey.code && x.ok)) ready.add(p.id);
        envs[p.id] = env.items.where((e) => e.envTier == 'test_gate').firstOrNull;
      }
      final first = res.items.where((p) => ready.contains(p.id)).firstOrNull;
      setState(() {
        _projects = res.items;
        _ready = ready;
        _envs = envs;
        _projectId = first?.id;
        _loadingProjects = false;
      });
      if (first != null) await _loadFixers(first.id);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      setState(() {
        _loadingProjects = false;
        _error = f.offline ? L.of(context).mLoginServerDown : f.message;
      });
    }
  }

  Future<void> _loadFixers(String projectId) async {
    final ws = ref.read(authProvider).workspaceId;
    if (ws == null) return;
    final meId = ref.read(authProvider).me?.id;
    setState(() {
      _loadingFixers = true;
      _fixers = const [];
      _assigneeId = null;
    });
    try {
      final res = await ref.read(apiProvider).projects.getWorkspacesProjectsByIdFixers(ws: ws, id: projectId);
      if (!mounted || _projectId != projectId) return;
      final self = res.items.where((x) => x.userId == meId).firstOrNull;
      setState(() {
        _fixers = res.items;
        _assigneeId = (self ?? res.items.firstOrNull)?.userId;
        _loadingFixers = false;
      });
    } on Object {
      if (!mounted || _projectId != projectId) return;
      setState(() => _loadingFixers = false);
    }
  }

  void _selectProject(String id) {
    if (_projectId == id) return;
    setState(() => _projectId = id);
    _loadFixers(id);
  }

  bool get _canSubmit => !_submitting && _projectId != null && _title.text.trim().isNotEmpty;

  Future<void> _submit() async {
    if (!_canSubmit) return;
    final ws = ref.read(authProvider).workspaceId;
    if (ws == null) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      final res = await ref
          .read(apiProvider)
          .projects
          .postWorkspacesProjectsByIdTickets(
            ws: ws,
            id: _projectId!,
            body: CreateTicketRequest(
              title: _title.text.trim(),
              body: _steps.text.trim(),
              priority: _priority,
              kind: _kind,
              assigneeUserId: _assigneeId,
            ),
          );
      ref.invalidate(ticketsProvider);
      if (mounted) Navigator.of(context).pop(res.id);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      final l = L.of(context);
      setState(() => _error = l.ticketActionFailed(f.offline ? l.mLoginServerDown : f.message));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _pickFixer() async {
    if (_fixers.isEmpty) return;
    final meId = ref.read(authProvider).me?.id;
    final picked = await showCupertinoModalPopup<String>(
      context: context,
      builder: (_) => _FixerSheet(fixers: _fixers, selected: _assigneeId, meId: meId),
    );
    if (picked != null && mounted) setState(() => _assigneeId = picked);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final me = ref.watch(authProvider).me;
    final selectedFixer = _fixers.where((x) => x.userId == _assigneeId).firstOrNull;
    final fixerName = selectedFixer?.name ?? me?.displayName ?? '';
    final isMe = selectedFixer != null ? selectedFixer.userId == me?.id : true;
    final env = _projectId == null ? null : _envs[_projectId];

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.mkCancel,
            title: l.mNewTitle,
            trailing: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: _canSubmit ? _submit : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch, minWidth: 44),
                child: Align(
                  alignment: Alignment.centerRight,
                  child: _submitting
                      ? const CupertinoActivityIndicator()
                      : Text(
                          l.ticketCreateSubmitShort,
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: _canSubmit ? c.inkBlue : c.text3,
                          ),
                        ),
                ),
              ),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
              children: [
                Text(l.mNewSub, style: TextStyle(fontSize: 13, color: c.text2, height: 1.45)),
                const SizedBox(height: 14),
                _FieldLabel(l.wbNewProject),
                if (_loadingProjects)
                  const Padding(padding: EdgeInsets.symmetric(vertical: 10), child: CupertinoActivityIndicator())
                else if (_projects.isEmpty)
                  Text(l.ticketCreateNoProjects, style: TextStyle(fontSize: 14, color: c.text3))
                else
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final p in _projects)
                        _ChoicePill(
                          label: _ready.contains(p.id) ? l.wbNewProjectReady(p.name) : l.wbNewProjectNoRepo(p.name),
                          selected: p.id == _projectId,
                          onTap: _ready.contains(p.id) ? () => _selectProject(p.id) : null,
                        ),
                    ],
                  ),
                const SizedBox(height: 16),
                _FieldLabel(l.ticketCreateKind),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    _ChoicePill(
                      label: l.ticketCreateKindBugShort,
                      selected: _kind == CreateTicketRequestKind.bug,
                      onTap: () => setState(() => _kind = CreateTicketRequestKind.bug),
                    ),
                    _ChoicePill(
                      label: l.ticketCreateKindRequirementShort,
                      selected: _kind == CreateTicketRequestKind.requirement,
                      onTap: () => setState(() => _kind = CreateTicketRequestKind.requirement),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                _FieldLabel(l.mNewPriority),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final (p, label) in [
                      (CreateTicketRequestPriority.p1, l.wbNewPriorityP1),
                      (CreateTicketRequestPriority.p2, l.wbNewPriorityP2),
                      (CreateTicketRequestPriority.p3, l.wbNewPriorityP3),
                    ])
                      _ChoicePill(label: label, selected: _priority == p, onTap: () => setState(() => _priority = p)),
                  ],
                ),
                const SizedBox(height: 16),
                CcGlass(
                  raised: true,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
                  child: Column(
                    children: [
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: _fixers.isEmpty ? null : _pickFixer,
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: 50),
                          child: Row(
                            children: [
                              Text(l.mNewFixer, style: TextStyle(fontSize: 15, color: c.text)),
                              const Spacer(),
                              if (_loadingFixers)
                                const CupertinoActivityIndicator()
                              else if (fixerName.isNotEmpty) ...[
                                CcAvatar(name: fixerName.characters.first, size: 24),
                                const SizedBox(width: 8),
                                Text(
                                  isMe ? l.wbNewMe(fixerName) : fixerName,
                                  style: TextStyle(fontSize: 15, color: c.text2),
                                ),
                                if (_fixers.length > 1) ...[
                                  const SizedBox(width: 6),
                                  Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                                ],
                              ],
                            ],
                          ),
                        ),
                      ),
                      Container(height: 1, color: c.hair),
                      ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 50),
                        child: Row(
                          children: [
                            Text(l.wbNewEnv, style: TextStyle(fontSize: 15, color: c.text)),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Text(
                                env?.name ?? l.wbNewEnvNone,
                                textAlign: TextAlign.right,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 15, color: env == null ? c.text3 : c.text2),
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 16),
                _FieldLabel(l.wbNewTicketTitle),
                _BoxField(controller: _title, focusNode: _titleFocus, placeholder: l.wbNewTicketTitle, maxLines: 1),
                const SizedBox(height: 16),
                _FieldLabel(l.wbNewSteps),
                _BoxField(
                  controller: _steps,
                  focusNode: _stepsFocus,
                  placeholder: l.wbNewStepsPlaceholder,
                  minLines: 4,
                  maxLines: 7,
                ),
                if (_error != null) ...[
                  const SizedBox(height: 14),
                  CcToast(
                    icon: CupertinoIcons.exclamationmark_circle_fill,
                    iconColor: c.inkRed,
                    text: _error!,
                    danger: true,
                  ),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 2, bottom: 8),
    child: Text(
      text,
      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: context.cc.text2),
    ),
  );
}

class _ChoicePill extends StatelessWidget {
  const _ChoicePill({required this.label, required this.selected, required this.onTap});
  final String label;
  final bool selected;

  /// null: can't be picked (shown dimmed)
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final pill = GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: AnimatedContainer(
        duration: CcDur.fast,
        height: 36,
        padding: const EdgeInsets.symmetric(horizontal: 14),
        decoration: BoxDecoration(
          color: selected ? tint(c.blue, .14) : c.fill,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: selected ? tint(c.blue, .45) : const Color(0x00000000)),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              label,
              style: TextStyle(
                fontSize: 14,
                fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                color: selected ? c.inkBlue : c.text2,
              ),
            ),
          ],
        ),
      ),
    );
    return onTap == null ? Opacity(opacity: .5, child: pill) : pill;
  }
}

class _BoxField extends StatelessWidget {
  const _BoxField({
    required this.controller,
    required this.focusNode,
    required this.placeholder,
    this.minLines = 1,
    this.maxLines = 1,
  });
  final TextEditingController controller;
  final FocusNode focusNode;
  final String placeholder;
  final int minLines;
  final int maxLines;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final focused = focusNode.hasFocus;
    return AnimatedContainer(
      duration: CcDur.base,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      decoration: BoxDecoration(
        color: focused ? c.glass2 : c.well,
        borderRadius: BorderRadius.circular(CcSize.rLg),
        border: Border.all(color: focused ? c.focusRing : c.hair, width: focused ? 1.5 : 1),
        boxShadow: focused ? [BoxShadow(color: c.focusHalo, spreadRadius: 2)] : null,
      ),
      child: CupertinoTextField.borderless(
        controller: controller,
        focusNode: focusNode,
        minLines: minLines,
        maxLines: maxLines,
        padding: EdgeInsets.zero,
        placeholder: placeholder,
        placeholderStyle: TextStyle(fontSize: 15.5, color: c.text3, height: 1.45),
        style: TextStyle(fontSize: 15.5, color: c.text, height: 1.45),
        cursorColor: c.focusRing,
      ),
    );
  }
}

class _FixerSheet extends StatelessWidget {
  const _FixerSheet({required this.fixers, required this.selected, required this.meId});
  final List<ProjectFixer> fixers;
  final String? selected;
  final String? meId;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.ticketCreatePickFixer,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(44, 32),
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l.mkCancel, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ],
        ),
        const SizedBox(height: 10),
        CcGlass(
          raised: true,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
          child: Column(
            children: [
              for (final (i, f) in fixers.indexed) ...[
                if (i > 0) Container(height: 1, color: c.hair),
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => Navigator.of(context).pop(f.userId),
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(minHeight: 54),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Row(
                        children: [
                          CcAvatar(name: f.name.characters.first, size: 30),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Text(
                              f.userId == meId ? l.wbNewMe(f.name) : f.name,
                              style: TextStyle(
                                fontSize: 15.5,
                                fontWeight: f.userId == selected ? FontWeight.w600 : FontWeight.w400,
                                color: c.text,
                              ),
                            ),
                          ),
                          Text(l.ticketCreateOpenCount(f.openCount), style: TextStyle(fontSize: 13, color: c.text3)),
                          const SizedBox(width: 8),
                          SizedBox(
                            width: 18,
                            child: f.userId == selected
                                ? Icon(CupertinoIcons.checkmark_alt, size: 17, color: c.inkBlue)
                                : null,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(height: 10),
        Text(
          l.ticketCreateFixersHint,
          textAlign: TextAlign.center,
          style: TextStyle(fontSize: 12, color: c.text3),
        ),
        const SizedBox(height: 6),
      ],
    );
  }
}
