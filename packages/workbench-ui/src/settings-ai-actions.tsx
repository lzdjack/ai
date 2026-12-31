// 设置 → 全局 AI →「能做的操作」（docs/10 §3.5，设计图 PC-设置-全局AI-能做的操作）：说一句话 AI 就能替人做的事，按页面分组、
// 能搜索，插件的按插件分。说明就是发给 AI 的那一份，跟着功能一起更新，不能改；不想让 AI 做的可以关掉。
import type { ActionView } from '@cloudcraft/core-protocol';
import {
  BookIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  ScrollArea,
  SearchIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';

const TONE: Record<ActionView['level'], string> = {
  direct: 'g',
  undoable: 'b',
  confirm: 'o',
  person: 'o',
};

export const actionsFound = (items: ActionView[], q: string) => {
  const words = q.trim().toLowerCase().split(/\s+/);
  return items.filter((a) => {
    const text = [a.title, a.description, a.use_when ?? '', a.page.title, ...a.says]
      .join('\n')
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
};

export function AiActionsDrawer(p: { platform: PlatformCalls; onClose: () => void }) {
  const t = useT();
  const [items, setItems] = useState<ActionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    p.platform.actions().then(setItems, (e) => setError(errText(e)));
  }, [p.platform]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && p.onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [p.onClose]);

  const turn = (id: string, on: boolean) => {
    setSaving(true);
    setError(null);
    p.platform
      .switchAction(id, on)
      .then(setItems, (e) => setError(errText(e)))
      .finally(() => setSaving(false));
  };
  const found = actionsFound(items ?? [], q);
  const pages = [...new Map(found.map((a) => [a.page.key, a]))];
  // 插件的清单里还没写的几项不列
  const fact = (k: string, v: string | null) =>
    v ? (
      <div className="row g10 f13 air-fact">
        <span className="t3 air-fact-k">{t(`air.act.${k}`)}</span>
        <span className="grow air-cell">{v}</span>
      </div>
    ) : null;
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div
        className="cc-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t('air.act')}
        style={{ width: 640 }}
      >
        <div className="cc-drawer-hd">
          <span className="aeg-dlg-ic aeg-drw-ic">
            <BookIcon width={17} height={17} />
          </span>
          <div className="grow air-cell">
            <span className="aig-drw-title">{t('air.act')}</span>
            <div className="f12 t3 ell aeg-log-sub">{t('air.act.sub')}</div>
          </div>
          <button type="button" className="cc-close" aria-label={t('ob.close')} onClick={p.onClose}>
            <CloseIcon />
          </button>
        </div>
        <ScrollArea style={{ flex: 1, minHeight: 0 }}>
          <div className="cc-drawer-bd" style={{ gap: 18, overflow: 'visible' }}>
            {error ? <div className="ob-err">{error}</div> : null}
            <label className="row g8 air-find">
              <SearchIcon width={14} height={14} />
              <input
                className="grow f13"
                value={q}
                placeholder={t('air.act.find')}
                aria-label={t('air.act.find')}
                onChange={(e) => setQ(e.target.value)}
              />
            </label>
            <div className="f12 t3 air-hint" style={{ marginTop: -8 }}>
              {t('air.act.hint')}
            </div>
            {pages.map(([key, { page, plugin }]) => (
              <section key={key} className="col">
                <div className="row g8 air-page">
                  <span className="f12 w7 t2 ell">{page.title}</span>
                  {plugin ? <span className="cc-tag cc-tag-n">{t('air.act.plugin')}</span> : null}
                </div>
                {found
                  .filter((a) => a.page.key === key)
                  .map((a) => (
                    <div key={a.id} className="air-act">
                      <button
                        type="button"
                        className="row g10 air-act-hd"
                        aria-expanded={open === a.id}
                        onClick={() => setOpen(open === a.id ? null : a.id)}
                      >
                        <span className="col g2 grow air-cell">
                          <span className="f13 w6 ell">{a.title}</span>
                          {a.description ? (
                            <span className="f12 t3 ell">{a.description}</span>
                          ) : null}
                        </span>
                        {a.off ? (
                          <span className="cc-tag cc-tag-n">{t('air.act.is_off')}</span>
                        ) : (
                          <span className={`cc-tag cc-tag-${TONE[a.level]}`}>{a.level_name}</span>
                        )}
                        {open === a.id ? (
                          <ChevronDownIcon width={14} height={14} />
                        ) : (
                          <ChevronRightIcon width={14} height={14} />
                        )}
                      </button>
                      {open === a.id ? (
                        <div className="air-facts">
                          {fact('use_when', a.use_when)}
                          {fact('not_for', a.not_for)}
                          {fact('says', a.says.map((s) => t('air.act.say', { say: s })).join('\n'))}
                          {fact('who', a.who)}
                          {fact('level', a.level_note)}
                          {a.plugin ? null : (
                            <div className="row g10 air-act-on">
                              <span className="col g2 grow air-cell">
                                <span className="f13 w6">{t('air.act.on')}</span>
                                <span className="f12 t3">{t('air.act.on.sub')}</span>
                              </span>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={!a.off}
                                aria-label={`${t('air.act.on')} ${a.title}`}
                                className={`cc-switch${a.off ? '' : ' on'}`}
                                disabled={!a.can_switch || saving}
                                onClick={() => turn(a.id, a.off)}
                              />
                            </div>
                          )}
                        </div>
                      ) : null}
                    </div>
                  ))}
              </section>
            ))}
            {items && !found.length ? (
              <div className="f13 t3 ol-empty">{t('air.act.none')}</div>
            ) : null}
            {items ? (
              <div className="f12 t3 air-hint" style={{ marginTop: -8 }}>
                {t('air.act.plugin_hint')}
              </div>
            ) : null}
          </div>
        </ScrollArea>
      </div>
    </>
  );
}
