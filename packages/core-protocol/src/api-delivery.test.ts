import { expect, it } from 'vitest';
import { approvalStage } from './api-delivery.ts';

const test = ['test_mr_open', 'test_mr_review', 'test_mr_merge', 'test_build', 'test_release'];
const prod = ['main_request', 'main_mr_open', 'prod_request', 'prod_build', 'prod_release'];

it('人工确认挡住哪个环境：排在所有测试步骤之后的算正式，其余算测试', () => {
  expect(approvalStage(['gate_a', ...test, 'retest', ...prod], 'gate_a')).toBe('test');
  // between the release to test and its retest
  expect(approvalStage([...test, 'gate_a', 'retest', ...prod], 'gate_a')).toBe('test');
  expect(approvalStage([...test, 'retest', 'gate_a', ...prod], 'gate_a')).toBe('production');
  expect(approvalStage(['main_mr_open', 'gate_a', 'prod_build'], 'gate_a')).toBe('production');
});

it('跨仓库的步骤带仓库号也认得出', () => {
  const keys = ['gate_test_upgrade@r1', 'test_build@r1', 'test_build@r2', 'gate_main_upgrade@r1'];
  expect(approvalStage(keys, 'gate_test_upgrade@r1')).toBe('test');
  expect(approvalStage(keys, 'gate_main_upgrade@r1')).toBe('production');
});
