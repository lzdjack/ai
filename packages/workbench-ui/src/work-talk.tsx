// 在一件任务下面说的话和答的（docs/10 §17.16 第 25 条）：话发到那个任务的对话，或者本人在这个项目的对话；说这一件的那几句在这里也显示，
// 不另外存一份。服务端给的是已经存下的，正在答的、刚发出去的从那段对话里接着看。
import type { AiItem, AiRef, WorkRef, WorkSaid } from '@cloudcraft/core-protocol';
import { ClockIcon, LoaderIcon, useT } from '@cloudcraft/ui-kit';
import { useEffect, useRef } from 'react';
import { AiCard, decidedNote } from './ai-cards.tsx';
import { Said, Thinking } from './ai-colleague.tsx';
import type { AiSessionModel } from './ai-data.ts';
import { lineText } from './ai-data.ts';
import { RefQuote, refKey } from './ai-refs.tsx';
import { AiText } from './ai-text.tsx';

export interface TalkLine {
  id: number;
  by: 'me' | 'ai';
  text: string;
  refs?: AiRef[] | undefined;
}

/** 这句话是不是带着这一件说的；服务端挑 `said` 也是这样认 */
const aims = (r: AiRef, ref: WorkRef) => (r.task_id ?? r.work_item_id) === ref.id;

/**
 * 说这一件的几句：带着它说的一句，和到下一句之前答的。`whole` 是这件任务自己的对话，说的每一句都算。已经存下的（`said`）往前翻不到的也在
 */
export function talkOf(
  said: WorkSaid[],
  items: AiItem[],
  ref: WorkRef,
  whole: boolean,
): { lines: TalkLine[]; going: boolean } {
  // 存下的在本人这个项目的对话里；`items` 是这件任务自己的对话时是另一段，编号各编各的，不能混着比
  const lines = new Map<number, TalkLine>(whole ? [] : said.map((x) => [x.id, x]));
  let on = false;
  for (const x of items) {
    if (x.kind === 'user') on = whole || !!x.refs?.some((r) => aims(r, ref));
    if (!on || (x.kind !== 'user' && x.kind !== 'assistant') || !x.text) continue;
    lines.set(x.id, {
      id: x.id,
      by: x.kind === 'user' ? 'me' : 'ai',
      text: x.text,
      refs: x.refs?.filter((r) => r.kind === 'code' || r.kind === 'log' || r.kind === 'file'),
    });
  }
  const now = [...lines.values()].sort((a, b) => a.id - b.id);
  return { lines: whole ? [...said, ...now] : now, going: on };
}

export function WorkTalk(p: {
  work: WorkRef;
  said: WorkSaid[];
  /** 那段对话；还没读到时先显示存下的 */
  model: AiSessionModel;
  /** 那段对话就是这件任务自己的 */
  whole: boolean;
  image?: ((id: string) => Promise<string>) | undefined;
  /** 答了卡以后 */
  onDecided: () => void;
  /** 在这里刚说过话：滚到最后 */
  follow: number;
}) {
  const t = useT();
  const m = p.model;
  const d = m.detail;
  const { lines, going } = talkOf(p.said, d?.items ?? [], p.work, p.whole);
  // 正在答的是不是这一件：最后一句话带着它
  const running = going && !!d?.turn && !(d.turn.state === 'waiting' && d.approvals.length);
  const cards = going ? (d?.approvals ?? []) : [];
  const waiting = lineText(m.line, t);
  // 排队里的不写在说哪一件：从这里发出去的记着
  const mine = useRef(new Set<string>());
  const sent = m.sent.filter((x) => p.whole || x.refs?.some((r) => aims(r, p.work)));
  for (const x of sent) mine.current.add(x.client_msg_id);
  const queued = (d?.queued ?? []).filter(
    (q) => p.whole || (q.client_msg_id && mine.current.has(q.client_msg_id)),
  );
  const sending = sent.filter((x) => !queued.some((q) => q.client_msg_id === x.client_msg_id));
  const end = useRef<HTMLDivElement>(null);
  const tail = `${lines.length}:${sending.length}:${running}`;
  useEffect(() => {
    if (p.follow) end.current?.scrollIntoView({ block: 'end' });
  }, [p.follow, tail]);
  return (
    <>
      {lines.map((x, i) =>
        x.by === 'me' ? (
          <div key={i} className="col g6 wp-mine">
            {x.refs?.map((r) => (
              <RefQuote key={refKey(r)} r={r} {...(p.image ? { image: p.image } : {})} />
            ))}
            <div className="wp-me">{x.text}</div>
          </div>
        ) : (
          <Said key={i} first={lines[i - 1]?.by !== 'ai'}>
            <div className="f14 aic-say">
              <AiText text={x.text} />
            </div>
          </Said>
        ),
      )}
      {running ? (
        <Said first={lines.at(-1)?.by !== 'ai'}>
          {m.streaming?.text ? (
            <div className={`f14 aic-say${m.streaming.live ? '' : ' is-stale'}`}>
              <AiText text={m.streaming.text} />
              {m.streaming.live ? <i className="aic-caret" /> : null}
            </div>
          ) : d?.turn?.state === 'waiting' ? (
            <span className="row g6 f12 t3 aic-say">
              <LoaderIcon width={12} height={12} className="aic-spin" />
              {t('aic.waiting_card')}
            </span>
          ) : (
            <Thinking asking={!!d?.turn?.asking} />
          )}
        </Said>
      ) : null}
      {cards.map((c, i) => (
        <Said key={c.id} first={!i && !running && lines.at(-1)?.by !== 'ai'}>
          <AiCard
            card={c}
            onDecide={async (dec) => {
              const out = await m.decide(c.id, dec);
              p.onDecided();
              return decidedNote(out, t);
            }}
          />
        </Said>
      ))}
      {[...queued, ...sending].map((q, i) => (
        <div key={q.client_msg_id ?? i} className="col g4 wp-mine">
          <div className="wp-me is-queued">{q.text}</div>
          <span className="row g6 f12 t3">
            <ClockIcon width={12} height={12} />
            {i >= queued.length ? t('aic.sending') : (waiting ?? t('aic.queued'))}
            {i < queued.length && q.client_msg_id ? (
              <button
                type="button"
                className="f12 w6 wb-link rv-plain"
                onClick={() => void m.withdraw(q.client_msg_id!).catch(() => {})}
              >
                {t('aic.withdraw')}
              </button>
            ) : null}
          </span>
        </div>
      ))}
      <div ref={end} />
    </>
  );
}
