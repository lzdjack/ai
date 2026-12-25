// 没接进来的仓库也能找（docs/06 §16.20.1 第 39 条，SE7b）：管理员授权过的分组里，还没有项目的仓库列出来、搜、读几行。
// 先判这个人能不能管项目，不能的到这里就是空的，代码平台一次都不问；默认（attached）也是。只读，不克隆。
// 要用连接器的令牌，所以只在凭据宿主里跑（vault.ts）；网络都在事务外。
import type { Tx } from '../db/client.ts';
import {
  grantedConnectors,
  levelOf,
  placedRepos,
  remoteKey,
  type RequestRow,
} from '../repo/find-code-repo.ts';
import { reposOf } from './ai-access-service.ts';
import {
  readRemote,
  searchRemote,
  type CodeRead,
  type CodeSearch,
  type RemoteAt,
} from './code-search-service.ts';
import { ApiFailure } from './errors.ts';
import { listsRepos } from './plugins.ts';
import { opened, type SourceSettings } from './source-service.ts';
import { connectorsIn } from './workspace-connectors.ts';

export interface RemotePlace {
  place: string;
  connectorId: string;
  remoteId: string;
  path: string;
  name: string;
  description: string | null;
  /** 平台能搜代码；不能的只有名字和说明，要看就读文件 */
  searchable: boolean;
}

export interface RemoteList {
  items: RemotePlace[];
  /** 有的平台这会儿问不到：没列全，不是没有 */
  complete: boolean;
}

type Listed = Awaited<ReturnType<typeof reposOf>>['items'];
type Opened = Awaited<ReturnType<typeof opened>>;

/** 事务里定好能看哪些：连接器打开、已经有项目的、说过不是它的都记下 */
interface Scope {
  id: string;
  key: string;
  /** null：这个连接器这会儿打不开 */
  o: Opened | null;
  allowed: (r: Listed[number]) => boolean;
}

/** 一个平台的仓库清单留这么久；授权、设置、令牌一改（连接器的 rev 变了）就重新读 */
const KEEP_MS = 5 * 60_000;

export function remotePlaces(s: SourceSettings) {
  const kept = new Map<string, { at: number; items: Promise<Listed> }>();

  async function scopes(tx: Tx, r: RequestRow): Promise<Scope[]> {
    const granted = await grantedConnectors(tx, r.scopeUserId);
    if (!granted.length) return [];
    const types = await connectorsIn(tx, s);
    const excluded = new Set(r.place?.excluded);
    const out: Scope[] = [];
    for (const c of granted) {
      if (!listsRepos(types, c.pluginId)) continue;
      const placed = await placedRepos(tx, c.id);
      out.push({
        id: c.id,
        key: `${c.id}:${c.rev}`,
        o: await opened(tx, s, c.id).catch((e: unknown) => {
          if (e instanceof ApiFailure) return null;
          throw e;
        }),
        allowed: (x) =>
          !!levelOf(c.aiAccess, x.path) &&
          !placed.ids.has(x.remote_id) &&
          !placed.paths.has(x.path) &&
          !excluded.has(remoteKey(c.id, x.remote_id)),
      });
    }
    return out;
  }

  async function listed(x: Scope): Promise<Listed> {
    if (!x.o) throw new ApiFailure(502, 'connector.groups_failed');
    const now = Date.now();
    for (const [k, v] of kept) if (now - v.at > KEEP_MS) kept.delete(k);
    const had = kept.get(x.key);
    if (had) return had.items;
    const items = reposOf(s, x.o).then((l) => l.items);
    kept.set(x.key, { at: now, items });
    items.catch(() => kept.delete(x.key));
    return items;
  }

  /** 清单里编号对得上、现在也还能看的那一个；有平台问不到、别处又没有的，照问不到报 */
  async function at(all: Scope[], place: string): Promise<RemoteAt | null> {
    const got = await Promise.allSettled(all.map(listed));
    for (const [i, g] of got.entries()) {
      const { id, o, allowed } = all[i]!;
      if (g.status === 'rejected' || !o) continue;
      const r = g.value.find((x) => remoteKey(id, x.remote_id) === place && allowed(x));
      if (r)
        return {
          plugin: o.plugin,
          config: o.config,
          credential: o.credential,
          remoteId: r.remote_id,
          branch: r.default_branch,
        };
    }
    const failed = got.find((g) => g.status === 'rejected');
    if (failed) throw failed.reason;
    return null;
  }

  return {
    scopes,
    async list(all: Scope[]): Promise<RemoteList> {
      const got = await Promise.allSettled(all.map(listed));
      return {
        complete: got.every((g) => g.status === 'fulfilled'),
        items: got.flatMap((g, i) => {
          const x = all[i]!;
          return g.status === 'rejected'
            ? []
            : g.value.filter(x.allowed).map((r) => ({
                place: remoteKey(x.id, r.remote_id),
                connectorId: x.id,
                remoteId: r.remote_id,
                path: r.path,
                name: r.name,
                description: r.description,
                searchable: !!x.o?.plugin.searchCode,
              }));
        }),
      };
    },
    /** 'names_only'：这个平台搜不了代码；null：没有这个地方 */
    async search(
      all: Scope[],
      place: string,
      query: string,
      limit: number,
    ): Promise<CodeSearch | 'names_only' | null> {
      const r = await at(all, place);
      return r && ((await searchRemote(s, r, query, limit)) ?? 'names_only');
    },
    async read(
      all: Scope[],
      place: string,
      path: string,
      from: number,
      to: number,
    ): Promise<CodeRead | null> {
      const r = await at(all, place);
      return r && readRemote(s, r, path, from, to);
    },
  };
}
