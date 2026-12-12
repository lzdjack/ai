#!/usr/bin/env python3
"""合并冲突补图（2026-12-12，06 §6.5）：发布详情的两种冲突状态，外壳和组件复用 pages_pc.py。
1. reference/src/v5/pc-release-port.html      → PC-发布-测试分支冲突（Bot 在 port/ 分支上解完冲突，等你审核）
2. reference/src/v5/pc-mrmain-conflict.html   → PC-合回主分支-主分支冲突（已关 MR，开了下一轮解冲突）

用法：python3 scripts/gen-merge-conflict.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page  # noqa: E402
from pages_pc import (  # noqa: E402
    CK, PROD_G, TEST_G, _crow, _env, _pipe, _prod_card, _table, aside, pub_head, pub_list, pill_c, tk_bar,
)

ORANGE_G = "linear-gradient(160deg,#FFC54D,#FF7A00)"
ME = '<span class="av" style="width:30px;height:30px;font-size:11px;background:linear-gradient(150deg,#FFC9A8,#F08F7A);color:#5A2414">林</span>'


def log(*lines):
    ln = "".join(f'<div class="ln"><span class="ts">{t}</span>{s}</div>' for t, s in lines)
    return f'''<div class="card" style="padding:12px 14px"><div class="mini">执行日志 · 最后 3 行</div>
  <div class="log t2">{ln}</div>
  <div class="f12 lnk" style="margin-top:6px">查看完整日志 ›</div></div>'''


def tests(tag, cls, ver, who, quote=""):
    q = f'<div class="f12 t3" style="margin-top:2px">{quote}</div>' if quote else ""
    return f'''<div class="card" style="padding:12px 14px"><div class="mini">测试记录</div>
  <div class="row g8" style="padding:6px 0"><span class="tag tg-{cls}">{tag}</span><span class="mono f12">{ver}</span><span class="f12 t3 grow" style="text-align:right">{who}</span></div>{q}</div>'''


def diff(path, stat, lines):
    rows = []
    for kind, code, note in lines:
        c = {"-": "var(--ink-red)", "+": "var(--ink-green)", " ": "var(--text-3)"}[kind]
        bg = {"-": "color-mix(in srgb,var(--red) 9%,transparent)", "+": "color-mix(in srgb,var(--green) 10%,transparent)", " ": "transparent"}[kind]
        n = f'<span class="f11 t3" style="flex:none;font-family:inherit">{note}</span>' if note else ""
        rows.append(f'<div class="row g8" style="padding:2px 8px;background:{bg}"><span style="width:10px;color:{c};flex:none">{kind.strip()}</span><span class="grow ell" style="color:var(--text-2)">{code}</span>{n}</div>')
    return f'''<div style="margin:2px 0 10px;border-radius:10px;border:1px solid var(--hair);overflow:hidden">
  <div class="row g8 f12" style="padding:6px 10px;background:var(--fill)"><span class="mono w6 grow ell">{path}</span><span class="t3" style="flex:none">{stat}</span></div>
  <div class="mono f12" style="padding:4px 0;line-height:1.7">{"".join(rows)}</div></div>'''


def review_card(note):
    return f'''<div class="card" style="width:300px;flex:none;padding:14px 16px;display:flex;flex-direction:column;box-shadow:0 0 0 2px color-mix(in srgb,var(--orange) 55%,transparent)">
      <div class="row g8"><span class="sec grow">MR 审核</span><span class="tag tg-o">等你</span></div>
      <div class="row g10" style="margin-top:10px;padding:8px 10px;border-radius:12px;background:var(--fill)">{ME}<div class="col grow"><span class="f13 w6">你 · 林某</span><span class="f11 t3">项目设的「合入测试分支」审核人</span></div></div>
      <div class="f12 t2" style="margin-top:10px;line-height:1.6">{note}</div>
      <span class="grow"></span>
      <div class="row g8" style="margin-top:12px"><button class="abtn a-red" style="height:36px;flex:none;padding:0 14px">{I("undo",14)}打回</button><button class="abtn a-pri" style="height:36px;flex:1;justify-content:center;padding:0 10px">{I("check",15,2.6)}通过并合入</button></div>
      <div class="row g6 f12 t3" style="margin-top:8px">{I("key",12)}<span class="grow">用你的 GitLab 账号 <span class="mono t2">lin.x</span> 合入</span><span class="lnk">改 ›</span></div>
    </div>'''


# ---------- 1 测试分支冲突：Bot 在 port/ 分支上解完冲突，等审核 ----------
def p_port():
    port = "port/TK-20871-r2-1-dev-approval"
    lst = pub_list("pub1").replace("核对生效中 · 审批 2.18.0-fix.2", "测试分支有冲突 · 等你审核")
    head = pub_head(ORANGE_G, "pkg", "TK-20871 第 2 轮 → 测试环境", "发布任务 R-0412 · 发起人 林某 · 14:50 · 关掉客户端不影响",
                    pill_c("orange", "等你审核 MR"), tk_bar("审批中心：发起审批时点击分组，界面卡住", "TK-20871 · 审核通过 · 修复人 林某"))
    env = f'''<div class="card row g16" style="padding:12px 16px;align-items:stretch">{_env("测试环境","2.17.4","2.18.0-fix.2","等合入","o","合入后打包",TEST_G)}<span style="width:1px;background:var(--hair)"></span>{_env("正式环境","2.17.4","","未发布","n","测试通过 → 合回主分支 → 重新打包",PROD_G,True)}</div>'''
    pipe = _pipe([("合入测试分支", "ask", "冲突已解决 · 等你审核"), ("打包上传", "wait", "tita build"), ("发布到测试", "wait", "tita release"), ("核对生效", "wait", "读 Apollo 提交号"), ("通知测试人", "wait", "对上后发送")])
    left = (_crow(CK("orange", "!"), "和 TK-20802 改了同一处", "列表排序 · 测试分支上还没上线", "查看 ›")
            + f'<div class="row g8" style="padding:10px 0 6px;border-top:1px solid var(--hair)"><span class="f13 w6" style="flex:none">解冲突的改动</span><span class="f12 t3 mono grow ell">{port}</span><span class="f12 lnk" style="flex:none">看全部 ›</span></div>'
            + diff("src/approval/useApprovalGroups.ts", '<span style="color:var(--ink-green)">+1</span> <span style="color:var(--ink-red)">−2</span>', [
                ("-", "return list.filter(visible)", "本单"),
                ("-", "return list.sort(byName)", "TK-20802"),
                ("+", "return list.filter(visible).sort(byName)", ""),
            ]))
    review = review_card("冲突在单独的分支上解决，修复分支没动；合回主分支时仍用测过的修复分支。打回会回到修复人和 Bot。")
    rows = [("合入测试分支", '有冲突 · Bot 在单独分支上解决 · 试构建通过 · MR <span class="mono">!318</span>', "14:52 – 14:58", '<span class="tag tg-o">等审核</span>', False),
            ("打包上传", '<span class="mono">tita build</span> · 合入后在测试分支上打包', "—", '<span class="tag tg-n">等待</span>', True),
            ("发布到测试", '<span class="mono">tita release --app www --env TEST</span>', "—", '<span class="tag tg-n">等待</span>', True),
            ("核对生效", "Apollo TEST 的提交号要和本次打包一致", "—", '<span class="tag tg-n">等待</span>', True)]
    main = f'''<main class="glass pn grow" style="min-width:0">
{head}
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden">
  {env}
  {pipe}
  <div class="row g14" style="align-items:stretch">
    <div class="card grow" style="padding:14px 16px 4px;min-width:0"><div class="row g8" style="margin-bottom:6px"><span class="sec" style="flex:none">和测试分支有冲突</span><span class="f12 t3 grow ell" style="text-align:right"><span class="mono">!318 → dev-approval</span></span></div>{left}</div>
    {review}
  </div>
  {_table(rows)}
</div>
</main>'''
    right = aside(
        tests("待测", "n", "2.18.0-fix.2", "等合入", "第 1 轮 2.18.0-fix.1 王某打回 · 已归入第 1 轮"),
        _prod_card(True, False, False),
        log(("14:52:10", "试合并测试分支 · 1 处冲突"), ("14:52:12", "新建分支 · Bot 解冲突"), ("14:58:40", "试构建通过 · 通知你审核")))
    return lst + main + right


# ---------- 2 主分支冲突：已关 MR，开下一轮解冲突 ----------
def p_main_conflict():
    lst = pub_list("pub3").replace("测试已通过 · 待合回主分支", "主分支有冲突 · 第 2 轮修复中")
    head = pub_head(PROD_G, "rocket", "TK-20790 第 1 轮 → 正式环境", "发布任务 R-0415 · 王某 11:20 复测通过 · 林某 11:30 点了「合回主分支」",
                    pill_c("red", "主分支有冲突"), tk_bar("审批单撤回后状态错乱", "TK-20790 · Bot 修复中 · 第 2 轮"))
    env = f'''<div class="card row g16" style="padding:12px 16px;align-items:stretch">{_env("正式环境","2.17.4","","未发布","n","第 2 轮测过后再合回主分支",PROD_G)}<span style="width:1px;background:var(--hair)"></span>{_env("测试环境","2.18.0-fix.1","","复测通过","g","第 1 轮 · 王某 今天 11:20",TEST_G,True)}</div>'''
    pipe = _pipe([("合回主分支", "err", "有冲突 · 已开第 2 轮"), ("打包上传", "wait", "tita build"), ("发布到正式", "wait", "tita release"), ("核对生效", "wait", "读 Apollo 提交号"), ("通知", "wait", "对上后发送")])
    left = (_crow(CK("red", "!"), "主分支上 TK-20811 改了同一处", '<span class="mono">src/approval/ApprovalRevoke.tsx</span> · 10:58 合入 master', "查看 ›")
            + _crow(CK(), "已关掉 MR !322，开了第 2 轮", "Bot 在修复分支上合入最新的 master 解冲突", "")
            + _crow(CK("blue", "3"), "解完冲突照常走一遍", "机器检查 → 代码审核 → 发测试与复测 → 合回主分支", ""))
    nxt = f'''<div class="card" style="width:300px;flex:none;padding:14px 16px;display:flex;flex-direction:column">
      <div class="row g8"><span class="sec grow">第 2 轮</span><span class="tag tg-t">Bot 修复中</span></div>
      <div class="row g10" style="margin-top:10px;padding:8px 10px;border-radius:12px;background:var(--fill)"><span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:linear-gradient(160deg,#B58CFF,#7C4DDB)">{I("spark",15)}</span><div class="col grow"><span class="f13 w6">解主分支冲突</span><span class="f11 t3">11:33 开始 · 已用 4 分</span></div></div>
      <div class="f12 t2" style="margin-top:10px;line-height:1.6">第 1 轮的测试结果不再算数；第 2 轮复测通过后，再从这里合回主分支。</div>
      <span class="grow"></span>
      <button class="abtn a-sec" style="height:36px;width:100%;justify-content:center;margin-top:12px">进入工单看第 2 轮 ›</button>
    </div>'''
    rows = [("合回主分支", '试合并 <span class="mono">master</span> 有冲突 · 已关掉 MR <span class="mono">!322</span> · 开第 2 轮', "11:32", '<span class="tag tg-r">有冲突</span>', False),
            ("打包上传", '<span class="mono">tita build</span> · 合入后在 master 上重新打包', "—", '<span class="tag tg-n">等第 2 轮</span>', True),
            ("发布到正式", '<span class="mono">tita release --app www --env PROD</span>', "—", '<span class="tag tg-n">等第 2 轮</span>', True),
            ("核对生效", "Apollo PROD 的提交号要和本次打包一致", "—", '<span class="tag tg-n">等第 2 轮</span>', True)]
    main = f'''<main class="glass pn grow" style="min-width:0">
{head}
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden">
  {env}
  {pipe}
  <div class="row g14" style="align-items:stretch">
    <div class="card grow" style="padding:14px 16px 6px;min-width:0"><div class="row g8" style="margin-bottom:6px"><span class="sec" style="flex:none">和主分支有冲突</span><span class="f12 t3 grow ell" style="text-align:right"><span class="mono">fix/TK-20790 → master</span> · 1 个文件冲突</span></div>{left}</div>
    {nxt}
  </div>
  {_table(rows)}
</div>
</main>'''
    right = aside(
        tests("通过", "g", "2.18.0-fix.1", "王某 · 11:20", "第 1 轮 · 第 2 轮要重新复测"),
        _prod_card(False, False, False),
        log(("11:32:40", "试合并 master · 1 处冲突"), ("11:32:41", "关掉 MR !322 · 开第 2 轮"), ("11:32:42", "已通知林某")))
    return lst + main + right


for name, title, body in [("release-port", "发布 · 测试分支冲突", p_port()), ("mrmain-conflict", "发布 · 合回主分支冲突", p_main_conflict())]:
    (OUT / f"pc-{name}.html").write_text(page(title, "pub", body), encoding="utf-8")
    print("→", OUT / f"pc-{name}.html")
