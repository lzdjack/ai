import { describe, expect, it } from 'vitest';
import { envBlock, quoteArg } from './windows-api.ts';
import {
  bytesOf,
  capabilityOf,
  findShell,
  forScript,
  letters,
  planContainer,
  toolDir,
} from './windows.ts';

const HOME = 'C:\\Users\\li';
const DATA = 'F:\\cloudcraft';

const plan = (o: Partial<Parameters<typeof planContainer>[0]> = {}) =>
  planContainer({
    name: 'cc-proc-1',
    dirs: [
      { id: 'run', host: `${DATA}\\proc\\cc-proc-1`, writable: true },
      { id: '/work', host: `${DATA}\\round\\work`, writable: true },
      { id: '/src', host: `${DATA}\\src`, writable: false },
    ],
    programs: [
      'C:\\Program Files\\nodejs\\node.exe',
      `${HOME}\\tools\\git\\cmd\\git.exe`,
      `${HOME}\\tools\\git\\ucrt64\\bin\\busybox.exe`,
      `${HOME}\\AppData\\Roaming\\npm\\pnpm.cmd`,
    ],
    system: ['C:\\WINDOWS', 'C:\\Program Files'],
    home: HOME,
    path: [
      'C:\\WINDOWS\\system32',
      'C:\\Program Files\\nodejs\\',
      `${HOME}\\tools\\git\\cmd`,
      `${HOME}\\bin`,
      `${HOME}\\AppData\\Roaming\\npm`,
    ].join(';'),
    locks: [`${DATA}\\round\\work\\repo\\frozen.test.ts`],
    network: false,
    ...o,
  });

describe('what a run in an AppContainer is given', () => {
  it('each directory is a drive of its own, and nothing else of the user is on one', () => {
    const p = plan();
    expect(p.at(`${DATA}\\round\\work`)).toBe('W:\\');
    expect(p.at('f:\\CloudCraft\\round\\work\\repo/a.ts')).toBe('W:\\repo\\a.ts');
    expect(p.at(`${DATA}\\src\\package.json`)).toBe('S:\\package.json');
    expect(p.at(`${DATA}\\round`)).toBeNull();
    expect(p.at(`${DATA}\\round\\work-other`)).toBeNull();
    expect(p.at(`${HOME}\\.ssh\\id_ed25519`)).toBeNull();
    expect(p.at('C:\\Program Files\\nodejs\\node.exe')).toBe('C:\\Program Files\\nodejs\\node.exe');
    expect(Object.values(p.container.drives).sort()).toEqual([
      `${HOME}\\AppData\\Roaming\\npm`,
      `${HOME}\\tools\\git`,
      `${DATA}\\proc\\cc-proc-1`,
      `${DATA}\\round\\work`,
      `${DATA}\\src`,
    ]);
  });

  it('PATH keeps the system and the tools, and drops what it cannot read', () => {
    const p = plan();
    const parts = p.path.split(';');
    expect(parts).toHaveLength(4);
    expect(parts[0]).toBe('C:\\WINDOWS\\system32');
    expect(parts[2]).toMatch(/^[D-Z]:\\cmd$/);
    expect(p.path).not.toContain('Users');
  });

  it('access goes by what is mounted; the network needs its own capability', () => {
    const p = plan();
    const work = capabilityOf(`${DATA}\\round\\work`, 'M');
    expect(p.container.grants).toContainEqual({
      path: `${DATA}\\round\\work`,
      sid: work,
      rights: 'M',
    });
    expect(p.container.grants.find((g) => g.path === `${DATA}\\src`)!.rights).toBe('RX');
    expect(p.container.locks).toEqual([
      { path: `${DATA}\\round\\work\\repo\\frozen.test.ts`, sid: work },
    ]);
    expect(p.container.capabilities).not.toContain('S-1-15-3-1');
    expect(plan({ network: true }).container.capabilities).toContain('S-1-15-3-1');
  });

  it('a capability is the same for the same directory however it is written, one per kind', () => {
    expect(capabilityOf('F:\\A\\b', 'M')).toMatch(/^S-1-15-3-1024(-\d+){8}$/);
    expect(capabilityOf('F:\\A\\b', 'M')).toBe(capabilityOf('f:/a/B/', 'M'));
    expect(capabilityOf('F:\\A\\b', 'M')).not.toBe(capabilityOf('F:\\A\\b', 'RX'));
  });
});

describe('drive letters', () => {
  it('stay the same whatever else is mounted, and off the letters in use', () => {
    const a = letters(['run', '/work', '/deps/k1', '/deps/k2'], ['C', 'F']);
    const b = letters(['/deps/k2', 'run', '/work', '/out', '/deps/k1'], ['f', 'c']);
    expect(a.get('/work')).toBe('W');
    for (const id of a.keys()) expect(b.get(id)).toBe(a.get(id));
    // tools and other mounts never move a cache, however many there are
    for (let n = 0; n < 12; n++) {
      const more = Array.from({ length: n }, (_, i) => `tool ${i}`);
      const c = letters([...more, '/deps/k1', '/deps/k2'], ['C', 'F']);
      expect([c.get('/deps/k1'), c.get('/deps/k2')]).toEqual([
        a.get('/deps/k1'),
        a.get('/deps/k2'),
      ]);
    }
    expect(new Set(b.values()).size).toBe(5);
    // the disk the work is on is W: itself
    expect(letters(['/work'], ['W']).get('/work')).not.toBe('W');
  });

  it('run out with an error, not with one letter twice', () => {
    const many = Array.from({ length: 30 }, (_, i) => `/deps/${i}`);
    expect(() => letters(many, ['C'])).toThrow('drive letters');
  });
});

describe('the tools', () => {
  it("a tool's directory, never the user's home or a whole disk", () => {
    expect(toolDir(`${HOME}\\git\\cmd\\git.exe`, HOME)).toBe(`${HOME}\\git`);
    expect(toolDir(`${HOME}\\git\\mingw64\\bin\\git.exe`, HOME)).toBe(`${HOME}\\git`);
    expect(toolDir(`${HOME}\\rg\\rg.exe`, HOME)).toBe(`${HOME}\\rg`);
    expect(toolDir(`${HOME}\\bin\\rg.exe`, HOME)).toBe(`${HOME}\\bin`);
    expect(toolDir('D:\\bin\\rg.exe', HOME)).toBe('D:\\bin');
  });

  it("sh: BusyBox first, then one on PATH, then the usual Git's", () => {
    const git = 'D:\\git\\cmd\\git.exe';
    const only =
      (...have: string[]) =>
      (p: string) =>
        have.includes(p);
    const busybox = 'D:\\busybox\\busybox.exe';
    expect(findShell(busybox, git, 'E:\\sh.exe', only('E:\\sh.exe'))).toEqual([
      busybox,
      'sh',
      '-X',
    ]);
    expect(findShell(null, git, 'E:\\sh.exe', only('E:\\sh.exe'))).toEqual(['E:\\sh.exe']);
    expect(findShell(null, git, null, only('D:\\git\\usr\\bin\\sh.exe'))).toEqual([
      'D:\\git\\usr\\bin\\sh.exe',
    ]);
    expect(findShell(null, null, null, only())).toBeNull();
  });
});

describe('what Windows is handed', () => {
  it('sizes, script paths, arguments and the environment block', () => {
    expect(bytesOf('3g')).toBe(3 * 1024 ** 3);
    expect(bytesOf('512m')).toBe(512 * 1024 ** 2);
    expect(() => bytesOf('lots')).toThrow();
    expect(forScript('W:\\repo\\a')).toBe('W:/repo/a');
    expect(quoteArg('plain')).toBe('plain');
    expect(quoteArg('')).toBe('""');
    expect(quoteArg('C:\\Program Files\\x\\')).toBe('"C:\\Program Files\\x\\\\"');
    expect(quoteArg('a "b" c')).toBe('"a \\"b\\" c"');
    expect(envBlock({ b: '2', A: '1' }).toString('utf16le')).toBe('A=1\0b=2\0\0');
  });
});
