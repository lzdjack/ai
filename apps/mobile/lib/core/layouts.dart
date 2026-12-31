// 团队搭的界面（06 §16.19）：谁改了一处，开着的重新查一遍。
import 'package:flutter_riverpod/flutter_riverpod.dart';

final layoutTurnProvider = NotifierProvider<LayoutTurn, int>(LayoutTurn.new);

class LayoutTurn extends Notifier<int> {
  @override
  int build() => 0;
  void next() => state++;
}
