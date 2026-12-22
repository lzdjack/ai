// 模拟 Jira 的 JQL 子集（07 §5.1「只支持我们用到的语法」）。
// 支持：AND / OR / NOT / 括号；字段 project、key、status、issuetype、priority、assignee、reporter、
//   updated、created 的 = != > >= < <= 与 in / not in；status CHANGED TO "<值>" [AFTER "<时间>"]；
//   末尾 ORDER BY 忽略。
// 状态由调用方换成编号再比（写原名或编号都行，见 index.ts）。时间按查询人的时区解释（和真实 Jira 一样，
//   这里的账号都在上海时区），格式 yyyy/MM/dd HH:mm、yyyy-MM-dd HH:mm 或 yyyy-MM-dd。

export interface JqlIssue {
  key: string;
  project: string;
  /** 状态编号 */
  status: string;
  issuetype: string;
  priority: string;
  assignee: string | null;
  reporter: string | null;
  updated: string;
  created: string;
  /** 状态变更历史：进入哪个状态（编号）、什么时候 */
  statusChanges: { to: string; at: string }[];
}

type Node =
  | { t: 'and' | 'or'; a: Node; b: Node }
  | { t: 'not'; a: Node }
  | { t: 'cmp'; field: string; op: string; values: string[] }
  | { t: 'changed'; to: string[]; after: string | null };

export class JqlError extends Error {}

function tokenize(src: string): string[] {
  const out: string[] = [];
  const re = /\s*(?:("(?:[^"\\]|\\.)*")|(!=|>=|<=|=|>|<|\(|\)|,)|([^\s"(),=!<>]+))\s*/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new JqlError(`无法解析：${src.slice(pos)}`);
    out.push((m[1] ?? m[2] ?? m[3])!);
    pos = re.lastIndex;
  }
  return out;
}

const unquote = (s: string) => (s.startsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s);

export function parseJql(src: string, statusId: (v: string) => string): Node | null {
  const body = src.replace(/\s+order\s+by\s+.*$/i, '').trim();
  if (!body) return null;
  const tk = tokenize(body);
  let i = 0;
  const peek = () => tk[i]?.toUpperCase();
  const next = () => {
    const v = tk[i++];
    if (v === undefined) throw new JqlError('JQL 不完整');
    return v;
  };
  const expect = (v: string) => {
    if (next().toUpperCase() !== v) throw new JqlError(`缺少 ${v}`);
  };
  const values = () => {
    expect('(');
    const vs = [unquote(next())];
    while (peek() === ',') {
      next();
      vs.push(unquote(next()));
    }
    expect(')');
    return vs;
  };
  const cmp = (field: string, op: string, vs: string[]): Node => ({
    t: 'cmp',
    field,
    op,
    values: field === 'status' ? vs.map(statusId) : vs,
  });
  const clause = (): Node => {
    const field = next().toLowerCase();
    if (peek() === 'CHANGED') {
      next();
      expect('TO');
      const to = peek() === '(' ? values() : [unquote(next())];
      let after: string | null = null;
      if (peek() === 'AFTER') {
        next();
        after = unquote(next());
      }
      if (field !== 'status') throw new JqlError('CHANGED 只支持 status');
      return { t: 'changed', to: to.map(statusId), after };
    }
    if (peek() === 'IN') {
      next();
      return cmp(field, 'in', values());
    }
    if (peek() === 'NOT') {
      next();
      expect('IN');
      return cmp(field, 'not in', values());
    }
    const op = next();
    if (!['=', '!=', '>', '>=', '<', '<='].includes(op)) throw new JqlError(`不支持的运算 ${op}`);
    return cmp(field, op, [unquote(next())]);
  };
  const unary = (): Node => {
    if (peek() === '(') {
      next();
      const n = or();
      expect(')');
      return n;
    }
    if (peek() === 'NOT') {
      next();
      return { t: 'not', a: unary() };
    }
    return clause();
  };
  const and = (): Node => {
    let n = unary();
    while (peek() === 'AND') {
      next();
      n = { t: 'and', a: n, b: unary() };
    }
    return n;
  };
  const or = (): Node => {
    let n = and();
    while (peek() === 'OR') {
      next();
      n = { t: 'or', a: n, b: and() };
    }
    return n;
  };
  const n = or();
  if (i < tk.length) throw new JqlError(`多余的内容：${tk.slice(i).join(' ')}`);
  return n;
}

function time(v: string): number {
  const m = /^(\d{4})[/-](\d{2})[/-](\d{2})(?:\s+(\d{2}):(\d{2}))?$/.exec(v.trim());
  if (!m) throw new JqlError(`时间格式不对：${v}`);
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0) - 8, +(m[5] ?? 0));
}

const FIELDS: Record<string, (x: JqlIssue) => string | null> = {
  project: (x) => x.project,
  key: (x) => x.key,
  status: (x) => x.status,
  issuetype: (x) => x.issuetype,
  type: (x) => x.issuetype,
  priority: (x) => x.priority,
  assignee: (x) => x.assignee,
  reporter: (x) => x.reporter,
};

export function matches(n: Node | null, x: JqlIssue): boolean {
  if (!n) return true;
  switch (n.t) {
    case 'and':
      return matches(n.a, x) && matches(n.b, x);
    case 'or':
      return matches(n.a, x) || matches(n.b, x);
    case 'not':
      return !matches(n.a, x);
    case 'changed': {
      const after = n.after ? time(n.after) : -Infinity;
      return x.statusChanges.some((c) => n.to.includes(c.to) && Date.parse(c.at) > after);
    }
    case 'cmp': {
      if (n.field === 'updated' || n.field === 'created') {
        const v = Date.parse(n.field === 'updated' ? x.updated : x.created);
        const w = time(n.values[0]!);
        return { '=': v === w, '!=': v !== w, '>': v > w, '>=': v >= w, '<': v < w, '<=': v <= w }[
          n.op
        ]!;
      }
      const get = FIELDS[n.field];
      if (!get) throw new JqlError(`不支持的字段 ${n.field}`);
      const v = (get(x) ?? '').toLowerCase();
      const vs = n.values.map((s) => s.toLowerCase());
      if (n.op === 'in' || n.op === '=') return vs.includes(v);
      if (n.op === 'not in' || n.op === '!=') return !vs.includes(v);
      throw new JqlError(`${n.field} 不支持 ${n.op}`);
    }
  }
}
