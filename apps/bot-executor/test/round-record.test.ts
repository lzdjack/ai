// What the executor hands the reviewer (docs/06 §6.2): the change snapshot from a real checkout, and
// the step log with secrets masked.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EVIDENCE_LIMIT } from '@cloudcraft/core-protocol';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { diffSnapshot } from '../src/steps/diff-snapshot.ts';
import { agentSection, packLog, textSection } from '../src/steps/step-log.ts';

let dir = '';
let base = '';
let head = '';
const run = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], {
    cwd: dir,
    encoding: 'utf8',
  }).trim();
const write = (f: string, s: string | Buffer) => fs.writeFileSync(path.join(dir, f), s);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`).join('\n') + '\n';

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-diff-'));
  run('init', '-q');
  write('a.ts', lines(200));
  write('gone.ts', 'x\n');
  write('big.txt', lines(60_000));
  write('huge.txt', 'a\n');
  run('add', '-A');
  run('commit', '-qm', 'base');
  base = run('rev-parse', 'HEAD');
  write('a.ts', lines(200).replace('line 100', 'line changed'));
  fs.rmSync(path.join(dir, 'gone.ts'));
  write('big.txt', lines(60_000).replace('line 5\n', 'line five\n'));
  write('huge.txt', lines(200_000));
  write('新 文件.ts', '-- not a header\n');
  write('logo.bin', Buffer.from([0, 1, 2, 0, 255]));
  run('add', '-A');
  run('commit', '-qm', 'fix');
  head = run('rev-parse', 'HEAD');
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it('改动快照：整文件上下文、大文件退到就近几行、过大和二进制写明原因', async () => {
  const s = await diffSnapshot(dir, { repo: 'demo', vs: 'base', from: base, to: head });
  const by = Object.fromEntries(s.files.map((f) => [f.path, f]));
  expect(by['a.ts']).toMatchObject({ status: 'M', added: 1, deleted: 1, full: true });
  expect(by['a.ts']!.patch).toContain(' line 0\n');
  expect(by['a.ts']!.patch).toContain('+line changed\n');
  expect(by['gone.ts']).toMatchObject({ status: 'D', deleted: 1 });
  expect(by['新 文件.ts']).toMatchObject({ status: 'A', added: 1 });
  expect(by['新 文件.ts']!.patch).toContain('+-- not a header');
  expect(by['big.txt']).toMatchObject({ full: false, not_loaded: null });
  expect(by['big.txt']!.patch).toContain('+line five');
  expect(by['huge.txt']).toMatchObject({ patch: null, not_loaded: 'too_large' });
  expect(by['logo.bin']).toMatchObject({ patch: null, not_loaded: 'binary' });
});

it('步骤日志：去掉颜色码、遮住密钥、只给没过的命令标错，超限时先丢最早的行', () => {
  const failed = textSection(
    { kind: 'head-tests', repo: 'demo', exit_code: 1, ok: false },
    '\x1b[31mFAIL\x1b[0m a.test.ts\nAuthorization: Bearer abcdefgh12345678\nGET http://u:pw@x.test/?token=zzz\nkey glpat-abcdefgh1234\n',
  );
  expect(failed.lines[0]).toEqual({ text: 'FAIL a.test.ts', level: 'error' });
  const text = failed.lines.map((l) => l.text).join('\n');
  for (const secret of ['abcdefgh12345678', 'pw@', 'zzz', 'glpat-abc'])
    expect(text).not.toContain(secret);
  expect(textSection({ kind: 'base-repro', ok: true }, 'Error: expected').lines[0]!.level).toBe(
    undefined,
  );
  expect(
    agentSection(
      '{"at":0,"type":"tool_start","tool":"bash","summary":"pnpm test"}\n{"at":1,"type":"turn_end"}\n{"at":2,"ty',
    ).lines.map((l) => l.text),
  ).toEqual(['$ bash pnpm test']);
  const big = textSection({ kind: 'head-tests' }, 'x'.repeat(1900).concat('\n').repeat(4000));
  const packed = packLog([big]);
  expect(packed.length).toBeLessThanOrEqual(EVIDENCE_LIMIT);
  expect(JSON.parse(packed.toString()).sections[0].omitted).toBeGreaterThan(0);
});
