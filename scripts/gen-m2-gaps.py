#!/usr/bin/env python3
"""M2 补图（2026-11-30）：疑点区、原单撤回提醒、改密码、操作记录改进、执行器排空与运行状况、
私有部署账号状态、Token 费用插件页、导入 YAML / 接 MCP、插件设置抽屉、工单插件标签「更多」。
通知合并窗口改在 pages_pc.py 的 p_notify()。
外壳和组件全部复用 shell_pc.py、pages_pc.py、gen-market.py。用法：python3 scripts/gen-m2-gaps.py
"""
import importlib.util
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, ticket_list, ticket_head, composer, board_page  # noqa: E402
from pages_pc import aside, review_row, set_left, p_code, p_myacct, CK  # noqa: E402


def load(fn):
    spec = importlib.util.spec_from_file_location(fn.replace("-", "_"), ROOT / "scripts" / f"{fn}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


MK = load("gen-market")


def write(name, html):
    (OUT / f"{name}.html").write_text(html, encoding="utf-8")
    print("ok:", name)


def sw(on=True, dis=False):
    return f'<span class="cc-switch{" on" if on else ""}{" is-disabled" if dis else ""}"></span>'


def sel(val, w=None, size="sm"):
    st = f"width:{w}px;flex:none" if w else ""
    return f'<span class="cc-select cc-select-{size}" style="{st}"><span class="cc-sel-val">{val}</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span></span>'


def drawer(icon, bg, title, sub, body, foot, tag="", w=660):
    return f'''<div class="scrim"></div>
<aside class="cc-drawer" style="width:{w}px;z-index:var(--z-drawer)">
  <div class="cc-drawer-hd"><span class="ic-box" style="width:36px;height:36px;border-radius:10px;background:{bg}">{I(icon,18,2.2)}</span>
    <div class="col grow" style="min-width:0"><div class="row g8"><span class="f17 w7">{title}</span>{tag}</div><div class="f12 t3" style="margin-top:2px">{sub}</div></div>
    <span class="cc-close">{I("x",15,2.2)}</span></div>
  <div class="cc-drawer-bd">{body}</div>
  <div class="cc-drawer-ft">{foot}</div>
</aside>'''


GRAD = {"blue": "linear-gradient(155deg,#6CC4FF,#1673FF)", "pink": "linear-gradient(160deg,#F9A8D4,#EC4899 55%,#DB2777)",
        "orange": "linear-gradient(160deg,#FFC54D,#FF7A00)", "red": "linear-gradient(160deg,#FF8A7A,#E0281E)",
        "purple": "linear-gradient(155deg,#A855F7,#6366F1)", "green": "linear-gradient(155deg,#34D399,#059669)",
        "slate": "linear-gradient(155deg,#64748B,#334155)", "teal": "linear-gradient(160deg,#5EEAD4,#14B8A6 55%,#0F766E)"}

# =====================================================================
# 1. M2g 疑点区：交付卡、审核页、四种状态
# =====================================================================
def doubt(no, text, where, state="open"):
    act = ('<span class="f12 lnk w6" style="flex:none">附到打回</span><span class="f12 t3 w6" style="flex:none">不是问题</span>' if state == "open"
           else '<span class="f12 t3" style="flex:none">林某标了「不是问题」</span>')
    op = ";opacity:.6" if state != "open" else ""
    return f'''<div class="row g10" style="padding:7px 0;border-top:1px solid var(--hair);align-items:flex-start{op}">
  <span class="ck" style="background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange);font-weight:800;margin-top:1px">{no}</span>
  <div class="col grow" style="min-width:0;gap:1px"><span class="f13 ell">{text}</span><span class="f11 t3 ell">{where}</span></div>{act}</div>'''


def doubt_box(rows, title, right, tone="orange"):
    return f'''<div style="margin-top:10px;padding:8px 12px 3px;border-radius:14px;background:color-mix(in srgb,var(--{tone}) 8%,transparent);border:1px solid color-mix(in srgb,var(--{tone}) 26%,transparent)">
  <div class="row g8" style="padding-bottom:6px"><span style="color:var(--ink-{tone})">{I("review",14,2.2)}</span><span class="f13 w7">{title}</span><span class="f12 t3 grow ell">{right}</span><span class="f12 t3">只供参考，不影响你审核</span></div>{rows}</div>'''


D2 = [("1", "关掉弹窗时没有取消请求，快速关开可能还会串", "GroupPicker.tsx:48 · 依据：改动里只在切换分组时取消"),
      ("2", "录屏只测了 3 个分组，原单提到的「全公司」没点到", "修复后录屏 0:12–0:41 · 对照原单第 2 句")]


def p_doubt_chat():
    main = f'''<main class="glass pn grow" style="min-width:0">
{ticket_head("对话")}
<div class="col g10 grow" style="padding:12px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 56px);mask-image:linear-gradient(180deg,transparent 0,#000 56px)">
  <div class="divd">第 2 轮 · 今天 14:10 开始</div>
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span>
    <div class="col g10 grow" style="min-width:0">
      <div class="row g14" style="padding:8px 12px;border-radius:12px;background:var(--fill)">
        <span class="stp">{CK()}复现</span><span class="stp">{CK()}定位</span><span class="stp">{CK()}改代码</span><span class="stp">{CK()}浏览器验证</span><span class="stp">{CK("orange","2")}独立复核</span><span class="grow"></span><span class="f12 t3">用时 46 分钟 · 展开过程 ›</span></div>
      <div class="card" style="padding:14px 18px 12px;border-radius:20px">
        <div class="row g8"><span class="f15 w7 grow">第 2 轮交付：已修复，等你确认</span><span class="f12 t3">Bot-01 · 14:52</span></div>
        <div class="f13 t2" style="margin-top:6px;line-height:1.7"><b style="color:var(--text)">根因</b>　切换分组时旧请求晚返回，覆盖新数据导致卡死。</div>
        <div class="row g14" style="margin-top:10px;align-items:stretch">
          <div class="col g6" style="width:200px;flex:none"><div class="shot" data-s="before" style="height:118px"></div><span class="f11 t3">修复前复现 · 已查阅</span></div>
          <div class="col g6" style="width:200px;flex:none"><div class="shot" data-s="after" style="height:118px;box-shadow:0 0 0 2px var(--green)"></div><span class="f11 t3">修复后复测 · <span style="color:var(--ink-blue)">未查阅</span></span></div>
          <div class="col g6 grow" style="min-width:0"><span class="f11 t3 ell">测试环境 · 2.18.0-fix.2</span>
            <div class="stp" style="color:var(--text)">{CK()}进入发起审批</div><div class="stp" style="color:var(--text)">{CK()}点击分组 1、2、3</div><div class="stp" style="color:var(--text)">{CK()}仍可选择审批人</div></div></div>
        {doubt_box(doubt(*D2[0]) + doubt(*D2[1]), "独立复核 · 2 个疑点", "另一个模型只看原单、改动和证据")}
        <div class="row g10 f12" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hair)">{I("git",14)}<span>3 个文件 <span style="color:var(--ink-green)">+38</span> <span style="color:var(--ink-red)">−12</span></span><span class="t3">MR !482</span><span class="grow"></span><span class="w6">编码 · 复用表单组件 v3</span><span class="w6">验证 · 页面交互回归 v1</span></div>
      </div></div></div></div>
{review_row()}
{composer()}
</main>'''
    right = aside(
        f'''<div class="card" style="padding:12px 14px"><div class="mini">经过</div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--red)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">第 1 轮 · 你打回了</div><div class="f12 t3">“第二个分组还是会卡”</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--orange)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">独立复核 · 2 个疑点</div><div class="f12 t3">14:56 · 用时 3 分钟</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--blue)"></span></div><div><div class="f13 w6" style="color:var(--ink-blue)">第 2 轮 · 等你审核</div><div class="f12 t3">8 分钟前</div></div></div></div>''',
        f'''<div class="card" style="padding:8px 14px"><div class="mini" style="margin:4px 0 2px">各项进度</div>
  <div class="kv2"><span class="t2">代码审核</span><span class="pill p-blue" style="height:22px">等你</span></div>
  <div class="kv2"><span class="t2">独立复核</span><span class="f12 w6" style="color:var(--ink-orange)">2 个疑点</span></div>
  <div class="kv2"><span class="t2">发布 · 复测</span><span class="f12 t3">通过后可发测试</span></div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">疑点怎么用</div><div class="f12 t2" style="line-height:1.7">觉得有道理，点「附到打回」，会带进打回说明；点「不是问题」就收起来。不处理也可以直接审核。</div></div>''')
    return ticket_list() + main + right


def p_doubt_code():
    strip = f'''<div style="padding:8px 22px 4px;border-top:1px solid var(--hair)">
  <div class="row g8"><span style="color:var(--ink-orange)">{I("review",14,2.2)}</span><span class="f13 w7">独立复核 · 2 个疑点</span><span class="f12 t3 grow">点一条跳到对应的代码或录屏</span><span class="f12 t3">只供参考，不影响你审核</span></div>
  <div style="margin-top:6px">{doubt(*D2[0])}{doubt(*D2[1])}</div></div>'''
    html = re.sub(r'<div style="margin:6px 16px 8px 102px.*?(?=<div class="cl )', "", p_code(), flags=re.S)  # 收起问答，给疑点区让位
    mark = '<span class="tag tg-o" style="margin:0 14px 0 auto;align-self:center;font-family:var(--font)">疑点 1</span>'
    html = re.sub(r'(<div class="cl add sel">.*?)(</div>)', lambda m: m[1] + mark + m[2], html, count=1, flags=re.S)
    return html.replace(review_row(), strip + review_row(note=" · 2 个疑点没处理"))


def p_doubt_states():
    css = '''.root{padding:24px 28px;box-sizing:border-box}.field{display:flex;align-items:center}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;justify-content:center;padding:24px 30px}'''

    def tile(no, name, when, inner):
        card = f'<div class="card" style="padding:16px 18px;border-radius:20px"><div class="row g8"><span class="f15 w7 grow">第 2 轮交付：已修复，等你确认</span><span class="f12 t3">Bot-01 · 14:52</span></div><div class="f13 t2" style="margin-top:6px;line-height:1.7"><b style="color:var(--text)">根因</b>　切换分组时旧请求晚返回，覆盖新数据导致卡死。</div>{inner}<div class="row g10" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--hair)"><span class="f12 t3 grow">审核对象 <span class="mono" style="color:var(--text)">a3f9c21</span></span><button class="cc-btn cc-btn-sm cc-btn-red">{I("undo",13)}打回</button><button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",14,2.6)}审核通过</button></div></div>'
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{card}</section></div>'

    def line(ic, c, t, s, act=""):
        return f'<div class="row g10" style="margin-top:12px;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--{c}) 8%,transparent);border:1px solid color-mix(in srgb,var(--{c}) 24%,transparent)"><span style="color:var(--ink-{c})">{I(ic,15,2.2)}</span><div class="col grow" style="gap:1px"><span class="f13 w7">{t}</span><span class="f12 t3">{s}</span></div>{act}</div>'

    t1 = tile(1, "正在复核", "交付不等它，审核按钮照常能点", line("loader", "blue", "独立复核中 · 已 1 分钟", "另一个模型在看原单、改动和证据，有疑点会补到这里"))
    t2 = tile(2, "没找到疑点", "收成一行，不占地方", line("check", "green", "独立复核 · 没找到疑点", "另一个模型看过原单、3 个文件的改动和 4 份证据"))
    t3 = tile(3, "没跑成", "超时或模型出错，交付和审核不受影响", line("alert", "orange", "独立复核没跑成", "等了 5 分钟没有结果 · 这次交付不受影响", '<button class="cc-btn cc-btn-xs cc-btn-glass">再跑一次</button>'))
    t4 = tile(4, "疑点处理过了", "标「不是问题」的变淡，附到打回的写明", doubt_box(doubt(*D2[0], state="done") + f'<div class="row g10" style="padding:7px 0;border-top:1px solid var(--hair);align-items:flex-start"><span class="ck" style="background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange);font-weight:800;margin-top:1px">2</span><div class="col grow" style="min-width:0;gap:1px"><span class="f13 ell">{D2[1][1]}</span><span class="f11 t3 ell">{D2[1][2]}</span></div><span class="f12 w6" style="color:var(--ink-red);flex:none">已附到打回说明</span></div>', "独立复核 · 2 个疑点", "都处理过了"))
    return board_page("独立复核 · 四种状态", f'<div class="eb">{t1}{t2}{t3}{t4}</div>', css)


# =====================================================================
# 2. M2k-1 原单撤回 / 关闭提醒
# =====================================================================
def p_recalled():
    banner = f'''<div class="row g12" style="margin:12px 22px 0;padding:11px 14px;border-radius:14px;background:color-mix(in srgb,var(--orange) 10%,transparent);border:1px solid color-mix(in srgb,var(--orange) 34%,transparent)">
  <span class="ic-box" style="width:32px;height:32px;border-radius:10px;background:var(--btn-warn-bg)">{I("alert",16,2.2)}</span>
  <div class="col grow" style="min-width:0;gap:2px"><span class="f13 w7">Tita 原单被撤回了 · 今天 14:38</span><span class="f12 t2">Bot 没停，发布先锁住，等你决定</span></div>
  <span class="f12 lnk w6" style="flex:none">看原单 ↗</span>
  <button class="cc-btn cc-btn-sm cc-btn-sec">仍然继续修</button>
  <button class="cc-btn cc-btn-sm cc-btn-red">取消这张单</button></div>'''
    main = f'''<main class="glass pn grow" style="min-width:0">
{ticket_head("对话", "考勤：导出的部门名是乱码", "TK-20840", 'TK-20840 · P2 · 考勤 / 导出 · 修复人 林某 · 执行 Bot-02', ("p-teal", "Bot 修复中 · 第 1 轮")).replace("<b>3</b>", "<b>2</b>").replace("<b>4</b>", "<b>1</b>")}
{banner}
<div class="col g10 grow" style="padding:12px 26px 6px;min-height:0;overflow:hidden">
  <div class="card flat" style="padding:12px 16px;margin-left:40px"><div class="row g8"><span class="sc10 sc-t">Tita</span><span class="f13 w7 grow">原单 · 客户反馈</span><span class="tag tg-o">已撤回</span><span class="f12 t3">反馈人 赵磊 · 昨天 21:50</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">导出考勤明细，部门那一列打开全是乱码。</div></div>
  <div class="divd">第 1 轮 · 今天 13:20 开始</div>
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span>
    <div class="col g10 grow" style="min-width:0"><div class="row g14" style="padding:8px 12px;border-radius:12px;background:var(--fill)"><span class="stp">{CK()}复现</span><span class="stp">{CK()}定位</span><span class="stp">{CK()}改代码</span><span class="stp">{CK("blue","4")}浏览器验证</span><span class="grow"></span><span class="f12 t3">进行中 · 78 分钟</span></div>
      <div class="card" style="padding:14px 18px;border-radius:20px"><div class="row g8"><span class="f15 w7 grow">正在浏览器里验证 · 84%</span><span class="f12 t3">Bot-02 · 刚刚</span></div><div class="f13 t2" style="margin-top:6px;line-height:1.7">导出文件加上编码标记，正在用三个部门各导一次，看打开后的部门名。</div></div></div></div>
  <div class="divd" style="color:var(--ink-orange)">14:38 · Tita 原单被撤回，已通知修复人林某</div>
</div>
{composer("TK-20840")}
</main>'''
    right = aside(
        f'''<div class="card" style="padding:12px 14px"><div class="mini">经过</div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--green)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">接单 · 已通知修复人</div><div class="f12 t3">昨天 21:52</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">第 1 轮 · 修复中</div><div class="f12 t3">今天 13:20</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--orange);box-shadow:0 0 0 4px color-mix(in srgb,var(--orange) 20%,transparent)"></span></div><div><div class="f13 w6" style="color:var(--ink-orange)">原单撤回 · 等你决定</div><div class="f12 t3">今天 14:38 · 采集时发现</div></div></div></div>''',
        f'''<div class="card" style="padding:8px 14px"><div class="mini" style="margin:4px 0 2px">各项进度</div>
  <div class="kv2"><span class="t2">代码审核</span><span class="f12 t3">还没交付</span></div>
  <div class="kv2"><span class="t2">发布</span><span class="row g4 f12 w6" style="color:var(--ink-orange)">{I("lock",12)}原单撤回，先锁住</span></div>
  <div class="kv2"><span class="t2">原平台确认</span><span class="f12 t3">不再需要</span></div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">两种选择</div><div class="f12 t2" style="line-height:1.7"><b style="color:var(--text)">仍然继续修</b>：提醒收起，发布解锁。<br><b style="color:var(--text)">取消这张单</b>：停下 Bot，单子关掉，之后还能重新打开。<br>原单被关闭时也是这样提醒。</div></div>''')
    return ticket_list("20840") + main + right


# =====================================================================
# 3. M2k-3 改密码
# =====================================================================
def p_pwd():
    base = p_myacct().replace('<span class="tag tg-b" style="height:20px;font-size:10.5px">按已接入的平台显示</span>',
                              f'<span class="cc-btn cc-btn-xs cc-btn-glass">{I("lock",12)}改密码</span>')

    def fld(label, val, focus=False, hint="", hc="t3"):
        cur = '<span style="display:inline-block;width:1.5px;height:15px;background:var(--focus-ring);vertical-align:-2px;margin-left:2px"></span>' if focus else ""
        h = f'<div class="f12 {hc}" style="margin-top:5px">{hint}</div>' if hint else ""
        return f'<div style="margin-top:13px"><div class="flabel">{label}</div><div class="field{" focus" if focus else ""} mono" style="display:flex;align-items:center;font-size:13px;letter-spacing:2px"><span class="grow">{val}{cur}</span>{I("eye",15,style="color:var(--text-3)")}</div>{h}</div>'
    dlg = f'''<div class="scrim"></div>
<div class="dlg" style="left:50%;top:50%;width:480px;transform:translate(-50%,-50%);padding:22px 24px">
  <div class="row g10"><span class="ic-box" style="background:{GRAD["purple"]}">{I("key",16)}</span><div class="col grow"><span class="f18 w7">改密码</span><span class="f12 t3">登录邮箱 <span class="mono">lin@company.com</span></span></div></div>
  {fld("现在的密码", "••••••••••")}
  {fld("新密码", "••••••••••••", True, "至少 8 位，同时有字母和数字")}
  {fld("再输一次新密码", "••••••••••••")}
  <div class="row g8 f12 t2" style="margin-top:14px;padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--blue) 8%,transparent)">{I("monitor",14,style="color:var(--ink-blue)")}<span class="grow">改好后，另外 2 台设备会退回登录页，这台不用重新登录</span></div>
  <div class="row g10" style="margin-top:18px;padding-top:16px;border-top:1px solid var(--hair)"><span class="f12 lnk grow">忘了现在的密码？</span><span class="cc-btn cc-btn-md cc-btn-sec">取消</span><span class="cc-btn cc-btn-md cc-btn-pri">改密码</span></div>
</div>'''
    return base + "<!--OVERLAY-->" + dlg



# =====================================================================
# 4. M2k-4 操作记录：只看人做的 + 复杂设置的前后值
# =====================================================================
def oplog(sys_on, by_ai=False):
    bg = f'''<main class="glass pn grow" style="min-width:0;opacity:.72"><header class="thead"><div class="row g10"><div class="col grow"><h1>项目</h1><div class="f12 t3" style="margin-top:2px">OKR · 代码库、环境和审核规则</div></div><button class="cc-btn cc-btn-sm cc-btn-glass">{I("history",13,2.2)}操作记录 · 可恢复 3</button></div></header></main>'''

    def row(seq, tag, cls, title, sub, hint, on=False, sysr=False):
        st = "background:color-mix(in srgb,var(--blue) 12%,var(--glass-2));border-color:var(--focus-ring);box-shadow:0 0 0 2px var(--focus-halo)" if on else "background:var(--well);border-color:var(--hair)"
        op = ";opacity:.72" if sysr else ""
        av = f'<span class="ic-box" style="width:20px;height:20px;border-radius:6px;background:{GRAD["slate"]}">{I("bot",11)}</span>' if sysr else ""
        return f'<div class="col g4" style="padding:9px 12px;border-radius:12px;border:1px solid;{st}{op}"><div class="row g6">{av}<span class="mono f11 t3 w7">#{seq}</span><span class="tag {cls}" style="height:17px;font-size:9.5px;padding:0 5px">{tag}</span><span class="f12 w7 grow ell">{title}</span></div><div class="f11 t2 ell">{sub}</div><div class="f11 t3 ell">{hint}</div></div>'

    rows = [row("1866", "已修改", "tg-b", "项目 · 审核规则", "林某 · PC · 6 分钟前", "可以改回修改前的值", True)]
    if sys_on:
        rows += [row("1865", "系统", "tg-n", "TK-20871 · 浏览器验证完成", "Bot-01 · 9 分钟前", "只能查看", sysr=True),
                 row("1864", "系统", "tg-n", "TK-20871 · 改代码完成", "Bot-01 · 14 分钟前", "只能查看", sysr=True)]
    rows += [row("1842", "已删除", "tg-r", "连接器 · GitLab 审批仓", "陈某 · PC · 22 分钟前", "在回收站 · 可以完整恢复"),
             row("1840", "改版本", "tg-p", "流程模板 · 标准前端 v3 → v4", "林某 · 通过 AI 同事 · 48 分钟前", "可以切回 v3 · 下一轮修复生效"),
             row("1837", "已修改", "tg-b", "环境 · staging 超时 10 → 5 分钟", "林某 · PC · 2 小时前", "可以改回修改前的值")]
    if not sys_on:
        rows += [row("1831", "仅记录", "tg-n", "GitLab 换令牌 · MR !318 合入", "林某 · PC · 昨天 19:10", "已在外部生效 · 只能查看")]

    def kv(k, b, c, changed=True, child=False):
        pad = "padding-left:26px" if child else ""
        bb = "color:var(--ink-green);background:color-mix(in srgb,var(--green) 9%,transparent)" if changed else "color:var(--text-3);background:var(--well)"
        cc = "color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 10%,transparent)" if changed else "color:var(--text-3);background:var(--well)"
        return f'<div style="display:grid;grid-template-columns:150px 1fr 1fr;gap:8px;padding:6px 12px;border-top:1px solid var(--hair);font-size:11.5px;align-items:center"><span class="t2" style="{pad}">{k}</span><span style="{bb};padding:3px 8px;border-radius:6px">{b}</span><span style="{cc};padding:3px 8px;border-radius:6px">{c}</span></div>'

    def grp(t):
        return f'<div class="row g6 f12 w7" style="padding:7px 12px;border-top:1px solid var(--hair);background:var(--well)">{I("chevd",12,2.4)}{t}</div>'

    detail = f'''<div class="card" style="padding:12px 14px"><div class="row g8"><span class="tag tg-b">已修改</span><span class="f14 w7 grow">项目 OKR · 审核规则</span><span class="tag tg-g">可以恢复</span></div><div class="f11 t3" style="margin-top:6px">林某在 Mac-Work 上修改 · 6 分钟前 · 改了 3 项</div></div>
    <div class="card" style="padding:0;overflow:hidden"><div style="display:grid;grid-template-columns:150px 1fr 1fr;gap:8px;padding:8px 12px;background:var(--well);font-size:11px;font-weight:700;color:var(--text-3)"><span>内容</span><span>恢复后</span><span>现在</span></div>
      {kv("默认审核级别", "普通审核", "普通审核", False)}
      {grp("需要重点审核的目录")}
      {kv("src/payment", "两个人审", "一个人审", child=True)}
      {kv("src/auth", "两个人审", "已移除", child=True)}
      {grp("自动拦截")}
      {kv("改动超过", "400 行", "800 行", child=True)}
      {kv("删除测试文件", "拦截", "拦截", False, True)}</div>
    <div class="row g6 f12 lnk w6" style="padding:0 4px">只看改了的 3 项 ›</div>
    <div class="card" style="padding:12px 14px;margin-top:auto"><div class="f12 w7">恢复时会一起做</div><div class="f12 t2" style="margin-top:6px;line-height:1.6">把上面 3 项改回「恢复后」的值，正在跑的单不受影响，下一轮修复开始按旧规则审核。</div></div>'''
    if by_ai:
        # 怎么来的（docs/10 §6.5）：做的是哪个操作、从哪来、谁确认的、哪句话、用了多久
        rows[0] = row("1868", "新增", "tg-g", "审核 · TK-20871 第 1 轮", "林某 · 通过 AI 同事 · 3 分钟前", "只能查看", True)
        def how(k, v, right=""):
            return f'<div class="row g8 f12" style="padding:7px 0;border-top:1px solid var(--hair);line-height:1.6;align-items:flex-start"><span class="t3" style="width:70px;flex:none">{k}</span><span class="grow" style="min-width:0">{v}</span>{right}</div>'
        detail = f'''<div class="card" style="padding:12px 14px"><div class="row g8"><span class="tag tg-g">新增</span><span class="f14 w7 grow">审核 · TK-20871 第 1 轮</span><span class="tag tg-n">只能查看</span></div><div class="f11 t3" style="margin-top:6px">林某 · 通过 AI 同事 · 3 分钟前</div></div>
    <div class="card" style="padding:12px 14px 5px"><div class="f12 w7" style="margin-bottom:7px">怎么来的</div>
      {how("操作", "打回")}{how("从哪来", "AI 同事，按在手机上说的做")}{how("谁确认的", "说了就直接做，不用再确认")}{how("哪句话", "「TK-20871 不行，按钮还是点不了，重新改」", '<span class="lnk w6" style="flex:none">去看这句话</span>')}{how("用了多久", "0.2 秒")}</div>'''
    body = f'''<div class="row g8"><span class="cc-seg cc-seg-xs"><span class="on">全部变更记录</span><span>已删除 · 可恢复 (3)</span></span>{sel("授权范围", size="xs", w=96)}{sel("全部来源", size="xs", w=96)}<span class="grow"></span><span class="row g8 f12 t2">显示系统记录{sw(sys_on)}</span></div>
<div class="row g12 grow" style="min-height:0;align-items:stretch">
  <div class="col g8" style="width:302px;flex:none"><div class="row f11 t3 w7" style="padding:0 4px"><span class="grow">今天</span><span>{"含系统记录 38 条" if sys_on else "已收起系统记录 38 条"}</span></div>{"".join(rows)}<div class="row g6 f11 lnk w6" style="justify-content:center;margin-top:auto;padding:6px 0 2px">查看更早的记录 {I("chevd",11,2.4)}</div></div>
  <div class="col g10 grow" style="min-width:0">{detail}
  </div></div>'''
    dr = drawer("history", GRAD["blue"], "操作记录与数据恢复", "默认只看人做的改动 · 换令牌、已合入的 MR 只能查看，不能撤回", body,
                f'<span class="f11 t3 grow">只显示你有权限查看的记录 · 恢复本身也会记一条</span><button class="cc-btn cc-btn-md cc-btn-glass">取消</button><button class="cc-btn cc-btn-md cc-btn-pri"{' style="display:none"' if by_ai else ""}>{I("history",14,2.4)}恢复此条记录</button>', '<span class="tag tg-b">项目 · OKR</span>', 800)
    return set_left("项目") + bg + "<!--OVERLAY-->" + dr


# =====================================================================
# 5. M2k-5 执行器排空 + 运行状况
# =====================================================================
def RSEG(on):
    c = ["", ""]
    c[on] = " class='on'"
    return f"<div class='cc-seg cc-seg-sm'><span{c[0]}>执行器</span><span{c[1]}>运行状况</span></div>"


def p_drain():
    def card(bg, ic, name, tags, meta, sub, status, stc, acts, drain=False):
        sty = "padding:14px 16px" + (";box-shadow:0 0 0 1.5px color-mix(in srgb,var(--orange) 50%,transparent)" if drain else "")
        extra = f'''<div class="row g10" style="margin-top:8px;padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--orange) 10%,transparent)"><span style="color:var(--ink-orange)">{I("loader",14,2.2)}</span><div class="col grow" style="gap:1px"><span class="f12 w7">排空中 · 还剩 1 步在跑，不再接新单</span><span class="f12 t2">TK-20840 浏览器验证 84%，做完就能重启或升级</span></div><button class="cc-btn cc-btn-xs cc-btn-pri">取消排空</button></div>''' if drain else ""
        return f'''<div class="card" style="{sty}"><div class="row g12" style="align-items:flex-start"><span class="ic-box" style="width:38px;height:38px;border-radius:11px;background:{bg}">{I(ic,18,2)}</span>
  <div class="col grow" style="min-width:0;gap:4px"><div class="row g8"><span class="f15 w7">{name}</span>{tags}<span class="grow"></span><span class="row g6 f12 w6" style="color:var(--ink-{stc})"><span class="dot" style="width:7px;height:7px;background:var(--{stc})"></span>{status}</span></div><div class="f12 t2">{meta}</div>{extra}
  <div class="row g10" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--hair)"><span class="f12 t3 grow ell">{sub}</span>{acts}</div></div></div></div>'''
    b = lambda t, c="a-sec": f'<span class="btn2 sm {c}" style="background:var(--fill)">{t}</span>'
    main = f'''<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><div class="col grow"><h1>执行器</h1><div class="f12 t3" style="margin-top:2px">管理云匠干活的机器 · 升级或重启前先排空，正在跑的单不会断</div></div><span class="btn2 a-sec" style="background:var(--fill)">{I("refresh",13)}刷新状态</span><span class="btn2 a-pri">{I("plus",14,2.4)}添加执行器</span></div>
<div class="row" style="margin-top:10px">{RSEG(0)}</div></header>
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden">
{card(GRAD["green"], "server", "shanghai-ci-01", '<span class="tag tg-g">团队服务器</span>', "Linux x64 · 4C 8G · 并发修单 1 / 2 · v1.4.0", "14:20 林某打开排空", "排空中", "orange", b("看日志") + b("解绑"), True)}
{card(GRAD["green"], "server", "shanghai-ci-02", '<span class="tag tg-g">团队服务器</span><span class="tag tg-o">已排空</span>', "Linux x64 · 8C 16G · 并发修单 0 / 4 · v1.4.0", "手上没有单了，现在可以重启或升级；重启后仍在排空", "已排空 · 可以重启", "orange", b("看日志") + '<span class="btn2 sm a-pri">取消排空</span>')}
{card(GRAD["blue"], "monitor", "MacBook Pro · 本机执行器", '<span class="tag tg-b">仅自己可见</span>', "macOS arm64 · 并发修单 0 / 1 · v1.4.0", "14:25 起替上面两台接单", "在线 · 待命", "green", b("看日志") + b("排空") + b("解绑"))}
</div></main>'''
    right = aside(
        f'''<div class="card" style="padding:12px 14px"><div class="mini">排空是什么</div><div class="f12 t2" style="line-height:1.7">打开后这台机器不再接新单，手上的步骤照常做完。空了就能重启、升级或搬家。<br>重启后还在排空里，点「取消排空」才接着领单。</div></div>''',
        f'''<div class="card" style="padding:12px 14px"><div class="mini">现在还能接单的</div><div class="kv2"><span class="t2">在线</span><span class="f13 w6">3 台</span></div><div class="kv2"><span class="t2">排空中</span><span class="f13 w6" style="color:var(--ink-orange)">2 台</span></div><div class="kv2"><span class="t2">能接新单</span><span class="f13 w6">1 台 · 并发 1</span></div><div class="f12" style="margin-top:8px;color:var(--ink-orange);line-height:1.6">排队 2 张，接单的机器少了，会等久一点</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">谁能排空</div><div class="f12 t2" style="line-height:1.7">能管理空间的人。打开和取消都会记进操作记录。</div></div>''')
    return set_left("执行器") + main + right


def p_ops():
    def m(t, v, u, line, over=False, none=False):
        c = "var(--ink-red)" if over else ("var(--text-3)" if none else "var(--text)")
        st = "box-shadow:0 0 0 1.5px color-mix(in srgb,var(--red) 50%,transparent);background:color-mix(in srgb,var(--red) 6%,var(--glass-2))" if over else ""
        tag = '<span class="tag tg-r">超过提醒线</span>' if over else ('<span class="tag tg-n">样本不足</span>' if none else '<span class="tag tg-g">正常</span>')
        return f'<div class="card" style="padding:15px 16px;display:flex;flex-direction:column;gap:8px;{st}"><div class="row g8"><span class="f13 w6 grow">{t}</span>{tag}</div><div class="row g6" style="align-items:baseline"><span style="font-size:27px;font-weight:700;letter-spacing:-.5px;color:{c}">{v}</span><span class="f13 t3">{u}</span></div><div class="f12 t3" style="margin-top:auto">{line}</div></div>'
    cells = [m("等执行器的步骤", "6", "步", "提醒线 20 步"), m("最久等了", "26", "分钟", "提醒线 15 分钟 · TK-20902", True), m("修一轮平均用时", "41", "分钟", "提醒线 90 分钟 · 近 24 小时"),
             m("机器检查没通过", "18", "%", "提醒线 40% · 近 24 小时 33 次"), m("修后验证通过", "—", "", "近 24 小时只有 4 次，不判断", none=True), m("最久没收到新单", "22", "分钟", "提醒线 10 分钟 · Tita 工单", True),
             m("页面更新延迟", "0.4", "秒", "提醒线 30 秒"), m("磁盘剩余", "61", "%", "提醒线 10%"), m("内存剩余", "34", "%", "提醒线 10%")]
    main = f'''<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><div class="col grow"><h1>执行器</h1><div class="f12 t3" style="margin-top:2px">云匠跑得怎么样 · 超过提醒线会通知能管理空间的人，同一项一小时只提醒一次</div></div><span class="f12 t3">1 分钟前更新</span><span class="btn2 a-sec" style="background:var(--fill)">{I("refresh",13)}刷新</span></div>
<div class="row" style="margin-top:10px">{RSEG(1)}</div></header>
<div class="col g12 grow" style="padding:14px 22px 18px;min-height:0">
  <div class="row g12 card" style="padding:11px 16px;background:color-mix(in srgb,var(--red) 7%,var(--glass-2))"><span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:var(--btn-danger-bg)">{I("alert",15,2.2)}</span><div class="col grow" style="gap:2px"><span class="f13 w7">2 项超过提醒线</span><span class="f12 t2">有步骤等了 26 分钟 · Tita 工单 22 分钟没收到新单</span></div><span class="cc-btn cc-btn-xs cc-btn-glass">看排队</span><span class="cc-btn cc-btn-xs cc-btn-glass">看连接器</span></div>
  <div style="flex:1;min-height:0;display:grid;grid-template-columns:1fr 1fr 1fr;grid-template-rows:1fr 1fr 1fr;gap:12px">{"".join(cells)}</div>
</div></main>'''
    right = aside(
        '''<div class="card" style="padding:12px 14px"><div class="mini">先看哪个</div><div class="f12 t2" style="line-height:1.7">等得久，多半是执行器不够：加一台，或取消排空。<br>收不到新单，去「连接器」看令牌是不是过期了。</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">提醒线在哪改</div><div class="f12 t2" style="line-height:1.7">由部署云匠的管理员在服务器配置里改，都带推荐值。每个连接器「多久没收到单算异常」在来源采集里单独设。</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">不判断的情况</div><div class="f12 t2" style="line-height:1.7">百分比类的数字，近 24 小时样本太少时只写「样本不足」，不提醒。</div></div>''')
    return set_left("执行器") + main + right


# =====================================================================
# 6. M2l 私有部署账号状态
# =====================================================================
def p_selfhost():
    css = '''.root{padding:24px 28px;box-sizing:border-box}.field{display:flex;align-items:center}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px 36px;text-align:center}
.inw{width:360px;text-align:left}'''

    def tile(no, name, when, body):
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'
    ib = lambda g, ic: f'<span class="ic-box" style="width:48px;height:48px;border-radius:15px;background:{g}">{I(ic,22,2.2)}</span>'
    inp = lambda t, f=False: f'<div class="cc-input cc-input-md{" is-focus" if f else ""}">{I("lock",15,style="color:var(--text-3)")}<span class="mono grow" style="letter-spacing:2px">{t}</span>{I("eye",15,style="color:var(--text-3)")}</div>'
    t1 = tile(1, "管理员给的重置链接", "没有邮件服务的私有部署，成员打开链接设新密码", f'''{ib(GRAD["blue"],"key")}<div class="f18 w7" style="margin-top:10px">设一个新密码</div><div class="f13 t2" style="margin-top:4px">账号 <span class="mono w6">zhang@company.com</span> · 链接 24 分钟后失效，只能用一次</div>
  <div class="col g8 inw" style="margin-top:12px">{inp("••••••••••••", True)}{inp("••••••••••••")}<span class="f12 t3">至少 8 位，同时有字母和数字</span></div><button class="cc-btn cc-btn-md cc-btn-pri" style="margin-top:10px;width:360px;justify-content:center">保存并登录</button>''')
    t2 = tile(2, "重置链接过期或用过了", "两种情况提示一样", f'''{ib(GRAD["red"],"alert")}<div class="f18 w7" style="margin-top:12px">这个重置链接不能用了</div><div class="f13 t2" style="margin-top:6px;line-height:1.6">链接已过期，或者已经用过一次。<br>请管理员在「成员与身份」里重新生成一个。</div><button class="cc-btn cc-btn-md cc-btn-pri" style="margin-top:16px">返回登录</button>''')
    t3 = tile(3, "登录页忘了密码", "没有邮件服务时不发验证码，改成找管理员", f'''{ib(GRAD["orange"],"users")}<div class="f18 w7" style="margin-top:12px">请管理员帮你重置</div><div class="f13 t2" style="margin-top:6px;line-height:1.6">这套云匠没有开通邮件，不能自己收验证码。<br>联系空间管理员，让他给你一个一次性重置链接。</div>
  <button class="cc-btn cc-btn-md cc-btn-sec" style="margin-top:16px">返回登录</button>''')
    t4 = tile(4, "管理员生成重置链接", "在成员的「更多」里，链接只显示这一次", f'''<div class="card" style="width:440px;padding:18px 20px;text-align:left"><div class="row g10"><span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(150deg,#7FB2FF,#4C7DF0)">张</span><div class="col grow"><span class="f15 w7">给张某生成重置链接</span><span class="f12 t3 mono">zhang@company.com</span></div><span class="tag tg-o">30 分钟有效</span></div>
  <div class="row g8" style="margin-top:14px"><div class="field mono ell grow" style="font-size:12px;min-width:0">https://cc.intra/reset/7Kd2…q9Vf</div><button class="cc-btn cc-btn-sm cc-btn-pri">复制</button></div>
  <div class="f12 t2" style="margin-top:10px;line-height:1.6">关掉后看不到这个链接，可以再生成，旧的会立刻失效。成员设好新密码后，他的其他设备会退回登录页。</div></div>''')
    return board_page("私有部署 · 账号状态", f'<div class="eb">{t1}{t2}{t3}{t4}</div>', css)


# =====================================================================
# 7. M2o-2 Token 费用插件页
# =====================================================================
def p_cost():
    days = [22, 31, 18, 40, 28, 12, 9, 35, 44, 30, 26, 52, 38, 36]
    bars = "".join(f'<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:6px;height:100%"><div style="width:100%;max-width:26px;height:{d*1.75:.0f}px;border-radius:6px 6px 2px 2px;background:var(--{"btn-pri-bg" if i == 13 else "blue"});opacity:{1 if i == 13 else .42}"></div><span class="f11 t3">{17+i if 17+i<=30 else ""}</span></div>' for i, d in enumerate(days))

    def st(t, v, s, c=""):
        return f'<div class="card grow" style="padding:13px 16px"><div class="f12 t2">{t}</div><div style="font-size:25px;font-weight:700;margin-top:4px;{c}">{v}</div><div class="f12 t3" style="margin-top:2px">{s}</div></div>'

    def r(tk, t, inp, out, cost, rounds):
        return f'<div style="display:grid;grid-template-columns:92px 1fr 64px 92px 92px 80px;gap:10px;padding:8px 0;border-top:1px solid var(--hair);align-items:center" class="f13"><span class="mono lnk">{tk}</span><span class="ell">{t}</span><span class="t3">{rounds} 轮</span><span class="num t2">{inp}</span><span class="num t2">{out}</span><span class="num w7" style="text-align:right">{cost}</span></div>'
    main = f'''<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><span class="ic-box" style="width:40px;height:40px;border-radius:12px;background:{GRAD["pink"]}">{I("zap",20,2.2)}</span><div class="col grow"><h1>Token 费用</h1><div class="f12 t3" style="margin-top:2px">按模型单价算每张单、每天花了多少 · 只看数，不影响修单</div></div>{sel("OKR", 110)}<div class="cc-seg cc-seg-sm"><span>7 天</span><span class="on">14 天</span><span>30 天</span></div><button class="cc-btn cc-btn-sm cc-btn-glass">{I("settings",13)}插件设置</button></div></header>
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden">
  <div class="row g12">{st("今天", "¥36.4", "5 张单 · 9 轮")}{st("这 14 天", "¥421.4", "平均每天 ¥30.1")}{st("平均一张单", "¥8.5", "48 张单")}{st("全局 AI 和起草", "¥12.6", "不算在单子里")}</div>
  <div class="card" style="padding:13px 16px"><div class="row"><span class="sec grow">每天花费</span><span class="f12 t3">最高 11-28 ¥52.0</span></div><div class="row" style="height:118px;gap:8px;margin-top:8px;align-items:stretch">{bars}</div></div>
  <div class="card grow" style="padding:13px 16px 4px;min-height:0;overflow:hidden"><div class="row"><span class="sec grow">花得最多的单</span><span class="f12 t3">近 14 天</span></div>
    <div style="display:grid;grid-template-columns:92px 1fr 64px 92px 92px 80px;gap:10px;padding:8px 0 6px" class="f11 t3 w7"><span>单号</span><span>标题</span><span>修了</span><span>读入 Token</span><span>写出 Token</span><span style="text-align:right">花费</span></div>
    {r("TK-20871", "点击分组后界面卡住", "1.42 M", "86 K", "¥18.2", 2)}{r("TK-20840", "考勤导出部门名乱码", "0.96 M", "61 K", "¥12.4", 1)}{r("TK-20833", "看板拖拽后回弹", "0.71 M", "40 K", "¥9.1", 1)}{r("TK-20862", "考勤部门筛选失效", "0.55 M", "32 K", "¥7.0", 1)}{r("TK-20790", "审批单撤回后状态错乱", "0.48 M", "29 K", "¥6.2", 1)}{r("TK-20855", "进度条切换周期不刷新", "0.41 M", "25 K", "¥5.4", 2)}{r("TK-20781", "目标对齐后父目标不更新", "0.37 M", "22 K", "¥4.8", 1)}{r("TK-20766", "导出弹窗关不掉", "0.33 M", "19 K", "¥4.2", 1)}</div>
</div></main>'''
    pr = lambda n, a, c, b: f'<div style="padding:8px 0;border-top:1px solid var(--hair)"><div class="f13 w6 ell">{n}</div><div class="row f12 t3" style="margin-top:2px"><span class="grow">读入 ¥{a}</span><span>写出 ¥{b}</span></div><div class="f12 t3" style="margin-top:2px">缓存读入 ¥{c}</div></div>'
    right = aside(
        f'''<div class="card" style="padding:12px 14px"><div class="row"><span class="mini grow" style="margin:0">模型单价 · 每百万 Token</span><span class="f12 lnk w6">改单价</span></div><div style="margin-top:6px">{pr("修单模型","10.8","1.08","43.2")}{pr("复核模型","5.4","0.54","21.6")}{pr("向量与起草","0.7","0.07","2.2")}</div><div class="f12" style="padding-top:8px;border-top:1px solid var(--hair);color:var(--ink-orange)">1 个模型没填单价，按 ¥0 算</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">顶栏的费用</div><div class="f12 t2" style="line-height:1.7">顶栏显示今天的花费，点开就是这页。停用插件后顶栏和这页都不再显示，历史数字还在。</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">怎么算的</div><div class="f12 t2" style="line-height:1.7">每次调用的 Token 数来自执行日志，乘以当时的单价；命中缓存的读入按缓存价。改单价只影响之后的数。</div></div>''')
    html = page("Token 费用 · PC", "none", main + right)
    wd = f'<span class="pill glass tpill" style="color:var(--text);box-shadow:0 0 0 2px var(--focus-halo)">{I("zap",13,style="color:#DB2777")}今日费用 ¥36.4</span>'
    html = html.replace(f'<span class="pill glass tpill">{I("bot",13)}3 个 Bot 在线</span>', f'<span class="pill glass tpill">{I("bot",13)}3 个 Bot 在线</span>{wd}', 1)
    html = html.replace('<span class="pill glass tpill" style="color:var(--ink-orange)"><span class="dot" style="width:7px;height:7px;background:var(--orange)"></span>Tita 采集失败 · 重试中</span>', "", 1)
    plug = f'<span class="dki on"><span class="ap" style="background:{GRAD["pink"]};color:#fff">{I("zap",22,2.2)}</span></span>'
    return html.replace('<span class="grow"></span><span class="dki"><span class="ap ap-mkt">', plug + '<span class="grow"></span><span class="dki"><span class="ap ap-mkt">', 1)


# =====================================================================
# 8. M2b-7 导入 YAML、接 MCP；插件设置；插件标签「更多」
# =====================================================================
def market(title, dr):
    return page(title, "mkt", MK.EXTRA_CSS + MK.left + MK.main + MK.right + "<!--OVERLAY-->" + dr)


CODE = 'font-family:ui-monospace,SFMono-Regular,monospace;font-size:12px;line-height:1.72'


def p_yaml(err=False):
    ls = ["name: 测试环境一键发布", "version: 1.0.0", "commands:", "  publish: ./deploy.sh {{app}} {{env}}", "  verify: ./check.sh {{app}} {{env}}", "steps:",
          "  - run: publish", "  - wait_for: 测试负责人" if not err else "  - wait_fro: 测试负责人", "    title: 看一眼再继续", "  - run: verify"]
    code = ""
    for i, l in enumerate(ls, 1):
        bad = err and i == 8
        bg = "background:color-mix(in srgb,var(--red) 12%,transparent);box-shadow:inset 2px 0 0 var(--red)" if bad else ""
        code += f'<div class="row" style="padding:0 12px;{bg}"><span class="t3" style="width:30px;flex:none">{i}</span><span style="white-space:pre">{l}</span></div>'
        if bad:
            code += f'<div class="row g6" style="padding:4px 12px 5px 42px;font-family:var(--font);font-size:12px;color:var(--ink-red);background:color-mix(in srgb,var(--red) 7%,transparent)">{I("alert",13,2.2)}第 8 行：没有「wait_fro」这个写法，是不是「wait_for」？</div>'

    def step(n, ic, t, s, human=False):
        c = "orange" if human else "blue"
        return f'<div class="row g10" style="padding:9px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)"><span class="ck" style="background:color-mix(in srgb,var(--{c}) 16%,transparent);color:var(--ink-{c});font-weight:800">{n}</span><div class="col grow" style="min-width:0"><span class="f13 w6">{t}</span><span class="f12 t3 ell mono">{s}</span></div><span class="tag {"tg-o" if human else "tg-b"}">{"等人点" if human else "自动"}</span></div>'
    if err:
        prev = f'<div class="card" style="padding:14px 16px;background:color-mix(in srgb,var(--red) 6%,var(--glass-2))"><div class="f13 w7" style="color:var(--ink-red)">还有 1 处要改</div><div class="f12 t2" style="margin-top:4px">改好后这里会列出这个插件的步骤。</div></div>'
    else:
        prev = f'<div class="col g8">{step(1,"rocket","发布","./deploy.sh {{app}} {{env}}")}{step(2,"user","看一眼再继续","测试负责人点了才往下走",True)}{step(3,"check","检查","./check.sh {{app}} {{env}}")}</div>'
    body = f'''<div class="row g10" style="padding:12px 14px;border-radius:14px;border:1.5px dashed color-mix(in srgb,var(--text) 20%,transparent)"><span class="ic-box" style="width:32px;height:32px;border-radius:9px;background:{GRAD["teal"]}">{I("file",16)}</span><div class="col grow"><span class="f13 w6">deploy-test.yaml</span><span class="f12 t3">把文件拖到这里，或直接在下面改</span></div><span class="cc-btn cc-btn-sm cc-btn-glass">换一个文件</span></div>
  <div style="border-radius:14px;background:var(--well);border:1px solid var(--hair);padding:10px 0;{CODE}">{code}</div>
  <div class="row"><span class="sec grow">{"看一遍会怎么跑" if not err else "检查结果"}</span><span class="f12 t3">{"2 条命令 · 1 处等人点" if not err else ""}</span></div>{prev}
  <div class="row g10" style="padding:10px 12px;border-radius:12px;background:var(--well)"><span class="f13 grow">放到哪</span><span class="cc-select cc-select-sm" style="width:260px"><span class="cc-sel-val">流程节点和工单操作按钮</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span></span></div>'''
    foot = f'<span class="f12 t3 grow">导入后在「企业自定义」里，命令只在你们自己的执行器上跑</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri{" is-disabled" if err else ""}">{I("check",14,2.6)}导入</button>'
    return market("导入 YAML 插件 · PC", drawer("file", GRAD["teal"], "导入 YAML 插件", "不用写代码，把命令和步骤写成一个文件", body, foot))


def p_mcp():
    def tool(n, d, w):
        tag = '<span class="tag tg-o">会改东西 · 每次要人确认</span>' if w else '<span class="tag tg-g">只读</span>'
        return f'<div class="row g10" style="padding:9px 0;border-top:1px solid var(--hair)"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{n}</span><span class="f12 t3 ell">{d}</span></div>{tag}</div>'
    f = lambda l, v, e="": f'<div class="grow" style="min-width:0"><div class="flabel">{l}</div><div class="field" style="display:flex;align-items:center;height:40px;font-size:13px">{v}</div>{e}</div>'
    body = f'''<div class="row g12">{f("名称","研发审批系统")}{f("图标与颜色",f'<span class="ic-box" style="width:20px;height:20px;border-radius:6px;background:{GRAD["purple"]}">{I("list",12)}</span><span style="margin-left:8px">审批</span>')}</div>
  <div class="row">{f("服务地址",'<span class="mono grow">https://mcp.company.com/approval</span>')}</div>
  <div class="row g12">{f("怎么登录","每人用自己的账号")}{f("登录方式","访问令牌")}</div>
  <div class="row g8 f12" style="padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--green) 10%,transparent)"><span class="ck" style="background:var(--btn-ok-bg);width:16px;height:16px">{I("check",10,3.2)}</span><span class="grow">连上了 · 找到 4 项能力</span><span class="lnk w6">重新连</span></div>
  <div><div class="row" style="padding-bottom:6px"><span class="sec grow">它能做的事</span><span class="f12 t3">共 4 项，随插件一起生效</span></div>
  {tool("查审批单","按单号查状态和审批人",False)}{tool("列出待我审批","只返回当前操作人的",False)}{tool("提交审批","从工单里发起一张审批单",True)}{tool("删除审批单","删掉一张还没审批的单",True)}<div class="f12 t3" style="padding-top:6px">服务以后加了新能力，回到这里重新连接并保存，就随插件生效；会改东西的能力仍要在角色里勾上才能用。</div></div>
  <div class="row g8 f12 t2" style="padding:9px 12px;border-radius:12px;background:var(--well);line-height:1.55">{I("shield",14,style="color:var(--ink-blue);flex:none")}<span>每次调用都带操作人自己的临时凭据，用完作废。AI 只能用「只读」的能力，会改东西的先出确认卡。</span></div>'''
    foot = f'<span class="f12 t3 grow">接入后在「企业自定义」里，可放进流程节点和工单按钮</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}接入</button>'
    return market("接入 MCP 服务 · PC", drawer("link", GRAD["purple"], "接入 MCP 服务", "把公司已有的系统接进来，按钮、流程和 AI 都能用", body, foot))


def p_mcp_ui():
    """M2t-1 / M2t-2：企业的 MCP 服务带界面。连上后列出界面（选放在哪）、能力（整个插件一起生效，M2v-3）、能用云匠的哪些数据。"""
    f = lambda l, v: f'<div class="grow" style="min-width:0"><div class="flabel">{l}</div><div class="field" style="display:flex;align-items:center;height:40px;font-size:13px">{v}</div></div>'
    sec = lambda t, r: f'<div class="row" style="padding:2px 0 6px"><span class="sec grow">{t}</span><span class="f12 t3">{r}</span></div>'

    def ui(ic, t, d, where, mob, on=True):
        mtag = '<span class="tag tg-n">电脑和手机</span>' if mob else '<span class="tag tg-n">只在电脑上</span>'
        return f'''<div class="row g10" style="padding:9px 0;border-top:1px solid var(--hair)"><span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:{GRAD["orange"]};{"" if on else "opacity:.45"}">{I(ic,15,2.2)}</span>
  <div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{t}</span><span class="f12 t3 ell">{d}</span></div>{mtag}{sel(where,150)}</div>'''

    def tool(n, d, kind, new=False):
        tag = {"r": '<span class="tag tg-g">只读</span>', "w": '<span class="tag tg-o">会改东西 · 每次要人确认</span>',
               "ui": '<span class="tag tg-n">只在界面里用</span>'}[kind]
        nt = ' <span class="tag tg-b" style="margin-left:6px">新</span>' if new else ""
        return f'<div class="row g10" style="padding:8px 0;border-top:1px solid var(--hair)"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{n}{nt}</span><span class="f12 t3 ell">{d}</span></div>{tag}</div>'

    def scope(n, d, on=True):
        return f'<div class="row g10" style="padding:8px 0;border-top:1px solid var(--hair)"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{n}</span><span class="f12 t3 ell">{d}</span></div>{sw(on)}</div>'

    body = f'''<div class="row g12">{f("名称","灰度放量")}{f("图标与颜色",f'<span class="ic-box" style="width:20px;height:20px;border-radius:6px;background:{GRAD["orange"]}">{I("rocket",12)}</span><span style="margin-left:8px">发布</span>')}</div>
  <div class="row g12">{f("服务地址",'<span class="mono grow">https://ops.company.com/mcp</span>')}{f("怎么登录","每人用自己的账号 · 云匠每次现签")}</div>
  <div class="row g8 f12" style="padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--green) 10%,transparent)"><span class="ck" style="background:var(--btn-ok-bg);width:16px;height:16px">{I("check",10,3.2)}</span><span class="grow">连上了 · 找到 2 个界面、4 项能力</span><span class="lnk w6">重新连</span></div>
  <div>{sec("界面放在哪","放 1 个 · 共 2 个")}
  {ui("layers","灰度大盘","各环境的放量比例和报错率","左侧 Dock",True)}{ui("monitor","本单灰度","这张单的改动放量到哪了","不放",False,False)}</div>
  <div>{sec("它能做的事","共 4 项，随插件一起生效")}
  {tool("查放量进度","按环境查当前比例和报错率","r")}{tool("调整放量比例","改某个环境的放量百分比","w")}{tool("刷新大盘数据","大盘界面定时取数用","ui")}{tool("全部回退","放量比例直接回到 0","w",True)}<div class="f12 t3" style="padding-top:6px">服务以后加了新能力，回到这里重新连接并保存，就随插件生效；会改东西的能力仍要在角色里勾上才能用。</div></div>
  <div>{sec("能用云匠的哪些数据","已选 2 / 3")}
  {scope("读工单","标题、状态、改动的仓库和分支")}{scope("给工单写状态卡片","显示在工单右栏")}{scope("发通知","发到铃铛，收件人照常按通知设置",False)}</div>
  <div class="row g8 f12 t2" style="padding:9px 12px;border-radius:12px;background:var(--well);line-height:1.55;align-items:flex-start">{I("shield",14,style="color:var(--ink-blue);flex:none;margin-top:2px")}<span>界面在单独隔开的框里打开，拿不到任何人的登录信息，要数据只能用上面勾选的能力。服务只在每次调用期间能读写勾选的数据，调用结束就作废。</span></div>'''
    foot = f'<span class="f12 t3 grow">接入后在「企业自定义」里，可放进流程节点和工单按钮</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}接入</button>'
    # 内容多，按 1440×1140 出图（build-all.py 登记的尺寸），窗口跟着加高
    tall = "<style>.root{height:1140px}</style>"
    return market("接入 MCP 服务 · 带界面 · PC", tall + drawer("link", GRAD["purple"], "接入 MCP 服务", "把公司已有的系统接进来，界面、按钮、流程和 AI 都能用", body, foot, w=680))


def p_plugset():
    fl = lambda l, inner, hint="": f'<div><div class="row g6"><span class="flabel grow">{l}</span></div>{inner}{f"<div class='f12 t3' style='margin-top:5px'>{hint}</div>" if hint else ""}</div>'
    body = f'''<div class="row"><span class="cc-seg cc-seg-sm"><span class="on">整个空间</span><span>本项目 · OKR</span><span>我自己</span></span><span class="grow"></span><span class="tag tg-g">已启用</span></div>
  <div class="f12 t3">对空间里所有项目生效，项目和个人的设置会覆盖它</div>
  {fl("计费币种", sel("人民币"))}
  {fl("每天预算", '<div class="field" style="display:flex;font-size:13px"><span class="grow">50</span><span class="t3">元</span></div>', "超过只提醒，不会停下修单")}
  {fl("账单服务地址", '<div class="field mono" style="font-size:12.5px">https://billing.company.com</div>')}
  {fl("账单服务密钥", f'<div class="row g8"><div class="field mono grow" style="font-size:12.5px;letter-spacing:1px">已保存 ···7c2e，留空不改</div><span class="cc-btn cc-btn-sm cc-btn-glass">清除</span></div>')}
  <div class="row g10" style="padding:10px 0;border-top:1px solid var(--hair)"><div class="col grow"><span class="f13 w6">顶栏显示今日花费</span><span class="f12 t3">关掉后只在插件页里看</span></div>{sw()}</div>
  <div class="row g10" style="padding:10px 0;border-top:1px solid var(--hair)"><div class="col grow"><span class="f13 w6">把全局 AI 的花费也算进来</span><span class="f12 t3">不算在单子里，单独列一栏</span></div>{sw(False)}</div>'''
    foot = '<span class="f12 t3 grow">密钥加密保存，存下后看不到原文</span><button class="cc-btn cc-btn-md cc-btn-sec">关闭</button><button class="cc-btn cc-btn-md cc-btn-pri">保存</button>'
    return market("插件设置 · PC", drawer("zap", GRAD["pink"], "Token 费用检测 · 插件设置", "这里的设置只给这个插件用", body, foot))


def p_moretabs():
    head = ticket_head("对话").replace("<span>发布</span></div>", f'<span>发布</span><span>灰度放量</span><span>质量周报</span><span class="row g4" style="color:var(--ink-blue)">更多 2 {I("chevd",12)}</span></div>').replace('<span class="f12 lnk">打开 Tita 原单 ↗', '<span class="f12 lnk" style="white-space:nowrap">原单 ↗').replace('<div class="tab2">', '<div class="tab2" style="gap:0">')
    it = lambda ic, g, t, s, on=False: f'<div class="row g10" style="padding:8px 10px;border-radius:11px;{"background:color-mix(in srgb,var(--blue) 12%,transparent)" if on else ""}"><span class="ic-box" style="width:28px;height:28px;border-radius:9px;background:{g}">{I(ic,14,2.2)}</span><div class="col grow" style="min-width:0"><span class="f13 w6">{t}</span><span class="f12 t3 ell">{s}</span></div></div>'
    menu = f'''<div class="glass" data-menu style="position:absolute;left:800px;top:186px;width:250px;padding:8px;border-radius:16px;z-index:8;background:var(--glass-elev);border:1px solid var(--stroke);box-shadow:var(--shadow-pop,0 18px 40px -12px rgba(15,30,70,.35))">
  <div class="f11 t3 w7" style="padding:4px 10px 6px">插件标签</div>{it("zap",GRAD["pink"],"Token 费用","这张单花了 ¥18.2",True)}{it("clock",GRAD["purple"],"值班表","今天值班 陈某")}</div>'''
    main = f'''<main class="glass pn grow" style="min-width:0">{head}
<div class="col g10 grow" style="padding:12px 26px;justify-content:flex-end;overflow:hidden"><div class="divd">第 2 轮 · 今天 14:10 开始</div>
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span><div class="card grow" style="padding:14px 18px;border-radius:20px"><div class="f15 w7">第 2 轮交付：已修复，等你确认</div><div class="f13 t2" style="margin-top:6px;line-height:1.7"><b style="color:var(--text)">根因</b>　切换分组时旧请求晚返回，覆盖新数据导致卡死。</div><div class="row g14" style="margin-top:12px"><div class="shot" data-s="before" style="width:200px;height:124px"></div><div class="shot" data-s="after" style="width:200px;height:124px"></div></div></div></div></div>
{review_row()}{composer()}</main>'''
    right = aside('''<div class="card" style="padding:12px 14px"><div class="mini">插件标签怎么排</div><div class="f12 t2" style="line-height:1.7">内置的 5 个标签永远在前。插件标签最多直接显示 2 个，其余进「更多」，按最近用过的排。</div></div>''',
                  '''<div class="card" style="padding:12px 14px"><div class="mini">插件停用后</div><div class="f12 t2" style="line-height:1.7">标签和菜单项直接消失，正停在那个标签上的人回到「对话」。</div></div>''')
    return ticket_list() + main + right + "<!--OVERLAY-->" + menu


write("pc-doubt-chat", page("独立复核 · 交付卡", "chat", p_doubt_chat()))
write("pc-doubt-code", page("独立复核 · 审核页", "chat", p_doubt_code()))
write("pc-doubt-states", p_doubt_states())
write("pc-recalled", page("原单已撤回", "chat", p_recalled()))
write("pc-myacct-pwd", page("我的账号 · 改密码", "set", p_pwd()))
write("pc-oplog-people", page("操作记录 · 只看人做的", "set", oplog(False)))
write("pc-oplog-how", page("操作记录 · 怎么来的", "set", oplog(False, True)))
write("pc-oplog-system", page("操作记录 · 显示系统记录", "set", oplog(True)))
write("pc-runners-drain", page("执行器 · 排空", "set", p_drain()))
write("pc-runners-ops", page("执行器 · 运行状况", "set", p_ops()))
write("pc-selfhost-acct", p_selfhost())
write("pc-token-cost", p_cost())
write("pc-import-yaml", p_yaml())
write("pc-import-yaml-err", p_yaml(True))
write("pc-connect-mcp", p_mcp())
write("pc-connect-mcp-ui", p_mcp_ui())
write("pc-plugin-settings", p_plugset())
write("pc-plugin-tabs-more", page("插件标签 · 更多", "chat", p_moretabs()))
