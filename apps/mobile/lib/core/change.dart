// A round's change on the phone (定稿图 `移动端-代码与审核` screens 1–2): the round's record, the diff snapshots the
// executor uploaded, the files to go through and what the reviewer marked seen, and the line taken along when the
// round is sent back. Ported from the computer: diff parsing from packages/workbench-ui/src/diff-map.ts, the file
// tree from ticket-code.tsx (useTree), the line's location from review-parts.tsx (locationOf); where they differ,
// the computer is right.
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import 'session.dart';

typedef RoundKey = ({String id, int no});

/// One delivered round: its record, and the reviewer's marks as `<kind>:<key>` changed on the phone since.
final roundProvider = AsyncNotifierProvider.autoDispose.family<RoundNotifier, RoundView, RoundKey>(RoundNotifier.new);

class RoundView {
  const RoundView(this.record, this.seen);
  final RoundRecord record;
  final Set<String> seen;

  /// The files of the delivery (`<repo>/<path>`): what 看完全部改动 counts, as the server does.
  List<String> get files => [
    for (final r in record.repos)
      for (final f in r.files) '${r.repo}/${f.substring(2)}',
  ];

  int get seenCount => files.where((k) => seen.contains('file:$k')).length;
}

class RoundNotifier extends AsyncNotifier<RoundView> {
  RoundNotifier(this.key);
  final RoundKey key;

  String get _ws => ref.read(authProvider).workspaceId!;

  @override
  Future<RoundView> build() async {
    final ws = ref.watch(authProvider.select((a) => a.workspaceId));
    if (ws == null) throw ApiFailure('auth.signed_out', '');
    try {
      final r = await ref.read(apiProvider).tickets.getWorkspacesTicketsByIdRoundsByNo(ws: ws, id: key.id, no: key.no);
      return RoundView(r, r.seen.toSet());
    } on Object catch (e) {
      throw ApiFailure.from(e);
    }
  }

  /// 已看 on a file (`<repo>/<path>`): the caller's own note, and what lets the phone approve L2.
  Future<void> markSeen(String file, bool seen) => _mark(SetReviewMarkKind.file, file, seen);

  /// 已查阅 on a screenshot or a recording, by its evidence name: the caller's own note.
  Future<void> markEvidence(String name, bool seen) => _mark(SetReviewMarkKind.evidence, name, seen);

  Future<void> _mark(SetReviewMarkKind kind, String name, bool seen) async {
    final v = state.requireValue;
    final mark = '${kind.json}:$name';
    state = AsyncData(RoundView(v.record, seen ? {...v.seen, mark} : ({...v.seen}..remove(mark))));
    try {
      await ref
          .read(apiProvider)
          .tickets
          .putWorkspacesTicketsByIdRoundsByNoMarks(
            ws: _ws,
            id: key.id,
            no: key.no,
            body: SetReviewMark(kind: kind, key: name, seen: seen),
          );
    } on Object catch (e) {
      state = AsyncData(v);
      throw ApiFailure.from(e);
    }
  }
}

/// A diff snapshot (an evidence file of JSON), by its evidence id; it never changes.
final diffProvider = FutureProvider.autoDispose.family<DiffSnapshot, String>((ref, id) async {
  final ws = ref.watch(authProvider.select((a) => a.workspaceId));
  if (ws == null) throw ApiFailure('auth.signed_out', '');
  try {
    final res = await ref.read(rawDioProvider).get<Map<String, dynamic>>('/v1/workspaces/$ws/evidence/$id');
    return DiffSnapshot.fromJson(res.data!);
  } on Object catch (e) {
    throw ApiFailure.from(e);
  }
});

/// The client's own Dio, for files the generated client hands back as bytes.
final rawDioProvider = Provider<Dio>((ref) => ref.watch(authProvider.notifier).dio);

/// The code line taken along when the round is sent back (打回 sends one, like the computer).
final attachedProvider = NotifierProvider.autoDispose.family<AttachedNotifier, CodeLocation?, String>(
  AttachedNotifier.new,
);

class AttachedNotifier extends Notifier<CodeLocation?> {
  AttachedNotifier(this.id);
  final String id;

  @override
  CodeLocation? build() => null;

  void set(CodeLocation? l) => state = l;
}

/// Where a reject comment is about, with the file's status for its badge.
class CodeLocation {
  const CodeLocation({
    required this.repo,
    required this.path,
    required this.status,
    this.line,
    this.endLine,
    required this.text,
  });
  final String repo;
  final String path;
  final DiffFileStatus status;

  /// in the fixed file; null for a removed line, whose text says which one
  final int? line;

  /// the last line of the fixed file when several were picked together
  final int? endLine;
  final String text;

  ReviewLocation get wire => ReviewLocation(repo: repo, path: path, line: line, endLine: endLine, text: text);

  /// 「GroupPicker.tsx:49」「GroupPicker.tsx:45–49」 (review-parts.tsx positionOf)
  String get short =>
      '${path.split('/').last}${line == null ? '' : ':$line'}${line != null && endLine != null ? '–$endLine' : ''}';

  @override
  bool operator ==(Object other) =>
      other is CodeLocation &&
      other.repo == repo &&
      other.path == path &&
      other.line == line &&
      other.endLine == endLine &&
      other.text == text;

  @override
  int get hashCode => Object.hash(repo, path, line, endLine, text);
}

CodeLocation locationOf(String repo, String path, DiffFileStatus status, DiffLine l) {
  final t = l.newNo == null ? '- ${l.text.trim()}' : l.text.trim();
  return CodeLocation(
    repo: repo,
    path: path,
    status: status,
    line: l.newNo,
    text: t.length > 500 ? t.substring(0, 500) : t,
  );
}

/// Several lines picked together: from the first line of the fixed file to the last, and their text (review-parts.tsx
/// rangeOf).
CodeLocation rangeOf(String repo, String path, DiffFileStatus status, List<DiffLine> lines) {
  if (lines.length == 1) return locationOf(repo, path, status, lines.first);
  final nos = [for (final l in lines) ?l.newNo];
  final first = nos.firstOrNull;
  final last = nos.lastOrNull;
  final t = lines.map((l) => '${signOf(l)} ${l.text}').join('\n');
  return CodeLocation(
    repo: repo,
    path: path,
    status: status,
    line: first,
    endLine: first != null && last != null && last > first ? last : null,
    text: t.length > 500 ? t.substring(0, 500) : t,
  );
}

/// how a line is written when several are quoted together
String signOf(DiffLine l) => switch (l.kind) {
  LineKind.add => '+',
  LineKind.del => '-',
  LineKind.ctx => ' ',
};

enum DiffBase { base, prev }

enum RepoState { ok, loading, missing, failed, isNew }

/// A file of the round's change; [diff] is null while its snapshot is not there (the delivery still names it).
class ChangeFile {
  const ChangeFile({required this.repo, required this.path, required this.status, this.diff});
  final String repo;
  final String path;
  final DiffFileStatus status;
  final DiffFile? diff;
  String get key => '$repo/$path';
}

class ChangeRepo {
  const ChangeRepo({
    required this.repo,
    required this.from,
    required this.to,
    required this.state,
    required this.files,
  });
  final String repo;
  final String from;
  final String to;
  final RepoState state;
  final List<ChangeFile> files;
}

/// The round's change per repository, against where the fix started or the round before (PC useTree).
List<ChangeRepo> changeTree(RoundRecord r, DiffBase vs, AsyncValue<DiffSnapshot>? Function(String id) snapshot) => [
  for (final x in r.repos) _repoOf(x, vs, snapshot),
];

ChangeRepo _repoOf(RoundRepoChange x, DiffBase vs, AsyncValue<DiffSnapshot>? Function(String id) snapshot) {
  final id = vs == DiffBase.base ? x.baseDiff : x.prevDiff;
  final snap = id == null ? null : snapshot(id);
  final ready = snap?.value;
  final state = ready != null
      ? RepoState.ok
      : snap != null && snap.hasError
      ? RepoState.failed
      : snap != null
      ? RepoState.loading
      : vs == DiffBase.prev && x.prevSha == null
      ? RepoState.isNew
      : RepoState.missing;
  final facts = vs == DiffBase.base ? x.files : const <String>[];
  return ChangeRepo(
    repo: x.repo,
    from: (vs == DiffBase.base ? x.baseSha : x.prevSha) ?? '',
    to: x.headSha,
    state: state,
    files: ready != null
        ? [for (final f in ready.files) ChangeFile(repo: x.repo, path: f.path, status: f.status, diff: f)]
        : [
            for (final f in facts)
              ChangeFile(
                repo: x.repo,
                path: f.substring(2),
                status: f[0] == 'A'
                    ? DiffFileStatus.a
                    : f[0] == 'D'
                    ? DiffFileStatus.d
                    : DiffFileStatus.m,
              ),
          ],
  );
}

enum LineKind { ctx, add, del }

class DiffLine {
  const DiffLine(this.kind, this.oldNo, this.newNo, this.text);
  final LineKind kind;

  /// line number before and after the change; null on the side that does not have the line
  final int? oldNo;
  final int? newNo;
  final String text;
}

class DiffHunk {
  DiffHunk(this.range, this.section);
  final String range;
  final String section;
  final lines = <DiffLine>[];
}

final _hunk = RegExp(r'^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$');

List<DiffHunk> parsePatch(String patch) {
  final out = <DiffHunk>[];
  var a = 0;
  var b = 0;
  // the patch ends with a newline: that is not one more (empty) line
  for (final raw in patch.replaceFirst(RegExp(r'\n$'), '').split('\n')) {
    final h = _hunk.firstMatch(raw);
    if (h != null) {
      a = int.parse(h[1]!);
      b = int.parse(h[2]!);
      out.add(DiffHunk(raw.split('@@')[1].trim(), h[3]!));
      continue;
    }
    if (out.isEmpty || raw.startsWith(r'\')) continue; // "\ No newline at end of file"
    final cur = out.last.lines;
    final text = raw.isEmpty ? '' : raw.substring(1);
    if (raw.startsWith('+')) {
      cur.add(DiffLine(LineKind.add, null, b++, text));
    } else if (raw.startsWith('-')) {
      cur.add(DiffLine(LineKind.del, a++, null, text));
    } else {
      cur.add(DiffLine(LineKind.ctx, a++, b++, text));
    }
  }
  return out;
}

/// Lines to show, or a fold: the hunk's header, and the lines it hides when the snapshot holds them.
class DiffBlock {
  const DiffBlock({required this.id, required this.fold, required this.lines, required this.header});
  final int id;
  final bool fold;
  final List<DiffLine> lines;
  final String header;
}

const _context = 3;

/// the line git would name a hunk after: the nearest one above that starts at the margin
final _section = RegExp(r'^[A-Za-z_$]');

String _headerOf(List<DiffLine> all, int from, int to) {
  final part = all.sublist(from, to);
  String span(bool old) {
    final n = part.where((l) => (old ? l.oldNo : l.newNo) != null).toList();
    return '${n.isEmpty ? 0 : (old ? n.first.oldNo : n.first.newNo)},${n.length}';
  }

  var name = '';
  for (var i = from - 1; i >= 0 && name.isEmpty; i--) {
    if (all[i].newNo != null && _section.hasMatch(all[i].text)) name = all[i].text;
  }
  return '@@ −${span(true)} +${span(false)} @@ ${name.length > 80 ? name.substring(0, 80) : name}'.trimRight();
}

/// The change with its surroundings; everything else folded (PC diffBlocks).
List<DiffBlock> diffBlocks(DiffFile f) {
  if (f.patch == null) return const [];
  final hunks = parsePatch(f.patch!);
  var id = 0;
  if (!f.full) {
    return [
      for (final h in hunks) ...[
        DiffBlock(
          id: id++,
          fold: true,
          lines: const [],
          header: '@@ ${h.range.replaceAll('-', '−')} @@ ${h.section}'.trimRight(),
        ),
        DiffBlock(id: id++, fold: false, lines: h.lines, header: ''),
      ],
    ];
  }
  final all = [for (final h in hunks) ...h.lines];
  final keep = List.filled(all.length, false);
  for (var i = 0; i < all.length; i++) {
    if (all[i].kind == LineKind.ctx) continue;
    for (var k = (i - _context).clamp(0, all.length - 1); k <= (i + _context).clamp(0, all.length - 1); k++) {
      keep[k] = true;
    }
  }
  final out = <DiffBlock>[];
  for (var i = 0; i < all.length;) {
    var j = i;
    while (j < all.length && keep[j] == keep[i]) {
      j++;
    }
    if (keep[i]) {
      out.add(DiffBlock(id: id++, fold: false, lines: all.sublist(i, j), header: ''));
    } else {
      var end = j;
      while (end < all.length && keep[end]) {
        end++;
      }
      out.add(
        DiffBlock(id: id++, fold: true, lines: all.sublist(i, j), header: j < all.length ? _headerOf(all, j, end) : ''),
      );
    }
    i = j;
  }
  return out;
}

enum TokenKind { plain, kw, fn, cm }

final _code = RegExp(r'\.(?:[cm]?[jt]sx?|vue|json5?|java|kt|go|py|rs|swift|cs|php|dart)$', caseSensitive: false);
final _keywords =
    ('abstract as async await break case catch class const continue debugger def default delete do '
            'elif else enum export extends false final finally for from func function if implements import in '
            'instanceof interface is late let new null of package private protected public readonly required return '
            'self static struct super switch this throw true try type typeof undefined var void while '
            'with yield None True False')
        .split(' ')
        .toSet();
final _token = RegExp(
  r'''(\/\/.*$|\/\*.*?(?:\*\/|$)|^\s*\*(?:\s.*)?$)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)''',
);

/// Colours for one line as the design has them (keywords purple, calls blue, comments grey); other files stay plain.
List<(String, TokenKind)> codeTokens(String path, String text) {
  if (!_code.hasMatch(path) || text.length > 1000) return [(text, TokenKind.plain)];
  final out = <(String, TokenKind)>[];
  var at = 0;
  for (final m in _token.allMatches(text)) {
    if (m.start > at) out.add((text.substring(at, m.start), TokenKind.plain));
    final word = m[4];
    final kind = m[1] != null
        ? TokenKind.cm
        : word != null && _keywords.contains(word)
        ? TokenKind.kw
        : word != null && m.end < text.length && text[m.end] == '('
        ? TokenKind.fn
        : TokenKind.plain;
    out.add((m[0]!, kind));
    at = m.end;
  }
  if (at < text.length) out.add((text.substring(at), TokenKind.plain));
  return out;
}
