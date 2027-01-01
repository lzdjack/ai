// 输入框上面一行「在等 3 件事，都做完就告诉你」（docs/10 §17.13 第 23 条）：两条以上收成「在等 2 件」，点开列出来；右边
// 「取消」。到没到由服务端看，这里只显示。
import type { AiWait } from '@cloudcraft/core-protocol';
import { ClockIcon, useT, type Translate } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { useMoved, type AiCalls } from './ai-data.ts';
import { dayTime } from './ai-routine.tsx';
import { errText } from './onboarding-parts.tsx';

const waitText = (w: AiWait, t: Translate) =>
  w.until
    ? t(`ai.wait.${w.until}`, { n: w.count })
    : t('ai.wait.time', {
        at: dayTime(w.due_at, Intl.DateTimeFormat().resolvedOptions().timeZone, t),
      });

/** `turn`：对话里正在说的那一回合；登记和等到都在一个回合里，开始和说完时各重读一次 */
export function AiWaits(p: { calls: AiCalls; sessionId: string; turn: unknown }) {
  const t = useT();
  const { calls, sessionId } = p;
  const [items, setItems] = useState<AiWait[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      calls.waits(sessionId).then(
        (r) => setItems(r.items),
        () => {},
      ),
    [calls, sessionId],
  );
  useEffect(() => void reload(), [reload]);
  useMoved(reload, p.turn);
  if (!items.length) return null;
  const cancel = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await calls.cancelWait(id);
    } catch (e) {
      setError(errText(e));
    }
    await reload();
    setBusy(false);
  };
  const many = items.length > 1;
  return (
    <div className="col g8 aic-waits">
      {many ? (
        <button
          type="button"
          className="row g6 f12 t2 rv-plain"
          aria-expanded={open}
          onClick={() => setOpen((x) => !x)}
        >
          <ClockIcon width={12} height={12} />
          {t('ai.wait.many', { n: items.length })}
        </button>
      ) : null}
      {many && !open
        ? null
        : items.map((w) => (
            <div key={w.id} className="row g6 f12 t2">
              <ClockIcon width={12} height={12} />
              <span>{waitText(w, t)}</span>
              <span className="t3 grow ell" title={w.next}>
                {w.next}
              </span>
              <button
                type="button"
                className="f12 w6 wb-link rv-plain"
                disabled={busy}
                onClick={() => void cancel(w.id)}
              >
                {t('ai.wait.cancel')}
              </button>
            </div>
          ))}
      {error ? <div className="f12 aic-err">{error}</div> : null}
    </div>
  );
}
