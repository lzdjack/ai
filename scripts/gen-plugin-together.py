#!/usr/bin/env python3
"""AL6b 插件之间配合（docs/10 §7.4、§7.5）：PC 一张（9 格）、移动端一板（4 屏）。
PC：插件详情「和谁配合」；换一个；装上时确认；停用以前说谁在用它；升级会断开哪几条；事项页上插件放的内容；
发布在等人点确认；发布失败、没有权限重试；确认卡点了同意、插件没有回答。
移动端：事项页上插件放的内容；发布在等人点确认；发布失败、没有权限重试；确认卡点了同意、插件没有回答。
用法：python3 scripts/gen-plugin-together.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import board_page  # noqa: E402
from shell_m import status  # noqa: E402


def I(n, s=16, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' style="{st}"' if st else "") + "></i>"


CSS = '''.root{height:1920px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1.25fr 1.25fr 1fr .72fr .62fr;gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:18px 20px}
.dlgx{padding:18px 20px;border-radius:18px;gap:10px;display:flex;flex-direction:column}
.lk{display:flex;align-items:center;gap:12px;padding:11px 0;border-top:1px solid var(--stroke)}
.mp{display:grid;grid-template-columns:120px 1fr;gap:8px 14px;align-items:center}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def link(title, sub, tag="", buttons=""):
    return (f'<div class="lk"><div class="col grow" style="gap:3px;min-width:0"><span class="row g8"><span class="f13 w7 ell">{title}</span>{tag}</span>'
            f'<span class="f12 t2">{sub}</span></div>{buttons}</div>')


def placed(name, note, value, long=False):
    v = f'<span class="f13" style="line-height:1.6">{value}</span>' if long else ""
    r = "" if long else f'<span class="f13 w6">{value}</span>'
    return (f'<div class="col" style="gap:3px;padding:8px 0;border-top:1px solid var(--hair)"><div class="row g8 f13"><span class="grow t2">{name}</span>{r}</div>'
            f'{v}<span class="f11 t3">{note}</span></div>')


def btn(t, kind="sec", more=""):
    return f'<button class="cc-btn cc-btn-sm cc-btn-{kind}" {more}>{t}</button>'


def tag(t, tone):
    return f'<span class="tag tg-{tone}">{t}</span>'


def select(v):
    return f'<div class="cc-select" style="width:100%"><span class="cc-sel-val ell">{v}</span><span class="cc-sel-caret">{I("chevd", 14)}</span></div>'


def banner(title, body, tone="warn", icon="alert", ink="orange"):
    return (f'<div class="cc-banner cc-banner-{tone} row g10">{I(icon, 16, st=f"flex:none;color:var(--ink-{ink})")}'
            f'<div class="col grow" style="gap:2px;min-width:0"><span class="f13 w7">{title}</span><span class="f12 t2">{body}</span></div></div>')


def release(pill, tone, b):
    return (f'<div class="row g10"><span class="f15 w7 grow ell">第 1 轮 → 测试环境</span><span class="pill" style="height:22px;'
            f'color:var(--ink-{tone});background:color-mix(in srgb,var(--{tone}) 15%,transparent)">{pill}</span></div>{b}')


ASK = "在等李想点确认"
ASK_SUB = "「团队看板」要做「登记到看板」，确认卡在事项的右栏和铃铛里；点了才往下走"
FAIL = "「推送到测试分支」失败了"
FAIL_SUB = "测试分支上有冲突。你没有重试这一步的权限，请有权限的人来重试"


ASKED = "客户反馈想用「客户回访」做「安排回访」"
UNSURE = "李想 同意以后，插件没有回答，不确定做成没有。先去看一下再选"


def pc():
    two = btn("换一个") + btn("断开")
    together = f'''<div class="card" style="padding:16px 18px"><div class="row" style="margin-bottom:8px"><span class="f14 w7 grow">和谁配合</span><span class="f12 t3">它要做的事，由哪个插件来做</span></div>
  {link("客户反馈 · 安排回访 → 客户回访 · 安排回访", "王芳同意的 · 12-20 · 最近没有失败", "", f'<div class="row g8">{two}</div>')}
  {link("客户反馈 · 看回访结果 → 客户回访 · 回访结果", "王芳同意的 · 变了会通知它", tag("插件已停用", "n"), f'<div class="row g8">{two}</div>')}
  {link("客户反馈 · 发一条短信", "还没有配合的插件，这个按钮先用不了", tag("没配好", "o"), btn("选一个", "pri"))}</div>
  <div class="f12 t3">别的插件在用它：客户看板 · 看反馈条数</div>'''
    change = f'''<div class="card dlgx"><span class="f15 w7">「安排回访」由谁来做？</span>
  <div class="mp f13"><span class="t2">由谁来做</span>{select("客户回访 · 安排回访")}<span class="t2">用在哪</span>{select("所有项目")}</div>
  <span class="f13 w7" style="margin-top:4px">内容怎么对应</span>
  <div class="mp f13"><span>客户 *</span>{select("哪个客户")}<span>原因 *</span>{select("为什么要回访")}<span>什么时候</span>{select("不填")}</div>
  <div class="row g8"><span class="f12 t3 grow">点按钮的人没有权限时，照样做不了</span>{btn("取消")}{btn("同意", "pri")}</div></div>'''
    install = f'''<div class="card dlgx"><span class="f15 w7">「客户反馈」装好了，它要和别的插件配合</span><span class="f12 t2">同意以后直接用，不再问；以后能在插件详情页改</span>
  {link("安排回访 → 客户回访 · 安排回访", "客户 ← 哪个客户；原因 ← 为什么要回访", tag("AI 建议", "b"), f'<span class="cc-checkbox is-checked">{I("check", 11)}</span>')}
  {link("看回访结果 → 客户回访 · 回访结果", "它能看到事项上的这项内容，变了会通知它", tag("AI 建议", "b"), f'<span class="cc-checkbox is-checked">{I("check", 11)}</span>')}
  {link("发一条短信", "没有插件能做；不影响别的功能", tag("没配好", "o"))}
  <div class="row g8"><span class="grow"></span>{btn("以后再说")}{btn("同意选中的 2 条", "pri")}</div></div>'''
    off = f'''<div class="card dlgx"><span class="f15 w7">停用「客户回访」？</span>
  <div class="f12 t3">现在没有事项在等它</div>
  <div class="cc-banner cc-banner-warn col g6" style="align-items:stretch"><span class="f12 w6">有 2 件事在用它，停用以后这几个按钮会变灰</span>
  <div class="row g8 f12"><span class="grow ell">客户反馈</span><span class="t2">安排回访</span></div><div class="row g8 f12"><span class="grow ell">客户看板</span><span class="t2">看回访结果</span></div></div>
  <div class="row g8"><span class="grow"></span>{btn("取消")}{btn("停用", "red")}</div></div>'''
    up = f'''<div class="card dlgx"><div class="row g8"><span class="f15 w7">「客户回访」的新版本</span>{tag("1.2.0 → 2.0.0", "n")}</div>
  <div class="cc-banner cc-banner-warn col g6" style="align-items:stretch"><span class="f12 w6">这次会断开 1 条配合</span>
  <span class="f12">客户反馈 → 安排回访：新版本多了必填的「电话」</span></div>
  <span class="f12 t2">同意以后这条要重新选；不同意就继续用 1.2.0</span>
  <div class="row g8"><span class="grow"></span>{btn("先不升级")}{btn("同意并升级", "pri")}</div></div>'''
    data = f'''<div class="card" style="width:300px;padding:12px 14px;align-self:center"><span class="f12 w6 t3">插件放在这里的内容</span>
  {placed("AI 花费（元）", "Token 费用检测 · 14:20", "3.2")}
  {placed("返工原因", "Token 费用检测 · 李想 · 14:32", "改错了接口，退回上一版", True)}
  {placed("回访结果", "客户回访 · 插件已停用，不再更新", "已回访，满意", True)}</div>'''
    unsure = f'''<div class="row g10" style="align-items:flex-start;width:420px;padding:10px;border-radius:14px;background:var(--glass-2);border:1px solid color-mix(in srgb,var(--orange) 45%,transparent)">
  <span style="width:28px;height:28px;border-radius:9px;flex:none;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(160deg,#5b8cff,#6a3df0)">{I("layers", 15)}</span>
  <div class="col grow" style="min-width:0"><div class="row g6"><span class="f12 w7 grow ell">{ASKED}</span><span class="f11 t3">2 分钟前</span></div>
  <div class="row g8" style="margin-top:4px"><span class="f11 t2 grow" style="min-width:0">{UNSURE}</span><button class="cc-btn cc-btn-xs cc-btn-sec">已经做成了</button><button class="cc-btn cc-btn-xs cc-btn-pri">再做一次</button></div></div></div>'''
    tiles = [
        tile(1, "插件详情 · 和谁配合", "一行一条；没配好的先用不了", together),
        tile(2, "换一个", "选由谁来做，内容怎么对应；不同项目可以选不同的", change),
        tile(3, "装上以后", "AI 先配好，管理员看一次", install),
        tile(4, "停用以前", "谁在用它、哪几件事会停", off),
        tile(5, "升级以前", "先说会断开哪一条、为什么", up),
        tile(6, "事项页右栏 · 插件放的内容", "谁放的、什么时候改的；没有内容就没有这一块", data),
        tile(7, "发布 · 在等人点确认", "写清楚在等谁、点什么", release("等确认", "orange", banner(ASK, ASK_SUB, icon="clock"))),
        tile(8, "发布失败 · 没有权限的人", "不放「重试」，说请谁来", release("失败", "red", banner(FAIL, FAIL_SUB))),
        tile(9, "铃铛 · 点了同意，插件没有回答", "停在「不确定」，再点同意不会再做；看过以后才选", unsure),
    ]
    return f'<div class="sg">{"".join(tiles)}</div>'


# ---------- 移动端 ----------
def phone(inner):
    return f'<div class="phone"><div class="scr">{status}{inner}<div class="home"></div></div></div>'


def top(tg, on):
    seg = "".join(f'<span{" class=\"on\"" if i == on else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(["对话", "改动", "证据", "日志", "发布"]))
    return f'''<div class="nav"><span class="bk">{I("chevr", 20, st="transform:rotate(180deg)")}工单</span><span style="text-align:center;font-weight:600;font-size:15px">M-12</span><span class="nb2 glass">{I("more", 18)}</span></div>
<div class="pad" style="padding-top:2px"><div style="font-size:17px;font-weight:700" class="ell">打卡按钮错位</div><div class="row g6" style="margin-top:5px">{tg}</div>
<div class="cc-m-seg" style="margin-top:12px">{seg}</div></div>'''


def notice(title, body, icon="clock"):
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px;border-color:color-mix(in srgb,var(--orange) 45%,var(--stroke))"><div class="row g10" style="align-items:flex-start">'
            f'{I(icon, 18, st="flex:none;color:var(--ink-orange)")}<div class="col grow" style="gap:3px;min-width:0"><span class="f14 w7">{title}</span><span class="f13 t2" style="line-height:1.5">{body}</span></div></div></div>')


def rows(*xs):
    return '<div class="grp glass">' + "".join(
        f'<div class="ir" style="min-height:60px;padding-top:10px;padding-bottom:10px"><div class="col grow" style="gap:2px;min-width:0"><span class="f14 w6">{n}</span><span class="f12 t3">{d}</span></div>{r}</div>' for n, d, r in xs) + "</div>"


def body(b):
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:214px;display:flex;flex-direction:column;gap:12px">{b}</div>'


OK = '<span class="tg tg-g">成功</span>'


def m_data():
    nav = f'<div class="nav"><span class="bk">{I("chevr", 20, st="transform:rotate(180deg)")}对话</span><span style="text-align:center;font-weight:600;font-size:15px">工单信息</span><span aria-hidden="true"></span></div>'

    def group(t, rows):
        return f'<div class="f13 t3" style="margin:16px 4px 7px">{t}</div><div class="dcard" style="margin:0;padding:0 14px;border-radius:18px">{rows}</div>'

    def pair(a, b):
        return f'<div class="row g10" style="min-height:44px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">{a}</span><span style="font-size:15px;color:var(--text-2)">{b}</span></div>'

    def put(name, note, value, long=False):
        r = "" if long else f'<span class="w6" style="font-size:15px">{value}</span>'
        v = f'<span style="font-size:15px;color:var(--text-2);line-height:1.45">{value}</span>' if long else ""
        return f'<div class="col" style="gap:3px;padding:10px 0;border-top:1px solid var(--hair)"><div class="row g8"><span class="grow" style="font-size:15px">{name}</span>{r}</div>{v}<span class="f12 t3">{note}</span></div>'

    return phone(nav + f'''<div class="pad"><div style="font-size:19px;font-weight:700;line-height:1.35;margin-top:4px">手机上打卡页错位</div><div class="f13 t3" style="margin-top:3px">M-12 · P2 · 考勤</div>
{group("谁来处理", pair("修复人", "李想") + pair("测试人", "王芳"))}
{group("插件放在这里的内容", put("AI 花费（元）", "Token 费用检测 · 14:20", "3.2") + put("返工原因", "Token 费用检测 · 李想 · 14:32", "改错了接口，退回上一版", True) + put("回访结果", "客户回访 · 插件已停用，不再更新", "已回访，满意", True))}
{group("来源", pair("提单人", "李想") + pair("建单时间", "今天 13:58"))}</div>''')


def m_wait():
    return phone(top('<span class="tg tg-b">发测试中 · 第 1 轮</span>', 4) + body(notice(ASK, ASK_SUB) + rows(
        ("合到测试分支", "没有冲突 · 3.9 秒", OK), ("登记到看板", "团队看板", '<span class="tg tg-o">等确认</span>'), ("发布到测试环境", "由发布执行器发布", '<span class="tg tg-n">还没到</span>'))))


def m_fail():
    return phone(top('<span class="tg tg-r">发测试失败 · 第 1 轮</span>', 4) + body(notice(FAIL, FAIL_SUB, "alert") + rows(
        ("合到测试分支", "没有冲突 · 3.9 秒", OK), ("推送到测试分支", "测试分支上有冲突", '<span class="tg tg-r">失败</span>'), ("发布到测试环境", "由发布执行器发布", '<span class="tg tg-n">还没到</span>'))))


def m_unsure():
    b = lambda t, st: f'<span class="f14 w7" style="flex:1;height:44px;border-radius:14px;display:flex;align-items:center;justify-content:center;{st}">{t}</span>'
    return phone(f'''<div class="pad" style="padding-top:14px"><div style="font-size:20px;font-weight:700">通知</div>
<div class="row g10" style="align-items:flex-start;margin-top:18px"><span style="width:32px;height:32px;border-radius:10px;flex:none;display:flex;align-items:center;justify-content:center;color:#fff;background:linear-gradient(160deg,#5b8cff,#6a3df0)">{I("layers", 17)}</span>
<div class="col grow" style="min-width:0"><div class="row g6"><span class="f14 w7 grow ell">{ASKED}</span><span class="f12 t3">2 分钟</span></div>
<span class="f13 t2" style="margin-top:2px;line-height:1.45">客户：张工<br>日期：2027-01-13</span>
<span class="f13" style="margin-top:6px;line-height:1.45;color:var(--ink-orange)">{UNSURE}</span>
<div class="row g8" style="margin-top:10px">{b("已经做成了", "background:var(--fill)")}{b("再做一次", "background:var(--btn-pri-bg);color:#fff")}</div></div></div></div>''')


PHONES = [(m_data, "工单信息 · 插件放的内容", "谁放的、什么时候改的"), (m_wait, "发布 · 在等人点确认", "写清楚在等谁、点什么"), (m_fail, "发布失败 · 没有权限的人", "不放「重试」"), (m_unsure, "点了同意，插件没有回答", "看过以后才选")]


def board():
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in PHONES)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 插件之间配合</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1880px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "pc-plugin-together.html").write_text(board_page("插件之间配合 · 各种状态", pc(), CSS), encoding="utf-8")
(OUT / "m-plugin-together.html").write_text(board(), encoding="utf-8")
print("→ pc-plugin-together / m-plugin-together")
