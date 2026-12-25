#!/usr/bin/env python3
"""SD 同一个问题只修一遍 · 移动端一板（06 §16.22；01 §10.24）：
已经有人提过、谁遇到了、拿不准、单独开修、修好了告诉你、不修了（6 屏）。零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-same-problem.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, nav, feed, btns, me, one, sheet, board, SEC, PRI  # noqa: E402

SAY = "补卡提交后一直转圈，没有提示。"
PIC = f'<span style="width:72px;height:72px;border-radius:12px;flex:none;background:linear-gradient(150deg,color-mix(in srgb,var(--blue) 18%,var(--glass-2)),var(--glass-2));border:1px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--text-3)">{I("image",21)}</span>'
ORIG = me(SAY) + f'<div class="row g8" style="justify-content:flex-end">{PIC}</div>'
PEOPLE = {"李娜": "#F5A3C7,#D96BA0", "林某": "#FFC9A8,#F08F7A", "王芳": "#7FB2FF,#4C7DF0"}


def head(no, tag, tone):
    return f'''{nav("工单", no, f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:19px;font-weight:700">补卡提交后一直转圈</div><div class="row g6" style="margin-top:6px"><span class="tg tg-{tone}">{tag}</span></div></div>'''


def spin(t, s):
    return (f'<div class="row g10" style="padding:12px 14px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair)"><span class="cc-spinner" style="flex:none"></span>'
            f'<div class="col grow" style="gap:2px;min-width:0"><span style="font-size:14.5px;font-weight:600">{t}</span><span class="f12 t3">{s}</span></div></div>')


def box(ic, c, t, s, foot=""):
    return (f'<div class="dcard" style="margin:0;padding:14px;background:color-mix(in srgb,var(--{c}) 8%,var(--glass-2))"><div class="row g8" style="align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:2px">{I(ic,17,2.4)}</span>'
            f'<div class="col grow" style="gap:3px;min-width:0"><span style="font-size:15.5px;font-weight:700;line-height:1.45">{t}</span><span class="f13 t2" style="line-height:1.55">{s}</span></div></div>{foot}</div>')


def link_row(a, b=""):
    r = f'<span class="grow"></span><span class="f14 lnk w6">{b}</span>' if b else ""
    return f'<div class="row" style="min-height:44px;margin:4px 0 -8px"><span class="f14 lnk w6">{a}</span>{r}</div>'


JOINED = box("users", "blue", "李娜昨天已经提过，正在修", "你说的话和截图已经加进去，修好了告诉你。", link_row("不是同一个", "3 个人遇到 ›"))
d1 = phone(head("M-128", "正在修", "t") + feed(ORIG + JOINED + spin("正在修", "正在跑原有的测试"), 176, 40, False))


def said(n, when, text, pic=False, act="", first=False):
    p = '<div style="margin-top:6px">' + PIC.replace("72px", "52px") + '</div>' if pic else ""
    a = f'<span class="f14 lnk w6" style="min-height:44px;display:inline-flex;align-items:center;margin:-12px 0">{act}</span>' if act else ""
    return (f'<div class="row g10" style="padding:12px 0;align-items:flex-start;{"" if first else "border-top:1px solid var(--hair)"}"><span class="av2" style="width:36px;height:36px;font-size:13px;flex:none;background:linear-gradient(150deg,{PEOPLE[n]});color:#fff">{n[0]}</span>'
            f'<div class="col grow" style="min-width:0;gap:2px"><div class="row g6"><span style="font-size:15px;font-weight:600">{n}</span><span class="f12 t3 grow ell">{when}</span>{a}</div><span class="f14 t2" style="line-height:1.5">{text}</span>{p}</div></div>')


d2 = phone(head("M-128", "正在修", "t") + feed(ORIG + JOINED, 176, 40, False), sheet("3 个人都遇到了", '<div style="margin-top:4px">'
           + said("李娜", "昨天 17:20 · 最早提的", "补卡点了提交就一直转，也不报错", True, first=True) + said("王芳", "今天 11:40 · Jira", "补卡页面点提交没反应，转圈转了五分钟") + said("林某", "今天 14:02 · 你", SAY, True, "分开")
           + '</div><div class="f12 t3" style="padding:8px 0 4px;line-height:1.55">能用了会告诉这 3 个人，每人一次。</div>'))
d3 = phone(head("M-131", "正在修", "t") + feed(ORIG + one("check", "green", "找到了，在考勤，已经开始修")
           + box("users", "orange", "和「补卡页面点提交没反应」可能是同一个", "M-126。先各修各的，不点也没关系。", btns(("不是", SEC), ("合到一起", SEC))) + spin("正在修", "已经 3 分钟 · 修好了通知你"), 176, 40, False))
d4 = phone(head("M-131", "正在修", "t") + feed(ORIG + one("check", "green", "已经单独开了一张，开始修了", "你说的话和截图都在这张里；以后不会再合到一起")
           + spin("正在修", "刚开始 · 修好了通知你"), 176, 40, False))


def notice(t, s, foot):
    return (f'<div class="dcard" style="margin:0;padding:14px"><div class="row g10" style="align-items:flex-start"><span style="width:30px;height:30px;border-radius:9px;background:linear-gradient(160deg,#FF9A8B,#F0524C);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("bell",15)}</span>'
            f'<div class="col grow" style="gap:3px;min-width:0"><span style="font-size:15.5px;font-weight:700;line-height:1.45">{t}</span><span class="f13 t2" style="line-height:1.55">{s}</span></div></div>{foot}</div>')


NAV = nav("返回", "通知")
d5 = phone(NAV + feed(notice("你说的「补卡提交后一直转圈」修好了，能用了", "今天 18:30", btns(("还没好", SEC), ("看改了什么", PRI)))
                      + '<div class="f13 t3" style="padding:0 6px;line-height:1.6">点「还没好」会单独开一张接着修，刚才改过什么会一起交给 AI。</div>', 108, 40, False))
d6 = phone(NAV + feed(notice("你说的「补卡提交后一直转圈」不修了", "李娜 14:20 取消的。换新的补卡页，旧的不再用", btns(("单独修我这个", SEC)))
                      + '<div class="f13 t3" style="padding:0 6px;line-height:1.6">不点就到这里，不用做什么。</div>', 108, 40, False))

board("m-same-problem", "移动端 · 同一个问题只修一遍", [(d1, "已经有人提过", "不再开第二张；不对就点「不是同一个」"), (d2, "谁遇到了", "点「3 个人遇到」；自己那条能分开"), (d3, "拿不准", "各修各的，不停下来问"),
                                              (d4, "单独开修", "点了「不是同一个」马上开"), (d5, "修好了告诉你", "真能用了才说，只说一次"), (d6, "不修了", "写清谁、为什么")], 2756)
