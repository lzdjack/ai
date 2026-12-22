// 看截图 (06 §17.1 第 17 条; design PC-设置-全局AI-看截图): whether the pictures on tickets go to one model. Turning
// it on first shows the model a small picture of digits; it stays off when the model cannot read them.
import type { AiSettingsView } from '@cloudcraft/core-protocol';
import { useT } from '@cloudcraft/ui-kit';
import { useEffect, useState } from 'react';
import { errText } from './onboarding-parts.tsx';
import type { PlatformCalls } from './settings-parts.tsx';

export function useAiVision(p: {
  ai: AiSettingsView | null;
  platform: PlatformCalls;
  model: string;
  onAi: (v: AiSettingsView) => void;
}) {
  const t = useT();
  const { ai, model } = p;
  const [testing, setTesting] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  useEffect(() => setBad(null), [model]);
  const on = !!ai?.vision_models.includes(model);
  const flip = async () => {
    setTesting(!on);
    setBad(null);
    try {
      const r = await p.platform.setAiVision({ model, on: !on });
      p.onAi(r.settings);
      if (r.error)
        setBad(
          r.error !== 'wrong_digits'
            ? t('ai.see.failed', { why: r.error })
            : r.said
              ? t('ai.see.wrong', { said: r.said })
              : t('ai.see.silent'),
        );
    } catch (e) {
      setBad(errText(e));
    } finally {
      setTesting(false);
    }
  };
  const off = !ai?.can_edit || !ai.proxy_online || testing || !model;
  return {
    /** the switch and what it says now */
    row: (
      <span className="row g8" style={{ minWidth: 0 }}>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={t('ai.see')}
          className={`cc-switch${on ? ' on' : ''}${off ? ' is-disabled' : ''}`}
          style={{ flex: 'none' }}
          disabled={off}
          onClick={() => void flip()}
        />
        <span className="f12 t3 ell">
          {t(testing ? 'ai.see.testing' : on ? 'ai.see.on' : bad ? 'ai.see.not' : 'ai.see.off')}
        </span>
      </span>
    ),
    /** why it stayed off */
    note: bad ? <div className="f12 ai-see-bad">{bad}</div> : null,
  };
}
