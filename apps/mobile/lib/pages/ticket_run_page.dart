// 一张张看 (01 §10.22): last night's tickets one after another, a swipe to the next without going back to the list.
import 'package:cupertino_ui/cupertino_ui.dart';

import 'ticket_page.dart';

class TicketRunPage extends StatefulWidget {
  const TicketRunPage({super.key, required this.ids, required this.onUnbuilt, this.start = 0});
  final List<String> ids;
  final int start;
  final VoidCallback onUnbuilt;

  @override
  State<TicketRunPage> createState() => _TicketRunPageState();
}

class _TicketRunPageState extends State<TicketRunPage> {
  late final _pages = PageController(initialPage: widget.start);

  @override
  void dispose() {
    _pages.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => PageView.builder(
    controller: _pages,
    itemCount: widget.ids.length,
    itemBuilder: (_, i) => TicketPage(
      key: ValueKey(widget.ids[i]),
      id: widget.ids[i],
      onUnbuilt: widget.onUnbuilt,
      place: widget.ids.length > 1 ? '${i + 1} / ${widget.ids.length}' : null,
    ),
  );
}
