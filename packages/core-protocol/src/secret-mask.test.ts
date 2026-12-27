import { describe, expect, it } from 'vitest';
import cases from './secret-cases.json' with { type: 'json' };
import { maskSecrets, maskSecretsIn } from './secret-mask.ts';

describe('遮住密码（06 §16.20.1 第 48 条）：手机导入预览也过这一组', () => {
  it.each(cases.masked as [string, string, string][])('遮：%s', (_name, text, want) => {
    const once = maskSecrets(text);
    expect(once.text).toBe(want);
    expect(once.lines.length).toBeGreaterThan(0);
    // 再遮一遍不变，行数不变
    expect(maskSecrets(want)).toEqual({ text: want, lines: [] });
    expect(want.split('\n').length).toBe(text.split('\n').length);
  });

  it.each(cases.kept as [string, string][])('不遮：%s', (_name, text) => {
    expect(maskSecrets(text)).toEqual({ text, lines: [] });
  });

  it('结构化的内容：按名字和按文字都遮，编号、数字、布尔、空值原样', () => {
    const id = '1a59c906-04da-521d-bda7-7f71b9f9e01c';
    expect(
      maskSecretsIn({
        id,
        commit: 'a1b2c3d',
        count: 5000,
        token: 4096,
        ok: true,
        next_page_token: 'CAUQAA1',
        db: { password: 'Passw0rd', pwd: 123456, note: '密码：Passw0rd，单号 TK-1' },
        items: [
          { key: 'jdbc.password', value: 'Passw0rd' },
          { key: 'jdbc.user', value: 'root' },
        ],
        secret: null,
      }),
    ).toEqual({
      id,
      commit: 'a1b2c3d',
      count: 5000,
      token: 4096,
      ok: true,
      next_page_token: 'CAUQAA1',
      db: { password: '********', pwd: '********', note: '密码：********，单号 TK-1' },
      items: [
        { key: 'jdbc.password', value: '********' },
        { key: 'jdbc.user', value: 'root' },
      ],
      secret: null,
    });
  });

  it.each([
    ['base64', `img ${'aB3d'.repeat(16_384)}`],
    ['一串 account', 'account'.repeat(9363)],
    ['密码后面全是空格', `密码${' '.repeat(65_536)}x`],
    ['一串反斜杠', `x${'\\'.repeat(65_536)}`],
    ['一串 密码', '密码'.repeat(32_768)],
    ['一串没关上的引号', 'token="'.repeat(9363)],
    ['一串星号', `密码${'*'.repeat(65_536)}`],
    ['一串地址', 'http://a:'.repeat(7000)],
  ])('一行有 64KB 也不会卡住：%s', (_name, text) => {
    const t = performance.now();
    maskSecrets(text);
    expect(performance.now() - t).toBeLessThan(500);
  });
});
