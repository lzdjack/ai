// `run logs allow <folder>`, `run logs list`, `run logs remove <folder>` (cloudcraft-runner logs …): which
// folders of this computer the AI may read logs from (docs/06 §16.23.1 第 8 条). Changed here and nowhere
// else. CC_RUNNER_DIR and CC_DATA_DIR pick the executor, as they do when it starts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  LOG_ROOTS_FILE,
  logRoots,
  MAX_ROOTS,
  ownFolders,
  refusal,
  saveLogRoots,
} from './runner/log-roots.ts';

// what it prints, from the same dictionaries as the clients: English when the shell's language is
const book = JSON.parse(
  fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      `../../../i18n/${/^en/i.test(process.env.LANG ?? '') ? 'en-US' : 'zh-CN'}.json`,
    ),
    'utf8',
  ),
) as Record<string, string>;
const text = (key: string, values: Record<string, string> = {}) =>
  (book[key] ?? key).replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
const stop = (key: string, values?: Record<string, string>): never => {
  console.error(text(key, values));
  process.exit(1);
};

/** who the executor runs as; in a container a number may have no name */
const user = (() => {
  try {
    return os.userInfo().username;
  } catch {
    return String(process.getuid?.() ?? '');
  }
})();
const dataDir = process.env.CC_DATA_DIR ?? path.join(os.homedir(), '.cloudcraft-dev');
const dir = process.env.CC_RUNNER_DIR ?? path.join(dataDir, 'runner');
// `run logs …` says "logs" first
const args = process.argv.slice(process.argv[2] === 'logs' ? 3 : 2);
const [what, folder] = args;

/** run by root, the list still belongs to who the executor runs as */
function save(roots: string[]) {
  saveLogRoots(dir, roots);
  if (process.getuid?.() === 0) {
    const { uid, gid } = fs.statSync(dir);
    fs.chownSync(path.join(dir, LOG_ROOTS_FILE), uid, gid);
  }
}

if (what === 'list') {
  const roots = logRoots(dir);
  console.log(roots.length ? [text('ex.logs.list'), ...roots].join('\n') : text('ex.logs.empty'));
} else if ((what === 'allow' || what === 'remove') && folder && args.length === 2) {
  if (!path.isAbsolute(folder)) stop('ex.logs.not_absolute', { folder });
  const roots = logRoots(dir);
  if (what === 'remove') {
    let at = path.resolve(folder);
    try {
      at = fs.realpathSync(folder);
    } catch {
      /* gone: it is not in the list any more either */
    }
    if (!roots.includes(at)) stop('ex.logs.not_there', { folder: at });
    save(roots.filter((r) => r !== at));
    console.log(text('ex.logs.removed', { folder: at }));
  } else {
    let at = '';
    try {
      at = fs.realpathSync(folder);
      if (!fs.statSync(at).isDirectory()) stop('ex.logs.not_folder', { folder });
    } catch (e) {
      stop((e as NodeJS.ErrnoException).code === 'EACCES' ? 'ex.logs.no_way' : 'ex.logs.missing', {
        folder,
        user,
      });
    }
    const no = refusal(at, ownFolders(dir, dataDir));
    if (no) stop(`ex.logs.never_${no}`, { folder: at });
    if (!roots.includes(at) && roots.length >= MAX_ROOTS)
      stop('ex.logs.too_many', { n: String(MAX_ROOTS) });
    if (!roots.includes(at)) save([...roots, at]);
    console.log(text('ex.logs.allowed', { folder: at }));
    // allowed is one thing, readable by the user the executor runs as another: said, never changed here
    try {
      const names = fs.readdirSync(at, { withFileTypes: true }).filter((f) => f.isFile());
      for (const f of names.slice(0, 50)) fs.accessSync(path.join(at, f.name), fs.constants.R_OK);
    } catch {
      console.log(
        text(process.platform === 'linux' ? 'ex.logs.unreadable_linux' : 'ex.logs.unreadable', {
          user,
          folder: at,
        }),
      );
      if (process.platform === 'linux') {
        const quoted = `'${at.replaceAll("'", `'\\''`)}'`;
        console.log(
          `  sudo setfacl -R -m u:${user}:rX ${quoted}\n  sudo setfacl -d -m u:${user}:rX ${quoted}`,
        );
      }
    }
  }
} else {
  console.error(text('ex.logs.usage'));
  process.exit(2);
}
