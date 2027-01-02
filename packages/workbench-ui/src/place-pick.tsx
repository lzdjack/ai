// 还不知道放哪个项目的（docs/10 §17.16 第 26 条；图 PC-全局AI-放哪个项目）：在列表里原地选，不打开别的页面。
import type { RequestView, WorkRow } from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { PlaceButtons, useRequest, type RequestWorld } from './request-view.tsx';

export interface PlaceWorld extends RequestWorld {
  /** 收单的平台叫什么 */
  sourceName: (connectorId: string) => string;
}

/** 选好、或者别人先选了：那一行马上会换掉，这句话由列表留着 */
export function PlacePick(p: { row: WorkRow; world: PlaceWorld; onSaid: (text: string) => void }) {
  const t = useT();
  const { row, world: w } = p;
  const [r, , { unread, read }] = useRequest(w, row.ref.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const like = row.places?.[0];
  const act = async (what: (r: RequestView) => Promise<string | null>) => {
    if (!r) return;
    setBusy(true);
    setError(null);
    try {
      const said = await what(r);
      if (said) p.onSaid(said);
      w.onChanged();
    } catch (e) {
      const { code, message } = e as { code?: string; message?: string };
      if (code === 'place.taken') {
        p.onSaid(message ?? '');
        w.onChanged();
      } else setError(message ?? String(e));
      read();
    } finally {
      setBusy(false);
    }
  };
  const nameOf = (id: string) =>
    w.placeName(id) || (row.places?.find((x) => x.id === id)?.name ?? '');
  return (
    <div className="wk-pick">
      <div className="f12 t3">
        {[
          row.by,
          row.source &&
            `${w.sourceName(row.source.connector_id)} ${row.source.external_key}`.trim(),
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {r ? <div className="wk-quote">{t('pj.quote', { text: r.text })}</div> : null}
      {unread && !r ? (
        <div className="f12 t3 wk-quote">{t(unread.gone ? 'work.gone' : 'pj.failed')}</div>
      ) : null}
      <PlaceButtons
        offered={row.places ?? []}
        places={w.places}
        busy={busy || !r}
        onPlace={(place) =>
          void act(async (x) => {
            await w.calls.answer(x, { place });
            return t('place.placed', { project: nameOf(place) });
          })
        }
        onDrop={() => void act((x) => w.calls.drop(x).then(() => null))}
      />
      {like?.why ? (
        <div className="f12 t3 wk-why">
          {t('place.like', { project: like.name, why: like.why })}
        </div>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </div>
  );
}
