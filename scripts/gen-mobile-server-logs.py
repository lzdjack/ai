#!/usr/bin/env python3
"""SE10 查服务器日志 · 移动端一板（06 §16.23；01 §10.25）：
工单里查了日志、看原文、不能看原文、没查成（4 屏）。零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-server-logs.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, nav, feed, me, ai, ail, sheet, board  # noqa: E402

SAY = "补卡点了提交就一直转，也不报错。下午两点左右"
META = "考勤接口 · 测试环境 · 今天 13:50～14:10"


def head():
    return f'''{nav("工单", "M-128", f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:19px;font-weight:700">补卡提交后一直转圈</div><div class="row g6" style="margin-top:6px"><span class="tg tg-t">正在修</span></div></div>'''


def box(t, s, act="", c=""):
    bg = f"background:color-mix(in srgb,var(--{c}) 8%,var(--glass-2));" if c else ""
    a = f'<span class="f14 lnk w6" style="min-height:44px;display:inline-flex;align-items:center;margin:-10px 0;flex:none">{act}</span>' if act else ""
    return (f'<div class="dcard" style="margin:0;padding:13px 14px;{bg}"><div class="row g8" style="align-items:flex-start"><span style="display:flex;color:var(--{"ink-" + c if c else "text-2"});margin-top:2px">{I("terminal",16,2.2)}</span>'
            f'<div class="col grow" style="gap:3px;min-width:0"><span style="font-size:14.5px;font-weight:600;line-height:1.45;overflow-wrap:anywhere">{t}</span><span class="f12 t3" style="line-height:1.5">{s}</span></div>{a}</div></div>')


def spin(t, s):
    return (f'<div class="row g10" style="padding:12px 14px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair)"><span class="cc-spinner" style="flex:none"></span>'
            f'<div class="col grow" style="gap:2px;min-width:0"><span style="font-size:14.5px;font-weight:600">{t}</span><span class="f12 t3">{s}</span></div></div>')


ASK = me(SAY) + ail("14:20") + ai("先看看两点前后服务器报了什么。")
WHY = ai("补卡时要等日历服务，它 5 秒没回应，接口就报错了；页面没处理，所以一直转。")
HIT = lambda act: box("在日志里搜「/attendance/patch」", META + "<br>找到 3 条", act)
d1 = phone(head() + feed(ASK + HIT("看原文") + WHY + spin("正在修", "正在改接口"), 176, 40, False))


def entry(t, first=False):
    return f'<div class="mono" style="padding:11px 0;font-size:12.5px;line-height:1.6;overflow-wrap:anywhere;{"" if first else "border-top:1px solid var(--hair)"}">{t}</div>'


ERR = '<b style="color:var(--ink-red)">ERROR</b>'
d2 = phone(head() + feed(ASK + HIT("看原文"), 176, 40, False), sheet("找到 3 条", f'<div class="f13 t3" style="line-height:1.5">{META}</div><div style="margin-top:4px">'
           + entry(f"14:01:07 {ERR} POST /attendance/patch 500", True) + entry(f"14:01:07 {ERR} 补卡失败，请稍后重试 user=138****2210<br>TimeoutException: calendar-service 5000ms<br>at PatchService.submit(PatchService.java:88)")
           + entry('14:06:32 <b style="color:var(--ink-orange)">WARN</b> POST /attendance/patch 4980ms') + '</div><div class="f12 t3" style="padding:6px 0 4px;line-height:1.55">手机号这类已经打码。只有项目管理员能看原文。</div>'))
d3 = phone(head() + feed(ASK + HIT("") + '<div class="f12 t3" style="padding:0 6px;line-height:1.55">原文只有项目管理员能看。</div>' + WHY + spin("正在修", "正在改接口"), 176, 40, False))
d4 = phone(head() + feed(ASK + box("没查成：Windows 笔记本没连上", "按代码接着修，结果里会写明没看过日志", c="orange") + ai("看不到日志，先按代码查。补卡接口报错以后，页面没有收起转圈。") + spin("正在修", "正在改页面"), 176, 40, False))


board("m-server-logs", "移动端 · 查了服务器日志", [(d1, "AI 去看了日志", "搜了什么、哪段时间、找到几条"), (d2, "看原文", "只有项目管理员点得开"), (d3, "不能看原文的人", "原因照常看得到"), (d4, "没查成", "接着修，不停下来问")], 1880)
