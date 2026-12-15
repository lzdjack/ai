// The enterprise admin /admin (docs/06 §10.1), served under /admin/ on the API's origin: the desktop
// renderer's dev server forwards /admin here, so the page, its HttpOnly cookie and /admin/api share
// one origin. Opened on its own port it forwards /v1 and /admin/api to cc-app itself.
// Ports: CC_ADMIN_WEB_PORT (default 4330) and CC_APP_PORT, from the environment or
// ~/.cloudcraft-dev/.env (only those keys are read).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const envFile = path.join(
  process.env.CC_DATA_DIR || path.join(os.homedir(), '.cloudcraft-dev'),
  '.env',
);
const fileEnv = fs.existsSync(envFile) ? parseEnv(fs.readFileSync(envFile, 'utf8')) : {};
const port = Number(process.env.CC_ADMIN_WEB_PORT || fileEnv.CC_ADMIN_WEB_PORT || 4330);
const appPort = Number(process.env.CC_APP_PORT || fileEnv.CC_APP_PORT || 4100);
const app = { target: `http://127.0.0.1:${appPort}`, ws: true };

export default defineConfig({
  root: 'src',
  base: '/admin/',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    // a regex: '/admin/api' alone would also catch this app's own api.ts
    proxy: { '/v1': app, '/runner/': app, '^/admin/api/': app },
  },
  build: { outDir: '../dist', emptyOutDir: true },
});
