// 模拟 npm 仓库（04 §5 规则②：大包里的组件包发新版，下游按版本号升级）。
// 只做发版和装包用到的三个接口，注册表地址是 <模拟服务>/npm/：
//   GET  /npm/<包名>              包信息（packument），作用域包名里的 / 写成 %2f
//   PUT  /npm/<包名>              发布一个版本（npm publish 的报文：versions + _attachments）
//   GET  /npm/<包名>/-/<文件名>    下载压缩包
// 假设：发布要带 Authorization: Bearer <令牌>，读公开（和团队私有仓库「读开放、发版要令牌」一致）。
// 同一版本再发一次返回 409（npm 不允许覆盖已发布的版本）。
// 包信息存在 <数据目录>/sim/npm/<包名>.json，压缩包存在同目录的 <包名>/-/ 下。
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';

export const NPM_TOKEN = 'sim-npm-token';

interface Packument {
  _id: string;
  name: string;
  'dist-tags': Record<string, string>;
  versions: Record<string, Record<string, unknown> & { dist?: { tarball?: string } }>;
  time: Record<string, string>;
}

export class NpmSim {
  constructor(private readonly root: string) {
    fs.mkdirSync(root, { recursive: true });
  }

  /** 包名不合法（越出目录）时返回 null */
  private dir(name: string): string | null {
    if (!/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(name)) return null;
    return path.join(this.root, name);
  }

  packument(name: string): Packument | null {
    const d = this.dir(name);
    const f = d && `${d}.json`;
    return f && fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Packument) : null;
  }

  register(app: FastifyInstance): void {
    const nameOf = (raw: string) => decodeURIComponent(raw);
    app.get('/npm/:name', async (req, reply) => {
      const p = this.packument(nameOf((req.params as { name: string }).name));
      return p ?? reply.code(404).send({ error: 'Not found' });
    });
    app.get('/npm/:scope/:name', async (req, reply) => {
      const { scope, name } = req.params as { scope: string; name: string };
      const p = this.packument(`${scope}/${name}`);
      return p ?? reply.code(404).send({ error: 'Not found' });
    });
    const tarball = async (
      name: string,
      file: string,
      reply: import('fastify').FastifyReply,
    ): Promise<unknown> => {
      const d = this.dir(name);
      if (!d || file.includes('/') || file.includes('..'))
        return reply.code(404).send({ error: 'Not found' });
      const f = path.join(d, '-', file);
      if (!fs.existsSync(f)) return reply.code(404).send({ error: 'Not found' });
      return reply.type('application/octet-stream').send(fs.readFileSync(f));
    };
    app.get('/npm/:name/-/:file', async (req, reply) => {
      const { name, file } = req.params as { name: string; file: string };
      return tarball(nameOf(name), file, reply);
    });
    app.get('/npm/:scope/:name/-/:file', async (req, reply) => {
      const { scope, name, file } = req.params as { scope: string; name: string; file: string };
      return tarball(`${scope}/${name}`, file, reply);
    });
    app.put('/npm/:name', { bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
      if (req.headers.authorization !== `Bearer ${NPM_TOKEN}`)
        return reply.code(401).send({ error: 'unauthorized' });
      const name = nameOf((req.params as { name: string }).name);
      const d = this.dir(name);
      const body = req.body as {
        name?: string;
        versions?: Packument['versions'];
        _attachments?: Record<string, { data: string }>;
      };
      const [version, meta] = Object.entries(body.versions ?? {})[0] ?? [];
      if (!d || body.name !== name || !version || !meta)
        return reply.code(400).send({ error: 'bad publish body' });
      const p: Packument = this.packument(name) ?? {
        _id: name,
        name,
        'dist-tags': {},
        versions: {},
        time: {},
      };
      if (p.versions[version])
        return reply.code(409).send({ error: `cannot publish over ${name}@${version}` });
      const att = Object.values(body._attachments ?? {})[0];
      if (!att) return reply.code(400).send({ error: 'no tarball' });
      const file = `${name.split('/').pop()}-${version}.tgz`;
      fs.mkdirSync(path.join(d, '-'), { recursive: true });
      fs.writeFileSync(path.join(d, '-', file), Buffer.from(att.data, 'base64'));
      p.versions[version] = meta;
      p['dist-tags'].latest = version;
      p.time[version] = new Date().toISOString();
      fs.writeFileSync(`${d}.json`, JSON.stringify(p, null, 2));
      return reply.code(201).send({ ok: true, id: name, rev: version });
    });
    app.get('/__sim/npm', async () => ({ path: '/npm/', token: NPM_TOKEN }));
  }
}
