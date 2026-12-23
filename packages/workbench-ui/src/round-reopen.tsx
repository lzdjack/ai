// 审核通过、还没开始交付时「重新开一轮」（06 §5.1a，设计图 PC-工单-审核通过后重新开一轮）：
// 右栏「接下来」的入口卡，和两种选择的弹窗。
import type { TicketReopen } from '@cloudcraft/core-protocol';
import { Button, Card, RefreshIcon, UndoIcon, useT, WarnIcon } from '@cloudcraft/ui-kit';
import { useState, type ReactNode } from 'react';
import { Dialog, ReasonField, RestartSelect, type RejectDraft } from './review-dialogs.tsx';

export function ReopenCard({ outdated, onOpen }: { outdated: boolean; onOpen: () => void }) {
  const t = useT();
  return (
    <Card style={{ padding: '12px 14px' }}>
      <div className="wb-mini">{t('wb.rail.next')}</div>
      <div className="f13" style={{ lineHeight: 1.6 }}>
        {t('wb.reopen.ready')}
      </div>
      {outdated ? (
        <div className="cc-banner cc-banner-info wb-reopen-note">
          <WarnIcon width={14} height={14} style={{ flex: 'none', marginTop: 2 }} />
          <span className="f12 grow">{t('wb.reopen.outdated')}</span>
        </div>
      ) : null}
      <Button className="wb-next-btn" onClick={onOpen}>
        <RefreshIcon width={14} height={14} />
        {t('wb.reopen.btn')}
      </Button>
      <div className="f12 t3" style={{ marginTop: 8, lineHeight: 1.55 }}>
        {t('wb.reopen.hint')}
      </div>
    </Card>
  );
}

type Mode = 'keep' | 'redo';

function Choice(p: {
  on: boolean;
  disabled?: boolean;
  title: string;
  desc: string;
  onPick: () => void;
  children?: ReactNode;
}) {
  return (
    <div className={`wb-choice${p.on ? ' is-on' : ''}${p.disabled ? ' is-off' : ''}`}>
      <button
        type="button"
        role="radio"
        aria-checked={p.on}
        disabled={p.disabled}
        className="wb-choice-head"
        onClick={p.onPick}
      >
        <span className={`cc-radio${p.on ? ' is-checked' : ''}`} />
        <span className="col grow" style={{ gap: 3, minWidth: 0 }}>
          <span className="f13 w6">{p.title}</span>
          <span className="f12 t2" style={{ lineHeight: 1.55 }}>
            {p.desc}
          </span>
        </span>
      </button>
      {p.children}
    </div>
  );
}

export function ReopenDialog(p: {
  ticketNo: string;
  round: number;
  reopen: TicketReopen;
  onClose: () => void;
  onSubmit: (v: { mode: 'keep' } | ({ mode: 'redo' } & RejectDraft)) => Promise<void>;
}) {
  const t = useT();
  const { keep, keep_blocked: blocked, restart } = p.reopen;
  const [mode, setMode] = useState<Mode>(keep ? 'keep' : 'redo');
  const [comment, setComment] = useState('');
  const [category, setCategory] = useState<RejectDraft['category']>();
  const [from, setFrom] = useState(restart.default);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const redo = mode === 'redo';
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await p.onSubmit(
        redo
          ? {
              mode: 'redo',
              comment: comment.trim(),
              ...(category ? { category } : {}),
              ...(from ? { restart_from: from } : {}),
            }
          : { mode: 'keep' },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };
  const foot = !redo
    ? 'wb.reopen.foot_keep'
    : comment.trim()
      ? 'wb.reopen.foot_redo'
      : 'wb.reopen.foot_reason';
  return (
    <Dialog
      width={600}
      icon={<RefreshIcon width={16} height={16} />}
      iconClass="is-blue"
      title={t('wb.reopen.btn')}
      sub={`${p.ticketNo} · ${t('wb.reopen.sub', { round: p.round })}`}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">{t(foot, { round: p.round })}</span>
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-md cc-btn-pri"
            style={{ padding: '0 18px' }}
            disabled={busy || (redo && !comment.trim())}
            onClick={() => void submit()}
          >
            {redo ? <UndoIcon width={14} height={14} /> : <RefreshIcon width={14} height={14} />}
            {t(redo ? 'wb.reopen.submit_redo' : 'wb.reopen.submit_keep', { round: p.round + 1 })}
          </button>
        </>
      }
    >
      <div className="col g8" role="radiogroup" style={{ marginTop: 14 }}>
        {keep || blocked ? (
          <Choice
            on={!redo}
            disabled={!keep}
            title={t('wb.reopen.keep')}
            desc={
              keep
                ? t('wb.reopen.keep_desc', { step: keep.title })
                : t(`wb.reopen.blocked.${blocked!.reason}`, {
                    steps: blocked!.steps.join(t('ob.list_sep')),
                  })
            }
            onPick={() => setMode('keep')}
          />
        ) : null}
        <Choice
          on={redo}
          title={t('wb.reopen.redo')}
          desc={t('wb.reopen.redo_desc')}
          onPick={() => setMode('redo')}
        >
          {redo ? (
            <div className="wb-choice-body">
              <ReasonField
                rows={3}
                comment={comment}
                category={category}
                onComment={setComment}
                onCategory={setCategory}
              />
              <div className="row g10" style={{ marginTop: 9 }}>
                <span className="f12 w6 t2" style={{ flex: 'none' }}>
                  {t('wb.reopen.from')}
                </span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <RestartSelect
                    nodes={restart.nodes}
                    value={from}
                    recommended={restart.default}
                    label={t('wb.reopen.from')}
                    onChange={setFrom}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </Choice>
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}
