// 导入 Skill on the phone (01 §13.2b): a .md / .txt file, a file link of a connected code source, or pasted text.
// The rules are the PC's: `readImport` and `similarity` from packages/workbench-ui/src/skill-text.ts, `maskSecrets`
// from packages/core-protocol/src/skills.ts (the server masks again before it keeps anything), and what is sent from
// ImportDialog in packages/workbench-ui/src/skills-page.tsx.
import 'dart:convert';
import 'dart:typed_data';

import 'package:file_selector/file_selector.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';
import 'skills.dart';

/// what a Skill's text, name and purpose may hold (CreateSkillRequest)
const skillBodyChars = 20000;
const skillNameChars = 40;
const skillDescChars = 200;

/// What a masked secret becomes (core-protocol SECRET_MASK).
const secretMask = '********';

final _secretValue = RegExp(
  r'((?:密码|口令|password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*(?:是|为)?\s*[:：=]\s*)(\S+)',
  caseSensitive: false,
);
final _accountPair = RegExp(
  r'((?:测试账号|账号|帐号|账户|account|用户名|username|login)\s*[:：]?\s*[\w.@+-]+\s*(?:\/|:|：)\s*)(\S+)',
  caseSensitive: false,
);

/// Lines that look like an account's password or a key: the text with their values masked, and their 1-based numbers.
({String text, List<int> lines}) maskSecrets(String text) {
  final lines = <int>[];
  String keep(Match m) => m[2] == secretMask ? m[0]! : '${m[1]}$secretMask';
  final out = text.split('\n').indexed.map((x) {
    final (i, line) = x;
    var next = line.replaceAllMapped(_secretValue, keep);
    if (next == line) next = line.replaceAllMapped(_accountPair, keep);
    if (next != line) lines.add(i + 1);
    return next;
  }).toList();
  return (text: out.join('\n'), lines: lines);
}

String _cut(String s, int n) => s.length > n ? s.substring(0, n) : s;

/// The name from the first heading, the purpose from the first paragraph that is not a heading.
({String name, String description}) readImport(String text) {
  final lines = text.split('\n');
  final heading = lines.where(RegExp(r'^#{1,6}\s+\S').hasMatch).firstOrNull;
  final name = heading?.replaceFirst(RegExp(r'^#{1,6}\s+'), '').trim() ?? '';
  final para = <String>[];
  for (final raw in lines) {
    final l = raw.trim();
    if (l.isEmpty || RegExp(r'^#{1,6}\s').hasMatch(l)) {
      if (para.isNotEmpty) break;
      continue;
    }
    if (para.isEmpty && RegExp(r'^([-*+]|\d+[.)])\s').hasMatch(l)) continue;
    para.add(l);
  }
  return (name: _cut(name, skillNameChars), description: _cut(para.join(' '), skillDescChars));
}

Set<String> _grams(String s) {
  final t = s.replaceAll(RegExp(r'\s+'), '');
  return {for (var i = 0; i + 1 < t.length; i++) t.substring(i, i + 2)};
}

/// How alike two texts are, 0–1 (shared character pairs over all pairs).
double similarity(String a, String b) {
  final x = _grams(a);
  final y = _grams(b);
  if (x.isEmpty || y.isEmpty) return 0;
  final both = x.where(y.contains).length;
  return both / (x.length + y.length - both);
}

/// The caller's own Skill this text is most like, when alike enough to be offered as its next version (SIMILAR_AT).
SkillListItem? similarSkill(String text, List<SkillListItem> all) {
  if (text.trim().isEmpty) return null;
  SkillListItem? best;
  var top = 0.45;
  for (final s in all) {
    if (!s.editable) continue;
    final score = similarity(text, s.draft?.body ?? s.latest.body);
    if (score >= top && (best == null || score > top)) {
      best = s;
      top = score;
    }
  }
  return best;
}

/// A file as the phone's file browser gave it; [read] opens it.
typedef PickedFile = ({String name, int size, Future<Uint8List> Function() read});

/// Picks one file; null when the browser was closed. Any text file can be tapped, the page tells .md / .txt apart.
final skillFilePickerProvider = Provider<Future<PickedFile?> Function()>(
  (ref) => () async {
    // Android knows no type for .md on many phones, so nothing is greyed out there
    const text = XTypeGroup(uniformTypeIdentifiers: ['public.text'], mimeTypes: ['*/*']);
    final f = await openFile(acceptedTypeGroups: const [text]);
    return f == null ? null : (name: f.name, size: await f.length(), read: f.readAsBytes);
  },
);

/// Why a picked file cannot be imported.
enum FileRefusal { notText, empty, tooLong, unreadable }

/// The file's text, or why there is none.
Future<({String? text, FileRefusal? refusal})> readSkillFile(PickedFile f) async {
  if (!RegExp(r'\.(md|markdown|txt)$', caseSensitive: false).hasMatch(f.name)) {
    return (text: null, refusal: FileRefusal.notText);
  }
  // UTF-8 takes at most 4 bytes a character: a longer file is not read into memory at all
  if (f.size > skillBodyChars * 4) return (text: null, refusal: FileRefusal.tooLong);
  final String text;
  try {
    text = utf8.decode(await f.read());
  } on Object {
    return (text: null, refusal: FileRefusal.unreadable);
  }
  if (text.trim().isEmpty) return (text: null, refusal: FileRefusal.empty);
  return (text: text, refusal: null);
}

/// Whether the caller may import at all: the right the server asks for (`core:projects:manage`; an owner holds core:*).
final mayImportSkillsProvider = FutureProvider.autoDispose<bool>((ref) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId))!;
  try {
    final d = await ref.read(apiProvider).workspaces.getWorkspaces(ws: ws);
    return d.permissions.contains('core:projects:manage') || d.permissions.contains('core:*');
  } on Object {
    // not known: the server says no if it is no
    return true;
  }
});

// kept: an import still tells the list after the page that asked for it is gone
final skillImportProvider = Provider<SkillImport>(SkillImport.new);

class SkillImport {
  SkillImport(this._ref);
  final Ref _ref;

  Future<T> _call<T>(Future<T> Function(CcApi api, String ws) f) async {
    try {
      return await f(_ref.read(apiProvider), _ref.read(authProvider).workspaceId!);
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// The file a link points to, read by the connector it belongs to; nothing is stored.
  Future<SkillLinkFile> readLink(String url) => _call(
    (api, ws) => api.skills.postWorkspacesSkillsReadLink(
      ws: ws,
      body: ImportSkillLinkRequest(url: url),
    ),
  );

  /// A new Skill of its own, a draft that applies nowhere yet. Returns its id.
  Future<String> create({
    required String name,
    required CreateSkillRequestKind kind,
    required String description,
    required String body,
    required Origin origin,
  }) async {
    final desc = description.trim();
    final d = await _call(
      (api, ws) => api.skills.postWorkspacesSkills(
        ws: ws,
        body: CreateSkillRequest(
          name: name.trim(),
          kind: kind,
          description: desc,
          summary: desc.isEmpty ? null : _cut(desc, 120),
          body: body,
          loadMode: CreateSkillRequestLoadMode.onDemand,
          draft: true,
          origin: origin,
        ),
      ),
    );
    _ref.invalidate(skillsProvider);
    return d.id;
  }

  /// The draft of the Skill it looks like: that one keeps its name and kind.
  Future<String> asVersionOf(String sid, {required String description, required String body}) async {
    final desc = description.trim();
    await _call((api, ws) async {
      final cur = await api.skills.getWorkspacesSkillsBySid(ws: ws, sid: sid);
      return api.skills.putWorkspacesSkillsBySidDraft(
        ws: ws,
        sid: sid,
        body: SaveSkillDraftRequest(
          name: cur.draft?.name ?? cur.name,
          kind: SaveSkillDraftRequestKind.fromJson((cur.draft?.kind.json ?? cur.kind.json)!),
          description: desc.isEmpty ? cur.description : desc,
          body: body,
          rev: cur.rev,
        ),
      );
    });
    _ref.invalidate(skillsProvider);
    return sid;
  }
}
