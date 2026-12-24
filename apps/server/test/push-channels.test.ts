// Apple's provider token (docs/06 §3.7, §13.6 item 4): the server signs it with the push key from the
// developer account, reuses it until it is 50 minutes old and signs a new one after Apple refuses it. A
// plain HTTP server stands for APNs; no database.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '@cloudcraft/config';
import type { PhonePush } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apnsToken, apnsTokens, pushChannels, type ApnsKey } from '../src/service/push-channels.ts';
import { pushSettings } from '../src/service/settings.ts';

const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const key: ApnsKey = { keyId: 'ABC123DEFG', teamId: 'TEAM123456', privateKey: pair.privateKey };

const part = (jwt: string, i: number) =>
  JSON.parse(Buffer.from(jwt.split('.')[i] ?? '', 'base64url').toString()) as Record<
    string,
    unknown
  >;

const push: PhonePush = {
  notification_id: 'n-1',
  workspace_id: 'w-1',
  ref_type: 'ticket',
  ref_id: 't-1',
  kind: 'review',
  title: '待你审核',
  body: 'M-1',
  critical: false,
};

let server: http.Server;
let base = '';
const seen: (string | undefined)[] = [];
let refuse = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push(req.headers.authorization);
    req.resume();
    if (refuse > 0) {
      refuse -= 1;
      res.writeHead(403).end(JSON.stringify({ reason: 'ExpiredProviderToken' }));
    } else res.writeHead(200).end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('苹果推送令牌', () => {
  it('ES256 签名、带密钥 ID 和团队 ID，用公钥验得过', () => {
    const jwt = apnsToken(key, 1_800_000_000_000);
    expect(part(jwt, 0)).toEqual({ alg: 'ES256', kid: 'ABC123DEFG' });
    expect(part(jwt, 1)).toEqual({ iss: 'TEAM123456', iat: 1_800_000_000 });
    const [h, c, s] = jwt.split('.') as [string, string, string];
    const ok = crypto.verify(
      'sha256',
      Buffer.from(`${h}.${c}`),
      {
        key: pair.publicKey,
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(s, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('50 分钟内复用同一个，到点或 reset 后换新', () => {
    let now = 1_800_000_000_000;
    const t = apnsTokens(key, () => now);
    const first = t.get();
    now += 49 * 60_000;
    expect(t.get()).toBe(first);
    now += 60_000;
    const second = t.get();
    expect(second).not.toBe(first);
    now += 1000;
    t.reset();
    expect(t.get()).not.toBe(second);
  });

  it('请求带上令牌；苹果回 403 后下一次用新令牌', async () => {
    const apns = pushChannels({
      apnsUrl: base,
      apnsTopic: 'dev.test',
      apnsKey: key,
      timeoutMs: 5000,
    }).get('apns');
    seen.length = 0;
    expect(await apns?.send('device-1', push)).toBe('ok');
    expect(await apns?.send('device-1', push)).toBe('ok');
    expect(seen[0]).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(seen[1]).toBe(seen[0]);
    refuse = 1;
    await new Promise((r) => setTimeout(r, 1100)); // a new token differs only by its second
    expect(await apns?.send('device-1', push)).toBe('failed');
    expect(await apns?.send('device-1', push)).toBe('ok');
    expect(seen[3]).not.toBe(seen[2]);
  });

  it('不配密钥就不带令牌（模拟推送服务）', async () => {
    const apns = pushChannels({ apnsUrl: base, apnsTopic: 'dev.test', timeoutMs: 5000 }).get(
      'apns',
    );
    seen.length = 0;
    expect(await apns?.send('device-1', push)).toBe('ok');
    expect(seen[0]).toBeUndefined();
  });
});

describe('推送配置', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-apns-'));
  fs.mkdirSync(path.join(dir, 'keys'));
  const config = (extra: Partial<Config>) =>
    ({
      CC_DATA_DIR: dir,
      CC_PUSH_APNS_URL: base || 'http://127.0.0.1:1',
      CC_PUSH_APNS_TOPIC: 'dev.test',
      CC_PUSH_TIMEOUT_MS: 5000,
      ...extra,
    }) as Config;
  const ids = { CC_PUSH_APNS_KEY_ID: 'ABC123DEFG', CC_PUSH_APNS_TEAM_ID: 'TEAM123456' };

  it('三样都没有就不签；只配一半启动就报错', () => {
    expect(pushSettings(config({})).apnsKey).toBeUndefined();
    expect(() => pushSettings(config(ids))).toThrow(/APNs push key incomplete/);
  });

  it('密钥文件和两个 ID 都在就读出密钥', () => {
    fs.writeFileSync(
      path.join(dir, 'keys', 'apns.p8'),
      pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    );
    expect(pushSettings(config(ids)).apnsKey?.keyId).toBe('ABC123DEFG');
    expect(() => pushSettings(config({ CC_PUSH_APNS_KEY_ID: 'ABC123DEFG' }))).toThrow(/incomplete/);
  });
});
