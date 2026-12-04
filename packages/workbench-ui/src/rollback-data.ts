// What the rollback page reads and does (06 §7.4 item 4): everything goes through the tools of the
// plugin whose view it is, so the page knows no provider and no plugin by name.
import type {
  CapabilityList,
  ReleaseExecutorState,
  RollbackHistory,
  RollbackHistoryEntry,
  RollbackPreview,
  RollbackRow,
  RollbackTarget,
  RollbackTargetList,
} from '@cloudcraft/core-protocol';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PluginCalls } from './plugin-slots.tsx';

export interface RollbackPageCalls extends PluginCalls {
  /** what the caller may do with each plugin's tools in a project */
  capabilities(projectId: string): Promise<CapabilityList>;
}

export interface Place extends RollbackTarget {
  project_id: string;
  project_name: string;
  can_run: boolean;
}
export type Rolled = RollbackRow & { project_id: string };
export type Preview = RollbackPreview & { preview_id: string };

export const appKey = (p: Pick<Place, 'project_id' | 'repo_id'>) => `${p.project_id}/${p.repo_id}`;
export const placeKey = (p: Pick<Place, 'project_id' | 'repo_id' | 'environment_id'>) =>
  `${appKey(p)}/${p.environment_id}`;
export const appName = (p: Pick<Place, 'repo_path'>) => p.repo_path.split('/').pop()!;
export const versionOf = (v: { revision: string; version: string | null }) =>
  v.version ?? `#${v.revision}`;
export const isOpen = (r: RollbackRow) => r.status === 'queued' || r.status === 'running';

/** The version to offer: the last one known to work, not one an earlier rollback took off. */
export const suggested = (items: RollbackHistoryEntry[]) =>
  items.find(
    (e) =>
      !e.active &&
      !e.withdrawn &&
      !(e.version && e.version === items.find((x) => x.active)?.version),
  ) ?? null;

/** What a refused call said: the plugin puts the code in front of the message. */
export function refusal(e: unknown): { code: string; text: string } {
  const x = e as { code?: string; message?: string; data?: { error?: string } };
  const said = x.data?.error;
  if (!said) return { code: x.code ?? '', text: x.message ?? String(e) };
  const m = /^([a-z_]+\.[a-z_]+): ([\s\S]*)$/.exec(said);
  return m ? { code: m[1]!, text: m[2]! } : { code: '', text: said };
}

export function rollbackTools(calls: RollbackPageCalls, moduleId: string) {
  const run = async <T>(project: string, tool: string, args: Record<string, unknown> = {}) =>
    (await calls.callTool(moduleId, tool, { project_id: project, arguments: args }))
      .structuredContent as T;
  const at = (p: Place) => ({ repo_id: p.repo_id, environment_id: p.environment_id });
  return {
    /** every place of the projects the caller may look at, production first, and what was rolled back */
    async load(projects: { id: string; name: string }[]) {
      const one = async (x: { id: string; name: string }) => {
        const caps = await calls.capabilities(x.id);
        const may = (tool: string) =>
          caps.items.some(
            (c) => c.module_id === moduleId && c.tool.name === tool && c.gate.allowed,
          );
        if (!may('targets')) return { places: [], rows: [], executor: null };
        const { items, release_executor } = await run<RollbackTargetList>(x.id, 'targets');
        const rows = items.length
          ? (await run<{ items: RollbackRow[] }>(x.id, 'records')).items
          : [];
        return {
          places: items.map((p): Place => ({
            ...p,
            project_id: x.id,
            project_name: x.name,
            can_run: may('rollback'),
          })),
          rows: rows.map((r): Rolled => ({ ...r, project_id: x.id })),
          executor: release_executor as ReleaseExecutorState | null,
        };
      };
      const all = await Promise.all(projects.map(one));
      const rank = (p: Place) => (p.env_tier === 'production' ? 0 : 1);
      return {
        places: all.flatMap((x) => x.places).sort((a, b) => rank(a) - rank(b)),
        rows: all.flatMap((x) => x.rows),
        /** release executors belong to the workspace: any project's answer tells */
        executor: all.find((x) => x.executor)?.executor ?? null,
      };
    },
    history: (p: Place) => run<RollbackHistory>(p.project_id, 'history', at(p)),
    preview: (p: Place, revision: string) =>
      run<Preview>(p.project_id, 'preview', { ...at(p), target_revision: revision }),
    start: (
      p: Place,
      a: { preview_id: string; env_code: string; reason: string; request_key: string },
    ) =>
      run<RollbackRow>(p.project_id, 'rollback', a).then((r) => ({
        ...r,
        project_id: p.project_id,
      })),
    status: (project: string, id: string) =>
      run<RollbackRow>(project, 'status', { rollback_id: id }).then((r) => ({
        ...r,
        project_id: project,
      })),
    cancel: (project: string, id: string) =>
      run<RollbackRow>(project, 'cancel', { rollback_id: id }).then((r) => ({
        ...r,
        project_id: project,
      })),
    verify: (project: string, id: string, result: 'passed' | 'failed') =>
      run<RollbackRow>(project, 'verify', { rollback_id: id, result }).then((r) => ({
        ...r,
        project_id: project,
      })),
  };
}
export type RollbackTools = ReturnType<typeof rollbackTools>;

/** Reads once per key (null: nothing to read); an answer for an earlier key is dropped. */
export function useRead<T>(key: string | null, read: () => Promise<T>) {
  const [got, setGot] = useState<{
    key: string;
    data?: T;
    error?: string;
    code?: string;
  } | null>(null);
  const [round, setRound] = useState(0);
  const fn = useRef(read);
  fn.current = read;
  useEffect(() => {
    if (key === null) return;
    let live = true;
    setGot(null);
    fn.current().then(
      (data) => live && setGot({ key, data }),
      (e: unknown) => {
        const r = refusal(e);
        if (live) setGot({ key, error: r.text, code: r.code });
      },
    );
    return () => {
      live = false;
    };
  }, [key, round]);
  const reload = useCallback(() => setRound((n) => n + 1), []);
  const mine = got?.key === key ? got : null;
  return {
    loading: key !== null && !mine,
    data: mine?.data,
    error: mine?.error,
    /** the refusal's code, when it gave one */
    code: mine?.code,
    reload,
  };
}
