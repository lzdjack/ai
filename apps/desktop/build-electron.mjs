// Bundles the Electron main process and preload (docs/07 U2) to dist-electron/ as CommonJS: the
// sandboxed preload must be one CommonJS file, and the main process loads it by path.
import { build } from 'esbuild';

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'warning',
  // the error page built into the client (page-guard.ts): the tokens' styles as text, the logo inline
  loader: { '.css': 'text', '.svg': 'dataurl' },
};
await build({ ...common, entryPoints: ['src/main/main.ts'], outfile: 'dist-electron/main.cjs' });
await build({
  ...common,
  entryPoints: ['src/preload/preload.ts'],
  outfile: 'dist-electron/preload.cjs',
});
