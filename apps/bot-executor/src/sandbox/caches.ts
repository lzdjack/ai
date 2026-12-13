// Where an executor keeps what lasts between rounds (docs/06 §5.3a 多工作空间隔离): every workspace
// has its own directory under <data dir>/cache, so executors of two workspaces on one machine never
// share a dependency cache or a repository atlas. A run never mounts the cache itself: it gets a
// copy-on-write clone of the part it needs (deps.ts), its own upper layer over the read-only base.
// Release builds use a cache of their own, filled only by release builds.
import path from 'node:path';

/** the directory every workspace's caches are under */
export const cachesDir = (dataDir: string) => path.join(dataDir, 'cache');

export function workspaceCaches(dataDir: string, workspaceId: string) {
  const root = path.join(cachesDir(dataDir), workspaceId);
  return {
    root,
    /** prepared dependencies of fixes, checks and trial builds */
    deps: path.join(root, 'pnpm-store'),
    /** prepared dependencies of release builds and package publishing only */
    release: path.join(root, 'release-store'),
    /** repository atlases (06 §5.7 item 4) */
    atlas: path.join(root, 'repo-atlas'),
  };
}
