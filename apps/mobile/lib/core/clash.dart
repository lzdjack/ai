// 「刚刚被改过」（docs/10 §13.4，移动端-两边同时改）：保存时发现别人刚改过同一处，看两边再选。所有保存都从请求那一层
// （core/session.dart）问到这里，各个页面不用自己写。
import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

/// 服务端说的：谁、几点改了哪几处，现在是什么、你写的是什么
@immutable
class Clash {
  const Clash({required this.rev, this.by, this.at, required this.fields, this.names = const {}});
  final int rev;
  final String? by;
  final String? at;
  final List<({String field, Object? now, Object? mine})> fields;
  final Map<String, String> names;

  /// 报错里带着两边内容的才能选；权限、密钥这些整个停下来的没有
  static Clash? of(Object? body) {
    if (body is! Map || body['code'] != 'common.rev_conflict') return null;
    final d = body['data'];
    if (d is! Map) return null;
    final fields = d['fields'];
    if (fields is! List || fields.isEmpty) return null;
    return Clash(
      rev: (d['rev'] as num).toInt(),
      by: d['by'] as String?,
      at: d['at'] as String?,
      fields: [
        for (final f in fields.cast<Map<Object?, Object?>>())
          (field: f['field']! as String, now: f['now'], mine: f['mine']),
      ],
      names: (d['names'] as Map?)?.cast<String, String>() ?? const {},
    );
  }
}

typedef ClashAsk = ({Clash clash, Completer<bool> done});

/// 等人选的，一个一个来
final clashProvider = NotifierProvider<ClashNotifier, List<ClashAsk>>(ClashNotifier.new);

class ClashNotifier extends Notifier<List<ClashAsk>> {
  @override
  List<ClashAsk> build() => const [];

  /// 问人留哪一边；true 是改成他写的
  Future<bool> ask(Clash clash) {
    final done = Completer<bool>();
    state = [...state, (clash: clash, done: done)];
    return done.future;
  }

  void pick(bool mine) {
    final at = state.firstOrNull;
    if (at == null) return;
    state = state.sublist(1);
    at.done.complete(mine);
  }
}
