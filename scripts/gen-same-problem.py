#!/usr/bin/env python3
"""SD 同一个问题只修一遍（06 §16.22；01 §10.24）：PC 两张。
① 工单 · 几个人说的是同一个问题：第二个人打开看到什么、谁遇到了；② 各种状态（12 格）。
外壳复用 shell_pc.py，零件在 se_parts.py。
用法：python3 scripts/gen-same-problem.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page, ticket_list, composer, avatar  # noqa: E402
from pages_pc import aside, ai_line  # noqa: E402
from se_parts import btn, note, me, ai, one, shot, board, board_css  # noqa: E402

TITLE = "补卡提交后一直转圈"
LI = ("李娜", "#F5A3C7,#D96BA0")
LIN = ("林某", "#FFC9A8,#F08F7A")
WANG = ("王芳", "#7FB2FF,#4C7DF0")
G = '<span class="grow"></span>'


def face(p, size=28):
    return f'<span class="av10" style="width:{size}px;height:{size}px;font-size:{10 if size < 30 else 11}px;flex:none;background:linear-gradient(150deg,{p[1]})">{p[0]}</span>'


def lnk(t):
    return f'<span class="f12 lnk w6" style="flex:none">{t}</span>'


def strip(ic, c, t, s, *acts):
    """一行话 + 右边的按钮；合到一起、可能是同一个、不修了都用它"""
    sub = f'<span class="f12 t3" style="line-height:1.5">{s}</span>' if s else ""
    return (f'<div class="row g10" style="padding:10px 12px;border-radius:13px;align-items:flex-start;background:color-mix(in srgb,var(--{c}) 9%,var(--glass-2));border:1px solid color-mix(in srgb,var(--{c}) 24%,var(--stroke))">'
            f'<span style="display:flex;color:var(--ink-{c});margin-top:2px">{I(ic,15,2.4)}</span><div class="col grow" style="gap:2px;min-width:0"><span class="f13 w6" style="line-height:1.5">{t}</span>{sub}</div>'
            f'<span class="row g8" style="flex:none;align-self:center">{"".join(acts)}</span></div>')


def said(p, when, text, pic=False, act="", first=False):
    """一个人说的：头像、什么时候、原话、截图"""
    img = f'<div style="margin-top:6px">{shot("76px",48)}</div>' if pic else ""
    return (f'<div class="row g10" style="padding:9px 0;align-items:flex-start;{"" if first else "border-top:1px solid var(--hair)"}">{face(p)}'
            f'<div class="col grow" style="min-width:0;gap:1px"><div class="row g6"><span class="f13 w6">{p[0]}</span><span class="f12 t3 grow ell">{when}</span>{act}</div>'
            f'<span class="f13 t2" style="line-height:1.55">{text}</span>{img}</div></div>')


# ---------- ① 第二个人打开的工单 ----------
def p_ticket():
    tabs = "".join(f'<span{" class=\"on\"" if n == "对话" else ""}>{n}</span>' for n in ["对话", "代码改动", "证据", "执行日志", "发布"])
    main = f'''<main class="glass pn grow" style="min-width:0;position:relative">
<header class="thead">
  <div class="row g12"><span class="ic-box" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",18,2.2)}</span>
    <div class="col grow" style="min-width:0"><h1 class="ell">{TITLE}</h1><div class="f12 t3" style="margin-top:2px">M-128 · 考勤 · 修复人 赵磊</div></div>
    <span class="pill p-teal" style="flex:none">正在修</span></div>
  <div class="row g10" style="margin-top:10px"><div class="tab2">{tabs}</div></div>
</header>
<div style="padding:12px 22px 0">{strip("users", "blue", "李娜昨天已经提过这个问题，正在修", "你说的话和截图已经加进去，修好了告诉你", btn("不是同一个"))}</div>
<div class="col g12 grow" style="padding:12px 40px 8px;min-height:0;justify-content:flex-end;overflow:hidden">
  <div class="col g6" style="align-items:flex-end">{shot("150px",84)}<div class="me" style="font-size:14px;padding:10px 15px;max-width:80%">补卡点了提交就一直转，也不报错</div><span class="f12 t3">李娜 · 昨天 17:20</span></div>
  {ai_line("本单 AI · 昨天 17:21")}
  {ai("找到了，在考勤。补卡接口报错以后，没有收起转圈，也没有提示。已经开始修。")}
  <div class="row g10" style="justify-content:center"><span class="f12 t3">王芳、林某也遇到了，他们说的话和截图已经给 AI 看了 · 14:03</span></div>
  {ai_line("本单 AI · 14:03")}
  {ai("看到了。林某的截图里是「网络超时」，原来只处理了接口报错，超时这种也一起改。")}
  <div class="card row g10" style="padding:10px 14px"><span class="cc-spinner" style="flex:none"></span><span class="f13 w6 grow">正在修</span><span class="f12 t3">正在跑原有的测试</span></div>
</div>
{composer("M-128", "问这张单，或说一句要改哪里…")}
</main>'''
    right = aside(
        f'<div class="card" style="padding:12px 14px 6px"><div class="mini row"><span class="grow">3 个人都遇到了</span></div>'
        + said(LI, "昨天 17:20 · 最早提的", "补卡点了提交就一直转，也不报错", True, first=True)
        + said(WANG, "今天 11:40 · Jira", "补卡页面点提交没反应，转圈转了五分钟")
        + said(LIN, "今天 14:02 · 你", "补卡提交后一直转圈，没有提示。早上好几个人都这样。", True, lnk("分开"))
        + '</div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">为什么算同一个</div><div class="f13" style="line-height:1.6">你和李娜说的是同一个页面、同一个按钮，报错也写在同一行代码里。</div>'
        f'<div class="col g4" style="margin-top:8px;padding:8px 10px;border-radius:10px;background:var(--fill)"><span class="mono f12 t3 ell">src/attendance/patch.ts:88</span><span class="mono f12 ell">补卡失败，请稍后重试</span></div></div>',
        '<div class="card" style="padding:12px 14px"><div class="mini">修好以后</div><div class="f13 t2" style="line-height:1.6">能用了会告诉这 3 个人，每人一次。</div></div>')
    tl = ticket_list("20840").replace("考勤导出部门名乱码", TITLE).replace("浏览器验证中 · 84%", "正在修 · 3 个人遇到")
    tl = tl.replace("赵磊", "李娜").replace("#8FD8C9,#3FAE9A", LI[1]).replace("考勤部门筛选失效", "日期选择少一天").replace("复现用哪个角色？", "缺考勤的测试账号").replace("Bot 在问你", "停下了").replace("缺修复人 · 经办人没关联", "没找到代码")
    return tl + main + right


# ---------- ② 各种状态 ----------
def spin(t, s=""):
    sub = f'<span class="f12 t3">{s}</span>' if s else ""
    return (f'<div class="row g10" style="padding:10px 13px;border-radius:12px;background:var(--fill)"><span class="cc-spinner" style="flex:none"></span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6">{t}</span>{sub}</div></div>')


def bell(t, s, act=""):
    return (f'<div class="card row g10" style="padding:12px 14px;align-items:flex-start"><span class="ic-box" style="width:28px;height:28px;border-radius:9px;background:linear-gradient(160deg,#FF9A8B,#F0524C);flex:none">{I("bell",14)}</span>'
            f'<div class="col grow" style="gap:2px;min-width:0"><span class="f13 w6" style="line-height:1.5">{t}</span><span class="f12 t3" style="line-height:1.5">{s}</span></div>{act}</div>')


def orig(no, who, state, act="", c="var(--text-3)", first=False):
    return (f'<div class="row g8" style="min-height:42px;{"" if first else "border-top:1px solid var(--hair)"}"><span class="sc10 sc-j">Jira</span><span class="mono f12">{no}</span><span class="f12 t3">{who}</span>{G}<span class="f12" style="color:{c}">{state}</span>{act}</div>')


def p_states():
    mine = "补卡提交后一直转圈，没有提示。"
    s1 = (me(mine), spin("在看有没有人提过", "看完就开始修，一般十几秒"))
    s2 = (me(mine), strip("users", "blue", "李娜昨天已经提过这个问题，正在修", "你说的话和截图已经加进去，修好了告诉你", btn("不是同一个")))
    s3 = (one("check", "green", "找到了，在考勤，已经开始修", "14:03"), strip("users", "orange", "和「补卡页面点提交没反应」可能是同一个", "M-126 · 先各修各的，不点也没关系", btn("合到一起"), btn("不是")))
    s4 = (one("check", "green", "你说的这个已经合到 M-126，在这里一起修", "林某 14:10 点的 · 说的话和截图都带过去了", lnk("分开")),
          f'<div class="card row g10" style="padding:12px 14px"><span style="display:flex;color:var(--ink-blue)">{I("link",15,2.2)}</span><div class="col grow" style="gap:1px"><span class="f13 w6">M-131 已经合到 M-126</span><span class="f12 t3">打开的是旧链接，已经帮你换过来</span></div></div>')
    s5 = (one("search", "blue", "修到一半，发现和 M-126 是同一处", "补卡接口的超时处理，那边已经改好了"), one("check", "green", "你说的这个合到这里一起修，不再单独修", "15:20 · 本单 AI 合的", lnk("分开")))
    s6 = (one("check", "green", "已经单独开了一张，开始修了", "M-131 · 你说的话和截图都在这张里"), '<div class="f12 t3" style="line-height:1.6;padding:0 4px">以后不会再把这两个合到一起。M-128 那边照常修。</div>')
    s7 = (bell("你说的「补卡提交后一直转圈」修好了，能用了", "今天 18:30 · 点开看改了什么"),
          f'<div class="row g8" style="padding:0 4px"><span class="f13 t2 grow">试过了还是不行？</span>{btn("还没好")}</div>',
          '<div class="f12 t3" style="line-height:1.6;padding:0 4px">点了就单独开一张接着修，刚才改过什么会一起交给 AI。</div>')
    s8 = (bell("你说的「补卡提交后一直转圈」不修了", "李娜 14:20 取消的 · 换新的补卡页，旧的不再用"),
          f'<div class="row g8" style="padding:0 4px"><span class="f13 t2 grow">你这边还要修？</span>{btn("单独修我这个")}</div>')
    s9 = (f'<div class="card" style="padding:12px 14px"><div class="row g8"><span class="f14 w7 grow">修好了，等你看</span><span class="f12 t3">3 个人遇到</span></div>'
          f'<div style="margin-top:8px">{strip("users", "orange", "做完以后，王芳又提了一次", "「手机上也这样」。这句还没测过", btn("按这句再做一遍"))}</div></div>',
          f'<div class="row g8" style="padding:0 4px">{G}{btn("打回")}{btn("通过","pri")}</div>')
    s10 = (f'<div class="card" style="padding:10px 14px 4px"><div class="row g8" style="margin-bottom:2px"><span class="f13 w7 grow">去原单点一下「已解决」</span><span class="f12 t3">2 张原单</span></div>'
           + orig("HR-3105", "赵磊", "已点", first=True, c="var(--ink-green)") + orig("HR-3120", "王敏", "还没点", btn("我点过了"), c="var(--ink-orange)") + '</div>',
           '<div class="f12 t3" style="line-height:1.6;padding:0 4px">HR-3120 撤回了也不影响，还有别人在等，照常修。</div>')
    s11 = (me(mine), one("check", "green", "王敏看过了", "14:52"), one("clock", "blue", "在修了", "修好会通知你，你不用做什么"))
    s12 = (note("M-126 已经发到正式环境，合不过去了。这张照常修", "orange"), note("李娜刚刚已经分开了，现在是 M-131", "blue", "users"),
           f'<div class="row g8" style="padding:9px 12px;border-radius:12px;background:var(--fill)"><span class="f13 t2 grow">和 M-126 可能是同一个</span>{btn("合到一起", off=True)}</div>', '<div class="f12 t3" style="padding:0 4px">要能改这两张单的人才能合</div>')
    return board(("在看有没有人提过", "最多等一分钟，到点就先修", *s1), ("已经有人提过", "不再开第二张", *s2), ("拿不准", "各修各的，不停下来问", *s3),
                 ("自己点了合到一起", "旧链接还能打开", *s4), ("修的时候才发现", "对方改好了那一处，才合过去", *s5), ("点了「不是同一个」", "马上单独开修", *s6),
                 ("修好了告诉你", "真能用了才说，只说一次", *s7), ("不修了", "写清谁、为什么", *s8), ("做完以后又有人提", "给看结果的人看，不自己重来", *s9),
                 ("几张 Jira 原单合在一起", "每张原单各点各的", *s10), ("请别人来看的", "和平常一样，不提别人的单", *s11), ("合不了、被别人先点了", "写原因，不影响修", *s12))


(OUT / "pc-same-problem.html").write_text(page("工单 · 几个人说的是同一个问题", "chat", p_ticket()), encoding="utf-8")
(OUT / "pc-same-states.html").write_text(board_page("同一个问题 · 各种状态", p_states(), board_css(1080)), encoding="utf-8")
print("→ pc-same-problem / pc-same-states")
