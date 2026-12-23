// Loaded first by every Node of a run in an AppContainer (docs/06 §5.3). Windows itself answers a real
// path with where a drive of the run comes from (C:\\Users\\…), and some programs — pnpm — start others
// there: the run may open what is there, but not look at the directories above it, which resolving a
// module does. So a path of that kind is taken back to its drive, and Node's own resolving, which
// stays on the drives, stands in for the system's.
'use strict';
const fs = process.getBuiltinModule('node:fs');
const path = process.getBuiltinModule('node:path');
const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
const { promisify } = process.getBuiltinModule('node:util');

/** [the drive, where it comes from], a directory in another one first */
const drives = Object.entries(
  JSON.parse(fs.readFileSync(path.join(__dirname, 'drives.json'), 'utf8')),
).sort(([, a], [, b]) => b.length - a.length);

function onDrive(p) {
  if (typeof p !== 'string') return p;
  const plain = path.normalize(p).replace(/^\\\\\?\\(?=[a-z]:)/i, '');
  for (const [letter, dir] of drives) {
    const rest = path.relative(dir, plain);
    if (
      rest !== '..' &&
      !rest.startsWith('..\\') &&
      !path.isAbsolute(rest) &&
      path.isAbsolute(plain)
    )
      return path.join(`${letter}:\\`, rest);
  }
  return p;
}

const { realpathSync, realpath } = fs;
fs.realpathSync = (p, options) => realpathSync(onDrive(p), options);
fs.realpath = (p, options, callback) => realpath(onDrive(p), options, callback);
fs.realpathSync.native = fs.realpathSync;
fs.realpath.native = fs.realpath;
fs.promises.realpath = promisify(fs.realpath);
syncBuiltinESMExports();

const cwd = process.cwd();
if (onDrive(cwd) !== cwd) process.chdir(onDrive(cwd));
if (process.argv[1]) process.argv[1] = onDrive(process.argv[1]);
