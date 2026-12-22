// The Dock「发布」row of a flow without a test or production stage (01 §10.18): it says where the merge into
// main stands, never a test environment. The same cases as packages/workbench-ui/src/release-list.test.ts.
import 'package:cloudcraft/api/export.dart';
import 'package:cloudcraft/core/release.dart';
import 'package:cloudcraft/l10n/app_localizations.dart';
import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('single trunk rows go from waiting to merge to merged; other flows as before', () {
    final l = lookupL(const Locale('zh'));
    final now = DateTime.parse('2026-12-22T10:00:00Z');
    (String, String, double?) says(Map<String, Object?> over) {
      final vm = releaseRowVM(
        ReleaseRow.fromJson({
          'key': 'k',
          'ticket_id': 't',
          'ticket_no': 'M-1',
          'ticket_title': '排序反了',
          'round_no': 1,
          'stage': 'production',
          'stages': {'test': false, 'production': false},
          'environment_name': null,
          'repo': null,
          'version': null,
          'bundle_no': null,
          'group': 'running',
          'state': 'before',
          'step': null,
          'steps_done': 0,
          'mine': true,
          'conflict': false,
          'person_id': null,
          'assignee_id': null,
          'reviewers': null,
          'tester_id': null,
          'at': '2026-12-22T09:50:00Z',
          'rolled_back': null,
          ...over,
        }),
        const {},
        l,
        now,
      );
      return (vm.title, vm.note, vm.progress);
    }

    expect(says({}), ('M-1 → 主分支', '审核通过 · 待合回主分支', null));
    expect(says({'state': 'releasing', 'step': 0}), ('M-1 → 主分支', '试合并中', 0.0));
    expect(says({'state': 'releasing', 'step': 3, 'steps_done': 3}), ('M-1 → 主分支', '合回主分支中', 0.75));
    expect(says({'state': 'merge_review', 'step': 2, 'group': 'waiting'}).$2, '等你审核 MR · 合回主分支');
    expect(says({'state': 'effective', 'group': 'done'}).$2, startsWith('已合入主分支 · '));
    expect(says({'stages': {'test': false, 'production': true}}).$1, 'M-1 → 正式环境');
    const both = {'test': true, 'production': true};
    expect(says({'stage': 'test', 'stages': both}), ('M-1 → 测试环境', '审核通过 · 待发测试', null));
  });
}
