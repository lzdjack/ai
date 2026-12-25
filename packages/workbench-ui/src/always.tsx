// 打回时顺手记（docs/06 §16.20.1 第 26 条，图 PC-AI同事-教它一次-各种状态「打回时顺手记」）：打回框里勾了「以后修…都这样」，
// 打回成功以后把意见当一条提交；没记成不影响打回，在提示里说清楚。
import {
  LESSON_TEXT_MAX,
  type CreatedLesson,
  type CreateLessonRequest,
} from '@cloudcraft/core-protocol';
import { CheckBoldIcon, ClockIcon, WarnIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { failureOf, namesOf } from './ai-memory.tsx';
import { Checkbox } from './review-parts.tsx';

/** 能不能当一条记下来：写了自己的话，又不太长 */
export const canAlways = (comment: string, canned: string[]) => {
  const said = comment.trim();
  return !!said && [...said].length <= LESSON_TEXT_MAX && !canned.includes(said);
};

/** 「以后修审批都这样」：默认不勾，没写意见时灰掉 */
export function AlwaysRow(p: {
  place: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const t = useT();
  return (
    <div className="row rv-always">
      <Checkbox
        on={p.on}
        disabled={p.disabled}
        onChange={p.onChange}
        label={t('wb.reject.always', { place: p.place })}
      />
    </div>
  );
}

type Said = { tone: 'ok' | 'wait' | 'bad'; text: string };
/** 提示停多久 */
const SHOWN_MS = 6_000;

/** 记一条，并在页面上边说记成了没有（下边是对话的输入框） */
export function useAlways(teach: (body: CreateLessonRequest) => Promise<CreatedLesson>): {
  remember: (x: { text: string; projectId: string; ticketId: string }) => void;
  toast: ReactNode;
} {
  const t = useT();
  const [said, setSaid] = useState<Said | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const remember = useCallback(
    (x: { text: string; projectId: string; ticketId: string }) => {
      teach({
        text: x.text,
        project_id: x.projectId,
        source_ticket_id: x.ticketId,
        source: 'review',
      }).then(
        (l) =>
          setSaid(
            l.status === 'pending'
              ? { tone: 'wait', text: t('remembered.asked', { who: namesOf(l.deciders, t) }) }
              : {
                  tone: 'ok',
                  text: l.replaces
                    ? t('remembered.replaced', { text: l.replaces.text })
                    : t('remembered.saved'),
                },
          ),
        (e: unknown) =>
          setSaid({
            tone: 'bad',
            text: t('wb.reject.always_failed', {
              why: failureOf(e).message ?? t('teach.failed'),
            }),
          }),
      );
    },
    [teach, t],
  );
  return {
    remember,
    toast: said
      ? createPortal(
          <div className="wb-said">
            <div className={`cc-toast is-${said.tone}`} role="status">
              {said.tone === 'ok' ? (
                <CheckBoldIcon width={14} height={14} />
              ) : said.tone === 'wait' ? (
                <ClockIcon width={14} height={14} />
              ) : (
                <WarnIcon width={15} height={15} />
              )}
              <span>{said.text}</span>
            </div>
          </div>,
          document.body,
        )
      : null,
  };
}
