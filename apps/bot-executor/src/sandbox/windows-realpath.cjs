// Loaded first by every Node of a run in an AppContainer (docs/06 §5.3). Windows itself answers a real
// path with where a drive of the run comes from (C:\Users\…): the run may open what is there, but not
// look at the directories above it, which resolving a module does. Node's own resolving stays on the
// drives, so it stands in for the system's.
'use strict';
const fs = process.getBuiltinModule('node:fs');
const { syncBuiltinESMExports } = process.getBuiltinModule('node:module');
const { promisify } = process.getBuiltinModule('node:util');

fs.realpathSync.native = (p, options) => fs.realpathSync(p, options);
fs.realpath.native = (p, options, callback) => fs.realpath(p, options, callback);
fs.promises.realpath = promisify(fs.realpath);
syncBuiltinESMExports();
