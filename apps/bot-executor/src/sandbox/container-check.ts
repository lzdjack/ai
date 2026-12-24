// Apart from open.ts, which brings Docker and the browser with it: a server computer runs
// computer/main.ts from source with Node's type stripping, and not all of that can be run so.
import fs from 'node:fs';
import path from 'node:path';
import { remove } from '@cloudcraft/kernel-git/files';
import { processSandbox } from './process.ts';
import { sh, type Sandbox } from './sandbox.ts';

/**
 * Whether runs start and stay in an AppContainer on this computer: company policy, the Secondary Logon
 * service switched off or a sh that emulates Unix can each prevent it. Null when all is well.
 */
export async function containerProblem(
  root: string,
  sandbox: Sandbox = processSandbox({ root, osSandbox: true, denyRead: [], shared: [] }),
): Promise<string | null> {
  fs.mkdirSync(root, { recursive: true });
  const outside = path.join(root, `outside-${process.pid}.txt`);
  fs.writeFileSync(outside, 'outside');
  try {
    const r = await sandbox.run({
      image: 'code',
      network: 'none',
      mounts: [],
      script: [
        'set -e',
        `if cat ${sh(outside.replaceAll('\\', '/'))} >/dev/null 2>&1; then echo 'it reads files it was not given'; exit 1; fi`,
        'echo x > "$TMPDIR/x"',
        `node -e "require('node:crypto').randomBytes(8); require('node:fs').readFileSync(process.env.TMPDIR + '/x')" || { echo 'node does not work there'; exit 1; }`,
        "git --version || { echo 'git does not work there'; exit 1; }",
      ].join('\n'),
      limits: { timeoutMs: 60_000 },
    });
    if (r.ok) return null;
    const last = r.output.trim().split('\n').slice(-3).join(' / ');
    return r.timedOut ? 'the check did not finish in a minute' : last || `exit code ${r.exitCode}`;
  } finally {
    remove(outside);
  }
}
