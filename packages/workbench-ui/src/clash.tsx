// 「刚刚被改过」（docs/10 §13.4，PC-两边同时改）：改的是同一处，看两边再选。所有保存都从请求那一层问到这里，各个
// 页面不用自己写。
import { useT, type Translate } from '@cloudcraft/ui-kit';
import { useEffect, useMemo, useState } from 'react';
import { hm } from './intake-parts.tsx';
import { diffRows } from './oplog-diff.ts';
import { Dialog } from './review-dialogs.tsx';

/** 服务端说的：谁、几点改了哪几处，现在是什么、你写的是什么 */
export interface Clash {
  rev: number;
  by: string | null;
  at: string | null;
  fields: { field: string; now: unknown; mine: unknown }[];
  names?: Record<string, string>;
}

/** 报错里带着两边内容的才能选；权限、密钥这些整个停下来的没有 */
export const clashOf = (code: unknown, data: unknown): Clash | null => {
  const c = data as Clash | undefined;
  return code === 'common.rev_conflict' && c?.fields?.length ? c : null;
};

type Ask = { clash: Clash; done: (mine: boolean) => void };
let show: ((a: Ask) => void) | null = null;

/** 问人留哪一边；true 是改成他写的 */
export const askClash = (clash: Clash): Promise<boolean> =>
  new Promise((done) => (show ? show({ clash, done }) : done(false)));

const sidesOf = (t: Translate, c: Clash) =>
  diffRows(
    t,
    c.fields.map((f) => ({ field: f.field, restored: f.now, current: f.mine })),
    { names: c.names ?? {}, plugin: null },
  );

export function ClashHost() {
  const t = useT();
  const [asks, setAsks] = useState<Ask[]>([]);
  useEffect(() => {
    show = (a) => setAsks((all) => [...all, a]);
    return () => void (show = null);
  }, []);
  const at = asks[0];
  const rows = useMemo(() => (at ? sidesOf(t, at.clash) : []), [t, at]);
  if (!at) return null;
  const pick = (mine: boolean) => {
    setAsks((all) => all.slice(1));
    at.done(mine);
  };
  const { by, at: when } = at.clash;
  return (
    <Dialog
      width={460}
      title={t('clash.title')}
      sub={t('clash.sub', { by: by ?? t('clash.someone'), at: when ? hm(when) : '' })}
      onClose={() => pick(false)}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-sec" onClick={() => pick(false)}>
            {t('clash.keep')}
          </button>
          <button type="button" className="cc-btn cc-btn-pri" onClick={() => pick(true)}>
            {t('clash.use_mine')}
          </button>
        </>
      }
    >
      <div className="cl-list">
        {rows.map((r) =>
          r.group ? (
            <span key={r.id} className="f12 t3">
              {r.label}
            </span>
          ) : r.changed ? (
            <div key={r.id} className="col g8">
              <span className="f13 w6">{r.label}</span>
              <Side label={t('clash.now')} text={r.restored} />
              <Side label={t('clash.mine')} text={r.current} mine />
            </div>
          ) : null,
        )}
      </div>
    </Dialog>
  );
}

const Side = (p: { label: string; text: string; mine?: boolean }) => (
  <div className={`cl-side${p.mine ? ' is-mine' : ''}`}>
    <span className="f12 t3">{p.label}</span>
    <span className="f13 cl-text">{p.text}</span>
  </div>
);
