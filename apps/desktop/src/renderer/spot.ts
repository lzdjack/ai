// 现在看着哪里（docs/10 §17.16 第 28、29 条）：菜单的哪一项、全局 AI 的哪一页、哪个项目、打开着哪一件。换地方就记进浏览器历史，
// 后退回到原来的地方。
import type { WorkRef, WorkRow } from '@cloudcraft/core-protocol';
import type { DockKind } from '@cloudcraft/ui-kit';
import { workKey, type GlobalView } from '@cloudcraft/workbench-ui';
import { useEffect, useRef, useState } from 'react';

export interface Spot {
  dock: DockKind;
  /** 全局 AI 里的哪一页 */
  gl: GlobalView;
  /** 哪个项目；还不知道时是空的 */
  project: string | null;
  /** 项目里打开着的那一件 */
  work: WorkRef | null;
}

/** 两处算不算同一个地方：打开着一件时，后来才知道它在哪个项目不算换了地方 */
export const spotKey = (s: Spot) =>
  s.dock === 'ai'
    ? `ai:${JSON.stringify(s.gl)}`
    : s.dock === 'project'
      ? `project:${s.work ? workKey(s.work) : (s.project ?? '')}`
      : s.dock;

/** 打开一件停在哪：在它自己的项目里；还不知道放哪的没有项目，在全局 AI 里看 */
export const spotOf = (ref: WorkRef, row?: Pick<WorkRow, 'project'>): Partial<Spot> =>
  row && !row.project
    ? { dock: 'ai', gl: { at: 'request', id: ref.id } }
    : { dock: 'project', work: ref, ...(row?.project ? { project: row.project.id } : {}) };

type Past = Pick<History, 'state' | 'pushState' | 'replaceState'>;
const KEY = 'cloudcraft_spot';
const of = (state: unknown) => (state as { [KEY]?: Spot } | null)?.[KEY] ?? null;

/** 记下现在的地方：同一个地方只更新，换了就多一步。`back`：是后退、前进到这里的 */
export function keep(past: Past, now: Spot, back: boolean) {
  const was = of(past.state);
  const next = { [KEY]: now };
  // 第一个项目是自己选上的，不多一步
  const same = was && (spotKey(was) === spotKey(now) || spotKey(was) === 'project:');
  if (!was || same || back) past.replaceState(next, '');
  else past.pushState(next, '');
}

const LAST = 'cloudcraft.project';
const last = (ws: string) => {
  try {
    return localStorage.getItem(`${LAST}.${ws}`);
  } catch {
    return null;
  }
};

/** `leave`：正在改的东西没存时先问一句 */
export function useSpot(
  ws: string,
  dock: DockKind,
  leave: (go: () => void) => void,
  onBack: () => void,
) {
  const [spot, setSpot] = useState<Spot>(() => ({
    dock,
    gl: { at: 'chat' },
    project: last(ws),
    work: null,
  }));
  const back = useRef(false);
  useEffect(() => {
    keep(window.history, spot, back.current);
    back.current = false;
  }, [spot]);
  const { project } = spot;
  useEffect(() => {
    if (!project) return;
    try {
      localStorage.setItem(`${LAST}.${ws}`, project);
    } catch {
      // 存不了就每次停在第一个
    }
  }, [ws, project]);
  const calls = useRef({ leave, onBack });
  calls.current = { leave, onBack };
  useEffect(() => {
    const on = (e: PopStateEvent) => {
      const to = of(e.state);
      if (!to) return;
      calls.current.leave(() => {
        back.current = true;
        calls.current.onBack();
        setSpot(to);
      });
    };
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return [spot, (x: Partial<Spot>) => setSpot((was) => ({ ...was, ...x }))] as const;
}
