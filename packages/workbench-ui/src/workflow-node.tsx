// One step of the flow template as the canvas and the side panel draw it (01 §12.6): kind icon and
// colour, phase dot, and the tags read off its settings.
import type { ComponentType, SVGProps } from 'react';
import {
  BoxIcon,
  FlagIcon,
  GitIcon,
  MergeIcon,
  ReviewIcon,
  RocketIcon,
  ServerIcon,
  ShieldIcon,
  SparkleIcon,
  useT,
} from '@cloudcraft/ui-kit';
import { isProdRelease, isTestRelease, type WorkflowNode } from '@cloudcraft/core-protocol';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

export interface KindLook {
  /** gradient class of the icon box (workflow.css .wf-ic.k-*) */
  cls: string;
  Icon: Icon;
  ink: string;
}

export function kindLook(n: WorkflowNode): KindLook {
  switch (n.node_kind) {
    case 'host_prepare':
      return { cls: 'k-sys', Icon: ServerIcon, ink: 'var(--text-2)' };
    case 'acceptance_test':
      return { cls: 'k-ai', Icon: FlagIcon, ink: 'var(--ink-purple)' };
    case 'ai_agent':
      return { cls: 'k-ai', Icon: SparkleIcon, ink: 'var(--ink-purple)' };
    case 'deterministic_verify':
      return { cls: 'k-ver', Icon: ShieldIcon, ink: 'var(--ink-teal)' };
    case 'human_gate':
      return { cls: 'k-rev', Icon: ReviewIcon, ink: 'var(--ink-orange)' };
    case 'cr_merge':
      return { cls: 'k-test', Icon: MergeIcon, ink: 'var(--ink-blue)' };
    case 'release_deploy':
      return isProdRelease(n)
        ? { cls: 'k-rel', Icon: RocketIcon, ink: 'var(--ink-green)' }
        : { cls: 'k-test', Icon: GitIcon, ink: 'var(--ink-blue)' };
    case 'plugin_step':
      return { cls: 'is-plain', Icon: BoxIcon, ink: 'var(--text-2)' };
  }
}

export const PHASE_DOT = { execution: 'var(--purple)', delivery: 'var(--blue)' } as const;

export function KindIcon(p: { node: WorkflowNode; size: number; radius: number; icon: number }) {
  const look = kindLook(p.node);
  return (
    <span
      className={`wf-ic ${look.cls}`}
      style={{ width: p.size, height: p.size, borderRadius: p.radius }}
    >
      <look.Icon width={p.icon} height={p.icon} />
    </span>
  );
}

/** An AI step that can hand in how the bug shows on a page: it has the browser and changes code. */
export function handsInPage(n: WorkflowNode): boolean {
  const tools = (n.config.allowed_tools as string[] | undefined) ?? [];
  return n.node_kind === 'ai_agent' && tools.includes('browser') && tools.includes('edit_code');
}

/** Tags on the card, read off what the step is set to do. */
export function cardTags(n: WorkflowNode): { tone: 'n' | 'o' | 'r'; key: string }[] {
  const c = n.config;
  const tags: { tone: 'n' | 'o' | 'r'; key: string }[] = [];
  if (n.fanout_mode === 'per_repo') tags.push({ tone: 'n', key: 'wfe.tag.per_repo' });
  if (handsInPage(n) && c.page_repro !== false) tags.push({ tone: 'n', key: 'wfe.tag.repro' });
  if (n.run_when) tags.push({ tone: 'n', key: 'wfe.tag.conditional' });
  if (n.node_kind === 'deterministic_verify' && c.gate === 'soft')
    tags.push({ tone: 'o', key: 'wfe.tag.soft' });
  if (n.node_kind === 'human_gate' && c.line_by_line)
    tags.push({ tone: 'o', key: 'wfe.tag.line_by_line' });
  if (isTestRelease(n) && c.retest)
    tags.push({
      tone: 'o',
      key: c.retest_by === 'other_tester' ? 'wfe.tag.retest_other' : 'wfe.tag.retest',
    });
  if (isProdRelease(n)) tags.push({ tone: 'r', key: 'wfe.tag.human' });
  return tags;
}

/** The card body: kind, phase and number; title and description; tags. */
export function NodeCard(p: { node: WorkflowNode; idx: number }) {
  const t = useT();
  const n = p.node;
  const look = kindLook(n);
  return (
    <>
      <div className="row g8">
        <KindIcon node={n} size={28} radius={8} icon={14} />
        <span className="f11 w7" style={{ color: look.ink }}>
          {t(`wfe.kind.${n.node_kind}`)}
        </span>
        <span className="grow" />
        <span className="row g4 f11 t3">
          <i className="wf-dot" style={{ background: PHASE_DOT[n.phase] }} />
          {t(`wfe.phase.${n.phase}`)}
        </span>
        <span className="f11 w7 t3 mono" style={{ marginLeft: 4 }}>
          #{p.idx}
        </span>
      </div>
      <div className="col" style={{ gap: 2, minWidth: 0 }}>
        <span className="f15 w7 ell">{n.title}</span>
        <span className="f12 t3 ell">{n.description}</span>
      </div>
      <div className="row g4" style={{ overflow: 'hidden' }}>
        {n.skill_bindings.skills.length ? (
          <span className="cc-tag cc-tag-p">
            {n.skill_bindings.skills.length === 1
              ? t('wfe.tag.skill')
              : t('wfe.tag.skills', { n: n.skill_bindings.skills.length })}
          </span>
        ) : null}
        {cardTags(n).map((g) => (
          <span key={g.key} className={`cc-tag cc-tag-${g.tone}`}>
            {t(g.key)}
          </span>
        ))}
      </div>
    </>
  );
}
