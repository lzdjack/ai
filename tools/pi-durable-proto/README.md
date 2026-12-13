# pi-durable 原型

测量用，不是正式实现。回答一个问题：AI 同事底座（`docs/06` §16）能不能直接用 Pi 的 `pi-durable`，不自己写回合控制流。

结论：能。数字和没验证的部分写在 `docs/06` §16.17 第 1 条，决定写在 `docs/02`「AI 同事底座改用 pi-durable」。

## 三条验收

| 验收 | 怎么测 | 结果 |
|---|---|---|
| 会话能存进 PostgreSQL | `conformance.spec.ts`：`pi-durable` 自带的 32 条存储验收测试，加换手和换空间两条 | 34 条全过 |
| 随机杀进程能接着跑，不可逆操作不执行两次 | `chaos.ts`：3 个工作进程，随机强杀，或冻到租约过期再放醒 | 三组共 270 个会话全部跑完，重复 0 次 |
| 等审批时重启，批准后能继续 | `approval.spec.ts`：重启、没进程时批准、重复批准、拒绝、过期、插话作废 | 全过 |

另外测了停止、插话跳过同批工具、分叉（`control.spec.ts`）和写库开销（`measure.ts`）。原始数字在 `results/`。

## 文件

- `pg-storage.ts`：PostgreSQL 存储，实现 `pi-durable` 公开的 `Storage` 接口
- `schema.sql`：表、行级隔离、认领会话和出口认领的函数
- `worker.ts`：工作进程。认领会话、推进、等审批时还回去。用假模型，不花钱

## 怎么跑

这里是独立的 npm 项目，依赖在本目录单独装；全仓的类型检查和测试都不扫它。

要 Node 24 和一个单独的 PostgreSQL。**脚本会删掉并重建 `pd` 这个 schema，别指到开发库。**

```bash
docker run -d --name pidurable-proto-pg -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=proto -p 127.0.0.1:55439:5432 postgres:16 -c max_connections=600
npm ci
npm test
SESSIONS=90 STEPS=24 SLOTS=15 npm run chaos
npm run measure
```

`chaos` 可以带 `OUTLET=0`（关掉出口认领做对照）、`RETRIES=3 RESTARTS=5`（用 `pi-durable` 的默认重试上限）。

## 踩过的坑（正式实现要避开）

- 进程在事务中间被冻住会一直攥着会话行的锁，别人接不了手。要给运行账号设 `idle_in_transaction_session_timeout`。
- 上一条会让数据库主动断开连接。借出去的连接没挂错误处理的话，整个进程会退出。
- 会话刚被打开时，睡着等审批的任务会短暂变成 `running`。按「状态是睡眠」找待审批的任务会漏，要以确认卡上记的任务编号为准。
- 测试脚本提前退出会留下工作进程，混进下一次测试抢会话，让「杀光进程」变成假的。脚本开始和结束都会检查有没有残留。
