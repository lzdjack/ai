// Packs what a service written outside this repository builds on (docs/06 §12.5), as versioned
// tarballs: `pnpm contract:pack [dir]`, by default into the official integrations' vendor folder next
// to this checkout. Older tarballs of the same package there are removed.
// - the slot contract (packages/slot-contract): compiled JS and types only;
// - the page kit: packages/ui-kit as source, with the design tokens it imports copied in, for a
//   service's own interfaces (MCP Apps) to look like the workbench. It shares the contract's version;
//   React, Vite and the contract are the service's own (peer dependencies).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.resolve(process.argv[2] ?? path.join(root, '../cloudcraft-integrations/vendor'));
fs.mkdirSync(out, { recursive: true });

const dropOlder = (prefix) => {
  for (const f of fs.readdirSync(out))
    if (f.startsWith(prefix) && f.endsWith('.tgz')) fs.rmSync(path.join(out, f));
};

// ---------- the slot contract ----------
const contract = path.join(root, 'packages/slot-contract');
const version = JSON.parse(fs.readFileSync(path.join(contract, 'package.json'), 'utf8')).version;
fs.rmSync(path.join(contract, 'dist'), { recursive: true, force: true });
execFileSync('pnpm', ['run', 'build'], { cwd: contract, stdio: 'inherit' });
dropOlder('cloudcraft-slot-contract-');
execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: contract, stdio: 'inherit' });

// ---------- the page kit ----------
const kit = path.join(root, 'packages/ui-kit');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-page-kit-'));
try {
  fs.cpSync(path.join(kit, 'src'), path.join(tmp, 'src'), { recursive: true });
  const styles = path.join(tmp, 'src/styles');
  for (const f of ['theme.css', 'components.css'])
    fs.copyFileSync(path.join(root, 'tokens', f), path.join(styles, f));
  const index = path.join(styles, 'index.css');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replaceAll("'../../../../tokens/", "'./"));
  const pkg = JSON.parse(fs.readFileSync(path.join(kit, 'package.json'), 'utf8'));
  const peers = ['@cloudcraft/slot-contract', 'react', 'vite', '@vitejs/plugin-react'];
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const packed = {
    name: pkg.name,
    version,
    type: 'module',
    description: pkg.description,
    exports: pkg.exports,
    files: ['src'],
    dependencies: Object.fromEntries(
      Object.entries(pkg.dependencies).filter(([k]) => !peers.includes(k)),
    ),
    peerDependencies: Object.fromEntries(
      peers.map((k) => [k, k === '@cloudcraft/slot-contract' ? `^${version}` : deps[k]]),
    ),
  };
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify(packed, null, 2));
  dropOlder('cloudcraft-ui-kit-');
  execFileSync('pnpm', ['pack', '--pack-destination', out], { cwd: tmp, stdio: 'inherit' });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(`packed into ${out}`);
