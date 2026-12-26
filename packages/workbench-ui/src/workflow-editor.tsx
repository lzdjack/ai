// 设置 → 项目 → 流程模板 (01 §12.6, 06 §5.1a; design PC-设置-项目-流程模板). A free canvas of the
// project's steps: drag cards, ＋ on a link inserts a step, the side panel edits the selected one.
// Edits go to the draft as they are made; publishing makes a new version that the next round uses.
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  MiniMap,
  NodeToolbar,
  Position,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  getBezierPath,
  useReactFlow,
  useViewport,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import {
  WORKFLOW_NODE_SIZE,
  WORKFLOW_PRESETS,
  pluginStepKey,
  validateWorkflow,
  type ProjectSkillView,
  type WorkflowGraph,
  type WorkflowIssue,
  type WorkflowNode,
  type WorkflowPluginStep,
  type WorkflowPreset,
  type WorkflowTemplateView,
  type WorkflowVersionView,
} from '@cloudcraft/core-protocol';
import {
  BoxIcon,
  CheckIcon,
  ChevronLeftIcon,
  CloseIcon,
  CopyIcon,
  ExpandIcon,
  FlagIcon,
  HistoryIcon,
  LayersIcon,
  LockIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  ReviewIcon,
  ShieldIcon,
  SparkleIcon,
  useT,
} from '@cloudcraft/ui-kit';
import type { SettingsCalls } from './release-config.tsx';
import { errText } from './onboarding-parts.tsx';
import { ago } from './intake-parts.tsx';
import { NodeCard } from './workflow-node.tsx';
import { NodePanel } from './workflow-panel.tsx';
import {
  canInsertAcceptance,
  backEdges,
  chainOrder,
  changeCount,
  copyNode,
  insertNode,
  layout,
  removeNode,
  type InsertKind,
} from './workflow-graph.ts';

const { width: NW, height: NH } = WORKFLOW_NODE_SIZE;
const pluginKeys = (xs: WorkflowPluginStep[] = []): ReadonlySet<string> =>
  new Set(xs.map((x) => pluginStepKey(x.plugin_id, x.step_id)));

interface CanvasCtx {
  editable: boolean;
  hoverEdge: string | null;
  openEdge: string | null;
  setOpenEdge: (id: string | null) => void;
  /** 「写验收测试」 may be put in front of this step */
  canAcceptance: (to: string) => boolean;
  insert: (from: string, to: string, kind: InsertKind, step?: WorkflowPluginStep) => void;
  /** steps enabled plugins offer (06 §12.2) */
  pluginSteps: WorkflowPluginStep[];
  copy: (key: string) => void;
  remove: (key: string) => void;
  canRemove: boolean;
}
const Ctx = createContext<CanvasCtx | null>(null);
const useCanvas = () => useContext(Ctx)!;

type StepData = {
  node: WorkflowNode;
  idx: number;
  on: boolean;
  issue: boolean;
  /** handle ids links attach to; the others stay hidden */
  handles: string[];
};
type StepNode = Node<StepData, 'step'>;
type LinkData = { from: string; to: string; fromIdx: number; toIdx: number };
type BackData = { label: string | null };

// Handle ids: s-*/t-* for the chain (source / target, by side), bs-*/bt-* for the back edges, set
// off the middle so they do not sit on the chain's.
const HANDLES: { id: string; type: 'source' | 'target'; pos: Position; at?: string }[] = [
  { id: 's-r', type: 'source', pos: Position.Right },
  { id: 's-l', type: 'source', pos: Position.Left },
  { id: 's-t', type: 'source', pos: Position.Top },
  { id: 's-b', type: 'source', pos: Position.Bottom },
  { id: 't-l', type: 'target', pos: Position.Left },
  { id: 't-r', type: 'target', pos: Position.Right },
  { id: 't-t', type: 'target', pos: Position.Top },
  { id: 't-b', type: 'target', pos: Position.Bottom },
  { id: 'bs-t', type: 'source', pos: Position.Top, at: '24%' },
  { id: 'bs-b', type: 'source', pos: Position.Bottom, at: '24%' },
  { id: 'bt-t', type: 'target', pos: Position.Top, at: '80%' },
  { id: 'bt-b', type: 'target', pos: Position.Bottom, at: '76%' },
];

/** Which sides a link leaves and enters by, from where the two cards sit. */
function sides(a: { x: number; y: number }, b: { x: number; y: number }, back: boolean) {
  const dy = b.y - a.y;
  const near = Math.abs(dy) <= NH * 0.6;
  if (back) {
    if (near) return ['bs-t', 'bt-t'] as const;
    return dy < 0 ? (['bs-t', 'bt-b'] as const) : (['bs-b', 'bt-t'] as const);
  }
  if (near) return b.x >= a.x ? (['s-r', 't-l'] as const) : (['s-l', 't-r'] as const);
  return dy > 0 ? (['s-b', 't-t'] as const) : (['s-t', 't-b'] as const);
}

function StepCard(p: NodeProps<StepNode>) {
  const t = useT();
  const c = useCanvas();
  const d = p.data;
  return (
    <div className={`wf-node${d.on ? ' on' : ''}${d.issue ? ' has-issue' : ''}`}>
      <NodeToolbar isVisible={d.on && c.editable} position={Position.Top} align="start" offset={8}>
        <div className="wf-tb nodrag">
          {d.node.node_kind === 'acceptance_test' ? null : (
            <button type="button" title={t('wfe.tb.copy')} onClick={() => c.copy(d.node.key)}>
              <CopyIcon width={14} height={14} />
            </button>
          )}
          <button
            type="button"
            className="is-danger"
            title={t('wfe.tb.delete')}
            disabled={!c.canRemove}
            onClick={() => c.remove(d.node.key)}
          >
            <CloseIcon width={14} height={14} />
          </button>
        </div>
      </NodeToolbar>
      <NodeCard node={d.node} idx={d.idx} />
      {HANDLES.map((h) => (
        <Handle
          key={h.id}
          id={h.id}
          type={h.type}
          position={h.pos}
          isConnectable={false}
          className={d.handles.includes(h.id) ? undefined : 'is-idle'}
          style={h.at ? { left: h.at } : undefined}
        />
      ))}
    </div>
  );
}

const INSERTS: { kind: InsertKind; cls: string; Icon: typeof SparkleIcon; key: string }[] = [
  { kind: 'acceptance_test', cls: 'k-ai', Icon: FlagIcon, key: 'acceptance' },
  { kind: 'ai_agent', cls: 'k-ai', Icon: SparkleIcon, key: 'ai' },
  { kind: 'deterministic_verify', cls: 'k-ver', Icon: ShieldIcon, key: 'verify' },
  { kind: 'human_gate', cls: 'k-rev', Icon: ReviewIcon, key: 'gate' },
];

function LinkEdge(p: EdgeProps<Edge<LinkData, 'link'>>) {
  const t = useT();
  const c = useCanvas();
  const [path, lx, ly] = getBezierPath(p);
  const d = p.data!;
  const open = c.openEdge === p.id;
  return (
    <>
      <BaseEdge path={path} markerEnd={p.markerEnd} interactionWidth={24} />
      {c.editable ? (
        <EdgeLabelRenderer>
          <button
            type="button"
            title={t('wfe.insert.open')}
            className={`wf-plus nodrag nopan${open ? ' open' : c.hoverEdge === p.id ? ' is-shown' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
            onClick={() => c.setOpenEdge(open ? null : p.id)}
          >
            <PlusIcon width={13} height={13} />
          </button>
          {open ? (
            <div
              className="wf-add nodrag nopan nowheel"
              style={{ transform: `translate(-50%, 0) translate(${lx}px, ${ly + 22}px)` }}
            >
              <div className="f11 w6 t3" style={{ padding: '4px 8px 6px' }}>
                {t('wfe.insert.title', { a: d.fromIdx, b: d.toIdx })}
              </div>
              {INSERTS.map((x) => (
                <button
                  key={x.kind}
                  type="button"
                  className="wf-add-item"
                  disabled={x.kind === 'acceptance_test' && !c.canAcceptance(d.to)}
                  onClick={() => c.insert(d.from, d.to, x.kind)}
                >
                  <span
                    className={`wf-ic ${x.cls}`}
                    style={{ width: 26, height: 26, borderRadius: 8 }}
                  >
                    <x.Icon width={13} height={13} />
                  </span>
                  <span className="col" style={{ minWidth: 0 }}>
                    <span className="f13 w6">{t(`wfe.insert.${x.key}`)}</span>
                    <span className="f11 t3 ell">{t(`wfe.insert.${x.key}_desc`)}</span>
                  </span>
                </button>
              ))}
              {c.pluginSteps.length ? (
                c.pluginSteps.map((s) => (
                  <button
                    key={pluginStepKey(s.plugin_id, s.step_id)}
                    type="button"
                    className="wf-add-item"
                    onClick={() => c.insert(d.from, d.to, 'plugin_step', s)}
                  >
                    <span
                      className="wf-ic is-plain"
                      style={{ width: 26, height: 26, borderRadius: 8 }}
                    >
                      <BoxIcon width={14} height={14} />
                    </span>
                    <span className="col" style={{ minWidth: 0 }}>
                      <span className="f13 w6 ell">{s.title}</span>
                      <span className="f11 t3 ell">
                        {s.description ? `${s.plugin_name} · ${s.description}` : s.plugin_name}
                      </span>
                    </span>
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  className="wf-add-item"
                  disabled
                  title={t('wfe.insert.plugin_none')}
                >
                  <span
                    className="wf-ic is-plain"
                    style={{ width: 26, height: 26, borderRadius: 8 }}
                  >
                    <BoxIcon width={14} height={14} />
                  </span>
                  <span className="col" style={{ minWidth: 0 }}>
                    <span className="f13 w6">{t('wfe.insert.plugin')}</span>
                    <span className="f11 t3 ell">{t('wfe.insert.plugin_none')}</span>
                  </span>
                </button>
              )}
            </div>
          ) : null}
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

/** Top to top (steps on one row): a bezier between equal heights is flat, so arch it over the cards. */
function archPath(p: EdgeProps) {
  const lift = Math.min(120, Math.max(48, Math.abs(p.targetX - p.sourceX) * 0.35));
  const top = Math.min(p.sourceY, p.targetY) - lift;
  const path = `M${p.sourceX},${p.sourceY} C${p.sourceX},${top} ${p.targetX},${top} ${p.targetX},${p.targetY}`;
  return [path, (p.sourceX + p.targetX) / 2, (p.sourceY + p.targetY) / 8 + (top * 3) / 4] as const;
}

function BackEdge(p: EdgeProps<Edge<BackData, 'back'>>) {
  const [path, lx, ly] =
    p.sourcePosition === Position.Top && p.targetPosition === Position.Top
      ? archPath(p)
      : getBezierPath({ ...p, curvature: 0.5 });
  return (
    <>
      <BaseEdge path={path} markerEnd={p.markerEnd} />
      {p.data?.label ? (
        <EdgeLabelRenderer>
          <span
            className="cc-tag cc-tag-o wf-back-label"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
          >
            {p.data.label}
          </span>
        </EdgeLabelRenderer>
      ) : null}
    </>
  );
}

const nodeTypes = { step: StepCard };
const edgeTypes = { link: LinkEdge, back: BackEdge };
const arrow = (color: string) => ({ type: MarkerType.ArrowClosed, color, width: 14, height: 14 });

/** Nodes and edges for react flow, from the graph shown. */
function buildFlow(
  g: WorkflowGraph,
  sel: string | null,
  issues: WorkflowIssue[],
  t: ReturnType<typeof useT>,
) {
  const order = chainOrder(g);
  const idx = new Map(order.map((n, i) => [n.key, i + 1]));
  const pos = new Map(g.nodes.map((n) => [n.key, n.position]));
  const used = new Map<string, string[]>(g.nodes.map((n) => [n.key, []]));
  const edges: Edge[] = [];
  for (const e of g.edges.filter((x) => x.kind === 'next')) {
    const a = pos.get(e.from);
    const b = pos.get(e.to);
    if (!a || !b) continue;
    const [sh, th] = sides(a, b, false);
    used.get(e.from)!.push(sh);
    used.get(e.to)!.push(th);
    const on = e.from === sel;
    edges.push({
      id: `n:${e.from}>${e.to}`,
      type: 'link',
      source: e.from,
      target: e.to,
      sourceHandle: sh,
      targetHandle: th,
      className: on ? 'is-on' : undefined,
      markerEnd: arrow(on ? 'var(--focus-ring)' : 'var(--edge)'),
      data: { from: e.from, to: e.to, fromIdx: idx.get(e.from) ?? 0, toIdx: idx.get(e.to) ?? 0 },
    });
  }
  // one label per target, on the link from the furthest step
  const backs = backEdges(g);
  const labelled = new Map<string, string>();
  for (const e of backs) {
    const cur = labelled.get(e.to);
    if (!cur || (idx.get(e.from) ?? 0) > (idx.get(cur) ?? 0)) labelled.set(e.to, e.from);
  }
  for (const e of backs) {
    const [sh, th] = sides(pos.get(e.from)!, pos.get(e.to)!, true);
    used.get(e.from)!.push(sh);
    used.get(e.to)!.push(th);
    edges.push({
      id: `b:${e.from}>${e.to}`,
      type: 'back',
      source: e.from,
      target: e.to,
      sourceHandle: sh,
      targetHandle: th,
      className: 'is-back',
      markerEnd: arrow('var(--orange)'),
      selectable: false,
      data: {
        label: labelled.get(e.to) === e.from ? t('wfe.back_to', { n: idx.get(e.to) ?? 0 }) : null,
      },
    });
  }
  const bad = new Set(issues.map((i) => i.node_key).filter(Boolean));
  const nodes: StepNode[] = g.nodes.map((n) => ({
    id: n.key,
    type: 'step',
    position: n.position,
    width: NW,
    height: NH,
    data: {
      node: n,
      idx: idx.get(n.key) ?? 0,
      on: n.key === sel,
      issue: bad.has(n.key),
      handles: used.get(n.key)!,
    },
  }));
  return { nodes, edges, idx };
}

function Controls(p: { locked: boolean; onLock: () => void; editable: boolean }) {
  const t = useT();
  const rf = useReactFlow();
  const { zoom } = useViewport();
  return (
    <>
      <div className="wf-ctl">
        <button type="button" title={t('wfe.ctl.zoom_in')} onClick={() => rf.zoomIn()}>
          <PlusIcon width={14} height={14} />
        </button>
        <button type="button" title={t('wfe.ctl.zoom_out')} onClick={() => rf.zoomOut()}>
          <MinusIcon width={14} height={14} />
        </button>
        <button type="button" title={t('wfe.ctl.fit')} onClick={() => void rf.fitView(FIT)}>
          <ExpandIcon width={13} height={13} />
        </button>
        {p.editable ? (
          <button
            type="button"
            className={p.locked ? 'on' : undefined}
            title={t(p.locked ? 'wfe.ctl.unlock' : 'wfe.ctl.lock')}
            aria-pressed={p.locked}
            onClick={p.onLock}
          >
            <LockIcon width={13} height={13} />
          </button>
        ) : null}
      </div>
      <span className="f11 t3 mono wf-zoom">{Math.round(zoom * 100)}%</span>
    </>
  );
}

/** A header button with a popover under it. */
function HeadPop(p: {
  icon: ReactNode;
  label: string;
  open: boolean;
  onOpen: (o: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="wf-sel">
      <button
        type="button"
        className="cc-btn cc-btn-sm cc-btn-glass"
        aria-expanded={p.open}
        disabled={p.disabled}
        onClick={() => p.onOpen(!p.open)}
      >
        {p.icon}
        {p.label}
      </button>
      {p.open ? (
        <>
          <div className="ik-popscrim" onClick={() => p.onOpen(false)} />
          <div className="cc-menu ik-pop wf-pop">{p.children}</div>
        </>
      ) : null}
    </div>
  );
}

/** Room at the top for the legend and the selected node's tools, which float over the canvas. */
const FIT = {
  padding: { top: '92px', right: '64px', bottom: '24px', left: '64px' },
  maxZoom: 1,
} as const;

export interface WorkflowEditorProps {
  calls: SettingsCalls;
  projectId: string;
  projectName: string;
  onBack: () => void;
}

export function WorkflowEditor(p: WorkflowEditorProps) {
  return (
    <ReactFlowProvider>
      <Editor {...p} />
    </ReactFlowProvider>
  );
}

function Editor(p: WorkflowEditorProps) {
  const t = useT();
  const rf = useReactFlow();
  const [view, setView] = useState<WorkflowTemplateView | null>(null);
  const [graph, setGraph] = useState<WorkflowGraph | null>(null);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [openEdge, setOpenEdge] = useState<string | null>(null);
  const [hoverEdge, setHoverEdge] = useState<string | null>(null);
  const [menu, setMenu] = useState<'preset' | 'history' | null>(null);
  const [versions, setVersions] = useState<WorkflowVersionView[] | null>(null);
  const [viewing, setViewing] = useState<{ no: number; graph: WorkflowGraph } | null>(null);
  const [skills, setSkills] = useState<ProjectSkillView[] | null>(null);

  // saves run one after another, each with the rev the last one returned
  const rev = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef<WorkflowGraph | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const adopt = useCallback((v: WorkflowTemplateView, withGraph: boolean) => {
    rev.current = v.rev;
    setView(v);
    if (withGraph) {
      const g = v.draft ?? v.graph;
      setGraph(g);
      setDirty(false);
      setSel((s) =>
        s && g.nodes.some((n) => n.key === s)
          ? s
          : (g.nodes.find((n) => n.node_kind === 'ai_agent')?.key ?? null),
      );
    }
  }, []);

  const load = useCallback(
    () =>
      p.calls.workflow(p.projectId).then(
        (v) => adopt(v, true),
        (e: unknown) => setError(errText(e)),
      ),
    [p.calls, p.projectId, adopt],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // what a step may mount; without it the panel still shows the mounts, by id only
  useEffect(() => {
    p.calls.projectSkills(p.projectId).then(
      (l) => setSkills(l.items),
      () => setSkills([]),
    );
  }, [p.calls, p.projectId]);
  // the next version number comes after the newest one, not after the one in use (切回 an older one)
  const currentId = view?.current.id;
  useEffect(() => {
    if (currentId)
      p.calls.workflowVersions(p.projectId).then(
        (l) => setVersions(l.items),
        () => setVersions(null),
      );
  }, [currentId, p.calls, p.projectId]);

  const run = useCallback(
    (fn: (rev: number) => Promise<WorkflowTemplateView>, withGraph: boolean) => {
      const job = queue.current.then(() =>
        fn(rev.current).then(
          (v) => {
            adopt(v, withGraph);
            return true;
          },
          (e: unknown) => {
            setError(errText(e));
            // someone else changed it, or it was refused: show what is stored
            void load();
            return false;
          },
        ),
      );
      queue.current = job;
      return job;
    },
    [adopt, load],
  );

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const g = pending.current;
    pending.current = null;
    if (!g) return queue.current;
    return run((r) => p.calls.saveWorkflowDraft(p.projectId, g, r), false);
  }, [run, p.calls, p.projectId]);

  useEffect(() => () => void flush(), [flush]);

  const edit = useCallback(
    (g: WorkflowGraph) => {
      setGraph(g);
      setDirty(true);
      setError(null);
      pending.current = g;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 400);
    },
    [flush],
  );

  const editable = !!view?.can_edit && !viewing;
  const shown = viewing?.graph ?? graph;
  const issues = useMemo(
    () =>
      graph && !viewing ? validateWorkflow(graph, { plugins: pluginKeys(view?.plugin_steps) }) : [],
    [graph, viewing, view?.plugin_steps],
  );

  const flow = useMemo(
    () => (shown ? buildFlow(shown, viewing ? null : sel, issues, t) : null),
    [shown, sel, issues, viewing, t],
  );
  const [nodes, setNodes] = useState<StepNode[]>([]);
  useEffect(() => {
    if (flow) setNodes(flow.nodes);
  }, [flow]);
  const onNodesChange = useCallback(
    (ch: NodeChange<StepNode>[]) => setNodes((ns) => applyNodeChanges(ch, ns)),
    [],
  );

  // fit the view when another graph comes in (load, preset, a version), not on each edit
  const fitted = useRef<unknown>(null);
  useEffect(() => {
    const key = viewing ?? view?.current.id;
    if (!flow || fitted.current === key) return;
    fitted.current = key;
    requestAnimationFrame(() => void rf.fitView(FIT));
  }, [flow, view, viewing, rf]);

  const ctx = useMemo<CanvasCtx>(
    () => ({
      editable,
      hoverEdge,
      openEdge,
      setOpenEdge,
      canRemove: (graph?.nodes.length ?? 0) > 1,
      pluginSteps: view?.plugin_steps ?? [],
      canAcceptance: (to) => !!graph && canInsertAcceptance(graph, to),
      insert: (from, to, kind, step) => {
        if (!graph) return;
        const r = step
          ? insertNode(graph, from, to, kind, step.title, {
              plugin_id: step.plugin_id,
              step_id: step.step_id,
            })
          : insertNode(
              graph,
              from,
              to,
              kind,
              t(`wfe.new.${kind}`),
              {},
              kind === 'acceptance_test' ? t('workflow.node.acceptance.instructions') : '',
            );
        setOpenEdge(null);
        setSel(r.key);
        edit(r.graph);
      },
      copy: (key) => {
        if (!graph) return;
        const r = copyNode(graph, key);
        setSel(r.key);
        edit(r.graph);
      },
      remove: (key) => {
        if (!graph) return;
        setSel(null);
        edit(removeNode(graph, key));
      },
    }),
    [editable, hoverEdge, openEdge, graph, edit, t, view?.plugin_steps],
  );

  const publish = async () => {
    setBusy(true);
    await flush();
    await run((r) => p.calls.publishWorkflow(p.projectId, r), true);
    setBusy(false);
  };
  const usePreset = async (k: WorkflowPreset) => {
    setMenu(null);
    setBusy(true);
    await flush();
    const ok = await run((r) => p.calls.useWorkflowPreset(p.projectId, k, r), true);
    if (ok) setDirty(true);
    fitted.current = null;
    setBusy(false);
  };
  const openHistory = (o: boolean) => {
    setMenu(o ? 'history' : null);
    if (o)
      p.calls.workflowVersions(p.projectId).then(
        (l) => setVersions(l.items),
        (e: unknown) => setError(errText(e)),
      );
  };
  const viewVersion = (v: WorkflowVersionView) => {
    setMenu(null);
    if (v.id === view?.current.id && !view.draft) return setViewing(null);
    p.calls.workflowVersion(p.projectId, v.id).then(
      (d) => setViewing({ no: d.version.version_no, graph: d.graph }),
      (e: unknown) => setError(errText(e)),
    );
  };
  const activate = async (v: WorkflowVersionView) => {
    setMenu(null);
    setViewing(null);
    setBusy(true);
    await flush();
    await run((r) => p.calls.activateWorkflowVersion(p.projectId, v.id, r), true);
    fitted.current = null;
    setBusy(false);
  };

  if (!view || !graph || !shown || !flow)
    return (
      <main className="glass panel col grow wb-main wf-page">
        <div className="f13 t3" style={{ padding: 22 }}>
          {error ?? ''}
        </div>
      </main>
    );

  const count = view.draft || dirty ? changeCount(view.graph, graph) : 0;
  const canPublish = editable && count > 0 && issues.length === 0 && !busy;
  const selected = viewing ? null : (graph.nodes.find((n) => n.key === sel) ?? null);

  return (
    <>
      <main className="glass panel col grow wb-main wf-page" style={{ minWidth: 0 }}>
        <header className="wf-head">
          <div className="row g10">
            <div className="col grow" style={{ minWidth: 0 }}>
              <div className="row g6 f12 t3">
                <button type="button" className="wf-crumb" onClick={p.onBack}>
                  <ChevronLeftIcon width={13} height={13} />
                  {t('wfe.crumb.project', { name: p.projectName })}
                </button>
                <span>/</span>
                <span>{t('wfe.crumb.page')}</span>
              </div>
              <div className="row g10" style={{ marginTop: 3 }}>
                <h1 className="ell">{view.name}</h1>
                <span className="cc-tag cc-tag-n wf-tag">
                  {t('wfe.current', { n: view.current.version_no })}
                </span>
                {count > 0 ? (
                  <span className="cc-tag cc-tag-o wf-tag">
                    <PencilIcon width={11} height={11} />
                    {t('wfe.unpublished', { n: count })}
                  </span>
                ) : null}
                {error ? (
                  <span className="f12 ell" style={{ color: 'var(--ink-red)' }}>
                    {error}
                  </span>
                ) : null}
              </div>
            </div>
            {view.can_edit ? (
              <HeadPop
                icon={<RefreshIcon width={13} height={13} />}
                label={t('wfe.btn.preset')}
                open={menu === 'preset'}
                onOpen={(o) => setMenu(o ? 'preset' : null)}
                disabled={busy || !!viewing}
              >
                <div className="f11 t3 ik-pop-note">{t('wfe.preset.hint')}</div>
                {WORKFLOW_PRESETS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    className="cc-menu-item"
                    onClick={() => void usePreset(k)}
                  >
                    <span className="cc-mi-ck">
                      {view.current.preset_key === k ? <CheckIcon width={11} height={11} /> : null}
                    </span>
                    <span className="grow ell">{t(`workflow.preset.${k}`)}</span>
                    {view.current.preset_key === k ? (
                      <span className="cc-tag cc-tag-n">{t('wfe.preset.in_use')}</span>
                    ) : null}
                  </button>
                ))}
              </HeadPop>
            ) : null}
            <HeadPop
              icon={<HistoryIcon width={13} height={13} />}
              label={t('wfe.btn.history')}
              open={menu === 'history'}
              onOpen={openHistory}
            >
              {versions === null ? null : versions.length === 0 ? (
                <div className="f12 t3 ik-pop-note">{t('wfe.history.empty')}</div>
              ) : (
                versions.map((v) => {
                  const cur = v.id === view.current.id;
                  return (
                    <div key={v.id} className="cc-menu-item" style={{ cursor: 'default' }}>
                      <span className="col grow" style={{ minWidth: 0 }}>
                        <span className="row g6">
                          <span className="f13 w6 mono">v{v.version_no}</span>
                          {cur ? (
                            <span className="cc-tag cc-tag-g">{t('wfe.history.current')}</span>
                          ) : null}
                        </span>
                        <span className="f11 t3 ell">
                          {ago(t, v.published_at)}
                          {v.note ? ` · ${v.note}` : ''}
                        </span>
                      </span>
                      <button
                        type="button"
                        className="cc-btn cc-btn-xs cc-btn-ghost"
                        onClick={() => viewVersion(v)}
                      >
                        {t('wfe.history.view')}
                      </button>
                      {!cur && view.can_edit ? (
                        <button
                          type="button"
                          className="cc-btn cc-btn-xs cc-btn-sec"
                          disabled={busy}
                          onClick={() => void activate(v)}
                        >
                          {t('wfe.history.activate')}
                        </button>
                      ) : null}
                    </div>
                  );
                })
              )}
            </HeadPop>
            {view.can_edit ? (
              <button
                type="button"
                className="cc-btn cc-btn-sm cc-btn-pri"
                disabled={!canPublish}
                onClick={() => void publish()}
              >
                <CheckIcon width={13} height={13} />
                {t('wfe.btn.publish', {
                  n:
                    Math.max(
                      view.current.version_no,
                      ...(versions ?? []).map((v) => v.version_no),
                    ) + 1,
                })}
              </button>
            ) : null}
          </div>
        </header>
        <div className="col grow wf-body">
          <div className="wf-canvas">
            <Ctx.Provider value={ctx}>
              <ReactFlow<StepNode>
                nodes={nodes}
                edges={flow.edges}
                nodeTypes={nodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={onNodesChange}
                onNodeClick={(_, n) => {
                  if (!viewing) setSel(n.id);
                  setOpenEdge(null);
                }}
                onNodeDragStop={(_, _n, moved) => {
                  const at = new Map(moved.map((m) => [m.id, m.position]));
                  const same = graph.nodes.every((x) => {
                    const p = at.get(x.key);
                    return !p || (p.x === x.position.x && p.y === x.position.y);
                  });
                  if (same) return;
                  edit({
                    ...graph,
                    nodes: graph.nodes.map((x) =>
                      at.has(x.key) ? { ...x, position: at.get(x.key)! } : x,
                    ),
                  });
                }}
                onPaneClick={() => setOpenEdge(null)}
                onEdgeMouseEnter={(_, e) => setHoverEdge(e.id)}
                onEdgeMouseLeave={() => setHoverEdge(null)}
                nodesDraggable={editable && !locked}
                nodesConnectable={false}
                elementsSelectable={false}
                deleteKeyCode={null}
                minZoom={0.3}
                maxZoom={1.6}
                proOptions={{ hideAttribution: true }}
              >
                <MiniMap<StepNode>
                  pannable
                  zoomable
                  style={{ width: 168, height: 104 }}
                  nodeBorderRadius={3}
                  nodeClassName={(n) => (n.data.on ? 'on' : '')}
                />
              </ReactFlow>
            </Ctx.Provider>
            <div className="wf-pn" style={{ right: 14, top: 14, padding: '6px 12px', gap: 14 }}>
              <span className="row g6 f11 t3">
                <svg width="18" height="8" aria-hidden>
                  <path d="M1 4H17" stroke="var(--edge)" strokeWidth="1.8" />
                </svg>
                {t('wfe.legend.next')}
              </span>
              <span className="row g6 f11 t3">
                <svg width="18" height="8" aria-hidden>
                  <path
                    d="M1 4H17"
                    stroke="var(--orange)"
                    strokeWidth="1.9"
                    strokeDasharray="4 3"
                  />
                </svg>
                {t('wfe.legend.back')}
              </span>
              {editable ? (
                <>
                  <span style={{ width: 1, height: 16, background: 'var(--hair)' }} />
                  <button
                    type="button"
                    className="wf-lnk"
                    onClick={() => {
                      edit(layout(graph));
                      requestAnimationFrame(() => void rf.fitView(FIT));
                    }}
                  >
                    <LayersIcon width={13} height={13} />
                    {t('wfe.layout')}
                  </button>
                </>
              ) : null}
            </div>
            {issues.length ? (
              <div className="wf-pn wf-issues">
                <span className="f12 w6" style={{ color: 'var(--ink-red)' }}>
                  {t('wfe.issues.title', { n: issues.length })}
                </span>
                {issues.slice(0, 5).map((i, k) => (
                  <span key={k} className="f11 t2">
                    {i.node_key && flow.idx.get(i.node_key)
                      ? `#${flow.idx.get(i.node_key)} · `
                      : ''}
                    {t(`workflow.issue.${i.code}`)}
                  </span>
                ))}
              </div>
            ) : null}
            {viewing ? (
              <div className="wf-pn wf-viewing">
                <span className="f12 w6">{t('wfe.history.viewing', { n: viewing.no })}</span>
                <button
                  type="button"
                  className="cc-btn cc-btn-xs cc-btn-sec"
                  onClick={() => setViewing(null)}
                >
                  {t('wfe.history.back')}
                </button>
              </div>
            ) : null}
            <Controls locked={locked} onLock={() => setLocked(!locked)} editable={editable} />
          </div>
        </div>
      </main>
      <NodePanel
        graph={graph}
        node={selected}
        editable={editable}
        versionNo={view.current.version_no}
        skills={skills}
        pluginSteps={view.plugin_steps}
        onChange={edit}
      />
    </>
  );
}
