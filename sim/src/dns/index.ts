// 模拟 DNS（07 §5）：一个只答 TXT 的 UDP DNS 服务，给域名验证用。服务端只是把 DNS 服务器地址
// 指到这里（CC_DNS_SERVERS），查询代码和连真实 DNS 一样。
// 依据：RFC 1035 §4.1（报文格式）、§3.3.14（TXT 记录）。只支持一个问题、不压缩名字的查询；
// 名字有 TXT 记录就答，没有就回 NXDOMAIN，其他类型的查询回空答案。
import dgram from 'node:dgram';
import type { FastifyInstance } from 'fastify';
import { Type } from 'typebox';
import type { StateStore } from '../state.ts';

export interface DnsState {
  /** 小写名字 → TXT 记录（每条一个字符串） */
  txt: Record<string, string[]>;
}

const TYPE_TXT = 16;
const CLASS_IN = 1;

export class DnsSim {
  private socket: dgram.Socket | null = null;

  constructor(private readonly store: StateStore) {}

  private get state(): DnsState {
    this.store.data.dns ??= { txt: {} };
    return this.store.data.dns;
  }

  records(name: string): string[] {
    return this.state.txt[norm(name)] ?? [];
  }

  /** 起 UDP 服务（0 = 随机端口），返回 host:port；随主服务关闭 */
  async listen(port: number): Promise<string> {
    const socket = dgram.createSocket('udp4');
    socket.on('message', (msg, from) => {
      const out = this.answer(msg);
      if (out) socket.send(out, from.port, from.address);
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('error', reject);
      socket.bind(port, '127.0.0.1', () => resolve());
    });
    this.socket = socket;
    return `127.0.0.1:${socket.address().port}`;
  }

  register(app: FastifyInstance) {
    app.addHook('onClose', async () => {
      await new Promise<void>((r) => (this.socket ? this.socket.close(() => r()) : r()));
    });
    app.get('/__sim/dns', async () => this.state);
    // 写入 / 替换一个名字的 TXT 记录；values 为空等于删掉
    app.put(
      '/__sim/dns/txt',
      {
        schema: {
          body: Type.Object({
            name: Type.String({ minLength: 1, maxLength: 253 }),
            values: Type.Array(Type.String({ maxLength: 1000 }), { maxItems: 20 }),
          }),
        },
      },
      async (req) => {
        const { name, values } = req.body as { name: string; values: string[] };
        if (values.length) this.state.txt[norm(name)] = values;
        else delete this.state.txt[norm(name)];
        this.store.save();
        return { name: norm(name), values: this.records(name) };
      },
    );
    app.delete('/__sim/dns/txt/:name', async (req, reply) => {
      delete this.state.txt[norm((req.params as { name: string }).name)];
      this.store.save();
      return reply.code(204).send();
    });
  }

  /** 一个查询报文的回答；读不懂的报文不回 */
  answer(msg: Buffer): Buffer | null {
    if (msg.length < 12 || msg.readUInt16BE(4) !== 1) return null;
    const labels: string[] = [];
    let i = 12;
    for (;;) {
      const len = msg[i];
      if (len === undefined || len > 63) return null;
      i++;
      if (len === 0) break;
      labels.push(msg.toString('latin1', i, i + len));
      i += len;
    }
    if (i + 4 > msg.length) return null;
    const qtype = msg.readUInt16BE(i);
    const question = msg.subarray(12, i + 4);
    const values = this.state.txt[norm(labels.join('.'))];
    const answers =
      values && qtype === TYPE_TXT && msg.readUInt16BE(i + 2) === CLASS_IN
        ? values.map(txtRecord)
        : [];
    const head = Buffer.alloc(12);
    head.writeUInt16BE(msg.readUInt16BE(0), 0);
    // QR=1、AA=1、带回 RD，RA=1；没有这个名字回 NXDOMAIN(3)
    head.writeUInt16BE(0x8480 | (msg.readUInt16BE(2) & 0x0100) | (values ? 0 : 3), 2);
    head.writeUInt16BE(1, 4);
    head.writeUInt16BE(answers.length, 6);
    return Buffer.concat([head, question, ...answers]);
  }
}

const norm = (name: string) => name.trim().toLowerCase().replace(/\.$/, '');

/** 指回问题里名字（偏移 12）的 TXT 答案；超过 255 字节的值拆成几段 */
function txtRecord(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  const parts: Buffer[] = [];
  let o = 0;
  do {
    const chunk = bytes.subarray(o, o + 255);
    parts.push(Buffer.from([chunk.length]), chunk);
    o += 255;
  } while (o < bytes.length);
  const rdata = Buffer.concat(parts);
  const rr = Buffer.alloc(12);
  rr.writeUInt16BE(0xc00c, 0);
  rr.writeUInt16BE(TYPE_TXT, 2);
  rr.writeUInt16BE(CLASS_IN, 4);
  rr.writeUInt32BE(0, 6);
  rr.writeUInt16BE(rdata.length, 10);
  return Buffer.concat([rr, rdata]);
}
