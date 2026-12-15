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
    ] as const) {
      const risk = riskOf([repo(['M src/sort.ts', file])], []);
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

  it('判断不了的交人：没有复现、没做反向验证、交付核对没过', () => {
    const risk = riskOf([repo(['M src/sort.ts'])], []);
    expect(judge({ checks: { tests: true }, risk, mismatch: null }).reasons).toEqual(['no_repro']);
    const noReverse: Record<string, boolean> = { ...held };
    delete noReverse.repro_fails_reversed;
    expect(judge({ checks: noReverse, risk, mismatch: null })).toMatchObject({
      result: 'needs_human',
      reasons: ['no_reverse'],
    });
    // a browser repro cannot be run with the fix taken out: it alone is no reason to ask
    expect(
      judge({
        checks: { browser_fails_before: true, browser_passes_after: true },
        risk,
        mismatch: null,
      }).result,
    ).toBe('pass');
    expect(judge({ checks: held, risk, mismatch: 'facts.head_mismatch:web' }).reasons).toEqual([
      'facts.head_mismatch:web',
    ]);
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
