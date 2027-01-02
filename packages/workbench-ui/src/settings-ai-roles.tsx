// 设置 → 全局 AI →「给 AI 的说明」（docs/06 §16.26，设计图 PC-设置-全局AI-给AI的说明）：每个 AI 岗位一行，点开看它收到的
// 全部说明。「怎么做」能改、能恢复默认；系统固定的规则和工具只能看，原文就是发给 AI 的那一份，由服务端给。
import type { AiRoleGroup, AiRoleView } from '@cloudcraft/core-protocol';
import { BookIcon, Card, CloseIcon, PencilIcon, ScrollArea, useT } from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';

const BODY_MAX = 20000;
/** 这几个岗位每次还会带上本人和团队的那几样 */
const WITH_BACKGROUND = ['colleague'];

export function useAiRoles(platform: PlatformCalls) {
  const [items, setItems] = useState<AiRoleView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      platform.aiRoles().then(
        (x) => {
          setItems(x);
          setError(null);
        },
        (e) => setError(errText(e)),
      ),
    [platform],
  );
  useEffect(() => void load(), [load]);
  return { items, error, load };
}
export type AiRolesState = ReturnType<typeof useAiRoles>;

const stateOf = (r: AiRoleView) => (!r.skill ? 'fixed' : r.skill.builtin ? 'default' : 'own');

function StateTag(p: { role: AiRoleView }) {
  const t = useT();
  const s = stateOf(p.role);
  return (
    <span className={`cc-tag ${s === 'own' ? 'cc-tag-b' : 'cc-tag-n'}`}>{t(`air.tag.${s}`)}</span>
  );
}

export function AiRolesCard(p: {
  roles: AiRolesState;
  onOpen: (role: string) => void;
  onProjects: () => void;
  onActions: () => void;
}) {
  const t = useT();
  const { items, error } = p.roles;
  if (!items && !error) return null;
  const row = (key: string, name: string, sub: string, right: ReactNode) => (
    <div key={key} className="row g10 air-row">
      <span className="col g2 grow air-cell">
        <span className="f13 w6 ell">{name}</span>
        <span className="f12 t3 ell">{sub}</span>
      </span>
      {right}
    </div>
  );
  return (
    <Card style={{ padding: '12px 16px 4px' }}>
      <div className="row g8" style={{ marginBottom: 2 }}>
        <span className="wb-sec grow">{t('air.title')}</span>
        <span className="f12 t3">{t('air.sub')}</span>
      </div>
      {error ? <div className="ob-err">{error}</div> : null}
      {items?.map((r) =>
        row(
          r.role,
          r.name,
          r.description,
          <>
            <StateTag role={r} />
            <button
              type="button"
              className="ob-lnk f12 air-go"
              aria-label={`${t(r.can_write ? 'air.open' : 'air.see')} ${r.name}`}
              onClick={() => p.onOpen(r.role)}
            >
              {t(r.can_write ? 'air.open' : 'air.see')}
            </button>
          </>,
        ),
      )}
      {items
        ? row(
            'flow',
            t('air.flow'),
            t('air.flow.d'),
            <button type="button" className="ob-lnk f12 air-go" onClick={p.onProjects}>
              {t('air.flow.go')}
            </button>,
          )
        : null}
      {items
        ? row(
            'actions',
            t('air.act'),
            t('air.act.d'),
            <button
              type="button"
              className="ob-lnk f12 air-go"
              aria-label={`${t('air.see')} ${t('air.act')}`}
              onClick={p.onActions}
            >
              {t('air.see')}
            </button>,
          )
        : null}
    </Card>
  );
}

export function AiRoleDrawer(p: {
  platform: PlatformCalls;
  role: AiRoleView;
  /** 存好或恢复以后重新读 */
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const { role: r } = p;
  const [text, setText] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = text !== null && text !== r.body;
  // 改到一半时点空白处或按 Esc 不关，免得白写
  const leave = () => {
    if (!dirty) p.onClose();
  };
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !dirty && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [p.onClose, dirty]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setText(null);
      await p.onChanged();
    } catch (e) {
      // 别人先改过：重新读，写到一半的留在框里
      if ((e as { status?: number }).status === 409) await p.onChanged();
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const s = r.skill;
  const tools = r.groups.flatMap((g) => g.tools).length;
  const head = (g: AiRoleGroup) => (g.title ? <div className="f12 w6 t2">{g.title}</div> : null);

  return (
    <>
      <div className="cc-scrim" onClick={leave} />
      <div
        className="cc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={r.name}
        style={{ width: 640 }}
      >
        <div className="cc-drawer-hd">
          <span className="aeg-dlg-ic aeg-drw-ic">
            <BookIcon width={17} height={17} />
          </span>
          <div className="grow air-cell">
            <div className="row g8">
              <span className="aig-drw-title">{r.name}</span>
              <StateTag role={r} />
            </div>
            <div className="f12 t3 ell aeg-log-sub">{r.description}</div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd" style={{ gap: 18, overflow: 'visible' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            {s ? (
              <section className="col g8">
                <div className="row g8">
                  <span className="wb-sec">{t('air.how')}</span>
                  <span className="f12 t3 grow ell air-cell">
                    {t('air.how.from', { name: s.skill_name, n: s.version_no })}
                  </span>
                  {s.can_edit && (!s.builtin || s.fallback) && text === null ? (
                    <button
                      type="button"
                      className="ob-lnk f12"
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          p.platform.setSkillStage(s.stage, { skill_id: null, version_no: null }),
                        )
                      }
                    >
                      {t('air.reset')}
                    </button>
                  ) : null}
                  {r.can_write && text === null ? (
                    <button
                      type="button"
                      className="ob-lnk f12"
                      disabled={busy}
                      onClick={() => setText(r.body)}
                    >
                      <PencilIcon width={11} height={11} /> {t('ai.edit')}
                    </button>
                  ) : null}
                </div>
                {s.fallback ? <div className="f12 st-todo">{t('air.how.lost')}</div> : null}
                {text === null ? (
                  <div className="f13 air-text">{r.body}</div>
                ) : (
                  <>
                    <textarea
                      className="cc-textarea f13 air-area"
                      aria-label={t('air.how')}
                      rows={14}
                      maxLength={BODY_MAX}
                      autoFocus
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                    />
                    <div className="row g8">
                      <span className="f12 t3 grow">
                        {t('air.len', { n: text.length, max: BODY_MAX })}
                      </span>
                      <button
                        type="button"
                        className="cc-btn cc-btn-sm cc-btn-sec"
                        disabled={busy}
                        onClick={() => setText(null)}
                      >
                        {t('ob.cancel')}
                      </button>
                      <button
                        type="button"
                        className="cc-btn cc-btn-sm cc-btn-pri"
                        disabled={busy || !dirty || !text.trim()}
                        onClick={() =>
                          void act(() =>
                            p.platform.saveStageBody(s.stage, {
                              body: text.trim(),
                              base_skill_id: s.skill_id,
                              base_version_no: s.version_no,
                            }),
                          )
                        }
                      >
                        {t('rel.acct.save')}
                      </button>
                    </div>
                  </>
                )}
                <div className="f12 t3 air-hint">{t('air.how.hint')}</div>
              </section>
            ) : null}

            <section className="col g8">
              <div className="row g8">
                <span className="wb-sec grow">{t('air.fixed')}</span>
                <button
                  type="button"
                  className="ob-lnk f12"
                  aria-expanded={raw}
                  onClick={() => setRaw(!raw)}
                >
                  {t(raw ? 'air.raw.hide' : 'air.raw')}
                </button>
              </div>
              <div className="f12 t3 air-hint">
                {t(s ? 'air.fixed.hint' : 'air.fixed.reviewer')}
              </div>
              {r.groups.map((g) => (
                <div key={g.key} className="col g6">
                  {head(g)}
                  <ul className="f13 air-list">
                    {g.rules.map((x) => (
                      <li key={x.key}>
                        {x.label}
                        {x.enforced ? <span className="t3">{t('air.enforced')}</span> : null}
                        {raw ? <div className="f12 t3 air-raw">{x.text}</div> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
              {WITH_BACKGROUND.includes(r.role) ? (
                <div className="f12 t3 air-hint">{t('air.extra')}</div>
              ) : null}
            </section>

            {tools ? (
              <section className="col g8">
                <span className="wb-sec">{t('air.tools', { n: tools })}</span>
                <div className="f12 t3 air-hint">{t('air.tools.hint')}</div>
                {r.groups.map((g) =>
                  g.tools.length ? (
                    <div key={g.key} className="col g6">
                      {head(g)}
                      <div className={raw ? 'col air-tools' : 'air-tools is-grid'}>
                        {g.tools.map((x) => (
                          <div key={x.name} className="f13 air-tool">
                            {x.label}
                            {raw ? (
                              <div className="f12 t3 air-raw">
                                <span className="mono">{x.name}</span>
                                {`\n${x.text}`}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null,
                )}
              </section>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
