import { describe, expect, it } from 'vitest';
import { judge, verdictCommit } from './check-runner.ts';
import { riskOf } from './ticket-service.ts';

const repo = (files: string[]) => ({
  repo: 'web',
  branch: 'fix/main/M-1',
  base_sha: 'b',
  head_sha: 'h',
  files,
  added: 3,
  deleted: 1,
});
const held = {
  repro_fails_before: true,
  repro_passes_after: true,
  repro_fails_reversed: true,
  acceptance_fails_before: true,
  acceptance_passes_after: true,
  acceptance_fails_reversed: true,
  tests: true,
};

describe('检查运行器的判定（06 §16.12 第 6、7 步）', () => {
  it('都过了、没碰保护路径才是 pass；有一项没过是 fail；碰了保护路径最高 needs_human 且是 L2', () => {
    const plain = riskOf([repo(['M src/sort.ts', 'A src/sort.test.ts'])], []);
    expect(judge({ checks: held, risk: plain, mismatch: null })).toEqual({
      result: 'pass',
      level: 'L0',
      reasons: [],
    });
    expect(
      judge({ checks: { ...held, repro_fails_reversed: false }, risk: plain, mismatch: null }),
    ).toEqual({ result: 'fail', level: 'L0', reasons: ['failed:repro_fails_reversed'] });

    for (const [file, reason] of [
      ['M .github/workflows/ci.yml', 'ci_config'],
      ['M .gitlab/ci/test.yml', 'ci_config'],
      ['M .gitlab-ci.yml', 'ci_config'],
      ['M public/app.min.js', 'generated_file'],
      ['M src/__generated__/api.ts', 'generated_file'],
      ['M package.json', 'dependency_change'],
      ['M src/auth/login.ts', 'high_risk_path'],
      ['M accept/sort.test.ts', 'acceptance_check'],
    ] as const) {
      const risk = riskOf([repo(['M src/sort.ts', file])], [], {}, ['web/accept/sort.test.ts']);
      expect(risk.reasons).toContain(reason);
      expect(judge({ checks: held, risk, mismatch: null })).toEqual({
        result: 'needs_human',
        level: 'L2',
        reasons: [`protected:${reason}`],
      });
    }
    // a CI path is matched as a whole, not as a part of another name
    expect(riskOf([repo(['M src/gitlab-ci.ts'])], []).reasons).toEqual([]);
  });

  it('判断不了的交人：没有验收检查、没有复现、没做反向验证、交付核对没过', () => {
    const risk = riskOf([repo(['M src/sort.ts'])], []);
    expect(judge({ checks: { tests: true }, risk, mismatch: null }).reasons).toEqual([
      'no_acceptance',
      'no_repro',
    ]);
    const noReverse: Record<string, boolean> = { ...held };
    delete noReverse.acceptance_fails_reversed;
    expect(judge({ checks: noReverse, risk, mismatch: null })).toMatchObject({
      result: 'needs_human',
      reasons: ['no_reverse'],
    });
    // the acceptance check is the repro: the fixer's own is not needed beside it
    const own = ['repro_fails_before', 'repro_passes_after', 'repro_fails_reversed'];
    expect(
      judge({
        checks: Object.fromEntries(Object.entries(held).filter(([k]) => !own.includes(k))),
        risk,
        mismatch: null,
      }).result,
    ).toBe('pass');
    // a browser repro cannot be run with the fix taken out: it alone is no reason to ask
    expect(
      judge({
        checks: {
          browser_fails_before: true,
          browser_passes_after: true,
          acceptance_fails_before: true,
          acceptance_passes_after: true,
          acceptance_fails_reversed: true,
        },
        risk,
        mismatch: null,
      }).result,
    ).toBe('pass');
    expect(judge({ checks: held, risk, mismatch: 'facts.head_mismatch:web' }).reasons).toEqual([
      'facts.head_mismatch:web',
    ]);
  });

  it('验收检查自己靠不住交人，不算改错了；改之后没过才退回', () => {
    const risk = riskOf([repo(['M src/sort.ts'])], []);
    expect(
      judge({
        checks: { ...held, acceptance_fails_before: false, acceptance_passes_after: false },
        risk,
        mismatch: null,
      }),
    ).toEqual({ result: 'needs_human', level: 'L0', reasons: ['acceptance_not_failing_before'] });
    expect(
      judge({ checks: { ...held, acceptance_fails_reversed: false }, risk, mismatch: null }),
    ).toMatchObject({ result: 'needs_human', reasons: ['acceptance_not_failing_reversed'] });
    expect(
      judge({ checks: { ...held, acceptance_passes_after: false }, risk, mismatch: null }),
    ).toMatchObject({ result: 'fail', reasons: ['failed:acceptance_passes_after'] });
  });

  it('几个仓库的判定绑定每个仓库的提交，按名字排好', () => {
    expect(
      verdictCommit([
        { repo: 'web', base_sha: 'a', head_sha: '2' },
        { repo: 'lib', base_sha: 'b', head_sha: '1' },
      ]),
    ).toBe('lib@1 web@2');
  });
});
