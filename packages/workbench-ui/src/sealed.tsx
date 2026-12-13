// 数据加密 in the workbench (design PC-端到端加密-填账号; docs/06 §2.10 end-to-end tier, M3r). While it is
// on, an account or token is sealed on this computer before it is sent (the client's calls do that):
// the forms say so under the secret, test connections go to an executor, and a person's own account
// is sealed only to the release executors they compared the fingerprint of.
import { fingerprintGroups, keyHash, type ReleaseRunnerKey } from '@cloudcraft/core-protocol';
import { CheckBoldIcon, LockIcon, ServerIcon, useT } from '@cloudcraft/ui-kit';
import { createContext, useContext, useEffect, useState } from 'react';

/** whether the workspace keeps its accounts and tokens end-to-end encrypted */
export const SealedContext = createContext(false);
export const useSealed = () => useContext(SealedContext);

/** under a secret field: 在这台电脑上加密后才发出，平台看不到原文 */
export function SealedNote(p: { runner?: boolean }) {
  const t = useT();
  if (!useSealed()) return null;
  return (
    <>
      <div className="row g6 wb-sealed">
        <LockIcon width={13} height={13} strokeWidth={2.4} />
        <span>{t('e2e.sealed_here')}</span>
      </div>
      {p.runner ? <RunnerNote /> : null}
    </>
  );
}

/** Once under a form whose calls an executor makes (试连接、列仓库、开合并请求). */
export function RunnerNote() {
  const t = useT();
  if (!useSealed()) return null;
  return (
    <div className="row g8 wb-sealed-note">
      <ServerIcon width={14} height={14} />
      <span>{t('e2e.on_runner')}</span>
    </div>
  );
}

// release executors one said match what their machine shows, on this computer
const CHECKED = 'cloudcraft.e2e.checked';
export const checkedKeys = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(CHECKED) ?? '[]') as string[];
  } catch {
    return [];
  }
};

/**
 * 交给哪台发布执行器: each with its whole fingerprint; 一致 marks it compared (我核对过), and the
 * account is sealed only to the compared ones.
 */
export function RunnerCheck(p: {
  runners: ReleaseRunnerKey[];
  /** key ids compared */
  value: string[];
  onChange: (keyIds: string[]) => void;
}) {
  const t = useT();
  const [prints, setPrints] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let live = true;
    void Promise.all(
      p.runners.map(
        async (r) => [r.key_id, fingerprintGroups(await keyHash(r.public_key))] as const,
      ),
    ).then((x) => live && setPrints(Object.fromEntries(x)));
    // compared before on this computer: still the same key, so still compared
    const before = new Set(checkedKeys());
    const known = p.runners.filter((r) => before.has(r.key_id)).map((r) => r.key_id);
    if (known.length) p.onChange([...new Set([...p.value, ...known])]);
    return () => {
      live = false;
    };
  }, [p.runners.map((r) => r.key_id).join()]);
  const check = (keyId: string) => {
    localStorage.setItem(CHECKED, JSON.stringify([...new Set([...checkedKeys(), keyId])]));
    p.onChange([...new Set([...p.value, keyId])]);
  };
  return (
    <div className="col g6">
      <span className="f12 t2 w6">{t('e2e.pick_runner')}</span>
      {p.runners.length ? (
        p.runners.map((r) => {
          const ok = p.value.includes(r.key_id);
          return (
            <div key={r.key_id} className={`row g10 wb-runcheck${ok ? ' is-on' : ''}`}>
              <span className="wb-runcheck-ic">
                <ServerIcon width={15} height={15} strokeWidth={2} />
              </span>
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f13 w6 ell">{r.name}</span>
                <span className="f11 t3">
                  {t('ex.fingerprint')}{' '}
                  <span className="mono">{(prints[r.key_id] ?? []).join(' ')}</span>
                </span>
              </div>
              {ok ? (
                <span className="cc-tag cc-tag-g row g4" style={{ flex: 'none' }}>
                  <CheckBoldIcon width={11} height={11} />
                  {t('e2e.checked')}
                </span>
              ) : (
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-sec"
                  disabled={!prints[r.key_id]}
                  onClick={() => check(r.key_id)}
                >
                  {t('e2e.same')}
                </button>
              )}
            </div>
          );
        })
      ) : (
        <span className="f12 t3">{t('e2e.no_runner')}</span>
      )}
      <span className="f11 t3">{t('e2e.check_where')}</span>
    </div>
  );
}
