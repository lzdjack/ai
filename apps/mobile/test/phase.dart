/// 假服务端的单属于哪一个大类：和服务端一样算（docs/10 §8.5），没有正在跑的发布
String phaseOf(Object? status) => switch (status) {
  'pending' => 'todo',
  'fixing' || 'rework' => 'doing',
  'done' => 'done',
  _ => 'waiting',
};
