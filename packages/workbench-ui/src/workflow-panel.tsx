// The side panel of the flow template editor (01 §12.6): the selected step's settings. Only what
// the engine runs is offered (06 §5.1a); the rest of a step's config is kept as it is.
import { useState, type ReactNode } from 'react';
import {
  AI_STEP_TOOLS,
  VERIFY_CHECKS,
  WORKFLOW_PHASES,
  isCodeReview,
  isProdRelease,
  isTestRelease,
  pluginStepKey,
  type ProjectSkillView,
  type SkillMount,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowPluginStep,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  ChevronDownIcon,
  ClockIcon,
  LockIcon,
  ScrollArea,
  Seg,
  useT,
} from '@cloudcraft/ui-kit';
import { PluginFields, fieldArguments, type FieldValues } from './plugin-fields.tsx';
import { KindIcon, PHASE_DOT, handsInPage } from './workflow-node.tsx';
import { chainOrder, gateNode, patchNode, setGateFail } from './workflow-graph.ts';

/** what a step's texts may name; filled in with the ticket's own when the step runs */
const STEP_VARS = '{{ticket}} {{title}} {{project}}';

/** what the system does at 「写验收测试」 whatever its instructions say (06 §16.12) */
const ACCEPTANCE_FIXED = ['apart', 'files', 'proof', 'once', 'cannot'] as const;

export interface Choice {
  key: string | null;
  label: ReactNode;
}

/** A select over a short list (cc-select + cc-menu). */
export function Pick(p: {
  value: string | null;
  choices: Choice[];
  onChange: (k: string | null) => void;
  disabled?: boolean;
  className?: string;
  /** a long list scrolls inside its menu past this height */
  menuMax?: number;
}) {
  const [open, setOpen] = useState(false);
  const cur = p.choices.find((c) => c.key === p.value) ?? p.choices[0];
  return (
    <div className="wf-sel">
      <button
        type="button"
        className={`cc-select cc-select-sm ${p.className ?? ''}${open ? ' is-open' : ''}`}
        style={p.className ? undefined : { width: '100%' }}
        aria-expanded={open}
        disabled={p.disabled}
        onClick={() => setOpen(!open)}
      >
        <span className="cc-sel-val row g6">{cur?.label}</span>
        <span className="cc-sel-sp" />
        <span className="cc-sel-caret">
          <ChevronDownIcon width={11} height={11} />
        </span>
      </button>
      {open ? (
        <>
          <div className="ik-popscrim" onClick={() => setOpen(false)} />
          <div
            className="cc-menu ik-pop"
            role="listbox"
            style={{
              left: 0,
              minWidth: '100%',
              ...(p.menuMax ? { maxHeight: p.menuMax, overflowY: 'auto' } : {}),
            }}
          >
            {p.choices.map((c) => (
              <button
                key={c.key ?? ''}
                type="button"
                role="option"
                aria-selected={c.key === p.value}
                className={`cc-menu-item${c.key === p.value ? ' is-selected' : ''}`}
                onClick={() => {
                  p.onChange(c.key);
                  setOpen(false);
                }}
              >
                <span className="cc-mi-ck">
                  {c.key === p.value ? <CheckIcon width={11} height={11} /> : null}
                </span>
                <span className="grow ell row g6">{c.label}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Switch(p: { on: boolean; onChange: (on: boolean) => void; disabled: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={p.on}
      disabled={p.disabled}
      className={`cc-switch${p.on ? ' on' : ''}`}
      onClick={() => p.onChange(!p.on)}
    />
  );
}

function SwitchRow(p: {
  title: string;
  sub: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}) {
  return (
    <div className="row g10 wf-well">
      <div className="col grow" style={{ minWidth: 0 }}>
        <span className="f13 w6">{p.title}</span>
        <span className="f11 t3">{p.sub}</span>
      </div>
      <Switch on={p.on} onChange={p.onChange} disabled={p.disabled} />
    </div>
  );
}

function Field(p: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="cc-field">
      <div className="cc-field-hd">
        <span>{p.title}</span>
        {p.hint ? <span className="cc-field-hint">{p.hint}</span> : null}
      </div>
      {p.children}
    </div>
  );
}

/** Toggle tags (tools, checks). */
function Toggles(p: {
  all: readonly string[];
  on: readonly string[];
  label: (k: string) => string;
  tone: (k: string) => string;
  editable: boolean;
  onChange: (xs: string[]) => void;
}) {
  return (
    <div className="row g6 wf-tools" style={{ flexWrap: 'wrap' }}>
      {p.all.map((k) => {
        const on = p.on.includes(k);
        return (
          <button
            key={k}
            type="button"
            aria-pressed={on}
            disabled={!p.editable}
            className={`cc-tag ${on ? p.tone(k) : 'cc-tag-n'}`}
            onClick={() =>
              p.onChange(
                on ? p.on.filter((x) => x !== k) : p.all.filter((x) => x === k || p.on.includes(x)),
              )
            }
          >
            {p.label(k)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The Skills a step mounts (06 §5.9 P3): ticked rows, each adding to the outer ones or replacing the
 * one with its name. A row unticked here stays in the list until another step is picked, so it can be
 * ticked again; 「+ 选 Skill」 mounts one more.
 */
function StepSkills(p: {
  mounts: SkillMount[];
  /** the project's Skills; null while loading */
  pool: ProjectSkillView[] | null;
  editable: boolean;
  onChange: (xs: SkillMount[]) => void;
}) {
  const t = useT();
  const [off, setOff] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const byId = new Map((p.pool ?? []).map((s) => [s.id, s]));
  const listed = new Set([...p.mounts.map((m) => m.skill_id), ...off]);
  const rest = (p.pool ?? []).filter((s) => !listed.has(s.id));
  const mount = (id: string) => {
    setOff(off.filter((x) => x !== id));
    p.onChange([...p.mounts, { skill_id: id, mode: 'merge' }]);
  };
  const row = (id: string, m: SkillMount | null) => {
    const s = byId.get(id);
    return (
      <div key={id} className={`row g8 f12 wf-skill${m ? '' : ' t3'}`}>
        <button
          type="button"
          role="checkbox"
          aria-checked={!!m}
          disabled={!p.editable}
          className={`cc-checkbox${m ? ' is-checked' : ''}${p.editable ? '' : ' is-disabled'}`}
          onClick={() => {
            if (!m) return mount(id);
            setOff([...off, id]);
            p.onChange(p.mounts.filter((x) => x.skill_id !== id));
          }}
        >
          {m ? <CheckIcon width={11} height={11} /> : null}
        </button>
        <span className={`grow ell${m ? ' w6' : ''}`}>
          {s ? `${s.name} v${s.version.version_no}` : t('wfe.p.skills_gone')}
        </span>
        {m ? (
          <button
            type="button"
            disabled={!p.editable}
            className={`cc-tag ${m.mode === 'override' ? 'cc-tag-p' : 'cc-tag-n'}`}
            title={t('wfe.p.skills_mode_tip')}
            onClick={() =>
              p.onChange(
                p.mounts.map((x) =>
                  x.skill_id === id
                    ? { ...x, mode: x.mode === 'override' ? 'merge' : 'override' }
                    : x,
                ),
              )
            }
          >
            {t(`wfe.p.skills_${m.mode}`)}
          </button>
        ) : null}
        <span className="f11 t3 mono">
          {!m ? t('wfe.p.skills_off') : s ? `${s.version.token_estimate}t` : ''}
        </span>
      </div>
    );
  };
  const rows = [
    ...p.mounts.map((m) => row(m.skill_id, m)),
    ...off.filter((id) => byId.has(id)).map((id) => row(id, null)),
  ];
  return (
    <div className="cc-field">
      <div className="cc-field-hd">
        <span>{t('wfe.p.skills')}</span>
        {p.editable && rest.length ? (
          <span className="wf-sel">
            <button type="button" className="ob-lnk f12 w6" onClick={() => setOpen(!open)}>
              {t('wfe.p.skills_add')}
            </button>
            {open ? (
              <>
                <div className="ik-popscrim" onClick={() => setOpen(false)} />
                <div className="cc-menu ik-pop wf-pop" role="menu">
                  {rest.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      role="menuitem"
                      className="cc-menu-item"
                      onClick={() => {
                        mount(s.id);
                        setOpen(false);
                      }}
                    >
                      <span className="grow ell">{`${s.name} v${s.version.version_no}`}</span>
                      <span className="f11 t3 mono">{`${s.version.token_estimate}t`}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
          </span>
        ) : null}
      </div>
      <div className="col g4 wf-skills">
        {rows.length ? rows : <span className="f12 t3">{t('wfe.p.skills_empty')}</span>}
      </div>
      <div className="f11 t3" style={{ lineHeight: 1.5 }}>
        {t('wfe.p.skills_hint')}
      </div>
    </div>
  );
}

export function NodePanel(p: {
  graph: WorkflowGraph;
  node: WorkflowNode | null;
  editable: boolean;
  /** the version in use; rounds already running keep it */
  versionNo: number;
  /** the project's Skills a step may mount; null while loading */
  skills: ProjectSkillView[] | null;
  /** steps enabled plugins offer */
  pluginSteps: WorkflowPluginStep[];
  onChange: (g: WorkflowGraph) => void;
}) {
  const t = useT();
  const { graph: g, node: n, editable } = p;
  const chain = chainOrder(g);
  const idx = (k: string) => chain.findIndex((x) => x.key === k) + 1;
  const patch = (x: Partial<WorkflowNode>) => n && p.onChange(patchNode(g, n.key, x));
  const conf = (x: Record<string, unknown>) => n && patch({ config: { ...n.config, ...x } });
  const routing = (k: 'on_review_reject' | 'on_retest_fail', v: string | null) =>
    p.onChange({ ...g, retry_routing: { ...g.retry_routing, [k]: v } });

  const review = chain.findIndex(isCodeReview);
  const exec = chain.slice(0, review < 0 ? chain.length : review);
  // the acceptance tests are written once: nothing goes back to that step
  const again = exec.filter((x) => x.node_kind !== 'acceptance_test');
  const opt = (x: WorkflowNode): Choice => ({ key: x.key, label: `#${idx(x.key)} · ${x.title}` });
  const none: Choice = { key: null, label: t('wfe.p.back_none') };

  const stepSkills = (x: WorkflowNode) => (
    <StepSkills
      key={x.key}
      mounts={x.skill_bindings.skills}
      pool={p.skills}
      editable={editable}
      onChange={(xs) => patch({ skill_bindings: { ...x.skill_bindings, skills: xs } })}
    />
  );
  const instructions = (x: WorkflowNode, text: string) =>
    patch({ skill_bindings: { ...x.skill_bindings, node_instructions: text } });

  const body = (): ReactNode => {
    if (!n) return null;
    const c = n.config;
    switch (n.node_kind) {
      case 'acceptance_test': {
        const standard = t('workflow.node.acceptance.instructions');
        const text = n.skill_bindings.node_instructions;
        return (
          <>
            <div className="cc-field">
              <div className="cc-field-hd">
                <span>{t('wfe.p.acc.how')}</span>
                {editable && text !== standard ? (
                  <button
                    type="button"
                    className="ob-lnk f12 w6"
                    onClick={() => instructions(n, standard)}
                  >
                    {t('wfe.p.acc.reset')}
                  </button>
                ) : null}
              </div>
              <textarea
                className="cc-textarea f12"
                rows={11}
                maxLength={2000}
                readOnly={!editable}
                value={text}
                placeholder={t('wfe.p.acc.how_ph')}
                style={{ fontSize: 12, lineHeight: 1.55 }}
                onChange={(e) => instructions(n, e.target.value)}
              />
            </div>
            {stepSkills(n)}
            <Field title={t('wfe.p.acc.model')}>
              <input
                className="cc-input f12"
                maxLength={200}
                readOnly={!editable}
                value={String(c.model ?? '')}
                placeholder={t('wfe.p.acc.model_ph')}
                onChange={(e) => {
                  // empty leaves no key, the same as a template that never chose one
                  const config: Record<string, unknown> = { ...c, model: e.target.value };
                  if (!e.target.value.trim()) delete config.model;
                  patch({ config });
                }}
              />
            </Field>
            <Field title={t('wfe.p.acc.fixed')} hint={t('wfe.p.acc.fixed_hint')}>
              <ul className="f12 t2 wf-fixed">
                {ACCEPTANCE_FIXED.map((k) => (
                  <li key={k}>{t(`wfe.p.acc.fixed.${k}`)}</li>
                ))}
              </ul>
            </Field>
          </>
        );
      }
      case 'ai_agent': {
        const tools = (c.allowed_tools as string[] | undefined) ?? [];
        return (
          <>
            {handsInPage(n) ? (
              <SwitchRow
                title={t('wfe.p.page_repro')}
                sub={t('wfe.p.page_repro_sub')}
                on={c.page_repro !== false}
                disabled={!editable}
                onChange={(on) => conf({ page_repro: on })}
              />
            ) : null}
            {stepSkills(n)}
            <Field title={t('wfe.p.instructions')}>
              <textarea
                className="cc-textarea f12"
                rows={3}
                maxLength={2000}
                readOnly={!editable}
                value={n.skill_bindings.node_instructions}
                placeholder={t('wfe.p.instructions_ph')}
                style={{ minHeight: 54, fontSize: 12, lineHeight: 1.55 }}
                onChange={(e) => instructions(n, e.target.value)}
              />
            </Field>
            <Field title={t('wfe.p.tools')} hint={t('wfe.p.tools_hint')}>
              <Toggles
                all={AI_STEP_TOOLS}
                on={tools}
                label={(k) => t(`wfe.tool.${k}`)}
                tone={(k) => (k === 'submit_delivery' ? 'cc-tag-g' : 'cc-tag-b')}
                editable={editable}
                onChange={(xs) => conf({ allowed_tools: xs })}
              />
            </Field>
            <Field title={t('wfe.p.stage')} hint={t('wfe.p.stage_hint')}>
              <Seg
                size="xs"
                items={(['ai_phase', 'isolated_checkpoint'] as const).map((k) => ({
                  key: k,
                  label: t(`wfe.stage.${k}`),
                }))}
                value={n.stage_mode ?? 'ai_phase'}
                onChange={(k) => editable && patch({ stage_mode: k })}
              />
            </Field>
          </>
        );
      }
      case 'deterministic_verify': {
        const isGate = gateNode(g)?.key === n.key;
        return (
          <>
            <Field title={t('wfe.p.checks')} hint={t('wfe.p.checks_hint')}>
              <Toggles
                all={VERIFY_CHECKS}
                on={(c.checks as string[] | undefined) ?? VERIFY_CHECKS}
                label={(k) => t(`wfe.check.${k}`)}
                tone={() => 'cc-tag-b'}
                editable={editable}
                onChange={(xs) => conf({ checks: xs })}
              />
            </Field>
            <Field title={t('wfe.p.gate')}>
              <Seg
                size="xs"
                items={(['hard', 'soft'] as const).map((k) => ({
                  key: k,
                  label: t(`wfe.gate.${k}`),
                }))}
                value={c.gate === 'soft' ? 'soft' : 'hard'}
                onChange={(k) => editable && conf({ gate: k })}
              />
            </Field>
            {isGate && c.gate !== 'soft' ? (
              <Field title={t('wfe.p.back_gate')}>
                <Pick
                  value={g.retry_routing.on_gate_fail}
                  choices={[none, ...exec.filter((x) => x.node_kind === 'ai_agent').map(opt)]}
                  disabled={!editable}
                  onChange={(k) => p.onChange(setGateFail(g, k))}
                />
              </Field>
            ) : null}
          </>
        );
      }
      case 'human_gate':
        return isCodeReview(n) ? (
          <Field title={t('wfe.p.back_review')} hint={t('wfe.p.back_hint')}>
            <Pick
              value={g.retry_routing.on_review_reject}
              choices={[none, ...again.map(opt)]}
              disabled={!editable}
              onChange={(k) => routing('on_review_reject', k)}
            />
          </Field>
        ) : null;
      case 'release_deploy':
        if (isTestRelease(n)) {
          const at = chain.indexOf(n);
          const back = chain.filter(
            (x, i) =>
              (i < review && again.includes(x)) ||
              (i > review && i <= at && x.node_kind !== 'human_gate'),
          );
          return (
            <>
              <SwitchRow
                title={t('wfe.p.retest')}
                sub={t('wfe.p.retest_sub')}
                on={!!c.retest}
                disabled={!editable}
                onChange={(on) => conf({ retest: on })}
              />
              {c.retest ? (
                <SwitchRow
                  title={t('wfe.p.retest_other')}
                  sub={t('wfe.p.retest_other_sub')}
                  on={c.retest_by === 'other_tester'}
                  disabled={!editable}
                  onChange={(on) => {
                    // off leaves no key, the same as a template that never asked for it
                    const config: Record<string, unknown> = { ...c, retest_by: 'other_tester' };
                    if (!on) delete config.retest_by;
                    patch({ config });
                  }}
                />
              ) : null}
              {c.retest ? (
                <Field title={t('wfe.p.back_retest')} hint={t('wfe.p.back_hint')}>
                  <Pick
                    value={g.retry_routing.on_retest_fail}
                    choices={[none, ...back.map(opt)]}
                    disabled={!editable}
                    onChange={(k) => routing('on_retest_fail', k)}
                  />
                </Field>
              ) : null}
            </>
          );
        }
        return isProdRelease(n) ? (
          <SwitchRow
            title={t('wfe.p.merge_main')}
            sub={t('wfe.p.merge_main_sub')}
            on={!!c.merge_main}
            disabled={!editable}
            onChange={(on) => conf({ merge_main: on })}
          />
        ) : null;
      case 'plugin_step': {
        const s = p.pluginSteps.find(
          (x) => pluginStepKey(x.plugin_id, x.step_id) === pluginStepKey(c.plugin_id, c.step_id),
        );
        return s ? (
          <Field title={s.plugin_name} hint={s.description || undefined}>
            <div className="f13">{s.title}</div>
            {s.fields.length ? (
              <>
                <div className="f12 t3" style={{ marginTop: 6 }}>
                  {t('wfe.p.plugin_args_hint', { vars: STEP_VARS })}
                </div>
                <PluginFields
                  fields={s.fields}
                  values={(c.arguments as FieldValues | undefined) ?? {}}
                  disabled={!editable}
                  onChange={(v) => conf({ arguments: fieldArguments(s.fields, v) })}
                />
              </>
            ) : null}
          </Field>
        ) : (
          <div className="f12 t3">{t('wfe.p.plugin_none')}</div>
        );
      }
      default:
        return null;
    }
  };

  return (
    <aside className="glass panel col wf-side">
      <ScrollArea className="grow" style={{ minHeight: 0 }}>
        <div className="wf-side-body">
          {!editable ? (
            <div className="row g8 f11 t2 wf-note">
              <LockIcon
                width={13}
                height={13}
                style={{ color: 'var(--text-3)', flex: 'none', marginTop: 2 }}
              />
              <span>{t('wfe.p.readonly')}</span>
            </div>
          ) : null}
          {n ? (
            <>
              <div className="row g10">
                <KindIcon node={n} size={38} radius={11} icon={18} />
                <div className="col grow" style={{ minWidth: 0 }}>
                  <div className="row g4 f16 w7" style={{ minWidth: 0 }}>
                    <span style={{ flex: 'none' }}>#{idx(n.key)} ·</span>
                    <input
                      className="wf-title-input"
                      value={n.title}
                      maxLength={40}
                      readOnly={!editable}
                      onChange={(e) => patch({ title: e.target.value })}
                      onBlur={(e) =>
                        !e.target.value.trim() && patch({ title: t(`wfe.kind.${n.node_kind}`) })
                      }
                    />
                  </div>
                  <span className="f12 t3">{t(`wfe.kind.${n.node_kind}`)}</span>
                </div>
                <Pick
                  className="wf-phase-sel"
                  value={n.phase}
                  disabled={!editable}
                  choices={WORKFLOW_PHASES.map((ph) => ({
                    key: ph,
                    label: (
                      <>
                        <i className="wf-dot" style={{ background: PHASE_DOT[ph] }} />
                        {t(`wfe.phase.${ph}`)}
                      </>
                    ),
                  }))}
                  onChange={(k) => k && patch({ phase: k as WorkflowNode['phase'] })}
                />
              </div>
              {body()}
              <Field title={t('wfe.p.desc')}>
                <label className="cc-input cc-input-sm">
                  <input
                    value={n.description}
                    maxLength={120}
                    readOnly={!editable}
                    onChange={(e) => patch({ description: e.target.value })}
                  />
                </label>
              </Field>
            </>
          ) : (
            <div className="f12 t3">{t('wfe.p.empty')}</div>
          )}
          <span className="grow" />
          <div className="row g8 f11 t2 wf-note">
            <ClockIcon
              width={13}
              height={13}
              style={{ color: 'var(--text-3)', flex: 'none', marginTop: 2 }}
            />
            <span>{t('wfe.p.note', { n: p.versionNo })}</span>
          </div>
        </div>
      </ScrollArea>
    </aside>
  );
}
