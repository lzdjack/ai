// Manual ticket creation page (01 §10.18, 06 §17.1 #1 #17, 定稿图 `移动端-工单-确认验收检查与手动建单` screen 3,
// `移动端-手动建单-环境与附件`).
// Opened from the top-right 「+」 button on the ticket list. Returns the newly created ticket ID on success. Without
// network (定稿图 `移动端-离线-新建工单`) the ticket waits on the phone with its files (core/outbox.dart).
import 'dart:convert';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/new_ticket.dart';
import '../core/outbox.dart';
import '../core/push.dart' show newUuid;
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'attachment_parts.dart';
import 'outbox_parts.dart';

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

  /// each project's environments, in its own order
  Map<String, List<EnvironmentRow>> _envs = const {};

  /// projects whose Bot runs on a model that may see pictures
  Set<String> _seeing = const {};

  /// where Bot reproduces the problem; not chosen: the project's first test environment
  ({EnvironmentRow? env})? _envChoice;

  List<ProjectFixer> _fixers = const [];
  var _loadingFixers = false;
  String? _assigneeId;

  var _kind = CreateTicketRequestKind.bug;
  var _priority = CreateTicketRequestPriority.p1;
  var _submitting = false;
  String? _error;

  /// without network, and the projects were never read on this phone
  var _unread = false;

  /// the ticket's id, made here: sent again when no answer came, the ticket is made once
  final _id = newUuid();

  @override
  void initState() {
    super.initState();
    _title.addListener(() => setState(() {}));
    _steps.addListener(() => setState(() {}));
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
      final got = await ref.read(newTicketFormProvider).choices();
      if (!mounted) return;
      final first = got.projects.where((p) => got.ready.contains(p.id)).firstOrNull;
      setState(() {
        _projects = got.projects;
        _ready = got.ready;
        _envs = got.envs;
        _seeing = got.seeing;
        _projectId = first?.id;
        _loadingProjects = false;
      });
      if (first != null) await _loadFixers(first.id);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      setState(() {
        _loadingProjects = false;
        _unread = f.offline;
        _error = f.offline ? null : f.message;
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
      final fixers = await ref.read(newTicketFormProvider).fixers(projectId);
      if (!mounted || _projectId != projectId) return;
      final self = fixers.where((x) => x.userId == meId).firstOrNull;
      setState(() {
        _fixers = fixers;
        _assigneeId = (self ?? fixers.firstOrNull)?.userId;
        _loadingFixers = false;
      });
    } on Object {
      if (!mounted || _projectId != projectId) return;
      setState(() => _loadingFixers = false);
    }
  }

  void _selectProject(String id) {
    if (_projectId == id) return;
    setState(() {
      _projectId = id;
      _envChoice = null;
    });
    _loadFixers(id);
  }

  List<EnvironmentRow> get _projectEnvs => _envs[_projectId] ?? const [];

  /// null: reproduced by tests alone
  EnvironmentRow? get _env =>
      _envChoice == null ? _projectEnvs.where((e) => e.envTier == 'test_gate').firstOrNull : _envChoice!.env;

  /// a title, and words or a file; a file that did not go up is tried again or taken off first
  bool _canSubmit(NewFiles files) =>
      !_submitting &&
      _projectId != null &&
      _title.text.trim().isNotEmpty &&
      (_steps.text.trim().isNotEmpty || files.items.isNotEmpty) &&
      files.failed == 0 &&
      !files.sending;

  Future<void> _submit() async {
    if (!_canSubmit(ref.read(newFilesProvider))) return;
    final ws = ref.read(authProvider).workspaceId;
    if (ws == null) return;
    setState(() {
      _submitting = true;
      _error = null;
    });
    final project = _projectId!;
    final env = _env;
    final request = CreateTicketRequest(
      id: _id,
      title: _title.text.trim(),
      body: _steps.text.trim(),
      priority: _priority,
      kind: _kind,
      assigneeUserId: _assigneeId,
      reproEnvCode: env?.envCode,
      reproWithoutEnv: env == null && _projectEnvs.isNotEmpty ? true : null,
    );
    try {
      if (!ref.read(onlineProvider)) return await _keep(project, request);
      final files = await ref.read(newFilesProvider.notifier).sendAll(project);
      if (!mounted) return;
      if (files == null) {
        // the network went as they were sent: the ticket waits with them; one the server turned down is shown
        final failed = ref.read(newFilesProvider).items.map((x) => x.failed).nonNulls;
        if (failed.every((x) => x.offline)) await _keep(project, request);
        return;
      }
      final res = await ref
          .read(apiProvider)
          .projects
          .postWorkspacesProjectsByIdTickets(
            ws: ws,
            id: project,
            body: CreateTicketRequest.fromJson({
              ...jsonDecode(jsonEncode(request)) as Map<String, Object?>,
              if (files.isNotEmpty) 'attachment_ids': files,
            }),
          );
      ref.invalidate(ticketsProvider);
      if (mounted) Navigator.of(context).pop(res.id);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      if (f.offline) return await _keep(project, request);
      setState(() => _error = L.of(context).ticketActionFailed(f.message));
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  /// Without network: it waits on the phone, files and all, and the list shows it (core/outbox.dart).
  Future<void> _keep(String project, CreateTicketRequest request) async {
    final files = ref.read(newFilesProvider.notifier).toKeep(project);
    final refused = await ref.read(outboxProvider.notifier).putTicket(project, request, files);
    if (!mounted) return;
    if (refused == null) return Navigator.of(context).pop();
    setState(() => _error = keepRefusal(L.of(context), refused));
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

  Future<void> _pickEnv() async {
    final picked = await showCupertinoModalPopup<({EnvironmentRow? env})>(
      context: context,
      builder: (_) => _EnvSheet(envs: _projectEnvs, selected: _env),
    );
    if (picked != null && mounted) setState(() => _envChoice = picked);
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final files = ref.watch(newFilesProvider);
    final canSubmit = _canSubmit(files);
    final online = ref.watch(onlineProvider);
    final me = ref.watch(authProvider).me;
    final selectedFixer = _fixers.where((x) => x.userId == _assigneeId).firstOrNull;
    final fixerName = selectedFixer?.name ?? me?.displayName ?? '';
    final isMe = selectedFixer != null ? selectedFixer.userId == me?.id : true;
    final hasEnvs = _projectEnvs.isNotEmpty;
    final env = _env;

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.mkCancel,
            title: l.mNewTitle,
            trailing: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: canSubmit ? _submit : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch, minWidth: 44),
                child: Align(
                  alignment: Alignment.centerRight,
                  child: _submitting
                      ? const CupertinoActivityIndicator()
                      : Text(
                          online ? l.ticketCreateSubmitShort : l.mOfflineKeep,
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w600,
                            color: canSubmit ? c.inkBlue : c.text3,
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
                if (online)
                  Text(l.mNewSub, style: TextStyle(fontSize: 13, color: c.text2, height: 1.45))
                else
                  CcPill(icon: CupertinoIcons.wifi_slash, iconColor: c.inkOrange, text: l.mOfflineNew),
                const SizedBox(height: 14),
                _FieldLabel(l.wbNewProject),
                if (_loadingProjects)
                  const Padding(padding: EdgeInsets.symmetric(vertical: 10), child: CupertinoActivityIndicator())
                else if (_projects.isEmpty)
                  Text(
                    _unread ? l.mOfflineNoChoices : l.ticketCreateNoProjects,
                    style: TextStyle(fontSize: 14, color: c.text3, height: 1.45),
                  )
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
                      GestureDetector(
                        behavior: HitTestBehavior.opaque,
                        onTap: hasEnvs ? _pickEnv : null,
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: 50),
                          child: Row(
                            children: [
                              Text(l.wbNewEnv, style: TextStyle(fontSize: 15, color: c.text)),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Text(
                                  env?.name ?? (hasEnvs ? l.wbNewEnvOff : l.wbNewEnvNone),
                                  textAlign: TextAlign.right,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(fontSize: 15, color: hasEnvs ? c.text2 : c.text3),
                                ),
                              ),
                              if (hasEnvs) ...[
                                const SizedBox(width: 6),
                                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
                              ],
                            ],
                          ),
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
                const SizedBox(height: 16),
                _FieldLabel(l.wbNewFiles, note: l.mNewFilesNote(attachmentsPerMessage, files.items.length)),
                NewFilesField(projectId: _projectId, seen: _seeing.contains(_projectId), busy: _submitting),
                const SizedBox(height: 10),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2),
                  child: Text(l.mNewFoot, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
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
  const _FieldLabel(this.text, {this.note});
  final String text;

  /// at the right
  final String? note;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 2, bottom: 8),
    child: Row(
      children: [
        Expanded(
          child: Text(
            text,
            style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: context.cc.text2),
          ),
        ),
        if (note != null) Text(note!, style: TextStyle(fontSize: 12, color: context.cc.text3)),
      ],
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

/// Where Bot reproduces the problem: every environment of the project, or none.
class _EnvSheet extends StatelessWidget {
  const _EnvSheet({required this.envs, required this.selected});
  final List<EnvironmentRow> envs;
  final EnvironmentRow? selected;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    Widget row(EnvironmentRow? e) => GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => Navigator.of(context).pop((env: e)),
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 58),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Text(
                    e?.name ?? l.wbNewEnvOff,
                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.text),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    e == null ? l.wbNewEnvOffHint : e.entryUrl.replaceFirst(RegExp('^https?://'), ''),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: c.text3),
                  ),
                ],
              ),
            ),
            if (e?.envTier == 'production') ...[
              const SizedBox(width: 8),
              CcTag(l.wbNewEnvReadonly, tone: CcTagTone.orange),
            ],
            if (e?.id == selected?.id) ...[
              const SizedBox(width: 8),
              Icon(CupertinoIcons.checkmark_alt, size: 18, color: c.inkBlue),
            ],
          ],
        ),
      ),
    );
    return CcSheet(
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                l.wbNewEnv,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(44, 32),
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l.mkClose, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ],
        ),
        Text(l.mNewEnvSub, style: TextStyle(fontSize: 12, color: c.text3)),
        const SizedBox(height: 12),
        CcGlass(
          raised: true,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4),
          child: Column(
            children: [
              for (final (i, e) in envs.indexed) ...[if (i > 0) Container(height: 1, color: c.hair), row(e)],
            ],
          ),
        ),
        const SizedBox(height: 10),
        CcGlass(raised: true, padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 4), child: row(null)),
        const SizedBox(height: 6),
      ],
    );
  }
}
