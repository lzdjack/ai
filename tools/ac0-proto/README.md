# AC0 原型验证（测量用，不是 AC1 的正式实现）

`docs/07` 台账阶段 AC 的 AC0：在写 AI 同事底座之前，先量 `docs/06` §16.17 里没实测的几项。
这里的代码只为测量：没有鉴权、没有重连补发、WebSocket 服务端是手写的最小实现（`ws-lite.mjs`），
不要拿来当 AC1 的起点。结论和数字写在 `docs/06` §16.17 各条风险下面。

| 文件 | 量什么 |
|---|---|
| `executor.mjs` | 执行器：容器里主动出站连网关（WebSocket + JSON-RPC），`fs.read / fs.search / fs.write / process.start`，副作用命令先记账本并 fsync |
| `gateway.mjs`、`ws-lite.mjs` | 网关 + 测量驱动：逐项量单次和批量调用的 p50 / p95；`AC0_PG_URL` 时每个调用前后各写一次 PostgreSQL |
| `baseline.mjs` | 基线：同样的操作在容器里进程内直接做（「Pi 在沙箱里直接调工具」） |
| `run-latency.sh` | 第 1 项：四种部署位置各跑一遍 |
| `orchestrator.mjs` | 第 2 项：紧凑档模拟机里的网关 + 回合 worker + 检查运行器；任务工作区和验证环境都经执行器跑命令，构建槽 1 个 |
| `run-compact.sh` | 第 2、3 项：起 4 核 7.5G 的 dind 模拟机（注册 runc 和 runsc），跑并发场景和冷 / 热构建对比 |
| `blind/` | 第 4 项：盲写验收检查（`write.mjs`，调模型）+ 系统判定（`judge.mjs`、`run-judge.sh`）；`requirements.json` 和 `reqs/` 是在 demo 仓上编的 10 个小需求和参考实现 |
| `results/` | 本次测量的原始结果 |

```bash
bash tools/ac0-proto/run-latency.sh <输出目录>
bash tools/ac0-proto/run-compact.sh <输出目录> <gVisor 解开的目录> solo-runsc:1:runsc:B001 c3-runsc:3:runsc:B001,B002,B003 build-runc build-runsc
node tools/ac0-proto/blind/write.mjs <输出目录> --dry        # 演练：用题库自带测试验判定脚本，不调模型
bash tools/ac0-proto/blind/run-judge.sh <输出目录>/written.json <输出目录>/judged.json
```

gVisor 从官方发布处下载（`storage.googleapis.com/gvisor/releases/release/<日期>/aarch64/gvisor.tar.bz2`，按同目录的 `.sha512` 核对），
解开后把目录传给 `run-compact.sh`。gVisor 自带网络栈，用不上 docker 内置的域名解析，环境容器用 `--add-host` 按地址连网关。
