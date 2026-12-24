// 设置 → 通知 (定稿图 `移动端-通知` screens 2 and 3; 06 §3.7 D10, 07 M3e): whether this phone gets pushes and a
// test one, what gets pushed to it (the same kinds and locks as the computer's 「设置 → 通知」,
// packages/workbench-ui/src/notify-settings.tsx), then 免打扰与设备: quiet hours, the devices signed in, and where
// opening a notice goes.
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/export.dart';
import '../core/push.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

String kindName(L l, NotifyKindSetting k) => k.source == NotifyKindSettingSource.plugin
    ? (k.name ?? k.key)
    : switch (k.key) {
        'new_ticket' => l.notifyKindNewTicketName,
        'bot_asks' => l.notifyKindBotAsksName,
        'review' => l.notifyKindReviewName,
        'retest' => l.notifyKindRetestName,
        'test_result' => l.notifyKindTestResultName,
        'release_failed' => l.notifyKindReleaseFailedName,
        'platform_confirm' => l.notifyKindPlatformConfirmName,
        'ai_routine' => l.notifyKindAiRoutineName,
        'ai_approval' => l.notifyKindAiApprovalName,
        'ai_proactive' => l.notifyKindAiProactiveName,
        'team_agent' => l.notifyKindTeamAgentName,
        'info_request' => l.notifyKindInfoRequestName,
        _ => k.key,
      };

String kindHint(L l, NotifyKindSetting k, NotifySettingsView s) => k.source == NotifyKindSettingSource.plugin
    ? (k.hint ?? '')
    : switch (k.key) {
        'new_ticket' => l.notifyKindNewTicketHint,
        'bot_asks' => l.notifyKindBotAsksHint,
        'review' => l.notifyKindReviewHint,
        'retest' => l.notifyKindRetestHint,
        'test_result' => l.notifyKindTestResultHint,
        'release_failed' => l.notifyKindReleaseFailedHint,
        'platform_confirm' => l.notifyKindPlatformConfirmHint('${s.digestHour.toString().padLeft(2, '0')}:00'),
        'ai_routine' => l.notifyKindAiRoutineHint,
        'ai_approval' => l.notifyKindAiApprovalHint,
        'ai_proactive' => l.notifyKindAiProactiveHint,
        'team_agent' => l.notifyKindTeamAgentHint,
        'info_request' => l.notifyKindInfoRequestHint,
        _ => '',
      };

String deviceName(L l, DevicePlatform p) => switch (p) {
  DevicePlatform.android => l.mNtDevAndroid,
  DevicePlatform.mac => l.mNtDevMac,
  DevicePlatform.windows => l.mNtDevWindows,
  _ => l.mNtDevIos,
};

/// The system's settings page for this app, where notifications are turned on again.
Future<void> openAppSettings() => launchUrl(Uri.parse('app-settings:'));

/// `.cc-m-switch`
class CcSwitch extends StatelessWidget {
  const CcSwitch({super.key, required this.value, this.onChanged});
  final bool value;

  /// null: locked, shown dimmed
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) => Opacity(
    opacity: onChanged == null ? .5 : 1,
    child: CupertinoSwitch(value: value, activeTrackColor: context.cc.switchOn, onChanged: onChanged),
  );
}

class NotifyPage extends ConsumerStatefulWidget {
  const NotifyPage({super.key});

  @override
  ConsumerState<NotifyPage> createState() => _NotifyPageState();
}

class _NotifyPageState extends ConsumerState<NotifyPage> {
  var _tested = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    // the system's answer may have changed while away (turned on in Settings)
    Future.microtask(() => ref.read(pushProvider.notifier).refresh());
  }

  Future<void> _do(Future<void> Function() f) async {
    setState(() => _error = null);
    try {
      await f();
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = e.offline ? L.of(context).mLoginServerDown : e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = ref.watch(notifySettingsProvider);
    final push = ref.watch(pushProvider);
    final mine = ref.watch(devicesProvider).value?.where((d) => d.id == push.deviceId).firstOrNull;
    final on = mine?.pushOn ?? false;
    final v = s.value;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.setTitle, title: l.setNavNotify),
          Expanded(
            child: v == null
                ? Center(
                    child: s.hasError
                        ? CupertinoButton(
                            onPressed: () => ref.invalidate(notifySettingsProvider),
                            child: Text(l.mHomeRetry),
                          )
                        : const CupertinoActivityIndicator(),
                  )
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      CcGlass(
                        raised: true,
                        padding: const EdgeInsets.all(14),
                        child: Row(
                          children: [
                            Container(
                              width: 40,
                              height: 40,
                              decoration: BoxDecoration(
                                color: on ? c.green : c.text3,
                                borderRadius: BorderRadius.circular(CcSize.rMd),
                              ),
                              child: const Icon(CupertinoIcons.bell, size: 22, color: Color(0xFFFFFFFF)),
                            ),
                            const SizedBox(width: 12),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    on ? l.mNtPushOn : l.mNtPushOff,
                                    style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: c.text),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(
                                    _tested ? l.mNtTrySent : l.mNtPushSub(deviceName(l, thisPlatform)),
                                    style: TextStyle(fontSize: 13, color: c.text2),
                                  ),
                                ],
                              ),
                            ),
                            CupertinoButton(
                              padding: const EdgeInsets.only(left: 8),
                              minimumSize: const Size(44, 44),
                              onPressed: on
                                  ? () => _do(() async {
                                      await ref.read(notifySettingsProvider.notifier).test();
                                      if (mounted) setState(() => _tested = true);
                                    })
                                  : openAppSettings,
                              child: Text(
                                on ? l.mNtTry : l.mNtTurnOn,
                                style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: c.inkBlue),
                              ),
                            ),
                          ],
                        ),
                      ),
                      if (_error != null) CcErrorText(_error!),
                      CcSection(l.mNtKinds),
                      CcGlass(
                        raised: true,
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 2),
                        child: Column(
                          children: [
                            for (final (i, k) in v.kinds.indexed) ...[
                              if (i > 0) Container(height: 1, color: c.hair),
                              _KindRow(
                                name: kindName(l, k),
                                hint: kindHint(l, k, v),
                                kind: k,
                                onChanged: k.locked
                                    ? null
                                    : (x) => _do(() => ref.read(notifySettingsProvider.notifier).setPhone(k, x)),
                              ),
                            ],
                          ],
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 10, 4, 14),
                        child: Text(l.mNtFoot, style: TextStyle(fontSize: 13, color: c.text2, height: 1.5)),
                      ),
                      CcGroup(
                        rows: [
                          CcIconRow(
                            icon: CupertinoIcons.moon_fill,
                            color: c.indigo,
                            label: l.ntSetDnd,
                            value: v.dndEnabled ? '${v.dndStart} – ${v.dndEnd}' : l.mNtDndOff,
                            onTap: () =>
                                Navigator.of(context)
                                    .push(CupertinoPageRoute<void>(builder: (_) => const QuietDevicesPage())),
                          ),
                        ],
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _KindRow extends StatelessWidget {
  const _KindRow({required this.name, required this.hint, required this.kind, required this.onChanged});
  final String name;
  final String hint;
  final NotifyKindSetting kind;
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 64),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 9),
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          name,
                          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: c.text),
                        ),
                      ),
                      if (kind.locked) ...[
                        const SizedBox(width: 6),
                        Icon(CupertinoIcons.lock, size: 13, color: c.text2),
                      ],
                    ],
                  ),
                  if (hint.isNotEmpty) ...[
                    const SizedBox(height: 3),
                    Text(hint, style: TextStyle(fontSize: 13, color: c.text2)),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 10),
            CcSwitch(value: kind.mobile, onChanged: onChanged),
          ],
        ),
      ),
    );
  }
}

/// 免打扰与设备 (screen 3).
class QuietDevicesPage extends ConsumerStatefulWidget {
  const QuietDevicesPage({super.key});

  @override
  ConsumerState<QuietDevicesPage> createState() => _QuietDevicesPageState();
}

class _QuietDevicesPageState extends ConsumerState<QuietDevicesPage> {
  String? _error;

  Future<void> _save(UpdateNotifySettings b) async {
    setState(() => _error = null);
    try {
      await ref.read(notifySettingsProvider.notifier).save(b);
    } on ApiFailure catch (e) {
      if (mounted) setState(() => _error = e.offline ? L.of(context).mLoginServerDown : e.message);
    }
  }

  Future<void> _pick(String now, ValueChanged<String> done) async {
    final p = now.split(':');
    var picked = DateTime(2000, 1, 1, int.tryParse(p.first) ?? 22, int.tryParse(p.last) ?? 0);
    final ok = await showCupertinoModalPopup<bool>(
      context: context,
      builder: (context) => CcSheet(
        children: [
          SizedBox(
            height: 200,
            child: CupertinoDatePicker(
              mode: CupertinoDatePickerMode.time,
              use24hFormat: true,
              initialDateTime: picked,
              onDateTimeChanged: (d) => picked = d,
            ),
          ),
          const SizedBox(height: 8),
          CcPrimaryButton(label: L.of(context).plActionOk, onPressed: () => Navigator.of(context).pop(true)),
        ],
      ),
    );
    if (ok == true) done(DateFormat('HH:mm').format(picked));
  }

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(notifySettingsProvider).value;
    final devices = ref.watch(devicesProvider).value ?? const <DeviceRow>[];
    final me = ref.watch(pushProvider.select((p) => p.deviceId));
    final locale = Localizations.localeOf(context).toLanguageTag();
    String seen(String? at) {
      final t = at == null ? null : DateTime.tryParse(at)?.toLocal();
      if (t == null) return '';
      final now = DateTime.now();
      return t.year == now.year && t.month == now.month && t.day == now.day
          ? l.mNtToday(DateFormat.Hm(locale).format(t))
          : DateFormat.MMMd(locale).format(t);
    }

    Widget clock(String value, ValueChanged<String> done) => GestureDetector(
      onTap: v!.dndEnabled ? () => _pick(value, done) : null,
      child: Container(
        width: 74,
        height: 38,
        alignment: Alignment.center,
        decoration: BoxDecoration(
          color: c.fill,
          borderRadius: BorderRadius.circular(CcSize.rMd),
          border: Border.all(color: c.stroke),
        ),
        child: Text(
          value,
          style: TextStyle(fontSize: 16, fontFamily: 'Menlo', color: v.dndEnabled ? c.text : c.text3),
        ),
      ),
    );
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.setNavNotify, title: l.mNtDndPage),
          Expanded(
            child: v == null
                ? const Center(child: CupertinoActivityIndicator())
                : ListView(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                    children: [
                      CcGlass(
                        raised: true,
                        padding: const EdgeInsets.all(4),
                        child: Column(
                          children: [
                            CcIconRow(
                              icon: CupertinoIcons.moon_fill,
                              color: c.indigo,
                              label: l.ntSetDnd,
                              trailing: CcSwitch(
                                value: v.dndEnabled,
                                onChanged: (x) => _save(UpdateNotifySettings(dndEnabled: x)),
                              ),
                            ),
                            Container(height: 1, margin: const EdgeInsets.only(left: 52, right: 8), color: c.hair),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(52, 8, 10, 10),
                              child: Row(
                                children: [
                                  Expanded(
                                    child: Text(l.mNtTime, style: TextStyle(fontSize: 16, color: c.text)),
                                  ),
                                  clock(v.dndStart, (x) => _save(UpdateNotifySettings(dndStart: x))),
                                  Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 10),
                                    child: Text(l.ntSetDndTo, style: TextStyle(fontSize: 15, color: c.text2)),
                                  ),
                                  clock(v.dndEnd, (x) => _save(UpdateNotifySettings(dndEnd: x))),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                      Padding(
                        padding: const EdgeInsets.fromLTRB(4, 10, 4, 0),
                        child: Text(
                          l.ntSetDndHint(v.dndEnd),
                          style: TextStyle(fontSize: 13, color: c.text2, height: 1.5),
                        ),
                      ),
                      if (_error != null) CcErrorText(_error!),
                      CcSection(l.ntSetDevices),
                      CcGlass(
                        raised: true,
                        padding: const EdgeInsets.all(4),
                        child: Column(
                          children: [
                            for (final (i, d) in devices.indexed) ...[
                              if (i > 0)
                                Container(height: 1, margin: const EdgeInsets.only(left: 52, right: 8), color: c.hair),
                              _DeviceRow(
                                name: d.id == me ? l.mNtThis(deviceName(l, d.platform)) : deviceName(l, d.platform),
                                seen: seen(d.lastSeenAt),
                                phone: d.platform == DevicePlatform.ios || d.platform == DevicePlatform.android,
                                on: d.pushOn,
                                onFix: d.id == me && !d.pushOn ? openAppSettings : null,
                              ),
                            ],
                          ],
                        ),
                      ),
                      CcSection(l.mNtWhere),
                      CcCard(
                        children: [
                          for (final (k, to) in [
                            (l.mNtGoReview, l.mNtGoReviewTo),
                            (l.mNtGoAsk, l.mNtGoAskTo),
                            (l.mNtGoRetest, l.mNtGoRetestTo),
                            (l.mNtGoCard, l.mNtGoCardTo),
                            (l.mNtGoFailed, l.mNtGoFailedTo),
                            (l.mNtGoExpired, l.mNtGoExpiredTo),
                          ])
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 12),
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  SizedBox(
                                    width: 96,
                                    child: Text(
                                      k,
                                      style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: c.text),
                                    ),
                                  ),
                                  Expanded(
                                    child: Text(to, style: TextStyle(fontSize: 14, color: c.text2)),
                                  ),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ],
                  ),
          ),
        ],
      ),
    );
  }
}

class _DeviceRow extends StatelessWidget {
  const _DeviceRow({required this.name, required this.seen, required this.phone, required this.on, this.onFix});
  final String name;
  final String seen;
  final bool phone;
  final bool on;
  final VoidCallback? onFix;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onFix,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
        child: Row(
          children: [
            Container(
              width: 30,
              height: 30,
              decoration: BoxDecoration(color: c.text3, borderRadius: BorderRadius.circular(CcSize.rSm)),
              child: Icon(
                phone ? CupertinoIcons.device_phone_portrait : CupertinoIcons.desktopcomputer,
                size: 17,
                color: const Color(0xFFFFFFFF),
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(name, style: TextStyle(fontSize: 16, color: c.text)),
                  if (seen.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(seen, style: TextStyle(fontSize: 13, color: c.text2)),
                  ],
                ],
              ),
            ),
            Text(
              on ? l.mNtPushOnShort : '${l.mNtPushOffShort}${onFix != null ? ' ›' : ''}',
              style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: on ? c.inkGreen : c.inkOrange),
            ),
          ],
        ),
      ),
    );
  }
}
