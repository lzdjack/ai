#!/usr/bin/env python3
"""DP11 真实环境走查缺陷修复（06 §17、01 §10.15 / §10.20）：PC 两张。
① 工单页右栏的「验收检查」卡：这一轮的验收检查还没人确认时，审核通过按钮灰掉并说明原因，在右栏就地确认；
② 各种状态：确认以后、审核没成功的提示、单主干的「发布」页（还没开始 / 等发布执行器 / 交付完成）、
   删除项目、微调仓库配置里的重新探测、仓库地址自动补 .git。
外壳复用 shell_pc.py（顶栏、Dock、工单列表、输入框）和 pages_pc.py 的右栏。
用法：python3 scripts/gen-dp11.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, ticket_list, composer, page, board_page  # noqa: E402
from pages_pc import aside, CK  # noqa: E402

TITLE = "满减优惠券金额计算不对，下单优惠没生效"


def head(tab="对话", pill=("p-blue", "待我审核 · 第 1 轮"), title=TITLE, no="M-1"):
    tabs = [("对话", ""), ("代码改动", "2"), ("证据", "8"), ("执行日志", ""), ("发布", "")]
    th = "".join(f'<span{" class=\"on\"" if n == tab else ""}>{n}{(" <b>" + c + "</b>") if c else ""}</span>' for n, c in tabs)
    return f'''<header class="thead">
  <div class="row g12"><span class="ic-box" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",18,2.2)}</span>
    <div class="col grow" style="min-width:0"><h1 class="ell">{title}</h1><div class="f12 t3" style="margin-top:2px">{no} · <span style="color:var(--ink-red);font-weight:700">P1</span> · my-test · Bug · 修复人 林某 · 手动建单</div></div>
    <span class="pill {pill[0]}" style="flex:none">{pill[1]}</span></div>
  <div class="row g10" style="margin-top:10px"><div class="tab2">{th}</div><span class="grow"></span></div>
</header>'''


def check(t, ok=True):
    return f'<span class="row g6 f12" style="min-width:0">{CK() if ok else CK("orange", "!")}<span class="ell">{t}</span></span>'


def delivery_card():
    checks = ["修后构建通过", "既有测试全部通过", "修前复现测试失败", "修后复现测试通过", "撤掉修复后复现测试重新失败",
              "改之前验收检查失败", "改之后验收检查通过", "撤掉修复后验收检查重新失败"]
    grid = "".join(check(c) for c in checks)
    return f'''<div class="card" style="padding:14px 16px;margin-left:40px">
  <div class="row g8"><span class="f14 w7 grow">第 1 轮交付：已修复，等你确认</span><span class="f12 t3">AI 同事 · 20:38</span></div>
  <div class="row g12 f13" style="margin-top:10px;align-items:flex-start"><span class="t3" style="width:36px;flex:none">根因</span><span class="t2" style="line-height:1.6">满减券用严格大于比较门槛，且直接从小计里扣减优惠额，没有对结果做零值封底。</span></div>
  <div class="row g12 f13" style="margin-top:6px;align-items:flex-start"><span class="t3" style="width:36px;flex:none">改法</span><span class="t2" style="line-height:1.6">门槛改为大于等于，扣减后金额最低为 0，并补上等于门槛、低于门槛的测试。</span></div>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:7px 16px;margin:12px 0 0 48px">{grid}</div>
  <div class="row g8 f12 t3" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--hair)">{I("git",13)}<span>2 个文件 <span style="color:var(--ink-green)">+23</span> <span style="color:var(--ink-red)">−2</span></span><span class="mono">fix/my-test/M-1 · 14e5f19</span><span class="grow"></span><span>系统判定 · 通过 · L1</span></div>
</div>'''


def review_row(locked=True):
    note = (f'<span class="row g6 f12" style="color:var(--ink-orange)">{I("lock",13)}先在右栏确认验收检查，才能审核通过</span>' if locked
            else '<span class="f12 t3">审核对象 <span class="mono" style="color:var(--text)">14e5f19</span> · 第 1 轮</span>')
    dis = ' disabled style="padding:0 20px;opacity:.46;pointer-events:none"' if locked else ' style="padding:0 20px"'
    return f'''<div class="row g10" style="padding:12px 22px;border-top:1px solid var(--hair)">
  {note}<span class="grow"></span>
  <button class="cc-btn cc-btn-red">{I("undo",14)}打回并说明原因</button>
  <button class="cc-btn cc-btn-pri"{dis}>{I("check",15,2.6)}审核通过 14e5f19</button></div>'''


def accept_card(confirmed=False):
    who = ('<div class="kv2"><span class="t2">谁确认的</span><span class="f12">林某 · 20:41</span></div>' if confirmed
           else '<div class="kv2"><span class="t2">谁确认的</span><span class="f12" style="color:var(--ink-orange)">还没人确认</span></div>')
    pill = ('<span class="tag tg-g">已确认</span>' if confirmed else '<span class="tag tg-o">等你确认</span>')
    btns = ('<div class="f12 t3" style="margin-top:8px;line-height:1.6">改动碰到它就作废，要重新写、重新确认。</div>' if confirmed else
            f'''<div class="row g8" style="margin-top:10px"><button class="cc-btn cc-btn-sm cc-btn-sec grow">{I("eye",13)}看内容</button><button class="cc-btn cc-btn-sm cc-btn-pri grow">{I("check",13,2.6)}确认验收检查</button></div>
  <div class="f12 t3" style="margin-top:8px;line-height:1.6">确认的是「这份检查测的就是这个问题」，不是确认改动对不对。</div>''')
    st = "" if confirmed else ";border-color:color-mix(in srgb,var(--orange) 42%,var(--stroke));box-shadow:0 0 0 3px color-mix(in srgb,var(--orange) 10%,transparent)"
    return f'''<div class="card" style="padding:12px 14px{st}">
  <div class="mini row"><span class="grow">验收检查</span>{pill}</div>
  <div class="f13" style="line-height:1.55;margin-top:2px">期望：满 100 减 20 的券，小计正好 100 时也要减；减完不能是负数。</div>
  <div class="kv2"><span class="t2">谁写的</span><span class="f12">另一个看不到改动的 AI</span></div>
  <div class="kv2"><span class="t2">测试文件</span><span class="f12 mono ell" style="max-width:150px">test/fixed-coupon-acceptance.test.js</span></div>
  <div class="kv2"><span class="t2">系统跑过</span><span class="f12">改前失败 · 改后通过 · 撤掉又失败</span></div>
  {who}
  {btns}
</div>'''


def rail(confirmed=False):
    return aside(
        accept_card(confirmed),
        f'''<div class="card" style="padding:12px 14px"><div class="mini">经过</div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--green)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">建单 · 派给 AI 同事</div><div class="f12 t3">20:35</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">团队同事已分诊</div><div class="f12 t3">20:37 · 看了 19 秒</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--blue)"></span></div><div><div class="f13 w6">第 1 轮 · 等你审核</div><div class="f12 t3">20:38</div></div></div></div>''',
        f'''<div class="card" style="padding:12px 14px"><div class="mini">这一轮的 AI 任务</div>
  <div class="row g8" style="margin-top:4px"><span class="aid" style="width:24px;height:24px;border-radius:7px">{I("spark",12)}</span><span class="f13 w6 grow ell">修 M-1 第 1 轮</span><span class="f12 lnk" style="flex:none">去 AI 同事 ›</span></div>
  <div class="f12 t3" style="margin-top:6px">完整的检查记录、AI 的说明和证据都在那里。</div></div>''')


def chat(review_locked=True, toast=None):
    t = (f'<div style="position:absolute;left:50%;bottom:150px;transform:translateX(-50%)"><div class="cc-toast" style="border-color:color-mix(in srgb,var(--red) 34%,var(--border-ctl))">{I("alert",15,style="color:var(--ink-red)")}<span>{toast}</span></div></div>'
         if toast else "")
    return f'''<main class="glass pn grow" style="min-width:0;position:relative">
{head()}
<div class="col g12 grow" style="padding:12px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 56px);mask-image:linear-gradient(180deg,transparent 0,#000 56px)">
  <div class="divd">20:38 · 第 1 轮修好了，系统在新开的电脑上检查过</div>
  {delivery_card()}
</div>
{review_row(review_locked)}
{composer("M-1", "问这张单，或让 AI 同事再做点什么…")}
{t}
</main>'''


def p_accept():
    tl = ticket_list("20871").replace("点击分组后界面卡住", "满减优惠券金额计算不对").replace("第 2 轮交付 · 验证 3/4", "等你确认验收检查")
    tl = re.sub(r'(满减优惠券金额计算不对.*?)<span class="sc10 sc-t">Tita</span>', r'\1<span class="sc10 sc-t">手动</span>', tl, count=1, flags=re.S)
    return tl + chat(True) + rail(False)


# ---------- ② 各种状态 ----------
STATES_CSS = '''.root{height:2200px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:18px 20px;position:relative}
.ep .dlg{position:relative;left:auto;top:auto;transform:none;width:100%;padding:20px 22px;box-sizing:border-box}
.stg{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--hair);min-width:0}
.stg:first-child{border-top:0}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def stage(n, st, what, res):
    dot = {"ok": CK(), "run": f'<span class="ck" style="background:var(--btn-pri-bg)">{I("loader",11,2.6)}</span>',
           "wait": '<span class="ck" style="background:var(--fill)"></span>', "warn": CK("orange", "!")}[st]
    return f'<div class="stg">{dot}<span class="f13 w6" style="width:112px;flex:none">{n}</span><span class="f12 t2 grow ell" style="min-width:0">{what}</span>{res}</div>'


def rel_head(title, pill):
    return f'<div class="row g10"><span class="f15 w7 grow ell">{title}</span>{pill}</div>'


def pl(c, t):
    return f'<span class="pill" style="height:22px;color:var(--ink-{c});background:color-mix(in srgb,var(--{c}) 15%,transparent)">{t}</span>'


def p_states():
    # 1 确认以后
    s1 = f'''<div class="row g14" style="align-items:stretch"><div style="width:280px;flex:none">{accept_card(True)}</div>
  <div class="col g10 grow" style="justify-content:center;min-width:0"><div class="card" style="padding:12px 14px">{review_row(False).replace('padding:12px 22px;border-top:1px solid var(--hair)', 'padding:0;flex-wrap:wrap;gap:8px')}</div>
  <div class="f12 t3" style="line-height:1.6;padding:0 4px">确认后按钮马上能点；别人同时确认了，右栏刷新成他的名字，不报错。</div></div></div>'''
    # 2 审核没成功
    s2 = f'''<div class="card" style="padding:12px 14px">{review_row(False).replace('padding:12px 22px;border-top:1px solid var(--hair)', 'padding:0')}</div>
  <div class="row" style="justify-content:center"><div class="cc-toast" style="border-color:color-mix(in srgb,var(--red) 34%,var(--border-ctl))">{I("alert",15,style="color:var(--ink-red)")}<span>没审核成：这一轮又交了新的改动，看完最新一版再审</span></div></div>
  <div class="f12 t3" style="line-height:1.6;padding:0 4px">审核、打回、确认验收检查失败时都这样提示：用服务端给的那句话，按钮恢复可点；不再什么都不显示。</div>'''
    # 3 单主干 · 还没开始
    s3 = f'''<div class="card" style="padding:14px 16px">{rel_head("第 1 轮 → 合回主分支 main", pl("blue", "审核通过 · 待合回"))}
  <div class="f12 t3" style="margin-top:4px">这个项目的流程只合回主分支，不发测试，也不发正式</div>
  <div style="margin-top:8px">{stage("试合并", "wait", "在执行器上先合一遍，看有没有冲突", "")}{stage("开合并请求", "wait", "fix/my-test/M-2 → main", "")}{stage("审核合并请求", "wait", "按项目的合入审核人", "")}{stage("合入 main", "wait", "由发布执行器合入", "")}</div>
  <div class="row g10" style="margin-top:10px"><span class="f12 t3 grow">合入后这张单的交付就完成了</span><button class="cc-btn cc-btn-sm cc-btn-pri">{I("git",13)}合回主分支</button></div></div>'''
    # 4 等发布执行器
    s4 = f'''<div class="card" style="padding:14px 16px">{rel_head("第 1 轮 → 合回主分支 main", pl("orange", "等发布执行器"))}
  <div style="margin-top:8px">{stage("试合并", "ok", "没有冲突 · 3.9 秒", '<span class="tag tg-g">成功</span>')}{stage("开合并请求", "ok", "fix/my-test/M-2 → main", '<span class="tag tg-g">成功</span>')}{stage("审核合并请求", "ok", "林某通过 · 21:04", '<span class="tag tg-g">通过</span>')}{stage("合入 main", "warn", "排队等发布执行器 · 已等 6 分钟", '<span class="tag tg-o">等执行器</span>')}</div>
  <div class="cc-banner cc-banner-warn" style="margin-top:10px;align-items:flex-start">{I("alert",15)}<div class="col grow" style="gap:3px;min-width:0"><span class="f13 w6">现在没有在线的发布执行器</span><span class="f12 t2" style="line-height:1.55">合入主分支和发布要由发布执行器做。它一上线就接着合，不用重新点。</span></div><span class="f12 lnk w6" style="flex:none">去设置 · 执行器 ›</span></div></div>'''
    # 5 交付完成
    s5 = f'''<div class="row g14" style="align-items:stretch"><div class="card grow" style="padding:14px 16px;min-width:0">{rel_head("第 1 轮 → 合回主分支 main", pl("green", "已合入"))}
  <div style="margin-top:8px">{stage("试合并", "ok", "没有冲突 · 3.9 秒", '<span class="tag tg-g">成功</span>')}{stage("开合并请求", "ok", "fix/my-test/M-2 → main", '<span class="tag tg-g">成功</span>')}{stage("审核合并请求", "ok", "林某通过 · 21:04", '<span class="tag tg-g">通过</span>')}{stage("合入 main", "ok", "合入后 4265bd8 · 21:10", '<span class="tag tg-g">成功</span>')}</div>
  <div class="row g8" style="margin-top:10px;padding:9px 12px;border-radius:12px;background:var(--fill);min-width:0"><span class="f12 t3" style="flex:none;white-space:nowrap">合并请求</span><span class="mono f12 ell grow" style="min-width:0">fix/my-test/M-2 → main</span><span class="f12 lnk" style="flex:none">在 GitLab 打开 ↗</span></div></div>
  <div class="card" style="width:230px;flex:none;padding:12px 14px"><div class="mini">交付</div>
  <div class="row g8 f13" style="padding:5px 0">{CK()}代码审核已通过</div><div class="row g8 f13" style="padding:5px 0">{CK()}已合回主分支</div>
  <button class="cc-btn cc-btn-pri" style="width:100%;margin-top:8px">{I("check",14,2.6)}修复完成</button>
  <div class="f12 t3" style="margin-top:8px;line-height:1.55">流程里没有发正式这一段，合回主分支就算交付完了。</div></div></div>'''
    # 6 删除项目
    s6 = f'''<div class="dlg">
  <div class="row g10"><span class="ic-box" style="width:34px;height:34px;border-radius:10px;background:var(--btn-danger-bg)">{I("alert",16,2.2)}</span><div class="col grow"><span class="f17 w7">删除项目「my-test」？</span><span class="f12 t3">设置 · 项目 · 页头的「…」里</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="col g6 f13 t2" style="margin:14px 0 0;line-height:1.6"><span>· 不再收这个项目的单，仓库、环境、流程设置一起移进回收站</span><span>· 已经结了的单和操作记录都留着，可以在「操作记录」里恢复项目</span><span>· 删之前要先把还在修、还在发布的单停掉或结单</span></div>
  <div class="cc-banner cc-banner-warn" style="margin-top:12px">{I("alert",14)}<span class="f12 grow">还有 1 张单在修（M-3），先处理它才能删</span><span class="f12 lnk w6">去看 ›</span></div>
  <div class="row g10" style="margin-top:14px"><span class="grow"></span><span class="cc-btn cc-btn-sec">取消</span><span class="cc-btn cc-btn-danger-solid" style="opacity:.46">{I("alert",14,2.2)}删除项目</span></div></div>'''
    # 7 重新探测
    s7 = f'''<div class="card" style="padding:14px 16px">
  <div class="row g10"><span class="f15 w7 grow">微调仓库配置 · my-test</span><button class="cc-btn cc-btn-sm cc-btn-sec">{I("refresh",13,2.2)}重新探测</button></div>
  <div class="f12 t3" style="margin-top:4px">仓库里加了代码或改了 package.json 后点一下，不用把仓库移出再选</div>
  <div class="col" style="margin-top:8px">{stage("包管理器", "ok", "pnpm · 来自 package.json 的 packageManager", "")}{stage("构建命令", "ok", "pnpm build · 来自 scripts.build", "")}{stage("测试命令", "ok", "pnpm test · 来自 scripts.test", "")}{stage("怎么验证", "ok", "跑测试 · 没有页面，不用登记测试环境", "")}</div>
  <div class="f12 t3" style="margin-top:6px">21:02 探测过 · 用时 2 秒</div></div>'''
    # 8 地址补 .git
    s8 = f'''<div class="card" style="padding:14px 16px">
  <div class="f12 w6 t2">仓库地址</div>
  <div class="cc-input" style="margin-top:6px;height:36px;display:flex;align-items:center"><span class="mono f13 ell">http://gitlab.example.com/team/my-test.git</span></div>
  <div class="row g6 f12" style="margin-top:8px;color:var(--ink-green)">{I("check",13,2.6)}<span>地址补上了 .git 后连通了 · 看得到 1 个仓库 · 319 毫秒</span></div>
  <div class="row g12" style="margin-top:12px"><div class="col g6 grow"><span class="f12 w6 t2">怎么登录</span><div class="cc-select"><span class="cc-sel-val">访问令牌</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></div></div>
  <div class="col g6 grow"><span class="f12 w6 t2">合并方式</span><div class="cc-select"><span class="cc-sel-val">保留合并记录</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></div></div></div>
  <div class="f12 t3" style="margin-top:8px">下拉只有一个箭头，文字一行放下</div></div>'''
    # 9、10 一张单改了两个仓（DP13d）：按依赖先后逐仓合入，各仓由自己的审核人审
    def repo(name, sub, tag, last=True):
        return (f'<div class="row g10" style="min-width:0"><span class="mono f12 w6 ell" style="width:120px;flex:none">{name}</span>'
                f'<span class="f12 t2 grow ell">{sub}</span>{tag}<span class="f12 lnk" style="flex:none">在 GitLab 打开 ↗</span></div>')
    def repos(*rows):
        return f'<div class="col g8" style="margin-top:10px;padding:9px 12px;border-radius:12px;background:var(--fill);min-width:0">{"".join(rows)}</div>'
    ok, wait = '<span class="tag tg-g">已合入</span>', '<span class="tag tg-o">等审核</span>'
    pair = "fix/okr/M-6 → main"
    s9 = f'''<div class="card" style="padding:14px 16px">{rel_head("第 1 轮 → 合回主分支 main", pl("blue", "合入中"))}
  <div class="f12 t3" style="margin-top:4px">这个项目的流程只合回主分支，不发测试，也不发正式</div>
  <div style="margin-top:8px">{stage("试合并", "ok", "没有冲突 · 2.6 秒", '<span class="tag tg-g">成功</span>')}{stage("开合并请求", "ok", pair, '<span class="tag tg-g">成功</span>')}{stage("审核合并请求", "warn", "等 赵某 审核", wait)}{stage("合入 main", "wait", "由发布执行器合入", "")}</div>
  {repos(repo("tita-ui-kit", "林某通过", ok), repo("tita-okr-web", "审核人：赵某", wait))}</div>'''
    s10 = f'''<div class="row g14" style="align-items:stretch"><div class="card grow" style="padding:14px 16px;min-width:0">{rel_head("第 1 轮 → 合回主分支 main", pl("green", "已合入"))}
  <div style="margin-top:8px">{stage("试合并", "ok", "没有冲突 · 2.6 秒", '<span class="tag tg-g">成功</span>')}{stage("开合并请求", "ok", pair, '<span class="tag tg-g">成功</span>')}{stage("审核合并请求", "ok", "赵某通过 · 15:32", '<span class="tag tg-g">通过</span>')}{stage("合入 main", "ok", "合入后 91c0e7d · 15:33", '<span class="tag tg-g">成功</span>')}</div>
  {repos(repo("tita-ui-kit", "林某通过", ok), repo("tita-okr-web", "赵某通过", ok))}</div>
  <div class="card" style="width:210px;flex:none;padding:12px 14px"><div class="mini">交付</div>
  <div class="row g8 f13" style="padding:5px 0">{CK()}代码审核已通过</div><div class="row g8 f13" style="padding:5px 0">{CK()}已合回主分支</div>
  <button class="cc-btn cc-btn-pri" style="width:100%;margin-top:8px">{I("check",14,2.6)}修复完成</button></div></div>'''
    tiles = [
        tile(1, "验收检查确认以后", "右栏卡片变成已确认，审核通过能点", s1),
        tile(2, "审核没成功", "任何一次审核类操作失败都弹这句", s2),
        tile(3, "单主干 · 还没开始合", "发布页按项目流程显示步骤，不写测试环境", s3),
        tile(4, "单主干 · 等发布执行器", "没有在线的发布执行器时写清楚", s4),
        tile(5, "单主干 · 交付完成", "合回主分支就是最后一步，修复完成能点", s5),
        tile(6, "删除项目", "还有单在修时删除按钮灰掉", s6),
        tile(7, "微调仓库配置 · 重新探测", "探测结果用中文写", s7),
        tile(8, "仓库地址自动补 .git", "原地址被平台转到 .git 时自动补上再试一次", s8),
        tile(9, "一张单改了两个仓 · 正在合", "按依赖先后逐仓合入，各仓由自己的审核人审", s9),
        tile(10, "一张单改了两个仓 · 都合完了", "两个仓都合回主分支才算交付完", s10),
    ]
    return f'<div class="sg">{"".join(tiles)}</div>'


(OUT / "pc-dp11-accept.html").write_text(page("工单 · 确认验收检查", "chat", p_accept()), encoding="utf-8")
(OUT / "pc-dp11-states.html").write_text(board_page("真实走查修复 · 各种状态", p_states(), STATES_CSS), encoding="utf-8")
print("→ pc-dp11-accept / pc-dp11-states")
