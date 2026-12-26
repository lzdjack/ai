// What the AI says (06 §11.3): only `**bold**` is read, everything else (code, lists, links, HTML) stays as written.
// The computer's side of the same rule is packages/workbench-ui/src/ai-text.tsx: change both together.
import 'package:flutter/widgets.dart';

/// Code is matched first and left alone: a `**` in there is code.
final _codeOrBold = RegExp(r'```[\s\S]*?(?:```|$)|`[^`\n]+`|\*\*(?=[^\s*])([^\n]*?[^\s*])\*\*(?!\*)');

List<TextSpan> aiTextSpans(String text) {
  final spans = <TextSpan>[];
  var from = 0;
  for (final m in _codeOrBold.allMatches(text)) {
    final bold = m.group(1);
    if (bold == null) continue;
    if (m.start > from) spans.add(TextSpan(text: text.substring(from, m.start)));
    spans.add(
      TextSpan(
        text: bold,
        style: const TextStyle(fontWeight: FontWeight.w700),
      ),
    );
    from = m.end;
  }
  if (from < text.length) spans.add(TextSpan(text: text.substring(from)));
  return spans;
}
