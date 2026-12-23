// 指定项目 of a report whose field value no rule takes (06 §4.8 item 8; 01 §10.19; design
// PC-自定义字段-各种状态, 3): take it into a project, and if wanted let that project's rule take the
// value from now on.
import type {
  ProjectRow,
  TriggerRow,
  UncoveredValue,
  UnmatchedItemRow,
} from '@cloudcraft/core-protocol';
import { CheckIcon, Pick, useT } from '@cloudcraft/ui-kit';
import { useState } from 'react';
import { FieldModal, FieldNote } from './source-fields.tsx';

type Translate = ReturnType<typeof useT>;

/** 所属模块「营销」、没填业务线 */
export const uncoveredText = (t: Translate, vs: UncoveredValue[]) =>
  vs
    .map((v) =>
      v.id
        ? t('ik.res.value', { field: v.name, v: v.text || v.id })
        : t('ik.res.empty', { field: v.name }),
    )
    .join(t('ik.sep'));

export function AssignDialog(p: {
  item: UnmatchedItemRow;
  projects: ProjectRow[];
  /** the connector's rules; empty when the caller may not see them */
  rules: TriggerRow[];
  /** how many of today's reports wait for the same value */
  today: number;
  onAssign: (projectId: string, remember?: { key: string; id: string }) => void;
  onArchive: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const { item, rules } = p;
  // where the report's platform condition already leads first
  const first = (x: ProjectRow) => (item.candidate_project_ids.includes(x.id) ? 0 : 1);
  const projects = [...p.projects].sort((a, b) => first(a) - first(b));
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [keep, setKeep] = useState(false);
  const project = projects.find((x) => x.id === projectId);
  // only a condition the rule already has can take one more value
  const conditions = rules.find((r) => r.project_id === projectId)?.field_conditions ?? [];
  const value = item.uncovered.find((v) =>
    conditions.some((c) => c.key === v.key && !c.values.some((x) => x.id === v.id)),
  );
  return (
    <FieldModal title={t('ik.assign.title')} onClose={p.onClose} className="wb-dlg sf-inuse">
      <div className="f12 t2 ell" title={item.title}>
        <span className="mono w6">{item.key}</span> {item.title}
      </div>
      <div className="row g10" style={{ marginTop: 10 }}>
        <Pick
          style={{ flex: 1, minWidth: 0 }}
          className=""
          value={projectId}
          label={t('ik.assign.title')}
          options={projects.map((x) => [x.id, x.name] as const)}
          onChange={setProjectId}
        />
        <button
          type="button"
          className="cc-btn cc-btn-pri"
          disabled={!project}
          onClick={() =>
            p.onAssign(projectId, keep && value ? { key: value.key, id: value.id } : undefined)
          }
        >
          {t('ik.assign.go')}
        </button>
      </div>
      {value ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={keep}
          className="row g8 ob-lnk ik-keep"
          onClick={() => setKeep(!keep)}
        >
          <span className={`cc-checkbox${keep ? ' is-checked' : ''}`}>
            {keep ? <CheckIcon width={11} height={11} strokeWidth={3} /> : null}
          </span>
          <span className="f12 t2">
            {value.id
              ? t('ik.assign.keep', {
                  field: value.name,
                  v: value.text || value.id,
                  project: project!.name,
                })
              : t('ik.assign.keep_empty', { field: value.name, project: project!.name })}
          </span>
        </button>
      ) : null}
      <div style={{ marginTop: 12 }}>
        <FieldNote>
          {t('ik.assign.note', { what: uncoveredText(t, item.uncovered), n: p.today })}
        </FieldNote>
      </div>
      <button
        type="button"
        className="ob-lnk f12 t3"
        style={{ marginTop: 12 }}
        onClick={p.onArchive}
      >
        {t('ik.assign.archive')}
      </button>
    </FieldModal>
  );
}
