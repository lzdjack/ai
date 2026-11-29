// 「我来接手」 (06 §3.1, design PC-工作台-边界补全 ②): how to go on locally, and the hand-over that goes
// through the machine gate. Only who took it over sees the hand-over; any fixer may give it back.
import type { SelfDeliveryRequest, TakeoverInfo } from '@cloudcraft/core-protocol';
import { Button, CheckIcon, CopyIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RestartSelect } from './review-dialogs.tsx';
import { SmallDialog } from './settings-parts.tsx';
import type { FlowItemVM } from './types.ts';

export interface TakeoverCalls {
  info: () => Promise<TakeoverInfo>;
  submit: (body: SelfDeliveryRequest) => Promise<void>;
  giveBack: () => Promise<void>;
}

const errText = (e: unknown) => (e instanceof Error && e.message ? e.message : String(e));

const FIELDS = ['root_cause', 'summary', 'verification'] as const;

/** Where the branch is, as commands to run in the repository. */
export function branchCommand(
  branch: string,
  repo: Pick<TakeoverInfo['repos'][number], 'remote_head' | 'reachable' | 'base_ref'>,
): string {
  return repo.remote_head || !repo.reachable
    ? `git fetch && git checkout ${branch}`
    : `git fetch && git checkout -b ${branch} origin/${repo.base_ref}`;
}

export function TakeoverCard({
  item,
  calls,
  onFailedLog,
}: {
  item: Extract<FlowItemVM, { kind: 'takeover' }>;
  calls?: TakeoverCalls | undefined;
  onFailedLog?: ((round: number, what: 'log') => void) | undefined;
}) {
  const t = useT();
  const [info, setInfo] = useState<TakeoverInfo | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [at, setAt] = useState<string | null>(null);
  const [text, setText] = useState({ root_cause: '', summary: '', verification: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [giving, setGiving] = useState<string | true | null>(null);
  const read = useRef(calls?.info);
  read.current = calls?.info;
  const load = useCallback(() => {
    setUnread(null);
    read.current?.().then(setInfo, (e: unknown) => setUnread(errText(e)));
  }, []);
  const mine = item.byMe && !!calls;
  // again once the checks stopped it: the branch moved on since
  useEffect(() => {
    if (mine) load();
  }, [mine, load, item.branch, item.reason]);
  const nodes = info?.restart.nodes ?? [];
  const from = at ?? info?.restart.default ?? null;
  const run = async (what: () => Promise<void>, failed: (message: string) => void) => {
    setBusy(true);
    try {
      await what();
    } catch (e) {
      failed(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    setError(null);
    void run(
      () =>
        calls!.submit({
          ...text,
          ...(from ? { restart_node_key: from } : {}),
        }),
      setError,
    );
  };
  const giveBack = () => void run(() => calls!.giveBack(), setGiving);
  return (
    <div className="card wb-takeover">
      <div className="row g8">
        <span className="cc-tag cc-tag-b">
          {item.byMe ? t('wb.takeover.mine') : t('wb.takeover.theirs', { name: item.by })}
        </span>
        <span className="mono f12 t2 ell">{item.branch}</span>
        <span className="grow" />
        <span className="f12 t3">{item.at}</span>
        <span className={`cc-tag ${item.checking ? 'cc-tag-t' : 'cc-tag-g'}`}>
          {t(item.checking ? 'wb.takeover.checking' : 'wb.takeover.released')}
        </span>
      </div>
      {item.reason ? (
        <div className="f13 wb-takeover-failed">
          {t('wb.takeover.failed', { reason: item.reason })}
          {onFailedLog ? (
            <button
              type="button"
              className="wb-link wb-gap rv-plain"
              onClick={() => onFailedLog(item.round, 'log')}
            >
              {t('wb.takeover.see_log')}
            </button>
          ) : null}
        </div>
      ) : null}
      {item.checking ? (
        <div className="f13 t2 wb-takeover-how">{t('wb.takeover.checking_body')}</div>
      ) : (
        <div className="col g8 wb-takeover-how">
          <div className="f13 w7">{t('wb.takeover.title')}</div>
          {!mine ? (
            <div className="f13 t2">{t('wb.takeover.others_hint', { name: item.by })}</div>
          ) : unread !== null ? (
            <div className="f13 t2">
              {t('wb.takeover.load_failed', { error: unread })}
              <button type="button" className="wb-link wb-gap rv-plain" onClick={load}>
                {t('wb.takeover.reload')}
              </button>
            </div>
          ) : !info ? (
            <div className="f13 t3">{t('wb.takeover.loading')}</div>
          ) : (
            <>
              <div className="row g8 f13" style={{ alignItems: 'flex-start' }}>
                <span className="wb-takeover-no">1</span>
                <div className="col g8 grow" style={{ minWidth: 0 }}>
                  {info.repos.map((r) => (
                    <RepoSteps key={r.repo} repo={r} info={info} />
                  ))}
                </div>
              </div>
              <div className="row g8 f13">
                <span className="wb-takeover-no">2</span>
                <span className="grow">{t('wb.takeover.step2')}</span>
                <button type="button" className="wb-link f12 rv-plain" onClick={load}>
                  {t('wb.takeover.reload')}
                </button>
              </div>
              {info.env_url ? (
                <div className="f12 t3 wb-takeover-sub">
                  {t('wb.takeover.env', { url: info.env_url })}
                </div>
              ) : null}
            </>
          )}
        </div>
      )}
      {mine && !item.checking ? (
        <>
          <div className="row g10" style={{ marginTop: 12 }}>
            <span className="f13 w6 t2 wb-takeover-label">{t('wb.takeover.restart')}</span>
            <div className="grow" style={{ minWidth: 0 }}>
              <RestartSelect
                nodes={nodes}
                value={from}
                recommended={info?.restart.default ?? null}
                label={t('wb.takeover.restart')}
                onChange={setAt}
              />
            </div>
          </div>
          {FIELDS.map((k) => (
            <label key={k} className="row g10 wb-takeover-field">
              <span className="f13 w6 t2 wb-takeover-label">{t(`wb.takeover.${k}`)}</span>
              <textarea
                className="wb-field is-well"
                rows={1}
                value={text[k]}
                maxLength={5000}
                onChange={(e) => setText({ ...text, [k]: e.target.value })}
                placeholder={t(`wb.takeover.${k}_hint`)}
              />
            </label>
          ))}
        </>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
      {calls && (item.canGiveBack || mine) ? (
        <div className="row g8" style={{ marginTop: 14 }}>
          {item.canGiveBack ? (
            <Button disabled={busy} onClick={() => setGiving(true)}>
              {t('wb.takeover.give_back')}
            </Button>
          ) : null}
          <span className="grow" />
          {mine && !item.checking ? (
            <Button
              variant="pri"
              disabled={busy || !info || FIELDS.some((k) => !text[k].trim())}
              onClick={submit}
            >
              <CheckIcon width={14} height={14} />
              {t('wb.takeover.submit')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {giving ? (
        <SmallDialog
          title={t('wb.takeover.give_back_title')}
          body={
            <div className="f13 t2" style={{ marginTop: 8, lineHeight: 1.7 }}>
              {t('wb.takeover.give_back_body', { branch: item.branch })}
            </div>
          }
          action={t('wb.takeover.give_back_title')}
          cancel={t('ob.cancel')}
          busy={busy}
          error={giving === true ? null : giving}
          onClose={() => setGiving(null)}
          onSubmit={giveBack}
        />
      ) : null}
    </div>
  );
}

/** ① for one repository: the command, and what is on the branch. */
function RepoSteps({ repo, info }: { repo: TakeoverInfo['repos'][number]; info: TakeoverInfo }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const command = branchCommand(info.branch, repo);
  const copy = () =>
    void navigator.clipboard?.writeText(command).then(
      () => setCopied(true),
      () => {},
    );
  return (
    <div className="col g4">
      {info.repos.length > 1 ? (
        <span className="f12 t2">{t('wb.takeover.repo', { repo: repo.repo })}</span>
      ) : null}
      <div className="row g8 f13">
        <code className="mono wb-takeover-cmd grow">{command}</code>
        <button type="button" className="wb-link f12 rv-plain" onClick={copy}>
          <CopyIcon width={12} height={12} />{' '}
          {t(copied ? 'wb.takeover.copied' : 'wb.takeover.copy')}
        </button>
      </div>
      <div className="f12 t3 wb-takeover-fact">
        {!repo.reachable
          ? t('wb.takeover.unreachable', { base: repo.base_ref })
          : repo.remote_head
            ? t('wb.takeover.on_remote', { sha: repo.remote_head.slice(0, 7) })
            : t('wb.takeover.not_remote', { base: repo.base_ref })}
      </div>
      {repo.bot_files.length ? (
        <div className="f12 t3 wb-takeover-fact">
          {t('wb.takeover.bot_files', {
            n: repo.bot_files.length,
            files: repo.bot_files.map((f) => f.replace(/^\S+\s+/, '')).join(t('ob.list_sep')),
          })}
        </div>
      ) : null}
    </div>
  );
}
