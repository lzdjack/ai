// 同域同事自动加入 (定稿图 `移动端-同域自动加入`, three screens; M3o): 你已加入 with the workspace and how, 已申请加入
// with where the request stands and 撤回申请, and 这次申请没有通过. PC: packages/workbench-ui/src/domain-join.tsx.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_svg/flutter_svg.dart';

import '../api/export.dart';
import '../core/domain_join.dart';
import '../core/market.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

String _hm(DateTime d) => '${d.hour.toString().padLeft(2, '0')}:${d.minute.toString().padLeft(2, '0')}';

/// 今天 10:05 · 12 月 5 日 10:05
String _when(L l, String iso) {
  final d = DateTime.parse(iso).toLocal();
  final now = DateTime.now();
  return d.year == now.year && d.month == now.month && d.day == now.day
      ? l.djToday(_hm(d))
      : l.djDay(d.day, d.month, _hm(d));
}

/// days between two times, at least one
int _days(String from, String to) =>
    (DateTime.parse(to).difference(DateTime.parse(from)).inHours / 24).ceil().clamp(1, 1 << 20);

class DomainJoinPage extends ConsumerStatefulWidget {
  const DomainJoinPage({super.key, required this.join});
  final DomainJoin join;

  @override
  ConsumerState<DomainJoinPage> createState() => _DomainJoinPageState();
}

class _DomainJoinPageState extends ConsumerState<DomainJoinPage> {
  bool _busy = false;
  String? _error;

  String? get _personal =>
      ref.read(authProvider).me?.workspaces.where((w) => w.kind == WorkspaceSummaryKind.personal).firstOrNull?.id;

  Future<void> _withdraw() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(domainJoinProvider.notifier).withdraw();
      ref.read(domainJoinProvider.notifier).close(_personal);
    } on ApiFailure catch (f) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = f.message;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final j = widget.join;
    final notifier = ref.read(domainJoinProvider.notifier);
    final at = '@${j.domain}';

    Widget hero(Widget icon, String title, String sub) => Padding(
      padding: const EdgeInsets.fromLTRB(22, 26, 22, 4),
      child: Column(
        children: [
          icon,
          const SizedBox(height: 12),
          Text(
            title,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 21, fontWeight: FontWeight.w700, height: 1.3, color: c.text),
          ),
          const SizedBox(height: 8),
          Text(
            sub,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13, color: c.text2, height: 1.6),
          ),
        ],
      ),
    );

    Widget circle(IconData icon, Color bg, Color ink) => Container(
      width: 68,
      height: 68,
      decoration: BoxDecoration(shape: BoxShape.circle, color: bg),
      child: Icon(icon, size: 32, color: ink),
    );

    Widget card({required Widget child, EdgeInsets padding = const EdgeInsets.fromLTRB(14, 12, 14, 12)}) => Container(
      margin: const EdgeInsets.only(top: 16),
      padding: padding,
      decoration: BoxDecoration(
        color: c.glass2,
        borderRadius: BorderRadius.circular(CcSize.mGroupR),
        border: Border.all(color: c.stroke),
      ),
      child: child,
    );

    Widget space(List<(String, String)> rows) => card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            padding: const EdgeInsets.only(bottom: 9),
            margin: const EdgeInsets.only(bottom: 5),
            decoration: BoxDecoration(
              border: Border(bottom: BorderSide(color: c.hair)),
            ),
            child: Row(
              children: [
                Container(
                  width: 34,
                  height: 34,
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(10),
                    gradient: LinearGradient(
                      colors: [c.blue, c.indigo],
                      begin: Alignment.topLeft,
                      end: Alignment.bottomRight,
                    ),
                  ),
                  child: const Icon(CupertinoIcons.person_2, size: 17, color: Color(0xFFFFFFFF)),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        j.workspaceName,
                        style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                      ),
                      Text(l.mDjKind(j.memberCount), style: TextStyle(fontSize: 12, color: c.text3)),
                    ],
                  ),
                ),
              ],
            ),
          ),
          for (final (k, v) in rows)
            ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 30),
              child: Row(
                children: [
                  SizedBox(
                    width: 84,
                    child: Text(k, style: TextStyle(fontSize: 13, color: c.text3)),
                  ),
                  Expanded(
                    child: Text(
                      v,
                      style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: c.text),
                    ),
                  ),
                ],
              ),
            ),
        ],
      ),
    );

    Widget flat(String text) => Container(
      margin: const EdgeInsets.only(top: 12),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: c.fill,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: c.hair),
      ),
      child: Text(text, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
    );

    Widget step(int state, String label, String sub) => ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 34),
      child: Row(
        children: [
          Container(
            width: 18,
            height: 18,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: state == 1
                  ? c.btnOkBg
                  : state == 0
                  ? c.btnWarnBg
                  : c.glass2,
              border: state < 0 ? Border.all(color: c.borderCtlHover, width: 1.5) : null,
            ),
            child: state == 1
                ? const Icon(CupertinoIcons.checkmark, size: 10, color: Color(0xFFFFFFFF))
                : state == 0
                ? const Icon(CupertinoIcons.clock, size: 11, color: Color(0xFFFFFFFF))
                : null,
          ),
          const SizedBox(width: 10),
          Text(
            label,
            style: TextStyle(fontSize: 13, fontWeight: state == 0 ? FontWeight.w700 : FontWeight.w600, color: c.text),
          ),
          const Spacer(),
          Text(sub, style: TextStyle(fontSize: 12, color: c.text3)),
        ],
      ),
    );

    final List<Widget> body;
    final Widget dock;
    switch (j.status) {
      case DomainJoinStatus.pending:
        final asked = _hm(DateTime.parse(j.createdAt).toLocal());
        body = [
          hero(
            circle(CupertinoIcons.clock, tint(c.orange, .16), c.inkOrange),
            l.mDjTitleWait(j.workspaceName),
            l.mDjSubWait,
          ),
          card(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            child: Column(
              children: [
                step(1, l.djStepMail, asked),
                step(1, l.djStepAsked, asked),
                step(0, l.djStepAdmin, l.mDjStepWaiting),
                step(-1, l.mDjStepEnter, ''),
              ],
            ),
          ),
          flat(l.mDjTipWait(j.expiresAt == null ? 7 : _days(j.createdAt, j.expiresAt!))),
          if (_error != null) CcErrorText(_error!),
        ];
        dock = CcDock(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CcPrimaryButton(label: l.djUsePersonal, onPressed: _busy ? null : () => notifier.close(_personal)),
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                onTap: _busy ? null : _withdraw,
                child: Container(
                  height: 36,
                  margin: const EdgeInsets.only(top: 4),
                  alignment: Alignment.center,
                  child: Text(
                    l.djWithdraw,
                    style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.inkBlue),
                  ),
                ),
              ),
            ],
          ),
        );
      case DomainJoinStatus.rejected:
        body = [
          hero(circle(CupertinoIcons.xmark, c.fill, c.text2), l.mDjTitleRejected, l.mDjSubRejected(j.workspaceName)),
          space([
            (l.mDjDecidedAt, j.decidedAt == null ? '' : _when(l, j.decidedAt!)),
            (l.mDjDecidedBy, l.mDjDecidedByV),
          ]),
          flat(l.mDjTipRejected),
        ];
        dock = CcDock(
          note: j.retryAfter == null ? null : l.mDjRetryNote(_days(j.decidedAt ?? j.createdAt, j.retryAfter!)),
          child: CcPrimaryButton(label: l.mDjEnterPersonal, onPressed: () => notifier.close(_personal)),
        );
      default:
        body = [
          hero(
            SvgPicture.asset('assets/app-logo.svg', width: 72, height: 72),
            l.mDjTitleJoined(j.workspaceName),
            l.mDjSubJoined(at),
          ),
          space([
            (l.djHow, l.djVia),
            (l.djRole, roleLabel(j.roleKey, j.roleName, l)),
            (l.djUnit, j.orgUnitName ?? l.mDjUnitNone),
          ]),
          flat(l.mDjTipJoined),
        ];
        dock = CcDock(
          note: l.djFootJoined,
          child: CcPrimaryButton(label: l.djEnter(j.workspaceName), onPressed: () => notifier.close(j.workspaceId)),
        );
    }

    return CupertinoPageScaffold(
      backgroundColor: const Color(0x00000000),
      child: CcWallpaper(
        child: CcPhoneWidth(
          // the whole screen: the scroll view alone is as tall as its content, and the dock sits at the bottom
          child: Stack(
            fit: StackFit.expand,
            children: [
              SafeArea(
                bottom: false,
                child: SingleChildScrollView(
                  physics: const BouncingScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, ccDockRoom),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: body),
                ),
              ),
              Positioned(left: 0, right: 0, bottom: 0, child: dock),
            ],
          ),
        ),
      ),
    );
  }
}
