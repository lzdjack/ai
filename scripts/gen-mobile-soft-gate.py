#!/usr/bin/env python3
"""移动端 · 机器检查没过、流程设置为「只提醒，接着往下」（2026-12-11 补图）：和 PC 定稿 `PC-审核通过-检查没过` 同样两格：
① 交付卡写清哪一项没过、在哪个仓库、日志里的报错；② 点「审核通过」先勾选。
手机端原来把没过的项写成「没测 · 待人工复测」，和真实情况不符，一起改掉。
外壳复用 shell_m.py（状态栏）、m.css 的 .phone / .nav / .cc-m-seg / .sheet / .dock2。
用法：python3 scripts/gen-mobile-soft-gate.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


CSS = '''.board{width:940px;gap:48px}
.warn{margin-top:10px;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--orange) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 35%,transparent)}
.in{margin-left:26px}
.log{font-size:11.5px;line-height:1.5;color:var(--text-2);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}
.go1{min-height:44px;display:inline-flex;align-items:center;white-space:nowrap}'''

TITLE = "百万以上的金额千分位显示错误"
PASSED = ["修前复现测试失败", "修后复现测试通过", "既有测试全部通过"]
LOG = "src/money.ts(18,9): error TS2322: Type 'string' is not assignable to type 'number'."


def ok(t):
    return f'<div class="row g8 f13" style="padding:3px 0"><span class="ok2" style="background:var(--btn-ok-bg)">✓</span><span class="t2">{t}</span></div>'


def failed(foot):
    return (f'<div class="warn"><div class="row g8"><span class="ok2" style="background:var(--btn-warn-bg);color:#fff">!</span><span class="f14 w6 grow">类型检查没过</span></div>'
            f'<div class="f12 t2 in" style="margin-top:3px">仓库 expense-web</div><div class="log mono in" style="margin-top:2px">{LOG}</div>{foot}</div>')


def head():
    tabs = ["对话", "改动 2", "证据", "日志", "发布"]
    seg = '<div class="cc-m-seg" style="margin-top:12px">' + "".join(
        f'<span{" class=\"on\"" if i == 0 else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(tabs)) + "</div>"
    tag = '<span class="tg" style="color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 12%,transparent)">待我审核 · 第 1 轮</span>'
    return f'''<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}工单</span><span style="text-align:center;font-weight:600;font-size:15px">TK-20903</span><span class="nb2 glass">{I("more",18)}</span></div>
<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start"><span class="appic" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800;background:linear-gradient(150deg,#7FB2FF,#4C7DF0);color:#fff">TK</span>
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3">{TITLE}</div><div class="row g6" style="margin-top:5px">{tag}</div></div></div>
  {seg}
</div>'''


def card():
    note = ('<div class="f12 t3 in" style="margin-top:6px;line-height:1.5">这个项目的流程设置为检查没过只提醒，所以照样交给你审核</div>'
            '<div class="in"><span class="lnk f13 w6 go1">看日志 ›</span></div>')
    return f'''<div class="pad"><div class="dv" style="margin-top:12px"><span>第 1 轮 · 今天 14:10</span></div>
<div class="dcard glass">
  <div class="row g8" style="align-items:flex-start"><span class="grow" style="font-size:15px;font-weight:700;line-height:1.4">第 1 轮交付：有 1 项检查没过</span><span class="f12 t3" style="margin-top:2px">14:32</span></div>
  <div class="kv"><b>根因</b>金额超过一百万时，只按第一组三位加了逗号。</div>
  <div style="margin-top:8px">{"".join(ok(x) for x in PASSED)}</div>
  {failed(note)}
  <div class="row g6" style="margin-top:12px"><span class="tag tg-n">2 个文件</span><span class="tag tg-n">+14 −3</span><span class="tag tg-o">影响面 L1</span></div>
</div></div>'''


def dock():
    return f'''<div class="dock2 glass">
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px">{I("check",16,2.6)}审核通过 a3f9c21</button></div>
  <div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
</div>'''


def sheet():
    act = '<div class="in row g16"><span class="lnk f13 w6 go1">看日志 ›</span><span class="lnk f13 w6 go1">打回让 Bot 改 ›</span></div>'
    return f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">审核通过第 1 轮</span><span class="f13 t3">取消</span></div>
  <div class="f12 t3" style="margin-top:2px">审核对象 <span class="mono">a3f9c21</span> · 改了 2 个文件</div>
  <div class="flb">Bot 已验证 3 项</div>
  <div class="flat2" style="padding:7px 11px">{"".join(ok(x) for x in PASSED)}</div>
  <div class="flb" style="color:var(--ink-orange)">还有 1 项检查没过</div>
  {failed(act).replace('class="warn"', 'class="warn" style="margin-top:0;padding-bottom:2px"')}
  <div class="row g8 f12 t2" style="margin-top:12px;padding:0 2px"><span class="tag tg-o">重点测</span><span class="grow">通过后，复测通知里会写上这一项没过</span></div>
  <div class="row g8" style="margin-top:8px;min-height:var(--m-row-h)"><span class="cbx"></span><span class="f14 w6 grow">我知道有 1 项检查没过，仍然通过</span></div>
  <button class="bigbtn cc-m-btn-locked" style="margin-top:8px">{I("lock",15)}请先勾选上方确认框</button>
  <div class="f11 t3" style="text-align:center;margin-top:8px">通过后自动发到测试环境，通知王某复测</div>
</div>'''


def phone(*inner):
    return f'<div class="phone"><div class="scr">{status}{"".join(inner)}<div class="home"></div></div></div>'


def build():
    p1 = phone(head(), card(), dock())
    p2 = phone(head(), card(), sheet())
    labels = [("交付卡", "写清哪项没过、在哪、报了什么错"), ("点「审核通过」", "先勾选；全部通过的交付不弹")]
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{a}<em>{b}</em></div></div>' for p, (a, b) in zip((p1, p2), labels))
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 审核通过 · 检查没过</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css"><style>{CSS}</style>
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "m-soft-gate.html").write_text(build(), encoding="utf-8")
print("ok: m-soft-gate")
