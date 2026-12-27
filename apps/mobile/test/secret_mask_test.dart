// The phone masks what the PC and the server mask: the examples are packages/core-protocol/src/secret-cases.json.
import 'dart:convert';
import 'dart:io';

import 'package:cloudcraft/core/secret_mask.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final cases = jsonDecode(
    File('../../packages/core-protocol/src/secret-cases.json')
        .readAsStringSync(),
  ) as Map<String, dynamic>;

  test('像密码的遮住，再遮一遍不变', () {
    for (final [name, text, want]
        in (cases['masked'] as List).cast<List<dynamic>>()) {
      expect(maskSecrets(text as String).text, want, reason: name as String);
      expect(maskSecrets(want as String).text, want, reason: name);
    }
  });

  test('编号、哈希、单号这些不遮', () {
    for (final [name, text] in (cases['kept'] as List).cast<List<dynamic>>()) {
      expect(maskSecrets(text as String).text, text, reason: name as String);
    }
  });

  test('说得出改了哪几行', () {
    expect(maskSecrets('一\n密码：Abc123\n三').lines, [2]);
  });
}
