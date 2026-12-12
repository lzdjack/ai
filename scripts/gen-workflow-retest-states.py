#!/usr/bin/env python3
"""流程模板 · 发测试节点的复测设置补图（2026-12-11）：「由另一位测试复测」原来只有「高合规」模板自带，
画布上没有地方开关。这里画右栏里加的那一行开关，以及节点卡片标签怎么跟着变。
三种状态：默认（提单人复测）、打开「由另一位测试复测」、没开复测（这一行和「复测没过默认回到」一起收起）。
节点卡片和右栏的尺寸同 gen-audit-gaps.py 的流程模板页；文案同产品词条 wfe.*。
用法：python3 scripts/gen-workflow-retest-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:800px;padding:22px 28px;box-sizing:border-box}
:root{--edge:color-mix(in srgb,var(--text) 38%,transparent)}
.eb{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}
.el{display:flex;flex-direction:column;gap:2px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;line-height:1.5;color:var(--text-3);min-height:38px}
.fc{flex:1;min-height:0;border-radius:22px;border:1px solid var(--hair);overflow:hidden;display:flex;flex-direction:column;align-items:center;gap:20px;padding:22px 0;
  background:radial-gradient(color-mix(in srgb,var(--text) 15%,transparent) 1.1px,transparent 1.2px) 0 0/20px 20px,var(--well)}
.wnd{position:relative;flex:none;width:230px;height:116px;box-sizing:border-box;display:flex;flex-direction:column;justify-content:space-between;padding:11px 13px 12px;border-radius:16px;
  background:var(--glass-2);border:1px solid var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo),0 12px 26px -12px rgba(15,30,70,.3)}
.fh{position:absolute;width:10px;height:10px;border-radius:50%;background:var(--glass-2);border:2px solid var(--focus-ring);top:50%;margin-top:-5px}
.side{width:328px;flex:1;min-height:0;box-sizing:border-box;padding:16px;display:flex;flex-direction:column;gap:14px}
.well{padding:10px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)}
.dot{width:7px;height:7px;border-radius:50%;background:var(--blue);flex:none}'''


def ibox(s, r, ic):
    return (f'<span class="ic-box" style="width:{s}px;height:{s}px;border-radius:{r}px;'
            f'background:linear-gradient(155deg,#5AA0FF,#1F6FFF);flex:none">{I("git", ic, 2.2)}</span>')


def tg(cls, t):
    return f'<span class="tag {cls}" style="height:19px;font-size:10.5px;padding:0 7px;white-space:nowrap">{t}</span>'


def card(retest_tag):
    tags = tg("tg-n", "逐仓库") + (tg("tg-o", retest_tag) if retest_tag else "")
    return f'''<div class="wnd">
  <div class="row g8">{ibox(28, 8, 14)}<span class="f11 w7" style="color:var(--ink-blue)">发布</span><span class="grow"></span>
    <span class="row g4 f11 t3"><i class="dot"></i>交付</span><span class="f11 w7 t3 mono" style="margin-left:4px">#5</span></div>
  <div class="col" style="gap:2px;min-width:0"><span class="f15 w7 ell">发测试与复测</span><span class="f12 t3 ell">合入测试分支 → 发测试 → 复测</span></div>
  <div class="row g4">{tags}</div>
  <span class="fh" style="left:-6px"></span><span class="fh" style="right:-6px"></span>
</div>'''


def switch(title, sub, on):
    return f'''<div class="row g10 well">
    <div class="col grow" style="min-width:0"><span class="f13 w6">{title}</span><span class="f11 t3">{sub}</span></div>
    <span class="cc-switch{" on" if on else ""}"></span>
  </div>'''


def panel(retest, other):
    rows = switch("发测试后要复测", "复测没过会回到下面选的那一步", retest)
    if retest:
        rows += switch("由另一位测试复测", "提单人和修复人不能复测", other)
        rows += f'''<div class="cc-field">
    <div class="cc-field-hd"><span>复测没过默认回到</span><span class="cc-field-hint">打回时还能临时改选</span></div>
    <span class="cc-select cc-select-sm" style="width:100%"><span class="cc-sel-val">#2 · AI 修复</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd", 11)}</span></span>
  </div>'''
    return f'''<aside class="glass pn side">
  <div class="row g10">{ibox(38, 11, 18)}
    <div class="col grow" style="min-width:0"><span class="f16 w7 ell">#5 · 发测试与复测</span><span class="f12 t3">发布</span></div>
    <span class="cc-select cc-select-xs" style="width:92px"><i class="dot"></i><span class="cc-sel-val">交付</span><span class="cc-sel-caret">{I("chevd", 11)}</span></span>
  </div>
  {rows}
  <div class="cc-field">
    <div class="cc-field-hd"><span>卡片上的说明</span></div>
    <div class="cc-input cc-input-sm"><span class="ell">合入测试分支 → 发测试 → 复测</span></div>
  </div>
  <span class="grow"></span>
  <div class="row g8 f11 t2 well" style="padding:9px 11px;line-height:1.5;align-items:flex-start">
    {I("clock", 13, 2.2, "color:var(--text-3);flex:none;margin-top:2px")}<span>发布后从下一轮修复开始用；正在修的单继续用 v3。</span>
  </div>
</aside>'''


def tile(no, name, when, tag, retest, other):
    return (f'<div class="et"><div class="el"><div class="row g8"><span class="no">{no}</span><b>{name}</b></div><em>{when}</em></div>'
            f'<div class="fc">{card(tag)}{panel(retest, other)}</div></div>')


def p_states():
    return board_page("流程模板 · 复测由谁来做", '<div class="eb">' + "".join([
        tile(1, "默认：提单人复测", "开了复测，没要求另一位测试。卡片标签是「提单人复测」", "提单人复测", True, False),
        tile(2, "打开「由另一位测试复测」", "提单人和修复人不能复测，发测试的人可以。<br>默认测试人正好是这两位或没配时，发测试前要另选一位", "另一位测试复测", True, True),
        tile(3, "没开复测", "「由另一位测试复测」和「复测没过默认回到」一起收起，卡片上没有复测标签；再打开时还是原来的选择", "", False, False),
    ]) + '</div>', CSS)


(OUT / "pc-workflow-retest-states.html").write_text(p_states(), encoding="utf-8")
print("ok: pc-workflow-retest-states")
