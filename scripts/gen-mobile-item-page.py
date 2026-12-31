#!/usr/bin/env python3
"""AL5b 编辑页面 · 移动端两板（10 §8.1～8.3）：
① 同一份配置：自己搭的标签、改字段、插件的标签、说一句话改、草稿；
② 各种状态：空的和出错、没存上、只能看、插件停用、没权限、别人刚改过。
用法：python3 scripts/gen-mobile-item-page.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, nav, feed, btns, card, me, ai, ail, one, sheet, board, HOME, CMP, SEC, PRI  # noqa: E402

TABS = ["证据", "对话", "代码", "客户情况", "回访日历"]


def top(on, no="TK-20871"):
    t = "".join(f'<span class="{"on" if x == on else ""}" style="flex:none;padding:0 12px">{x}</span>' for x in TABS)
    return (nav("工单", no, f'<span class="nb2 glass">{I("more",18)}</span>')
            + f'<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:19px;font-weight:700">审批中心：点分组，界面卡住</div></div>'
              f'<div class="pad" style="padding-top:10px;overflow:hidden"><div class="cc-seg" style="width:max-content">{t}</div></div>')


def dc(title, body, note=""):
    return f'<div class="dcard" style="margin:0;padding:14px"><div class="row g8" style="margin-bottom:6px"><span class="grow" style="font-size:15.5px;font-weight:700">{title}</span><span class="f12 t3">{note}</span></div>{body}</div>'


def f(name, v, note="", ro=False, tone=""):
    r = "" if ro else I("chevr", 14, st="color:var(--text-3)")
    c = f'color:var(--ink-{tone});' if tone else ""
    n = f'<div class="f12" style="color:var(--ink-red);padding-bottom:8px;line-height:1.5">{note}</div>' if note else ""
    return f'<div style="border-top:1px solid var(--hair)"><div class="row g8" style="min-height:44px"><span class="t3 grow" style="font-size:14.5px">{name}</span><span style="font-size:14.5px;font-weight:600;{c}">{v}</span>{r}</div>{n}</div>'


def pic(c="blue"):
    return f'<span style="flex:1;height:92px;border-radius:12px;border:1px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--text-3);background:linear-gradient(150deg,color-mix(in srgb,var(--{c}) 18%,var(--glass-2)),var(--glass-2))">{I("image",24)}</span>'


SAVE = f'<div class="f12 t3" style="margin-top:4px">改了 1 项，还没保存</div>{btns(("不改了", SEC), ("保存", PRI), top=8)}'
FIELDS = dc("要填的", f("严重程度", "P0", tone="blue") + f("类型", "Bug") + f("修复人", "林某") + f("标签", "审批、大客户") + SAVE)
PICS = dc("原单带的图片", f'<div class="row g8">{pic()}{pic("orange")}</div>', "2 张")
li = lambda t, s: f'<div class="col" style="border-top:1px solid var(--hair);padding:9px 0;gap:2px"><span class="ell" style="font-size:14.5px;font-weight:600">{t}</span><span class="f12 t3">{s}</span></div>'
SAME = dc("同一个客户的单", li("审批单打印少一页", "TK-20861 · 修复中") + li("撤回后状态错乱", "TK-20790 · 已完成"), "客户 · 华东制造")
LONG = dc("大客户怎么跟", '<div style="font-size:14.5px;line-height:1.65">1. 先回客户「收到了」，当天给一个大概时间。<br>2. 改完先在客户的测试账号上走一遍。</div><div class="lnk f14 w6" style="padding-top:8px">展开全部</div>')


def body(*x, t=190):
    return feed("".join(x), t, 30, False)


def cal():
    d = "".join(f'<span style="height:40px;display:flex;align-items:center;justify-content:center;border-radius:10px;font-size:14px;{"background:var(--btn-pri-bg);color:#fff;font-weight:700" if i in (9, 17) else ""}">{i}</span>' for i in range(1, 29))
    return dc("十二月", f'<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px">{d}</div>', "客户回访") + one("clock", "blue", "12 月 9 日 · 电话回访", "王芳 · 客户说好了") + one("clock", "blue", "12 月 17 日 · 再问一次", "还没做")


def menu():
    r = lambda ic, t, c="": f'<div class="row g12" style="min-height:52px;border-top:1px solid var(--hair);font-size:16px{c}">{I(ic,18)}<span class="grow">{t}</span></div>'
    return phone(top("证据") + body(PICS), sheet("这张单", r("spark", "指着这一页问 AI") + r("edit", "说一句话改这页的样子") + r("file", "工单信息") + '<div class="f12 t3" style="padding:8px 0 4px;line-height:1.5">拖着搭要到电脑上。改了以后，电脑和手机都换。</div>'))


OK = one("check", "green", "改好了 · 第 5 版", "电脑和手机都换了", '<span class="lnk f14 w6">撤回</span>')
said = phone(HOME + feed(me("把证据放到第一个，代码改动改叫代码") + ail() + OK) + CMP)
draft = phone(HOME + feed(me("帮我把这页弄简单点") + ail() + card("页面草稿 · 简单一点", '<div class="f14 t2" style="margin-top:8px;line-height:1.7">去掉标签：执行日志、发布<br>去掉信息：历史、环境<br>对话、等你做的事照样在</div>' + btns(("不用了", SEC), ("就用这个", PRI)), "还没换上", "blue", "layers")) + CMP)
board("m-ip-page", "移动端 · 事项页照配置显示", [
    (phone(top("客户情况") + body(FIELDS, PICS, SAME)), "自己搭的标签", "和电脑同一份，顺序一样，从上往下一列"),
    (phone(top("客户情况") + body(SAME, LONG, PICS)), "往下看", "长文字先收起来；图片点开看大图"),
    (phone(top("回访日历") + body(cal())), "插件的标签", "手机上也能打开"),
    (menu(), "右上角「…」", "有权限的人才有「改这页的样子」"),
    (said, "说清楚的，直接改", "改好给「撤回」"),
    (draft, "没说清的，先看草稿", "点了才换")], 2756)

empty = dc("原单带的图片", '<div class="f14 t3" style="padding:14px 0;text-align:center">这张单没有带图片</div>')
fail = dc("同一个客户的单", f'<div class="row g8" style="min-height:44px"><span style="color:var(--ink-orange);display:flex">{I("alert",16)}</span><span class="grow f14">没查出来</span><span class="chip" style="height:44px;padding:0 16px;background:var(--fill)">重试</span></div>')
bad = dc("要填的", f("严重程度", "P0", "已经有人改成 P2，先看看再决定", tone="blue") + f("类型", "Bug") + SAVE)
ro = dc("要填的", f("严重程度", "P1", ro=True) + f("类型", "Bug", ro=True) + f("修复人", "林某", ro=True) + '<div class="f12 t3" style="padding-top:8px;line-height:1.5">你在这个项目里没有「分配工单」的权限，只能看。</div>')
off = f'<div class="dcard" style="margin:0;padding:26px 18px;text-align:center"><div style="font-size:16px;font-weight:700">这一页要在电脑上看</div><div class="f14 t3" style="margin-top:6px;line-height:1.6">「客户回访」没有做手机的样子。</div></div>'
toast = f'<div class="cc-m-toast"><span style="color:var(--ink-blue);display:flex">{I("layers",15)}</span><span class="grow">页面刚换成第 5 版，「客户情况」已经去掉</span></div>'
board("m-ip-states", "移动端 · 事项页的各种状态", [
    (phone(top("客户情况") + body(empty, fail, SAME)), "空的、出错", "一张出错，别的照常"),
    (phone(top("客户情况") + body(bad, PICS)), "没存上", "哪一项不行，写在哪一项下面"),
    (phone(top("客户情况") + body(ro, PICS)), "只能看", "没有权限的人不能改"),
    (phone(top("回访日历") + body(off)), "插件没做手机的样子", "说清楚，不留空白"),
    (phone(HOME + feed(me("把证据放到第一个") + ail() + ai("改不了：你没有「搭团队界面」的权限。可以请管理员王敏改。")) + CMP), "没权限改", "说清楚找谁"),
    (phone(top("证据") + body(toast, PICS)), "别人刚改过", "正在看的标签没了，回到第一个")], 2756)
