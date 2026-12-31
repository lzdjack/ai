// 「做过的事」（docs/10 §6.8；图 PC-AI同事-撤回和一起撤回）：一次对话、一把登录钥匙做了哪些，哪些能一起撤回。
import type { DidItem, DidList, UndoState } from '@cloudcraft/core-protocol';
import { CheckBoldIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { errText } from './onboarding-parts.tsx';

export type DidOf = { session_id: string } | { key_id: string };
export interface DidCalls {
  didList(of: DidOf): Promise<DidList>;
  /** 撤回这几件；回的是它们各自怎么样了，撤不成的写着为什么 */
  undoRuns(runs: string[]): Promise<DidList>;
}

const GROUPS: UndoState[] = ['can', 'undone', 'changed', 'no'];

export function DidDialog(p: {
  title: string;
  of: DidOf;
  calls: DidCalls;
  onClose: () => void;
  /** 撤了几件以后：对话里那几行要跟着变 */
  onUndone?: (items: DidItem[]) => void;
}) {
  const t = useT();
  const [list, setList] = useState<DidList | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  /** 刚才想撤的那几件；空的是还没撤 */
  const [tried, setTried] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const key = JSON.stringify(p.of);
  useEffect(() => {
    let gone = false;
    p.calls.didList(p.of).then(
      (x) => !gone && setList(x),
      (e) => !gone && setError(errText(e)),
    );
    return () => {
      gone = true;
    };
    // 对象每次渲染都是新的，按内容比
  }, [key, p.calls]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, p.onClose]);

  const items = list?.items ?? [];
  const picked = tried ? [] : items.filter((x) => x.state === 'can' && !off.has(x.id));
  const undone = items.filter((x) => tried?.includes(x.id) && x.state === 'undone').length;
  const left = (tried?.length ?? 0) - undone;

  const submit = async () => {
    const ids = picked.map((x) => x.id);
    setBusy(true);
    setError(null);
    try {
      const back = await p.calls.undoRuns(ids);
      setTried(ids);
      p.onUndone?.(back.items);
      setList(await p.calls.didList(p.of));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const flip = (id: string) =>
    setOff((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (x: DidItem) => (
    <div key={x.id} className="row g10 did-row">
      {x.state === 'can' && !tried ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={!off.has(x.id)}
          aria-label={x.title}
          className={`cc-checkbox${off.has(x.id) ? '' : ' is-checked'}`}
          disabled={busy}
          onClick={() => flip(x.id)}
        >
          {off.has(x.id) ? null : <CheckBoldIcon width={11} height={11} />}
        </button>
      ) : null}
      <div className="col grow did-txt">
        <span className="f13 w6">{x.title}</span>
        <span className="f12 t3">{[x.text, x.why].filter(Boolean).join(' · ')}</span>
      </div>
    </div>
  );

  // 画到整个窗口上：留在对话栏里会被栏的边裁掉
  return createPortal(
    <>
      <div className="cc-scrim" onClick={() => !busy && p.onClose()} />
      <div className="cc-dialog did-dlg" role="dialog" aria-modal="true" aria-label={p.title}>
        <span className="f15 w7">{p.title}</span>
        {list ? (
          <span className="f12 t3">
            {tried
              ? t(left ? 'did.sub.after_left' : 'did.sub.after', { n: undone, left })
              : items.length
                ? t('did.sub', { n: items.length })
                : t('did.none')}
          </span>
        ) : null}
        <ScrollArea className="did-body">
          {GROUPS.map((g) => {
            const xs = items.filter((x) => x.state === g);
            if (!xs.length) return null;
            return (
              <div key={g} className="col">
                <span className="f12 w6 t3 did-group">
                  {t(g === 'changed' && tried ? 'did.group.left' : `did.group.${g}`)}
                </span>
                {xs.map(row)}
              </div>
            );
          })}
          {list?.has_more ? <div className="f12 t3 did-group">{t('did.more')}</div> : null}
        </ScrollArea>
        {error ? <div className="wb-err">{error}</div> : null}
        <div className="row g8 did-ft">
          <span className="grow" />
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-sec"
            disabled={busy}
            onClick={p.onClose}
          >
            {t('ob.close')}
          </button>
          {picked.length ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-pri"
              disabled={busy}
              onClick={() => void submit()}
            >
              {t('did.undo_n', { n: picked.length })}
            </button>
          ) : null}
        </div>
      </div>
    </>,
    document.body,
  );
}
