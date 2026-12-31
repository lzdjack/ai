// submit_triage 的分诊专用校验与标准分诊卡装配（docs/06 §16.18.5、§16.18.6、§16.18.13）：
// - 模型交的每个值都在枚举、空间配置或本回合工具返回名单里核对；
// - 负责人只能从本回合 suggest_assignees 的候选里挑，已有负责人时不能交；
// - 标签去未知项、quote 不在原文里去掉、rule_id 不在生效规则里去掉、similar 不在 find_similar_tickets 里去掉；
// - source 必须是本回合成功的非自身工具调用；
// - card 可选；交了也要过 ui-spec 通用校验且与 fields 一致，不一致则回退到系统拼的标准卡。
import {
  INFO_REQUEST_KEYS,
  TRIAGE_CONFIDENCES,
  TRIAGE_FIELD_KEYS,
  type InfoRequestKey,
  type TriageConfidence,
  type TriageFieldKey,
} from '@cloudcraft/core-protocol';
import { checkSpec, plain, type UiCalls, type UiElement, type UiSpec } from '@cloudcraft/ui-spec';
import type { StoredTriageSuggestion } from '../db/schema/triage.ts';

export const TRIAGE_SEVERITIES = ['P0', 'P1', 'P2', 'P3'] as const;
export type TriageSeverity = (typeof TRIAGE_SEVERITIES)[number];

export const SUBMIT_TRIAGE_TOOL = 'submit_triage';
export const SUGGEST_ASSIGNEES_TOOL = 'suggest_assignees';
export const FIND_SIMILAR_TOOL = 'find_similar_tickets';

const SUMMARY_MAX = 120;
const REASON_MAX = 80;
const QUOTE_MAX = 60;
const SIMILAR_NOTE_MAX = 60;
const SIMILAR_MAX = 3;
const LABELS_PICK_MAX = 3;

export interface SimilarCandidate {
  ticketNo: string;
  title: string;
}

export interface CheckedTriageSuggestion extends StoredTriageSuggestion {
  source: string;
  displayValue: string | string[];
  currentDisplay: string | string[] | null;
}

export interface CheckedSimilarItem {
  ticket_id: string;
  ticket_no: string;
  title: string;
  note: string;
  source: string;
}

export interface TriageCurrentValues {
  project: string;
  kind: string;
  severity: string;
  assignee: string | null;
  labels: string[];
}

export interface TriageCurrentDisplay {
  project: string;
  kind: string;
  severity: string;
  assignee: string | null;
  labels: string[];
}

export interface TriageCheckContext {
  calls: UiCalls;
  activeProjects: ReadonlyMap<string, string>;
  configuredLabels: readonly string[];
  enabledAskKeys: ReadonlySet<InfoRequestKey>;
  activeRuleIds: ReadonlySet<string>;
  ticketHasAssignee: boolean;
  currentValues: TriageCurrentValues;
  currentDisplay: TriageCurrentDisplay;
  /** 历史分诊已采纳 / 改过 / 撤销过的字段，再分诊时不再出建议 */
  lockedKeys: ReadonlySet<TriageFieldKey>;
  /** 原始工单文本（标题、正文、复现步骤、原单评论），用于逐字校验 quote */
  rawTicketText: string;
  /** 本回合 suggest_assignees 返回的候选：userId → 显示名 */
  suggestedAssignees: ReadonlyMap<string, string>;
  /** 本回合 find_similar_tickets 返回过的相似单：ticketId → { ticketNo, title } */
  foundSimilarTickets: ReadonlyMap<string, SimilarCandidate>;
  fieldLabels: Record<TriageFieldKey, string>;
  /** 还能选的几种：编号 → 名字 */
  kinds: ReadonlyMap<string, string>;
  similarTitle: string;
  cardTitle: string;
}

export type TriageCheckResult =
  | {
      ok: true;
      summary: string;
      suggestions: CheckedTriageSuggestion[];
      missingKeys: InfoRequestKey[];
      similar: CheckedSimilarItem[];
      card: UiSpec;
    }
  | { ok: false; errors: string[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** 解析工具返回里的 JSON（兼容 <material> 包裹和末尾 [call id: ...] 行） */
export function parseToolJson(text: string): Record<string, unknown> | null {
  const withoutCallId = text.replace(/\n\[call id: [^\]]+\]\s*$/, '').trim();
  const fenced = /<material(?:\s[^>]*)?>\s*([\s\S]*?)\s*<\/material>/i.exec(withoutCallId);
  const body = (fenced ? fenced[1]! : withoutCallId).trim();
  try {
    const parsed = JSON.parse(body) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 从本回合成功的 suggest_assignees 工具输出里提取系统算出的候选负责人（06 §16.18.5、§16.18.15 第 5 条） */
export function extractSuggestedAssignees(calls: UiCalls): Map<string, string> {
  const out = new Map<string, string>();
  for (const c of calls.values()) {
    if (!c.ok || c.tool !== SUGGEST_ASSIGNEES_TOOL) continue;
    const json = parseToolJson(c.text);
    const list = json?.candidates;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item)) continue;
      if (typeof item.user_id === 'string' && item.user_id) {
        out.set(
          item.user_id,
          typeof item.name === 'string' && item.name ? item.name : item.user_id,
        );
      }
    }
  }
  return out;
}

/** 从本回合成功的 find_similar_tickets 工具输出里提取相似单（06 §16.18.5） */
export function extractFoundSimilarTickets(calls: UiCalls): Map<string, SimilarCandidate> {
  const out = new Map<string, SimilarCandidate>();
  for (const c of calls.values()) {
    if (!c.ok || c.tool !== FIND_SIMILAR_TOOL) continue;
    const json = parseToolJson(c.text);
    const list = json?.tickets;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!isRecord(item)) continue;
      if (typeof item.ticket_id === 'string' && item.ticket_id) {
        out.set(item.ticket_id, {
          ticketNo: typeof item.ticket_no === 'string' ? item.ticket_no : item.ticket_id,
          title: typeof item.title === 'string' ? item.title : '',
        });
      }
    }
  }
  return out;
}

/** 比较某一项建议值与工单现值是否一致（标签不计顺序） */
export function isSameFieldValue(
  key: TriageFieldKey,
  suggested: string | string[],
  current: string | string[] | null,
): boolean {
  if (key === 'labels') {
    if (!Array.isArray(suggested) || !Array.isArray(current)) return false;
    const a = [...new Set(suggested)].sort();
    const b = [...new Set(current)].sort();
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return typeof suggested === 'string' && suggested === current;
}

function checkSourceCall(
  source: unknown,
  calls: UiCalls,
  where: string,
  errors: string[],
): string | null {
  if (typeof source !== 'string' || !source.trim()) {
    errors.push(`${where}.source: must cite a tool call id from this turn`);
    return null;
  }
  const id = source.trim();
  const c = calls.get(id);
  if (!c || c.tool === SUBMIT_TRIAGE_TOOL) {
    errors.push(`${where}.source: "${id}" is not a tool call of this turn`);
    return null;
  }
  if (!c.ok) {
    errors.push(`${where}.source: call "${id}" failed and cannot be cited`);
    return null;
  }
  return id;
}

/** 按结构化分诊结果拼标准 suggestion 卡，并走一遍 ui-spec 通用校验 */
export function buildTriageCard(
  data: {
    summary: string;
    suggestions: readonly CheckedTriageSuggestion[];
    similar: readonly CheckedSimilarItem[];
    missingKeys: readonly InfoRequestKey[];
  },
  ctx: Pick<TriageCheckContext, 'calls' | 'fieldLabels' | 'similarTitle' | 'cardTitle'>,
): UiSpec {
  const elements: Record<string, UiElement> = {};
  const children: string[] = [];

  elements.summary = { type: 'text', props: { text: data.summary } };
  children.push('summary');

  data.suggestions.forEach((s, idx) => {
    const id = `f_${idx + 1}`;
    const props: Record<string, unknown> = {
      key: s.key,
      label: ctx.fieldLabels[s.key],
      current: s.currentDisplay,
      value: s.displayValue,
      reason: s.reason,
      confidence: s.confidence,
      source: s.source,
    };
    if (s.quote) props.quote = s.quote;
    if (s.rule_id) props.rule_id = s.rule_id;
    elements[id] = { type: 'field', props };
    children.push(id);
  });

  if (data.similar.length > 0) {
    elements.similar = {
      type: 'list',
      props: {
        title: ctx.similarTitle,
        items: data.similar.map((x) => ({
          title: `${x.ticket_no} ${x.title}`.trim().slice(0, 80),
          sub: x.note,
          ref: `ticket:${x.ticket_no}`,
          source: x.source,
        })),
      },
    };
    children.push('similar');
  }

  if (data.missingKeys.length > 0) {
    elements.missing = {
      type: 'missing',
      props: { keys: [...data.missingKeys] },
    };
    children.push('missing');
  }

  const raw: UiSpec = {
    root: 's',
    elements: {
      s: { type: 'suggestion', props: { title: ctx.cardTitle }, children },
      ...elements,
    },
  };
  const checked = checkSpec(raw, {
    occasion: 'suggestion',
    calls: ctx.calls,
    tools: new Set(),
    self: SUBMIT_TRIAGE_TOOL,
  });
  return checked.ok ? checked.spec : raw;
}

/** 核对模型自交的 card 是否和校验后的 fields、missing 一致；不一致回退到系统拼卡（06 §16.18.6） */
function cardMatchesFields(
  spec: UiSpec,
  suggestions: readonly CheckedTriageSuggestion[],
  missingKeys: readonly InfoRequestKey[],
): boolean {
  const root = spec.elements[spec.root];
  if (!root || root.type !== 'suggestion') return false;
  const children = root.children ?? [];
  const fieldEls = children
    .map((id) => spec.elements[id])
    .filter((el): el is UiElement => el?.type === 'field');
  if (fieldEls.length !== suggestions.length) return false;
  const byKey = new Map(suggestions.map((s) => [s.key, s]));
  for (const el of fieldEls) {
    const p = el.props as Record<string, unknown>;
    const s = byKey.get(p.key as TriageFieldKey);
    if (!s) return false;
    const rawMatch = isSameFieldValue(s.key, p.value as string | string[], s.value);
    const displayMatch = isSameFieldValue(s.key, p.value as string | string[], s.displayValue);
    if (!rawMatch && !displayMatch) return false;
    if (p.confidence !== s.confidence) return false;
    if (p.source !== s.source) return false;
    if ((p.rule_id ?? undefined) !== (s.rule_id ?? undefined)) return false;
  }
  const missingEls = children
    .map((id) => spec.elements[id])
    .filter((el): el is UiElement => el?.type === 'missing');
  if (missingKeys.length === 0) {
    if (missingEls.length > 0) return false;
  } else {
    if (missingEls.length !== 1) return false;
    const cardKeys = (missingEls[0]!.props as { keys?: string[] }).keys ?? [];
    const a = [...cardKeys].sort();
    const b = [...missingKeys].sort();
    if (a.length !== b.length || !a.every((v, i) => v === b[i])) return false;
  }
  return true;
}

/** 校验 submit_triage 的完整参数（06 §16.18.5、§16.18.6） */
export function checkTriageSubmission(raw: unknown, ctx: TriageCheckContext): TriageCheckResult {
  if (!isRecord(raw)) return { ok: false, errors: ['submission must be an object'] };
  const errors: string[] = [];

  // 1. summary
  let summary = '';
  if (typeof raw.summary !== 'string') {
    errors.push('summary: must be a non-empty string');
  } else {
    summary = plain(raw.summary);
    if (!summary) errors.push('summary: must not be empty');
    else if (summary.length > SUMMARY_MAX)
      errors.push(`summary: at most ${SUMMARY_MAX} characters, got ${summary.length}`);
  }

  // 2. fields
  const suggestions: CheckedTriageSuggestion[] = [];
  if (!Array.isArray(raw.fields)) {
    errors.push('fields: must be an array');
  } else {
    if (raw.fields.length > TRIAGE_FIELD_KEYS.length)
      errors.push(`fields: at most ${TRIAGE_FIELD_KEYS.length} items`);
    const seenKeys = new Set<string>();
    const labelSet = new Set(ctx.configuredLabels);

    raw.fields.forEach((item, idx) => {
      const at = `fields.${idx}`;
      if (!isRecord(item)) {
        errors.push(`${at}: must be an object`);
        return;
      }
      const key = item.key;
      if (typeof key !== 'string' || !(TRIAGE_FIELD_KEYS as readonly string[]).includes(key)) {
        errors.push(`${at}.key: must be one of ${TRIAGE_FIELD_KEYS.join(', ')}`);
        return;
      }
      const fieldKey = key as TriageFieldKey;
      if (seenKeys.has(fieldKey)) {
        errors.push(`${at}.key: duplicate field "${fieldKey}"`);
        return;
      }
      seenKeys.add(fieldKey);

      const source = checkSourceCall(item.source, ctx.calls, at, errors);

      let reason = '';
      if (typeof item.reason !== 'string') {
        errors.push(`${at}.reason: must be a non-empty string`);
      } else {
        reason = plain(item.reason);
        if (!reason) errors.push(`${at}.reason: must not be empty`);
        else if (reason.length > REASON_MAX)
          errors.push(`${at}.reason: at most ${REASON_MAX} characters`);
      }

      const conf = item.confidence;
      if (typeof conf !== 'string' || !(TRIAGE_CONFIDENCES as readonly string[]).includes(conf)) {
        errors.push(`${at}.confidence: must be one of ${TRIAGE_CONFIDENCES.join(', ')}`);
      }

      // quote：必须在原文里一字不差找得到，否则去掉但不拒收
      let quote: string | undefined;
      if (typeof item.quote === 'string' && item.quote.trim()) {
        const rawQuote = item.quote.trim();
        if (rawQuote.length <= QUOTE_MAX && ctx.rawTicketText.includes(rawQuote)) {
          const cleanedQuote = plain(rawQuote);
          if (cleanedQuote && cleanedQuote.length <= QUOTE_MAX) quote = cleanedQuote;
        }
      }

      // rule_id：必须是生效中的规则，否则去掉但不拒收
      let ruleId: string | undefined;
      if (typeof item.rule_id === 'string' && ctx.activeRuleIds.has(item.rule_id.trim())) {
        ruleId = item.rule_id.trim();
      }

      // 已在历史分诊里被采纳 / 改过 / 撤销过的字段不再出建议
      if (ctx.lockedKeys.has(fieldKey)) return;

      let value: string | string[] | null = null;
      let displayValue: string | string[] | null = null;

      switch (fieldKey) {
        case 'project': {
          if (typeof item.value !== 'string' || !ctx.activeProjects.has(item.value)) {
            const allowed = [...ctx.activeProjects.keys()].join(', ');
            errors.push(
              `${at}.value: project "${String(item.value)}" is not an active project in this workspace (allowed: ${allowed || 'none'})`,
            );
          } else {
            value = item.value;
            displayValue = ctx.activeProjects.get(item.value)!;
          }
          break;
        }
        case 'kind': {
          const said = typeof item.value === 'string' ? item.value.trim() : '';
          const k = [...ctx.kinds].find(([id, name]) => id === said || name === said);
          if (!k) {
            const allowed = [...ctx.kinds].map(([id, name]) => `${id} (${plain(name)})`).join(', ');
            errors.push(`${at}.value: kind must be one of ${allowed}`);
          } else [value, displayValue] = k;
          break;
        }
        case 'severity': {
          if (
            typeof item.value !== 'string' ||
            !(TRIAGE_SEVERITIES as readonly string[]).includes(item.value)
          ) {
            errors.push(`${at}.value: severity must be one of ${TRIAGE_SEVERITIES.join(', ')}`);
          } else {
            value = item.value;
            displayValue = item.value;
          }
          break;
        }
        case 'assignee': {
          if (ctx.ticketHasAssignee) {
            errors.push(`${at}.key: ticket already has an assignee; omit "assignee" from fields`);
          } else if (typeof item.value !== 'string' || !ctx.suggestedAssignees.has(item.value)) {
            const allowed = [...ctx.suggestedAssignees.keys()].join(', ');
            errors.push(
              `${at}.value: assignee "${String(item.value)}" is not in suggest_assignees candidates from this turn (allowed: ${allowed || 'none — call suggest_assignees first'})`,
            );
          } else {
            value = item.value;
            displayValue = ctx.suggestedAssignees.get(item.value)!;
          }
          break;
        }
        case 'labels': {
          if (!Array.isArray(item.value) || !item.value.every((v) => typeof v === 'string')) {
            errors.push(`${at}.value: labels must be an array of strings`);
          } else {
            // 去掉不在配置里的标签，最多保留 3 个，不拒收
            const picked: string[] = [];
            const seen = new Set<string>();
            for (const rawLabel of item.value) {
              const l = plain(rawLabel);
              if (l && labelSet.has(l) && !seen.has(l)) {
                seen.add(l);
                picked.push(l);
                if (picked.length >= LABELS_PICK_MAX) break;
              }
            }
            if (picked.length === 0) return;
            value = picked;
            displayValue = picked;
          }
          break;
        }
      }

      if (value !== null && displayValue !== null && source && reason) {
        const previous = ctx.currentValues[fieldKey];
        const currentDisplay = ctx.currentDisplay[fieldKey];
        const sameAsCurrent = isSameFieldValue(fieldKey, value, previous);
        suggestions.push({
          key: fieldKey,
          value,
          reason,
          ...(quote ? { quote } : {}),
          confidence: conf as TriageConfidence,
          ...(ruleId ? { rule_id: ruleId } : {}),
          previous,
          same_as_current: sameAsCurrent,
          source,
          displayValue,
          currentDisplay,
        });
      }
    });
  }

  // 3. similar
  const similar: CheckedSimilarItem[] = [];
  if (!Array.isArray(raw.similar)) {
    errors.push('similar: must be an array');
  } else {
    if (raw.similar.length > SIMILAR_MAX) errors.push(`similar: at most ${SIMILAR_MAX} items`);
    const seenSim = new Set<string>();
    raw.similar.forEach((item, idx) => {
      const at = `similar.${idx}`;
      if (!isRecord(item)) {
        errors.push(`${at}: must be an object`);
        return;
      }
      const source = checkSourceCall(item.source, ctx.calls, at, errors);
      if (typeof item.ticket_id !== 'string' || !item.ticket_id.trim()) {
        errors.push(`${at}.ticket_id: must be a non-empty string`);
        return;
      }
      const note = typeof item.note === 'string' ? plain(item.note) : '';
      if (!note || note.length > SIMILAR_NOTE_MAX) {
        errors.push(`${at}.note: must be 1 to ${SIMILAR_NOTE_MAX} characters`);
        return;
      }
      const ticketId = item.ticket_id.trim();
      // 不在本回合 find_similar_tickets 返回里的直接去掉，不拒收
      const matched = ctx.foundSimilarTickets.get(ticketId);
      if (!matched || seenSim.has(ticketId)) return;
      seenSim.add(ticketId);
      if (source) {
        similar.push({
          ticket_id: ticketId,
          ticket_no: matched.ticketNo,
          title: matched.title,
          note,
          source,
        });
      }
    });
  }

  // 4. missing
  const missingKeys: InfoRequestKey[] = [];
  if (!Array.isArray(raw.missing)) {
    errors.push('missing: must be an array');
  } else {
    const seenMissing = new Set<InfoRequestKey>();
    raw.missing.forEach((item, idx) => {
      if (typeof item !== 'string' || !(INFO_REQUEST_KEYS as readonly string[]).includes(item)) {
        errors.push(`missing.${idx}: must be one of ${INFO_REQUEST_KEYS.join(', ')}`);
        return;
      }
      const key = item as InfoRequestKey;
      if (!ctx.enabledAskKeys.has(key)) {
        errors.push(
          `missing.${idx}: "${key}" is turned off in team agent settings (enabled: ${[...ctx.enabledAskKeys].join(', ') || 'none'})`,
        );
        return;
      }
      if (!seenMissing.has(key)) {
        seenMissing.add(key);
        missingKeys.push(key);
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors };

  // 5. card：模型交了就走通用校验且核对与 fields 一致；不交或不一致时用系统拼标准卡
  let card: UiSpec | null = null;
  if (raw.card !== undefined && raw.card !== null) {
    const checked = checkSpec(raw.card, {
      occasion: 'suggestion',
      calls: ctx.calls,
      tools: new Set(),
      self: SUBMIT_TRIAGE_TOOL,
    });
    if (checked.ok && cardMatchesFields(checked.spec, suggestions, missingKeys)) {
      card = checked.spec;
    }
  }
  if (!card) {
    card = buildTriageCard({ summary, suggestions, similar, missingKeys }, ctx);
  }

  return { ok: true, summary, suggestions, missingKeys, similar, card };
}
