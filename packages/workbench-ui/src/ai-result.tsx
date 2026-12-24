// AI 同事 · 一轮做完的结果卡（docs/06 §16.12 第 7～9 步；定稿图 PC-AI同事-结果卡）：系统的判定在上，AI 的说明在下，
// 每句按引用核对过；右栏是验收检查（谁写的、谁确认的）和接下来。判定、证据、核对都是服务端给的（AiTaskResult）。
import type { AiEvidence, AiTaskResult } from '@cloudcraft/core-protocol';
import {
  AlertIcon,
  CheckIcon,
  CloseIcon,
  CodeIcon,
  EyeIcon,
  FileIcon,
  HelpIcon,
  LockIcon,
  ReviewIcon,
  ShieldIcon,
  SparkleIcon,
  UndoIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { tOr } from './ai-cards.tsx';
import { shortTime } from './ticket-map.ts';

/** 撤掉改动、改之前跑：要失败才对 */
const MUST_FAIL = /^(base-|reverse-|browser-base)/;
const VERDICT = {
  pass: { tag: 'g', icon: <CheckIcon width={12} height={12} strokeWidth={2.8} /> },
  needs_human: { tag: 'o', icon: <HelpIcon width={12} height={12} /> },
  fail: { tag: 'r', icon: <CloseIcon width={11} height={11} /> },
} as const;
const LEVEL = { L0: 'n', L1: 'b', L2: 'r' } as const;
/** the stages before the change is merged anywhere: later ones say for themselves where it is */
const UNMERGED = new Set<AiTaskResult['stage']>(['review', 'rejected', 'merge']);

/** 验收检查按工作项类型叫：Bug 叫复现检查，需求叫验收检查 */
const checkName = (r: AiTaskResult, bug: boolean, t: Translate) =>
  t(`aic.res.check_name.${r.acceptance ? r.acceptance.kind : bug ? 'repro' : 'acceptance'}`);

/** 一项检查叫什么：同一种在几个仓库都跑了，带上仓库名 */
function evName(e: AiEvidence, r: AiTaskResult, bug: boolean, t: Translate): string {
  const kind = e.kind.replace(/^browser-(base|head)$/, (_, s: string) =>
    s === 'base' ? 'base-browser' : 'head-browser',
  );
  const name = tOr(t, `aic.res.ck.${kind}`, 'aic.res.ck.other', {
    check: checkName(r, bug, t),
    kind: e.kind,
  });
  const many = r.evidence.filter((x) => x.kind === e.kind).length > 1;
  return many ? `${name} · ${e.repo}` : name;
}

function evResult(e: AiEvidence, t: Translate): string {
  if (e.kind.startsWith('reverse-'))
    return t(e.ok ? 'aic.res.r.reversed_ok' : 'aic.res.r.reversed_bad');
  if (MUST_FAIL.test(e.kind)) return t(e.ok ? 'aic.res.r.failed_ok' : 'aic.res.r.failed_bad');
  return e.ok ? t('aic.res.r.pass') : t('aic.res.r.fail', { code: e.exit_code ?? '?' });
}

const short = (commit: string) =>
  commit
    .split(' ')
    .map((x) =>
      x.includes('@') ? `${x.split('@')[0]}@${x.split('@')[1]!.slice(0, 7)}` : x.slice(0, 7),
    )
    .join(' ');

function EvChip(p: { n: number; on: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <button type="button" className={`f11 w6 aic-ev${p.on ? ' is-on' : ''}`} onClick={p.onClick}>
      {t('aic.res.ev', { n: p.n })}
    </button>
  );
}

/** 点开的证据：这项检查跑了什么、结果、在哪跑、哪次提交 */
function EvDetail(p: { e: AiEvidence; name: string; t: Translate }) {
  const { e, t } = p;
  return (
    <div className="col g4 aic-ev-detail">
      <span className="row g8">
        <span className="f13 w7 grow">{t('aic.res.ev_title', { n: e.no, name: p.name })}</span>
        <span className={`f12 w6 ${e.ok ? 't3' : 'aic-ink-red'}`}>{evResult(e, t)}</span>
      </span>
      {e.command ? <code className="mono f12 aic-ev-cmd">{e.command}</code> : null}
      <span className="f12 t3">
        {t('aic.res.ev_where', {
          commit: e.commit_sha.slice(0, 7),
          code: e.exit_code ?? '—',
          at: shortTime(e.at, t),
        })}
      </span>
    </div>
  );
}

/** 一轮的结果卡：放在任务对话的最后 */
export function TaskResultCard(p: {
  result: AiTaskResult;
  /** 来源是 Bug：验收检查叫复现检查 */
  bug: boolean;
  onOpenTicket: (id: string) => void;
}) {
  const t = useT();
  const r = p.result;
  const [open, setOpen] = useState<number | null>(null);
  const v = VERDICT[r.result];
  const locked = r.files.filter((f) => f.protected);
  const prot = r.reasons.filter((x) => x.startsWith('protected:'));
  const why = r.reasons.filter((x) => !x.startsWith('protected:') && !x.startsWith('failed:'));
  const added = r.files.reduce((n, f) => n + f.added, 0);
  const removed = r.files.reduce((n, f) => n + f.removed, 0);
  const shown = open === null ? null : r.evidence.find((e) => e.no === open);
  const toggle = (n: number) => setOpen((o) => (o === n ? null : n));
  const chips = (nos: number[]) =>
    nos.map((n) => <EvChip key={n} n={n} on={open === n} onClick={() => toggle(n)} />);
  const go = () => p.onOpenTicket(r.ticket_id);
  const firstBad = r.evidence.find((e) => !e.ok);
  const repos = [...new Set(r.files.map((f) => f.path.split('/')[0]!))];

  let foot: ReactNode;
  if (r.stage !== 'review')
    foot = (
      <>
        <span className="f12 t2 grow">{t(`aic.res.stage.${stageWords(r)}`)}</span>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={go}>
          <FileIcon width={13} height={13} />
          {t('aic.res.btn.ticket')}
        </button>
      </>
    );
  else if (r.result === 'fail')
    foot = (
      <>
        <span className="grow" />
        <button
          type="button"
          className="cc-btn cc-btn-sm cc-btn-sec"
          onClick={() => firstBad && setOpen(firstBad.no)}
        >
          <AlertIcon width={13} height={13} />
          {t('aic.res.btn.failed')}
        </button>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={go}>
          {t('aic.res.btn.take')}
        </button>
      </>
    );
  else
    foot = (
      <>
        <span className="row g6 f12 t3 grow">
          {locked.length ? (
            <>
              <LockIcon width={12} height={12} />
              {t('aic.res.locked_hint')}
            </>
          ) : null}
        </span>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={go}>
          <CodeIcon width={13} height={13} />
          {t('aic.res.btn.diff')}
        </button>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-sec" onClick={go}>
          <UndoIcon width={13} height={13} />
          {t('aic.res.btn.reject')}
        </button>
        <button type="button" className="cc-btn cc-btn-sm cc-btn-pri" onClick={go}>
          <ReviewIcon width={13} height={13} />
          {t('aic.res.btn.review')}
        </button>
      </>
    );

  return (
    <>
      <div className="row g8">
        <span className="ic-box aic-sys-ic">
          <ShieldIcon width={12} height={12} />
        </span>
        <span className="f12 t3">{t('aic.res.sys_line', { at: shortTime(r.checked_at, t) })}</span>
      </div>
      <div className={`card col aic-res is-${r.result}`}>
        <div className="row g10 aic-res-head">
          <span className="ic-box aic-res-ic">
            <ShieldIcon width={15} height={15} />
          </span>
          <div className="col grow aic-head-txt">
            <span className="f15 w7">{t('aic.res.title', { n: r.round_no })}</span>
            <span className="f12 t3 ell">
              {t('aic.res.sub', { commit: short(r.commit), at: shortTime(r.checked_at, t) })}
            </span>
          </div>
          <span className={`cc-tag cc-tag-${v.tag} row g4 aic-verdict`}>
            {v.icon}
            {t(`aic.res.verdict.${r.result}`)}
          </span>
          <span className={`cc-tag cc-tag-${LEVEL[r.level]} aic-tag`}>{r.level}</span>
        </div>
        {prot.length ? (
          <div className="row g8 aic-res-prot">
            <LockIcon width={14} height={14} strokeWidth={2.4} />
            <span className="f13 w6">
              {locked.length
                ? t('aic.res.prot_file', { file: locked[0]!.path.split('/').at(-1) ?? '' })
                : tOr(t, `aic.res.reason.${prot[0]}`, 'aic.res.reason.other', { r: prot[0]! })}
            </span>
            <span className="f12 t2 grow ell">{t('aic.res.prot_sub')}</span>
          </div>
        ) : null}
        {why.length ? (
          <div className="f12 t2 aic-res-why">
            {t('aic.res.why', {
              list: why
                .map((x) =>
                  tOr(t, `aic.res.reason.${x.split(':')[0]}`, 'aic.res.reason.other', { r: x }),
                )
                .join(t('aic.res.sep')),
            })}
          </div>
        ) : null}
        <div className="row g16 aic-res-cols">
          <div className="col aic-res-col">
            <span className="wb-mini">{t('aic.res.checks', { n: r.evidence.length })}</span>
            {r.evidence.length ? (
              r.evidence.map((e) => {
                const bad = !e.ok;
                return (
                  <div key={e.id} className="row g8 aic-res-ck">
                    <span className={`aic-ck${bad ? ' is-bad' : ''}`}>
                      {bad ? (
                        <CloseIcon width={9} height={9} />
                      ) : (
                        <CheckIcon width={10} height={10} strokeWidth={2.8} />
                      )}
                    </span>
                    <span className="f13 w6 aic-res-ck-name">{evName(e, r, p.bug, t)}</span>
                    <span className={`f12 grow ell ${bad ? 'aic-ink-red w6' : 't3'}`}>
                      {evResult(e, t)}
                    </span>
                    <EvChip n={e.no} on={open === e.no} onClick={() => toggle(e.no)} />
                  </div>
                );
              })
            ) : (
              <span className="f12 t3">{t('aic.res.no_checks')}</span>
            )}
          </div>
          <div className="col aic-res-col is-files">
            <span className="wb-mini">
              {repos.length === 1 ? t('aic.res.files_in', { repo: repos[0]! }) : t('aic.res.files')}
            </span>
            {r.files.map((f) => (
              <div key={f.path} className={`row g8 aic-res-file${f.protected ? ' is-locked' : ''}`}>
                {f.protected ? (
                  <LockIcon width={13} height={13} strokeWidth={2.2} />
                ) : (
                  <FileIcon width={13} height={13} />
                )}
                <span className="mono f12 ell grow" title={f.path}>
                  {f.path.split('/').at(-1)}
                </span>
                <span className="mono f12 t3">
                  +{f.added} −{f.removed}
                </span>
              </div>
            ))}
            <span className="f12 t3 aic-res-files-foot">
              {[
                t('aic.res.files_foot', { n: r.files.length, a: added, r: removed }),
                ...(UNMERGED.has(r.stage) ? [t('aic.res.files_unmerged')] : []),
              ].join(t('rt.dot'))}
            </span>
          </div>
        </div>
        {shown ? <EvDetail e={shown} name={evName(shown, r, p.bug, t)} t={t} /> : null}
        {r.claims.length ? (
          <div className="col g6 aic-res-say">
            <div className="row g6">
              <span className="row g6 f13 w7 aic-res-say-h">
                <SparkleIcon width={13} height={13} />
                {t('aic.res.say')}
              </span>
              <span className="f12 t3">{t('aic.res.say_sub')}</span>
            </div>
            {r.claims.map((c, i) => (
              <div key={i} className="row g8 aic-res-claim">
                <span
                  className={`f13 aic-res-claim-txt${c.unverified === 'conflict' ? ' is-conflict' : c.unverified ? ' is-unverified' : ''}`}
                >
                  {c.text}
                </span>
                {chips(c.evidence)}
                {c.unverified ? (
                  <span
                    className={`row g4 f11 w7 aic-unver${c.unverified === 'conflict' ? ' is-red' : ''}`}
                  >
                    <AlertIcon width={11} height={11} />
                    {t(`aic.res.unverified.${c.unverified}`)}
                  </span>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {r.second_review ? (
          <div className="row g6 f12 t3 aic-res-second">
            <EyeIcon width={13} height={13} />
            {t('aic.res.second', { text: r.second_review })}
          </div>
        ) : null}
        <div className="row g8 aic-res-foot">{foot}</div>
      </div>
    </>
  );
}

/** 右栏 · 验收检查（Bug 是复现检查）：期望结果、谁写的、谁确认的；要确认的给按钮 */
export function AcceptanceRail(p: {
  result: AiTaskResult;
  bug: boolean;
  onConfirm: (id: string, version: number) => Promise<void>;
}) {
  const t = useT();
  const a = p.result.acceptance;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const name = checkName(p.result, p.bug, t);
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{name}</div>
      {a ? (
        <>
          <div className="f13 t2 aic-brief-txt">
            {t('aic.res.acc.expected', { text: a.expected })}
          </div>
          <div className="wb-kv aic-pc-kv">
            <span className="t2">{t('aic.res.acc.author')}</span>
            <span className="f12 t3">{t(`aic.res.acc.by_${a.author_kind}`)}</span>
          </div>
          <div className="wb-kv aic-pc-kv">
            <span className="t2">{t('aic.res.acc.confirmed')}</span>
            <span className="f12 t3">
              {a.confirmed_by
                ? t('aic.res.acc.confirmed_by', {
                    name: a.confirmed_by,
                    at: a.confirmed_at ? shortTime(a.confirmed_at, t) : '',
                  })
                : a.need_confirm
                  ? t('aic.res.acc.not_yet')
                  : t('aic.res.acc.not_needed')}
            </span>
          </div>
          {!a.confirmed_by && a.need_confirm ? (
            <button
              type="button"
              className="cc-btn cc-btn-sm cc-btn-pri aic-acc-btn"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(false);
                p.onConfirm(a.id, a.version).then(
                  () => setBusy(false),
                  () => {
                    setBusy(false);
                    setError(true);
                  },
                );
              }}
            >
              <CheckIcon width={13} height={13} />
              {t('aic.res.acc.confirm', { check: name })}
            </button>
          ) : null}
          {error ? <span className="f12 aic-ink-red">{t('aic.res.acc.failed')}</span> : null}
          <div className="f12 t3 aic-chk-foot">{t('aic.res.acc.foot')}</div>
        </>
      ) : (
        <span className="f12 t3">{t('aic.res.acc.none', { check: name })}</span>
      )}
    </div>
  );
}

/**
 * 审核以后的步骤按项目流程来：有测试段是合测试分支 → 发测试 → 复测；没有测试段的合回主分支，有正式段再发正式。
 * `words` 是词条后缀：同一步在不同流程里说法不同。
 */
const nextSteps = ({ stages }: AiTaskResult) =>
  [
    { stage: 'review', words: 'review' },
    ...(stages.test
      ? [
          { stage: 'merge', words: 'merge' },
          { stage: 'release', words: 'release' },
          { stage: 'retest', words: 'retest' },
        ]
      : [
          { stage: 'merge', words: 'merge_main' },
          ...(stages.production ? [{ stage: 'release', words: 'release_prod' }] : []),
        ]),
  ] as const;

/** 走到哪的说法：没有测试段时，发布是发正式，修好也不是因为复测通过 */
const stageWords = ({ stage, stages }: AiTaskResult) =>
  stages.test || (stage !== 'release' && stage !== 'fixed')
    ? stage
    : `${stage}_${stages.production ? 'prod' : 'main'}`;

/** 右栏 · 接下来：从你来审核开始，走到哪一步亮哪一步 */
export function NextRail({ result }: { result: AiTaskResult }) {
  const t = useT();
  const steps = nextSteps(result);
  const at = steps.findIndex((s) => s.stage === result.stage);
  return (
    <div className="card aic-mini">
      <div className="wb-mini">{t('aic.res.next')}</div>
      {steps.map(({ stage: s, words }, i) => {
        const done = result.stage === 'fixed' || (at >= 0 && i < at);
        const on = i === at;
        return (
          <div key={s} className="row g10 aic-next">
            <span className={`aic-next-n${on ? ' is-on' : done ? ' is-done' : ''}`}>
              {done ? <CheckIcon width={10} height={10} strokeWidth={2.8} /> : i + 1}
            </span>
            <span className="col grow aic-row-txt">
              <span className={`f13 ${on ? 'w7' : 'w6 t2'}`}>{t(`aic.res.next_${words}`)}</span>
              <span className="f12 t3">
                {s === 'review'
                  ? t('aic.res.next_review_sub', { level: result.level })
                  : t(`aic.res.next_${words}_sub`)}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
