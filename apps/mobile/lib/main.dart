// 云匠 phone app (M3b). The server comes from `--dart-define=CC_SERVER=<地址>`; by default the local cc-app.
import 'package:cupertino_ui/cupertino_ui.dart';

import 'app.dart';
import 'core/session.dart';

const server = String.fromEnvironment('CC_SERVER', defaultValue: 'http://127.0.0.1:4100');

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final session = Session(baseUrl: server, locale: 'zh-CN')..restore();
  runApp(CcApp(session: session));
}
