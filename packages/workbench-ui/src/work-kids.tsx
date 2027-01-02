// 一件事分成几件同时做（docs/10 §17.16 第 22、35 条；图 PC-项目-分成几件同时做）：一件一行写做到哪了，点开在原地看它的步骤、说过什么，
// 它停下来问的时候直接答。一次只展开一件；在问人的那件自己展开着。
import type { AiItem, WorkChild } from '@cloudcraft/core-protocol';
import { ArrowUpIcon, useT, type Translate } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { errorOf } from './ai-colleague.tsx';
import { useAiSession, type AiCalls, type AiLive } from './ai-data.ts';
import { TaskQuestion, TaskStepList, useAiTask } from './ai-task.tsx';
import { AiText } from './ai-text.tsx';
import { Waiting } from './work-list.tsx';

const DOT: Partial<Record<WorkChild['state'], string>> = {
  asking: 'var(--orange)',
  no_credit: 'var(--orange)',
  stuck: 'var(--orange)',
  review: 'var(--blue)',
  done: 'var(--green)',
  stopped: 'var(--text-3)',
  failed: 'var(--text-3)',
  cancelled: 'var(--text-3)',
};

/** 一行后面写什么：在问人、第几步、都做完了；别的写状态 */
export function kidText(x: WorkChild, t: Translate) {
  const { done, total } = x.steps;
  if (x.state === 'asking') return t(x.answerable ? 'pj.kid.ask_you' : 'pj.kid.ask');
  if (x.state === 'done' && total) return t('aic.task.steps.done', { n: total });
  if (x.state === 'running' && total)
    return t('pj.kid.at', { n: Math.min(done + 1, total), total });
  return t(`aic.task.state.${x.state}`);
}

/** 展开以后最多看最后这几句，再往前的在它自己的对话里 */
const LAST = 4;
/** 它最后说过的几句，和还没答的那个问题 */
export function lastOf(items: AiItem[]) {
  const asked = items.findLastIndex((x) => x.question);
  const open = asked >= 0 && !items.slice(asked).some((x) => x.kind === 'user');
  return {
    said: items.filter((x) => (x.kind === 'user' || x.kind === 'assistant') && x.text).slice(-LAST),
    question: open ? items[asked]! : null,
  };
}

function Kid(p: { x: WorkChild; calls: AiCalls; live: AiLive; onSaid: () => void }) {
  const t = useT();
  const { x } = p;
  const m = useAiSession(p.calls, p.live, x.session_id);
  const d = m.detail;
  const task = useAiTask(p.calls, x.session_id, d ? `${d.items.length}:${d.turn?.state}` : null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = (say: string) => {
    if (!say.trim() || busy) return;
    setBusy(true);
    setError(null);
    m.send(say.trim())
      .then(
        () => {
          setText('');
          p.onSaid();
        },
        (e: unknown) => setError(errorOf(e, t)),
      )
      .finally(() => setBusy(false));
  };
  // 别人的那件看不到过程，只说现在到哪一步
  if (m.failed && !d)
    return (
      <div className="wp-kin f13 t2">
        {x.steps.now ? <div>{x.steps.now}</div> : null}
        <div className="f12 t3">{t('pj.not_mine')}</div>
      </div>
    );
  if (!d)
    return (
      <div className="wp-kin">
        <Waiting rows={1} />
      </div>
    );
  const { said, question } = lastOf(d.items);
  return (
    <div className="col g10 wp-kin">
      {task ? <TaskStepList task={task.task} /> : null}
      {said.map((i) =>
        i.kind === 'user' ? (
          <div key={i.id} className="wp-me">
            {i.text}
          </div>
        ) : (
          <div key={i.id} className="aic-say">
            <AiText text={i.text} />
          </div>
        ),
      )}
      {question && x.state === 'asking' ? (
        <TaskQuestion
          item={question}
          state={x.answerable ? 'live' : 'answered'}
          busy={busy}
          onAnswer={send}
        />
      ) : null}
      {x.answerable ? (
        <form
          className="wp-box is-small"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <span />
          <input
            value={text}
            maxLength={100_000}
            aria-label={t('pj.kid.say', { name: x.name })}
            placeholder={t('pj.kid.say', { name: x.name })}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
            }}
          />
          <button
            type="submit"
            className="aic-send"
            aria-label={t('aic.send')}
            disabled={!text.trim() || busy}
          >
            <ArrowUpIcon width={15} height={15} strokeWidth={2.4} />
          </button>
        </form>
      ) : null}
      {error ? (
        <div className="f12 aic-err" role="alert">
          {error}
        </div>
      ) : null}
    </div>
  );
}

export function WorkKids(p: {
  kids: WorkChild[];
  calls: AiCalls;
  live: AiLive;
  /** 答了一件：这件任务重读 */
  onSaid: () => void;
}) {
  const t = useT();
  /** 点开的那件；没点过的时候是在问我的第一件 */
  const [picked, setPicked] = useState<string | null>(null);
  const open = picked ?? p.kids.find((x) => x.state === 'asking' && x.answerable)?.session_id ?? '';
  if (!p.kids.length) return null;
  return (
    <section className="card wp-kids">
      <div className="f12 t3 w6">{t('work.children', { n: p.kids.length })}</div>
      {p.kids.map((x) => (
        <div key={x.session_id} className="wp-kid0">
          <button
            type="button"
            className="wp-kid"
            aria-expanded={open === x.session_id}
            onClick={() => setPicked(open === x.session_id ? '' : x.session_id)}
          >
            <span className="wp-dot" style={{ background: DOT[x.state] ?? 'var(--teal)' }} />
            <b className="ell grow">{x.name}</b>
            <em className={x.state === 'asking' ? 'is-warn' : undefined}>{kidText(x, t)}</em>
          </button>
          {open === x.session_id ? (
            <Kid x={x} calls={p.calls} live={p.live} onSaid={p.onSaid} />
          ) : null}
        </div>
      ))}
    </section>
  );
}
