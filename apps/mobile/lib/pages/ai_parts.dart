// What 本单 AI says (定稿图 `移动端-代码与审核`, the computer's 「Bot 提问与本单 AI」 notes in 01 §10): beside a
// purple ✦. At the end of the ticket's conversation it is the caller's work-item topic (06 §16.9).
import 'package:cupertino_ui/cupertino_ui.dart' hide Visibility;

import '../core/ai_colleague.dart';
import '../core/ai_text.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';

/// The purple ✦ of 本单 AI.
class AiMark extends StatelessWidget {
  const AiMark({super.key, this.size = 28});
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        // `.aid` of the design
        gradient: const LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [Color(0xFF5E8BFF), Color(0xFFB157F0)],
        ),
        borderRadius: BorderRadius.circular(size * .3),
      ),
      child: Icon(CupertinoIcons.sparkles, size: size * .55, color: const Color(0xFFFFFFFF)),
    );
  }
}

/// One answer in the caller's work-item topic at the end of the ticket's conversation (06 §16.9; ticket-map.ts
/// topicFlow): what it said, on its way, or why it stopped.
class TopicAnswerBubble extends StatelessWidget {
  const TopicAnswerBubble(this.a, {super.key});
  final TopicAnswer a;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final pending = a.state == TopicAnswerState.pending;
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const AiMark(),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.fromLTRB(14, 11, 14, 12),
                  decoration: BoxDecoration(
                    color: c.glass2,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(6),
                      topRight: Radius.circular(18),
                      bottomLeft: Radius.circular(18),
                      bottomRight: Radius.circular(18),
                    ),
                    border: Border.all(color: c.stroke),
                  ),
                  child: pending && a.text.isEmpty
                      ? Row(
                          children: [
                            const CupertinoActivityIndicator(radius: 7),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(l.wbAiThinking, style: TextStyle(fontSize: 14, color: c.text3)),
                            ),
                          ],
                        )
                      : Text.rich(
                          TextSpan(children: aiTextSpans(a.text)),
                          style: TextStyle(
                            fontSize: 14.5,
                            color: a.state == TopicAnswerState.failed ? c.inkRed : c.text,
                            height: 1.55,
                          ),
                        ),
                ),
                if (a.at.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(l.wbAiAnsweredNote(a.at), style: TextStyle(fontSize: 11.5, color: c.text3)),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}
