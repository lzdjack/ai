#!/usr/bin/env python3
"""CF1 工单自定义字段（06 §4.8、01 §10.19）：把对方平台上的字段带进云匠。
PC 四张：连接器抽屉里的「自定义字段」和收单规则的字段条件；「添加字段」弹窗；工单页显示和筛选；各种状态。
手机一板四屏：工单信息、按字段筛选、筛选后的列表、从工单标题进去。
外壳复用 shell_pc.py、gen-pages 出的 pc-connectors.html（所以排在它后面）和 shell_m.py，控件用组件库 .cc-*。
用法：python3 scripts/gen-custom-fields.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import row as lrow, status, tabbar  # noqa: E402
from shell_pc import I, board_page, composer, page, ticket_head, ticket_list  # noqa: E402

CHEV = f'<span class="cc-sel-caret">{I("chevd",13)}</span>'
SRC = '<span class="{c}" style="background:linear-gradient(155deg,#4FA3FF,#1D6FE0)">J</span>'

CSS = '''
.tsec2{border-radius:15px;padding:12px 14px;background:color-mix(in srgb,var(--text) 4%,transparent);border:1px solid var(--hair);display:flex;flex-direction:column;gap:9px;flex:none}
html.dark .tsec2{background:rgba(255,255,255,.038)}
.tsec2-h{display:flex;align-items:center;gap:7px;font-size:12.5px;font-weight:700;color:var(--text)}
.flab2{font-size:11.5px;font-weight:600;color:var(--text-3);margin-bottom:5px;display:flex;align-items:center;gap:6px}
.flab2>span{font-weight:400}
.ic3{width:38px;height:38px;border-radius:11px;color:#fff;font-weight:800;font-size:15px;display:inline-flex;align-items:center;justify-content:center;flex:none}
.mchip{height:22px;padding:0 7px;border-radius:6px;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue);font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;flex:none}
.mtags{display:flex;align-items:center;gap:6px;height:var(--ctl-md);padding:0 9px;border-radius:var(--r-md);background:var(--well);border:1px solid var(--hair);min-width:0}
.srcf{border-radius:12px;background:var(--glass-2);border:1px solid var(--hair);overflow:hidden}
.srcr{display:grid;grid-template-columns:minmax(0,1fr) 84px minmax(0,1.35fr) 52px;gap:12px;align-items:center;min-height:40px;padding:4px 12px;font-size:12.5px}
.srcr+.srcr{border-top:1px solid var(--hair)}.srcr.srch{min-height:28px;font-size:11.5px;color:var(--text-3)}
.srcr>*{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pk{display:grid;grid-template-columns:18px minmax(0,1fr) 84px minmax(0,1.3fr);gap:12px;align-items:center;min-height:46px;padding:4px 12px;border-radius:11px}
.pk.on{background:color-mix(in srgb,var(--blue) 9%,transparent)}.pk.off{opacity:.5}
.pk>*{min-width:0}
'''


# ---------- 共用零件 ----------
def sel(v, cls="", st=""):
    return f'<div class="cc-select {cls}" style="{st}"><span class="cc-sel-val">{v}</span><span class="cc-sel-sp"></span>{CHEV}</div>'


def frow(name, kind, opts, act='<span class="t3" style="text-align:right">移除</span>'):
    return f'<div class="srcr"><span class="w6">{name}</span><span class="t2">{kind}</span><span class="t3">{opts}</span>{act}</div>'


HEAD = '<div class="srcr srch"><span>字段</span><span>类型</span><span>现在有的选项</span><span></span></div>'
F_MOD = ("所属模块", "单选", "支付、订单、会员 等 6 个")
F_BIZ = ("业务线", "单选", "国内、海外")
F_CUS = ("受影响客户", "文字", "没有固定选项")


def fields_sec(body, right="", hint="带过来以后，工单页、列表筛选、收单规则和 AI 都能用"):
    return f'''<div class="tsec2"><div class="tsec2-h"><span>3. 自定义字段</span><span class="f11 t3 ell" style="font-weight:400">{hint}</span><span class="grow"></span>{right}</div>{body}</div>'''


ADD = f'<button class="cc-btn cc-btn-xs cc-btn-glass" style="flex:none">{I("plus",12,2.4)}添加字段</button>'


def cond(name, vals, warn=""):
    chips = "".join(f'<span class="mchip">{v} ×</span>' for v in vals)
    return f'''<div class="row g8"><div style="width:150px;flex:none">{sel(name)}</div><span class="f12 t3" style="flex:none">是其中之一</span>
  <div class="mtags grow">{chips}{warn}<span class="f11 lnk w6" style="margin-left:auto;white-space:nowrap">+ 选项</span></div><span class="cc-close" style="flex:none">{I("x",13,2.2)}</span></div>'''


# ---------- ① 连接器抽屉 ----------
def drawer():
    return f'''<div class="cc-scrim"></div>
<div class="cc-drawer">
  <div class="cc-drawer-hd">{SRC.format(c="ic3")}
    <div class="grow" style="min-width:0"><div class="row g8"><span style="font-size:17px;font-weight:800">编辑工单连接器 · 公司 Jira</span><span class="cc-tag cc-tag-n">公司共用</span><span class="cc-tag cc-tag-g">鉴权通过</span></div>
      <div class="f11 t3" style="margin-top:2px">按项目设置收哪些单，保存前可以先试采</div></div>
    <span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="cc-drawer-bd" style="gap:11px;padding:14px 22px">
    <div class="tsec2" style="padding:10px 14px"><div class="tsec2-h"><span>1. 平台连接与只读鉴权</span><span class="grow"></span><span class="row g6 f12" style="color:var(--ink-green);font-weight:600">{I("check",12,3)}bot-jira · 只读 6 个 Jira 项目</span>{I("chevd",13,style="color:var(--text-3)")}</div></div>
    <div class="tsec2">
      <div class="tsec2-h"><span>2. 收单规则</span><span class="f11 t3" style="font-weight:400">每个项目一条 · 命中的单收进对应项目</span><span class="grow"></span><div class="cc-seg cc-seg-sm" style="flex:none"><span class="on">轮询 · 每 2 分钟</span><span>Webhook</span></div></div>
      <div class="row g8"><div class="cc-tabs" style="height:var(--ctl-sm)"><button class="cc-tab is-active">收银</button><button class="cc-tab">会员</button><button class="cc-tab">OKR</button></div><span class="f11 lnk w6">+ 再收进一个项目</span><span class="grow"></span><span class="f11 t3">删除这条规则</span></div>
      <div class="row g10"><div style="width:150px;flex:none"><div class="flab2">收进云匠项目</div>{sel("收银")}</div>
        <div class="grow" style="min-width:0"><div class="flab2">监听的 Jira 项目</div><div class="mtags"><span class="mchip">SHOP · 商城 ×</span><span class="f11 lnk w6" style="margin-left:auto">+ 添加</span></div></div>
        <div style="width:150px;flex:none"><div class="flab2">进入这个状态就收</div>{sel("AI修复")}</div></div>
      <div><div class="flab2">字段条件<span>同时满足才收进「收银」</span></div>
        <div class="col g8">{cond("所属模块", ["支付", "退款"])}{cond("业务线", ["国内"])}</div>
        <div class="row g8" style="margin-top:8px"><span class="f11 lnk w6">+ 再加一个条件</span></div></div>
      <div class="row g8 f11 t3" style="border-top:1px solid var(--hair);padding-top:9px"><span class="grow">类型、环境、修复人、复测人、优先级对照</span><span class="lnk w6">展开 5 项 ›</span></div>
    </div>
    {fields_sec(f'<div class="srcf">{HEAD}{frow(*F_MOD)}{frow(*F_BIZ)}{frow(*F_CUS)}</div><div class="row g10"><span class="f12 t2" style="flex:none">字段条件都对不上的单</span><div style="width:226px">{sel("让 AI 自己找，拿不准问一句", "cc-select-sm")}</div></div>', ADD)}
  </div>
  <div class="cc-drawer-ft"><button class="cc-btn cc-btn-ghost" style="color:var(--ink-red);padding:0 8px">停用 / 删除</button><span class="grow"></span>
    <button class="cc-btn cc-btn-lg cc-btn-sec">取消</button><button class="cc-btn cc-btn-lg cc-btn-glass">{I("search",14)}试采预览</button><button class="cc-btn cc-btn-lg cc-btn-pri">保存鉴权与收单规则</button></div>
</div>'''


# ---------- ② 添加字段弹窗 ----------
def pick(name, kind, opts, st=""):
    box = f'<span class="cc-checkbox{" is-checked" if st in ("on", "off") else ""}">{I("check",11,3) if st in ("on", "off") else ""}</span>'
    return f'<div class="pk {st}">{box}<span class="f13 w6 ell">{name}</span><span class="f12 t2">{kind}</span><span class="f12 t3 ell">{"已经添加" if st == "off" else opts}</span></div>'


def dlg_hd(t, s):
    return f'<div class="row g10" style="padding:18px 22px 12px"><div class="col grow" style="min-width:0"><span class="f17 w7">{t}</span><span class="f12 t3 ell">{s}</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>'


def dialog():
    rows = (pick("所属模块", "单选", "支付、退款、订单、会员、营销、发票", "on") + pick("业务线", "单选", "国内、海外", "on")
            + pick("受影响客户", "文字", "没有固定选项", "on") + pick("需求来源", "多选", "客户反馈、内部测试、巡检")
            + pick("客户等级", "单选", "S、A、B、C") + pick("期望上线日期", "日期", "没有固定选项") + pick("验收人", "人员", "没有固定选项"))
    return f'''<div class="cc-scrim" style="z-index:var(--z-dialog)"></div><div class="cc-dialog cc-dialog-lg">
  {dlg_hd("添加字段", "从公司 Jira 选，名称、类型和选项自动带过来")}
  <div class="col" style="padding:0 22px 14px;gap:10px"><div class="cc-search">{I("search",14)}<span class="t3 f13 grow">搜字段名</span><span class="f12 t3">共 66 个</span></div>
  <div class="col" style="gap:2px">{rows}</div>
  <div class="f12 t3" style="line-height:1.6">标题、优先级、环境、经办人这些云匠本来就有，在收单规则里对应，不用在这里加。</div></div>
  <div class="cc-drawer-ft"><span class="f12 t2">选了 3 个 · 最多 20 个</span><span class="grow"></span><button class="cc-btn cc-btn-sec">取消</button><button class="cc-btn cc-btn-pri">添加 3 个字段</button></div></div>'''


# ---------- ③ 工单页 ----------
def kv(a, b, c=""):
    return f'<div class="kv2"><span class="t2">{a}</span><span class="f12 ell" style="max-width:150px;{c}">{b}</span></div>'


def filter_pop():
    it = lambda n, c, on=False: f'<div class="cc-menu-item"><span class="cc-checkbox{" is-checked" if on else ""}">{I("check",11,3) if on else ""}</span><span class="cc-mi-main">{n}</span><span class="f12 t3">{c}</span></div>'
    return f'''<div class="cc-menu" style="position:absolute;left:312px;top:88px;width:262px;z-index:30">
  <div class="row g8" style="padding:6px 10px 8px"><span class="f13 w7 grow">筛选</span><span class="f12 lnk">清除</span></div>
  <div class="cc-menu-item"><span class="cc-mi-main">类型</span><span class="f12 t3">全部</span>{I("chevr",12)}</div>
  <div class="cc-menu-item"><span class="cc-mi-main">标签</span><span class="f12 t3">全部</span>{I("chevr",12)}</div>
  <div class="cc-menu-divider"></div>
  <div class="row g8 f12 t3" style="padding:6px 10px 4px"><span class="grow">所属模块</span><span>公司 Jira</span></div>
  {it("支付", 2, True)}{it("退款", 1, True)}{it("订单", 3)}{it("没填", 1)}
  <div class="cc-menu-divider"></div>
  <div class="cc-menu-item"><span class="cc-mi-main">业务线</span><span class="f12 t3">全部</span>{I("chevr",12)}</div></div>'''


def ticket():
    tl = ticket_list("3320").replace("目标对齐后父目标不更新", "付款后订单一直显示未付").replace("缺修复人 · 经办人没关联", "收银 · 支付")
    bar = f'<div class="row g6" style="padding:8px 8px 2px"><span class="cc-btn cc-btn-xs cc-btn-glass">{I("filter",12)}筛选 1 项</span><span class="mchip" style="min-width:0;flex:0 1 auto">所属模块：支付、退款 ×</span></div>'
    i = tl.index('<div class="g10h')
    tl = tl[:i] + bar + tl[i:]
    # 只留筛选后的 3 张：每组标题和行按真实结果写
    head_html, _ = tl[:i + len(bar)], None
    from shell_pc import trow
    rows = [("20871", "王芳", "#7FB2FF,#4C7DF0", "blue", "退款成功后余额没更新", "j", "收银 · 第 2 轮交付", "8 分钟", "", None),
            ("3341", "赵磊", "#7FD6C2,#3BAE97", "teal", "扫码支付偶尔重复扣款", "j", "收银 · 浏览器验证中", "", "", 84),
            ("3320", "王某", "#7FB2FF,#4C7DF0", "red", "付款后订单一直显示未付", "j", "收银 · 等你开工", "", "", None)]
    body = "".join(f'<div class="g10h">{g}<span>1</span></div>{trow(r, r[0] == "3320")}' for g, r in zip(["等你决定", "Bot 修复中", "需要处理"], rows))
    left = head_html.replace('class="f13 t3">8<', 'class="f13 t3">3<') + body + "</section>"
    head = ticket_head("对话", title="付款后订单一直显示未付", tid="SHOP-3320", src="JIRA",
                       meta='SHOP-3320 · <span style="color:var(--ink-orange)">P1</span> · 收银 · 修复人 林某 · 测试人 王某', pill=("p-orange", "等你开工")).replace(" <b>3</b>", "").replace(" <b>4</b>", "")
    main = f'''<main class="glass pn grow" style="min-width:0">{head}
<div class="col g12 grow" style="padding:16px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden">
  <div class="card flat" style="padding:12px 16px;margin-left:40px"><div class="row g8"><span class="sc10 sc-j">Jira</span><span class="f13 w7 grow">原单 · 问题描述</span><span class="f12 t3">提单人 王某 · 今天 14:50</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">用微信扫码付款成功，回到订单页还是「未付款」，刷新也没变，客户以为没付成又付了一次。</div></div>
  <div class="divd">14:58 从 Jira 收进来 · 所属模块是「支付」，收进收银项目</div>
  <div class="row g10" style="align-items:flex-start"><span class="cc-avatar-team">{I("users",15,2.2)}</span><div class="cc-card cc-uis grow">
    <div class="row g8"><span class="f14 w7 grow">团队同事 · 分诊</span><span class="f12 t3">14:59</span></div>
    <div class="f13 t2" style="line-height:1.6">单子的所属模块是支付，说的是付款结果没同步到订单，和 SHOP-3188 很像。影响客户付款，建议保持 P1。</div>
  </div></div>
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span><div class="card row g12 grow" style="padding:11px 14px;min-width:0"><span class="f14 w7">第 1 轮</span><span class="f12 t2 grow ell">还没开修 · 点开工后以林某的身份修</span><span class="cc-btn cc-btn-sm cc-btn-pri">开工</span></div></div>
</div>{composer("SHOP-3320")}</main>'''
    right = f'''<aside class="glass pn" style="width:276px;flex:none;padding:16px;gap:12px">
<div class="card" style="padding:12px 14px"><div class="mini">谁来处理</div>{kv("修复人","林某")}{kv("测试人","王某（提单人）")}</div>
<div class="card" style="padding:12px 14px"><div class="row g8"><span class="mini grow">原单字段</span><span class="f11 t3">来自公司 Jira</span></div>{kv("所属模块","支付")}{kv("业务线","国内")}{kv("受影响客户","华东区 3 家门店")}{kv("需求来源","没填","color:var(--text-3)")}
  <div class="f11 t3" style="margin-top:6px;line-height:1.6">15:02 更新 · 在 Jira 改了，这里会跟着变</div></div>
<div class="card" style="padding:12px 14px"><div class="mini">经过</div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--green)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">从 Jira 收单</div><div class="f12 t3">14:58 · 所属模块「支付」</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span></div><div><div class="f13 w6">团队同事分诊</div><div class="f12 t3">14:59</div></div></div></div></aside>'''
    return left + main + right + filter_pop()


# ---------- ④ 各种状态 ----------
BCSS = CSS + '''.root{height:1340px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:16px 20px;position:relative}
.urow{display:flex;align-items:center;gap:10px;padding:11px 14px;border-radius:14px;background:var(--glass-2)}
'''


def tile(no, name, when, body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'


def warn(t, act=""):
    return f'<div class="row g8 f12" style="color:var(--ink-orange);line-height:1.55;align-items:flex-start">{I("alert",13)}<span class="grow">{t}</span>{act}</div>'


def lnk(t):
    return f'<span class="f12 lnk w6" style="flex:none;white-space:nowrap">{t}</span>'


def urow(key, title, tag, act="去回答 ›"):
    return f'<div class="urow"><span class="sc10 sc-j">{key}</span><span class="f13 w6 ell grow">{title}</span><span class="cc-tag cc-tag-o" style="flex:none">{tag}</span>{lnk(act) if act else ""}</div>'


def states():
    empty = f'<div class="cc-empty cc-empty-dashed" style="padding:18px"><span class="f13 w6">还没有带过来的字段</span><span class="f12 t3" style="line-height:1.6">比如团队在 Jira 用「所属模块」分活，加进来就能按它收单和筛选</span><span class="cc-btn cc-btn-sm cc-btn-pri" style="margin-top:4px">{I("plus",12,2.4)}添加字段</span></div>'
    skel = "".join(f'<div class="cc-skeleton" style="height:14px;width:{w}%"></div>' for w in (82, 64, 74))
    s1 = fields_sec(empty)
    s2 = (f'<div class="card" style="padding:14px 16px"><div class="row g8" style="margin-bottom:12px"><span class="cc-spinner cc-spinner-sm"></span><span class="f13 w6">正在向公司 Jira 要字段列表</span></div><div class="col g10">{skel}</div></div>'
          f'<div class="card" style="padding:14px 16px"><div class="f13 w6" style="color:var(--ink-red)">没拿到字段列表</div><div class="f12 t2" style="margin:5px 0 10px;line-height:1.6">公司 Jira 拒绝了这个账号（403）。让 Jira 管理员给 bot-jira 开浏览权限，再试一次。已经添加的字段照常收。</div><span class="cc-btn cc-btn-xs cc-btn-sec">{I("refresh",12,2.2)}再试一次</span></div>')
    s3 = (urow("SHOP-3352", "优惠券叠加后金额不对", "所属模块「营销」没有规则收")
          + warn("Jira 上新增了选项「营销」，还没有哪条收单规则收它。AI 在自己找，今天有 3 张，这张拿不准。")
          + f'<div class="card" style="padding:12px 14px"><div class="f13 w7">这张单的代码在哪？</div><div class="row g10" style="margin-top:8px"><div class="grow">{sel("收银")}</div><span class="cc-btn cc-btn-pri">开始修</span></div><div class="row g8" style="margin-top:10px"><span class="cc-checkbox is-checked">{I("check",11,3)}</span><span class="f12 t2">以后所属模块是「营销」的都收进「收银」</span></div></div>')
    gone = '<span class="cc-tag cc-tag-o" style="justify-self:end;padding:0 6px">找不到</span>'
    s4 = (fields_sec(f'<div class="srcf">{frow("所属模块","单选","支付、退款 等 6 个",gone)}{frow(*F_BIZ)}</div>'
          + warn("Jira 上已经没有「所属模块」。以前的单还留着原来的值；用它做条件的「收银」「会员」两条规则先停用，新单由 AI 自己找。", lnk("换一个字段")), ADD))
    s5 = (f'<div class="dlg" style="position:relative;left:auto;top:auto;transform:none;width:100%;box-sizing:border-box;padding:18px 20px"><div class="row g8"><span class="f17 w7 grow">先改收单规则，再移除「所属模块」</span><span class="cc-close">{I("x",15,2.2)}</span></div>'
          f'<div class="f13 t2" style="margin:8px 0 12px;line-height:1.65">「收银」「会员」两条规则拿它做条件，移除以后就分不清收进哪个项目。</div><div class="row g10"><span class="grow"></span><span class="cc-btn cc-btn-sec">知道了</span><span class="cc-btn cc-btn-pri">去改规则</span></div></div>'
          + f'<div class="row g8 f12 t2" style="padding:0 4px">{I("undo",13)}<span class="grow">没有规则用的字段直接移除，10 秒内可以撤销；再加回来，以前的值还在</span></div>')
    s6 = (fields_sec(f'<div class="srcf">{frow(*F_MOD, act="<span></span>")}{frow(*F_BIZ, act="<span></span>")}</div>', f'<span class="cc-btn cc-btn-xs cc-btn-glass cc-btn-locked" style="flex:none">{I("lock",11)}添加字段</span>')
          + f'<div class="row g8 f12 t3" style="padding:0 4px">{I("lock",12)}<span>要有管理连接器的权限才能增减字段，可以找空间管理员</span></div>')
    s7 = (fields_sec(f'<div class="row g8 f13 t2" style="line-height:1.6">{I("pkg",15)}<span class="grow">这个连接器的插件还不能列出对方的字段。升级到新版就能用，收单不受影响。</span>{lnk("去看更新 ›")}</div>', "")
          )
    s8 = (f'<div class="tsec2"><div class="tsec2-h"><span>试采：收银这条命中 2 张</span><span class="grow"></span><span class="f11 t3" style="font-weight:400">只预览，不建单</span></div>'
          f'<div class="urow" style="padding:8px 12px"><span class="sc10 sc-j">SHOP-3320</span><span class="f12 w6 ell grow">付款后订单一直显示未付</span><span class="f12 t3">所属模块 支付 · 业务线 国内</span></div>'
          f'<div class="urow" style="padding:8px 12px"><span class="sc10 sc-j">SHOP-3341</span><span class="f12 w6 ell grow">退款成功后余额没更新</span><span class="f12 t3">所属模块 退款 · 业务线 国内</span></div></div>'
          + warn("最近 50 张里还有 4 张「营销」、1 张没填所属模块，没有规则收。", lnk("加一条规则")))
    t = [("还没加字段", "连接器抽屉第 3 段的空态", s1), ("正在拿、没拿到", "「添加字段」弹窗里；没拿到写原因", s2),
         ("对方新增了选项", "设置 → 来源采集；答一句，可以顺手记住", s3), ("对方把字段删了", "用到它的规则停用，单子照收", s4),
         ("移除还在用的字段", "先说清哪几条规则在用", s5), ("没有权限", "看得到、改不了", s6),
         ("插件还不支持", "收单照常；没有新版可升时不显示「去看更新」", s7), ("试采时先看一眼", "保存前就能发现哪些值没人收", s8)]
    return '<div class="sg">' + "".join(tile(i + 1, *x) for i, x in enumerate(t)) + "</div>"


# ---------- ⑤ 手机 ----------
def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav(back, title, r='<span aria-hidden="true"></span>'):
    return f'<div class="nav"><span class="bk">{I("chevr",20,style="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{r}</div>'


def mrow(a, b, c="var(--text-2)"):
    return f'<div class="row g10" style="min-height:44px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">{a}</span><span class="ell" style="font-size:15px;color:{c};max-width:200px">{b}</span></div>'


def group(t, sub, rows):
    return f'<div class="row g8" style="margin:16px 4px 7px"><span class="f13 t3 grow">{t}</span><span class="f12 t3">{sub}</span></div><div class="dcard" style="margin:0;padding:0 14px;border-radius:18px">{rows}</div>'


def m_info():
    return phone(nav("对话", "工单信息") + f'''<div class="pad"><div style="font-size:19px;font-weight:700;line-height:1.35;margin-top:4px">付款后订单一直显示未付</div><div class="f13 t3" style="margin-top:3px">SHOP-3320 · P1 · 收银</div>
{group("谁来处理", "", mrow("修复人","林某") + mrow("测试人","王某"))}
{group("原单字段", "来自公司 Jira", mrow("所属模块","支付") + mrow("业务线","国内") + mrow("受影响客户","华东区 3 家门店") + mrow("需求来源","没填","var(--text-3)"))}
<div class="f12 t3" style="margin:8px 4px;line-height:1.6">15:02 更新 · 要改去 Jira 原单改</div>
{group("来源", "", mrow("原单","打开 Jira ↗","var(--ink-blue)") + mrow("收进来","今天 14:58"))}</div>''')


def m_sheet(back, sheet):
    return phone(back, f'<div class="cc-m-scrim" style="position:absolute;inset:0"></div><div class="sheet">{sheet}</div>')


def ck(n, c, on=False):
    return f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">{n}</span><span class="f13 t3">{c}</span><span class="cc-m-checkbox{" is-checked" if on else ""}">{I("check",13,3) if on else ""}</span></div>'


def list_back(title):
    r = lambda t, s: f'<div class="dcard" style="margin:0 0 10px;padding:14px;border-radius:18px"><div style="font-size:15px;font-weight:600">{t}</div><div class="f12 t3" style="margin-top:3px">{s}</div></div>'
    return f'<div class="pad"><div class="lgt" style="margin:8px 0 14px">{title}</div>{r("付款后订单一直显示未付","收银 · 等你开工")}{r("扫码支付偶尔重复扣款","收银 · 验证中")}{r("退款成功后余额没更新","收银 · 等你审核")}</div>'


def m_filter():
    g = '<div style="width:38px;height:5px;border-radius:9px;background:var(--text-3);opacity:.4;margin:0 auto 10px"></div>'
    return m_sheet(list_back("工单"), f'''{g}<div class="row"><span class="grow" style="font-size:18px;font-weight:700">筛选</span><span class="f14 lnk">清除</span></div>
{mrow("类型","全部 ›")}{mrow("标签","全部 ›")}
<div class="row g8" style="margin:14px 0 6px"><span class="f13 t3 grow">所属模块</span><span class="f12 t3">公司 Jira</span></div>
{ck("支付",2,True)}{ck("退款",1,True)}{ck("订单",3)}{ck("没填",1)}{mrow("业务线","全部 ›")}
<button class="cc-m-btn cc-m-btn-lg cc-m-btn-pri" style="width:100%;margin-top:12px">看 3 张单</button>''')


def m_list():
    """筛选后的列表：搜索框右边的「筛选」变蓝、带个数，条件一项一个，点掉就去掉；张数和底部按钮说的一致"""
    chip = lambda t: f'<span class="row" style="height:28px;padding:0 10px;border-radius:14px;gap:5px;font-size:12px;font-weight:600;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue)">{t} {I("x",11,2.4)}</span>'
    r = lambda n, g, st, t, s, tm, on="": lrow(n, g, st, t, "", f'<span class="ls ell">{s}</span>', f'<span class="tm">{tm}</span>')
    stat = lambda n, t, c="": f'<div class="stat glass"><b style="{c}">{n}</b><span>{t}</span></div>'
    return phone(f'''<div class="pad"><div class="row" style="margin-top:6px"><div class="grow"><div class="cap">12月22日 周二</div><div class="lgt">工单</div></div><span class="nb2 glass" style="color:var(--ink-blue)">{I("plus",18,2.2)}</span><span class="nb2 glass" style="margin:0 8px">{I("bell",17)}</span><span class="me">林</span></div>
<div class="row g8" style="margin-top:12px"><div class="search glass grow" style="margin-top:0">{I("search",17)}<span>搜索工单、MR、发布</span></div>
<span style="height:var(--m-input-h);padding:0 12px;border-radius:12px;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue);font-size:14px;font-weight:600;display:inline-flex;align-items:center;gap:5px;flex:none">{I("filter",15)}2</span></div>
<div class="row g6" style="margin-top:10px;flex-wrap:wrap">{chip("类型：Bug")}{chip("所属模块：支付、退款")}</div>
<div class="stats">{stat(2,"等你决定")}{stat(0,"Bot 在问你","color:var(--ink-orange)")}{stat(1,"修复中")}</div>
<div class="gh">等你决定<span>2</span></div>
<div class="grp glass">{r("周","#7FB2FF,#4C7DF0","blue","付款后订单一直显示未付","SHOP-3320 · 待我审核 · 第 1 轮","14:58")}{r("吴","#FFC9A8,#F08F7A","blue","退款成功后余额没更新","SHOP-3307 · 待我审核 · 第 2 轮","昨天 16:20")}</div>
<div class="gh">Bot 修复中<span>1</span></div>
<div class="grp glass">{r("陈","#8BE0C8,#2FB59A","teal","扫码支付偶尔重复扣款","SHOP-3311 · Bot 修复中 · 第 1 轮","11:06")}</div></div>''', tabbar("chat", 41))


def m_entry():
    """工单页：标题后面有个小箭头，点标题打开「工单信息」"""
    seg = "".join(f'<span class="row{" on" if i == 0 else ""}" style="flex:1">{t}</span>' for i, t in enumerate(["对话", "改动 2", "证据 2", "日志", "发布"]))
    return phone(nav("工单", "SHOP-3320", f'<span class="nb2 glass" style="justify-self:end;font-weight:700;letter-spacing:1px">···</span>') + f'''<div class="pad"><div class="row g10" style="align-items:flex-start;margin-top:4px">
<span style="width:48px;height:48px;border-radius:14px;background:linear-gradient(155deg,#4FA3FF,#1D6FE0);color:#fff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;flex:none">JIRA</span>
<div class="grow"><div style="font-size:20px;font-weight:700;line-height:1.3">付款后订单一直显示未付<span style="display:inline-block;vertical-align:-2px;margin-left:3px;color:var(--text-3)">{I("chevr",15,2.4)}</span></div>
<div class="row g6" style="margin-top:6px"><span class="tag tg-b">第 1 轮待审核</span><span class="tag" style="background:var(--fill);color:var(--text-2)">P1 · 收银</span></div></div></div>
<div class="seg row" style="margin-top:12px">{seg}</div>
<div class="dcard" style="border-radius:18px"><div style="font-size:15px;font-weight:600">Bot 交付了这次改动</div><div class="f13 t2" style="margin-top:4px;line-height:1.6">付款回调先于下单写入时，订单状态没有刷新。改成写入后再读一次。</div></div></div>''')


def m_board():
    ph = [(m_info, "工单信息", "点标题打开；原单字段只读，和电脑上同一份"), (m_filter, "按字段筛选", "有固定选项的字段才能筛"),
          (m_list, "筛选后的列表", "点条件就去掉；没有筛选时按钮是灰的"), (m_entry, "从工单进去", "标题后面的箭头，点标题打开工单信息")]
    cols = "".join(f'<div class="col3">{f()}<div class="lbl">{t}<em>{d}</em></div></div>' for f, t, d in ph)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 工单自定义字段</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1880px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


base = (OUT / "pc-connectors.html").read_text(encoding="utf-8")
END = '</div>\n<script src="../v3/shots.js">'
assert END in base, "pc-connectors.html 的结尾变了"


def over(html):
    return base.replace("</head>", f"<style>{CSS}</style></head>", 1).replace(END, html + END, 1)


FILES = {
    "pc-cf-drawer.html": over(drawer()),
    "pc-cf-add.html": over(drawer() + dialog()),
    "pc-cf-ticket.html": page("工单 · 原单字段和筛选", "chat", ticket()).replace("</head>", f"<style>{CSS}</style></head>", 1),
    "pc-cf-states.html": board_page("工单自定义字段 · 各种状态", states(), BCSS),
    "m-cf.html": m_board(),
}
for name, html in FILES.items():
    (OUT / name).write_text(html, encoding="utf-8")
    print("→", name)
