// 一件事的步骤（01 §10.28）：没做完的一步一行全列出来；都做完了收成一行，点开才看。单子的每一轮、没有单号的任务、拆出来的几件都用它。
import {
  CheckIcon,
  ChevronRightIcon,
  CloseIcon,
  HelpIcon,
  LoaderIcon,
  useT,
} from '@cloudcraft/ui-kit';
import type { ReactNode } from 'react';

/** ask：停在这一步等人；stop：停下了 */
export type StepLook = 'ok' | 'run' | 'ask' | 'stop' | 'todo';
export interface StepRow {
  name: string;
  look: StepLook;
  /** 用了多久 */
  note?: string | undefined;
}

export function StepMark({ look }: { look: StepLook }) {
  return (
    <span className="aic-step-ck">
      {look === 'ok' ? (
        <CheckIcon width={11} height={11} strokeWidth={2.6} />
      ) : look === 'ask' ? (
        <HelpIcon width={12} height={12} />
      ) : look === 'stop' ? (
        <CloseIcon width={10} height={10} />
      ) : look === 'run' ? (
        <LoaderIcon width={11} height={11} className="aic-spin" />
      ) : null}
    </span>
  );
}

/** `side`：最下面一行，用了多久、看日志 */
export function StepRows(p: { rows: StepRow[]; side?: ReactNode }) {
  return (
    <div className="wp-ste">
      {p.rows.map((s, i) => (
        <div key={i} className={`aic-step is-${s.look}`}>
          <StepMark look={s.look} />
          <span className="grow">{s.name}</span>
          {s.note ? <em>{s.note}</em> : null}
        </div>
      ))}
      {p.side ? <div className="wp-ste-side">{p.side}</div> : null}
    </div>
  );
}

export function StepsDone(p: { rows: StepRow[]; side?: ReactNode }) {
  const t = useT();
  return (
    <details className="wp-past">
      <summary>
        <ChevronRightIcon width={14} height={14} />
        {t('aic.task.steps.done', { n: p.rows.length })}
      </summary>
      <StepRows {...p} />
    </details>
  );
}
