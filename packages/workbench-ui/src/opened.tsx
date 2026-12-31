// AI 打开的页面（docs/10 §3.6）：只在说话的这台电脑上打开，等这一回合答完再打开；打开以后页面上边说一句，能回到对话。
import type { AiItem, AiOpen } from '@cloudcraft/core-protocol';
import { SparkleIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** 从会话里听出「现在该打开哪里」：别的电脑、手机上说的不算，翻旧记录的也不算 */
export function openWatch() {
  let session: string | null = null;
  /** 这台电脑上说了、还没进会话的话 */
  let said: string[] = [];
  let mine = false;
  let at: AiOpen | null = null;
  let seen = 0;
  const on = (id: string) => {
    if (session === id) return;
    session = id;
    said = [];
    mine = false;
    at = null;
    seen = 0;
  };
  return {
    /** `text`：存下来的样子（遮过密钥的） */
    said(id: string, text: string) {
      on(id);
      said.push(text);
    },
    /** 没发出去 */
    unsaid(id: string, text: string) {
      const i = session === id ? said.lastIndexOf(text) : -1;
      if (i >= 0) said.splice(i, 1);
    },
    /** 换一个答法：还是这台电脑上要的 */
    again(id: string) {
      on(id);
      mine = true;
    },
    /** 会话有了新的几条；`busy`：这一回合还没完。一回合打开了几个的，只认最后一个 */
    heard(id: string, items: readonly AiItem[], busy: boolean): AiOpen | null {
      on(id);
      for (const x of items) {
        if (x.id <= seen) continue;
        seen = x.id;
        if (x.kind === 'user') {
          const i = said.indexOf(x.text ?? '');
          mine = i >= 0;
          if (mine) said.splice(i, 1);
          at = null;
        } else if (x.open && mine) at = x.open;
      }
      if (busy) return null;
      const to = at;
      at = null;
      return to;
    },
  };
}

const SHOWN_MS = 8_000;

/** 打开以后页面上边那一句：「AI 打开了…」，点「回到对话」回去 */
export function useOpened(): {
  show: (name: string, back: () => void) => void;
  toast: ReactNode;
} {
  const t = useT();
  const [now, setNow] = useState<{ name: string; back: () => void } | null>(null);
  useEffect(() => {
    if (!now) return;
    const timer = setTimeout(() => setNow(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [now]);
  return {
    show: useCallback((name, back) => setNow({ name, back }), []),
    toast: now
      ? createPortal(
          <div className="wb-said">
            <div className="cc-toast is-open is-ai" role="status">
              <SparkleIcon width={14} height={14} />
              <span>{t('aic.open.did', { name: now.name })}</span>
              <button
                type="button"
                className="cc-btn cc-btn-xs cc-btn-sec"
                onClick={() => {
                  setNow(null);
                  now.back();
                }}
              >
                {t('aic.open.back')}
              </button>
            </div>
          </div>,
          document.body,
        )
      : null,
  };
}
