// 统一配置（docs/07 §4.5）：~/.cloudcraft-dev/.env + 环境变量（环境变量优先），TypeBox 校验。
// 报错只给键名和英文原因，由调用方（tools/ 或服务启动处）翻译成给人看的提示。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { Type, type Static } from 'typebox';
import Value from 'typebox/value';

const Port = (def: number) => Type.Integer({ minimum: 1, maximum: 65535, default: def });
const Secret = Type.String({ minLength: 16 });

export const ConfigSchema = Type.Object({
  CC_DATA_DIR: Type.String({ minLength: 1 }),
  CC_PG_HOST: Type.String({ default: '127.0.0.1' }),
  CC_PG_PORT: Port(55432),
  CC_PG_DATABASE: Type.String({ default: 'cloudcraft' }),
  CC_PG_SUPERUSER_PASSWORD: Secret,
  CC_PG_MIGRATOR_PASSWORD: Secret,
  CC_PG_APP_PASSWORD: Secret,
  // 检查运行器的账号（06 §16.12）：只有它能写证据和判定
  CC_PG_CHECKER_PASSWORD: Secret,
  // 发信（06 §10.1）：默认发到本机的测试邮箱 mailpit，不会真的寄出去。接真实的发信服务时填服务器地址、
  // 端口、账号、密码（有的叫授权码、API 密钥）和发件人；发件人的域名要先在那家服务里验证过
  CC_SMTP_HOST: Type.String({ minLength: 1, default: '127.0.0.1' }),
  CC_SMTP_PORT: Port(1025),
  CC_SMTP_USER: Type.Optional(Type.String({ minLength: 1 })),
  CC_SMTP_PASSWORD: Type.Optional(Type.String({ minLength: 1 })),
  /** 如 云匠 <no-reply@example.com>，只写地址也行 */
  CC_SMTP_FROM: Type.Optional(
    Type.String({ pattern: '^([^<>\\r\\n]*<[^<>@\\s]+@[^<>@\\s]+>|[^<>@\\s]+@[^<>@\\s]+)$' }),
  ),
  /**
   * 加密方式：tls 一连上就加密（多为 465 端口），starttls 先连上再切到加密、切不了就不发（多为 587），
   * none 不加密（只给本机或内网的转发服务用）。不填按地址和端口选：465 用 tls，本机用 none，其余 starttls
   */
  CC_SMTP_SECURITY: Type.Optional(
    Type.Union([Type.Literal('tls'), Type.Literal('starttls'), Type.Literal('none')]),
  ),
  CC_SMTP_TIMEOUT_MS: Type.Integer({ minimum: 1000, default: 15_000 }),
  /** 本机测试邮箱 mailpit 收信和网页的端口 */
  CC_MAILPIT_SMTP_PORT: Port(1025),
  CC_MAILPIT_UI_PORT: Port(8025),
  /**
   * 接口服务监听的地址。默认只听本机，前面放反向代理（HTTPS 在代理上）；服务端跑在容器里时填 0.0.0.0，
   * 由容器的端口映射和代理决定谁能连到（06 §16.14）
   */
  CC_APP_HOST: Type.String({ default: '127.0.0.1' }),
  CC_APP_PORT: Port(4100),
  /**
   * 开发：本机在局域网里的地址（如 10.128.8.52）。执行器放在另一台机器上演练真实部署时填：
   * 模拟服务连同局域网一起听、给出的地址用它，`pnpm dev:lan` 在它的 443 端口起 HTTPS 入口（07 §4）
   */
  CC_LAN_HOST: Type.Optional(Type.String({ minLength: 1 })),
  CC_SIM_PORT: Port(4200),
  /** sim 的测试环境站点（demo-web 部署在这里） */
  CC_SIM_ENV_PORT: Port(4201),
  /** sim 的正式环境站点（P6 发正式打到这里） */
  CC_SIM_PROD_PORT: Port(4202),
  /** sim 的 DNS 服务（UDP），域名验证查 TXT 记录用 */
  CC_SIM_DNS_PORT: Port(4253),
  CC_WEB_PORT: Port(4300),
  /** 插件自带界面的中转页（06 §12.2「两种渲染」）：cc-app 在这个端口另开一个源，只放中转页 */
  CC_APP_SANDBOX_PORT: Port(4140),
  /**
   * 部署时中转页对外的地址（单独的域名），写 `{id}` 的地方换成每个插件自己的一段（要泛域名证书），
   * 如 https://{id}.apps.example.com/；不填用 http://{id}.apps.localhost:<CC_APP_SANDBOX_PORT>/
   */
  CC_APP_SANDBOX_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  /** 企业管理后台 /admin 的开发服务器；工作台前端把 /admin 转给它，平时从 4300 打开 */
  CC_ADMIN_WEB_PORT: Port(4330),
  // 模型接入（06 §5.4）：协议 + Base URL + 模型 + 密钥。密钥只有模型代理进程读取
  CC_LLM_API: Type.Optional(
    Type.Union([
      Type.Literal('openai-completions'),
      Type.Literal('openai-responses'),
      Type.Literal('anthropic-messages'),
    ]),
  ),
  CC_LLM_BASE_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  CC_LLM_MODEL: Type.Optional(Type.String({ minLength: 1 })),
  CC_LLM_API_KEY: Type.Optional(Type.String()),
  // pnpm i18n:sync 补译用的模型（06 §9.2），不填就用 CC_LLM_MODEL；挑一个便宜的轻模型就够
  I18N_LLM_MODEL: Type.Optional(Type.String({ minLength: 1 })),
  // 独立复核（06 §5.7）：交付后换一个模型只读看一遍、列出疑点，不挡审核。填了才复核，填成和修复同一个
  // 模型不算数；空间用自己的模型网关时由空间自己指定复核模型。超时只影响复核，不影响交付
  CC_REVIEW_MODEL: Type.Optional(Type.String({ minLength: 1 })),
  CC_REVIEW_TIMEOUT_SECONDS: Type.Integer({ minimum: 5, maximum: 600, default: 120 }),
  CC_LLM_DAILY_BUDGET_USD: Type.Number({ minimum: 0, default: 5 }),
  // 模型单价（美元 / 百万 token）：pnpm eval 用它算花费（06 §2 ai_settings.model_pricing_override 的
  // 本地版）。不填只报用量；缓存命中的单价不填时按输入单价算
  CC_LLM_PRICE_INPUT: Type.Optional(Type.Number({ minimum: 0 })),
  CC_LLM_PRICE_CACHED: Type.Optional(Type.Number({ minimum: 0 })),
  CC_LLM_PRICE_OUTPUT: Type.Optional(Type.Number({ minimum: 0 })),
  // 模型代理进程（pnpm llm-proxy）：沙箱经中继来的模型请求打到这个本机端口；执行器经本机 Unix Socket
  // （<数据目录>/run/llm-proxy.sock）登记每轮令牌
  CC_LLM_PROXY_PORT: Port(4110),
  // 模型代理的控制 Socket 放在哪：不填是 <数据目录>/run/llm-proxy.sock。同一个数据目录里要跑第二套服务端
  // 和模型代理时（演练用自己的库和假模型，pnpm tickets:try）各给一个
  CC_LLM_PROXY_SOCKET: Type.Optional(Type.String({ minLength: 1 })),
  // 执行器租约（06 §2.12、§5.8）：租约时长、执行器多久来领一次活、后台多久回收一次过期租约
  CC_RUNNER_LEASE_SECONDS: Type.Integer({ minimum: 2, default: 60 }),
  CC_RUNNER_POLL_MS: Type.Integer({ minimum: 200, default: 5000 }),
  // 执行器密钥用多少天就换（06 §2.10）：到期后不再派新活，空闲时执行器换一套新密钥，旧的当场作废
  CC_RUNNER_KEY_DAYS: Type.Integer({ minimum: 1, default: 90 }),
  CC_SYS_REAP_INTERVAL_MS: Type.Integer({ minimum: 200, default: 15000 }),
  // 后台多久看一次有没有要做的流程步骤（交付检查、开 MR、开 AI 步、第二模型复核、插件步骤，06 §3.3）
  CC_SYS_STEP_INTERVAL_MS: Type.Integer({ minimum: 50, default: 500 }),
  // AI 会话的工作进程（06 §16.4，`main.ts ai`）：开几个进程（0 = 按 CPU 核数）、每个进程同时带几个有人在等的会话
  // （对话）和几个没人在等的（修单、定时、分配负责人；两队的位子不互相占，10 §12.8）、会话租约时长、停止登记多少
  // 毫秒没人处理就换一个进程接手
  CC_AI_WORKERS: Type.Integer({ minimum: 0, default: 0 }),
  CC_AI_SLOTS: Type.Integer({ minimum: 1, default: 20 }),
  CC_AI_WORK_SLOTS: Type.Integer({ minimum: 1, default: 20 }),
  CC_AI_LEASE_SECONDS: Type.Integer({ minimum: 2, default: 30 }),
  CC_AI_STOP_ANSWER_MS: Type.Integer({ minimum: 200, default: 1000 }),
  // 一个回合最多多久（不算等人确认）、改代码这类任务会话最多多久、最多几步、同一个调用连续失败几次就停
  CC_AI_TURN_MINUTES: Type.Integer({ minimum: 1, default: 30 }),
  CC_AI_TASK_TURN_MINUTES: Type.Integer({ minimum: 1, default: 360 }),
  CC_AI_TURN_STEPS: Type.Integer({ minimum: 1, default: 200 }),
  CC_AI_SAME_CALL_FAILURES: Type.Integer({ minimum: 2, default: 3 }),
  // 改代码的任务：每张单每轮最多停下来等人几次、断了最多自己接上几次（§16.20.1 U2、U11）
  CC_AI_TASK_ASK_MAX: Type.Integer({ minimum: 0, default: 1 }),
  CC_AI_TASK_RESUME_MAX: Type.Integer({ minimum: 0, default: 3 }),
  // 从对话里开的事自己回来说（10 §17.13）：多久看一次到哪了；多少天没有变化就不再看
  CC_AI_REPORT_SCAN_SECONDS: Type.Integer({ minimum: 1, maximum: 60, default: 5 }),
  CC_AI_REPORT_KEEP_DAYS: Type.Integer({ minimum: 1, maximum: 365, default: 30 }),
  // 两件合成一件做（10 §17.13 第 30 条）：停掉的那件代码还没推上去、电脑又不在线时，最多等几分钟
  CC_AI_MERGE_SAVE_MINUTES: Type.Integer({ minimum: 1, maximum: 60, default: 10 }),
  // 登记等待（10 §17.13 第 22 条）：没说等多久时等多少小时、最长多少小时、一段对话最多几条
  CC_AI_WAIT_DEFAULT_HOURS: Type.Integer({ minimum: 1, default: 24 }),
  CC_AI_WAIT_MAX_HOURS: Type.Integer({ minimum: 1, default: 168 }),
  CC_AI_WAIT_PER_SESSION: Type.Integer({ minimum: 1, default: 10 }),
  // 单次模型请求、单个工具调用的超时；模型请求失败重试几次
  CC_AI_MODEL_TIMEOUT_SECONDS: Type.Integer({ minimum: 10, default: 300 }),
  CC_AI_TOOL_TIMEOUT_SECONDS: Type.Integer({ minimum: 10, default: 600 }),
  /** 自动审查一次最多等多久，超时转给人（§16.2 D10 第 4 层） */
  CC_AI_REVIEW_TIMEOUT_SECONDS: Type.Integer({ minimum: 5, default: 60 }),
  CC_AI_MODEL_RETRIES: Type.Integer({ minimum: 0, default: 3 }),
  /** AI 做一件事时对方一时没有回答：最多再试几次，第一次等多久，之后每次加倍（docs/10 §13.3） */
  CC_AI_ACTION_RETRIES: Type.Integer({ minimum: 0, default: 3 }),
  CC_AI_ACTION_RETRY_MS: Type.Integer({ minimum: 0, default: 1000 }),
  /** 主力模型没有回答、在用备用模型时，隔多久试它一次（docs/10 §13.5） */
  CC_AI_MODEL_CHECK_SECONDS: Type.Integer({ minimum: 5, default: 60 }),
  /** 经 Git 代理的一次推送最大多少（MB），超过的拒收（§16.13） */
  CC_GIT_PUSH_LIMIT_MB: Type.Integer({ minimum: 1, default: 512 }),
  /** AI 用成员自己的电脑时，电脑离线（休眠、断网、执行器重启）最多等它多久（§16.8） */
  CC_COMPUTER_OFFLINE_WAIT_SECONDS: Type.Integer({ minimum: 0, default: 300 }),
  // 服务端电脑（06 §16.2 D4、D5，§16.8、§16.14，AC5-2）。谁来提供（none = 不开服务端电脑，只能用成员自己的）；
  // Docker 用哪个运行时（单机部署默认 gVisor，本机开发设 runc，成员之间隔离较弱）；电脑里的执行器从哪连网关（默认
  // 经 host.docker.internal 连本机的接口服务；Linux 原生 Docker 上服务端经套接字转给中继，host.docker.internal 当本机）、
  // 执行器代码在哪（开发时是仓库根，只读挂进电脑）
  CC_COMPUTER_PROVIDER: Type.Union(
    [Type.Literal('docker'), Type.Literal('k8s'), Type.Literal('none')],
    { default: 'docker' },
  ),
  // auto（默认）照这台机器定：有 KVM、Docker 登记了 kata 就每台电脑一个 microVM，否则登记了 runsc 用 gVisor，都没有
  // 报错、不退到 runc；填 kata / runsc / runc 就是指定（runc 成员之间隔离较弱，只给本机开发）。装法见 docs/07 §4.8
  CC_COMPUTER_DOCKER_RUNTIME: Type.Union(
    [Type.Literal('auto'), Type.Literal('kata'), Type.Literal('runsc'), Type.Literal('runc')],
    { default: 'auto' },
  ),
  // 托管（CC_DEPLOY_MODE=saas）时电脑不是 microVM，服务端电脑只给这几个空间用（空间的短名，逗号分开，内部试点）；
  // 别的空间只能用成员自己的电脑（06 §16.14「托管对外开放前必须 microVM」）。自部署不看它
  CC_COMPUTER_PILOT_WORKSPACES: Type.String({ default: '' }),
  // 电脑跑在 K8s 上（客户自部署在 K8s，AC5-3）：哪个命名空间、kubeconfig 的哪个上下文（不填：集群里用 Pod 自己的
  // 身份，否则用当前上下文）、哪个运行时（默认 gVisor；kata 要 KVM 节点；runc 只给本机开发）和它的 RuntimeClass 名字
  // （不填和运行时同名）、电脑镜像（不填用本机 Docker 现建的代码沙箱镜像，只在本机开发时）、每台的盘多大、用哪种存储
  CC_COMPUTER_K8S_NAMESPACE: Type.String({ minLength: 1, default: 'cloudcraft-computers' }),
  CC_COMPUTER_K8S_CONTEXT: Type.Optional(Type.String({ minLength: 1 })),
  CC_COMPUTER_K8S_RUNTIME: Type.Union(
    [Type.Literal('gvisor'), Type.Literal('kata'), Type.Literal('runc')],
    { default: 'gvisor' },
  ),
  CC_COMPUTER_K8S_RUNTIME_CLASS: Type.Optional(Type.String({ minLength: 1 })),
  CC_COMPUTER_K8S_IMAGE: Type.Optional(Type.String({ minLength: 1 })),
  CC_COMPUTER_K8S_DISK_GB: Type.Integer({ minimum: 1, default: 20 }),
  CC_COMPUTER_K8S_STORAGE_CLASS: Type.Optional(Type.String({ minLength: 1 })),
  CC_COMPUTER_GATEWAY_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  CC_COMPUTER_EXECUTOR_DIR: Type.Optional(Type.String()),
  // 出口代理（06 §16.2 D9，AC4d-3）：服务端电脑出网都经它，跑在 cc-sys 里。监听在哪；电脑的中继从哪连它（默认经
  // host.docker.internal，同网关）；公司内网站点用自己的 CA 时，给上游证书多认的 CA 文件
  CC_EGRESS_HOST: Type.String({ default: '127.0.0.1' }),
  CC_EGRESS_PORT: Port(4160),
  CC_COMPUTER_EGRESS_ADDRESS: Type.Optional(Type.String({ pattern: '^[^:/]+:[0-9]+$' })),
  CC_EGRESS_EXTRA_CA: Type.Optional(Type.String()),
  // 每种电脑同时醒着几台（槽位，超出的排队），默认紧凑档：验证环境 1 台就是构建槽（§16.14）
  CC_COMPUTER_SLOTS_PERSONAL: Type.Integer({ minimum: 0, default: 2 }),
  CC_COMPUTER_SLOTS_TASK: Type.Integer({ minimum: 0, default: 2 }),
  CC_COMPUTER_SLOTS_VERIFY: Type.Integer({ minimum: 0, default: 1 }),
  CC_COMPUTER_SLOTS_SCRATCH: Type.Integer({ minimum: 0, default: 2 }),
  // 每台多少内存：跑构建的（任务工作区、验证环境）和轻的（个人电脑、草稿沙箱），按 §5.3a 的构建槽、浏览器槽
  CC_COMPUTER_BUILD_MEMORY_MB: Type.Integer({ minimum: 256, default: 3072 }),
  CC_COMPUTER_LIGHT_MEMORY_MB: Type.Integer({ minimum: 256, default: 1229 }),
  // 会话用一次电脑占它多久（后台还在跑的命令占到它最晚结束）；没人占着又空闲多久就休眠（D5）
  CC_COMPUTER_LEASE_SECONDS: Type.Integer({ minimum: 10, default: 300 }),
  CC_COMPUTER_IDLE_MINUTES_PERSONAL: Type.Integer({ minimum: 1, default: 10 }),
  CC_COMPUTER_IDLE_MINUTES_TASK: Type.Integer({ minimum: 1, default: 10 }),
  CC_COMPUTER_IDLE_MINUTES_SCRATCH: Type.Integer({ minimum: 1, default: 5 }),
  // 团队执行器上的电脑（AC8c）：那台机器内存用到百分之几就不再开新电脑，留给修单
  CC_COMPUTER_RUNNER_MEMORY_MAX_PERCENT: Type.Integer({ minimum: 50, maximum: 99, default: 80 }),
  // 多久回收（D5）：个人电脑多久没用（提前几天通知）、任务结束后几天、草稿沙箱多久没用、验证环境漏删的兜底
  CC_COMPUTER_KEEP_DAYS_PERSONAL: Type.Integer({ minimum: 1, default: 90 }),
  CC_COMPUTER_EXPIRY_NOTICE_DAYS: Type.Integer({ minimum: 0, default: 7 }),
  CC_COMPUTER_KEEP_DAYS_TASK: Type.Integer({ minimum: 0, default: 3 }),
  CC_COMPUTER_KEEP_DAYS_SCRATCH: Type.Integer({ minimum: 0, default: 1 }),
  CC_COMPUTER_KEEP_DAYS_VERIFY: Type.Integer({ minimum: 0, default: 1 }),
  // 确认卡多久过期：有人在看的会话、没人看着的后台会话
  CC_AI_APPROVAL_MINUTES: Type.Integer({ minimum: 1, default: 1440 }),
  CC_AI_APPROVAL_BACKGROUND_MINUTES: Type.Integer({ minimum: 1, default: 30 }),
  // 模型一次读得下、写得下多少 token：决定什么时候整理旧对话，换更小的模型时要跟着改小
  CC_AI_CONTEXT_WINDOW: Type.Integer({ minimum: 32000, default: 128000 }),
  CC_AI_MAX_OUTPUT: Type.Integer({ minimum: 1024, default: 16384 }),
  // 整理旧对话：最近多少 token 的原文留着不整理；离读满还差这么多时就在后台先整理（0 = 等满了再整理）
  CC_AI_KEEP_RECENT_TOKENS: Type.Integer({ minimum: 1000, default: 20000 }),
  CC_AI_COMPACT_AHEAD_TOKENS: Type.Integer({ minimum: 0, default: 32768 }),
  // 记住的（06 §16.20）：对话背景里最多带几条只有本人的、几条全队的；每一轮修单最多带多少 token 的（0 = 不带）；
  // 修单中途每一轮最多自己再查几次（0 = 不给这个工具）
  CC_AI_MEMORY_ITEMS: Type.Integer({ minimum: 0, maximum: 200, default: 30 }),
  CC_AI_LESSON_ITEMS: Type.Integer({ minimum: 0, maximum: 200, default: 30 }),
  CC_AI_ROUND_LESSON_TOKENS: Type.Integer({ minimum: 0, maximum: 2000, default: 800 }),
  CC_AI_TASK_RECALL_MAX: Type.Integer({ minimum: 0, maximum: 10, default: 3 }),
  // 话里写了单号、或在某张单的话题里问的，先查好一起给 AI（docs/10 §4.2）：最多几张
  CC_AI_ASKED_TICKETS: Type.Integer({ minimum: 1, maximum: 10, default: 3 }),
  // 人一说话就照那句话先找好几个最像的操作，一起给 AI（docs/10 §12.3；0 = 不先找）
  CC_AI_ASKED_ACTIONS: Type.Integer({ minimum: 0, maximum: 10, default: 5 }),
  // Skill（06 §16.20）：修单每一步的目录最多列几份给 AI；多少天没被加载或读过就在 Skills 页提醒
  CC_AI_SKILL_CATALOG_MAX: Type.Integer({ minimum: 5, maximum: 100, default: 30 }),
  CC_LEARNING_STALE_DAYS: Type.Integer({ minimum: 1, maximum: 365, default: 60 }),
  // 从打回里自己学（06 §16.20.1 第 26 条）：多少天内满几次同类的纠正就起草一句、不同意以后多少天不再提、
  // 每个空间每天最多用多少 token（0 = 不起草）
  CC_LEARNING_WINDOW_DAYS: Type.Integer({ minimum: 1, maximum: 365, default: 60 }),
  CC_LEARNING_MIN_SAME: Type.Integer({ minimum: 2, maximum: 20, default: 2 }),
  CC_LEARNING_QUIET_DAYS: Type.Integer({ minimum: 0, maximum: 365, default: 30 }),
  CC_LEARNING_DAILY_TOKENS: Type.Integer({ minimum: 0, default: 100_000 }),
  // 主对话里问的一句（06 §16.20.1 第 20、27 条）：AI 替本人记下、全队也用得上的，攒几件或最早一件满几天就问要不要
  // 告诉全队；一个项目记到几件就问要不要整理成一份 Skill
  CC_LEARNING_SHARE_AFTER_ITEMS: Type.Integer({ minimum: 1, maximum: 100, default: 5 }),
  CC_LEARNING_SHARE_AFTER_DAYS: Type.Integer({ minimum: 1, maximum: 365, default: 7 }),
  CC_LEARNING_SKILL_AFTER_ITEMS: Type.Integer({ minimum: 2, maximum: 50, default: 30 }),
  // 账号（06 §10.1、§2.9）：访问令牌签名密钥、验证码哈希的 pepper（dev:up 自动生成）；每个维度每小时
  // 最多几次登录 / 发验证码 / 试邀请口令；邀请链接里用的对外地址
  CC_AUTH_SECRET: Secret,
  CC_OTP_PEPPER: Secret,
  CC_AUTH_RATE_LIMIT_PER_HOUR: Type.Integer({ minimum: 1, default: 10 }),
  // 按来源 IP 计的上限另算：公司或家里一个出口 IP 后面有好几个人，和按邮箱、账号的分开
  CC_AUTH_IP_RATE_LIMIT_PER_HOUR: Type.Integer({ minimum: 1, default: 60 }),
  // 密码连续输错几次锁定这个邮箱的密码登录、锁几分钟（不管邮箱有没有账号都一样，不露出账号在不在）
  CC_LOGIN_LOCK_FAILURES: Type.Integer({ minimum: 1, default: 5 }),
  CC_LOGIN_LOCK_MINUTES: Type.Integer({ minimum: 1, default: 15 }),
  // 信任哪些反向代理转来的来源地址（X-Forwarded-For），逗号分隔的地址、网段或 loopback；
  // 默认只信本机：Tailscale Funnel、nginx 这类代理都在本机转进来。填 none 一个都不信
  CC_TRUST_PROXY: Type.String({ default: 'loopback' }),
  CC_PUBLIC_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  /**
   * 企业的 MCP 服务回调我们接口（Host API）用的地址，要是它那台机器访问得到的，如
   * https://cloudcraft.example.com/v1/host；不填用本机地址（只有同一台机器上的服务能回调）
   */
  CC_HOST_PUBLIC_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  // 部署档（06 §10.1）：saas 不许管理员给成员生成重置链接；invite_only 只能凭邀请注册；
  // 没有邮件服务（私有部署）时不发验证码：凭邀请设密加入，忘了密码找管理员要一次性重置链接
  CC_DEPLOY_MODE: Type.Union([Type.Literal('saas'), Type.Literal('self_hosted')], {
    default: 'self_hosted',
  }),
  CC_REGISTER_MODE: Type.Union([Type.Literal('open'), Type.Literal('invite_only')], {
    default: 'open',
  }),
  CC_SMTP_ENABLED: Type.Boolean({ default: true }),
  // 企业管理后台 /admin（06 §10.1）：从桌面进入后，网页里的登录保持多少小时
  CC_ADMIN_SESSION_HOURS: Type.Integer({ minimum: 1, maximum: 72, default: 8 }),
  // 域名验证（06 §10.1）查 TXT 记录用的 DNS 服务器，逗号分隔（如 127.0.0.1:4253）；不填用系统的。
  // 本机 dev:up 写成模拟服务的 DNS
  CC_DNS_SERVERS: Type.Optional(Type.String({ minLength: 1 })),
  // 同域同事自动加入（06 §10.1，M3o）：加入申请几天没人处理算失效；被拒后几天内不能再申请同一个空间；
  // 已验证的域名隔几小时自动复查一次验证记录
  // 单点登录（06 §10.1，M3p）：身份提供方的地址允许用 http。只给本机连模拟服务用，dev:up 会打开；正式环境不要开
  CC_SSO_ALLOW_HTTP: Type.Boolean({ default: false }),
  CC_DOMAIN_JOIN_REQUEST_DAYS: Type.Integer({ minimum: 1, maximum: 90, default: 7 }),
  CC_DOMAIN_JOIN_RETRY_DAYS: Type.Integer({ minimum: 0, maximum: 90, default: 7 }),
  // 集团邀请空间加入（06 §10.1，M3q）：邀请几天没人处理算失效
  CC_GROUP_INVITE_DAYS: Type.Integer({ minimum: 1, maximum: 90, default: 7 }),
  // 登录钥匙（10 §9.3，AL2a）：这么多天没用就停
  CC_ACCESS_KEY_IDLE_DAYS: Type.Integer({ minimum: 1, maximum: 3650, default: 90 }),
  CC_DOMAIN_RECHECK_HOURS: Type.Integer({ minimum: 1, maximum: 24 * 30, default: 24 }),
  // AI 同事的定时和主动检查（06 §16.2 D13，AC7a/AC7d）：连续几次跑完都没人打开看就自动暂停
  CC_AI_ROUTINE_UNSEEN_PAUSE: Type.Integer({ minimum: 1, maximum: 100, default: 5 }),
  // 要本人关注的事（主动检查和 AI 同事的 find_attention，06 §16.2 D13）：名下任务几小时没动静算卡住；
  // 来源连续几次采集失败算异常
  CC_LAYOUT_VIEW_TIMEOUT_MS: Type.Integer({ minimum: 1, default: 5000 }),
  CC_LAYOUT_QUERY_TIMEOUT_MS: Type.Integer({ minimum: 1, default: 3000 }),
  CC_LAYOUT_PREVIEW_MAX_TICKETS: Type.Integer({ minimum: 1, default: 5000 }),
  CC_LAYOUT_DRAFT_KEEP_DAYS: Type.Integer({ minimum: 1, default: 30 }),
  CC_AI_ATTENTION_IDLE_HOURS: Type.Integer({ minimum: 1, maximum: 72, default: 2 }),
  CC_AI_ATTENTION_FAILED_COLLECTS: Type.Integer({ minimum: 1, maximum: 20, default: 3 }),
  // 团队同事收单分诊（06 §16.18.3）：单回合超时秒数、最多请求模型次数、校验没过最多重交次数、
  // 连续失败几次通知管理员、失败通知最少隔几分钟
  CC_TRIAGE_TURN_TIMEOUT_SEC: Type.Integer({ minimum: 10, maximum: 600, default: 120 }),
  CC_TRIAGE_MAX_MODEL_CALLS: Type.Integer({ minimum: 1, maximum: 50, default: 12 }),
  CC_TRIAGE_MAX_RESUBMIT: Type.Integer({ minimum: 0, maximum: 10, default: 2 }),
  CC_TRIAGE_FAILURE_STREAK: Type.Integer({ minimum: 1, maximum: 50, default: 3 }),
  CC_TRIAGE_NOTIFY_INTERVAL_MIN: Type.Integer({ minimum: 1, maximum: 1440, default: 60 }),
  // 对话里看代码（10 §17.16 第 16 条）：人说一句，最多搜几次、读几次
  CC_AI_CODE_MAX_SEARCHES: Type.Integer({ minimum: 1, maximum: 100, default: 8 }),
  CC_AI_CODE_MAX_READS: Type.Integer({ minimum: 1, maximum: 200, default: 12 }),
  // 自己找代码（06 §16.20.1 第 35、44 条）：一次最多搜几个仓库、搜几次、找多久；每个空间一天最多用多少 token
  // （0 = 不找，直接让人选）；修单的 AI 发现找错了，一张单最多自己换几次地方；每个空间同时找几条，多的排着
  CC_AI_FIND_MAX_REPOS: Type.Integer({ minimum: 1, maximum: 50, default: 5 }),
  CC_AI_FIND_MAX_SEARCHES: Type.Integer({ minimum: 1, maximum: 100, default: 12 }),
  CC_AI_FIND_TIMEOUT_MS: Type.Integer({ minimum: 10000, maximum: 600000, default: 120000 }),
  CC_AI_FIND_DAILY_TOKENS: Type.Integer({ minimum: 0, default: 500000 }),
  CC_AI_FIND_MAX_MOVES: Type.Integer({ minimum: 0, maximum: 5, default: 1 }),
  CC_AI_FIND_MAX_RUNNING: Type.Integer({ minimum: 1, maximum: 50, default: 3 }),
  // 同一个问题只修一遍（06 §16.22 第 45 条）：和多少天内有动静的单比、最多比几张；判断最多等多久，超过照常开修；
  // 一轮里最多跟正在修的 AI 说几次「又有人提了」（0 = 不说，下一轮随材料给）。用的 token 和找代码算在一起
  CC_AI_SAME_DAYS: Type.Integer({ minimum: 1, maximum: 180, default: 30 }),
  CC_AI_SAME_MAX: Type.Integer({ minimum: 1, maximum: 50, default: 20 }),
  CC_AI_SAME_TIMEOUT_MS: Type.Integer({ minimum: 10000, maximum: 300000, default: 60000 }),
  CC_AI_SAME_TELL_MAX: Type.Integer({ minimum: 0, maximum: 20, default: 5 }),
  // 安全审计导出（06 §2.11）一次最多多少条；超过就让人缩小时间范围，不截断
  CC_AUDIT_EXPORT_MAX_ROWS: Type.Integer({ minimum: 100, maximum: 1000000, default: 50000 }),
  // /admin 网页的构建目录：接口服务在 /admin/ 下直接提供这些文件。不填用仓库里 apps/web/dist
  // （pnpm --filter @cloudcraft/web build 生成）；目录里没有页面时只提供 /admin/api
  CC_ADMIN_WEB_DIR: Type.Optional(Type.String({ minLength: 1 })),
  // 工作台网页的构建目录（07 M2m）：接口服务在根路径直接提供，打包的客户端从这里加载页面。不填用仓库里
  // apps/desktop/dist（pnpm --filter @cloudcraft/desktop build 生成）；没有页面时根路径不提供
  CC_DESKTOP_WEB_DIR: Type.Optional(Type.String({ minLength: 1 })),
  // 客户端更新源目录（07 M2m）：接口服务在 /desktop/updates/ 下提供，pnpm desktop:pack 打出的包放这里。
  // 不填用数据目录下的 desktop-updates
  CC_DESKTOP_UPDATES_DIR: Type.Optional(Type.String({ minLength: 1 })),
  // 执行器安装包目录（07 RC1-b）：接口服务在 /runner/bundle/ 下提供，「接入执行器」的一行命令从这里下载；
  // pnpm runner:pack 打出的包放这里。不填用数据目录下的 runner-bundles
  CC_RUNNER_BUNDLE_DIR: Type.Optional(Type.String({ minLength: 1 })),
  // 首位管理员（私有部署空库）：库里还没有任何账号时用这对邮箱和密码建出来，登录后先改密码
  CC_INIT_ADMIN_EMAIL: Type.Optional(Type.String({ pattern: '^[^@\\s]+@[^@\\s]+$' })),
  CC_INIT_ADMIN_PASSWORD: Type.Optional(Type.String({ minLength: 8 })),
  CC_INIT_WORKSPACE_NAME: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
  // 操作记录（06 §2.11）：删除的配置多少天内能恢复、操作记录保留多少天
  CC_RECYCLE_KEEP_DAYS: Type.Integer({ minimum: 1, default: 30 }),
  CC_OPLOG_KEEP_DAYS: Type.Integer({ minimum: 1, default: 180 }),
  // 证据（06 §2.10）：录屏没按预期时留的 trace.zip 只留几天（里面有页面快照，比截图和录屏敏感）
  CC_TRACE_KEEP_DAYS: Type.Integer({ minimum: 1, default: 7 }),
  // 备份（06 §13.5）：数据库和文件放 CC_BACKUP_DIR，密钥单独放 CC_BACKUP_KEYS_DIR（不和数据库放一起）；
  // 不填时都在数据目录下
  CC_BACKUP_DIR: Type.Optional(Type.String({ minLength: 1 })),
  CC_BACKUP_KEYS_DIR: Type.Optional(Type.String({ minLength: 1 })),
  // 旧备份怎么留：最近几小时的都留，再往前每天留最后一份、每月留最后一份
  CC_BACKUP_KEEP_HOURS: Type.Integer({ minimum: 1, default: 48 }),
  CC_BACKUP_KEEP_DAYS: Type.Integer({ minimum: 1, default: 30 }),
  CC_BACKUP_KEEP_MONTHS: Type.Integer({ minimum: 0, default: 12 }),
  // 运维告警（06 §13.5）：多久检查一次，各项超过多少就发给空间管理员；比例项至少要有几个样本才判断。
  // 采集静默的阈值跟着每个采集规则自己的「静默多久提醒」走，不在这里
  CC_OPS_WATCH_MINUTES: Type.Integer({ minimum: 1, default: 5 }),
  CC_OPS_QUEUE_MAX: Type.Integer({ minimum: 1, default: 20 }),
  CC_OPS_QUEUE_WAIT_MAX_SECONDS: Type.Integer({ minimum: 1, default: 600 }),
  CC_OPS_ROUND_MAX_SECONDS: Type.Integer({ minimum: 1, default: 1800 }),
  CC_OPS_CHECK_FAILURE_MAX: Type.Number({ minimum: 0, maximum: 1, default: 0.5 }),
  CC_OPS_REPLAY_PASS_MIN: Type.Number({ minimum: 0, maximum: 1, default: 0.5 }),
  CC_OPS_MIN_SAMPLES: Type.Integer({ minimum: 1, default: 5 }),
  CC_OPS_STREAM_LAG_MAX_SECONDS: Type.Integer({ minimum: 1, default: 30 }),
  CC_OPS_DISK_FREE_MIN: Type.Number({ minimum: 0, maximum: 1, default: 0.1 }),
  CC_OPS_MEMORY_FREE_MIN: Type.Number({ minimum: 0, maximum: 1, default: 0.02 }),
  // 备份过期提醒：装了定时备份的部署才填，不填不检查。多久没有新备份、多久没被另一台机器拉走、
  // 多久没有通过一次恢复演练，就提醒空间管理员（同一项一天一次）
  CC_OPS_BACKUP_MAX_HOURS: Type.Optional(Type.Integer({ minimum: 1 })),
  CC_OPS_BACKUP_COPY_MAX_HOURS: Type.Optional(Type.Integer({ minimum: 1 })),
  CC_OPS_BACKUP_DRILL_MAX_DAYS: Type.Optional(Type.Integer({ minimum: 1 })),
  // 手机锁屏推送（06 §3.7、§13.6 第 4 项）：APNs / FCM 的地址，不填就不推。本机都指向 sim 的模拟推送服务
  // （http://127.0.0.1:<CC_SIM_PORT>，FCM 再加 /v1/projects/<项目>）。正式环境的令牌只放 .env
  // 苹果正式地址 https://api.push.apple.com，开发签名的 App 用 https://api.sandbox.push.apple.com
  CC_PUSH_APNS_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  // App 的 Bundle ID（apns-topic）
  CC_PUSH_APNS_TOPIC: Type.String({ minLength: 1, default: 'dev.cloudcraft.cloudcraft' }),
  // 苹果推送密钥：开发者后台下载的 .p8 放在 <数据目录>/keys/apns.p8，这里填它的密钥 ID 和团队 ID，
  // 服务端用它自己签令牌、不到一小时换一次（苹果的令牌一小时过期）。模拟推送服务不用填
  CC_PUSH_APNS_KEY_ID: Type.Optional(Type.String({ pattern: '^[A-Z0-9]{10}$' })),
  CC_PUSH_APNS_TEAM_ID: Type.Optional(Type.String({ pattern: '^[A-Z0-9]{10}$' })),
  CC_PUSH_FCM_URL: Type.Optional(Type.String({ pattern: '^https?://' })),
  CC_PUSH_FCM_AUTH: Type.Optional(Type.String({ minLength: 16 })),
  CC_PUSH_TIMEOUT_MS: Type.Integer({ minimum: 1000, default: 10_000 }),
  // 调插件服务的地址检查（06 §12.7 第 9 条）：按域名解析出的地址判断，连接只去检查过的地址。云上部署
  // （CC_DEPLOY_MODE=saas）不许调本机和内网地址，平台自己放在内网的服务（如官方集成服务）列在这里放行：
  // 主机名或网段，逗号分隔，如 integrations.internal,10.8.0.0/16。私有部署本来就能调内网，不用填。
  // 云厂商的元数据地址两种部署都不许调
  CC_PLUGIN_PRIVATE_ALLOW: Type.String({ default: '' }),
  // 部署自带的插件市场（06 §12.7 第 5 条）：一个能直接取到市场文件（cloudcraft-market.json 的格式）的
  // 地址。默认是本机的官方集成服务；私有部署换成自己的市场。里面的插件每个空间都能在市场里看到、装上，
  // 标「官方认证」。启动后在后台读，之后按 CC_MARKET_SYNC_HOURS 再读；读不到不挡启动。留空就没有
  CC_PLUGIN_MARKET: Type.String({ default: 'http://127.0.0.1:4400/cloudcraft-market.json' }),
  // 卸载插件后保留授权快照的天数，期内重装恢复拒绝规则（06 §12.2）
  CC_MODULE_SNAPSHOT_DAYS: Type.Integer({ minimum: 1, default: 30 }),
  // 外部插件市场（06 §12.6 第 2 条）隔多少小时从 git 仓库同步一次
  CC_MARKET_SYNC_HOURS: Type.Integer({ minimum: 1, maximum: 720, default: 24 }),
  // 搜代码（06 §16.20.1 第 34 条）：一个仓库最多等几秒；专用缓存每几分钟更新一次
  CC_CODE_SEARCH_WAIT_SECONDS: Type.Integer({ minimum: 1, maximum: 60, default: 10 }),
  CC_CODE_REFRESH_MINUTES: Type.Integer({ minimum: 1, maximum: 1440, default: 10 }),
  // AI 查服务器日志（06 §16.23.1 第 16、17 条）：一次最多查多长一段（小时）；一轮最多查几次；一次最多给几条
  CC_LOG_LOOKUP_MAX_HOURS: Type.Integer({ minimum: 1, maximum: 168, default: 24 }),
  CC_LOG_LOOKUPS_PER_ROUND: Type.Integer({ minimum: 1, maximum: 50, default: 10 }),
  CC_LOG_LOOKUP_MAX_ITEMS: Type.Integer({ minimum: 10, maximum: 500, default: 100 }),
  // 读平台上的分组（06 §16.20.1 第 39 条）：最多读几页（每页 100 个仓库）、同时读几页、整个读取最多等几秒
  CC_REPO_GROUPS_MAX_PAGES: Type.Integer({ minimum: 1, maximum: 1000, default: 50 }),
  CC_REPO_GROUPS_CONCURRENCY: Type.Integer({ minimum: 1, maximum: 20, default: 5 }),
  CC_REPO_GROUPS_WAIT_SECONDS: Type.Integer({ minimum: 1, maximum: 300, default: 30 }),
  // 插件事件（06 §12.3）：一次最多跑多久、失败共试几次、第一次隔多久重试（之后翻倍）、同时投几个
  CC_PLUGIN_TIMEOUT_MS: Type.Integer({ minimum: 100, default: 5000 }),
  // 插件自带界面一份最大多少 KB（打成一个 HTML，脚本样式都在里面）
  CC_PLUGIN_APP_MAX_KB: Type.Integer({ minimum: 64, maximum: 65536, default: 4096 }),
  CC_PLUGIN_EVENT_ATTEMPTS: Type.Integer({ minimum: 1, default: 5 }),
  CC_PLUGIN_RETRY_SECONDS: Type.Integer({ minimum: 1, default: 10 }),
  CC_PLUGIN_CONCURRENCY: Type.Integer({ minimum: 1, default: 8 }),
  /** a step of a flow or a craft slot run by a plugin may take longer than a button */
  CC_PLUGIN_STEP_TIMEOUT_MS: Type.Integer({ minimum: 1000, default: 60_000 }),
  /** times a flow step is handed over again after the service went down under it */
  CC_PLUGIN_STEP_ATTEMPTS: Type.Integer({ minimum: 1, default: 3 }),
  // 对话里等插件最多多久，过了就放到后台接着等，好了再告诉人（10 §12.6）
  CC_PLUGIN_CHAT_WAIT_MS: Type.Integer({ minimum: 100, default: 10_000 }),
});

export type Config = Static<typeof ConfigSchema>;

/** 自动生成的密钥类配置（dev:up 首次运行时写入 .env） */
export const GENERATED_SECRETS = [
  'CC_PG_SUPERUSER_PASSWORD',
  'CC_PG_MIGRATOR_PASSWORD',
  'CC_PG_APP_PASSWORD',
  'CC_PG_CHECKER_PASSWORD',
  'CC_AUTH_SECRET',
  'CC_OTP_PEPPER',
] as const;

export interface ConfigIssue {
  key: string;
  reason: string;
}

export class ConfigError extends Error {
  constructor(readonly issues: ConfigIssue[]) {
    super(`invalid config: ${issues.map((i) => `${i.key} (${i.reason})`).join(', ')}`);
    this.name = 'ConfigError';
  }
}

export function defaultDataDir(): string {
  return path.join(os.homedir(), '.cloudcraft-dev');
}

export function envFilePath(dataDir: string): string {
  return path.join(dataDir, '.env');
}

export function readEnvFile(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {};
  const parsed = parseEnv(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(
    Object.entries(parsed).filter((e): e is [string, string] => e[1] !== undefined && e[1] !== ''),
  );
}

/** 读取并校验配置；不合法时抛 ConfigError（列出全部问题，不只第一个）。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = env.CC_DATA_DIR || defaultDataDir();
  const fromProcess = Object.fromEntries(
    Object.keys(ConfigSchema.properties)
      .filter((k) => env[k] !== undefined && env[k] !== '')
      .map((k) => [k, env[k]]),
  );
  const raw = { ...readEnvFile(envFilePath(dataDir)), ...fromProcess, CC_DATA_DIR: dataDir };
  const value = Value.Default(ConfigSchema, Value.Convert(ConfigSchema, raw));
  if (Value.Check(ConfigSchema, value)) {
    const mail = mailIssues(value);
    if (mail.length) throw new ConfigError(mail);
    return value;
  }
  const issues = Value.Errors(ConfigSchema, value).map((e) => ({
    key: e.instancePath.replace(/^\//, '') || keyFromRequired(e) || '(root)',
    reason: e.message,
  }));
  throw new ConfigError(issues);
}

/** 账号、密码、发件人要一起填：只填一部分时，到发信那一刻才会被对方拒收 */
function mailIssues(c: Config): ConfigIssue[] {
  if (!c.CC_SMTP_USER && !c.CC_SMTP_PASSWORD) return [];
  return (['CC_SMTP_USER', 'CC_SMTP_PASSWORD', 'CC_SMTP_FROM'] as const)
    .filter((k) => !c[k])
    .map((key) => ({ key, reason: 'required when logging in to the mail server' }));
}

function keyFromRequired(e: { params?: unknown }): string | undefined {
  const params = e.params as { requiredProperties?: string[] } | undefined;
  return params?.requiredProperties?.join(', ');
}

/** 应用账号（运行时，受 RLS 约束）、检查运行器账号（只多出写证据和判定）和迁移账号的连接串 */
/** 模型代理的控制 Socket（服务端、模型代理进程读同一个） */
export const llmProxySocket = (c: Config): string =>
  c.CC_LLM_PROXY_SOCKET ?? path.join(c.CC_DATA_DIR, 'run', 'llm-proxy.sock');

export function databaseUrls(c: Config): { app: string; checker: string; migrator: string } {
  const base = `${c.CC_PG_HOST}:${c.CC_PG_PORT}/${c.CC_PG_DATABASE}`;
  return {
    app: `postgres://cc_app:${encodeURIComponent(c.CC_PG_APP_PASSWORD)}@${base}`,
    checker: `postgres://cc_checker:${encodeURIComponent(c.CC_PG_CHECKER_PASSWORD)}@${base}`,
    migrator: `postgres://cc_migrator:${encodeURIComponent(c.CC_PG_MIGRATOR_PASSWORD)}@${base}`,
  };
}
