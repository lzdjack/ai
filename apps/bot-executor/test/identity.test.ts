// 装成服务的执行器把一次性令牌一直留在环境里（install.sh 的 env 文件）：重启不能拿用过的令牌再注册
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadOrEnroll } from '../src/runner/identity.ts';
import type { RunnerTransport } from '../src/runner/transport.ts';

describe('执行器身份（装成服务时）', () => {
  it('同一个令牌重启用已有身份；重装换了令牌才重新注册', async () => {
    const used = new Set<string>();
    let n = 0;
    const transport = {
      registerRunner: async (b: { enroll_token: string }) => {
        // the server takes a token once
        if (used.has(b.enroll_token)) throw new Error('runner not recognised');
        used.add(b.enroll_token);
        return { runner_id: `r${++n}`, workspace_id: 'ws' };
      },
      accepts: async () => true,
    } as unknown as RunnerTransport;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-identity-'));
    const start = (enrollToken?: string) =>
      loadOrEnroll({ dir, server: 'https://cc.example', transport, enrollToken });

    expect(await start('tok-1')).toMatchObject({ runnerId: 'r1', enrolled: true });
    expect(await start('tok-1')).toMatchObject({ runnerId: 'r1', enrolled: false });
    expect(await start()).toMatchObject({ runnerId: 'r1', enrolled: false });
    expect(await start('tok-2')).toMatchObject({ runnerId: 'r2', enrolled: true });
    expect(await start('tok-2')).toMatchObject({ runnerId: 'r2', enrolled: false });
    expect(n).toBe(2);
  });
});
