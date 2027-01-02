import { LayersIcon, ScrollArea, useT, type Translate } from '@cloudcraft/ui-kit';
import { hm } from './intake-parts.tsx';
import { LayoutContent, LayoutTools, type LayoutHost, type ViewState } from './layout-slot.tsx';

/** 「12 月 17 日」 in local time, as the board header says when it was saved. */
export const monthDay = (iso: string, t: Translate) => {
  const d = new Date(iso);
  return t('ly.md', { m: d.getMonth() + 1, d: d.getDate() });
};
export function LayoutBoard({ host, state }: { host: LayoutHost; state: ViewState }) {
  const t = useT(),
    v = state.view,
    l = v?.layout;
  return (
    <main className="glass panel col grow wb-main">
      <div className="row g10 ly-head">
        <span className="cc-uis-ic cc-btn-pri ly-board-icon">
          <LayersIcon width={18} height={18} />
        </span>
        <div className="grow col g4">
          <b className="f18">{t('ly.board')}</b>
          {l && (
            <span className="t3 f12">
              {t('ly.saved', { n: l.version_no, who: l.saved_by, date: monthDay(l.saved_at, t) })}
            </span>
          )}
        </div>
        <LayoutTools slot="board" host={host} state={state} />
      </div>
      <ScrollArea className="grow">
        <div className="ly-body">
          <LayoutContent
            slot="board"
            host={host}
            state={state}
            toolbar={
              v && (
                <button
                  type="button"
                  className="cc-uis-link f12 t3"
                  title={t('ly.refresh')}
                  onClick={state.reload}
                >
                  {t('ly.resolved', { time: hm(v.resolved_at) })} · {t('ly.refresh')}
                </button>
              )
            }
          />
        </div>
      </ScrollArea>
    </main>
  );
}
