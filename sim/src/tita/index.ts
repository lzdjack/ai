// 模拟 Tita 工单管理（07 §5.1）。只做收单连接器用到的子集：当前接入账号、产品（工单队列）及其流程节点、
//   按节点查工单（带节点实例历史）、单个工单；控制台另有建单、流转节点、结单、改字段。
// 假设（06 §15 第 2 项未实测，07 §10：回公司用只读账号对一遍）：
//   - 开放接口前缀 /open-api/v1，认证 Authorization: Bearer <租户令牌>；令牌只属于一个租户，跨租户看不到单
//   - 工单走产品上配置的流程节点，每进一次节点生成一个节点实例（instance_id），实例有多个负责人
//   - 查询参数：product_ids（逗号分隔）、node_name、node_status（in_progress）、entered_after（ISO 时间）、
//     page / page_size；命中条件是「有一个该节点的实例满足状态与进入时间」
//   - 报错 { code, message }；工单整体状态（待处理 / 解决中 / 验收中 / 已完成）只随节点变化，不能单独改；
//     提单人撤回后是「已撤回」
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { Type, type Static } from 'typebox';
import type { StateStore } from '../state.ts';

export interface TitaTenant {
  id: string;
  name: string;
  token: string;
  /** 令牌对应的接入账号 */
  user_id: string;
}

export interface TitaUser {
  user_id: string;
  name: string;
}

export interface TitaProduct {
  product_id: string;
  tenant_id: string;
  name: string;
  /** 流程节点，按顺序 */
  nodes: string[];
}

export interface TitaNodeInstance {
  instance_id: string;
  node_id: string;
  node_name: string;
  status: 'in_progress' | 'done';
  entered_at: string;
  left_at: string | null;
  owners: string[];
}

export interface TitaOrder {
  id: string;
  no: string;
  tenant_id: string;
  product_id: string;
  title: string;
  content: string;
  priority: string;
  reporter: string | null;
  env: string | null;
  version: string | null;
  comments: { author: string; content: string; created_at: string }[];
  attachments: { file_id: string; name: string; size: number }[];
  finished: boolean;
  /** 提单人撤回了（旧数据没有这个字段） */
  withdrawn?: boolean;
  created_at: string;
  updated_at: string;
  nodes: TitaNodeInstance[];
}

export interface TitaState {
  seq: number;
  tenants: TitaTenant[];
  users: TitaUser[];
  products: TitaProduct[];
  orders: TitaOrder[];
}

export const emptyTita = (): TitaState => ({
  seq: 20000,
  tenants: [],
  users: [],
  products: [],
  orders: [],
});

export const NODES = ['受理', 'AI干活', '人工处理', '验收'];
export const PRIORITIES = ['紧急', '高', '中', '低'];

export const TitaOrderInput = Type.Object({
  tenant_id: Type.Optional(Type.String()),
  product_id: Type.String(),
  title: Type.String({ minLength: 1 }),
  content: Type.Optional(Type.String()),
  priority: Type.Optional(Type.String()),
  reporter: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  env: Type.Optional(Type.String()),
  /** 建好后流转到这个节点 */
  node: Type.Optional(Type.String()),
  owners: Type.Optional(Type.Array(Type.String())),
});

export const TitaMoveInput = Type.Object({
  node: Type.String(),
  owners: Type.Optional(Type.Array(Type.String())),
});

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const now = () => new Date().toISOString();

type Req = FastifyRequest<{
  Params: Record<string, string>;
  Querystring: Record<string, string | undefined>;
  Body: Record<string, unknown> | undefined;
}>;

export class TitaSim {
  constructor(private readonly store: StateStore) {}

  private get s(): TitaState {
    this.store.data.tita ??= emptyTita();
    return this.store.data.tita;
  }

  private id(): string {
    this.s.seq += 1;
    return String(this.s.seq);
  }

  /** 演示租户（令牌固定，给开发和测试用）和另一个租户（验证隔离）、几个负责人、两个产品 */
  seed(): void {
    if (this.s.tenants.length) return;
    this.s.tenants.push(
      { id: 't-demo', name: '演示公司', token: 'tita-tenant-demo-0001', user_id: 'u-bot' },
      { id: 't-other', name: '别家公司', token: 'tita-tenant-other-0001', user_id: 'u-bot2' },
    );
    this.s.users.push(
      { user_id: 'u-bot', name: '收单机器人' },
      { user_id: 'u-bot2', name: '别家机器人' },
      { user_id: 'u-1001', name: '林某' },
      { user_id: 'u-1002', name: '周某' },
      { user_id: 'u-1003', name: '王某' },
      { user_id: 'u-1004', name: '李娜' },
    );
    this.s.products.push(
      { product_id: 'p-web', tenant_id: 't-demo', name: '前端线上问题', nodes: NODES },
      { product_id: 'p-api', tenant_id: 't-demo', name: '接口线上问题', nodes: NODES },
      { product_id: 'p-x', tenant_id: 't-other', name: '别家工单', nodes: NODES },
    );
    this.store.save();
  }

  private auth(req: FastifyRequest): TitaTenant {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : null;
    const t = token ? this.s.tenants.find((x) => x.token === token) : undefined;
    if (!t) throw new HttpError(401, 'unauthorized', 'invalid or expired token');
    return t;
  }

  private user(id: string | null) {
    const u = id ? this.s.users.find((x) => x.user_id === id) : undefined;
    return u ? { user_id: u.user_id, name: u.name } : null;
  }

  private product(id: string, tenant?: string): TitaProduct {
    const p = this.s.products.find(
      (x) => x.product_id === id && (!tenant || x.tenant_id === tenant),
    );
    if (!p) throw new HttpError(404, 'product_not_found', `product ${id} not found`);
    return p;
  }

  private status(o: TitaOrder): string {
    if (o.withdrawn) return '已撤回';
    if (o.finished) return '已完成';
    const cur = o.nodes.at(-1)?.node_name;
    if (!cur || cur === NODES[0]) return '待处理';
    return cur === NODES.at(-1) ? '验收中' : '解决中';
  }

  private json(o: TitaOrder, base: string) {
    const p = this.product(o.product_id);
    return {
      id: o.id,
      no: o.no,
      url: `${base}/workorder/${o.no}`,
      product: { product_id: p.product_id, name: p.name },
      title: o.title,
      content: o.content,
      priority: o.priority,
      status: this.status(o),
      // 状态的英文码，给对接方判断用（显示名会随界面改）
      status_code: o.withdrawn ? 'withdrawn' : o.finished ? 'finished' : 'open',
      reporter: this.user(o.reporter),
      env: o.env,
      version: o.version,
      comments: o.comments.map((c) => ({ ...c, author: this.user(c.author) })),
      attachments: o.attachments.map((a) => ({
        ...a,
        url: `${base}/open-api/v1/files/${a.file_id}`,
      })),
      nodes: o.nodes.map((n) => ({
        ...n,
        owners: n.owners.map((x) => this.user(x)).filter(Boolean),
      })),
      created_at: o.created_at,
      updated_at: o.updated_at,
    };
  }

  private find(idOrNo: string, tenant?: string): TitaOrder {
    const o = this.s.orders.find(
      (x) => (x.id === idOrNo || x.no === idOrNo) && (!tenant || x.tenant_id === tenant),
    );
    if (!o) throw new HttpError(404, 'work_order_not_found', `work order ${idOrNo} not found`);
    return o;
  }

  /** 建单（控制台用）：建在第一个节点；带 node 时再流转过去 */
  create(input: Static<typeof TitaOrderInput>): TitaOrder {
    const p = this.product(input.product_id, input.tenant_id);
    const at = now();
    const o: TitaOrder = {
      id: this.id(),
      no: `TK-${this.s.seq}`,
      tenant_id: p.tenant_id,
      product_id: p.product_id,
      title: input.title,
      content: input.content ?? '',
      priority: input.priority ?? '中',
      reporter: input.reporter ?? null,
      env: input.env ?? null,
      version: null,
      comments: [],
      attachments: [],
      finished: false,
      created_at: at,
      updated_at: at,
      nodes: [],
    };
    this.s.orders.push(o);
    this.move(o, p.nodes[0]!, input.reporter ? [input.reporter] : []);
    if (input.node && input.node !== p.nodes[0]) this.move(o, input.node, input.owners ?? []);
    this.store.save();
    return o;
  }

  /** 当前节点实例结束，进入新节点（同一节点再进一次也是新实例） */
  move(o: TitaOrder, node: string, owners: string[]): void {
    const p = this.product(o.product_id);
    if (!p.nodes.includes(node)) throw new HttpError(400, 'node_not_found', `node ${node} 不存在`);
    if (o.finished) throw new HttpError(400, 'finished', '工单已完成');
    const at = now();
    const cur = o.nodes.at(-1);
    if (cur && cur.status === 'in_progress') {
      cur.status = 'done';
      cur.left_at = at;
    }
    o.nodes.push({
      instance_id: `ni-${this.id()}`,
      node_id: `${p.product_id}:${p.nodes.indexOf(node) + 1}`,
      node_name: node,
      status: 'in_progress',
      entered_at: at,
      left_at: null,
      owners,
    });
    o.updated_at = at;
    this.store.save();
  }

  private search(tenant: TitaTenant, q: Record<string, string | undefined>, base: string) {
    const products = (q.product_ids ?? '').split(',').filter(Boolean);
    const after = q.entered_after ? Date.parse(q.entered_after) : null;
    if (q.entered_after && Number.isNaN(after))
      throw new HttpError(400, 'bad_request', 'entered_after 不是合法时间');
    if (q.node_status && q.node_status !== 'in_progress')
      throw new HttpError(400, 'bad_request', 'node_status 只支持 in_progress');
    const page = Math.max(1, Number(q.page ?? 1));
    const size = Math.min(Math.max(1, Number(q.page_size ?? 20)), 100);
    const hits = this.s.orders
      .filter((o) => o.tenant_id === tenant.id)
      .filter((o) => !products.length || products.includes(o.product_id))
      .filter(
        (o) =>
          !q.node_name ||
          o.nodes.some(
            (n) =>
              n.node_name === q.node_name &&
              (!q.node_status || n.status === q.node_status) &&
              (after === null || Date.parse(n.entered_at) > after),
          ),
      )
      .sort((a, b) => Number(b.id) - Number(a.id));
    return {
      total: hits.length,
      page,
      page_size: size,
      items: hits.slice((page - 1) * size, page * size).map((o) => this.json(o, base)),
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
            return reply.code(e.status).send({ code: e.code, message: e.message });
          throw e;
        }
      };

    app.get(
      '/open-api/v1/me',
      handle((req) => {
        const t = this.auth(req);
        return { tenant_id: t.id, tenant_name: t.name, ...this.user(t.user_id) };
      }),
    );
    app.get(
      '/open-api/v1/products',
      handle((req) => {
        const t = this.auth(req);
        return {
          items: this.s.products
            .filter((p) => p.tenant_id === t.id)
            .map((p) => ({
              product_id: p.product_id,
              name: p.name,
              nodes: p.nodes.map((name, i) => ({ node_id: `${p.product_id}:${i + 1}`, name })),
            })),
        };
      }),
    );
    app.get(
      '/open-api/v1/work-orders',
      handle((req) => this.search(this.auth(req), req.query, base(req))),
    );
    app.get(
      '/open-api/v1/work-orders/:id',
      handle((req) => this.json(this.find(req.params.id!, this.auth(req).id), base(req))),
    );

    // 控制台（07 §5.3）：建单、流转节点、结单、撤回、改字段
    app.get('/__sim/tita', async () => ({
      ...this.s,
      tenants: this.s.tenants.map((t) => ({ ...t, token: '••••' })),
      priorities: PRIORITIES,
    }));
    app.post(
      '/__sim/tita/work-orders',
      { schema: { body: TitaOrderInput } },
      handle((req) => this.json(this.create(req.body as never), base(req))),
    );
    app.post(
      '/__sim/tita/work-orders/:no/node',
      { schema: { body: TitaMoveInput } },
      handle((req) => {
        const o = this.find(req.params.no!);
        const b = req.body as Static<typeof TitaMoveInput>;
        this.move(o, b.node, b.owners ?? []);
        return this.json(o, base(req));
      }),
    );
    const end = (o: TitaOrder, how: 'finished' | 'withdrawn') => {
      const cur = o.nodes.at(-1);
      if (cur && cur.status === 'in_progress') {
        cur.status = 'done';
        cur.left_at = now();
      }
      o[how] = true;
      o.updated_at = now();
      this.store.save();
    };
    app.post(
      '/__sim/tita/work-orders/:no/finish',
      handle((req) => {
        const o = this.find(req.params.no!);
        end(o, 'finished');
        return this.json(o, base(req));
      }),
    );
    app.post(
      '/__sim/tita/work-orders/:no/withdraw',
      handle((req) => {
        const o = this.find(req.params.no!);
        end(o, 'withdrawn');
        return this.json(o, base(req));
      }),
    );
    app.patch(
      '/__sim/tita/work-orders/:no',
      handle((req) => {
        const o = this.find(req.params.no!);
        const b = (req.body ?? {}) as Partial<TitaOrder>;
        for (const k of ['title', 'content', 'priority', 'env'] as const)
          if (k in b) (o as unknown as Record<string, unknown>)[k] = b[k];
        o.updated_at = now();
        this.store.save();
        return this.json(o, base(req));
      }),
    );
  }
}
