#!/usr/bin/env python3
"""DP13c2 让修单的 Bot 看到图（06 §17.1 第 17 条、01 §10.5）：PC 一板四格。
① 连接卡的「看截图」关着、测试中；② 测试通过已打开、没通过写原因；③ 按单选模型弹窗里的同一个开关；
④ 新建工单的附件说明按开关变，执行过程里看了哪张。
外壳复用 shell_pc.py 的展示板和 gen-dp13c.py 的格子样式。
用法：python3 scripts/gen-dp13c2.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:920px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:14px;padding:18px 24px;position:relative}
.at{display:flex;align-items:center;gap:10px;height:44px;padding:0 10px 0 8px;border-radius:11px;background:var(--fill);min-width:0}
.at .th{width:32px;height:32px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue)}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def sw(on=False, busy=False):
    return f'<span class="cc-switch{" on" if on else ""}" style="flex:none{";opacity:.46" if busy else ""}"></span>'


def see(on, text, busy=False, color="var(--text-3)"):
    return f'<span class="row g8" style="min-width:0">{sw(on, busy)}<span class="f12 ell" style="color:{color}">{text}</span></span>'


OFF = "关着 · 打开后工单里的截图会发给这个模型服务"
ON = "已打开 · 工单里的截图会发给这个模型服务"


def conn(row, note=""):
    return f'''<div class="card" style="padding:12px 16px 8px"><div class="row g8" style="margin-bottom:4px"><span class="sec grow">连接</span><span class="row g6 f12" style="color:var(--ink-green)">{I("check",13,3)}已连通 · 今天 10:12 试过，1.2 秒</span></div>
  <div class="kv2"><span class="t2">主力模型</span><span class="f13 w6">gpt-6.2-mini</span></div>
  <div class="kv2"><span class="t2">看截图</span>{row}</div>{note}
  <div class="kv2"><span class="t2">连接方式</span><span class="row g8"><span class="f13">OpenAI 兼容</span><span class="mono f12 t2">https://ai-gateway.example.com</span></span></div></div>'''


def bad(text):
    return f'<div class="f12" style="color:var(--ink-orange);line-height:1.55;padding:2px 0 6px">{text}</div>'


def field(label, body, sub=""):
    return f'<div class="row g12" style="padding:7px 0"><span class="f13 t2" style="width:56px;flex:none">{label}</span><div class="grow" style="min-width:0">{body}</div><span class="f11 t3" style="width:150px;flex:none">{sub}</span></div>'


def at(icon, name, sub):
    return (f'<div class="at"><span class="th">{I(icon,15)}</span><div class="col grow" style="min-width:0"><span class="f12 w6 ell">{name}</span>'
            f'<span class="f11 t3 ell">{sub}</span></div><span class="cc-close" style="width:24px;height:24px">{I("x",12,2.2)}</span></div>')


def pc():
    s1 = conn(see(False, OFF)) + conn(see(False, "正在发一张带数字的小图，看它认不认得", True))
    s2 = conn(see(True, ON)) + conn(see(False, "没打开"),
        bad("没认出小图里的数字，模型答的是「I can't view images」。换一个能看图的模型再打开。"))
    inp = lambda v: f'<label class="cc-input cc-input-sm" style="width:100%"><span class="f13 mono">{v}</span></label>'
    s3 = f'''<div class="card" style="padding:12px 18px"><div class="f12 t3 w6">用什么</div>
  {field("模型", inp("qwen3-vl-plus"), "连接里的网关要有这个模型")}
  {field("看截图", see(True, ON))}</div>
<div class="card" style="padding:12px 18px"><div class="f12 t3 w6">用什么</div>
  {field("模型", inp("qwen3-coder-plus"), "连接里的网关要有这个模型")}
  {field("看截图", see(False, "没打开"))}
  {bad("没认出小图里的数字，模型没有答出内容。换一个能看图的模型再打开。")}</div>
<span class="f12 t3" style="line-height:1.6;padding:0 4px">按「模型 + 协议 + 服务地址」记一份，连接和这里共用；任何一个换了就回到关着，要重新测。</span>'''
    s4 = f'''<div class="row g14" style="align-items:flex-start">
  <div class="col g8 grow" style="min-width:0"><span class="f12 t3">开着</span>{at("image","截图-1.png","428 KB · Bot 能看到")}{at("video","录屏-1.mov","12 MB · 工单里能看到")}</div>
  <div class="col g8 grow" style="min-width:0"><span class="f12 t3">关着</span>{at("image","截图-1.png","428 KB · 工单里能看到")}{at("video","录屏-1.mov","12 MB · 工单里能看到")}</div></div>
<div class="card" style="padding:12px 16px"><div class="f12 t3 w6" style="margin-bottom:6px">执行过程</div>
  <div class="col g8 f12 t3"><span class="row g6">{I("check",12,2.6)}看了单子的改动和记录</span><span class="row g6">{I("check",12,2.6)}看了 截图-1.png</span><span class="row g6">{I("check",12,2.6)}读了电脑上的文件</span></div></div>
<div class="card" style="padding:12px 16px"><div class="f12 t3 w6" style="margin-bottom:6px">执行过程 · 模型看不了图</div><span class="row g6 f12 t3">{I("check",12,2.6)}没看成附件</span></div>'''
    return f'''<div class="sg">{tile(1,"关着、测试中","默认关；点开先发一张小图测",s1)}{tile(2,"已打开、没通过","认对数字才打开；没通过写原因",s2)}{tile(3,"按单选模型弹窗里的同一个开关","每个模型各测各的",s3)}{tile(4,"新建工单的附件说明、执行过程","附件说明跟着开关变",s4)}</div>'''


(OUT / "pc-dp13c2.html").write_text(board_page("让修单的 Bot 看到图 · 各种状态", pc(), CSS), encoding="utf-8")
print("→ pc-dp13c2")
