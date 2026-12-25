// 哪里不对？ (01 §10.21, 06 §16.20.1 第 29～30 条; 定稿图 `移动端-新建工单-说一句` screen 1): a few words, a
// picture or a recording, and it is the AI's; 自己填更多 for who already knows where, how urgent, who and in which
// environment. Without network (定稿图 `移动端-离线-新建工单` screens 1, 4) it waits on the phone with its files
// (core/outbox.dart), and one that was turned down is written anew here (去改).
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/attachments.dart';
import '../core/new_ticket.dart';
import '../core/outbox.dart';
import '../core/push.dart' show newUuid;
import '../core/request.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'attachment_parts.dart';
import 'outbox_parts.dart';

/// at most this much is said (core-protocol REQUEST_TEXT_MAX)
const _textMax = 4000;

/// Pops with the report once it is handed over; with nothing when it was kept on the phone, or left.
class NewTicketPage extends ConsumerStatefulWidget {
  const NewTicketPage({super.key, this.edit});

  /// 去改: one that waits on the phone
  final Queued? edit;

  @override
  ConsumerState<NewTicketPage> createState() => _NewTicketPageState();
}

/// the environment it is to be reproduced in; null: by tests alone
typedef _Env = ({String? code});

class _NewTicketPageState extends ConsumerState<NewTicketPage> {
  final _text = TextEditingController();
  final _focus = FocusNode();

  /// 自己填更多 is open
  var _more = false;

  /// null: not read yet
  NewTicketChoices? _choices;
  String? _choicesError;

  /// each null until chosen: the AI finds it out
  String? _placeId;
  RequestFieldsPriority? _priority;
  String? _fixerId;
  _Env? _env;

  List<ProjectFixer> _fixers = const [];
  var _busy = false;
  String? _error;

  /// the files of the one written before are being read
  var _restoring = false;

  /// its id, made here: sent again when no answer came, it is taken once
  late final _id = widget.edit?.id ?? newUuid();

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
    _focus.addListener(() => setState(() {}));
    if (widget.edit != null) unawaited(_restore(widget.edit!));
    unawaited(_loadChoices());
  }

  @override
  void dispose() {
    _text.dispose();
    _focus.dispose();
    super.dispose();
  }

  Future<void> _restore(Queued x) async {
    final request = x.draft!.request;
    _text.text = request['text'] as String? ?? '';
    if (request['fields'] case final Map<String, Object?> raw) {
      final f = RequestFields.fromJson(raw);
      _placeId = f.projectId;
      _priority = f.priority;
      _fixerId = f.assigneeUserId;
      if (raw.containsKey('repro_env_code')) _env = (code: f.reproEnvCode);
      _more = true;
    }
    _restoring = true;
    try {
      final was = await ref.read(outboxProvider.notifier).filesOf(x);
      final files = [
        for (final (:file, :at) in was)
          (
            file: file.file,
            name: file.name,
            type: file.type,
            size: file.size,
            read: at.openRead,
            bytes: file.picture ? await at.readAsBytes() : null,
          ),
      ];
      if (!mounted) return;
      ref.read(newFilesProvider.notifier).restore(files);
      if (was.length < x.draft!.files.length) setState(() => _error = L.of(context).mOfflineFileGone);
    } finally {
      if (mounted) setState(() => _restoring = false);
    }
  }

  Future<void> _loadChoices() async {
    try {
      final got = await ref.read(newTicketFormProvider).choices();
      if (!mounted) return;
      setState(() {
        _choices = got;
        _choicesError = null;
      });
      // it can't be fixed there any more
      if (_placeId != null && !got.ready.contains(_placeId)) _choosePlace(null);
      if (_placeId != null) await _loadFixers(_placeId!);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      setState(() => _choicesError = f.offline ? L.of(context).mOfflineNoChoices : f.message);
    }
  }

  Future<void> _loadFixers(String place) async {
    try {
      final got = await ref.read(newTicketFormProvider).fixers(place);
      if (!mounted || _placeId != place) return;
      setState(() {
        _fixers = got;
        if (!got.any((x) => x.userId == _fixerId)) _fixerId = null;
      });
    } on Object {
      // the row keeps what goes without choosing
    }
  }

  void _choosePlace(String? id) {
    if (_placeId == id) return;
    setState(() {
      _placeId = id;
      _fixerId = null;
      _env = null;
      _fixers = const [];
    });
    if (id != null) unawaited(_loadFixers(id));
  }

  List<EnvironmentRow> get _envs => _choices?.envs[_placeId] ?? const [];

  /// words or a file; a file that did not go up is tried again or taken off first
  bool _canSubmit(NewFiles files) =>
      !_busy &&
      !_restoring &&
      (_text.text.trim().isNotEmpty || files.items.isNotEmpty) &&
      files.failed == 0 &&
      !files.sending;

  Future<void> _submit() async {
    if (!_canSubmit(ref.read(newFilesProvider))) return;
    final ws = ref.read(authProvider).workspaceId;
    if (ws == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    final request = requestBody(
      id: _id,
      text: _text.text.trim(),
      fields: RequestFields(
        projectId: _placeId,
        priority: _priority,
        assigneeUserId: _fixerId,
        reproEnvCode: _env?.code,
      ),
      withoutEnv: _env != null && _env!.code == null,
    );
    try {
      if (!ref.read(onlineProvider)) return await _keep(request);
      final files = await ref.read(newFilesProvider.notifier).sendAll();
      if (!mounted) return;
      if (files == null) {
        // the network went as they were sent: it waits with them; one the server turned down is shown
        final failed = ref.read(newFilesProvider).items.map((x) => x.failed).nonNulls;
        if (failed.every((x) => x.offline)) await _keep(request);
        return;
      }
      final res = await ref.read(newTicketFormProvider).send(ws, request, files);
      if (widget.edit != null) await ref.read(outboxProvider.notifier).remove(_id);
      ref.invalidate(openRequestsProvider);
      ref.invalidate(ticketsProvider);
      if (mounted) Navigator.of(context).pop(res);
    } on Object catch (e) {
      if (!mounted) return;
      final f = ApiFailure.from(e);
      if (f.offline) return await _keep(request);
      setState(() => _error = f.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Without network: it waits on the phone, files and all, and the list shows it (core/outbox.dart).
  Future<void> _keep(Map<String, Object?> request) async {
    final l = L.of(context);
    final files = ref.read(newFilesProvider.notifier).toKeep();
    final title = titleOfRequest(l, request['text']! as String, [for (final x in files) x.name]);
    final refused = await ref.read(outboxProvider.notifier).putTicket(title, request, files);
    if (!mounted) return;
    if (refused == null) return Navigator.of(context).pop();
    setState(() => _error = keepRefusal(l, refused));
  }

  Future<void> _pick<T>(
    String title,
    List<({T value, String label, String? sub})> options,
    T now,
    ValueChanged<T> on,
  ) async {
    _focus.unfocus();
    final picked = await showCupertinoModalPopup<({T value})>(
      context: context,
      builder: (_) => _PickSheet<T>(title: title, options: options, now: now),
    );
    if (picked != null && mounted) setState(() => on(picked.value));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final files = ref.watch(newFilesProvider);
    final can = _canSubmit(files);
    final online = ref.watch(onlineProvider);
    final focused = _focus.hasFocus;

    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(
            back: l.mkCancel,
            title: l.requestTitle,
            trailing: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: can ? _submit : null,
              child: ConstrainedBox(
                constraints: const BoxConstraints(minHeight: CcSize.mTouch, minWidth: CcSize.mTouch),
                child: Align(
                  alignment: Alignment.centerRight,
                  child: Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: _busy
                        ? const CupertinoActivityIndicator()
                        : Text(
                            online ? l.requestSubmit : l.mOfflineKeep,
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: FontWeight.w600,
                              color: can ? c.inkBlue : c.text3,
                            ),
                          ),
                  ),
                ),
              ),
            ),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(18, 2, 18, 40),
              children: [
                if (!online) ...[
                  CcPill(icon: CupertinoIcons.wifi_slash, iconColor: c.inkOrange, text: l.mOfflineNew),
                  const SizedBox(height: 12),
                ],
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: _focus.requestFocus,
                  child: AnimatedContainer(
                    duration: CcDur.base,
                    constraints: const BoxConstraints(minHeight: 196),
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: focused ? c.glass2 : c.well,
                      borderRadius: BorderRadius.circular(CcSize.rLg),
                      border: Border.all(color: focused ? c.focusRing : c.hair),
                      boxShadow: focused ? [BoxShadow(color: c.focusHalo, spreadRadius: 3)] : null,
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        CupertinoTextField.borderless(
                          controller: _text,
                          focusNode: _focus,
                          autofocus: widget.edit == null,
                          readOnly: _busy,
                          minLines: 1,
                          maxLines: 12,
                          maxLength: _textMax,
                          padding: EdgeInsets.zero,
                          placeholder: l.requestPlaceholder,
                          placeholderStyle: TextStyle(fontSize: 16, color: c.text3, height: 1.6),
                          style: TextStyle(fontSize: 16, color: c.text, height: 1.6),
                          cursorColor: c.focusRing,
                        ),
                        NewFileThumbs(busy: _busy),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                NewFileTools(busy: _busy || _restoring),
                if (_error != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 12, 4, 0),
                    child: Text(_error!, style: TextStyle(fontSize: 13, color: c.inkRed, height: 1.55)),
                  )
                else if (!online)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(4, 12, 4, 0),
                    child: Text(l.mOfflineAuto, style: TextStyle(fontSize: 13, color: c.text3, height: 1.55)),
                  ),
                const SizedBox(height: 6),
                GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTap: () => setState(() => _more = !_more),
                  child: Container(
                    constraints: const BoxConstraints(minHeight: CcSize.mTouch),
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Row(
                      children: [
                        Text(l.requestMore, style: TextStyle(fontSize: 14, color: c.text3)),
                        const SizedBox(width: 4),
                        Icon(_more ? CupertinoIcons.chevron_up : CupertinoIcons.chevron_down, size: 13, color: c.text3),
                      ],
                    ),
                  ),
                ),
                if (_more) ..._fields(l, c),
              ],
            ),
          ),
        ],
      ),
    );
  }

  /// 自己填更多: four things, each of which goes without
  List<Widget> _fields(L l, CcColors c) {
    final got = _choices;
    if (got == null) {
      return [
        if (_choicesError == null)
          const Padding(padding: EdgeInsets.symmetric(vertical: 10), child: CupertinoActivityIndicator())
        else
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Text(_choicesError!, style: TextStyle(fontSize: 13, color: c.text3, height: 1.55)),
          ),
      ];
    }
    final me = ref.watch(authProvider).me;
    final ready = [
      for (final p in got.projects)
        if (got.ready.contains(p.id)) p,
    ];
    // the one who says it looks at the result, unless they may not fix there (request-dialog.tsx `mine`)
    final mine = _fixers.isEmpty || _fixers.any((x) => x.userId == me?.id);
    final anyone = mine ? l.requestMe(me?.displayName ?? '') : l.requestFReviewerAuto;
    final testEnv = _envs.where((e) => e.envTier == 'test_gate').firstOrNull?.name ?? l.requestFEnvAuto;
    String priority(RequestFieldsPriority? p) => switch (p) {
      RequestFieldsPriority.p1 => l.requestFPriorityP1,
      RequestFieldsPriority.p2 => l.requestFPriorityP2,
      RequestFieldsPriority.p3 => l.requestFPriorityP3,
      _ => l.requestFPriorityAuto,
    };
    return [
      CcCard(
        children: [
          _FieldRow(
            label: l.requestFPlace,
            value: ready.where((p) => p.id == _placeId).firstOrNull?.name ?? l.requestFPlaceAuto,
            onTap: ready.isEmpty
                ? null
                : () => _pick<String?>(
                    l.requestFPlace,
                    [
                      (value: null, label: l.requestFPlaceAuto, sub: null),
                      for (final p in ready) (value: p.id, label: p.name, sub: null),
                    ],
                    _placeId,
                    _choosePlace,
                  ),
          ),
          _FieldRow(
            label: l.requestFPriority,
            value: priority(_priority),
            onTap: () => _pick<RequestFieldsPriority?>(
              l.requestFPriority,
              [
                for (final p in [null, RequestFieldsPriority.p1, RequestFieldsPriority.p2, RequestFieldsPriority.p3])
                  (value: p, label: priority(p), sub: null),
              ],
              _priority,
              (p) => _priority = p,
            ),
          ),
          _FieldRow(
            label: l.requestFReviewer,
            value: _fixers.where((x) => x.userId == _fixerId).firstOrNull?.name ?? anyone,
            // who may is known once the place is
            onTap: _fixers.isEmpty
                ? null
                : () => _pick<String?>(
                    l.requestFReviewer,
                    [
                      (value: null, label: anyone, sub: null),
                      for (final x in _fixers)
                        if (!mine || x.userId != me?.id)
                          (value: x.userId, label: x.name, sub: l.ticketCreateOpenCount(x.openCount)),
                    ],
                    _fixerId,
                    (x) => _fixerId = x,
                  ),
          ),
          _FieldRow(
            label: l.requestFEnv,
            value: _env == null
                ? testEnv
                : _env!.code == null
                ? l.requestFEnvNone
                : _envs.where((e) => e.envCode == _env!.code).firstOrNull?.name ?? _env!.code!,
            onTap: _envs.isEmpty
                ? null
                : () => _pick<_Env?>(
                    l.requestFEnv,
                    [
                      (value: null, label: testEnv, sub: null),
                      for (final e in _envs)
                        (
                          value: (code: e.envCode),
                          label: e.name,
                          sub: e.envTier == 'production'
                              ? l.wbNewEnvReadonly
                              : e.entryUrl.replaceFirst(RegExp('^https?://'), ''),
                        ),
                      (value: (code: null), label: l.requestFEnvNone, sub: null),
                    ],
                    _env,
                    (x) => _env = x,
                  ),
          ),
        ],
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
        child: Text(l.requestFNote, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
      ),
    ];
  }
}

/// One of 自己填更多: what it is, and what it is now.
class _FieldRow extends StatelessWidget {
  const _FieldRow({required this.label, required this.value, required this.onTap});
  final String label;
  final String value;

  /// null: nothing to choose from yet
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 50),
        child: Row(
          children: [
            Text(label, style: TextStyle(fontSize: 15, color: c.text)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                value,
                textAlign: TextAlign.right,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 15, color: onTap == null ? c.text3 : c.text2),
              ),
            ),
            if (onTap != null) ...[
              const SizedBox(width: 6),
              Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ],
        ),
      ),
    );
  }
}

class _PickSheet<T> extends StatelessWidget {
  const _PickSheet({required this.title, required this.options, required this.now});
  final String title;
  final List<({T value, String label, String? sub})> options;
  final T now;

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
                title,
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: c.text),
              ),
            ),
            CupertinoButton(
              padding: EdgeInsets.zero,
              minimumSize: const Size(CcSize.mTouch, 32),
              onPressed: () => Navigator.of(context).pop(),
              child: Text(l.mkClose, style: TextStyle(fontSize: 15, color: c.text2)),
            ),
          ],
        ),
        const SizedBox(height: 10),
        CcCard(
          children: [
            for (final x in options)
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => Navigator.of(context).pop((value: x.value)),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 50),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          x.label,
                          style: TextStyle(
                            fontSize: 15.5,
                            fontWeight: x.value == now ? FontWeight.w600 : FontWeight.w400,
                            color: c.text,
                          ),
                        ),
                      ),
                      if (x.sub != null) ...[
                        const SizedBox(width: 8),
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 160),
                          child: Text(
                            x.sub!,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 13, color: c.text3),
                          ),
                        ),
                      ],
                      const SizedBox(width: 8),
                      SizedBox(
                        width: 18,
                        child: x.value == now ? Icon(CupertinoIcons.checkmark_alt, size: 17, color: c.inkBlue) : null,
                      ),
                    ],
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 6),
      ],
    );
  }
}
