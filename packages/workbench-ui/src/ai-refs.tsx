// 问 AI 时带的引用和 AI 交回来的卡（docs/06 §16.1）：引用卡挂在用户的话上面，建议稿卡和 AI 解读卡由工具交出来。
// 四处入口（代码几行、执行日志、Skills、开工向导）和 AI 同事页共用这里的样子和「这件事问过什么」的整理。
import type {
  AiExplanation,
  AiItem,
  AiRef,
  AiSessionDetail,
  AiSuggestion,
} from '@cloudcraft/core-protocol';
import {
  CloseIcon,
  CodeIcon,
  FileIcon,
  ImageIcon,
  LayersIcon,
  SparkleOutlineIcon,
  TerminalIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useMemo, useState } from 'react';
import { useFiles } from './review-parts.tsx';
import { lineDiff } from './skill-text.ts';
import { FileViewer } from './ticket-files.tsx';

const fileName = (path: string) => path.split('/').at(-1) ?? path;
const SETUP_NO = { connect: 1, repos: 2, envs: 3, check: 4 } as const;

/** 「group-list.tsx 第 42–46 行」「部署 · 第 2 次」「页面交互回归」「第 1 步 · 连接器与鉴权」；结果卡上的按钮是按钮上的字 */
export function refPlace(r: AiRef, t: Translate): string {
  if (r.kind === 'code' && r.location) {
    const l = r.location;
    const file = fileName(l.path);
    if (!l.line) return t('ai.ref.code_removed', { file });
    return l.end_line
      ? t('ai.ref.code_lines', { file, from: l.line, to: l.end_line })
      : t('ai.ref.code_line', { file, n: l.line });
  }
  if (r.kind === 'log')
    return t('ai.ref.log', { step: r.step_title ?? r.step_key ?? '', n: r.attempt_no ?? 1 });
  if (['skill', 'card_action', 'file', 'ticket', 'task', 'page'].includes(r.kind))
    return r.title ?? '';
  const no = r.setup_step ? SETUP_NO[r.setup_step] : 1;
  return t('ai.ref.setup', { n: no, step: t(`ob.s${no}.name`) });
}

/** 引用卡头上的一句：「代码改动 · group-list.tsx 第 42–46 行 · 第 2 轮」 */
export function refLabel(r: AiRef, t: Translate): string {
  return [
    t(`ai.ref.kind.${r.kind}`),
    refPlace(r, t),
    r.round_no ? t('ai.ref.round', { n: r.round_no }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export const RefIcon = ({ r, size = 13 }: { r: AiRef; size?: number }) =>
  r.kind === 'code' ? (
    <CodeIcon width={size} height={size} />
  ) : r.kind === 'log' ? (
    <TerminalIcon width={size} height={size} />
  ) : r.kind === 'file' ? (
    <ImageIcon width={size} height={size} />
  ) : r.kind === 'skill' ? (
    <FileIcon width={size} height={size} />
  ) : (
    <LayersIcon width={size} height={size} />
  );

/** 随话贴的截图：小图挂在话上面，点开看大图 */
function SentPicture(p: { id: string; name: string; image: (id: string) => Promise<string> }) {
  const [open, setOpen] = useState(false);
  const url = useFiles([p.id], p.image)[p.id];
  return (
    <>
      <button
        type="button"
        className="shot wb-shot wb-me-shot is-link rv-plain"
        aria-label={p.name}
        title={p.name}
        onClick={() => setOpen(true)}
      >
        {url && url !== 'loading' && url !== 'failed' ? <img src={url} alt="" /> : null}
      </button>
      {open ? (
        <FileViewer
          file={{ id: p.id, name: p.name, video: false }}
          image={p.image}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** 输入框上面的小标签：这句话指着哪里，点 × 就不带了 */
export function RefChips(p: { refs: AiRef[]; onDrop: (i: number) => void }) {
  const t = useT();
  if (!p.refs.length) return null;
  return (
    <div className="row g6" style={{ flexWrap: 'wrap', paddingBottom: 6 }}>
      {p.refs.map((r, i) => (
        <span key={refKey(r)} className="cc-tag cc-tag-b row g4">
          <RefIcon r={r} size={12} />
          {refPlace(r, t)}
          <button
            type="button"
            className="cc-ip-x"
            style={{ padding: 0, color: 'inherit' }}
            aria-label={t('uis.take_off', { name: refPlace(r, t) })}
            onClick={() => p.onDrop(i)}
          >
            <CloseIcon width={10} height={10} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** 挂在用户的话上面的引用卡；代码带着问的时候那几行 */
export function RefQuote({ r, image }: { r: AiRef; image?: (id: string) => Promise<string> }) {
  const t = useT();
  if (r.kind === 'file' && r.file_id && image && /\.(png|jpe?g|webp|gif)$/i.test(r.title ?? ''))
    return <SentPicture id={r.file_id} name={r.title ?? ''} image={image} />;
  if (r.kind === 'file')
    return (
      <div className="wb-file">
        <span className="wb-file-ic">
          <RefIcon r={r} size={15} />
        </span>
        <span className="f13 w6 ell">{r.title}</span>
      </div>
    );
  const text = r.kind === 'code' ? (r.location?.text ?? '') : '';
  const lines = text ? text.split('\n') : [];
  // 几行一起问时每行前面是 +/-/空格；有删掉的行就不标行号
  const plain = lines.every((l) => !l.startsWith('-'));
  const first = r.location?.line ?? null;
  return (
    <div className="ai-quote">
      <div className="row g6 f12 ai-quote-h">
        <RefIcon r={r} size={12} />
        <span className="w6">{t('ai.ref.head')}</span>
        <span className="t3 ell">{refLabel(r, t)}</span>
      </div>
      {lines.length ? (
        <div className="mono f12 ai-quote-code">
          {lines.map((l, i) => (
            <div key={i} className="row g10">
              {plain && first ? <span className="t3 ai-quote-no">{first + i}</span> : null}
              <span className="ell">{lines.length > 1 && plain ? l.slice(2) : l}</span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 一个话题里引用过的东西，后问的在前，同一处只留一条 */
export function refsUsed(items: AiItem[]): AiRef[] {
  const seen = new Set<string>();
  const out: AiRef[] = [];
  for (const x of [...items].reverse())
    for (const r of x.kind === 'user' ? (x.refs ?? []) : []) {
      const k = refKey(r);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(r);
    }
  return out;
}

/** 同一处：同一轮同一文件同几行、同一步同一次、同一份 Skill、向导同一步 */
export function refKey(r: AiRef): string {
  const l = r.location;
  return [
    r.kind,
    r.work_item_id,
    r.round_no,
    l?.repo,
    l?.path,
    l?.line,
    l?.end_line,
    l && !l.line ? l.text : '',
    r.step_key,
    r.attempt_no,
    r.skill_id,
    r.tab,
    r.items?.join(' '),
    r.kind === 'page' ? r.ticket_no : '',
    r.setup_step,
    r.result_id,
    r.block,
    r.item,
  ].join('|');
}

/** 一次带着引用的提问和它的回答 */
export interface AiAsked {
  q: AiItem;
  /** 回答的正文；还在答时是正在生成的那段 */
  answer: string;
  at: string | null;
  /** 还在答 */
  pending: boolean;
  /** 没答完就结束了 */
  failed: AiItem['end'] | null;
  /** 工具交出来的卡：最后一张算数 */
  suggestion: { id: number; card: AiSuggestion } | null;
  explanation: AiExplanation | null;
}

/** 会话里带着 `match` 引用问过的话，按先后 */
export function askedAbout(
  d: AiSessionDetail | null,
  streaming: string | null,
  match: (r: AiRef) => boolean,
): AiAsked[] {
  if (!d) return [];
  const out: AiAsked[] = [];
  let cur: AiAsked | null = null;
  for (const x of d.items) {
    if (x.kind === 'user') {
      cur = x.refs?.some(match)
        ? {
            q: x,
            answer: '',
            at: null,
            pending: false,
            failed: null,
            suggestion: null,
            explanation: null,
          }
        : null;
      if (cur) out.push(cur);
    } else if (!cur) continue;
    else if (x.kind === 'assistant' && x.text) {
      cur.answer = cur.answer ? `${cur.answer}\n\n${x.text}` : x.text;
      cur.at = x.at;
    } else if (x.kind === 'tool') {
      if (x.suggestion) cur.suggestion = { id: x.id, card: x.suggestion };
      if (x.explanation) cur.explanation = x.explanation;
    } else if (x.kind === 'turn_end' && x.end) cur.failed = x.end;
  }
  // 最后一句是它、回合还在走：正在答
  const last = d.items.filter((x) => x.kind === 'user').at(-1);
  if (cur && d.turn && last?.id === cur.q.id) {
    cur.pending = true;
    if (streaming) cur.answer = cur.answer ? `${cur.answer}\n\n${streaming}` : streaming;
  }
  return out;
}

/** AI 回合没答完的原因，说给人听 */
export const failedText = (end: NonNullable<AiItem['end']>, t: Translate) =>
  t(`aic.end.${end.reason}`, {
    n: end.calls.filter((c) => c.outcome === 'done').length,
    who: end.admins?.join(t('aic.reg.sep')) || t('aic.end.an_admin'),
  });

// ---------- 建议稿卡（PC-Skills 右栏） ----------

/** 建议稿和正文不同的地方，一句话：「加在第 7 行」「改了 3 行、删了 1 行」「写了 15 行」 */
export function suggestionNote(before: string, after: string, t: Translate) {
  const d = lineDiff(before, after);
  if (!before.trim()) return t('ai.sug.drafted', { n: after.split('\n').length });
  const adds = d.filter((l) => l.kind === 'add').map((l) => l.no);
  const dels = d.filter((l) => l.kind === 'del').length;
  if (!adds.length && !dels) return t('ai.sug.same');
  if (dels) return t('ai.sug.changed', { adds: adds.length, dels });
  const from = adds[0] ?? 1;
  return adds.length === 1
    ? t('ai.sug.added_one', { n: from })
    : adds.at(-1)! - from === adds.length - 1
      ? t('ai.sug.added_range', { from, to: adds.at(-1)! })
      : t('ai.sug.added', { n: adds.length });
}

/**
 * 建议稿：头上一句改了哪，下面是改动的几行（点「对比」看全篇），「用这一版」「不用」。已经和正文一样的显示「已用上」；
 * 照着旧版写的（正文后来又改过）不让直接用。
 */
export function SuggestionCard(p: {
  card: AiSuggestion;
  /** 编辑器里现在的正文 */
  body: string;
  /** 草稿现在是第几版 */
  rev: number | null;
  onTake?: () => void;
  onDrop?: () => void;
}) {
  const t = useT();
  const [all, setAll] = useState(false);
  const diff = useMemo(() => lineDiff(p.body, p.card.body), [p.body, p.card.body]);
  const same = p.body === p.card.body;
  const stale = !same && p.rev !== null && p.rev !== p.card.rev;
  // 只看改动：改了的行和它前面一行（说明改在哪）
  const near = (i: number) =>
    [0, 1].some((k) => {
      const x = diff[i + k];
      return x && x.kind !== 'same';
    });
  const rows = all ? diff : diff.filter((_, i) => near(i));
  return (
    <div className="col g8">
      <div className="ai-sug">
        <div className="row g8 ai-sug-h">
          <span className="f12 w7 grow">
            {t('ai.sug.title', { note: suggestionNote(p.body, p.card.body, t) })}
          </span>
          {!same ? (
            <button type="button" className="f12 t3 rv-plain" onClick={() => setAll(!all)}>
              {t(all ? 'ai.sug.changes' : 'ai.sug.compare')}
            </button>
          ) : null}
        </div>
        {!same ? (
          <div className={`mono f12 ai-sug-lines${all ? '' : ' is-short'}`}>
            {rows.map((l, i) => (
              <div key={i} className={`row g10 ai-sug-l is-${l.kind}`}>
                <span className="t3 ai-quote-no">{l.kind === 'del' ? '' : l.no}</span>
                <span className="grow">{l.text || '​'}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      {same ? (
        <span className="f12 t3">{t('ai.sug.taken')}</span>
      ) : stale ? (
        <span className="f12 ai-warn">{t('ai.sug.stale')}</span>
      ) : p.onTake ? (
        <>
          <div className="row g8">
            <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={p.onTake}>
              {t('sk.ai.take')}
            </button>
            <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={p.onDrop}>
              {t('sk.ai.drop')}
            </button>
          </div>
          {p.card.lesson_ids.length ? (
            <span className="f12 t3">{t('sk.ai.lessons', { n: p.card.lesson_ids.length })}</span>
          ) : null}
          <span className="f12 t3">{t('ai.sug.note')}</span>
        </>
      ) : null}
    </div>
  );
}

// ---------- AI 解读卡（PC-执行日志报错 右栏） ----------

/** 「依据：第 2 次尝试日志 第 204–211 行 · 第 230 行」 */
export function explanationBasis(e: AiExplanation, t: Translate) {
  const lines = e.lines
    .map((l) =>
      l.to > l.from
        ? t('ai.why.lines', { from: l.from, to: l.to })
        : t('ai.why.line', { n: l.from }),
    )
    .join(' · ');
  return t('ai.why.basis', { n: e.attempt_no, lines });
}

/** 解读卡的一行：左边「能确认」「不能确认」「下一步」，右边一句话 */
const WhyRow = (p: { label: string; tone: string; text: string }) => (
  <div className="row g12 f14 ai-why-row">
    <span className={`w7 ai-why-k ${p.tone}`}>{p.label}</span>
    <span className="grow">{p.text}</span>
  </div>
);

/** AI 对一步失败的解读：能确认的、不能确认的、下一步，依据是日志的哪几行；整张标着「待核实」 */
export function ExplanationCard(p: {
  e: AiExplanation;
  /** 点依据跳到那几行 */
  onLines?: (from: number, to: number) => void;
}) {
  const t = useT();
  const { e } = p;
  return (
    <div className="card col g10 ai-why">
      <div className="row g8">
        <span className="wb-aiav rv-aiav">
          <SparkleOutlineIcon width={12} height={12} />
        </span>
        <span className="f14 w7 grow">{t('ai.why.title')}</span>
        <span className="cc-tag cc-tag-o">{t('ai.why.unverified')}</span>
      </div>
      {e.confirmed.map((x, i) => (
        <WhyRow key={`c${i}`} label={i ? '' : t('ai.why.confirmed')} tone="ai-why-ok" text={x} />
      ))}
      {e.unconfirmed.map((x, i) => (
        <WhyRow key={`u${i}`} label={i ? '' : t('ai.why.unconfirmed')} tone="ai-warn" text={x} />
      ))}
      <WhyRow label={t('ai.why.next')} tone="" text={e.next_step} />
      {e.lines.length ? (
        <button
          type="button"
          className="f12 t3 rv-plain ai-why-basis"
          disabled={!p.onLines}
          onClick={() => p.onLines?.(e.lines[0]!.from, e.lines[0]!.to)}
        >
          {explanationBasis(e, t)}
        </button>
      ) : null}
    </div>
  );
}
