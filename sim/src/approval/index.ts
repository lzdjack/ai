// 模拟研发审批系统（07 §5.1）：一个示例 MCP 服务，给「接入 MCP 服务」用（06 §12.1 L2）。
// 依据：MCP 规范 2025-06-18 的 Streamable HTTP（https://modelcontextprotocol.io/specification/2025-06-18/basic/transports），
//   只做 initialize、notifications/initialized、tools/list、tools/call、DELETE 会话；回应一律是 JSON。
// 假设：列能力不用登录，调用才要。两种登录都认：访问令牌 appr-<用户名>；云匠签发的临时令牌（HS256，
//   先 POST /__sim/approval/key 登记校验密钥，核对签名、受众和有效期，按邮箱找人）。
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { StateStore } from '../state.ts';

export interface ApprovalUser {
  username: string;
  name: string;
  email: string;
  token: string;
}

export interface ApprovalForm {
  no: string;
  title: string;
  by: string;
  approver: string;
  status: '待审批' | '已通过';
  ref: string | null;
}

export interface ApprovalState {
  users: ApprovalUser[];
  forms: ApprovalForm[];
  key: string | null;
  /** 最近的调用：谁、做了什么 */
  calls: { user: string; tool: string; at: string }[];
}

const person = (username: string, name: string): ApprovalUser => ({
  username,
  name,
  email: `${username}@demo.local`,
  token: `appr-${username}`,
});

export const emptyApproval = (): ApprovalState => ({
  users: [person('zhangsan', '张三'), person('lisi', '李四'), person('wangwu', '王五')],
  forms: [
    {
      no: 'SP-1001',
      title: '测试环境扩容',
      by: 'lisi',
      approver: 'zhangsan',
      status: '待审批',
      ref: null,
    },
    {
      no: 'SP-1002',
      title: '开通日志平台',
      by: 'zhangsan',
      approver: 'lisi',
      status: '已通过',
      ref: null,
    },
  ],
  key: null,
  calls: [],
});

const text = (title: string, description = '') => ({ type: 'string', title, description });
const TOOLS = [
  {
    name: 'get_approval',
    title: '查审批单',
    description: '按单号查状态和审批人',
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: { no: text('审批单号', '例如 SP-1001') },
      required: ['no'],
    },
  },
  {
    name: 'list_my_approvals',
    title: '列出待我审批',
    description: '只返回当前操作人的',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'submit_approval',
    title: '提交审批',
    description: '从工单里发起一张审批单',
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        title: text('标题'),
        approver: { ...text('审批人'), enum: ['zhangsan', 'lisi', 'wangwu'] },
        ref: text('关联单号', '可以不填'),
      },
      required: ['title', 'approver'],
    },
  },
  {
    name: 'delete_approval',
    title: '删除审批单',
    description: '删掉就找不回来',
    annotations: { readOnlyHint: false, destructiveHint: true },
    inputSchema: { type: 'object', properties: { no: text('审批单号') }, required: ['no'] },
  },
];

const KeyInput = Type.Object({ key: Type.Union([Type.String({ minLength: 16 }), Type.Null()]) });

type Args = Record<string, unknown>;
interface Request {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: { name?: string; arguments?: Args };
}

export class ApprovalSim {
  private readonly sessions = new Set<string>();
  private readonly store: StateStore;

  constructor(store: StateStore) {
    this.store = store;
  }

  get state(): ApprovalState {
    return (this.store.data.approval ??= emptyApproval());
  }

  /** 这次请求是谁；没带登录是 null，带了但不认是 undefined */
  private userOf(req: FastifyRequest): ApprovalUser | null | undefined {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) return null;
    const own = this.state.users.find((u) => u.token === token);
    if (own) return own;
    const [head, body, sig] = token.split('.');
    if (!this.state.key || !head || !body || !sig) return undefined;
    const want = crypto.createHmac('sha256', this.state.key).update(`${head}.${body}`).digest();
    const got = Buffer.from(sig, 'base64url');
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return undefined;
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      aud?: string;
      exp?: number;
      email?: string;
    };
    if (c.aud !== `http://${req.headers.host}` || !c.exp || c.exp * 1000 < Date.now())
      return undefined;
    return this.state.users.find((u) => u.email === c.email);
  }

  private call(me: ApprovalUser, tool: string, a: Args): { text: string; isError?: boolean } {
    const s = this.state;
    const form = () => s.forms.find((f) => f.no === a.no);
    const line = (f: ApprovalForm) =>
      `${f.no} ${f.title} · ${f.status} · 审批人 ${s.users.find((u) => u.username === f.approver)?.name ?? f.approver}`;
    switch (tool) {
      case 'get_approval': {
        const f = form();
        return f ? { text: line(f) } : { text: `没有 ${String(a.no)} 这张单`, isError: true };
      }
      case 'list_my_approvals': {
        const mine = s.forms.filter((f) => f.approver === me.username && f.status === '待审批');
        return { text: mine.map(line).join('\n') || '没有待你审批的单' };
      }
      case 'submit_approval': {
        if (typeof a.title !== 'string' || !a.title.trim() || typeof a.approver !== 'string')
          return { text: '要填标题和审批人', isError: true };
        const f: ApprovalForm = {
          no: `SP-${1001 + s.forms.length + s.calls.length}`,
          title: a.title,
          by: me.username,
          approver: a.approver,
          status: '待审批',
          ref: typeof a.ref === 'string' && a.ref ? a.ref : null,
        };
        s.forms.push(f);
        return { text: `已提交 ${line(f)}` };
      }
      default: {
        const f = form();
        if (!f || f.by !== me.username) return { text: '只能删自己提交的审批单', isError: true };
        s.forms.splice(s.forms.indexOf(f), 1);
        return { text: `已删除 ${f.no}` };
      }
    }
  }

  register(app: FastifyInstance): void {
    app.post('/mcp/approval', async (req, reply) => this.answer(req, reply));
    app.delete('/mcp/approval', async (req, reply) => {
      this.sessions.delete(String(req.headers['mcp-session-id']));
      return reply.code(204).send();
    });
    app.post('/__sim/approval/key', { schema: { body: KeyInput } }, async (req) => {
      this.state.key = (req.body as Static<typeof KeyInput>).key;
      this.store.save();
      return { ok: true };
    });
    app.get('/__sim/approval', async () => ({
      forms: this.state.forms,
      calls: this.state.calls,
      sessions: this.sessions.size,
    }));
  }

  private answer(req: FastifyRequest, reply: FastifyReply) {
    const r = req.body as Request;
    const ok = (result: unknown) => reply.send({ jsonrpc: '2.0', id: r.id, result });
    const fail = (code: number, message: string) =>
      reply.send({ jsonrpc: '2.0', id: r.id, error: { code, message } });
    const me = this.userOf(req);
    if (me === undefined) return reply.code(401).send({ error: 'unauthorized' });
    if (r.method === 'initialize') {
      const id = crypto.randomUUID();
      this.sessions.add(id);
      void reply.header('mcp-session-id', id);
      return ok({
        protocolVersion: '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'approval', version: '1.0.0' },
      });
    }
    if (!this.sessions.has(String(req.headers['mcp-session-id'])))
      return reply.code(404).send({ error: 'session not found' });
    if (r.method?.startsWith('notifications/')) return reply.code(202).send();
    if (r.method === 'tools/list') return ok({ tools: TOOLS });
    if (r.method !== 'tools/call') return fail(-32601, 'method not found');
    const name = r.params?.name ?? '';
    if (!TOOLS.some((x) => x.name === name)) return fail(-32602, 'unknown tool');
    if (!me) return reply.code(401).send({ error: 'unauthorized' });
    const out = this.call(me, name, r.params?.arguments ?? {});
    this.state.calls = [
      ...this.state.calls.slice(-49),
      { user: me.username, tool: name, at: new Date().toISOString() },
    ];
    this.store.save();
    return ok({ content: [{ type: 'text', text: out.text }], isError: out.isError === true });
  }
}
