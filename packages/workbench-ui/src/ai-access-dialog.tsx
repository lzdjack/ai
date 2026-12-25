// 设置 → 连接器 → AI 能看哪些代码 (06 §16.20.1 第 39 条; design PC-连接器-AI能看哪些代码): only what is
// attached, or groups of the platform's repositories, each to look in or to fix in. The groups are asked
// of the platform when they are needed; what is saved can be changed also while it does not answer.
import {
  inRepoGroup,
  type AiAccess,
  type AiAccessLevel,
  type ConnectorRow,
  type RepoGroupList,
} from '@cloudcraft/core-protocol';
import { CheckIcon, ScrollArea, SearchIcon, Seg, ShieldIcon, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState } from 'react';
import { errText, type OnboardingCalls } from './onboarding-parts.tsx';
import { Dialog } from './review-dialogs.tsx';

export function AiAccessDialog(p: {
  calls: Pick<OnboardingCalls, 'repoGroups' | 'saveAiAccess'>;
  connector: ConnectorRow;
  access: AiAccess;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const { calls, connector } = p;
  const [mode, setMode] = useState(p.access.mode);
  const [picked, setPicked] = useState(p.access.groups);
  const [list, setList] = useState<RepoGroupList | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { id } = connector;
  const ask = useCallback(async () => {
    setListError(null);
    try {
      setList(await calls.repoGroups(id));
    } catch (e) {
      setListError(errText(e));
    }
  }, [calls, id]);
  const wanted = mode === 'groups';
  useEffect(() => {
    if (wanted) void ask();
  }, [wanted, ask]);

  // the ones saved come first, also those the platform did not name
  const first = p.access.groups.map((g) => g.path);
  const counts = new Map(list?.items.map((g) => [g.path, g.repos]));
  const paths = [...first, ...[...counts.keys()].filter((x) => !first.includes(x))];
  const find = q.trim().toLowerCase();
  const shown = paths.filter(
    (x) =>
      x.toLowerCase().includes(find) &&
      // a picked group has everything inside it
      !picked.some((g) => inRepoGroup(x, g.path)),
  );
  const reposIn = (path: string) => counts.get(path) ?? (list && !list.has_more ? 0 : null);
  const pickedRepos = picked.reduce<number | null>((n, g) => {
    const x = reposIn(g.path);
    return n === null || x === null ? null : n + x;
  }, 0);

  const toggle = (path: string) =>
    setPicked((gs) =>
      gs.some((g) => g.path === path)
        ? gs.filter((g) => g.path !== path)
        : [...gs.filter((g) => !inRepoGroup(g.path, path)), { path, level: 'look' }],
    );
  const setLevel = (path: string, level: AiAccessLevel) =>
    setPicked((gs) => gs.map((g) => (g.path === path ? { path, level } : g)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await calls.saveAiAccess(id, {
        ai_access: { mode, groups: mode === 'groups' ? picked : [] },
        rev: connector.rev,
      });
      p.onSaved();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const option = (m: AiAccess['mode'], sub: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={mode === m}
      className={`row g10 aa-way${mode === m ? ' is-on' : ''}`}
      onClick={() => setMode(m)}
    >
      <span className={`cc-radio${mode === m ? ' is-checked' : ''}`} aria-hidden />
      <span className="col grow" style={{ gap: 2 }}>
        <span className="f14 w6">{t(`cn.ai.${m}`)}</span>
        <span className="f12 t3">{sub}</span>
      </span>
    </button>
  );
  const row = (path: string) => {
    const on = picked.find((g) => g.path === path);
    const n = reposIn(path);
    return (
      <div key={path} className="row g10 aa-row">
        <button
          type="button"
          role="checkbox"
          aria-checked={!!on}
          className="row g10 grow aa-pick"
          onClick={() => toggle(path)}
        >
          <span className={`cc-checkbox${on ? ' is-checked' : ''}`} aria-hidden>
            {on ? <CheckIcon width={11} height={11} strokeWidth={3} /> : null}
          </span>
          <span className={`f13 w6 ell${on ? '' : ' t2'}`} title={path}>
            {path}
          </span>
          {n === null ? null : <span className="f12 t3 aa-n">{t('cn.ai.repos', { n })}</span>}
        </button>
        {on ? (
          <Seg<AiAccessLevel>
            size="sm"
            value={on.level}
            onChange={(l) => setLevel(path, l)}
            items={[
              { key: 'look', label: t('cn.ai.look') },
              { key: 'fix', label: t('cn.ai.fix') },
            ]}
          />
        ) : null}
      </div>
    );
  };

  return (
    <Dialog
      width={560}
      title={t('cn.ai')}
      sub={connector.name}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">
            {!wanted
              ? null
              : pickedRepos === null
                ? t('cn.ai.picked_only', { n: picked.length })
                : t('cn.ai.picked', { n: picked.length, repos: pickedRepos })}
          </span>
          <button type="button" className="cc-btn cc-btn-sec cc-btn-sm" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-pri cc-btn-sm"
            disabled={busy || (wanted && !picked.length)}
            onClick={() => void save()}
          >
            {t('cs.save')}
          </button>
        </>
      }
    >
      <div className="col g8" role="radiogroup" aria-label={t('cn.ai')} style={{ marginTop: 16 }}>
        {option('attached', t('cn.ai.attached.sub', { n: connector.usage?.repos ?? 0 }))}
        {option('groups', t('cn.ai.groups.sub'))}
      </div>
      {wanted ? (
        <div className="aa-groups">
          <label className="cc-search aa-search">
            <SearchIcon width={13} height={13} />
            <input
              value={q}
              placeholder={t('cn.ai.search')}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <ScrollArea viewportClassName="aa-list">
            {shown.map(row)}
            {listError ? (
              <div className="row g10 aa-row">
                <span className="wb-err grow">{listError}</span>
                <button type="button" className="ob-lnk ik-lnk is-12" onClick={() => void ask()}>
                  {t('sf.dlg.retry')}
                </button>
              </div>
            ) : !list ? (
              <div className="row aa-row f12 t3">{t('set.loading')}</div>
            ) : !shown.length ? (
              <div className="row aa-row f12 t3">{t('cn.ai.none')}</div>
            ) : list.has_more ? (
              <div className="row aa-row f12 t3">{t('cn.ai.more')}</div>
            ) : null}
          </ScrollArea>
        </div>
      ) : null}
      <div className="row g8 f12 t2 aa-note">
        <ShieldIcon width={14} height={14} />
        <span>{t('cn.ai.note')}</span>
      </div>
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}
