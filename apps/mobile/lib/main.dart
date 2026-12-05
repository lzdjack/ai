// 云匠 phone app (M3b). The server comes from `--dart-define=CC_SERVER=<地址>`; by default the local cc-app.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';

/// A failed read is shown, not retried behind the user's back: a 401 is already refreshed in the client, and
/// pull-down reads again.
Duration? noRetry(int count, Object error) => null;

void main() {
  runApp(const ProviderScope(retry: noRetry, child: CcApp()));
}
