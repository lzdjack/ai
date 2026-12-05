// The signed-in app: one root page per tab under the floating tab bar (01 §16.4 item 2: a root page always has
// the bar, exactly one tab chosen). Only 工单 is built so far; the other tabs and the pages a ticket, the bell
// or the avatar open say so and point to the computer.
import 'package:cupertino_ui/cupertino_ui.dart';

import '../core/session.dart';
import '../core/theme.dart';
import '../l10n/app_localizations.dart';
import '../ui/tab_bar.dart';
import '../ui/widgets.dart';
import 'home_page.dart';

class ShellPage extends StatefulWidget {
  const ShellPage({super.key, required this.session});
  final Session session;

  @override
  State<ShellPage> createState() => _ShellPageState();
}

class _ShellPageState extends State<ShellPage> {
  var _tab = CcTab.chat;
  late final _tickets = TicketsModel(widget.session)..load();

  @override
  void dispose() {
    _tickets.dispose();
    super.dispose();
  }

  void _soon() => showCupertinoDialog<void>(
    context: context,
    barrierDismissible: true,
    builder: (context) => CupertinoAlertDialog(
      content: Text(L.of(context).mTabSoon),
      actions: [
        CupertinoDialogAction(
          isDefaultAction: true,
          onPressed: () => Navigator.of(context).pop(),
          child: Text(L.of(context).plActionOk),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: CcPhoneWidth(
          child: Stack(
            children: [
              Positioned.fill(
                child: SafeArea(
                  bottom: false,
                  child: _tab == CcTab.chat
                      ? HomePage(session: widget.session, tickets: _tickets, onOpen: _soon)
                      : Center(
                          child: Padding(
                            padding: const EdgeInsets.all(32),
                            child: Text(
                              l.mTabSoon,
                              textAlign: TextAlign.center,
                              style: TextStyle(fontSize: 15, color: c.text2),
                            ),
                          ),
                        ),
                ),
              ),
              Positioned(
                left: 14,
                right: 14,
                bottom: 24,
                child: ListenableBuilder(
                  listenable: _tickets,
                  builder: (context, _) => CcFloatingTabBar(
                    active: _tab,
                    onSelect: (t) => setState(() => _tab = t),
                    labels: {
                      CcTab.ai: l.shellDockAi,
                      CcTab.chat: l.shellDockChat,
                      CcTab.release: l.shellDockRelease,
                      CcTab.skills: l.shellDockSkills,
                    },
                    badges: {CcTab.chat: _tickets.waitingCount},
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
