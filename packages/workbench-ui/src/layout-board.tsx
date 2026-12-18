import { LayersIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { dayTime, hm } from './intake-parts.tsx';
import { LayoutContent, LayoutTools, type LayoutHost, type ViewState } from './layout-slot.tsx';

export function BoardRow(p: { state: ViewState; active: boolean; host: LayoutHost }) {
  const t = useT();
  const v = p.state.view;
  if (!v?.layout && !v?.can_edit && !p.state.error) return null;
  return (
    <button
      className={'wb-row row' + (p.active ? ' is-on' : '')}
      style={{ width: '100%' }}
      onClick={() => p.host.open({ page: 'board', slot: 'board' })}
    >
      <span className="cc-uis-ic cc-btn-pri ly-board-icon">
        <LayersIcon width={18} height={18} />
      </span>
      <span className="col g4">
        <b className="wb-row-title">{t('ly.board')}</b>
        <span className="wb-row-note">
          {p.state.error || t(v?.layout ? 'ly.team' : 'ly.empty_slot')}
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
              {t('ly.saved', { n: l.version_no, who: l.saved_by, date: dayTime(l.saved_at) })}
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
              v && <span className="f12 t3">{t('ly.resolved', { time: hm(v.resolved_at) })}</span>
            }
          />
        </div>
      </ScrollArea>
    </main>
  );
}
