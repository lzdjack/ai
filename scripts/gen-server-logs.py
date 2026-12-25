#!/usr/bin/env python3
"""SE10 查服务器日志（06 §16.23；01 §10.25）：PC 四张。
① 设置 · 项目 · 服务器日志抽屉；② 加一份日志；③ 工单 · 查了服务器日志；④ 各种状态（15 格）。
外壳复用 shell_pc.py，项目设置底页和抽屉小件在 pages_pc.py，零件在 se_parts.py。
用法：python3 scripts/gen-server-logs.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page, ticket_list, composer  # noqa: E402
from pages_pc import aside, ai_line, p_settings, _DRW_CSS, _dsel, _dinp, _dfld  # noqa: E402
from se_parts import btn, note, ai, me, one, board, board_css  # noqa: E402

G = '<span class="grow"></span>'
TERM = "linear-gradient(155deg,#7D8CA3,#46536A)"


def sw(on, off=False):
    return f'<span class="cc-switch{" on" if on else ""}" style="flex:none{";opacity:.45" if off else ""}"></span>'


def lnk(t):
    return f'<span class="f12 lnk w6" style="flex:none">{t}</span>'


def mono(t):
    return f'<span class="mono" style="font-size:.95em">{t}</span>'


def src(name, env, where, state, on, tone="var(--text-3)", off=False):
    """一份日志：名字 + 环境、在哪台电脑、最近怎么样、开关"""
    tag = "tg-o" if env == "正式环境" else "tg-n"
    return (f'<div class="row g10" style="padding:10px 12px;border-radius:13px;background:var(--glass-2);align-items:flex-start">'
            f'<div class="col grow" style="gap:3px;min-width:0"><div class="row g6"><span class="f13 w7">{name}</span><span class="tag {tag}">{env}</span></div>'
            f'<span class="f12 t3 ell">{where}</span><span class="f12" style="color:{tone}">{state}</span></div>'
            f'<span class="row g12" style="flex:none;align-self:center">{"" if off else lnk("改")}{sw(on, off)}</span></div>')


def sec(t, s, body, act=""):
    return f'<div class="tsec"><div class="tsec-h"><span>{t}</span><em class="grow">{s}</em>{act}</div>{body}</div>'


def asked(at, no, env, q, n, first=False):
    c = "var(--text-3)" if n == "没找到" else "var(--text-2)"
    return (f'<div class="row g8 f12" style="min-height:30px;{"" if first else "border-top:1px solid var(--hair)"}"><span class="t3" style="width:38px;flex:none">{at}</span><span class="mono" style="width:46px;flex:none">{no}</span>'
            f'<span class="t3" style="width:56px;flex:none">{env}</span><span class="grow ell mono">{q}</span><span style="flex:none;color:{c}">{n}</span></div>')


def chip(t, x=False):
    tail = f'<span class="t3" style="display:flex">{I("x",11,2.4)}</span>' if x else ""
    return f'<span class="row g6 f12" style="height:26px;padding:0 10px;border-radius:9px;background:var(--glass-2);border:1px solid var(--hair)">{t}{tail}</span>'


def drawer(title, sub, body, foot, width=620, tag=True):
    return f'''{_DRW_CSS}<div class="cc-scrim"></div>
<div class="cc-drawer" style="width:{width}px">
  <div class="cc-drawer-hd"><span class="ic-box" style="width:38px;height:38px;background:{TERM}">{I("terminal",17)}</span>
    <div class="grow" style="min-width:0"><div class="row g8"><span style="font-size:17px;font-weight:800">{title}</span>{"<span class=\"tag tg-n\">可选</span>" if tag else ""}</div><div class="f12 t3 ell" style="margin-top:2px">{sub}</div></div>
    <span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="cc-drawer-bd" style="gap:10px">{body}</div>
  <div class="cc-drawer-ft">{foot}</div>
</div>'''


def foot(t, ok="保存"):
    return (f'<span class="f12 t3 grow" style="line-height:1.5">{t}</span><button class="cc-btn cc-btn-lg cc-btn-sec">取消</button>'
            f'<button class="cc-btn cc-btn-lg cc-btn-pri">{I("check",14,2.6)}{ok}</button>')


SEG = lambda a, b, on=0: f'<div class="cc-seg" style="flex:none"><span class="{"on" if on == 0 else ""}">{a}</span><span class="{"on" if on == 1 else ""}">{b}</span></div>'


# ---------- ① 设置抽屉 ----------
def p_drawer():
    body = (
        sec("能查哪些", "打开的才能查；AI 只能搜字，不能改、不能跑命令", src("OKR 接口", "测试环境", "Windows 笔记本 · 2 个位置", "今天 14:03 查过，找到 3 条", True)
            + src("OKR 接口", "正式环境", "Windows 笔记本 · 1 个位置", "没打开，AI 看不到", False)
            + src("网关", "测试环境", "接入的服务 · 公司日志平台", "昨天 17:22 查过，没找到", True), btn("加一份日志"))
        + sec("谁能看原文", "别人只看得到搜了什么、找到几条", f'<div class="row g10">{SEG("项目管理员", "能看这张单的人")}<span class="f12 t3">日志里常有别人的信息，推荐只给管理员</span></div>')
        + sec("自动打码", "查到以后先打码，再给 AI", f'<div class="row g6" style="flex-wrap:wrap">{chip("密码和令牌")}{chip("手机号")}{chip("身份证号")}{chip("邮箱")}{chip(mono("salary"), True)}{chip(mono("bankNo"), True)}<span class="f12 lnk w6" style="padding:0 4px">+ 加字段名</span></div>')
        + sec("最近查过", "最近 30 天 18 次", '<div>' + asked("14:03", "M-119", "测试环境", "/okr/progress", "3 条", True) + asked("14:02", "M-119", "测试环境", "目标进度计算失败", "50 条") + asked("昨天", "M-112", "测试环境", "ExportException", "没找到") + '</div>', lnk("全部")))
    return p_settings(logs="on") + '<!--OVERLAY-->' + drawer("服务器日志", "项目 OKR · 打开以后，AI 修单时能在日志里搜报错", body, foot("查到的内容会发给这个空间用的模型服务"))


# ---------- ② 加一份日志 ----------
def pick(on, t, s):
    bd = "border:1.5px solid var(--btn-pri-bg);background:color-mix(in srgb,var(--blue) 7%,var(--glass-2))" if on else "border:1px solid var(--border-ctl);background:var(--glass-2)"
    return (f'<div class="row g10" style="flex:1;min-width:0;padding:10px 12px;border-radius:13px;{bd};align-items:flex-start"><span class="radio{" on" if on else ""}" style="margin-top:1px"></span>'
            f'<div class="col grow" style="gap:3px;min-width:0"><span class="f13 w7">{t}</span><span class="f12 t3" style="line-height:1.45">{s}</span></div></div>')


def loc(path, s, tone="green"):
    return (f'<div class="col g4"><div class="row g8">{_dinp(path)}<span class="t3" style="display:flex;flex:none">{I("x",14,2.2)}</span></div>'
            f'<div class="row g6 f12" style="padding-left:2px;color:var(--ink-{tone})"><span class="dot" style="width:7px;height:7px;color:var(--{tone})"></span>{s}</div></div>')


def p_add():
    body = (
        sec("日志从哪来", "", f'<div class="row g10" style="align-items:stretch">{pick(True, "一台执行器上的文件", "那台电脑打得开就行")}{pick(False, "接入的服务", "公司自己的日志平台")}</div>')
        + sec("在哪台电脑", "", _dfld("执行器", _dsel("Windows 笔记本") + '<span class="row g6 f12 w6" style="flex:none;color:var(--ink-green)"><span class="dot" style="width:7px;height:7px;color:var(--green)"></span>在线</span>')
              + f'<div class="row g6 f12 t3" style="align-items:flex-start">{I("lock",13,style="flex:none;margin-top:2px")}<span class="grow" style="line-height:1.55">这台电脑允许读 {mono("/data/logs")}。别的文件夹读不到，要加得在那台电脑上加。</span>{lnk("怎么加")}</div>')
        + sec("日志文件", "文件名里可以用 * 代表任意字", '<div class="col g8">' + loc("/data/logs/okr-api/app-*.log", "4 个文件，最新的是今天 14:05") + loc("/data/logs/okr-api/error.log", "1 个文件，今天 13:40") + '</div>' + lnk("+ 再加一个位置"))
        + sec("怎么认", "AI 按名字和环境挑", '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px 14px">' + _dfld("名字", _dinp("OKR 接口", False), 44) + _dfld("环境", _dsel("测试环境"), 44) + '</div>')
        + sec("试一下", "读最后一条，看能不能认出时间", f'<div class="row g8 f12"><span style="display:flex;color:var(--ink-green)">{I("check",14,2.6)}</span><span class="w6 grow">能读到，也认得出时间</span><span class="t3">刚刚</span></div>'
              '<div class="mono f12" style="padding:7px 11px;border-radius:10px;background:var(--well);line-height:1.5">2026-12-25 14:05:12 INFO okr-api GET /okr/list 200 38ms</div>', btn("再试一次")))
    return p_settings(logs="on") + '<!--OVERLAY-->' + drawer("加一份日志", "项目 OKR · 加好以后默认不打开", body, foot("加好以后，回到列表里打开开关，AI 才能查", "加上"), tag=False)


# ---------- ③ 工单里 ----------
def ln(at, lv, t):
    c = "red" if lv == "ERROR" else "orange"
    return f'<div class="mono f12" style="line-height:1.65"><span class="t3">{at}</span> <span style="color:var(--ink-{c});font-weight:700">{lv}</span> {t}</div>'


def found(title, meta, body="", right=""):
    return (f'<div class="card" style="padding:11px 14px"><div class="row g8"><span style="display:flex;color:var(--text-2)">{I("terminal",15,2.2)}</span>'
            f'<span class="f13 w6 grow ell">{title}</span>{right}</div><div class="f12 t3" style="margin:3px 0 0 23px">{meta}</div>{body}</div>')


LINES = (ln("14:01:07", "ERROR", "POST /attendance/patch 500") + ln("14:01:07", "ERROR", "补卡失败，请稍后重试 user=138****2210")
         + '<div class="mono f12 t3" style="line-height:1.65;padding-left:16px">TimeoutException: calendar-service 5000ms<br>at PatchService.submit(PatchService.java:88)</div>')
TITLE = "补卡提交后一直转圈"


def p_ticket():
    tabs = "".join(f'<span{" class=\"on\"" if n == "对话" else ""}>{n}</span>' for n in ["对话", "代码改动", "证据", "执行日志", "发布"])
    main = f'''<main class="glass pn grow" style="min-width:0;position:relative">
<header class="thead"><div class="row g12"><span class="ic-box" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",18,2.2)}</span>
    <div class="col grow" style="min-width:0"><h1 class="ell">{TITLE}</h1><div class="f12 t3" style="margin-top:2px">M-128 · 考勤 · 修复人 赵磊</div></div><span class="pill p-teal" style="flex:none">正在修</span></div>
  <div class="row g10" style="margin-top:10px"><div class="tab2">{tabs}</div></div></header>
<div class="col g12 grow" style="padding:12px 40px 8px;min-height:0;justify-content:flex-end;overflow:hidden">
  {me("补卡点了提交就一直转，也不报错。下午两点左右")}
  {ai_line("本单 AI · 14:20")}
  {ai("先看看两点前后服务器报了什么。")}
  {found("在日志里搜「/attendance/patch」", "考勤接口 · 测试环境 · 今天 13:50～14:10 · 找到 3 条", f'<div style="margin-top:9px;padding:10px 12px;border-radius:10px;background:var(--well);overflow:hidden">{LINES}</div><div class="row g8 f12 t3" style="margin-top:8px"><span class="grow">手机号这类已经打码 · 只有项目管理员能看原文</span></div>', lnk("收起"))}
  {ai("补卡时要等日历服务，它 5 秒没回应，接口就报错了；页面没处理这种报错，所以一直转。两处都改：页面收起转圈并提示，接口等不到日历时先存下来。")}
  <div class="card row g10" style="padding:10px 14px"><span class="cc-spinner" style="flex:none"></span><span class="f13 w6 grow">正在修</span><span class="f12 t3">正在改接口</span></div>
</div>{composer("M-128", "问这张单，或说一句要改哪里…")}</main>'''
    right = aside(
        '<div class="card" style="padding:12px 14px"><div class="mini">为什么出错</div><div class="f13" style="line-height:1.6">日历服务 5 秒没回应，接口报错；页面没处理。</div>'
        f'<div class="col g6" style="margin-top:8px"><span class="row g6 f12 t2">{I("terminal",13)}<span class="grow ell">测试环境日志 · 今天 14:01</span></span><span class="row g6 f12 t2">{I("code",13)}<span class="mono grow ell">PatchService.java:88</span></span></div></div>',
        '<div class="card" style="padding:12px 14px"><div class="mini">这张单查过的日志</div>'
        '<div class="row g8 f12" style="min-height:30px"><span class="grow ell">/attendance/patch</span><span class="t3">3 条</span></div><div class="row g8 f12" style="min-height:30px;border-top:1px solid var(--hair)"><span class="grow ell">补卡失败，请稍后重试</span><span class="t3">3 条</span></div></div>')
    tl = ticket_list("20840").replace("考勤导出部门名乱码", TITLE).replace("浏览器验证中 · 84%", "正在修")
    return tl + main + right


# ---------- ④ 各种状态 ----------
def spin(t, s=""):
    sub = f'<span class="f12 t3">{s}</span>' if s else ""
    return f'<div class="row g10" style="padding:10px 13px;border-radius:12px;background:var(--fill)"><span class="cc-spinner" style="flex:none"></span><div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6">{t}</span>{sub}</div></div>'


def cmd(t):
    return f'<div class="row g8" style="padding:9px 11px;border-radius:10px;background:var(--well)"><span class="mono f12 grow ell">{t}</span>{lnk("复制")}</div>'


def p_states():
    A = ("OKR 接口", "测试环境", "Windows 笔记本 · 2 个位置")
    P = ("OKR 接口", "正式环境", "Windows 笔记本 · 1 个位置")
    small = lambda t: f'<div class="f12 t3" style="line-height:1.6;padding:0 4px">{t}</div>'
    q = "在日志里搜「/attendance/patch」"
    return _DRW_CSS + board(
        ("还没加过", "不加也能修单", f'<div class="col g8" style="align-items:center;text-align:center;padding:8px 10px"><span class="ic-box" style="width:40px;height:40px;border-radius:12px;background:{TERM}">{I("terminal",18)}</span><span class="f14 w7">还没有能查的日志</span><span class="f12 t3" style="line-height:1.6">加一份以后，AI 能自己去看服务器报了什么。</span>{btn("加一份日志","pri")}</div>'),
        ("正在试", "最多等 20 秒", spin("正在那台电脑上读最后一条", "Windows 笔记本 · 不会读完整个文件"), f'<div class="row">{G}{btn("加上","pri",True)}</div>'),
        ("没读出来", "不影响修单", note("这一页没读出来，设置没有变"), f'<div class="row">{G}{btn("再试一次")}</div>'),
        ("选了接入的服务", "不用填文件位置", f'<div class="col g8">{_dfld("服务", _dsel("公司日志平台"), 60)}{_dfld("哪份日志", _dinp("okr-api-test", False), 60)}</div>', small("填那边的日志名字，点「试一下」看读不读得到。")),
        ("还没有这样的服务", "官方的、自己写的都行", note("还没有能查日志的服务", "blue", "alert"), f'<div class="row g8"><span class="f12 t3 grow">在插件里接进来以后，这里就能选</span>{btn("去插件市场")}</div>'),
        ("那台电脑还没允许", "两边都要点头", note("Windows 笔记本还没允许读任何文件夹"), small("在那台电脑上跑这一句，把文件夹换成放日志的那个："), cmd("sudo cloudcraft-runner logs allow /data/logs")),
        ("找不到文件、认不出时间", "写清是哪一个", loc("/data/logs/okr/app-*.log", "没有对得上的文件", "red"), loc("/data/logs/okr-api/error.log", "认不出每条的时间。能搜，不能按时间挑", "orange")),
        ("打开正式环境的", "只在这里提醒一次", src(*P, "刚打开，还没保存", True), note("正式环境的日志里常有真实用户的信息。打码以后会发给模型服务")),
        ("电脑没连上", "连上自己恢复", src(*A, "电脑没连上，AI 现在查不了", True, "var(--ink-orange)"), small("修单照常做，不会停下来等它。")),
        ("没权限改", "看得到，改不了", src(*A, "今天 14:03 查过，找到 3 条", True, off=True), small("要改找项目管理员：林某。")),
        ("别人刚改过", "不覆盖别人的", note("王敏刚刚改过这里的设置，你的还没保存"), f'<div class="row g8">{G}{btn("看新的")}{btn("用我的覆盖")}</div>'),
        ("移掉以后", "30 天内能恢复", f'<div class="row g10" style="padding:10px 14px;border-radius:12px;background:var(--glass-elev);border:1px solid var(--stroke)"><span class="f13 grow">「OKR 接口 · 测试环境」移掉了，AI 马上查不到</span><span class="f12 lnk w7">撤销</span></div>', small("服务器上的日志文件没动过。")),
        ("没找到、没查成", "两种分开写", found(q, "考勤接口 · 测试环境 · 今天 13:50～14:10 · 没找到"), found("没查成：Windows 笔记本没连上", "按代码接着修，结果里会写明没看过日志")),
        ("太多了", "只拿最近的", found(q, "考勤接口 · 测试环境 · 今天 13:50～14:10 · 只看了最近 100 条"), small("一次最多查 24 小时；一轮最多查 10 次。")),
        ("不能看原文的人", "知道查了什么就够", found(q, "考勤接口 · 测试环境 · 今天 13:50～14:10 · 找到 3 条"), small("原文只有项目管理员能看。AI 写的原因你照常看得到。")),
    )


if __name__ == "__main__":
    for f, title, nav, html in (("pc-server-logs", "设置 · 项目 · 服务器日志", "set", p_drawer()), ("pc-server-logs-add", "设置 · 项目 · 加一份日志", "set", p_add()), ("pc-server-logs-ticket", "工单 · 查了服务器日志", "chat", p_ticket())):
        (OUT / f"{f}.html").write_text(page(title, nav, html), encoding="utf-8")
    (OUT / "pc-server-logs-states.html").write_text(board_page("服务器日志 · 各种状态", p_states(), board_css(1340)), encoding="utf-8")
    print("→ pc-server-logs / -add / -ticket / -states")
