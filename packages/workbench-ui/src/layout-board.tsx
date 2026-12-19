import { LayersIcon, ScrollArea, useT, type Translate } from '@cloudcraft/ui-kit';
import { hm } from './intake-parts.tsx';
import { LayoutContent, LayoutTools, type LayoutHost, type ViewState } from './layout-slot.tsx';

/** 「12 月 17 日」 in local time, as the board header says when it was saved. */
export const monthDay = (iso: string, t: Translate) => {
  const d = new Date(iso);
  return t('ly.md', { m: d.getMonth() + 1, d: d.getDate() });
};
export function BoardRow(p: {
  state: ViewState;
  active: boolean;
  host: LayoutHost;
  /** tickets in the list that need help, shown after 「团队自己搭的」 */
  help?: number;
}) {
  const t = useT();
  const v = p.state.view;
  if (!v?.layout && !v?.can_edit && !p.state.error) return null;
  return (
    <button
      type="button"
      className={'wb-row row ly-board-row' + (p.active ? ' is-on' : '')}
      onClick={() => p.host.open({ page: 'board', slot: 'board' })}
    >
      <span className="cc-uis-ic cc-btn-pri ly-board-icon">
        <LayersIcon width={18} height={18} />
      </span>
      <span className="col g4">
        <b className="wb-row-title">{t('ly.board')}</b>
        <span className="wb-row-note">
          {p.state.error ||
            (v?.layout
              ? [t('ly.team'), p.help ? t('ly.help_n', { n: p.help }) : '']
                  .filter(Boolean)
                  .join(' · ')
              : t('ly.empty_slot'))}
        </span>
      </span>
    </button>
  );
}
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
