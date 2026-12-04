// 跨仓升版的 Bot 步骤（04 §5 规则②③）：版本号怎么取、依赖范围怎么改、什么算纯升级提交、
// 同一提交重发时复用已发布的版本，以及发版报文。
import { describe, expect, it } from 'vitest';
import {
  applyBumps,
  bumpRange,
  nextVersion,
  npmRegistry,
  publishedFrom,
  strayFiles,
} from '../src/steps/npm-package.ts';

describe('跨仓升版', () => {
  it('版本号取仓库最新和 package.json 里较大的一个再加补丁位；范围保留 ^ / ~', () => {
    expect(nextVersion('1.4.2', '1.4.0')).toBe('1.4.3');
    expect(nextVersion(null, '2.0.0')).toBe('2.0.1');
    expect(nextVersion('1.4.9', '1.5.0')).toBe('1.5.1');
    expect(nextVersion(null, undefined)).toBe('0.0.1');
    expect(bumpRange('^1.4.2', '1.4.3')).toBe('^1.4.3');
    expect(bumpRange('~1.4.2', '1.4.3')).toBe('~1.4.3');
    expect(bumpRange('1.4.2', '1.4.3')).toBe('1.4.3');

    const m = {
      dependencies: { '@demo/ui-kit': '^1.4.2', react: '^18.0.0' },
      devDependencies: { '@demo/ui-kit': '^1.4.2' },
    };
    expect(applyBumps(m, [{ package: '@demo/ui-kit', version: '1.4.3' }])).toEqual([
      { package: '@demo/ui-kit', from: '^1.4.2', to: '^1.4.3' },
      { package: '@demo/ui-kit', from: '^1.4.2', to: '^1.4.3' },
    ]);
    expect(m.dependencies.react).toBe('^18.0.0');
    // 已经是这个版本：不再改
    expect(applyBumps(m, [{ package: '@demo/ui-kit', version: '1.4.3' }])).toEqual([]);

    // 纯升级提交只许改 package.json 和锁文件
    expect(strayFiles(' M package.json\n M pnpm-lock.yaml\n')).toEqual([]);
    expect(strayFiles(' M package.json\n?? src/x.ts\n')).toEqual(['src/x.ts']);
  });

  it('同一提交已经发过就复用；发版报文带 gitHead、压缩包和令牌', async () => {
    const head = 'c'.repeat(40);
    expect(publishedFrom({ versions: { '1.4.3': { gitHead: head } } }, head)).toBe('1.4.3');
    expect(publishedFrom({ versions: { '1.4.3': { gitHead: 'd' } } }, head)).toBeNull();
    expect(publishedFrom(null, head)).toBeNull();

    const calls: { url: string; init?: RequestInit }[] = [];
    const reg = npmRegistry({
      url: 'http://npm.test/npm/',
      token: 't0k',
      fetch: (async (url: string, init?: RequestInit) => {
        calls.push({ url, init });
        return new Response(init?.method === 'PUT' ? '{}' : 'nope', {
          status: init?.method === 'PUT' ? 201 : 404,
        });
      }) as typeof fetch,
    });
    expect(await reg.packument('@demo/ui-kit')).toBeNull();
    await reg.publish({
      manifest: { name: '@demo/ui-kit', version: '1.4.2' },
      version: '1.4.3',
      tarball: Buffer.from('tgz'),
      gitHead: head,
    });
    expect(calls[0]!.url).toBe('http://npm.test/npm/@demo%2fui-kit');
    const put = calls[1]!;
    expect((put.init!.headers as Record<string, string>).authorization).toBe('Bearer t0k');
    const body = JSON.parse(String(put.init!.body));
    expect(body.versions['1.4.3']).toMatchObject({ version: '1.4.3', gitHead: head });
    expect(body.versions['1.4.3'].dist.tarball).toBe(
      'http://npm.test/npm/@demo%2fui-kit/-/ui-kit-1.4.3.tgz',
    );
    expect(Buffer.from(body._attachments['@demo/ui-kit-1.4.3.tgz'].data, 'base64').toString()).toBe(
      'tgz',
    );
  });
});
