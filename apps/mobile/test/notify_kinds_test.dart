// 设置 → 通知: every kind of notice the dictionary names is mapped on the phone. The mapping is written by hand
// (kindName / kindHint), so a kind added on the server would otherwise show its key here. That the dictionary has
// every kind of NOTIFY_KINDS is checked by tools/i18n/names.test.ts.
import 'dart:convert';
import 'dart:io';

import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cloudcraft/pages/notify_page.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const settings = NotifySettingsView(
    timezone: 'Asia/Shanghai',
    dndEnabled: false,
    dndStart: '22:00',
    dndEnd: '08:00',
    digestHour: 18,
    burstWindowSec: 300,
    kinds: [],
  );

  for (final (file, locale) in [('zh-CN', 'zh'), ('en-US', 'en')]) {
    test('通知设置里每一种都有名字和说明，不露出内部名字（$file）', () {
      final book = jsonDecode(File('../../i18n/$file.json').readAsStringSync()) as Map<String, Object?>;
      final keys = [for (final k in book.keys) ?RegExp(r'^notify\.kind\.(\w+)\.name$').firstMatch(k)?.group(1)];
      expect(keys, containsAll(['new_ticket', 'ai_routine', 'ai_proactive']));

      final l = lookupL(Locale(locale));
      for (final key in keys) {
        final kind = NotifyKindSetting(
          key: key,
          source: NotifyKindSettingSource.core,
          name: null,
          hint: null,
          locked: false,
          desktop: true,
          mobile: true,
        );
        expect(kindName(l, kind), book['notify.kind.$key.name'], reason: key);
        expect(
          kindHint(l, kind, settings),
          (book['notify.kind.$key.hint']! as String).replaceAll('{hour}', '18:00'),
          reason: key,
        );
      }
    });
  }
}
