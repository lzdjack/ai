// 模拟身份提供方的自签证书：序列号是随机的，编码错了只在少数密钥上出现（1/256），这里直接给定序列号。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { buildSim } from '../index.ts';
import { StateStore } from '../state.ts';
import { selfSigned } from './index.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-sim-sso-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

const AUTHN = `<samlp:AuthnRequest xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" ID="_1" Version="2.0" AssertionConsumerServiceURL="http://cloudcraft.test/sso/x/acs"><saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">http://cloudcraft.test/sso/x</saml:Issuer></samlp:AuthnRequest>`;

describe('模拟身份提供方（M3p）', () => {
  it.each([
    ['首字节是 0，后面的最高位是 0', '000800150b76ad67', '0800150B76AD67'],
    ['连着几个 0', '0000000102030405', '0102030405'],
    ['首字节是 0，后面的最高位是 1', '00ff00150b76ad67', 'FF00150B76AD67'],
    ['首字节的最高位是 1', 'ff0800150b76ad67', 'FF0800150B76AD67'],
    ['普通的', '7a0800150b76ad67', '7A0800150B76AD67'],
  ])('序列号%s：证书读得出来，SAML 登录能签出断言', async (_name, serial, read) => {
    const cert = selfSigned(privateKey, publicKey, Buffer.from(serial, 'hex'));
    const x = new crypto.X509Certificate(cert);
    expect(x.serialNumber).toBe(read);
    expect(x.verify(publicKey)).toBe(true);

    const dataDir = fs.mkdtempSync(path.join(tmp, 'd-'));
    const store = new StateStore(path.join(dataDir, 'sim'));
    store.data.sso = {
      key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
      cert: cert.toString('base64'),
    };
    store.save();
    const app = await buildSim({ dataDir });
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/sso/saml/login',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({
          SAMLRequest: zlib.deflateRawSync(AUTHN).toString('base64'),
          email: 'it@beta.test',
          decision: 'allow',
        }).toString(),
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.body).toContain('action="http://cloudcraft.test/sso/x/acs"');
    } finally {
      await app.close();
    }
  });
});
