// AI 同事出网 (定稿图 `移动端-AI同事出网`, AC4d-3c): what each kind of computer may reach, the rules, the upload
// limit and this week's numbers; 出网记录; one rule. The phone only looks: rules, secrets and the limit are
// changed on the computer (packages/workbench-ui/src/settings-ai-egress.tsx).
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/export.dart';
import '../core/session.dart' show ApiFailure;
import '../core/settings.dart';
import '../core/theme.dart';
import '../core/tickets.dart' show shortTime;
import '../gen/tokens.dart';
import '../l10n/app_localizations.dart';
import '../ui/page_parts.dart';
import '../ui/widgets.dart';

const _sep = ' · ';
const _mono = 'Menlo';

class EgressPage extends ConsumerWidget {
  const EgressPage({super.key, required this.back});
  final String back;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l = L.of(context);
    final c = context.cc;
    final v = ref.watch(aiEgressProvider);
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: back, title: l.aegTitle),
          Expanded(
            child: switch (v) {
              AsyncData(:final value) => ListView(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 40),
                children: [
                  CcCard(
                    children: [
                      _Kv(l.aegKindVerify, l.aegKindVerifyLine, tone: c.inkRed),
                      _Kv(l.aegKindTask, l.aegKindTaskLine, tone: c.inkBlue),
                      _Kv(l.aegKindScratch, l.aegKindScratchLine, tone: c.inkBlue),
                      _Kv(l.aegKindPersonal, l.aegKindPersonalLine, tone: c.inkGreen),
                    ],
                  ),
                  CcSection(l.aegMRules(value.rules.length)),
                  if (value.rules.isEmpty)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: Text(l.aegRulesNone, style: TextStyle(fontSize: 13, color: c.text3)),
                    )
                  else
                    CcGroup(
                      rows: [
                        for (final r in value.rules)
                          _RuleRow(
                            r,
                            onTap: () =>
                                Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => _RulePage(r))),
                          ),
                      ],
                    ),
                  const SizedBox(height: 10),
                  CcCard(
                    children: [
                      _Kv(l.aegUpload, '${value.uploadLimitMb} MB'),
                      _Kv(l.aegWeekSecret, l.aegMTimes(value.week.secret)),
                      _Kv(
                        l.aegWeekBlocked,
                        l.aegMTimes(value.week.blocked),
                        tone: value.week.blocked > 0 ? c.inkRed : null,
                        onTap: () =>
                            Navigator.of(context).push(CupertinoPageRoute<void>(builder: (_) => const _LogPage())),
                      ),
                    ],
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(6, 12, 6, 0),
                    child: Text(l.aegMPc, style: TextStyle(fontSize: 12, color: c.text3, height: 1.55)),
                  ),
                ],
              ),
              AsyncError(:final error) => Center(child: CcErrorText(ApiFailure.from(error).message)),
              _ => const Center(child: CupertinoActivityIndicator()),
            },
          ),
        ],
      ),
    );
  }
}

/// 任务工作区、草稿沙箱 / 三种电脑 / one of them
String _kinds(L l, List<AiEgressKindSchema> k) {
  final s = k.toSet();
  if (s.length == 3) return l.aegMKindsAll;
  if (s.length == 2 && s.containsAll([AiEgressKindSchema.task, AiEgressKindSchema.scratch])) return l.aegMTaskScratch;
  return [
    for (final x in AiEgressKindSchema.values)
      if (s.contains(x)) _kindName(l, x.json!),
  ].join(l.ikSep);
}

String _kindName(L l, String kind) => switch (kind) {
  'verify' => l.aegKindVerify,
  'task' => l.aegKindTask,
  'scratch' => l.aegKindScratch,
  _ => l.aegKindPersonal,
};

/// `.mkv`: a name at the left and what it holds at the right, a chevron when it opens something.
class _Kv extends StatelessWidget {
  const _Kv(this.name, this.value, {this.tone, this.onTap, this.mono = false, this.strong = true});
  final String name;
  final String value;
  final Color? tone;
  final VoidCallback? onTap;
  final bool mono;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: CcSize.mRowH),
        child: Row(
          children: [
            Text(name, style: TextStyle(fontSize: 13, color: c.text2)),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                value,
                textAlign: TextAlign.right,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: strong ? FontWeight.w600 : FontWeight.w500,
                  fontFamily: mono ? _mono : null,
                  color: tone ?? c.text,
                ),
              ),
            ),
            if (onTap != null) ...[
              const SizedBox(width: 6),
              Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ],
        ),
      ),
    );
  }
}

/// 只读 / 能改
Widget _rw(L l, bool write) => write ? CcTag(l.aegWrite, tone: CcTagTone.orange) : CcTag(l.aegRead);

/// the purple tag with the key and the variable name
class _SecretTag extends StatelessWidget {
  const _SecretTag(this.env);
  final String env;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Container(
      height: 20,
      padding: const EdgeInsets.symmetric(horizontal: 7),
      decoration: BoxDecoration(color: c.fill, borderRadius: BorderRadius.circular(CcSize.rXs)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          CcKeyIcon(size: 10, color: c.inkPurple),
          const SizedBox(width: 4),
          Text(
            env,
            style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: c.inkPurple, height: 1),
          ),
        ],
      ),
    );
  }
}

/// host + path, the path lighter
class _Where extends StatelessWidget {
  const _Where(this.host, this.path, {this.size = 13});
  final String host;
  final String path;
  final double size;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    return Text.rich(
      TextSpan(
        style: TextStyle(fontSize: size, fontFamily: _mono, fontWeight: FontWeight.w700, color: c.text),
        children: [
          TextSpan(text: host),
          TextSpan(
            text: path,
            style: TextStyle(fontWeight: FontWeight.w500, color: c.text3),
          ),
        ],
      ),
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
    );
  }
}

class _RuleRow extends StatelessWidget {
  const _RuleRow(this.r, {required this.onTap});
  final AiEgressRule r;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 56),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    _Where(r.host, r.pathPrefix),
                    const SizedBox(height: 3),
                    Row(
                      children: [
                        _rw(l, r.write),
                        if (r.secret != null) ...[const SizedBox(width: 6), _SecretTag(r.secret!.env)],
                        const SizedBox(width: 6),
                        Flexible(
                          child: Text(
                            _kinds(l, r.kinds),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, color: c.text3),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
              Icon(CupertinoIcons.chevron_right, size: 15, color: c.text3),
            ],
          ),
        ),
      ),
    );
  }
}

/// A blue (or orange) line under a card.
class _Note extends StatelessWidget {
  const _Note(this.text, {this.icon, this.orange = false});
  final String text;
  final IconData? icon;
  final bool orange;

  @override
  Widget build(BuildContext context) {
    final c = context.cc;
    final tone = orange ? c.orange : c.blue;
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: tint(tone, .09),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: tint(tone, orange ? .28 : .22)),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (icon != null) ...[
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: Icon(icon, size: 14, color: c.inkBlue),
            ),
            const SizedBox(width: 8),
          ],
          Expanded(
            child: Text(text, style: TextStyle(fontSize: 12, color: c.text2, height: 1.55)),
          ),
        ],
      ),
    );
  }
}

/// 一条规则 (screen 3): which requests, where it is used, which secret it carries.
class _RulePage extends StatelessWidget {
  const _RulePage(this.r);
  final AiEgressRule r;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final s = r.secret;
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.aegTitle, title: l.aegMRule),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 6, 16, 40),
              children: [
                Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 2), child: _Where(r.host, r.pathPrefix, size: 17)),
                if (r.note.isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4),
                    child: Text(r.note, style: TextStyle(fontSize: 12, color: c.text3)),
                  ),
                CcSection(l.aegRuleWhat),
                CcCard(
                  children: [
                    _Kv(l.aegRuleHost, r.host, mono: true),
                    _Kv(l.aegRulePath, r.pathPrefix, mono: true),
                    _Kv(l.aegRuleMethod, r.write ? l.aegWrite : l.aegRead),
                    _Kv(l.aegRuleKinds, _kinds(l, r.kinds)),
                  ],
                ),
                if (r.write) _Note(l.aegMWriteWarn, orange: true),
                CcSection(l.aegRuleSecret),
                if (s == null)
                  CcCard(children: [_Kv(l.aegRuleEnv, l.aegSecretNone, strong: false)])
                else ...[
                  CcCard(
                    children: [
                      _Kv(l.aegRuleEnv, s.env, mono: true),
                      if (s.setByName != null)
                        _Kv(
                          l.aegMSetBy,
                          [s.setByName!, if (s.setAt != null) shortTime(s.setAt!, l, DateTime.now())].join(' '),
                        ),
                      _Kv(l.aegMWeekUses, l.aegMTimes(s.weekUses)),
                    ],
                  ),
                  _Note(l.aegMSecretNote, icon: CupertinoIcons.lock),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 出网记录 (screen 2): secrets swapped in and requests blocked, together or one kind.
class _LogPage extends ConsumerStatefulWidget {
  const _LogPage();

  @override
  ConsumerState<_LogPage> createState() => _LogPageState();
}

/// the segmented control's values: null is not one, so all of them is its own
enum _Tab { all, secret, blocked }

class _LogPageState extends ConsumerState<_LogPage> {
  _Tab tab = _Tab.all;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final outcome = switch (tab) {
      _Tab.all => null,
      _Tab.secret => AiEgressLogFilter.secret,
      _Tab.blocked => AiEgressLogFilter.blocked,
    };
    final list = ref.watch(aiEgressEventsProvider(outcome));
    final limit = ref.watch(aiEgressProvider).value?.uploadLimitMb ?? 0;
    final n = list.value?.counts;
    String seg(String label, int? count) => count == null ? label : l.aegMSeg(label, count);
    return CcPushedPage(
      child: Column(
        children: [
          CcNavBar(back: l.aegTitle, title: l.aegLog),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
            child: CcSegmented<_Tab>(
              items: [
                (_Tab.all, Text(seg(l.aegLogAll, n?.all))),
                (_Tab.secret, Text(seg(l.aegLogSecret, n?.secret))),
                (_Tab.blocked, Text(seg(l.aegLogBlocked, n?.blocked))),
              ],
              value: tab,
              onChanged: (t) => setState(() => tab = t),
            ),
          ),
          Expanded(
            child: switch (list) {
              AsyncData(:final value) when value.items.isEmpty => Center(
                child: Text(l.aegLogNone, style: TextStyle(fontSize: 13, color: c.text3)),
              ),
              AsyncData(:final value) => ListView(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
                children: [
                  CcGroup(rows: [for (final e in value.items) _EventRow(e, limit: limit)]),
                ],
              ),
              AsyncError(:final error) => Center(child: CcErrorText(ApiFailure.from(error).message)),
              _ => const Center(child: CupertinoActivityIndicator()),
            },
          ),
        ],
      ),
    );
  }
}

/// TK-20833 的任务工作区、林某的草稿沙箱 (settings-ai-egress.tsx `computerOf`)
String _computer(L l, AiEgressEvent e) {
  final kind = _kindName(l, e.computerKind);
  if (e.computerTicket != null) return l.aegOnTicket(kind, e.computerTicket!);
  if (e.computerOwner != null) return l.aegOnOwner(kind, e.computerOwner!);
  return kind;
}

class _EventRow extends StatelessWidget {
  const _EventRow(this.e, {required this.limit});
  final AiEgressEvent e;
  final int limit;

  @override
  Widget build(BuildContext context) {
    final l = L.of(context);
    final c = context.cc;
    final why = (e.reason ?? '').replaceFirst('egress.', '');
    final (Widget icon, String title) = switch (e.outcome) {
      AiEgressEventOutcome.secret => (
        CcKeyIcon(size: 15, color: c.inkPurple),
        e.secretEnv == null ? l.aegWeekSecret : l.aegEvSecret(e.secretEnv!),
      ),
      AiEgressEventOutcome.codeHostWrite => (
        Icon(CupertinoIcons.pencil, size: 15, color: c.inkOrange),
        l.aegEvCodeHostWrite,
      ),
      _ => (Icon(CupertinoIcons.xmark, size: 15, color: c.inkRed), e.reasonText ?? ''),
    };
    final target = e.method == 'CONNECT' || e.method == 'GET' ? '${e.host}${e.path}' : '${e.method} ${e.host}${e.path}';
    final detail = switch (why) {
      'upload_too_large' when e.uploadBytes != null => l.aegWhyUpload(limit, (e.uploadBytes! / 1048576).ceil()),
      'secret_elsewhere' => l.aegWhySecretElsewhere,
      _ => null,
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(10, 11, 10, 11),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: icon),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        title,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: c.text),
                      ),
                    ),
                    const SizedBox(width: 6),
                    Text(shortTime(e.at, l, DateTime.now()), style: TextStyle(fontSize: 12, color: c.text3)),
                  ],
                ),
                const SizedBox(height: 3),
                Text(
                  target,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontFamily: _mono, color: c.text2),
                ),
                const SizedBox(height: 3),
                Text(
                  [?detail, _computer(l, e)].join(_sep),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: c.text3),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
