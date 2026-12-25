// 主对话里 AI 主动问的一句（SE9b，docs/06 §16.20.1 第 20、27、41 条，照 packages/workbench-ui/src/ai-offers.tsx）：攒了几件要
// 不要告诉全队（定稿图 `移动端-AI同事-教它一次` 第 4 屏），记多了要不要整理成一份 Skill，两个仓库总一起改要不要放在一起。
import 'dart:async';

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/ai_colleague.dart';
import '../core/lessons.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/widgets.dart';
import 'ai_colleague_parts.dart' show AicLine;
import 'ai_teach.dart';
import 'skills_page.dart' show SkillEditPage;

({String id, DateTime at}) offerOf(AiOffer o) => switch (o) {
  AiOfferAiOfferShare(:final id, :final at) => (id: id, at: at),
  AiOfferAiOfferSkill(:final id, :final at) => (id: id, at: at),
  AiOfferAiOfferTogether(:final id, :final at) => (id: id, at: at),
};

/// 同一件事过一阵再问，是新的一次
bool sameOffer(AiOffer a, AiOffer b) => offerOf(a) == offerOf(b);

class AicOffer extends StatelessWidget {
  const AicOffer(this.offer, {super.key, required this.onDone});
  final AiOffer offer;

  /// 答了「好」：这一句留在原地说结果
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) => switch (offer) {
    final AiOfferAiOfferShare o => _ShareCard(o, onDone: onDone),
    final o => _AskLine(o, onDone: onDone),
  };
}

/// 两种问法共用的：发出去、说清没成的原因
mixin _Answers<T extends ConsumerStatefulWidget> on ConsumerState<T> {
  var _busy = false;
  String? _error;

  CcApi get _api => ref.read(apiProvider);
  String get _ws => ref.read(authProvider).workspaceId!;

  Future<AnsweredAiOffer> _answer(String id, {required bool yes}) => _api.ai.postWorkspacesAiOffersAnswer(
    ws: _ws,
    body: AnswerAiOfferRequest(id: id, yes: yes),
  );

  Future<void> _run(Future<void> Function() fn) async {
    if (_busy) return;
    final l = L.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await fn();
    } on Object catch (e) {
      final f = ApiFailure.from(e);
      if (!mounted) return;
      setState(
        () => _error = f.offline
            ? l.mLoginServerDown
            : f.message.isEmpty
            ? l.teachFailed
            : f.message,
      );
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _failed(BuildContext context) =>
      Text(_error!, style: TextStyle(fontSize: 13, color: context.cc.inkRed, height: 1.5));
}

/// 一句话，下面两个按钮；说好以后换成结果
class _AskLine extends ConsumerStatefulWidget {
  const _AskLine(this.offer, {required this.onDone});
  final AiOffer offer;
  final VoidCallback onDone;

  @override
  ConsumerState<_AskLine> createState() => _AskLineState();
}

class _AskLineState extends ConsumerState<_AskLine> with _Answers {
  var _done = false;
  String? _skill;

  Future<void> _say({required bool yes}) => _run(() async {
    final r = await _answer(offerOf(widget.offer).id, yes: yes);
    if (!mounted) return;
    if (!yes) return ref.invalidate(aiOffersProvider);
    setState(() {
      _done = true;
      _skill = r.skillId;
    });
    widget.onDone();
  });

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final t = switch (widget.offer) {
      AiOfferAiOfferSkill(:final project, :final count) => (
        say: l.offerSkillSay(project.name, count),
        sub: null,
        yes: l.offerSkillYes,
        no: l.offerLater,
        done: l.offerSkillDone,
      ),
      AiOfferAiOfferTogether(:final other, :final repo, :final tickets) => (
        say: l.offerTogetherSay(other.name, repo.name),
        sub: l.offerTogetherSub(tickets),
        yes: l.offerTogetherYes,
        no: l.offerTogetherNo,
        done: l.offerTogetherDone,
      ),
      AiOfferAiOfferShare() => throw StateError('share has its own card'),
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 8,
      children: [
        AicLine([l.aicWho, shortTime(offerOf(widget.offer).at.toIso8601String(), l, DateTime.now())].join(' · ')),
        Text(t.say, style: TextStyle(fontSize: 14.5, color: c.text, height: 1.6)),
        if (_done)
          Row(
            children: [
              Icon(CupertinoIcons.checkmark_alt, size: 15, color: c.inkGreen),
              const SizedBox(width: 6),
              Expanded(
                child: Text(t.done, style: TextStyle(fontSize: 13.5, color: c.text2, height: 1.5)),
              ),
            ],
          )
        else ...[
          if (t.sub case final s?) Text(s, style: TextStyle(fontSize: 12.5, color: c.text3, height: 1.5)),
          Wrap(
            spacing: 8,
            children: [
              AicSayChip(t.yes, onTap: _busy ? null : () => unawaited(_say(yes: true))),
              AicSayChip(t.no, onTap: _busy ? null : () => unawaited(_say(yes: false))),
            ],
          ),
        ],
        if (_skill case final id?)
          AicSayChip(
            l.offerSkillOpen,
            onTap: () =>
                unawaited(Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => SkillEditPage(id: id)))),
          ),
        if (_error != null) _failed(context),
      ],
    );
  }
}

/// 这几件事也告诉全队？默认都勾上；去掉的以后不再问
class _ShareCard extends ConsumerStatefulWidget {
  const _ShareCard(this.offer, {required this.onDone});
  final AiOfferAiOfferShare offer;
  final VoidCallback onDone;

  @override
  ConsumerState<_ShareCard> createState() => _ShareCardState();
}

class _ShareCardState extends ConsumerState<_ShareCard> with _Answers {
  final _off = <String>{};

  /// 改过的字，告诉全队时用
  final _texts = <String, String>{};
  List<SharedMemory>? _result;

  List<ShareOfferItem> get _items => widget.offer.items;
  String _textOf(String id) => _texts[id] ?? _items.where((x) => x.memoryId == id).firstOrNull?.text ?? '';

  Future<SharedMemories> _share(List<ShareOfferItem> on) => _api.lessons.postWorkspacesLessonsFromMemories(
    ws: _ws,
    body: ShareMemoriesRequest(
      items: [for (final x in on) ShareMemory(memoryId: x.memoryId, rev: x.rev, text: _texts[x.memoryId])],
      declined: [
        for (final x in _items)
          if (_off.contains(x.memoryId)) x.memoryId,
      ],
    ),
  );

  Future<void> _go(List<ShareOfferItem> on) => _run(() async {
    final r = await _share(on);
    if (!mounted) return;
    setState(() => _result = r.items);
    widget.onDone();
    ref.invalidate(rememberedProvider);
  });

  /// 一件都不留就是都不用再问
  Future<void> _later(List<ShareOfferItem> on) => _run(() async {
    if (on.isEmpty) {
      await _share(on);
    } else {
      await _answer(widget.offer.id, yes: false);
    }
    if (mounted) ref.invalidate(aiOffersProvider);
  });

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    if (_result case final r?) return _ShareResult(r, textOf: _textOf);
    final on = _items.where((x) => !_off.contains(x.memoryId)).toList();
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(CcSize.mGroupR + 2),
        border: Border.all(color: tint(c.purple, .4), width: 2),
      ),
      child: CcGlass(
        radius: CcSize.mGroupR,
        raised: true,
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 24,
                  height: 24,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(7),
                    gradient: LinearGradient(
                      colors: [c.blue, c.purple],
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                  ),
                  child: const Icon(CupertinoIcons.book, size: 14, color: Color(0xFFFFFFFF)),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l.offerShareTitle(_items.length),
                        style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: c.text, height: 1.45),
                      ),
                      const SizedBox(height: 2),
                      Text(l.offerShareSub, style: TextStyle(fontSize: 12, color: c.text3)),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            for (final x in _items) _row(x, l, c),
            const SizedBox(height: 12),
            if (_error != null) ...[_failed(context), const SizedBox(height: 10)],
            Row(
              children: [
                Expanded(
                  child: CcPrimaryButton(
                    label: l.offerLater,
                    secondary: true,
                    onPressed: _busy ? null : () => unawaited(_later(on)),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: CcPrimaryButton(
                    label: l.offerShareGo(on.length),
                    onPressed: _busy || on.isEmpty ? null : () => unawaited(_go(on)),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _row(ShareOfferItem x, L l, CcColors c) {
    final id = x.memoryId;
    final checked = !_off.contains(id);
    return Container(
      constraints: const BoxConstraints(minHeight: 48),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: c.hair)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Semantics(
              checked: checked,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _busy ? null : () => setState(() => checked ? _off.add(id) : _off.remove(id)),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(minHeight: 47),
                  child: Row(
                    children: [
                      CcCheckMark(on: checked),
                      const SizedBox(width: 10),
                      // 整句都要看得到，才好决定告不告诉
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 8),
                          child: Text(
                            _textOf(id),
                            style: TextStyle(fontSize: 14.5, color: checked ? c.text : c.text3, height: 1.45),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          Semantics(
            button: true,
            label: l.rememberedEdit,
            child: GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: _busy
                  ? null
                  : () => unawaited(
                      showEditSentence(
                        context,
                        text: _textOf(id),
                        max: lessonTextMax,
                        hint: l.offerShareEditHint,
                        onSave: (text) async {
                          if (mounted) setState(() => _texts[id] = text);
                        },
                      ),
                    ),
              child: SizedBox(
                width: CcSize.mTouch,
                height: CcSize.mTouch,
                child: Align(
                  alignment: Alignment.centerRight,
                  child: Icon(CupertinoIcons.pencil, size: 17, color: c.text3),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

/// 告诉完以后：几件马上能用、几件等谁点头、哪几件没成
class _ShareResult extends StatelessWidget {
  const _ShareResult(this.items, {required this.textOf});
  final List<SharedMemory> items;
  final String Function(String id) textOf;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final active = items.where((x) => x.state == SharedMemoryState.active).length;
    final pending = items.where((x) => x.state == SharedMemoryState.pending).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      spacing: 10,
      children: [
        if (active > 0) TaughtOne(mark: TaughtMark.done, title: l.offerShareDone(active)),
        if (pending.isNotEmpty)
          TaughtOne(
            mark: TaughtMark.wait,
            title: l.offerShareWaiting(
              pending.length,
              decidersText({for (final x in pending) ...x.deciders}.toList(), l),
            ),
          ),
        for (final x in items)
          if (x.refused case final why?)
            TaughtOne(mark: TaughtMark.failed, title: l.offerShareRefused(textOf(x.memoryId)), sub: why.message),
      ],
    );
  }
}
