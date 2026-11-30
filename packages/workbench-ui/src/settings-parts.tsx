// Shared by 设置 → 连接器 / 我的账号 / 执行器 / 全局 AI (P11b): what those pages call, the small popup
// menu, and the header every page starts with.
import type {
  AiSettingsView,
  AiTryResult,
  CreateRunnerRequest,
  MyCapabilities,
  OpsMetrics,
  PersonalAccountCheck,
  PersonalAccountRow,
  RevokeRunnerResult,
  RunnerEnrollment,
  RunnerStep,
  RunnerSummary,
  SetAiGatewayRequest,
  UpdateAiSettingsRequest,
} from '@cloudcraft/core-protocol';
import { ChevronDownIcon } from '@cloudcraft/ui-kit';
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

export interface PlatformCalls {
  runners(): Promise<RunnerSummary[]>;
  createRunner(body: CreateRunnerRequest): Promise<RunnerEnrollment>;
  renameRunner(id: string, name: string, rev: number): Promise<RunnerSummary>;
  drainRunner(id: string, on: boolean): Promise<unknown>;
  revokeRunner(id: string, rev: number): Promise<RevokeRunnerResult>;
  runnerSteps(id: string): Promise<RunnerStep[]>;
  opsMetrics(): Promise<OpsMetrics>;
  accounts(): Promise<PersonalAccountRow[]>;
  saveAccount(connectorId: string, credential: Record<string, unknown>): Promise<unknown>;
  verifyAccount(connectorId: string): Promise<PersonalAccountCheck>;
  removeAccount(connectorId: string): Promise<unknown>;
  capabilities(): Promise<MyCapabilities>;
  ai(): Promise<AiSettingsView>;
  saveAi(body: UpdateAiSettingsRequest): Promise<AiSettingsView>;
  setGateway(body: SetAiGatewayRequest): Promise<AiSettingsView>;
  tryAi(): Promise<AiTryResult>;
}

/** 403: the page says who may see it instead of showing an error. */
export const refused = (e: unknown) => (e as { status?: number }).status === 403;

export function PageHead(p: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <header className="wb-head row g10">
      <div className="col grow" style={{ minWidth: 0 }}>
        <h1>{p.title}</h1>
        <div className="f12 t3" style={{ marginTop: 2 }}>
          {p.sub}
        </div>
      </div>
      {p.children}
    </header>
  );
}

/** whether a menu hanging under its button is cut off below, and there is room for it above */
function cutBelow(menu: HTMLElement) {
  const m = menu.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let e = menu.parentElement; e; e = e.parentElement) {
    if (getComputedStyle(e).overflowY === 'visible') continue;
    const r = e.getBoundingClientRect();
    top = Math.max(top, r.top);
    bottom = Math.min(bottom, r.bottom);
  }
  const anchor = menu.parentElement!.getBoundingClientRect();
  return m.bottom > bottom && anchor.top - m.height - 6 >= top;
}

/** A select of the design (cc-select) with its menu. */
export function Pick<K extends string>(p: {
  value: K;
  options: readonly (readonly [K, ReactNode])[];
  /** shown before the chosen option */
  prefix?: string;
  disabled?: boolean;
  label?: string;
  className?: string;
  style?: CSSProperties;
  onChange: (v: K) => void;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setUp(open && !!menu.current && cutBelow(menu.current)), [open]);
  const shown = p.options.find(([k]) => k === p.value)?.[1] ?? p.value;
  return (
    <span style={{ position: 'relative', ...p.style }}>
      <button
        type="button"
        className={`cc-select ${p.className ?? 'cc-select-sm'}`}
        style={{ width: '100%' }}
        aria-expanded={open}
        aria-label={p.label}
        disabled={p.disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="cc-sel-val">
          {p.prefix}
          {shown}
        </span>
        <span className="cc-sel-sp" />
        <span className="cc-sel-caret">
          <ChevronDownIcon width={13} height={13} />
        </span>
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div
            ref={menu}
            className={`cc-menu ik-pop${up ? ' is-up' : ''}`}
            style={{ right: 0, minWidth: '100%' }}
          >
            {p.options.map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`cc-menu-item${k === p.value ? ' is-selected' : ''}`}
                onClick={() => {
                  setOpen(false);
                  if (k !== p.value) p.onChange(k);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      ) : null}
    </span>
  );
}

/** Text entered in a small dialog (a name), or a confirmation when there is no field. */
export function SmallDialog(p: {
  title: string;
  body?: ReactNode;
  action: string;
  cancel: string;
  danger?: boolean;
  busy?: boolean;
  disabled?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit?: () => void;
}) {
  return (
    <>
      <div className="cc-scrim" onClick={p.onClose} />
      <div className="cc-dialog wb-dlg" role="dialog" aria-modal="true" style={{ width: 460 }}>
        <span className="f18 w7">{p.title}</span>
        {p.body}
        {p.error ? <div className="wb-err">{p.error}</div> : null}
        <div className="row g10 wb-dlg-ft">
          <span className="grow" />
          {p.onSubmit ? (
            <button type="button" className="cc-btn cc-btn-md cc-btn-sec" onClick={p.onClose}>
              {p.cancel}
            </button>
          ) : null}
          <button
            type="button"
            className={`cc-btn cc-btn-md ${p.danger ? 'cc-btn-danger-solid' : 'cc-btn-pri'}`}
            disabled={p.busy || p.disabled}
            onClick={p.onSubmit ?? p.onClose}
          >
            {p.action}
          </button>
        </div>
      </div>
    </>
  );
}

/** The address a connector points at, from its settings. */
export const addressOf = (config: unknown) =>
  Object.values((config ?? {}) as Record<string, unknown>).find(
    (v): v is string => typeof v === 'string' && /^https?:\/\//.test(v),
  );
