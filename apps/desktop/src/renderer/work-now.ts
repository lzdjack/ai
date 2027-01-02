// 打开着的那一件（docs/10 §17.16 第 23～25 条）：底部放哪个按钮、下面那句话去哪、拆出来的几件都由服务端算，这里读它、跟着它变；
// 说的话发到服务端说的那段对话。
import { type AiOpen, type AiRef, type WorkDetail, type WorkRef } from '@cloudcraft/core-protocol';
import { useAiSession, workKey, type AiCalls } from '@cloudcraft/workbench-ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from './api.ts';
import type { Live } from './live.ts';

/** 一下子变了好几样，只读一次 */
const SETTLE_MS = 250;

export interface WorkNow {
  key: string;
  /** 空的是看不到：删了，或者不在那个项目里 */
  d: WorkDetail | null;
  /** 什么时候读的 */
  at: number;
}

/** `failed`：最近一次没读成，显示着的还留着 */
export function useWorkNow(ws: string, live: Live, work: WorkRef | null) {
  const key = work && workKey(work);
  const [got, setGot] = useState<WorkNow | null>(null);
  const [failed, setFailed] = useState(false);
  const want = useRef(work);
  want.current = work;
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const ref = want.current;
    if (!ref) return;
    const mine = ++seq.current;
    const put = (d: WorkDetail | null) => {
      if (mine !== seq.current) return;
      setGot({ key: workKey(ref), d, at: Date.now() });
      setFailed(false);
    };
    await api.work(ws, ref.type, ref.id).then(put, (e: unknown) => {
      if (e instanceof ApiError && e.status === 404) put(null);
      else if (mine === seq.current) setFailed(true);
    });
  }, [ws]);
  useEffect(() => {
    if (!key) return;
    setFailed(false);
    void reload();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void reload(), SETTLE_MS);
    };
    const ch = live.attach({
      hello: (_, recent) => recent === null && again(),
      message: (m) => void (m.op === 'work_updated' && again()),
    });
    const offline = () => setFailed(true);
    window.addEventListener('offline', offline);
    window.addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      seq.current++;
      ch.detach();
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', again);
    };
  }, [key, live, reload]);
  return { now: got && got.key === key ? got : null, failed, reload };
}

/** 这句话带着哪一件；看着哪个标签也带上 */
export const aboutRef = (work: WorkRef, round: number | null): AiRef[] =>
  work.type === 'ticket'
    ? [{ kind: 'page', work_item_id: work.id, ...(round ? { round_no: round } : {}) }]
    : work.type === 'task'
      ? [{ kind: 'task', task_id: work.id }]
      : [];

/** 在任务下面说话：发到它自己的对话，或者本人在这个项目的对话（带上这一件） */
export function useWorkSay(o: {
  ws: string;
  live: Live;
  calls: AiCalls;
  work: WorkRef | null;
  d: WorkDetail | null;
  round: number | null;
  tab: string;
  onOpen: (at: AiOpen) => void;
  /** 话发出去了 */
  onSaid: () => void;
}) {
  const to = o.d?.say?.to ?? null;
  const inProject = to?.kind === 'project' ? to.id : null;
  const [talk, setTalk] = useState<{ project: string; id: string } | null>(null);
  useEffect(() => {
    if (!inProject) return;
    let on = true;
    api.projectSession(o.ws, inProject).then(
      (s) => on && setTalk({ project: inProject, id: s.id }),
      () => {},
    );
    return () => {
      on = false;
    };
  }, [o.ws, inProject]);
  const mine = talk && talk.project === inProject ? talk.id : null;
  const own = o.work?.type === 'ticket' ? null : (o.d?.session_id ?? null);
  const id = own ?? (to?.kind === 'task' ? to.id : mine);
  /** 就是这件任务自己的对话：说的每一句都是说它 */
  const whole = !!id && id !== mine;
  const model = useAiSession(
    o.calls,
    o.live,
    id,
    undefined,
    // 项目那段对话左边已经在看，AI 打开页面由它管
    whole ? o.onOpen : undefined,
  );
  /** 说过几次：滚到最后 */
  const [said, setSaid] = useState(0);
  const { work, round, tab, onSaid } = o;
  const send = async (text: string, refs: AiRef[] = []) => {
    const about =
      whole || !work
        ? []
        : aboutRef(work, round).map((r) => (r.kind === 'page' ? { ...r, tab } : r));
    const all = [...about, ...refs];
    await model.send(text, all.length ? all : undefined);
    setSaid((n) => n + 1);
    onSaid();
  };
  return { id, whole, model, send, said };
}
