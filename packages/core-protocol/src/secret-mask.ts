// 遮住文字里的密码、口令、令牌和私钥（docs/06 §16.20.1 第 48 条）。人在对话里说的话、提单、导入的 Skill、插件返回给 AI 的
// 内容、搜到的代码和日志都用这一份；手机导入 Skill 的预览照着它写（apps/mobile/lib/core/secret_mask.dart），两边过同一组例子
// （secret-cases.json）。只认「看得出是密码」的写法：前面写着密码、令牌这类名字，或者本身就是认得出的令牌；编号、哈希、
// 提交号、单号不遮。每条写法都限了长度，一行很长也不会卡住。

/** What a masked secret becomes. */
export const SECRET_MASK = '********';

/** 常见平台发的令牌，开头认得出（最后一种是 JWT） */
export const KNOWN_TOKEN =
  /\b(?:glpat-|gh[pousr]_|github_pat_|cc_run_key_|xox[abp]-|sk-(?=[\w-]{0,200}\d))[\w-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bLTAI[A-Za-z0-9]{12,}|\bAIza[\w-]{35}|(?:(?<![\w-])eyJ[\w-]{5,}|eyJ[\w-]{5,300})\.[\w-]{5,}\.[\w-]*/g;

const w = String.raw;
/** 汉字、中文标点和中文引号：密码里不会有，写到这里就停 */
const ZH = /\u2018-\u201d\u2026\u3000-\u303f\u3400-\u9fff\uff00-\uffef/.source;
const SP = /[ \t]{0,20}/.source;
const ACCOUNT_ZH = /(?:账号|帐号|账户|用户名)/.source;
const ACCOUNT_EN = /(?:account|username|login)/.source;
const PASSWORD = /(?:密码|口令|password|passwd|passphrase|pwd)/.source;
// 翻页用的 next_page_token 不是令牌
const WORD =
  /(?:密码|口令|密钥|秘钥|password|passwd|passphrase|pwd|secret|(?<!(?:page|next|continuation|cursor|sync)[_-]?)token|(?:api|access|private)[ _-]?key)/
    .source;
const COLON = /[:：=]/.source;
const IS = /(?:是|为)/.source;
const AND = /[/／和、&+]/.source;
const OPEN = /[（【「『“‘]/.source;
const BECAME =
  /(?:应该|现在|目前|默认|暂时|还|就|都|仍)?(?:是|为|改成了?|改为了?|换成了?|设成了?|设为了?|重置成了?|重置为了?)/
    .source;
/**
 * 一段没有空格的值：遇到汉字、`&下一项=`，或者收尾的引号和括号（`…","id":1}`）就停，旁边的内容不跟着遮
 */
const BARE = w`(?:(?!\\{0,8}["'\x60]\s{0,8}[,}\]:]|,\s{0,8}\\{0,8}["']|[}\])]{1,9}(?:[\s,;}\])${ZH}]|$)|&[\w.-]{1,64}=)[^\s${ZH}])+`;
/** 一段有引号的值，引号可以是转义过的（JSON 里又套一段 JSON） */
const quoted = (open: string) =>
  w`(\\{0,4}["'\x60])((?:(?!${open})(?:\\.|[^\\\n])){1,4000})${open}`;

/**
 * 写在「密码：」后面、但不是密码的：遮过的、占位符、代码里取值或调函数、文件路径、算法名、说明类型或对错的词、
 * 不到 4 位的数字
 */
const NOT_SECRET = new RegExp(
  w`^(?:\*{3}|\.{3}|\$[{(]|\$\w+$|\{\{|\{\w*\}$|%[A-Z_]+%|<[\w -]+>` +
    w`|(?:process|req|res|response|this|props|state|data|config|window|user|self)\.[a-z_]` +
    w`|[a-z_$][\w$]*(?:\.[\w$]+)*\(|[a-z_$]+(?:[!?]?\.[a-z_$]+)+[!,;)]*$|(?:await|new|async|the|only)$` +
    w`|[\w.@-]+(?:\/[\w.@-]+)+\.[a-z]{2,5}$|(?:HS|RS|ES|PS|SHA|AES|X|Ed)-?\d{3,5}$` +
    w`|(?:null|undefined|nil|none|true|false|string|number|boolean|object|required|optional|empty|invalid|incorrect|wrong|expired|missing|error|failed|failure|success|ok)(?:[^\w-]|$)` +
    w`|\d{1,3}(?:[-~.]\d{1,3})?(?:\D|$))`,
  'i',
);
const HAS_ZH = new RegExp(`[${ZH}]`);
/** 引号里写着汉字也算令牌的开头 */
const TOKEN_START = /^(?:glpat-|gh[pousr]_|github_pat_|xox[abp]-|sk-)/;
const isSecret = (v: string) => v.length > 2 && !NOT_SECRET.test(v) && !HAS_ZH.test(v[0]!);

/** 没写冒号时要严一些：有数字或符号的一串，不是单号、日期、邮箱、地址 */
const looksRandom = (v: string) =>
  v.length > 3 &&
  /[\d!@#$%^&*]/.test(v) &&
  isSecret(v) &&
  !/^(?:[A-Z][A-Z0-9]*-\d+(?![\w-])|(?:19|20)\d\d[-/.]\d|[/.~]|https?:|[\w.+-]+@[\w-]+\.[\w.]+$)/.test(
    v,
  );

/** 这句话说到这里就停了 */
const ends = (rest: string) => /^[ \t]*(?:$|[\r\n，。；！？、）,;!?)])/.test(rest);

const re = (s: string) => new RegExp(s, 'gi');

const KEY_BLOCK =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g;
const URL_PASSWORD = re(
  w`((?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@"'<>?#${ZH}]{0,200}:)([^\s/"'<>?#${ZH}]{1,400})@`,
);
const BEARER = /\b((?:Bearer|Basic)\s{1,5})([\w.~+/=-]{8,})/gi;
/** `{"key": "db.password", "value": "…"}`：配置项这样写 */
const KEY_VALUE = re(
  w`(["'](?:key|name|field|label)["']\s{0,20}:\s{0,20}["'][^"'\n]{0,100}${WORD}["']\s{0,20},\s{0,40}["']value["']\s{0,20}:\s{0,20})${quoted(w`\2`)}`,
);
/** `账号密码：test01 / …`：斜杠前面是账号，只遮后面的；`login password=…` 这样连着写的分不清，两段都遮 */
const BOTH = re(
  w`((?:${ACCOUNT_ZH}${SP}()|(?:${ACCOUNT_EN}|user)${SP})(?:${AND}()${SP})?${PASSWORD}${SP}${IS}?${SP}(${COLON}?)${SP})([^\s/|,${ZH}]{1,200})(?:(${SP}${/[/／|,，、]/.source}${SP}|[ \t]{1,5})(${BARE}))?`,
);
const NAMED = re(
  w`((?<!(?:${ACCOUNT_ZH}|${ACCOUNT_EN}|user)(?:${AND}| ){0,3})(${WORD})(?:\\{0,4}["'\x60])?[*_]{0,3}${SP}(?:${IS}${SP})?(?:=>|:=|${COLON}{1,3})${SP}(?:[*_]{1,3}[ \t]{1,5})?${OPEN}?)(?:${quoted(w`\3`)}|(${BARE}))`,
);
/** `密码是 …`、`密码改成了 …`、表格里的 `| 密码 | … |` */
const SAID = re(
  w`(${WORD}${SP}(?:${BECAME}|\b(?:is|was)\b|\|)${SP}(?:${OPEN}|["'\x60])?)(${BARE})`,
);
/** `账号 test01 / …` */
const PAIR = re(
  w`((?:(${ACCOUNT_ZH})|${ACCOUNT_EN})${SP}(?:${COLON}${SP})?[\w.@+-]{1,200}${SP}${/[/:：|]/.source}${SP})(${BARE})`,
);
/** `账号 test01 密码 …`、单独写的 `密码 …`，值也可以在下一行 */
const NEXT = re(
  w`((?:(?:${ACCOUNT_ZH}|${ACCOUNT_EN})${SP}(?:${COLON}${SP})?[\w.@+-]{1,200}${/[\s，、,/|;；]{1,5}/.source}${PASSWORD}|${/(?:^|[\s，。；、,;（(])(?:登录|初始|默认|测试|新|旧)?(?:密码|口令)/.source}|(?:^|\n)[ \t]{0,20}${PASSWORD})(?:${SP}${COLON}?${SP}\r?\n[ \t]{0,20}|[ \t]{1,20}))(${BARE})`,
);

const keep = (yes: boolean, before: string, m: string) => (yes ? before + SECRET_MASK : m);

function mask(text: string): string {
  return text
    .replace(KEY_BLOCK, (m) => m.replace(/[^\r\n]+/g, SECRET_MASK))
    .replace(KNOWN_TOKEN, SECRET_MASK)
    .replace(URL_PASSWORD, (m, a: string, v: string) =>
      /^\*{3}|^\d+[,;]$/.test(v) ? m : `${a}${SECRET_MASK}@`,
    )
    .replace(BEARER, (m, a: string, v: string) => keep(/[\d=]/.test(v), a, m))
    .replace(KEY_VALUE, (m, a: string, q: string, v: string) =>
      isSecret(v) ? a + q + SECRET_MASK + q : m,
    )
    .replace(BOTH, (m, a: string, zh, and, colon: string, x: string, sep?: string, y?: string) => {
      if (y?.startsWith('***')) return m;
      // 空格后面的 `user=…` 是下一项，不是密码
      const next = !sep?.trim() && /^[\w.-]{1,64}=/.test(y ?? '');
      if (sep && y && !next && (looksRandom(y) || (sep.trim() && isSecret(y))))
        return a + ((zh ?? and) === undefined ? SECRET_MASK : x) + sep + SECRET_MASK;
      return (colon ? isSecret(x) : looksRandom(x))
        ? a + SECRET_MASK + m.slice(a.length + x.length)
        : m;
    })
    .replace(NAMED, (m, a: string, word: string, q?: string, inside?: string, bare?: string) => {
      const v = inside ?? bare ?? '';
      // 引号里写着汉字的是一句说明，除非开头那一段就像密码或令牌
      if (inside && HAS_ZH.test(inside)) {
        if (!TOKEN_START.test(inside) && !looksRandom(inside.split(HAS_ZH)[0]!)) return m;
      }
      // 用了多少 token、当前目录在哪，不是密码
      const plain = /token$/i.test(word)
        ? /^[\d.,]+[kmw%]?[,;.]?$/i.test(v)
        : /^pwd$/i.test(word) && /^[/~]/.test(v);
      if (plain || !isSecret(v)) return m;
      return q ? a + q + SECRET_MASK + q : a + SECRET_MASK;
    })
    .replace(SAID, (m, a: string, v: string, at: number, all: string) =>
      keep(
        looksRandom(v) ||
          (/^(?:密码|口令).*[是为成]/.test(a) &&
            /^[a-z]{4,}$/i.test(v) &&
            isSecret(v) &&
            ends(all.slice(at + m.length, at + m.length + 20))),
        a,
        m,
      ),
    )
    .replace(PAIR, (m, a: string, zh: string | undefined, v: string) =>
      keep(!v.startsWith('/') && (zh ? isSecret(v) : looksRandom(v)), a, m),
    )
    .replace(NEXT, (m, a: string, v: string) => keep(looksRandom(v), a, m));
}

/**
 * 像密码的换成 ********，其余一字不动、行数不变。返回新的文字，和改了哪几行（从 1 数）。
 */
export function maskSecrets(text: string): { text: string; lines: number[] } {
  const out = mask(text);
  if (out === text) return { text, lines: [] };
  const was = text.split('\n');
  return {
    text: out,
    lines: out.split('\n').flatMap((l, i) => (l === was[i] ? [] : [i + 1])),
  };
}

const SECRET_NAME = new RegExp(`${WORD}$`, 'i');
const PASSWORD_NAME = new RegExp(`${PASSWORD}$`, 'i');
const named = (o: Record<string, unknown>) =>
  [o.key, o.name, o.field, o.label].some((x) => typeof x === 'string' && SECRET_NAME.test(x));

/** 同样的规则用在一份结构化的数据上：名字是密码、令牌这类的那一项整个换掉，其余的文字逐段看 */
export function maskSecretsIn<T>(value: T): T;
export function maskSecretsIn(value: unknown): unknown {
  if (typeof value === 'string') return maskSecrets(value).text;
  if (Array.isArray(value)) return value.map((x) => maskSecretsIn(x));
  if (!value || typeof value !== 'object') return value;
  const o = value as Record<string, unknown>;
  const secret = (k: string, v: unknown) =>
    (SECRET_NAME.test(k) || (k === 'value' && named(o))) &&
    (typeof v === 'string' ? isSecret(v) : typeof v === 'number' && PASSWORD_NAME.test(k));
  return Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, secret(k, v) ? SECRET_MASK : maskSecretsIn(v)]),
  );
}
