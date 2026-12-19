// Dock「Skills」(01 §13; designs PC-Skills, PC-Skills-版本历史, PC-Skills-导入): every Skill of the
// workspace on the left, the editor (or a Skill's version history) in the middle, and on the right
// where it is enabled. Edits are kept as a draft; enabling to a project publishes the draft as the
// next version there. 「AI 帮你改」 asks the person's AI 同事 in the Skill's topic with the draft as the reference;
// it answers with a suggestion card that goes into the editor only when the person takes it (06 §16.1). Rounds already running keep the versions they froze (06 §5.9).
import {
  SECRET_MASK,
  maskSecrets,
  type CreateSkillRequest,
  type SaveSkillDraftRequest,
  type AiSuggestion,
  type SkillDetail,
  SKILL_KINDS,
  type SkillKind,
  type SkillLinkFile,
  type SkillList,
  type SkillListItem,
  type SkillOriginView,
  type SkillRolloutRequest,
  type SkillVersionView,
} from '@cloudcraft/core-protocol';
import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  FileIcon,
  HistoryIcon,
  LayersIcon,
  PencilIcon,
  PlusIcon,
  LinkIcon,
  ScrollArea,
  Seg,
  SparkleOutlineIcon,
  WarnIcon,
  useT,
  type Translate,
} from '@cloudcraft/ui-kit';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAboutTopic, type AiAbout, type AiCalls, type AiLive } from './ai-data.ts';
import { askedAbout, failedText, SuggestionCard } from './ai-refs.tsx';
import { Dialog } from './review-dialogs.tsx';
import { SIMILAR_AT, changedOnly, lineDiff, readImport, similarity } from './skill-text.ts';
import { shortTime } from './ticket-map.ts';

export interface SkillCalls {
  list: () => Promise<SkillList>;
  detail: (id: string) => Promise<SkillDetail>;
  create: (body: CreateSkillRequest) => Promise<SkillDetail>;
  saveDraft: (id: string, body: SaveSkillDraftRequest) => Promise<SkillDetail>;
  copy: (id: string) => Promise<SkillDetail>;
  rollout: (id: string, body: SkillRolloutRequest) => Promise<SkillDetail>;
  readLink: (url: string) => Promise<SkillLinkFile>;
}

/** The person's AI 同事, for 「AI 帮你改」 */
export interface SkillAi {
  calls: AiCalls;
  live: AiLive;
  /** 「在 AI 同事里看」 */
  onOpenTopic: (sessionId: string) => void;
}

const errText = (e: unknown) => (e as { message?: string }).message ?? String(e);
type Filter = 'all' | SkillKind;
type Form = { name: string; kind: SkillKind; description: string; body: string };
const NEW = 'new';

/** What the page reaches of the open editor. */
interface EditorHandle {
  save: () => Promise<SkillDetail | null | undefined>;
  form: () => Form;
  /** puts the suggestion into the fields: the text, and the name and description where still empty */
  apply: (s: AiSuggestion) => void;
  /** a new Skill is kept as a draft first, so the AI has something to read and suggest for */
  create: () => Promise<SkillDetail | null>;
}

const KindIcon = (p: { kind: SkillKind; size?: number }) =>
  p.kind === 'verify' ? (
    <EyeIcon width={p.size ?? 16} height={p.size ?? 16} />
  ) : p.kind === 'card' || p.kind === 'layout' || p.kind === 'triage' ? (
    <LayersIcon width={p.size ?? 16} height={p.size ?? 16} />
  ) : (
    <CodeIcon width={p.size ?? 16} height={p.size ?? 16} />
  );

const SkillIcon = (p: { kind: SkillKind; big?: boolean }) => (
  <span className={`sk-ic is-${p.kind}${p.big ? ' is-big' : ''}`}>
    <KindIcon kind={p.kind} size={p.big ? 20 : 16} />
  </span>
);

function sourceText(s: Pick<SkillListItem, 'provenance' | 'origin'>, t: Translate) {
  if (s.provenance === 'official') return t('sk.src.official');
  if (s.origin?.via === 'copy') return t('sk.src.copy');
  if (s.provenance === 'imported') return t('sk.src.imported');
  if (s.provenance === 'ai_draft') return t('sk.src.ai_draft');
  return t('sk.src.online');
}

function useText(s: SkillListItem, t: Translate) {
  if (s.draft) return t('sk.use.draft', { n: s.latest.version_no + 1 });
  if (s.status === 'draft') return t('sk.use.draft', { n: s.latest.version_no });
  if (s.everywhere) return t('sk.use.everywhere');
  // 出卡、搭界面、分诊的不按项目启用，发布了就能在定时或团队同事设置里选用
  if (s.kind === 'card' || s.kind === 'layout') return t('sk.use.card', { n: s.latest.version_no });
  if (s.kind === 'triage') return t('sk.use.triage', { n: s.latest.version_no });
  if (s.usage.length) return s.usage.map((u) => u.project_name).join(' · ');
  return t('sk.use.none');
}

const isDraft = (s: { draft: unknown; status: string }) => !!s.draft || s.status === 'draft';

// ---------- the list ----------

function SkillListPanel(p: {
  list: SkillList | null;
  filter: Filter;
  onFilter: (f: Filter) => void;
  selected: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onImport: () => void;
}) {
  const t = useT();
  const items = p.list?.items ?? [];
  const count = (k: Filter) => items.filter((x) => k === 'all' || x.kind === k).length;
  const shown = items.filter((x) => p.filter === 'all' || x.kind === p.filter);
  // no Skill of one's own yet: 「我的 0」 stays with a dashed placeholder (01 §10.10)
  const noneMine = !!p.list && !items.some((x) => x.provenance !== 'official');
  const groups = [
    { key: 'mine', items: shown.filter((x) => x.provenance !== 'official') },
    { key: 'builtin', items: shown.filter((x) => x.provenance === 'official') },
  ].filter((g) => g.items.length || (g.key === 'mine' && noneMine && p.selected !== NEW));
  return (
    <section className="glass panel col wb-list">
      <div className="row g8" style={{ padding: '0 8px 8px' }}>
        <span className="f18 w7 grow">{t('sk.title')}</span>
        <button type="button" className="cc-btn cc-btn-xs cc-btn-pri" onClick={p.onNew}>
          <PlusIcon width={13} height={13} />
          {t('sk.new')}
        </button>
        <button type="button" className="cc-btn cc-btn-xs cc-btn-sec" onClick={p.onImport}>
          <DownloadIcon width={13} height={13} />
          {t('sk.import')}
        </button>
      </div>
      <div className="sk-filter">
        <Seg
          size="sm"
          value={p.filter}
          onChange={p.onFilter}
          items={(['all', ...SKILL_KINDS] as const).map((k) => ({
            key: k,
            label: t(`sk.filter.${k}`, { n: count(k) }),
          }))}
        />
      </div>
      <ScrollArea className="grow">
        {p.selected === NEW ? (
          <div className="wb-row is-on sk-row">
            <SkillIcon kind="coding" />
            <div className="col grow" style={{ minWidth: 0 }}>
              <span className="wb-row-title ell">{t('sk.head.new')}</span>
            </div>
          </div>
        ) : null}
        {groups.map((g) => (
          <div key={g.key}>
            <div className="wb-group">
              {t(`sk.group.${g.key}`)}
              <span>{g.items.length}</span>
            </div>
            {g.items.length ? null : (
              <div className="wb-rel-ph" aria-hidden>
                <span />
              </div>
            )}
            {g.items.map((s) => {
              const on = p.selected === s.id;
              return (
                <div
                  key={s.id}
                  className={`wb-row sk-row${on ? ' is-on' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-current={on ? 'true' : undefined}
                  onClick={() => p.onSelect(s.id)}
                  onKeyDown={(e) => e.key === 'Enter' && p.onSelect(s.id)}
                >
                  <SkillIcon kind={s.kind} />
                  <div className="col grow" style={{ minWidth: 0 }}>
                    <div className="row g6">
                      <span className="wb-row-title ell grow">{s.name}</span>
                      {isDraft(s) ? (
                        <span className={`cc-tag ${on ? 'sk-tag-on' : 'cc-tag-o'}`}>
                          {t('sk.draft')}
                        </span>
                      ) : null}
                    </div>
                    <span className="sk-row-desc ell">{s.description || s.latest.summary}</span>
                    <span className="sk-row-meta ell">
                      {[t(`sk.kind.${s.kind}`), sourceText(s, t), useText(s, t)].join(' · ')}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </ScrollArea>
    </section>
  );
}

/** 01 §10.10「Skills · 我的还没有」: the workspace has only the built-in Skills. */
function SkillsEmpty(p: {
  builtins: number;
  onNew: () => void;
  onImport: () => void;
  onCopy: () => void;
}) {
  const t = useT();
  const starts = [
    { key: 'new', icon: <PlusIcon width={16} height={16} />, go: p.onNew },
    { key: 'import', icon: <DownloadIcon width={16} height={16} />, go: p.onImport },
    { key: 'copy', icon: <CopyIcon width={16} height={16} />, go: p.onCopy },
  ] as const;
  return (
    <main className="glass panel col grow wb-main wb-rel-empty">
      <div className="col" style={{ maxWidth: 560 }}>
        <span className="wb-icbox sk-imp-ic sk-empty-ic">
          <LayersIcon width={24} height={24} />
        </span>
        <div className="wb-rel-empty-h">{t('sk.empty.title')}</div>
        <div className="f13 t2" style={{ marginTop: 6 }}>
          {t('sk.empty.sub', { n: p.builtins })}
        </div>
        <div className="row g10 sk-starts">
          {starts.map((s) => (
            <button key={s.key} type="button" className={`col sk-start is-${s.key}`} onClick={s.go}>
              <span className="sk-start-ic">{s.icon}</span>
              <span className="f13 w7">{t(`sk.empty.${s.key}`)}</span>
              <span className="f12 t2">{t(`sk.empty.${s.key}.sub`)}</span>
            </button>
          ))}
        </div>
        <div className="f12 t3" style={{ marginTop: 14 }}>
          {t('sk.empty.note')}
        </div>
      </div>
    </main>
  );
}

// ---------- the body editor: line numbers, headings, lines new in the draft ----------

function BodyEditor(p: {
  value: string;
  onChange?: (v: string) => void;
  /** the published text: lines not in it are marked as added */
  base?: string;
  placeholder?: string;
}) {
  const lines = p.value.split('\n');
  const added = useMemo(() => {
    if (p.base === undefined || p.base === p.value) return new Set<number>();
    return new Set(
      lineDiff(p.base, p.value)
        .filter((l) => l.kind === 'add')
        .map((l) => l.no),
    );
  }, [p.base, p.value]);
  return (
    <ScrollArea className="grow sk-code">
      <div className="sk-code-in">
        <div aria-hidden>
          {lines.map((l, i) => (
            <div key={i} className={`sk-ln${added.has(i + 1) ? ' is-add' : ''}`}>
              <span className="n">{i + 1}</span>
              <span className={`c${/^#{1,6}\s/.test(l) ? ' is-h' : ''}`}>{l || '​'}</span>
            </div>
          ))}
        </div>
        <textarea
          className="sk-ta"
          value={p.value}
          readOnly={!p.onChange}
          spellCheck={false}
          placeholder={p.placeholder}
          aria-label={p.placeholder}
          onChange={(e) => p.onChange?.(e.target.value)}
        />
      </div>
    </ScrollArea>
  );
}

function CodeLines(p: {
  lines: { no: number | null; text: string; kind?: string; mark?: string }[];
}) {
  return (
    <div className="sk-code sk-code-static">
      {p.lines.map((l, i) =>
        l.no === null ? (
          <div key={i} className="sk-ln is-gap">
            <span className="n">⋯</span>
          </div>
        ) : (
          <div key={i} className={`sk-ln${l.kind ? ` is-${l.kind}` : ''}`}>
            <span className="n">{l.no}</span>
            {l.mark !== undefined ? <span className="s">{l.mark}</span> : null}
            <span className={`c${/^#{1,6}\s/.test(l.text) ? ' is-h' : ''}`}>{l.text || '​'}</span>
          </div>
        ),
      )}
    </div>
  );
}

// ---------- editor (PC-Skills) ----------

const formOf = (d: SkillDetail): Form =>
  d.draft
    ? {
        name: d.draft.name,
        kind: d.draft.kind,
        description: d.draft.description,
        body: d.draft.body,
      }
    : { name: d.name, kind: d.kind, description: d.description, body: d.latest.body };
const same = (a: Form, b: Form) =>
  a.name === b.name && a.kind === b.kind && a.description === b.description && a.body === b.body;
const hm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function copyFrom(o: SkillOriginView | null, list: SkillListItem[]) {
  if (o?.via !== 'copy') return null;
  const src = list.find((x) => x.id === o.from_skill_id);
  return { official: src?.provenance === 'official', name: o.from_name ?? src?.name ?? '' };
}

function SkillEditor(p: {
  detail: SkillDetail | null;
  list: SkillListItem[];
  calls: SkillCalls;
  onSaved: (d: SkillDetail) => void;
  onCreated: (d: SkillDetail) => void;
  onCopied: (d: SkillDetail) => void;
  onHistory: () => void;
  /** tells the page whether there are unsaved edits and how to reach them (「确认启用」, AI) */
  register: (h: EditorHandle, dirty: boolean) => void;
}) {
  const t = useT();
  const d = p.detail;
  const saved = d
    ? formOf(d)
    : { name: '', kind: 'coding' as SkillKind, description: '', body: '' };
  const [form, setForm] = useState<Form>(saved);
  const [busy, setBusy] = useState<'save' | 'copy' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const editable = d ? d.editable : true;
  const dirty = !same(form, saved);
  const ready = !!form.name.trim() && !!form.body.trim();

  const rev = d?.rev;
  const save = useCallback(async () => {
    if (!d || !ready) return d;
    setBusy('save');
    setError(null);
    try {
      const next = await p.calls.saveDraft(d.id, { ...form, rev: rev! });
      p.onSaved(next);
      return next;
    } catch (e) {
      setError(errText(e));
      return null;
    } finally {
      setBusy(null);
    }
  }, [d, form, ready, rev, p]);

  // autosave a while after the last keystroke
  const saveRef = useRef(save);
  saveRef.current = save;
  const { register } = p;
  const formRef = useRef(form);
  formRef.current = form;
  useEffect(
    () =>
      register(
        {
          save: () => saveRef.current(),
          form: () => formRef.current,
          apply: (a) =>
            setForm((f) => ({
              ...f,
              name: f.name.trim() ? f.name : (a.name ?? f.name),
              description: f.description.trim() ? f.description : (a.description ?? f.description),
              body: a.body,
            })),
          create: () => createRef.current(true),
        },
        dirty,
      ),
    [register, dirty, form.body],
  );
  useEffect(() => {
    if (!d || !editable || !dirty || !ready || busy) return;
    const h = setTimeout(() => void saveRef.current(), 1500);
    return () => clearTimeout(h);
  }, [form, d, editable, dirty, ready, busy]);

  // forAi: kept so the AI can write it; what is still empty gets a placeholder the suggestion replaces
  const create = async (forAi = false) => {
    setBusy('save');
    setError(null);
    try {
      const desc = form.description.trim();
      const name = form.name.trim() || t('sk.ai.untitled');
      const made = await p.calls.create({
        name,
        kind: form.kind,
        description: desc,
        ...(desc ? { summary: desc } : {}),
        body: form.body.trim() ? form.body : `# ${name}\n`,
        load_mode: 'on_demand',
        draft: true,
        origin: { via: forAi ? 'ai' : 'online' },
      });
      p.onCreated(made);
      return made;
    } catch (e) {
      setError(errText(e));
      setBusy(null);
      return null;
    }
  };
  const createRef = useRef(create);
  createRef.current = create;
  const copy = async () => {
    if (!d) return;
    setBusy('copy');
    setError(null);
    try {
      p.onCopied(await p.calls.copy(d.id));
    } catch (e) {
      setError(errText(e));
      setBusy(null);
    }
  };

  const shown = form;
  const src = d ? copyFrom(d.origin, p.list) : null;
  const sub = !d
    ? [t('sk.head.kind', { kind: t(`sk.kind.${form.kind}`) }), t('sk.head.unsaved')]
    : [
        t('sk.head.kind', { kind: t(`sk.kind.${d.kind}`) }),
        d.provenance === 'official'
          ? t('sk.head.builtin', { n: d.latest.version_no })
          : src
            ? t(src.official ? 'sk.head.copy_builtin' : 'sk.head.copy', {
                name: src.name,
                n: d.origin?.from_version_no ?? 1,
              })
            : sourceText(d, t),
        busy === 'save'
          ? t('sk.head.saving')
          : d.draft
            ? t('sk.head.saved', { hm: hm(d.draft.saved_at) })
            : d.provenance === 'official'
              ? null
              : // not enabled anywhere yet: still a draft, same words as the list row
                t(d.status === 'draft' ? 'sk.use.draft' : 'sk.head.published', {
                  n: d.latest.version_no,
                }),
      ].filter(Boolean);

  return (
    <main className="glass panel col grow wb-main">
      <header className="wb-head sk-head">
        <div className="row g10">
          <SkillIcon kind={form.kind} big />
          <div className="col grow" style={{ minWidth: 0 }}>
            <h1 className="ell">{shown.name || t('sk.head.new')}</h1>
            <div className="f12 t3 ell" style={{ marginTop: 2 }}>
              {sub.join(' · ')}
            </div>
          </div>
          {d ? (
            <button type="button" className="cc-btn cc-btn-sec" onClick={p.onHistory}>
              <HistoryIcon width={14} height={14} />
              {t('sk.versions')}
            </button>
          ) : null}
          {d && !d.editable ? (
            d.provenance === 'official' ? (
              <button
                type="button"
                className="cc-btn cc-btn-pri"
                disabled={!!busy}
                onClick={() => void copy()}
              >
                <CopyIcon width={14} height={14} />
                {t('sk.copy')}
              </button>
            ) : null
          ) : (
            <button
              type="button"
              className="cc-btn cc-btn-pri"
              disabled={!!busy || !ready || (!!d && !dirty)}
              onClick={() => void (d ? save() : create())}
            >
              {t('sk.save')}
            </button>
          )}
        </div>
      </header>
      <div className="col g12 grow sk-form">
        <div className="row g12" style={{ alignItems: 'flex-end' }}>
          <label className="col grow" style={{ minWidth: 0 }}>
            <span className="wb-flabel">{t('sk.f.name')}</span>
            <input
              className="wb-input sk-input"
              value={shown.name}
              maxLength={40}
              readOnly={!editable}
              placeholder={t('sk.f.name_ph')}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </label>
          <div className="col" style={{ width: 200, flex: 'none' }}>
            <span className="wb-flabel">{t('sk.f.kind')}</span>
            <div className={`sk-seg${editable ? '' : ' is-ro'}`}>
              <Seg
                size="lg"
                value={form.kind}
                onChange={(k) => editable && setForm({ ...form, kind: k })}
                items={SKILL_KINDS.map((k) => ({
                  key: k,
                  label: t(`sk.kind.${k}`),
                }))}
              />
            </div>
          </div>
        </div>
        <label className="col">
          <span className="wb-flabel">{t('sk.f.desc')}</span>
          <input
            className="wb-input sk-input"
            value={shown.description}
            maxLength={200}
            readOnly={!editable}
            placeholder={t('sk.f.desc_ph')}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </label>
        <div className="col grow" style={{ minHeight: 0 }}>
          <div className="row g8" style={{ marginBottom: 6 }}>
            <span className="wb-flabel grow" style={{ margin: 0 }}>
              {t('sk.f.body')}
            </span>
            <span className="f12 t3">{t('sk.f.lines', { n: bodyLines(form.body) })}</span>
          </div>
          <BodyEditor
            value={form.body}
            base={d ? d.latest.body : undefined}
            placeholder={t('sk.f.body_ph')}
            onChange={editable ? (body) => setForm({ ...form, body }) : undefined}
          />
          {error ? <div className="wb-err">{error}</div> : null}
        </div>
      </div>
    </main>
  );
}

// ---------- AI 帮你改 (PC-Skills, the rail's first card) ----------

const bodyLines = (s: string) => (s ? s.split('\n').length : 0);

/**
 * 「AI 帮你改」: the last thing asked about this Skill in its topic (the draft as the reference), its answer and the
 * suggestion card; the box to ask again once nothing waits on the person.
 */
function SkillAiCard(p: {
  topic: ReturnType<typeof useAboutTopic>;
  skillId: string | null;
  /** nothing written yet: it drafts */
  empty: boolean;
  /** the text in the editor and the draft's version */
  body: string;
  rev: number | null;
  /** suggestions the person put aside */
  dropped: Set<number>;
  onAsk: (text: string) => Promise<void>;
  onTake: (s: AiSuggestion) => void;
  onDrop: (id: number) => void;
  onOpenTopic: (sessionId: string) => void;
}) {
  const t = useT();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const m = p.topic.model;
  const last = p.skillId
    ? askedAbout(
        m.detail,
        m.streaming?.text ?? null,
        (r) => r.kind === 'skill' && r.skill_id === p.skillId,
      ).at(-1)
    : undefined;
  const sent = m.sent.at(-1);
  const sug = last?.suggestion && !p.dropped.has(last.suggestion.id) ? last.suggestion : null;
  const waiting = !!sug && p.body !== sug.card.body && (p.rev === null || p.rev === sug.card.rev);
  const running = !!m.detail?.turn || busy;
  const ask = async () => {
    const v = text.trim();
    if (!v || running) return;
    setBusy(true);
    setError(null);
    try {
      await p.onAsk(v);
      setText('');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const asked = last?.q ?? (sent ? { text: sent.text, at: null } : null);
  return (
    <div className="sk-ai">
      <div className="row g8">
        <span className="wb-aiav sk-ai-ic">
          <SparkleOutlineIcon width={12} height={12} />
        </span>
        <span className="f13 w7 grow">{t(p.empty ? 'sk.ai.title_new' : 'sk.ai.title')}</span>
        {p.topic.id ? (
          <button
            type="button"
            className="f12 w6 wb-link rv-plain"
            onClick={() => p.onOpenTopic(p.topic.id!)}
          >
            {t('ai.open_topic')}
          </button>
        ) : null}
      </div>
      {asked ? (
        <>
          <div className="row g6 f12 t3 sk-ai-ref">
            <FileIcon width={12} height={12} />
            {t('ai.ref.draft', { hm: asked.at ? hm(asked.at) : '' })}
          </div>
          <div className="wb-me sk-ai-me">{asked.text}</div>
        </>
      ) : null}
      {last?.pending || (busy && !last) ? (
        <div className="row g6 f12 t2 sk-ai-note">
          <span className="cc-spinner cc-spinner-sm" />
          {t(p.empty ? 'sk.ai.drafting' : 'sk.ai.changing')}
        </div>
      ) : sug ? (
        <div className="sk-ai-note">
          <SuggestionCard
            card={sug.card}
            body={p.body}
            rev={p.rev}
            onTake={() => p.onTake(sug.card)}
            onDrop={() => p.onDrop(sug.id)}
          />
        </div>
      ) : last?.failed ? (
        <div className="f12 sk-ai-note ai-warn">{failedText(last.failed, t)}</div>
      ) : last?.answer ? (
        <div className="f12 t2 sk-ai-note">{last.answer}</div>
      ) : null}
      {waiting || last?.pending ? null : (
        <>
          <textarea
            className="wb-field is-well sk-ai-in"
            value={text}
            rows={2}
            maxLength={1000}
            placeholder={t(p.empty ? 'sk.ai.ph_new' : 'sk.ai.ph')}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              void ask();
            }}
          />
          <button
            type="button"
            className="cc-btn cc-btn-sm cc-btn-pri sk-wide"
            style={{ marginTop: 8 }}
            disabled={!text.trim() || running}
            onClick={() => void ask()}
          >
            {t(p.empty ? 'sk.ai.go_new' : 'sk.ai.go')}
          </button>
          {error ? <div className="wb-err">{error}</div> : null}
        </>
      )}
    </div>
  );
}

// ---------- right rail of the editor ----------

function runningNote(d: SkillDetail, t: Translate) {
  const running = d.rounds.filter((r) => r.running);
  const nos = [...new Set(running.map((r) => r.ticket_no))];
  if (!nos.length) return t('sk.rail.running_none');
  const vs = new Set(running.map((r) => r.version_no));
  return vs.size === 1
    ? t('sk.rail.running', { tickets: nos.join(t('ob.list_sep')), n: [...vs][0]! })
    : t('sk.rail.running_many', { tickets: nos.join(t('ob.list_sep')) });
}

function EditorRail(p: {
  detail: SkillDetail | null;
  list: SkillListItem[];
  calls: SkillCalls;
  /** unsaved edits: they are saved before enabling */
  saveFirst: () => Promise<SkillDetail | null | undefined>;
  dirty: boolean;
  onDone: (d: SkillDetail) => void;
  onHistory: () => void;
  /** AI 帮你改, for a Skill the caller may edit */
  ai: ReactNode;
}) {
  const t = useT();
  const d = p.detail;
  // a draft or unsaved text goes out as the next version; a copy not yet published goes out as it is
  const changed = !!d && (!!d.draft || p.dirty);
  const publish = changed || d?.status === 'draft';
  const target = d ? d.latest.version_no + (changed ? 1 : 0) : 0;
  const initial = useMemo(
    () =>
      Object.fromEntries(
        (d?.projects ?? []).map((x) => [x.project_id, x.applies && x.version_no === target]),
      ),
    [d, target],
  );
  const [checked, setChecked] = useState<Record<string, boolean>>(initial);
  useEffect(() => setChecked(initial), [initial]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!d)
    return (
      <aside className="glass panel col g12 wb-rail">
        {p.ai}
        <div className="card sk-card">
          <div className="wb-mini">{t('sk.rail.enable')}</div>
          <div className="f12 t3">{t('sk.rail.save_first')}</div>
        </div>
      </aside>
    );

  const on = d.projects.filter(
    (x) => x.can_manage && checked[x.project_id] && !initial[x.project_id],
  );
  const off = d.projects.filter(
    (x) => x.can_manage && !checked[x.project_id] && initial[x.project_id],
  );
  const names = (xs: typeof on) => xs.map((x) => x.name).join(t('ob.list_sep'));
  const label =
    on.length && off.length
      ? t('sk.rail.confirm_both', { n: target, on: names(on), off: names(off) })
      : on.length
        ? t('sk.rail.confirm', { n: target, projects: names(on) })
        : off.length
          ? t('sk.rail.confirm_off', { projects: names(off) })
          : t('sk.rail.confirm_none', { n: target });
  const src = copyFrom(d.origin, p.list);
  const status = (x: SkillDetail['projects'][number]) => {
    if (!x.can_manage) return t('sk.rail.no_perm');
    if (checked[x.project_id] && x.replaces && !x.applies)
      return src?.official
        ? t('sk.rail.replaces_builtin', { n: x.replaces.version_no })
        : t('sk.rail.replaces', { name: x.replaces.name, n: x.replaces.version_no });
    if (x.applies) return t('sk.rail.on', { n: x.version_no ?? 0 });
    return t('sk.rail.off');
  };
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      let cur: SkillDetail | null | undefined = d;
      if (p.dirty) cur = await p.saveFirst();
      if (!cur) return;
      p.onDone(
        await p.calls.rollout(cur.id, {
          rev: cur.rev,
          ...(cur.draft && on.length ? { publish_draft: true } : {}),
          projects: [
            ...on.map((x) => ({ project_id: x.project_id, enabled: true })),
            ...off.map((x) => ({ project_id: x.project_id, enabled: false })),
          ],
        }),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  // 出卡、搭界面、分诊的 Skill 不按项目启用：发布了就能在定时或团队同事设置里选用
  const card = d.kind === 'card' || d.kind === 'layout' || d.kind === 'triage';
  const publishCard = async () => {
    setBusy(true);
    setError(null);
    try {
      const cur = p.dirty ? await p.saveFirst() : d;
      if (!cur) return;
      // a copy not yet published has no draft: it goes out as the version it has
      p.onDone(
        await p.calls.rollout(cur.id, { rev: cur.rev, publish_draft: !!cur.draft, projects: [] }),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const used = (v: SkillVersionView) =>
    d.projects.filter((x) => x.applies && x.version_id === v.id).map((x) => x.name);
  const who = (id: string | null) => (id ? (d.people[id] ?? t('sk.someone')) : t('sk.platform'));
  return (
    <aside className="glass panel col g12 wb-rail">
      {p.ai}
      {card ? (
        <div className="card sk-card">
          <div className="wb-mini">{t('sk.rail.card')}</div>
          <div className="f12 t2">{t('sk.rail.card_how', { name: d.name })}</div>
          {d.provenance === 'official' ? null : (
            <button
              type="button"
              className="cc-btn cc-btn-pri sk-wide"
              disabled={busy || !publish}
              onClick={() => void publishCard()}
            >
              {publish
                ? t('sk.rail.publish', { n: target })
                : t('sk.rail.published', { n: d.latest.version_no })}
            </button>
          )}
          {error ? <div className="wb-err">{error}</div> : null}
        </div>
      ) : (
        <div className="card sk-card">
          <div className="wb-mini">{t('sk.rail.enable')}</div>
          {d.projects.length ? (
            d.projects.map((x) => (
              <label
                key={x.project_id}
                className={`row g8 sk-proj${x.can_manage ? '' : ' is-off'}`}
              >
                <span
                  className={`cc-checkbox${checked[x.project_id] ? ' is-checked' : ''}${x.can_manage ? '' : ' is-disabled'}`}
                  role="checkbox"
                  aria-checked={!!checked[x.project_id]}
                  tabIndex={x.can_manage ? 0 : -1}
                  onClick={() =>
                    x.can_manage &&
                    setChecked({ ...checked, [x.project_id]: !checked[x.project_id] })
                  }
                  onKeyDown={(e) =>
                    e.key === ' ' &&
                    x.can_manage &&
                    setChecked({ ...checked, [x.project_id]: !checked[x.project_id] })
                  }
                >
                  {checked[x.project_id] ? <CheckIcon width={11} height={11} /> : null}
                </span>
                <span className={`f13 grow ell${x.can_manage ? '' : ' t3'}`}>{x.name}</span>
                <span className="f12 t3" style={{ flex: 'none' }}>
                  {status(x)}
                </span>
              </label>
            ))
          ) : (
            <div className="f12 t3">{t('sk.rail.no_projects')}</div>
          )}
          <div className="cc-divider" style={{ margin: '6px 0' }} />
          <div className="row g8 f13" style={{ padding: '4px 0' }}>
            <span className="cc-radio is-checked" aria-hidden />
            {t('sk.rail.next')}
          </div>
          <div className="f11 t3 sk-note">{runningNote(d, t)}</div>
          <button
            type="button"
            className="cc-btn cc-btn-pri sk-wide"
            disabled={busy || (!on.length && !off.length)}
            onClick={() => void go()}
          >
            {label}
          </button>
          {error ? <div className="wb-err">{error}</div> : null}
        </div>
      )}
      <div className="card sk-card">
        <div
          className="wb-mini sk-mini-link"
          role="button"
          tabIndex={0}
          onClick={p.onHistory}
          onKeyDown={(e) => e.key === 'Enter' && p.onHistory()}
        >
          {t('sk.rail.versions')}
        </div>
        {d.draft || p.dirty ? (
          <div className="wb-kv">
            <span className="row g6">
              <span className="cc-tag cc-tag-o">{t('sk.tag.draft')}</span>v{target}
            </span>
            <span className="f12 t3">
              {d.draft
                ? t('sk.ver.who', {
                    who: who(d.draft.saved_by),
                    at: shortTime(d.draft.saved_at, t),
                  })
                : t('sk.ver.unsaved')}
            </span>
          </div>
        ) : null}
        {d.versions.slice(0, 3).map((v) => {
          const u = used(v);
          return (
            <div key={v.id} className="wb-kv">
              <span className="row g6">
                {u.length ? <span className="cc-tag cc-tag-g">{t('sk.tag.using')}</span> : null}
                {d.provenance === 'official'
                  ? t('sk.ver.builtin', { n: v.version_no })
                  : `v${v.version_no}`}
              </span>
              <span className="f12 t3 ell" style={{ maxWidth: 150 }}>
                {u.length
                  ? u.join(' · ')
                  : t('sk.ver.who', { who: who(v.created_by), at: shortTime(v.created_at, t) })}
              </span>
            </div>
          );
        })}
      </div>
    </aside>
  );
}

// ---------- version history (PC-Skills-版本历史) ----------

function versionNote(d: SkillDetail, v: SkillVersionView, t: Translate) {
  if (v.note) return v.note;
  if (v.version_no === 1 && d.origin) {
    if (d.origin.via === 'file') return t('sk.h.note.file', { file: d.origin.file_name ?? '' });
    if (d.origin.via === 'paste') return t('sk.h.note.paste');
    if (d.origin.via === 'link') return t('sk.h.note.link', { file: d.origin.file_name ?? '' });
    if (d.origin.via === 'ai') return t('sk.h.note.ai');
    if (d.origin.via === 'copy')
      return t('sk.h.note.copy', {
        name: d.origin.from_name ?? '',
        n: d.origin.from_version_no ?? 1,
      });
  }
  return v.summary;
}

function SkillHistory(p: {
  detail: SkillDetail;
  calls: SkillCalls;
  onBack: () => void;
  onDone: (d: SkillDetail) => void;
}) {
  const t = useT();
  const d = p.detail;
  const [sel, setSel] = useState(d.latest.id);
  const [view, setView] = useState<'changes' | 'full'>('changes');
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const i = Math.max(
    0,
    d.versions.findIndex((v) => v.id === sel),
  );
  const v = d.versions[i]!;
  const prev = d.versions[i + 1];
  const diff = useMemo(() => (prev ? lineDiff(prev.body, v.body) : null), [prev, v]);
  const adds = diff?.filter((l) => l.kind === 'add').length ?? 0;
  const dels = diff?.filter((l) => l.kind === 'del').length ?? 0;
  const lines =
    diff && view === 'changes'
      ? changedOnly(diff).map((l) =>
          l
            ? {
                no: l.no,
                text: l.text,
                kind: l.kind === 'same' ? undefined : l.kind,
                mark: l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : '',
              }
            : { no: null, text: '' },
        )
      : v.body.split('\n').map((text, k) => ({ no: k + 1, text }));
  const using = (id: string) =>
    d.projects.filter((x) => x.applies && x.version_id === id).map((x) => x.name);
  const who = (id: string | null) => (id ? (d.people[id] ?? t('sk.someone')) : t('sk.platform'));

  const candidates = d.projects.filter((x) => x.can_manage && x.version_id !== v.id);
  const tp = candidates.find((x) => x.project_id === target) ?? candidates[0];
  const enable = async () => {
    if (!tp) return;
    setBusy(true);
    setError(null);
    try {
      p.onDone(
        await p.calls.rollout(d.id, {
          rev: d.rev,
          version_id: v.id,
          projects: [{ project_id: tp.project_id, enabled: true }],
        }),
      );
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const v1 = d.versions[d.versions.length - 1]!;
  const later = d.versions
    .filter((x) => x.version_no > 1)
    .map((x) => `v${x.version_no}`)
    .reverse();

  return (
    <>
      <main className="glass panel col grow wb-main">
        <header className="wb-head sk-head">
          <div className="row g10">
            <SkillIcon kind={d.kind} big />
            <div className="col grow" style={{ minWidth: 0 }}>
              <h1 className="ell">{t('sk.h.title', { name: d.name })}</h1>
              <div className="f12 t3 ell" style={{ marginTop: 2 }}>
                {t('sk.h.sub', { kind: t(`sk.kind.${d.kind}`), n: d.versions.length })}
              </div>
            </div>
            <button type="button" className="cc-btn cc-btn-sec" onClick={p.onBack}>
              <PencilIcon width={14} height={14} />
              {t('sk.h.back')}
            </button>
          </div>
        </header>
        <div className="row g14 grow sk-hist">
          <ScrollArea className="sk-vers">
            <div className="col g6">
              {d.versions.map((x) => {
                const u = using(x.id);
                const imported = x.version_no === 1 && d.provenance === 'imported';
                return (
                  <div
                    key={x.id}
                    className={`col g4 sk-ver${x.id === v.id ? ' is-on' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSel(x.id)}
                    onKeyDown={(e) => e.key === 'Enter' && setSel(x.id)}
                  >
                    <div className="row g8">
                      <span className="f15 w7">v{x.version_no}</span>
                      {u.length ? (
                        <span className="cc-tag cc-tag-g ell" style={{ maxWidth: 110 }}>
                          {t('sk.h.using', { projects: u.join(t('ob.list_sep')) })}
                        </span>
                      ) : imported ? (
                        <span className="cc-tag cc-tag-n">{t('sk.h.imported')}</span>
                      ) : null}
                      <span className="grow" />
                      <span className="f11 t3" style={{ flex: 'none' }}>
                        {t('sk.ver.who', {
                          who: who(x.created_by),
                          at: shortTime(x.created_at, t),
                        })}
                      </span>
                    </div>
                    <span className="f12 t2">{versionNote(d, x, t)}</span>
                  </div>
                );
              })}
              <div className="f12 t3 sk-keep">{t('sk.h.keep')}</div>
            </div>
          </ScrollArea>
          <ScrollArea className="grow" style={{ minWidth: 0 }}>
            <div className="col g12">
              <div className="col">
                <div className="row g8">
                  <span className="wb-sec grow">
                    {prev
                      ? t('sk.h.diff', { n: v.version_no, prev: prev.version_no })
                      : t('sk.h.full_title', { n: v.version_no })}
                  </span>
                  {prev ? (
                    <>
                      <span className="f12 t3">{t('sk.h.stat', { a: adds, d: dels })}</span>
                      <Seg
                        size="xs"
                        value={view}
                        onChange={setView}
                        items={[
                          { key: 'changes', label: t('sk.h.changes') },
                          { key: 'full', label: t('sk.h.full') },
                        ]}
                      />
                    </>
                  ) : null}
                </div>
                {diff && view === 'changes' && !adds && !dels ? (
                  <div className="f12 t3" style={{ marginTop: 8 }}>
                    {t('sk.h.nochange')}
                  </div>
                ) : (
                  <CodeLines lines={lines} />
                )}
              </div>
              <div className="card sk-card sk-rounds">
                <div className="row g8" style={{ marginBottom: 4 }}>
                  <span className="wb-sec grow">{t('sk.h.rounds')}</span>
                  <span className="f12 t3">{t('sk.h.rounds_sub')}</span>
                </div>
                {d.rounds.length ? (
                  <table className="cc-table">
                    <thead>
                      <tr>
                        <th>{t('sk.h.col.ticket')}</th>
                        <th>{t('sk.h.col.round')}</th>
                        <th>{t('sk.h.col.version')}</th>
                        <th>{t('sk.h.col.time')}</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {d.rounds.map((r) => (
                        <tr key={`${r.ticket_id}:${r.round_no}`}>
                          <td className="mono">{r.ticket_no}</td>
                          <td>{t('sk.h.round_no', { n: r.round_no })}</td>
                          <td>
                            <span className="cc-tag cc-tag-n">v{r.version_no}</span>
                          </td>
                          <td className="mono f12 t3">{shortTime(r.at, t)}</td>
                          <td style={{ textAlign: 'right' }}>
                            <span
                              className="f12 wb-link"
                              role="button"
                              tabIndex={0}
                              onClick={() => {
                                setSel(r.version_id);
                                setView('full');
                              }}
                              onKeyDown={(e) => e.key === 'Enter' && setSel(r.version_id)}
                            >
                              {t('sk.h.look')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="f12 t3" style={{ padding: '6px 0 10px' }}>
                    {t('sk.h.rounds_none')}
                  </div>
                )}
              </div>
            </div>
          </ScrollArea>
        </div>
      </main>
      <aside className="glass panel col g12 wb-rail">
        <div className="card sk-card">
          <div className="wb-mini">{t('sk.h.where')}</div>
          {d.projects.map((x) => (
            <div key={x.project_id} className="wb-kv">
              <span className={x.applies ? 't2' : 't3'}>{x.name}</span>
              {x.applies && x.version_no !== null ? (
                <span className="row g6">
                  <span
                    className={`cc-tag ${x.version_no === d.latest.version_no ? 'cc-tag-g' : 'cc-tag-o'}`}
                  >
                    v{x.version_no}
                  </span>
                  <span className="f12 t3">
                    {x.version_no === d.latest.version_no
                      ? t('sk.h.latest')
                      : t(x.version_no === d.latest.version_no - 1 ? 'sk.h.older' : 'sk.h.old')}
                  </span>
                </span>
              ) : (
                <span className="f12 t3">{t('sk.rail.off')}</span>
              )}
            </div>
          ))}
        </div>
        <div className="card sk-card sk-use">
          {tp ? (
            <>
              <div className="wb-mini">
                {t('sk.h.use_title', { n: v.version_no, project: tp.name })}
              </div>
              {candidates.length > 1 ? (
                <div className="row g6 sk-chips">
                  {candidates.map((x) => (
                    <span
                      key={x.project_id}
                      className={`cc-chip${x === tp ? ' is-selected' : ''}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => setTarget(x.project_id)}
                      onKeyDown={(e) => e.key === 'Enter' && setTarget(x.project_id)}
                    >
                      {x.name}
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="f12 t2" style={{ lineHeight: 1.6 }}>
                {tp.applies
                  ? t('sk.h.use_body', {
                      project: tp.name,
                      n: v.version_no,
                      cur: tp.version_no ?? 0,
                    })
                  : t('sk.h.use_body_off', { project: tp.name, n: v.version_no })}
              </div>
              <button
                type="button"
                className="cc-btn cc-btn-pri sk-wide"
                style={{ marginTop: 10 }}
                disabled={busy}
                onClick={() => void enable()}
              >
                {t('sk.h.use_btn', { n: v.version_no, project: tp.name })}
              </button>
            </>
          ) : (
            <div className="f12 t3">{t('sk.h.use_done', { n: v.version_no })}</div>
          )}
          <div className="f12 t3" style={{ marginTop: 8, lineHeight: 1.5 }}>
            {t('sk.h.use_hint')}
          </div>
          {error ? <div className="wb-err">{error}</div> : null}
        </div>
        <div className="card sk-card">
          <div className="wb-mini">{t('sk.h.src')}</div>
          <div className="row g8" style={{ padding: '4px 0' }}>
            <DownloadIcon width={14} height={14} style={{ color: 'var(--text-3)' }} />
            <span className="f13 grow">
              {d.provenance === 'official'
                ? t('sk.h.src.official')
                : t(`sk.h.src.${d.origin?.via ?? 'online'}`, { name: d.origin?.from_name ?? '' })}
            </span>
          </div>
          <div className="f12 t3" style={{ lineHeight: 1.6 }}>
            {[
              d.origin?.file_name,
              t('sk.ver.who', { who: who(v1.created_by), at: shortTime(v1.created_at, t) }),
            ]
              .filter(Boolean)
              .join(' · ')}
            {later.length ? (
              <>
                <br />
                {t('sk.h.src.later', { list: later.join(t('ob.list_sep')) })}
              </>
            ) : null}
          </div>
        </div>
      </aside>
    </>
  );
}

// ---------- import (PC-Skills-导入) ----------

function ImportDialog(p: {
  list: SkillListItem[];
  /** connected platforms whose file links can be read */
  linkSources: string[];
  calls: SkillCalls;
  onClose: () => void;
  onDone: (d: SkillDetail) => void;
}) {
  const t = useT();
  const [via, setVia] = useState<'file' | 'link' | 'paste'>('file');
  const [url, setUrl] = useState('');
  const [linked, setLinked] = useState<(SkillLinkFile & { url: string }) | null>(null);
  const [reading, setReading] = useState(false);
  const [file, setFile] = useState<{ name: string; size: number } | null>(null);
  const [raw, setRaw] = useState('');
  const [form, setForm] = useState<Form>({ name: '', kind: 'coding', description: '', body: '' });
  const [as, setAs] = useState<'new' | 'version'>('new');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const take = (text: string) => {
    setRaw(text);
    const r = readImport(text);
    setForm((f) => ({ ...f, name: r.name, description: r.description }));
  };
  const read = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.(md|markdown|txt)$/i.test(f.name)) return setError(t('sk.imp.bad_file'));
    setError(null);
    setFile({ name: f.name, size: f.size });
    take(await f.text());
  };
  const readLink = async () => {
    const at = url.trim();
    if (!at || reading) return;
    setReading(true);
    setError(null);
    try {
      const f = await p.calls.readLink(at);
      setLinked({ ...f, url: at });
      take(f.text);
      if (!readImport(f.text).name)
        setForm((x) => ({ ...x, name: f.file_name.replace(/\.[^.]+$/, '').slice(0, 40) }));
    } catch (e) {
      setLinked(null);
      setRaw('');
      setError(errText(e));
    } finally {
      setReading(false);
    }
  };
  const masked = useMemo(() => maskSecrets(raw.replace(/\r\n?/g, '\n')), [raw]);
  const similar = useMemo(() => {
    if (!masked.text.trim()) return null;
    let best: { s: SkillListItem; score: number } | null = null;
    for (const s of p.list) {
      if (!s.editable) continue;
      const score = similarity(masked.text, s.draft?.body ?? s.latest.body);
      if (score >= SIMILAR_AT && (!best || score > best.score)) best = { s, score };
    }
    return best?.s ?? null;
  }, [masked.text, p.list]);
  const preview = masked.text.split('\n').slice(0, 6);
  const ready = !!form.name.trim() && !!masked.text.trim();

  const go = async () => {
    setBusy(true);
    setError(null);
    const desc = form.description.trim();
    try {
      if (similar && as === 'version') {
        const cur = await p.calls.detail(similar.id);
        p.onDone(
          await p.calls.saveDraft(similar.id, {
            name: cur.draft?.name ?? cur.name,
            kind: form.kind,
            description: desc || cur.description,
            body: masked.text,
            rev: cur.rev,
          }),
        );
      } else
        p.onDone(
          await p.calls.create({
            name: form.name.trim(),
            kind: form.kind,
            description: desc,
            ...(desc ? { summary: desc.slice(0, 120) } : {}),
            body: masked.text,
            load_mode: 'on_demand',
            draft: true,
            origin:
              via === 'file' && file
                ? { via, file_name: file.name }
                : via === 'link' && linked
                  ? { via, file_name: linked.file_name, url: linked.url }
                  : { via: 'paste' },
          }),
        );
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };

  const size = (n: number) => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);
  return (
    <Dialog
      width={680}
      icon={<DownloadIcon width={16} height={16} />}
      iconClass="sk-imp-ic"
      title={t('sk.imp.title')}
      sub={t('sk.imp.sub')}
      onClose={p.onClose}
      footer={
        <>
          <span className="f12 t3 grow">{t('sk.imp.note')}</span>
          <button type="button" className="cc-btn cc-btn-sec" onClick={p.onClose}>
            {t('sk.imp.cancel')}
          </button>
          <button
            type="button"
            className="cc-btn cc-btn-pri"
            disabled={busy || !ready}
            onClick={() => void go()}
          >
            {t('sk.imp.go')}
          </button>
        </>
      }
    >
      <div className="sk-imp-seg">
        <Seg
          value={via}
          onChange={(k) => {
            setVia(k);
            setError(null);
          }}
          items={[
            { key: 'file', label: t('sk.imp.file') },
            ...(p.linkSources.length
              ? [
                  {
                    key: 'link' as const,
                    label:
                      p.linkSources.length === 1
                        ? t('sk.imp.link', { name: p.linkSources[0]! })
                        : t('sk.imp.link_any'),
                  },
                ]
              : []),
            { key: 'paste', label: t('sk.imp.paste') },
          ]}
        />
      </div>
      {via === 'file' ? (
        <div
          className={`row g10 sk-drop${file ? ' is-read' : ''}`}
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => e.key === 'Enter' && input.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            void read(e.dataTransfer.files[0]);
          }}
        >
          <FileIcon width={18} height={18} style={{ color: 'var(--ink-blue)', flex: 'none' }} />
          <div className="col grow" style={{ minWidth: 0 }}>
            <span className="f13 w6 ell">{file?.name ?? t('sk.imp.pick')}</span>
            {file ? (
              <span className="f12 t3">
                {t('sk.imp.meta', { size: size(file.size), n: raw.split('\n').length })}
              </span>
            ) : null}
          </div>
          {file && raw.trim() ? <span className="cc-tag cc-tag-g">{t('sk.imp.read')}</span> : null}
          <input
            ref={input}
            type="file"
            accept=".md,.markdown,.txt,text/markdown,text/plain"
            hidden
            onChange={(e) => void read(e.target.files?.[0])}
          />
        </div>
      ) : via === 'link' ? (
        <>
          <div className="row g8 sk-link">
            <input
              className="wb-input sk-input grow"
              value={url}
              maxLength={1000}
              placeholder={t('sk.imp.link_ph')}
              aria-label={t('sk.imp.link_ph')}
              onChange={(e) => setUrl(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                e.preventDefault();
                void readLink();
              }}
            />
            <button
              type="button"
              className="cc-btn cc-btn-sec"
              disabled={reading || !url.trim()}
              onClick={() => void readLink()}
            >
              {t(reading ? 'sk.imp.link_reading' : 'sk.imp.link_read')}
            </button>
          </div>
          {linked ? (
            <div className="row g10 sk-drop is-read is-static">
              <LinkIcon width={18} height={18} style={{ color: 'var(--ink-blue)', flex: 'none' }} />
              <div className="col grow" style={{ minWidth: 0 }}>
                <span className="f13 w6 ell">{linked.file_name}</span>
                <span className="f12 t3 ell">
                  {t('sk.imp.link_meta', { path: linked.path, n: raw.split('\n').length })}
                </span>
              </div>
              <span className="cc-tag cc-tag-g">{t('sk.imp.read')}</span>
            </div>
          ) : null}
        </>
      ) : (
        <textarea
          className="wb-field is-well sk-paste"
          value={raw}
          placeholder={t('sk.imp.paste_ph')}
          onChange={(e) => take(e.target.value)}
        />
      )}
      <div className="row g12" style={{ marginTop: 14 }}>
        <label className="col grow" style={{ minWidth: 0 }}>
          <span className="wb-flabel">{t('sk.imp.name')}</span>
          <input
            className="wb-input sk-input"
            value={form.name}
            maxLength={40}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
          />
        </label>
        <div className="col" style={{ width: 200, flex: 'none' }}>
          <span className="wb-flabel">{t('sk.f.kind')}</span>
          <div className="sk-seg">
            <Seg
              size="lg"
              value={form.kind}
              onChange={(k) => setForm({ ...form, kind: k })}
              items={SKILL_KINDS.map((k) => ({
                key: k,
                label: t(`sk.kind.${k}`),
              }))}
            />
          </div>
        </div>
      </div>
      <label className="col" style={{ marginTop: 12 }}>
        <span className="wb-flabel">{t('sk.imp.desc')}</span>
        <input
          className="wb-input sk-input"
          value={form.description}
          maxLength={200}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </label>
      {raw.trim() ? (
        <>
          <div className="row g8" style={{ marginTop: 12 }}>
            <span className="wb-flabel grow" style={{ margin: 0 }}>
              {t('sk.imp.preview')}
            </span>
            <span className="f12 t3">{t('sk.imp.preview_n', { n: preview.length })}</span>
          </div>
          <CodeLines
            lines={preview.map((text, k) => ({
              no: k + 1,
              text,
              kind: masked.lines.includes(k + 1) ? 'mask' : undefined,
            }))}
          />
          {masked.lines.length ? (
            <div className="row g8 f12 sk-warn">
              <WarnIcon width={14} height={14} style={{ flex: 'none' }} />
              <span className="grow">
                {t('sk.imp.masked', {
                  lines: masked.lines.join(t('ob.list_sep')),
                  mask: SECRET_MASK,
                })}
              </span>
            </div>
          ) : null}
          {similar ? (
            <div className="row g10 sk-similar">
              <span className="f13 w6 grow ell">{t('sk.imp.similar', { name: similar.name })}</span>
              <Choice on={as === 'new'} onPick={() => setAs('new')}>
                {t('sk.imp.as_new')}
              </Choice>
              <Choice on={as === 'version'} onPick={() => setAs('version')}>
                {t('sk.imp.as_version', { n: similar.latest.version_no + 1 })}
              </Choice>
            </div>
          ) : null}
        </>
      ) : null}
      {error ? <div className="wb-err">{error}</div> : null}
    </Dialog>
  );
}

const Choice = (p: { on: boolean; onPick: () => void; children: ReactNode }) => (
  <span
    className="row g6 f13 sk-choice"
    role="radio"
    aria-checked={p.on}
    tabIndex={0}
    onClick={p.onPick}
    onKeyDown={(e) => e.key === 'Enter' && p.onPick()}
  >
    <span className={`cc-radio${p.on ? ' is-checked' : ''}`} aria-hidden />
    {p.children}
  </span>
);

// ---------- the page ----------

export function SkillsPage(p: { calls: SkillCalls; ai: SkillAi }) {
  const t = useT();
  const { calls } = p;
  const [list, setList] = useState<SkillList | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [mode, setMode] = useState<'edit' | 'history'>('edit');
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // the editor's unsaved state, for the rail's 「确认启用」
  const editor = useRef<EditorHandle | null>(null);
  const [dirty, setDirty] = useState(false);
  // the text in the editor, for the suggestion card's diff
  const [body, setBody] = useState('');
  const register = useCallback((h: EditorHandle, d: boolean) => {
    editor.current = h;
    setDirty(d);
    setBody(h.form().body);
  }, []);
  const written = !!body.trim();
  // AI 帮你改: the person's topic about the open Skill; suggestions put aside stay aside while it is open
  const [dropped, setDropped] = useState<Set<number>>(new Set());
  const dropAi = () => setDropped(new Set());

  const loadList = useCallback(
    () =>
      calls.list().then(
        (l) => {
          setList(l);
          setError(null);
          return l;
        },
        (e: unknown) => {
          setError(errText(e));
          return null;
        },
      ),
    [calls],
  );
  useEffect(() => {
    void loadList().then((l) => {
      // open one's own first Skill; with none, the page shows the empty state
      if (l)
        setSelected((cur) => cur ?? l.items.find((x) => x.provenance !== 'official')?.id ?? null);
    });
  }, [loadList]);

  const openId = useRef(selected);
  openId.current = selected;
  useEffect(() => {
    if (!selected || selected === NEW) return setDetail(null);
    setDetail(null);
    calls.detail(selected).then(
      (d) => (openId.current === d.id ? setDetail(d) : undefined),
      (e: unknown) => setError(errText(e)),
    );
  }, [calls, selected]);

  const pick = (id: string) => {
    setSelected(id);
    setMode('edit');
    setDirty(false);
    dropAi();
  };
  const landed = (d: SkillDetail) => {
    setDetail(d);
    void loadList();
  };
  const opened = (d: SkillDetail) => {
    setImporting(false);
    void loadList();
    setSelected(d.id);
    setDetail(d);
    setMode('edit');
    setDirty(false);
    dropAi();
  };
  const about: AiAbout | null = selected && selected !== NEW ? { skill_id: selected } : null;
  const topic = useAboutTopic(p.ai.calls, p.ai.live, about);
  // the draft is saved first (a new Skill kept as one), so the AI reads what is on screen
  const askAi = async (text: string) => {
    const h = editor.current;
    if (!h) return;
    const d = !detail ? await h.create() : dirty ? await h.save() : detail;
    if (!d) throw new Error(t('sk.ai.save_failed'));
    await topic.ask(text, [{ kind: 'skill', skill_id: d.id, rev: d.rev }], { skill_id: d.id });
  };

  const items = list?.items ?? [];
  const left = (
    <SkillListPanel
      list={list}
      filter={filter}
      onFilter={setFilter}
      selected={selected}
      onSelect={pick}
      onNew={() => pick(NEW)}
      onImport={() => setImporting(true)}
    />
  );
  const dialog = importing ? (
    <ImportDialog
      list={items}
      linkSources={list?.link_sources ?? []}
      calls={calls}
      onClose={() => setImporting(false)}
      onDone={opened}
    />
  ) : null;

  const builtins = items.filter((x) => x.provenance === 'official');
  if (!selected && list && builtins.length === items.length)
    return (
      <>
        {left}
        <SkillsEmpty
          builtins={builtins.length}
          onNew={() => pick(NEW)}
          onImport={() => setImporting(true)}
          onCopy={() => builtins[0] && pick(builtins[0].id)}
        />
        {dialog}
      </>
    );

  if (selected !== NEW && !detail)
    return (
      <>
        {left}
        <main className="glass panel col grow wb-main wb-empty">
          {error ? <div className="f13 wb-err">{error}</div> : null}
        </main>
        <aside className="glass panel col wb-rail" />
        {dialog}
      </>
    );

  if (detail && mode === 'history')
    return (
      <>
        {left}
        <SkillHistory
          key={detail.id}
          detail={detail}
          calls={calls}
          onBack={() => setMode('edit')}
          onDone={landed}
        />
        {dialog}
      </>
    );

  return (
    <>
      {left}
      <SkillEditor
        key={detail?.id ?? NEW}
        detail={detail}
        list={items}
        calls={calls}
        onSaved={landed}
        onCreated={opened}
        onCopied={opened}
        onHistory={() => setMode('history')}
        register={register}
      />
      <EditorRail
        key={`rail-${detail?.id ?? NEW}`}
        detail={detail}
        list={items}
        calls={calls}
        dirty={dirty}
        saveFirst={() => editor.current?.save() ?? Promise.resolve(detail)}
        onDone={landed}
        onHistory={() => setMode('history')}
        ai={
          !detail || detail.editable ? (
            <SkillAiCard
              topic={topic}
              skillId={detail?.id ?? null}
              empty={!written}
              body={body}
              rev={detail?.rev ?? null}
              dropped={dropped}
              onAsk={askAi}
              onTake={(s) => editor.current?.apply(s)}
              onDrop={(id) => setDropped((x) => new Set(x).add(id))}
              onOpenTopic={p.ai.onOpenTopic}
            />
          ) : null
        }
      />
      {dialog}
    </>
  );
}
