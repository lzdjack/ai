// 改一种事项的弹窗里几处都用的零件
import { WarnIcon } from '@cloudcraft/ui-kit';
import type { ReactNode } from 'react';

export const Warn = (p: { children: ReactNode }) => (
  <div className="row g8 f12 kd-warn" role="alert">
    <WarnIcon width={13} height={13} />
    <span className="grow">{p.children}</span>
  </div>
);
export const Field = (p: {
  name: string;
  help?: string;
  error?: string | null;
  className?: string;
  children: ReactNode;
}) => (
  <div className={`cc-field ${p.className ?? ''}`}>
    <div className="cc-field-hd">
      <span>{p.name}</span>
    </div>
    {p.children}
    {p.error ? (
      <div className="cc-field-err" role="alert">
        <WarnIcon width={12} height={12} />
        {p.error}
      </div>
    ) : p.help ? (
      <div className="cc-field-help">{p.help}</div>
    ) : null}
  </div>
);
