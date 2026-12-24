// 去回答 of a collected report nobody knows the place of (06 §16.20.1 第 46 条; design PC-自定义字段-各种状态, 3).
import type { RequestView, UncoveredValue } from '@cloudcraft/core-protocol';
import { Pick, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import { placesFor } from './request-dialog.tsx';
import { FieldModal, FieldNote } from './source-fields.tsx';

type Translate = ReturnType<typeof useT>;

/** 所属模块「营销」、没填业务线 */
export const uncoveredText = (t: Translate, vs: UncoveredValue[]) =>
  vs
    .map((v) =>
      v.id
        ? t('ik.res.value', { field: v.name, v: v.text || v.id })
        : t('ik.res.empty', { field: v.name }),
    )
    .join(t('ik.sep'));

export function AnswerDialog(p: {
  request: RequestView;
  places: { id: string; name: string }[];
  /** how many of today's reports wait for the same value */
  today: number;
  onAnswer: (projectId: string) => Promise<void>;
  onDrop: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const { request: r } = p;
  const places = placesFor(r, p.places);
  const [placeId, setPlaceId] = useState(places[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (what: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await what();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <FieldModal title={t('request.where')} onClose={p.onClose} className="wb-dlg sf-inuse">
      <div className="f12 t2 ell" title={r.title}>
        <span className="mono w6">{r.source?.key}</span> {r.title}
      </div>
      <div style={{ marginTop: 10 }}>
        <FieldNote>
          {r.reason === 'skipped_transient'
            ? t('request.wait.skipped_transient')
            : r.uncovered.length
              ? t('ik.answer.note', { what: uncoveredText(t, r.uncovered), n: p.today })
              : t('request.wait.not_found')}
        </FieldNote>
      </div>
      {places.length ? (
        <div className="row g10" style={{ marginTop: 12 }}>
          <Pick
            style={{ flex: 1, minWidth: 0 }}
            className=""
            value={placeId}
            label={t('request.where')}
            options={places.map((x) => [x.id, x.name] as const)}
            disabled={busy}
            onChange={setPlaceId}
          />
          <button
            type="button"
            className="cc-btn cc-btn-pri"
            disabled={busy}
            onClick={() => void run(() => p.onAnswer(placeId))}
          >
            {t('request.start')}
          </button>
        </div>
      ) : (
        <div className="f12 t2" style={{ marginTop: 12 }}>
          {t('request.no_place')}
        </div>
      )}
      {error ? <div className="wb-err">{error}</div> : null}
      <button
        type="button"
        className="rv-plain f12 t3"
        style={{ marginTop: 12, alignSelf: 'flex-end' }}
        disabled={busy}
        onClick={() => void run(p.onDrop)}
      >
        {t('request.drop')}
      </button>
    </FieldModal>
  );
}
