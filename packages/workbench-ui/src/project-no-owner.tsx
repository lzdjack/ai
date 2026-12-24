// 设置 → 项目 → 没负责人的单（AC9d，01 §10.17、06 §16.18.3、§16.18.9）：
// 决定收单进来的无负责人单是直接算给最像的人（auto，默认）、排队等认领（wait），还是交给指定兜底成员（fallback）。
import type { ProjectNoOwnerPolicy, ProjectNoOwnerPolicyView } from '@cloudcraft/core-protocol';
import { ChevronDownIcon, UsersIcon, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { Drawer } from './onboarding-drawers.tsx';
import { errText } from './onboarding-parts.tsx';
import type { SettingsCalls } from './release-config.tsx';

export function ProjectNoOwnerDrawer(p: {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  value: ProjectNoOwnerPolicyView;
  members: { id: string; name: string }[];
  onClose: () => void;
  onSaved: (v: ProjectNoOwnerPolicyView) => void;
}) {
  const t = useT();
  const readOnly = !p.value.can_manage;
  const [policy, setPolicy] = useState<ProjectNoOwnerPolicy>(p.value.policy);
  const [ownerId, setOwnerId] = useState<string>(p.value.fallback_owner_user_id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSave = !readOnly && !busy && (policy !== 'fallback' || !!ownerId);

  const save = async () => {
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      const next = await p.calls.saveNoOwnerPolicy(p.projectId, {
        rev: p.value.rev,
        policy,
        fallback_owner_user_id: policy === 'fallback' ? ownerId : null,
      });
      p.onSaved(next);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  return (
    <Drawer
      icon={<UsersIcon width={16} height={16} />}
      title={t('set.no_owner.drawer_title')}
      sub={p.projectName}
      onClose={p.onClose}
      footer={
        <>
          <span className="grow" />
          <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
            {t('ob.cancel')}
          </button>
          {!readOnly ? (
            <button
              type="button"
              className="cc-btn cc-btn-md cc-btn-pri"
              disabled={!canSave}
              onClick={() => void save()}
            >
              {t('rel.acct.save')}
            </button>
          ) : null}
        </>
      }
    >
      <div className="col g12">
        <div className="f13 t2" style={{ lineHeight: 1.65 }}>
          {t('set.no_owner.desc')}
        </div>
        <button
          type="button"
          className={`tr-pick-item${policy === 'auto' ? ' is-on' : ''}`}
          disabled={readOnly}
          onClick={() => setPolicy('auto')}
        >
          <div className="col g4 grow">
            <span className="f13 w6">{t('set.no_owner.auto')}</span>
            <span className="f12 t3">{t('set.no_owner.auto.desc')}</span>
          </div>
        </button>
        <button
          type="button"
          className={`tr-pick-item${policy === 'wait' ? ' is-on' : ''}`}
          disabled={readOnly}
          onClick={() => setPolicy('wait')}
        >
          <div className="col g4 grow">
            <span className="f13 w6">{t('set.no_owner.wait')}</span>
            <span className="f12 t3">{t('set.no_owner.wait.desc')}</span>
          </div>
        </button>
        <button
          type="button"
          className={`tr-pick-item${policy === 'fallback' ? ' is-on' : ''}`}
          disabled={readOnly}
          onClick={() => setPolicy('fallback')}
        >
          <div className="col g4 grow">
            <span className="f13 w6">{t('set.no_owner.fallback')}</span>
            <span className="f12 t3">{t('set.no_owner.fallback.desc')}</span>
          </div>
        </button>
        {policy === 'fallback' ? (
          <div className="col g6" style={{ paddingTop: 4 }}>
            <span className="f12 t2 w6">{t('set.no_owner.pick_owner')}</span>
            <label className="ob-dinp is-md ob-dsel">
              <select
                className="cc-select"
                value={ownerId}
                disabled={readOnly}
                onChange={(e) => setOwnerId(e.target.value)}
              >
                <option value="">{t('set.no_owner.pick_owner_ph')}</option>
                {p.members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
              <ChevronDownIcon />
            </label>
          </div>
        ) : null}
        {error ? <div className="ob-err">{error}</div> : null}
      </div>
    </Drawer>
  );
}
