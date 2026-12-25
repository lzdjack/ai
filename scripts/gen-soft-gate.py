#!/usr/bin/env python3
"""机器检查没过、流程设置为「只提醒，接着往下」（2026-12-11 补图）：原来画布上能选这一项，但没过照样停下，
定稿图也只有「代码风格检查告警」一种提醒。这里画两格：交付卡写清哪一项没过、在哪个仓库、怎么看日志；
点「审核通过」弹确认框，勾选前主按钮是灰的。全部通过的交付照旧直接通过，不弹框。
外壳复用 shell_pc.py、pc.css 的 .card / .dlg / .flabel / .cbx，弹窗结构同 pages_pc.py 的 p_approve()。
用法：python3 scripts/gen-soft-gate.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:800px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;position:relative}
.hd{padding:16px 22px 12px;border-bottom:1px solid var(--hair)}
.flow{flex:1;min-height:0;display:flex;flex-direction:column;gap:12px;padding:16px 22px}
.dr{display:flex;gap:8px;margin-top:6px;font-size:13px;line-height:1.7;color:var(--text-2)}.dr>b{width:44px;flex:none;color:var(--text)}
.chk{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;margin-top:6px}
.st1{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:var(--text)}
.st1 .ck{width:16px;height:16px;font-size:10px}
.warn{margin-top:12px;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--orange) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 35%,transparent)}
.ft{display:flex;align-items:center;gap:10px;margin-top:14px;padding-top:12px;border-top:1px solid var(--hair)}
.ep .dlg{left:50%;top:50%;width:580px;transform:translate(-50%,-50%);padding:22px 24px;box-sizing:border-box}
.ep .scrim{position:absolute;inset:0}
.off{opacity:1;background:var(--fill);color:var(--text-3);box-shadow:none}'''

OK = '<span class="ck" style="background:var(--btn-ok-bg)">✓</span>'
BAD = '<span class="ck" style="background:var(--btn-warn-bg);width:16px;height:16px;font-size:10px">!</span>'
PASSED = ["修前复现测试失败", "修后复现测试通过", "既有测试全部通过"]


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def failed(links):
    return (f'<div class="row g8">{BAD}<span class="f13 w6 grow">类型检查没过</span>{links}</div>'
            '<div class="f12 t2" style="padding:4px 0 0 24px">仓库 expense-web</div>'
            '<div class="f11 t2 mono ell" style="padding:3px 0 0 24px">src/money.ts(18,9): error TS2322: Type \'string\' is not assignable to type \'number\'.</div>')


def ticket(dim=""):
    checks = "".join(f'<span class="st1">{OK}{x}</span>' for x in PASSED)
    return f'''<div class="hd"><div class="row g10"><div class="col grow" style="min-width:0;gap:3px"><span class="f16 w7 ell">报销列表：百万以上的金额千分位显示错误</span><span class="f12 t3">TK-20903 · P2 · 报销 · 修复人 林某 · 执行 Bot-01</span></div><span class="pill p-blue">待我审核 · 第 1 轮</span></div></div>
<div class="flow">
  <div class="divd">第 1 轮 · 今天 14:10 开始</div>
  <div class="card" style="padding:14px 18px;border-radius:20px">
    <div class="row g8"><span class="f15 w7 grow">第 1 轮交付：有 1 项检查没过，等你确认</span><span class="f12 t3">Bot-01 · 14:32</span></div>
    <div class="dr"><b>根因</b><span>金额超过一百万时，只按第一组三位加了逗号。</span></div>
    <div class="dr"><b>改法</b><span>改成按每三位循环加逗号，补上百万以上的测试。</span></div>
    <div class="dr"><b>验证</b><div class="grow"><span class="f12 t3">断网沙箱 · 平台在修复前、修复后的代码上各跑一遍测试</span>
      <div class="chk">{checks}</div></div></div>
    <div class="warn">{failed('<span class="f12 lnk">看日志 ›</span>')}
      <div class="f12 t3" style="padding:6px 0 0 24px">这个项目的流程设置为检查没过只提醒，所以照样交给你审核</div></div>
    <div class="ft">{I("branch",14,style="color:var(--text-3)")}<span class="f13">2 个文件 <span style="color:var(--ink-green)">+14</span> <span style="color:var(--ink-red)">−3</span></span><span class="f12 t3 mono grow ell">fix/TK-20903 · a3f9c21</span><span class="cc-pill">影响面 L1</span></div>
  </div>
</div>
<div class="row g10" style="padding:12px 22px;border-top:1px solid var(--hair)"><span class="f12 t3">审核对象 <span class="mono" style="color:var(--text)">a3f9c21</span></span><span class="grow"></span>
  <button class="cc-btn cc-btn-red">{I("undo",14)}打回并说明原因</button><button class="cc-btn cc-btn-pri" style="padding:0 20px">{I("check",15,2.6)}审核通过 a3f9c21</button></div>'''


def dialog():
    ok = "".join(f'<div class="row g8 f13">{OK}<span class="t2">{x}</span></div>' for x in PASSED)
    return f'''<div class="scrim"></div><div class="dlg">
  <div class="row g10"><span class="ic-box" style="background:linear-gradient(160deg,#5AA0FF,#1F6FFF)">{I("check",16,2.6)}</span><div class="col grow"><span class="f18 w7">审核通过第 1 轮</span><span class="f12 t3">TK-20903 · 审核对象 <span class="mono">a3f9c21</span> · 改了 2 个文件</span></div><span class="cc-close">{I("x",15,2.2)}</span></div>
  <div class="flabel" style="margin-top:18px">Bot 已验证 3 项</div>
  <div class="col g6" style="padding:10px 12px;border-radius:12px;background:var(--fill)">{ok.replace('class="ck" style="', 'class="ck" style="width:16px;height:16px;font-size:10px;')}</div>
  <div class="flabel" style="margin-top:16px;color:var(--ink-orange)">还有 1 项检查没过</div>
  <div class="warn" style="margin-top:0">{failed('<span class="f12 lnk">看日志 ›</span><span class="f12 lnk" style="margin-left:10px">打回让 Bot 改 ›</span>')}</div>
  <div class="flabel" style="margin-top:16px">通过后，这一项交给测试人</div>
  <div class="row g10" style="padding:10px 12px;border-radius:12px;border:1px solid var(--hair)">{I("bell",15,style="color:var(--text-3)")}<div class="col grow" style="min-width:0;gap:3px"><span class="f12 t3">复测通知里会写</span><span class="f13"><span class="tag tg-o" style="margin-right:6px">重点测</span>类型检查没过，审核人已知道</span></div></div>
  <div class="row g8" style="margin-top:16px"><span class="cbx"></span><span class="f14 w6 grow">我知道有 1 项检查没过，仍然通过</span><span class="f12 t3">不勾不能通过</span></div>
  <div class="row g10" style="margin-top:18px;padding-top:16px;border-top:1px solid var(--hair)"><span class="f12 t3 grow">通过后自动发到测试环境，通知王某复测</span><span class="cc-btn cc-btn-md cc-btn-sec">取消</span><span class="cc-btn cc-btn-md off">{I("check",15,2.6)}审核通过 a3f9c21</span></div>
</div>'''


def p_board():
    return board_page("机器检查没过、只提醒", '<div class="sg">' +
                      tile(1, "交付卡", "写清哪项没过、在哪、看日志；全部通过的交付不变", ticket()) +
                      tile(2, "点「审核通过」", "先勾选才能通过；全部通过的交付不弹这个框", ticket() + dialog()) +
                      '</div>', CSS)


(OUT / "pc-soft-gate.html").write_text(p_board(), encoding="utf-8")
print("ok: pc-soft-gate")
