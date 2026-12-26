import { describe, expect, it } from 'vitest';
import { cutLog, maskLog, maskedHit } from './log-mask.ts';

const KEY = `-----BEGIN RSA PRIVATE KEY-----
MIIEowIBAAKCAQEA1c7+9z5Pad7OejecsQ0buOz1yJ6n0mH3qYkT2sY8h0Pz0a1B
-----END RSA PRIVATE KEY-----`;

describe('日志打码（06 §16.23.1 第 20 条）：每种一正一反', () => {
  const cases: [string, string, string, string[]?][] = [
    [
      'Authorization 整个值',
      'GET /a Authorization: Basic dXNlcjpwYXNz x',
      'GET /a Authorization: ********',
    ],
    [
      'Authorization 不带值的话不动',
      'authorization failed for GET /a',
      'authorization failed for GET /a',
    ],
    ['Cookie 整个值', 'Cookie: sid=1; theme=dark', 'Cookie: ********'],
    [
      'Cookie JSON 里只盖这一项',
      '{"cookie":"sid=1; a=b","path":"/okr"}',
      '{"cookie":"********","path":"/okr"}',
    ],
    ['Cookie 说到它不动', 'cookie expired, login again', 'cookie expired, login again'],
    ['Set-Cookie', 'Set-Cookie: sid=abc; Path=/; HttpOnly', 'Set-Cookie: ********'],
    ['JWT', 'jwt eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJ ok', 'jwt ******** ok'],
    ['像 JWT 的包名不动', 'com.tita.okr.ProgressService', 'com.tita.okr.ProgressService'],
    ['私钥块', `load ${KEY} done`, 'load ******** done'],
    ['公钥不动', '-----BEGIN PUBLIC KEY----- abc', '-----BEGIN PUBLIC KEY----- abc'],
    [
      '地址里的用户名密码',
      'connect redis://root:p@ss@10.0.0.1:6379/0',
      'connect redis://********@10.0.0.1:6379/0',
    ],
    ['没有用户名的地址不动', 'POST https://api.test/okr/1?x=2', 'POST https://api.test/okr/1?x=2'],
    ['手机号', 'user=13812342210 失败', 'user=138****2210 失败'],
    ['位数不对的数字不动', 'cost 138123422101 ns', 'cost 138123422101 ns'],
    ['身份证号', 'id 11010519491231002X.', 'id ********.'],
    ['校验位不对的不动', 'id 110105194912310021.', 'id 110105194912310021.'],
    ['邮箱', 'to zhang.san@example.com', 'to z***@example.com'],
    ['不是邮箱的 @ 不动', '@Transactional on save', '@Transactional on save'],
    ['密码（maskSecrets）', 'login password=abc123', 'login password=********'],
    [
      'JSON 里的令牌',
      '{"accessToken":1,"token":"abc","n":2}',
      '{"accessToken":1,"token":"********","n":2}',
    ],
    ['自己加的字段 k=v', 'salary=12000&n=2', 'salary=********&n=2', ['salary']],
    ['自己加的字段 k: v', 'bankNo: 6222 0210 0111, n: 2', 'bankNo: ********, n: 2', ['bankNo']],
    ['自己加的字段 JSON', '{"salary":12000.5,"n":2}', '{"salary":********,"n":2}', ['salary']],
    [
      '自己加的字段 转义过的 JSON',
      String.raw`body "{\"salary\":\"1\",\"n\":2}"`,
      String.raw`body "{\"salary\":\"********\",\"n\":2}"`,
      ['salary'],
    ],
    [
      '自己加的字段 是一组',
      '{"salary":{"base":1,"x":[2]},"n":2}',
      '{"salary":********,"n":2}',
      ['salary'],
    ],
    ['名字只是其中一段的不动', 'salaryType=1 mysalary=2', 'salaryType=1 mysalary=2', ['salary']],
    ['名字里的点只当点', 'aXb=1 a.b=2', 'aXb=1 a.b=********', ['a.b']],
  ];
  it.each(cases)('%s', (_name, text, want, fields = []) => {
    const once = maskLog(text, fields);
    expect(once).toBe(want);
    // 执行器打过一遍、服务端再打一遍，结果不变
    expect(maskLog(once, fields)).toBe(want);
  });

  it('颜色码和控制字符先去掉，不会把名字和值隔开', () => {
    expect(maskLog('\u001b[31mpass\u001b[0mword=abc123 ok\u0000', [])).toBe('password=******** ok');
  });

  it('太长的截断，搜的字留着', () => {
    const long = `2026-10-10 13:55:36 ERROR ${'a'.repeat(6000)}补卡失败${'b'.repeat(6000)}`;
    const cut = cutLog(long, '补卡失败');
    expect(cut.length).toBeLessThanOrEqual(4000);
    expect(cut).toMatch(/^2026-10-10 13:55:36 ERROR/);
    expect(cut).toContain('补卡失败');
    expect(cutLog('短的', '短')).toBe('短的');
  });

  it.each([
    ['base64', `img ${'aB3d'.repeat(16_384)}`],
    ['像 JWT 开头的', `jwt ${'eyJabcde'.repeat(8192)}`],
    ['token 后面全是空格', `token${' '.repeat(65_536)}x`],
    ['一串 account', `by ${'account'.repeat(9363)}`],
  ])('一行有 64KB 也不会卡住：%s', (_name, text) => {
    const t = performance.now();
    expect(maskLog(text, [])).toBe(text);
    expect(performance.now() - t).toBeLessThan(500);
  });

  it('头里带证书的 JWT 很长，也整个盖住', () => {
    expect(maskLog(`jwt eyJ${'aB3d'.repeat(1000)}.eyJzdWIiOiIx.SflKxwRJ ok`, [])).toBe(
      'jwt ******** ok',
    );
  });

  it('搜的字只命中被盖住的部分时这条不给', () => {
    const line = 'user=13812342210 salary=12000 补卡失败';
    expect(maskedHit(line, '12342', ['salary'])).toBeNull();
    expect(maskedHit(line, '12000', ['salary'])).toBeNull();
    expect(maskedHit(line, '补卡失败', ['salary'])).toBe(
      'user=138****2210 salary=******** 补卡失败',
    );
  });
});
