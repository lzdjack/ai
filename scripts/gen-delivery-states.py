#!/usr/bin/env python3
"""交付卡补图（2026-12-09）：根因、改法、验证三段；只靠测试验证的一轮和带录屏的一轮并排。
外壳和组件复用 shell_pc.py、pages_pc.py、v3/shots.js。用法：python3 scripts/gen-delivery-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from pages_pc import CK  # noqa: E402

CSS = '''.root{padding:24px 28px;box-sizing:border-box}
.eb{display:grid;grid-template-columns:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;justify-content:center;padding:22px 24px}
.dr{display:flex;align-items:flex-start;gap:8px;margin-top:6px;font-size:13px;line-height:1.7}
.dr>b{width:44px;flex:none;color:var(--text)}.dr>.dv{flex:1 1 0;min-width:0;color:var(--text-2);white-space:normal}
.vg{display:grid;grid-template-columns:1fr 1fr;row-gap:7px;column-gap:14px;margin-top:6px}
.vg .stp{color:var(--text)}'''


def tile(no, name, when, card):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{card}</section></div>'


def card(title_at, cause, change, verify, files):
    return f'''<div class="card" style="padding:14px 18px 12px;border-radius:20px">
  <div class="row g8"><span class="f15 w7 grow">第 1 轮交付：已修复，等你确认</span><span class="f12 t3">{title_at}</span></div>
  <div class="dr" style="margin-top:8px"><b>根因</b><div class="dv">{cause}</div></div>
  <div class="dr"><b>改法</b><div class="dv">{change}</div></div>
  {verify}
  <div class="row g10 f12" style="margin-top:12px;padding-top:10px;border-top:1px solid var(--hair)">{I("git",14)}<span>{files}</span><span class="grow"></span><span class="w6">最小改动修复 v1</span><span class="w6">影响面 L0</span></div>
  <div class="row g10" style="margin-top:12px"><span class="f12 t3 grow">审核对象 <span class="mono" style="color:var(--text)">2a90f68</span></span><button class="cc-btn cc-btn-sm cc-btn-red">{I("undo",13)}打回</button><button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",14,2.6)}审核通过</button></div>
</div>'''


def p_states():
    tests_only = card(
        "Bot · gpt-6.2-sol · 09:07",
        '<span class="mono">src/format/amount.ts</span> 的 formatAmount 只在最后三位前插一个逗号，七位以上的整数中间几组没有分开，所以 1234567 显示成「¥1,234567.00」。',
        "改成从右往左每三位插一个逗号，负数和小数部分单独处理；补了一个复现测试，覆盖 1234567、12345678.9 和负数。",
        f'''<div class="dr"><b>验证</b><div class="dv col">
    <span class="f12 t3">断网沙箱 · 平台在修复前、修复后的代码上各跑一遍测试</span>
    <div class="vg"><span class="stp">{CK()}既有测试全部通过</span><span class="stp">{CK()}类型检查通过</span><span class="stp">{CK()}修前复现测试失败</span><span class="stp">{CK()}修后复现测试通过</span></div>
    <div class="row g8 f12" style="margin-top:8px;padding:7px 10px;border-radius:10px;background:var(--fill);min-width:0"><span class="t3" style="flex:none">复现测试</span><span class="mono grow ell">demo-lib/src/format/amount.test.ts</span><span class="lnk" style="flex:none">看测试代码 ›</span></div>
  </div></div>''',
        '2 个文件 <span style="color:var(--ink-green)">+12</span> <span style="color:var(--ink-red)">−1</span><span class="t3 mono" style="margin-left:8px">fix/demo-lib/M-1-9</span>',
    )
    browser = card(
        "Bot · gpt-6.2-sol · 14:52",
        "切换分组时旧请求晚返回，覆盖了新数据，审批人列表一直停在加载中。",
        "切换分组时取消上一个请求，只认最后一次请求的结果；加载失败时收起加载态。",
        f'''<div class="row g14" style="margin-top:10px;align-items:stretch">
    <div class="col g6" style="width:176px;flex:none"><div class="shot" data-s="before" data-cap="修复前 · 0:18" style="height:108px"></div><span class="f11 t3">修复前复现 · 已查阅</span></div>
    <div class="col g6" style="width:176px;flex:none"><div class="shot" data-s="after" data-cap="修复后 · 0:41" style="height:108px;box-shadow:0 0 0 2px var(--green)"></div><span class="f11 t3">修复后复测 · <span style="color:var(--ink-blue)">未查阅</span></span></div>
    <div class="col g6 grow" style="min-width:0"><span class="f11 t3 ell">测试环境 · 浏览器里替换产物复测</span>
      <div class="stp" style="color:var(--text)">{CK()}进入发起审批</div><div class="stp" style="color:var(--text)">{CK()}点击分组 1、2、3</div><div class="stp" style="color:var(--text)">{CK()}仍可选择审批人</div></div></div>''',
        '3 个文件 <span style="color:var(--ink-green)">+38</span> <span style="color:var(--ink-red)">−12</span><span class="t3 mono" style="margin-left:8px">fix/demo-web/M-2-3</span>',
    )
    t1 = tile(1, "只靠测试验证", "没有浏览器复现，不画截图框；修前修后各跑一遍的结果写在验证里", tests_only)
    t2 = tile(2, "浏览器复现 · 有录屏", "截图上写录屏时长，点开同步播放；同样多一行改法", browser)
    return board_page("交付卡 · 根因、改法与验证", f'<div class="eb">{t1}{t2}</div>', CSS)


(OUT / "pc-delivery-states.html").write_text(p_states(), encoding="utf-8")
print("ok: pc-delivery-states")
