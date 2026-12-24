// The phone's own copy of what it last read (06 §3.7「端侧」, §13.6 item 16; 07 M3h), as `localStoreProvider`:
// a SQLite file holding each workspace's ticket list and the tickets' details as the server answered them, so a
// phone without network shows the tickets it last synced. It keeps answers, not the change stream's rows: those
// rows lack what the server works out per caller (waiting on me, which buttons), as on the PC, so a change only
// says what to read again (core/live.dart).
//
// Only what the signed-in person was shown is kept, and all of it goes on 退出登录 or when the sign-in is not
// remembered; a change of what they may see (`authz_epoch`) drops the workspace's copy (core/live.dart).
import 'dart:convert';
import 'dart:io';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:sqflite/sqflite.dart';

final localStoreProvider = Provider<LocalStore>((ref) => LocalStore('cloudcraft.db'));

/// One kept answer and when it was read.
typedef Kept = ({Object? body, DateTime at});

class LocalStore {
  LocalStore(this.path);

  /// a file name under the app's databases folder (or sqflite's in-memory path)
  final String path;
  Future<Database?>? _db;

  /// Opened once; no SQLite here (a platform without the plugin) means nothing is kept.
  Future<Database?> _open() => _db ??= () async {
    try {
      return await openDatabase(
        path,
        version: 1,
        onCreate: (db, _) async {
          // ws '' holds who is signed in (`me`) and the workspace last open (`ws`)
          await db.execute(
            'create table kept (ws text not null, key text not null, body text not null, at integer not null, '
            'primary key (ws, key))',
          );
        },
      );
    } on Object {
      return null;
    }
  }();

  Future<Kept?> read(String ws, String key) async {
    final db = await _open();
    final r = await db?.query('kept', where: 'ws = ? and key = ?', whereArgs: [ws, key]);
    if (r == null || r.isEmpty) return null;
    return (
      body: jsonDecode(r.first['body']! as String),
      at: DateTime.fromMillisecondsSinceEpoch(r.first['at']! as int),
    );
  }

  /// [body] is anything `jsonEncode` takes: a generated model, a list of them, a string. An answer holding a value
  /// this app does not know yet (a newer server's status) cannot be written back, so it is not kept.
  Future<void> write(String ws, String key, Object? body) async {
    final String text;
    try {
      text = jsonEncode(body);
    } on Object {
      return remove(ws, key);
    }
    final db = await _open();
    await db?.insert('kept', {
      'ws': ws,
      'key': key,
      'body': text,
      'at': DateTime.now().millisecondsSinceEpoch,
    }, conflictAlgorithm: ConflictAlgorithm.replace);
  }

  Future<void> remove(String ws, String key) async {
    final db = await _open();
    await db?.delete('kept', where: 'ws = ? and key = ?', whereArgs: [ws, key]);
  }

  /// The keys of [ws] that start with [prefix].
  Future<List<String>> keys(String ws, String prefix) async {
    final db = await _open();
    final r = await db?.query('kept', columns: ['key'], where: 'ws = ? and key like ?', whereArgs: [ws, '$prefix%']);
    return [for (final x in r ?? const <Map<String, Object?>>[]) x['key']! as String];
  }

  /// Everything of [ws], or of everyone when null, the files included.
  Future<void> clear([String? ws]) async {
    final db = await _open();
    await db?.delete('kept', where: ws == null ? null : 'ws = ?', whereArgs: ws == null ? null : [ws]);
    await drop(await filesOf(ws));
  }

  /// What was read of [ws]; what was written on this phone and not sent yet (core/outbox.dart) stays: it is the
  /// person's own, and the server decides again when it is sent.
  Future<void> clearRead(String ws) async {
    final db = await _open();
    await db?.delete('kept', where: "ws = ? and key <> 'outbox'", whereArgs: [ws]);
  }

  /// The folder of the files that wait to be sent, of [ws] or of everyone: beside the database, in the app's own
  /// space. Asked for each time, as the system moves that space when the app is updated. Null: nowhere to keep them.
  Future<Directory?> filesOf([String? ws]) async {
    try {
      return Directory([await getDatabasesPath(), 'queued', ?ws].join(Platform.pathSeparator));
    } on Object {
      return null;
    }
  }

  /// Removes a folder of [filesOf]; one that is not there is fine.
  static Future<void> drop(Directory? d) async {
    try {
      if (d != null && d.existsSync()) await d.delete(recursive: true);
    } on FileSystemException {
      // what is left goes when the queue is next read (core/outbox.dart)
    }
  }
}
