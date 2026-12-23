// 模拟 Jira（07 §5.1）。依据：Jira Server / Data Center REST API v2
//   https://docs.atlassian.com/software/jira/docs/api/REST/9.12.0/ 。只做收单连接器用到的子集：
//   当前账号、项目列表、JQL 搜索（带变更历史）、单个工单、状态流转、字段列表和建单元数据（自定义字段及其选项）；
//   控制台另有建单、改状态、加用户、加改删自定义字段。
// 认证、状态译名和查询时区照真实的 Server 8.3.2 做（06 §4）：认证用个人访问令牌（Authorization: Bearer <PAT>，Jira 8.14 起支持）
//   或用户名加密码（Authorization: Basic，更早的版本只有这种）；
//   假设：工作流不限制流转（任意状态之间都能转）；状态、类型、优先级取值是种子数据里的这几种。
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { StateStore } from '../state.ts';
import { JqlError, matches, parseJql } from './jql.ts';

export interface JiraUser {
  /** Server 的 key（稳定、改名不变），连接器拿它当外部身份 */
  key: string;
  name: string;
  displayName: string;
  emailAddress: string;
  /** 有令牌的是接入账号 */
  token: string | null;
  /** 用户名加密码登录用；没有密码的账号不能这样登录 */
  password: string | null;
}

export interface JiraProject {
  id: string;
  key: string;
  name: string;
}

/** 自定义字段的几种类型：接口报文里 schema.type / schema.custom 的写法和值的形状都不一样 */
const FIELD_KINDS = {
  select: { type: 'option', custom: 'select' },
  multiselect: { type: 'array', items: 'option', custom: 'multiselect' },
  cascading: { type: 'option-with-child', custom: 'cascadingselect' },
  text: { type: 'string', custom: 'textfield' },
  number: { type: 'number', custom: 'float' },
  date: { type: 'date', custom: 'datepicker' },
  user: { type: 'user', custom: 'userpicker' },
} as const;
type FieldKind = keyof typeof FIELD_KINDS;

export interface JiraOption {
  id: string;
  value: string;
  children?: JiraOption[];
}

export interface JiraField {
  /** customfield_10001 */
  id: string;
  name: string;
  kind: FieldKind;
  options: JiraOption[];
}

export interface JiraHistory {
  id: string;
  author: string;
  created: string;
  /** 存页面上的名字；接口给出的是编号加原名 */
  items: { field: string; fromString: string | null; toString: string | null }[];
}

export interface JiraIssue {
  id: string;
  key: string;
  project: string;
  summary: string;
  description: string;
  issuetype: string;
  status: string;
  priority: string;
  assignee: string | null;
  reporter: string | null;
  environment: string | null;
  versions: string[];
  comments: { id: string; author: string; body: string; created: string }[];
  attachments: { id: string; filename: string; size: number }[];
  /**
   * 自定义字段的值，按字段编号存：单选是选项编号，多选是编号数组，级联是 [父, 子] 编号，人员是账号 key，
   * 文字、数字、日期是值本身；没填就没有这一项
   */
  custom?: Record<string, string | number | string[]>;
  created: string;
  updated: string;
  histories: JiraHistory[];
}

export interface JiraState {
  seq: number;
  users: JiraUser[];
  projects: JiraProject[];
  issues: JiraIssue[];
  /** 管理员加的自定义字段 */
  fields?: JiraField[];
}

export const emptyJira = (): JiraState => ({ seq: 10000, users: [], projects: [], issues: [] });

export const STATUSES = ['待处理', 'AI修复', '处理中', '已解决', '已关闭'];
/** Jira 的状态分类：done 是已结束的状态（原单撤回提醒按它判断被关闭） */
const DONE_STATUSES = ['已解决', '已关闭'];
/**
 * 内置状态在真实 Jira 上有译名：接口的 status.name 是译名，JQL 和变更记录只认原名（在 Server 8.3.2 上见过
 * 「处理中」「已关闭」等 4 个就是这样）；编号两边都认
 */
const STORED_NAME: Record<string, string> = { 处理中: 'In Progress', 已关闭: 'Closed' };
const storedName = (name: string) => STORED_NAME[name] ?? name;
const statusId = (name: string) => String(STATUSES.indexOf(name) + 1);
/** JQL 里写的状态（原名或编号）对应的编号；没有这个状态时像真实 Jira 一样报错 */
function statusOfJql(v: string): string {
  const name = STATUSES.find(
    (x) => statusId(x) === v || storedName(x).toLowerCase() === v.toLowerCase(),
  );
  if (!name) throw new JqlError(`“status”域中没有“${v}”值。`);
  return statusId(name);
}
const statusJson = (name: string) => ({
  id: statusId(name),
  name,
  statusCategory: { key: DONE_STATUSES.includes(name) ? 'done' : 'indeterminate' },
});
export const ISSUE_TYPES = ['Bug', '任务'];
export const PRIORITIES = ['Highest', 'High', 'Medium', 'Low'];

export const JiraIssueInput = Type.Object({
  project: Type.String(),
  summary: Type.String({ minLength: 1 }),
  description: Type.Optional(Type.String()),
  issuetype: Type.Optional(Type.String()),
  priority: Type.Optional(Type.String()),
  assignee: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  reporter: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  environment: Type.Optional(Type.String()),
  status: Type.Optional(Type.String()),
  /** 自定义字段的值，写法同 JiraIssue.custom；null 是清空 */
  custom: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
});

export const JiraFieldInput = Type.Object({
  name: Type.String({ minLength: 1 }),
  kind: Type.Enum(Object.keys(FIELD_KINDS) as FieldKind[]),
  /** 单选、多选、级联的选项；级联的子选项写在 children 里 */
  options: Type.Optional(
    Type.Array(
      Type.Object({
        value: Type.String({ minLength: 1 }),
        children: Type.Optional(Type.Array(Type.String({ minLength: 1 }))),
      }),
    ),
  ),
});

export const JiraUserInput = Type.Object({
  key: Type.String({ pattern: '^[a-z0-9][a-z0-9_.-]*$' }),
  displayName: Type.String(),
  token: Type.Optional(Type.String()),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly messages: string[],
  ) {
    super(messages.join('; '));
  }
}

const now = () => new Date().toISOString();

type Req = FastifyRequest<{
  Params: Record<string, string>;
  Querystring: Record<string, string | undefined>;
  Body: Record<string, unknown> | undefined;
}>;

export class JiraSim {
  constructor(private readonly store: StateStore) {}

  private get s(): JiraState {
    this.store.data.jira ??= emptyJira();
    return this.store.data.jira;
  }

  private id(): string {
    this.s.seq += 1;
    return String(this.s.seq);
  }

  /** 接入账号 bot-jira（令牌固定，给开发和测试用）、几个经办人和两个项目 */
  seed(): void {
    if (this.s.users.length) return;
    const u = (
      key: string,
      displayName: string,
      token: string | null = null,
      password: string | null = null,
    ): JiraUser => ({
      key,
      name: key,
      displayName,
      emailAddress: `${key}@example.test`,
      token,
      password,
    });
    this.s.users.push(
      u('bot-jira', '收单机器人', 'jira-pat-bot-0001', 'jira-pass-0001'),
      u('lin.mou', '林某'),
      u('zhou.mou', '周某'),
      u('wang.mou', '王某'),
      u('li.na', '李娜'),
    );
    this.s.projects.push(
      { id: this.id(), key: 'DEMO', name: '演示前端' },
      { id: this.id(), key: 'API', name: '演示接口' },
      { id: this.id(), key: 'OPS', name: '运维' },
    );
    this.store.save();
  }

  private auth(req: FastifyRequest): JiraUser {
    const h = req.headers.authorization ?? '';
    let user: JiraUser | undefined;
    if (h.startsWith('Bearer ')) user = this.s.users.find((x) => x.token === h.slice(7));
    else if (h.startsWith('Basic ')) {
      const pair = Buffer.from(h.slice(6), 'base64').toString();
      user = this.s.users.find((x) => x.password && `${x.name}:${x.password}` === pair);
    }
    if (!user) throw new HttpError(401, ['You are not authenticated. Authentication required.']);
    return user;
  }

  private person(key: string | null) {
    const u = key ? this.s.users.find((x) => x.key === key) : undefined;
    return u
      ? { key: u.key, name: u.name, displayName: u.displayName, emailAddress: u.emailAddress }
      : null;
  }

  private get fields(): JiraField[] {
    return (this.s.fields ??= []);
  }

  private field(id: string): JiraField {
    const f = this.fields.find((x) => x.id === id);
    if (!f) throw new HttpError(404, [`字段 ${id} 不存在`]);
    return f;
  }

  private option(value: string, children?: string[]): JiraOption {
    return {
      id: this.id(),
      value,
      ...(children ? { children: children.map((c) => this.option(c)) } : {}),
    };
  }

  private fieldSchema(f: JiraField) {
    const k = FIELD_KINDS[f.kind];
    return {
      ...k,
      custom: `com.atlassian.jira.plugin.system.customfieldtypes:${k.custom}`,
      customId: Number(f.id.slice(f.id.indexOf('_') + 1)),
    };
  }

  /** 改一张单的自定义字段；null 是清空 */
  private setCustom(i: JiraIssue, values: Record<string, unknown>) {
    const next = { ...i.custom };
    for (const [id, v] of Object.entries(values)) {
      const f = this.field(id);
      if (v === null) delete next[id];
      else {
        const known = [f.options, f.options.flatMap((o) => o.children ?? [])].flat();
        const ids = f.options.length ? [v as string | string[]].flat() : [];
        for (const o of ids)
          if (!known.some((x) => x.id === o)) throw new HttpError(400, [`选项 ${o} 不存在`]);
        next[id] = v as string | number | string[];
      }
    }
    i.custom = next;
  }

  /** 接口里的值：没填是 null，每种类型的形状照真实 Jira；字段删掉后报文里就没有它了 */
  private customJson(i: JiraIssue, base: string) {
    const show = (o: JiraOption | undefined) =>
      o && { self: `${base}/rest/api/2/customFieldOption/${o.id}`, value: o.value, id: o.id };
    return Object.fromEntries(
      this.fields.map((f) => {
        const v = i.custom?.[f.id];
        const at = (id: unknown) => f.options.find((o) => o.id === id);
        const value = () => {
          if (v === undefined) return null;
          if (f.kind === 'select') return show(at(v)) ?? null;
          if (f.kind === 'multiselect') {
            const all = (v as string[]).flatMap((id) => show(at(id)) ?? []);
            return all.length ? all : null;
          }
          if (f.kind === 'cascading') {
            const [parent, child] = v as string[];
            const p = at(parent);
            const c = show(p?.children?.find((o) => o.id === child));
            return p ? { ...show(p), ...(c ? { child: c } : {}) } : null;
          }
          return f.kind === 'user' ? this.person(String(v)) : v;
        };
        return [f.id, value()];
      }),
    );
  }

  private issueJson(i: JiraIssue, base: string, expandChangelog: boolean) {
    const project = this.s.projects.find((p) => p.key === i.project)!;
    return {
      id: i.id,
      key: i.key,
      self: `${base}/rest/api/2/issue/${i.id}`,
      fields: {
        summary: i.summary,
        description: i.description,
        issuetype: { name: i.issuetype },
        status: statusJson(i.status),
        priority: { name: i.priority },
        assignee: this.person(i.assignee),
        reporter: this.person(i.reporter),
        environment: i.environment,
        versions: i.versions.map((name) => ({ name })),
        project: { id: project.id, key: project.key, name: project.name },
        comment: {
          comments: i.comments.map((c) => ({
            id: c.id,
            author: this.person(c.author),
            body: c.body,
            created: c.created,
          })),
          total: i.comments.length,
        },
        attachment: i.attachments.map((a) => ({
          id: a.id,
          filename: a.filename,
          size: a.size,
          content: `${base}/secure/attachment/${a.id}/${encodeURIComponent(a.filename)}`,
        })),
        created: i.created,
        updated: i.updated,
        ...this.customJson(i, base),
      },
      ...(expandChangelog
        ? {
            changelog: {
              startAt: 0,
              maxResults: i.histories.length,
              total: i.histories.length,
              histories: i.histories.map((h) => ({
                id: h.id,
                author: this.person(h.author),
                created: h.created,
                items: h.items.map((x) => ({
                  field: x.field,
                  from: x.fromString && statusId(x.fromString),
                  fromString: x.fromString && storedName(x.fromString),
                  to: x.toString && statusId(x.toString),
                  toString: x.toString && storedName(x.toString),
                })),
              })),
            },
          }
        : {}),
    };
  }

  private find(idOrKey: string): JiraIssue {
    const i = this.s.issues.find((x) => x.id === idOrKey || x.key === idOrKey);
    if (!i) throw new HttpError(404, ['Issue Does Not Exist']);
    return i;
  }

  /** 建单（控制台用）；带 status 时先建在「待处理」再流转过去，留下变更历史 */
  create(input: Static<typeof JiraIssueInput>, author = 'bot-jira'): JiraIssue {
    const project = this.s.projects.find((p) => p.key === input.project);
    if (!project) throw new HttpError(400, [`project ${input.project} 不存在`]);
    const seq = this.s.issues.filter((x) => x.project === project.key).length + 1;
    const at = now();
    const issue: JiraIssue = {
      id: this.id(),
      key: `${project.key}-${seq}`,
      project: project.key,
      summary: input.summary,
      description: input.description ?? '',
      issuetype: input.issuetype ?? 'Bug',
      status: STATUSES[0]!,
      priority: input.priority ?? 'Medium',
      assignee: input.assignee ?? null,
      reporter: input.reporter ?? null,
      environment: input.environment ?? null,
      versions: [],
      comments: [],
      attachments: [],
      created: at,
      updated: at,
      histories: [],
    };
    if (input.custom) this.setCustom(issue, input.custom);
    this.s.issues.push(issue);
    if (input.status && input.status !== issue.status) this.transition(issue, input.status, author);
    this.store.save();
    return issue;
  }

  transition(issue: JiraIssue, to: string, author = 'bot-jira'): void {
    if (!STATUSES.includes(to)) throw new HttpError(400, [`状态 ${to} 不存在`]);
    if (issue.status === to) return;
    const at = now();
    issue.histories.push({
      id: this.id(),
      author,
      created: at,
      items: [{ field: 'status', fromString: issue.status, toString: to }],
    });
    issue.status = to;
    issue.updated = at;
    this.store.save();
  }

  addComment(issue: JiraIssue, body: string, author: string) {
    const text = body.trim();
    if (!text) throw new HttpError(400, ['Comment body can not be empty!']);
    if (text.length > 20_000) throw new HttpError(400, ['Comment body is too long']);
    const at = now();
    const c = { id: this.id(), author, body: text, created: at };
    issue.comments.push(c);
    issue.updated = at;
    this.store.save();
    return c;
  }

  private commentJson(
    issue: JiraIssue,
    c: { id: string; author: string; body: string; created: string },
    base: string,
  ) {
    return {
      id: c.id,
      self: `${base}/rest/api/2/issue/${issue.id}/comment/${c.id}`,
      author: this.person(c.author),
      body: c.body,
      created: c.created,
      updated: c.created,
    };
  }

  private search(q: Record<string, string | undefined>, base: string) {
    let tree;
    try {
      tree = parseJql(q.jql ?? '', statusOfJql);
    } catch (e) {
      throw new HttpError(400, [(e as Error).message]);
    }
    const startAt = Number(q.startAt ?? 0);
    const maxResults = Math.min(Number(q.maxResults ?? 50), 100);
    let hits: JiraIssue[];
    try {
      hits = this.s.issues.filter((i) =>
        matches(tree, {
          key: i.key,
          project: i.project,
          status: statusId(i.status),
          issuetype: i.issuetype,
          priority: i.priority,
          assignee: i.assignee,
          reporter: i.reporter,
          updated: i.updated,
          created: i.created,
          statusChanges: i.histories.flatMap((h) =>
            h.items
              .filter((x) => x.field === 'status' && x.toString)
              .map((x) => ({ to: statusId(x.toString!), at: h.created })),
          ),
        }),
      );
    } catch (e) {
      if (e instanceof JqlError) throw new HttpError(400, [e.message]);
      throw e;
    }
    hits.sort((a, b) => Number(b.id) - Number(a.id));
    const expand = (q.expand ?? '').split(',').includes('changelog');
    return {
      startAt,
      maxResults,
      total: hits.length,
      issues: hits.slice(startAt, startAt + maxResults).map((i) => this.issueJson(i, base, expand)),
    };
  }

  register(app: FastifyInstance): void {
    const base = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;
    const handle =
      (fn: (req: Req, reply: FastifyReply) => unknown) =>
      async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
        try {
          return await fn(req as Req, reply);
        } catch (e) {
          if (e instanceof HttpError)
            return reply.code(e.status).send({ errorMessages: e.messages, errors: {} });
          throw e;
        }
      };

    app.get(
      '/rest/api/2/myself',
      handle((req) => ({ ...this.person(this.auth(req).key), timeZone: 'Asia/Shanghai' })),
    );
    app.get(
      '/rest/api/2/project',
      handle((req) => {
        this.auth(req);
        return this.s.projects.map((p) => ({ id: p.id, key: p.key, name: p.name }));
      }),
    );
    app.get(
      '/rest/api/2/status',
      handle((req) => {
        this.auth(req);
        return STATUSES.map(statusJson);
      }),
    );
    // 系统字段和自定义字段一起列；自定义字段没有选项，选项在建单元数据里
    app.get(
      '/rest/api/2/field',
      handle((req) => {
        this.auth(req);
        const system = [
          ['summary', '主题', 'string'],
          ['priority', '优先级', 'priority'],
          ['environment', '环境', 'string'],
        ].map(([id, name, type]) => ({ id, name, custom: false, schema: { type, system: id } }));
        return [
          ...system,
          ...this.fields.map((f) => ({
            id: f.id,
            name: f.name,
            custom: true,
            schema: this.fieldSchema(f),
          })),
        ];
      }),
    );
    // Server 8.x 的建单元数据：带 expand=projects.issuetypes.fields 才有字段和可选值
    app.get(
      '/rest/api/2/issue/createmeta',
      handle((req) => {
        this.auth(req);
        const b = base(req);
        const keys = req.query.projectKeys?.split(',');
        const show = (o: JiraOption): object => ({
          self: `${b}/rest/api/2/customFieldOption/${o.id}`,
          value: o.value,
          id: o.id,
          ...(o.children ? { children: o.children.map(show) } : {}),
        });
        const fields = Object.fromEntries(
          this.fields.map((f) => [
            f.id,
            {
              required: false,
              schema: this.fieldSchema(f),
              name: f.name,
              fieldId: f.id,
              ...(f.options.length ? { allowedValues: f.options.map(show) } : {}),
            },
          ]),
        );
        const expand = (req.query.expand ?? '').includes('projects.issuetypes.fields');
        return {
          projects: this.s.projects
            .filter((p) => !keys || keys.includes(p.key))
            .map((p) => ({
              id: p.id,
              key: p.key,
              name: p.name,
              issuetypes: ISSUE_TYPES.map((name, n) => ({
                id: String(n + 1),
                name,
                ...(expand ? { fields } : {}),
              })),
            })),
        };
      }),
    );
    app.get(
      '/rest/api/2/search',
      handle((req) => {
        this.auth(req);
        return this.search(req.query, base(req));
      }),
    );
    app.get(
      '/rest/api/2/issue/:id',
      handle((req) => {
        this.auth(req);
        const expand = (req.query.expand ?? '').split(',').includes('changelog');
        return this.issueJson(this.find(req.params.id!), base(req), expand);
      }),
    );
    app.get(
      '/rest/api/2/issue/:id/transitions',
      handle((req) => {
        this.auth(req);
        const i = this.find(req.params.id!);
        return {
          transitions: STATUSES.filter((x) => x !== i.status).map((name) => ({
            id: String(STATUSES.indexOf(name) + 1),
            name,
            to: { name },
          })),
        };
      }),
    );
    app.post(
      '/rest/api/2/issue/:id/transitions',
      handle((req, reply) => {
        const user = this.auth(req);
        const i = this.find(req.params.id!);
        const id = Number((req.body as { transition?: { id?: string } })?.transition?.id);
        const to = STATUSES[id - 1];
        if (!to) throw new HttpError(400, ['transition 不存在']);
        this.transition(i, to, user.key);
        // 真实 Jira 流转成功返回 204、没有报文
        return reply.code(204).send();
      }),
    );
    app.get(
      '/rest/api/2/issue/:id/comment',
      handle((req) => {
        this.auth(req);
        const i = this.find(req.params.id!);
        const b = base(req);
        return {
          startAt: 0,
          maxResults: i.comments.length,
          total: i.comments.length,
          comments: i.comments.map((c) => this.commentJson(i, c, b)),
        };
      }),
    );
    app.post(
      '/rest/api/2/issue/:id/comment',
      handle((req, reply) => {
        const user = this.auth(req);
        const i = this.find(req.params.id!);
        const body = (req.body as { body?: unknown })?.body;
        if (typeof body !== 'string') throw new HttpError(400, ['Comment body can not be empty!']);
        const c = this.addComment(i, body, user.key);
        return reply.code(201).send(this.commentJson(i, c, base(req)));
      }),
    );

    // 控制台（07 §5.3）：建单、改状态、改字段、加用户
    app.get('/__sim/jira', async () => ({
      ...this.s,
      users: this.s.users.map((u) => ({ ...u, token: u.token ? '••••' : null })),
      statuses: STATUSES,
      issue_types: ISSUE_TYPES,
      priorities: PRIORITIES,
    }));
    app.post(
      '/__sim/jira/issues',
      { schema: { body: JiraIssueInput } },
      handle((req) => this.issueJson(this.create(req.body as never), base(req), true)),
    );
    app.post(
      '/__sim/jira/issues/:key/status',
      handle((req) => {
        const i = this.find(req.params.key!);
        this.transition(i, String((req.body as { status?: string })?.status ?? ''));
        return this.issueJson(i, base(req), true);
      }),
    );
    // 控制台模拟评论（如提单人回复补充信息）
    app.post(
      '/__sim/jira/issues/:key/comments',
      handle((req, reply) => {
        const i = this.find(req.params.key!);
        const b = (req.body ?? {}) as { author?: unknown; body?: unknown };
        if (typeof b.body !== 'string')
          throw new HttpError(400, ['Comment body can not be empty!']);
        const author =
          typeof b.author === 'string' && b.author.trim()
            ? b.author.trim()
            : (i.reporter ?? 'wang.mou');
        const c = this.addComment(i, b.body, author);
        return reply.code(201).send(this.commentJson(i, c, base(req)));
      }),
    );
    // 撤回：报告人把单删掉，之后按 id / key 都查不到（404）
    app.delete(
      '/__sim/jira/issues/:key',
      handle((req) => {
        const i = this.find(req.params.key!);
        this.s.issues = this.s.issues.filter((x) => x !== i);
        this.store.save();
        return { deleted: i.key };
      }),
    );
    app.patch(
      '/__sim/jira/issues/:key',
      handle((req) => {
        const i = this.find(req.params.key!);
        const b = (req.body ?? {}) as Partial<JiraIssue>;
        if (b.custom) this.setCustom(i, b.custom);
        for (const k of ['summary', 'description', 'priority', 'assignee', 'environment'] as const)
          if (k in b) (i as unknown as Record<string, unknown>)[k] = b[k];
        i.updated = now();
        this.store.save();
        return this.issueJson(i, base(req), true);
      }),
    );
    // 自定义字段：加字段、加选项、给选项改名、删字段（删掉后所有单的报文里都没有它）
    app.post(
      '/__sim/jira/fields',
      { schema: { body: JiraFieldInput } },
      handle((req) => {
        const b = req.body as Static<typeof JiraFieldInput>;
        const f: JiraField = {
          id: `customfield_${this.id()}`,
          name: b.name,
          kind: b.kind,
          options: (b.options ?? []).map((o) => this.option(o.value, o.children)),
        };
        this.fields.push(f);
        this.store.save();
        return f;
      }),
    );
    app.post(
      '/__sim/jira/fields/:id/options',
      handle((req) => {
        const f = this.field(req.params.id!);
        const value = String((req.body as { value?: unknown })?.value ?? '').trim();
        if (!value) throw new HttpError(400, ['选项不能为空']);
        const o = this.option(value);
        f.options.push(o);
        this.store.save();
        return o;
      }),
    );
    app.patch(
      '/__sim/jira/fields/:id/options/:option',
      handle((req) => {
        const o = this.field(req.params.id!).options.find((x) => x.id === req.params.option);
        const value = String((req.body as { value?: unknown })?.value ?? '').trim();
        if (!o || !value) throw new HttpError(o ? 400 : 404, [o ? '选项不能为空' : '选项不存在']);
        o.value = value;
        this.store.save();
        return o;
      }),
    );
    app.delete(
      '/__sim/jira/fields/:id',
      handle((req) => {
        const f = this.field(req.params.id!);
        this.s.fields = this.fields.filter((x) => x !== f);
        this.store.save();
        return { deleted: f.id };
      }),
    );
    app.post(
      '/__sim/jira/users',
      { schema: { body: JiraUserInput } },
      handle((req) => {
        const b = req.body as Static<typeof JiraUserInput>;
        if (this.s.users.some((u) => u.key === b.key))
          throw new HttpError(409, [`用户 ${b.key} 已存在`]);
        const u: JiraUser = {
          key: b.key,
          name: b.key,
          displayName: b.displayName,
          emailAddress: `${b.key}@example.test`,
          token: b.token ?? null,
          password: null,
        };
        this.s.users.push(u);
        this.store.save();
        return this.person(u.key);
      }),
    );
  }
}
