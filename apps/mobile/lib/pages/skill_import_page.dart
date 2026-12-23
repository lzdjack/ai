// 导入 Skill (定稿图 `移动端-Skills-导入`, 01 §13.2b): where the text comes from (a file, a file link of a connected code
// source, pasted text), what was read out of it, and 导入为草稿，打开编辑. The rules are the PC's ImportDialog
// (packages/workbench-ui/src/skills-page.tsx), see core/skill_import.dart.
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart';
import '../core/skill_import.dart';
import '../core/skills.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';
import 'skills_page.dart' show SkillEditPage, SkillField;

enum _Via { file, link, paste }

/// how many lines the preview shows before 看全文
const _previewLines = 6;

class SkillImportPage extends ConsumerStatefulWidget {
  const SkillImportPage({super.key});

  @override
  ConsumerState<SkillImportPage> createState() => _SkillImportPageState();
}

class _SkillImportPageState extends ConsumerState<SkillImportPage> {
  var _via = _Via.file;
  ({String name, int size, String text})? _file;
  ({String url, SkillLinkFile file})? _linked;
  final _url = TextEditingController();
  final _paste = TextEditingController();
  final _name = TextEditingController();
  final _desc = TextEditingController();
  var _kind = CreateSkillRequestKind.coding;

  /// the Skill this becomes the next version of; null: a Skill of its own
  String? _versionOf;
  bool _all = false;
  bool _reading = false;
  bool _busy = false;

  /// said under the source: nothing could be read
  String? _readError;

  /// said over the button: it was not imported
  ApiFailure? _failed;

  /// the text on the page, its masked form and its look-alike, worked out once per text
  String _raw = '';
  ({String text, List<int> lines}) _masked = (text: '', lines: const []);
  (String, SkillList)? _comparedWith;
  SkillListItem? _similar;

  @override
  void initState() {
    super.initState();
    _paste.addListener(() {
      if (_via == _Via.paste) _take();
    });
    _url.addListener(() => setState(() {}));
    _name.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    for (final t in [_url, _paste, _name, _desc]) {
      t.dispose();
    }
    super.dispose();
  }

  /// The text of the source on screen, and what it says about itself.
  void _take() {
    final text = switch (_via) {
      _Via.file => _file?.text,
      _Via.link => _linked?.file.text,
      _Via.paste => _paste.text,
    };
    final raw = (text ?? '').replaceAll(RegExp(r'\r\n?'), '\n');
    if (raw == _raw) return;
    final r = readImport(raw);
    setState(() {
      _raw = raw;
      _masked = maskSecrets(raw);
      _all = false;
      _failed = null;
      _name.text = r.name;
      _desc.text = r.description;
      if (_via == _Via.link && r.name.isEmpty && _linked != null) {
        final n = _linked!.file.fileName.replaceFirst(RegExp(r'\.[^.]+$'), '');
        _name.text = n.length > skillNameChars ? n.substring(0, skillNameChars) : n;
      }
    });
  }

  String _said(ApiFailure e) => e.offline || e.message.isEmpty ? L.of(context).mLoginServerDown : e.message;

  Future<void> _pick() async {
    final l = L.of(context);
    if (_reading) return;
    setState(() => _reading = true);
    try {
      final f = await ref.read(skillFilePickerProvider)();
      if (f == null) return;
      final r = await readSkillFile(f);
      if (!mounted) return;
      setState(() {
        _file = r.text == null ? null : (name: f.name, size: f.size, text: r.text!);
        _readError = switch (r.refusal) {
          null => null,
          FileRefusal.notText => l.skImpBadFile,
          FileRefusal.empty => l.errorSkillLinkEmpty,
          FileRefusal.tooLong => l.errorSkillLinkTooBig(skillBodyChars),
          FileRefusal.unreadable => l.mSkImpUnreadable,
        };
      });
      _take();
    } on Object {
      // the file browser itself failed (a cloud file that could not be fetched)
      if (mounted) setState(() => _readError = l.mSkImpUnreadable);
    } finally {
      if (mounted) setState(() => _reading = false);
    }
  }

  Future<void> _readLink() async {
    final url = _url.text.trim();
    if (url.isEmpty || _reading) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _reading = true;
      _readError = null;
    });
    try {
      final f = await ref.read(skillImportProvider).readLink(url);
      if (!mounted) return;
      _linked = (url: url, file: f);
    } on ApiFailure catch (e) {
      if (!mounted) return;
      _linked = null;
      _readError = _said(e);
    }
    setState(() => _reading = false);
    _take();
  }

  Future<void> _go() async {
    final to = ref.read(skillImportProvider);
    final sid = _similar != null && _versionOf == _similar!.id ? _versionOf : null;
    setState(() {
      _busy = true;
      _failed = null;
    });
    try {
      final id = sid != null
          ? await to.asVersionOf(sid, description: _desc.text, body: _masked.text)
          : await to.create(
              name: _name.text,
              kind: _kind,
              description: _desc.text,
              body: _masked.text,
              origin: switch (_via) {
                _Via.file => Origin(via: Via.file, fileName: _file!.name),
                _Via.link => Origin(via: Via.link, fileName: _linked!.file.fileName, url: _linked!.url),
                _Via.paste => const Origin(via: Via.paste),
              },
            );
      if (!mounted) return;
      unawaited(Navigator.of(context).pushReplacement(CupertinoPageRoute<void>(builder: (_) => SkillEditPage(id: id))));
    } on ApiFailure catch (e) {
      if (!mounted) return;
      setState(() {
        _busy = false;
        _failed = e;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final list = ref.watch(skillsProvider).value;
    final may = ref.watch(mayImportSkillsProvider).value;
    if (list != null && (_comparedWith?.$1 != _masked.text || !identical(_comparedWith?.$2, list))) {
      _comparedWith = (_masked.text, list);
      _similar = similarSkill(_masked.text, list.items);
    }
    final sources = list?.linkSources ?? const <String>[];
    final read = _raw.trim().isNotEmpty;
    final tooLong = _masked.text.length > skillBodyChars;
    final similar = _similar;
    final version = similar != null && _versionOf == similar.id;
    final ready = read && !tooLong && !_reading && (version || _name.text.trim().isNotEmpty);
    final taken = _failed?.code == 'skill.key_taken';
    final readError = _readError ?? (tooLong ? l.errorSkillLinkTooBig(skillBodyChars) : null);
    return CcPushedPage(
      child: Stack(
        children: [
          Column(
            children: [
              CcNavBar(back: l.skTitle, title: l.skImpTitle),
              Expanded(
                child: may == false
                    ? ListView(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        children: [CcNotice(icon: CupertinoIcons.lock, title: l.mSkImpNoPerm, sub: l.mSkImpNoPermSub)],
                      )
                    : ListView(
                        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                        padding: EdgeInsets.fromLTRB(16, 4, 16, ccDockRoom + (_failed == null ? 0 : 48)),
                        children: [
                          CcSegmented<_Via>(
                            items: [
                              (_Via.file, Text(l.mSkImpFile)),
                              if (sources.isNotEmpty)
                                (
                                  _Via.link,
                                  Text(
                                    sources.length == 1 ? l.mSkImpLink(sources.first) : l.mSkImpLinkAny,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                              (_Via.paste, Text(l.skImpPaste)),
                            ],
                            value: _via,
                            onChanged: (v) {
                              // a file or link still being read belongs to the source it was asked from
                              if (_reading || _busy) return;
                              setState(() {
                                _via = v;
                                _readError = null;
                              });
                              _take();
                            },
                          ),
                          const SizedBox(height: 10),
                          ..._source(l, c),
                          if (readError != null)
                            Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: CcErrorText(readError)),
                          if (read) ...[
                            if (similar != null) ...[
                              CcSection(l.skImpSimilar(similar.name)),
                              CcOption(
                                on: !version,
                                title: l.skImpAsNew,
                                sub: l.mSkImpNewSub,
                                onTap: () => setState(() => _versionOf = null),
                              ),
                              const SizedBox(height: 8),
                              CcOption(
                                on: version,
                                title: l.skImpAsVersion(similar.latest.versionNo + 1),
                                sub: similar.draft != null ? l.mSkImpVersionDraft : l.mSkImpVersionSub,
                                onTap: () => setState(() {
                                  _versionOf = similar.id;
                                  _failed = null;
                                }),
                              ),
                            ],
                            if (!version) ...[
                              CcSection(l.skFName, note: l.mSkImpNameFrom),
                              SkillField(
                                controller: _name,
                                placeholder: l.skFNamePh,
                                maxLength: skillNameChars,
                                error: taken,
                              ),
                              CcSection(l.skFKind),
                              CcSegmented<CreateSkillRequestKind>(
                                items: [
                                  (CreateSkillRequestKind.coding, Text(l.skKindCoding)),
                                  (CreateSkillRequestKind.verify, Text(l.skKindVerify)),
                                  (CreateSkillRequestKind.card, Text(l.skKindCard)),
                                ],
                                value: _kind,
                                onChanged: (k) => setState(() => _kind = k),
                              ),
                            ],
                            CcSection(l.mSkDesc, note: l.mSkImpDescFrom),
                            SkillField(
                              controller: _desc,
                              placeholder: l.skFDescPh,
                              maxLength: skillDescChars,
                              lines: 2,
                            ),
                            ..._preview(l, c),
                          ],
                        ],
                      ),
              ),
            ],
          ),
          if (may != false)
            Positioned(
              left: 0,
              right: 0,
              bottom: 0,
              child: CcDock(
                note: l.skImpNote,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (_failed != null)
                      Padding(
                        padding: const EdgeInsets.fromLTRB(6, 2, 6, 8),
                        child: Row(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Icon(CupertinoIcons.exclamationmark_triangle, size: 15, color: c.inkRed),
                            const SizedBox(width: 6),
                            Expanded(
                              child: Text(_said(_failed!), style: TextStyle(fontSize: 13, color: c.inkRed)),
                            ),
                          ],
                        ),
                      ),
                    CcPrimaryButton(label: l.skImpGo, busy: _busy, onPressed: ready ? _go : null),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  List<Widget> _source(L l, CcColors c) {
    final n = _raw.split('\n').length;
    switch (_via) {
      case _Via.file:
        final f = _file;
        return [
          _Picked(
            icon: CupertinoIcons.doc,
            name: f?.name ?? l.mSkImpPick,
            meta: f == null ? l.mSkImpPickSub(skillBodyChars) : l.mSkImpMeta(n, _size(f.size)),
            read: f != null,
            busy: _reading,
            onTap: _pick,
          ),
        ];
      case _Via.link:
        final can = _url.text.trim().isNotEmpty && !_reading;
        return [
          Row(
            children: [
              Expanded(
                child: SkillField(
                  controller: _url,
                  placeholder: l.skImpLinkPh,
                  maxLength: 1000,
                  keyboardType: TextInputType.url,
                  onSubmitted: (_) => _readLink(),
                ),
              ),
              const SizedBox(width: 8),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: can ? _readLink : null,
                child: Container(
                  height: CcSize.mTouch,
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                  alignment: Alignment.center,
                  decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rLg)),
                  child: Text(
                    _reading ? l.skImpLinkReading : l.skImpLinkRead,
                    style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: can ? c.text : c.text3),
                  ),
                ),
              ),
            ],
          ),
          if (_linked case final x?) ...[
            const SizedBox(height: 10),
            _Picked(
              icon: CupertinoIcons.link,
              name: x.file.fileName,
              meta: l.skImpLinkMeta(n, x.file.path),
              read: true,
            ),
          ],
        ];
      case _Via.paste:
        // its height is kept, so a long text does not push the rest of the page away
        return [SkillField(controller: _paste, placeholder: l.skImpPastePh, lines: 5, maxLines: 5)];
    }
  }

  String _size(int n) => n < 1024 ? '$n B' : '${(n / 1024).round()} KB';

  List<Widget> _preview(L l, CcColors c) {
    final lines = _masked.text.split('\n');
    final more = lines.length > _previewLines;
    final shown = more && !_all ? lines.sublist(0, _previewLines) : lines;
    return [
      Padding(
        padding: const EdgeInsets.fromLTRB(4, 14, 4, 7),
        child: Row(
          children: [
            Expanded(
              child: Text(
                l.skImpPreview,
                style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: c.text2),
              ),
            ),
            Text(
              shown.length < lines.length ? l.skImpPreviewN(shown.length) : l.mSkImpTotal(lines.length),
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w500, color: c.text3),
            ),
            if (more) ...[
              Text(' · ', style: TextStyle(fontSize: 12, color: c.text3)),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: () => setState(() => _all = !_all),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Text(
                    _all ? l.mSkImpLess : l.mSkImpMore,
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
            ],
          ],
        ),
      ),
      Container(
        padding: const EdgeInsets.symmetric(vertical: 6),
        decoration: BoxDecoration(
          color: c.glass2,
          borderRadius: BorderRadius.circular(CcSize.rXl),
          border: Border.all(color: c.stroke),
        ),
        child: Column(
          children: [
            for (final (i, x) in shown.indexed)
              Container(
                color: _masked.lines.contains(i + 1) ? tint(c.orange, .16) : null,
                padding: const EdgeInsets.fromLTRB(0, 2, 10, 2),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      width: 34,
                      child: Text(
                        '${i + 1}',
                        textAlign: TextAlign.right,
                        style: TextStyle(fontFamily: 'Menlo', fontSize: 12, height: 1.5, color: c.text3),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        x,
                        style: x.startsWith('#')
                            ? TextStyle(
                                fontFamily: 'Menlo',
                                fontSize: 12,
                                height: 1.5,
                                color: c.inkPurple,
                                fontWeight: FontWeight.w600,
                              )
                            : TextStyle(fontFamily: 'Menlo', fontSize: 12, height: 1.5, color: c.text),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
      if (_masked.lines.isNotEmpty)
        Container(
          margin: const EdgeInsets.only(top: 8),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
          decoration: BoxDecoration(color: tint(c.orange, .14), borderRadius: BorderRadius.circular(CcSize.rLg)),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Icon(CupertinoIcons.exclamationmark_triangle, size: 14, color: c.inkOrange),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l.skImpMasked(_masked.lines.join(l.obListSep), secretMask),
                  style: TextStyle(fontSize: 12, height: 1.5, color: c.inkOrange),
                ),
              ),
            ],
          ),
        ),
    ];
  }
}

/// The file chosen or read, in its dashed box; before one is chosen, the way to the phone's files.
class _Picked extends StatelessWidget {
  const _Picked({
    required this.icon,
    required this.name,
    required this.meta,
    required this.read,
    this.busy = false,
    this.onTap,
  });
  final IconData icon;
  final String name;
  final String meta;
  final bool read;
  final bool busy;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: busy ? null : onTap,
      child: CustomPaint(
        foregroundPainter: DashedEdge(tint(c.blue, .45), CcSize.rXl, width: 1.5),
        child: Container(
          constraints: const BoxConstraints(minHeight: 56),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: tint(c.blue, .08), borderRadius: BorderRadius.circular(CcSize.rXl)),
          child: Row(
            children: [
              Icon(icon, size: 18, color: c.inkBlue),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      meta,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, color: c.text3),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              if (busy)
                const CupertinoActivityIndicator(radius: 8)
              else if (read)
                CcTag(L.of(context).skImpRead, tone: CcTagTone.green)
              else
                Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ),
        ),
      ),
    );
  }
}
