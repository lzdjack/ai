// Packs the slot contract (packages/slot-contract, docs/06 §12.5) as a versioned tarball for a
// service written outside this repository: `pnpm contract:pack [dir]`, by default into the official
// integrations' vendor folder next to this checkout. The tarball carries compiled JS and types only.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const pkg = path.join(root, 'packages/slot-contract');
const out = path.resolve(process.argv[2] ?? path.join(root, '../cloudcraft-integrations/vendor'));
fs.rmSync(path.join(pkg, 'dist'), { recursive: true, force: true });
execFileSync('pnpm', ['run', 'build'], { cwd: pkg, stdio: 'inherit' });
fs.mkdirSync(out, { recursive: true });
execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: pkg, stdio: 'inherit' });
console.log(`packed into ${out}`);
