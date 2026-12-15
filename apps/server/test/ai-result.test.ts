// AI 说明的引用核对（06 §16.12 第 8 步）：每句引用的检查项对到这次判定的证据，对不上的标未核实
import type { AiEvidence } from '@cloudcraft/core-protocol';
import { describe, expect, it } from 'vitest';
import { checkClaims } from '../src/service/ai-result.ts';

const ev = (no: number, kind: string, ok = true): AiEvidence => ({
  no,
  id: `00000000-0000-4000-8000-00000000000${no}`,
  kind,
  repo: 'web',
  ok,
  commit_sha: 'a'.repeat(40),
  command: 'pnpm test',
  exit_code: ok ? 0 : 1,
  log_ref: null,
  producer: 'runner:x',
  at: new Date(0).toISOString(),
});

describe('AI 说明的引用核对', () => {
  it('引用的检查在这次判定里都有、都对得上才算核实；没引用、这次没跑、引用的没过都标未核实', () => {
    const evidence = [
      ev(1, 'base-accept'),
      ev(2, 'head-accept'),
      ev(3, 'reverse-accept'),
      ev(4, 'head-tests', false),
    ];
    expect(
      checkClaims(
        [
          { text: '根因', cites: ['before', 'after'] },
          { text: '改法有效', cites: ['reversed'] },
          { text: '顺手改了测试', cites: [] },
          { text: '构建通过', cites: ['build'] },
          { text: '原有测试都过了', cites: ['tests'] },
          // 一项有、一项没有：整句不算核实，有的那项照样给编号
          { text: '改之后通过、构建也过', cites: ['after', 'build'] },
        ],
        evidence,
      ),
    ).toEqual([
      { text: '根因', evidence: [1, 2], unverified: null },
      { text: '改法有效', evidence: [3], unverified: null },
      { text: '顺手改了测试', evidence: [], unverified: 'no_cite' },
      { text: '构建通过', evidence: [], unverified: 'not_this_commit' },
      { text: '原有测试都过了', evidence: [4], unverified: 'conflict' },
      { text: '改之后通过、构建也过', evidence: [2], unverified: 'not_this_commit' },
    ]);
  });

  it('Bug 没有盲写的检查时，AI 自己的复现测试和浏览器复现也算改之前 / 改之后', () => {
    expect(
      checkClaims(
        [{ text: '复现了', cites: ['before'] }],
        [ev(1, 'browser-base'), ev(2, 'base-repro')],
      ),
    ).toEqual([{ text: '复现了', evidence: [1, 2], unverified: null }]);
  });
});
