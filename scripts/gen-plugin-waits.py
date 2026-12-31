#!/usr/bin/env python3
"""AL6a 插件慢了、断了（docs/10 §12.6、§13.6）：PC 一张（6 格）、移动端一板（3 屏）。
PC：停用以前先说哪些事项会停下 / 没有事项在等；发布停在插件那一步（停用、正忙、不确定）；修单的一步不确定。
移动端：发布停在等插件；不确定，请人看；修单的一步不确定。
用法：python3 scripts/gen-plugin-waits.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import board_page  # noqa: E402
from shell_m import status  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


CSS = '''.root{height:1240px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1.45fr 1fr 1fr;gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:18px 20px}
.dlgx{padding:18px 20px;border-radius:18px;gap:10px;display:flex;flex-direction:column}
.opt{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--stroke)}
.opt.on{border-color:var(--blue)}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def opt(on, name, sub):
    return (f'<div class="opt{" on" if on else ""}"><span class="cc-radio{" is-checked" if on else ""}"></span>'
            f'<div class="col grow" style="gap:3px;min-width:0"><span class="f13 w7">{name}</span><span class="f12 t2">{sub}</span></div></div>')


def dialog(waits):
    return f'''<div class="card dlgx"><span class="f15 w7">停用还是卸载「团队看板」？</span>
  {opt(True, "停用", "入口都收起，角色里的权限和设置留着，历史内容还能看，随时可以再启用")}
  {opt(False, "卸载", "入口都去掉，角色里它的权限一并收回；历史内容留着")}
  {waits}
  <div class="row g8"><span class="grow"></span><button class="cc-btn cc-btn-sec">取消</button><button class="cc-btn cc-btn-red">停用</button></div></div>'''


def item(no, title, at):
    return f'<div class="row g8 f12"><span class="mono t2">{no}</span><span class="grow ell">{title}</span><span class="t2">{at}</span></div>'


WAITS = f'''<div class="cc-banner cc-banner-warn col g6" style="align-items:stretch"><span class="f12 w6">有 3 个事项还要用到它，走到这一步会停下来等，启用后自动接着走</span>
  {item("M-12", "打卡按钮错位", "现在就停在「登记到看板」")}{item("M-15", "下单优惠没生效", "会停在「登记到看板」")}{item("M-18", "导出的表格少一列", "会停在「通知测试」")}</div>'''
UNSURE = "插件「团队看板」没有回答，不确定做成没有，请看一下"
DONE = "已经做成了，往下走"


def banner(title, body, buttons=""):
    return (f'<div class="cc-banner cc-banner-warn row g10">{I("alert", 16, st="flex:none;color:var(--ink-orange)")}'
            f'<div class="col grow" style="gap:2px;min-width:0"><span class="f13 w7">{title}</span><span class="f12 t2">{body}</span></div>{buttons}</div>')


def release(pill, tone, b):
    return (f'<div class="row g10"><span class="f15 w7 grow ell">第 1 轮 → 测试环境</span><span class="pill" style="height:22px;'
            f'color:var(--ink-{tone});background:color-mix(in srgb,var(--{tone}) 15%,transparent)">{pill}</span></div>{b}')


def pc():
    two = (f'<div class="row g8" style="flex:none"><button class="cc-btn cc-btn-sm cc-btn-sec">{DONE}</button>'
           f'<button class="cc-btn cc-btn-sm cc-btn-pri">{I("refresh", 13)}再做一次</button></div>')
    log = f'''<div class="card" style="padding:14px 16px"><div class="row g8"><span class="f13 w7 grow">登记到看板</span><span class="tag tg-r">没做完</span></div>
  <div class="mono f12" style="margin-top:8px;color:var(--ink-red)">{UNSURE}</div></div>
  <div class="card" style="padding:14px 16px"><span class="f13 w7">这一轮停下来了，接着怎么办？</span>
  <div class="row g8" style="margin-top:10px"><button class="cc-btn cc-btn-pri">{I("refresh", 14)}重试</button><button class="cc-btn cc-btn-sec">{DONE}</button><button class="cc-btn cc-btn-sec">我来接手</button></div>
  <div class="f11 t3" style="margin-top:8px">你看过、确定插件已经做成了再点，这一步不会再做一次</div></div>'''
    tiles = [
        tile(1, "停用以前 · 有事项要用到它", "先说有几个、会停在哪一步；看不到的只算数量", dialog(WAITS)),
        tile(2, "停用以前 · 没有事项在等", "写一句就够", dialog('<div class="f12 t3">现在没有事项在等它</div>')),
        tile(3, "发布停在这一步 · 插件停用了", "启用以后自动接着走，不用点", release("发布中", "blue", banner("停在「登记到看板」，在等插件", "在等插件「团队看板」：它停用了，重新启用后自动接着走"))),
        tile(4, "发布停在这一步 · 插件没有反应", "隔一会儿自动再试，一次比一次久", release("发布中", "blue", banner("停在「登记到看板」，在等插件", "在等插件「团队看板」：它没有反应或者正忙，过一会儿自动再试"))),
        tile(5, "发布 · 不确定做成没有", "不自动再做；人看过以后选一个", release("失败", "red", banner("「登记到看板」停下来了", UNSURE, two))),
        tile(6, "执行日志 · 修单的一步不确定", "和发布里一样的两个选择", log),
    ]
    return f'<div class="sg">{"".join(tiles)}</div>'


# ---------- 移动端 ----------
def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def top(tag, on):
    seg = "".join(f'<span{" class=\"on\"" if i == on else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(["对话", "改动", "证据", "日志", "发布"]))
    return f'''<div class="nav"><span class="bk">{I("chevr", 20, st="transform:rotate(180deg)")}工单</span><span style="text-align:center;font-weight:600;font-size:15px">M-12</span><span class="nb2 glass">{I("more", 18)}</span></div>
<div class="pad" style="padding-top:2px"><div style="font-size:17px;font-weight:700" class="ell">打卡按钮错位</div><div class="row g6" style="margin-top:5px">{tag}</div>
<div class="cc-m-seg" style="margin-top:12px">{seg}</div></div>'''


def notice(title, body):
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px;border-color:color-mix(in srgb,var(--orange) 45%,var(--stroke))"><div class="row g10" style="align-items:flex-start">'
            f'{I("clock", 18, st="flex:none;color:var(--ink-orange)")}<div class="col grow" style="gap:3px;min-width:0"><span class="f14 w7">{title}</span><span class="f13 t2" style="line-height:1.5">{body}</span></div></div></div>')


def steps(tag):
    ok = '<span class="tg tg-g">成功</span>'
    row = lambda n, d, r: f'<div class="ir" style="min-height:58px"><div class="col grow" style="gap:1px;min-width:0"><span class="f14 w6">{n}</span><span class="f12 t3 ell">{d}</span></div>{r}</div>'
    return f'<div class="grp glass">{row("合到测试分支", "没有冲突 · 3.9 秒", ok)}{row("构建并上传", "v1.8.2 · 1 分 20 秒", ok)}{row("发布到测试环境", "由发布执行器发布", tag)}</div>'


def m_release(b, dock=""):
    body = f'<div class="pad" style="position:absolute;left:0;right:0;top:214px;display:flex;flex-direction:column;gap:12px">{b}{steps("<span class=\"tg tg-n\">还没到</span>")}</div>'
    return phone(top('<span class="tg tg-b">发测试中 · 第 1 轮</span>', 4) + body, dock)


HINT = '<div class="f12 t3" style="text-align:center">你看过、确定插件已经做成了再点，这一步不会再做一次</div>'


def m_unsure():
    dock = f'''<div class="dock2 glass"><div class="row g10"><button class="cc-m-btn cc-m-btn-sec" style="flex:1">{DONE}</button><button class="cc-m-btn cc-m-btn-pri" style="flex:1">{I("refresh", 15)}再做一次</button></div>{HINT}</div>'''
    return m_release(notice("「登记到看板」停下来了", UNSURE), dock)


def m_round():
    sheet = f'''<div class="scrim"></div><div class="sheet"><div class="grab"></div>
  <div class="ttl">这一轮停下来了，接着怎么办？</div>
  <div class="cc-m-field" style="margin-top:12px;min-height:84px;padding:12px;border-radius:14px;background:var(--fill)"><span class="f14 t3">想补一句给 AI 就写在这里（可以不写）</span></div>
  <button class="bigbtn" style="margin-top:12px;background:var(--btn-pri-bg);color:#fff">{I("refresh", 16)}重试</button>
  <div class="f14 w6" style="text-align:center;padding:14px 0;color:var(--blue)">{DONE}</div>{HINT}</div>'''
    return phone(top('<span class="tg tg-r">停下来了 · 第 1 轮</span>', 3)
                 + f'<div class="pad" style="position:absolute;left:0;right:0;top:214px">{notice("登记到看板", UNSURE)}</div>', sheet)


PHONES = [
    (lambda: m_release(notice("停在「登记到看板」，在等插件", "在等插件「团队看板」：它停用了，重新启用后自动接着走")), "发布 · 在等插件", "启用以后自动接着走"),
    (m_unsure, "发布 · 不确定做成没有", "不自动再做，人看过以后选"),
    (m_round, "修单的一步不确定", "日志页点「重试」打开"),
]


def board():
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in PHONES)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 插件慢了、断了</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1440px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "pc-plugin-waits.html").write_text(board_page("插件慢了、断了 · 各种状态", pc(), CSS), encoding="utf-8")
(OUT / "m-plugin-waits.html").write_text(board(), encoding="utf-8")
print("→ pc-plugin-waits / m-plugin-waits")
