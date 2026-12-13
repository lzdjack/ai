#!/usr/bin/env python3
"""证据 · 没在页面上验过时去哪复测（2026-12-09 补图）：原来这一格写「没有浏览器复测 · 待确认 · 需要你自己打开页面确认」，
没说去哪确认，审核时修复也还没发到任何环境；「待确认」又和验证记录里的「待确认 0」对不上。这里画四种：
审核时后端或代码库的改动、能在页面上验的仓库这一轮没验（打回让 Bot 补，原因预填）、审核通过后发到测试环境等复测、复测通过。
只用测试验证不算问题，不标警告（12-09 用户指出后端改动本来就不用浏览器验证）。人工复测本来就在「发布」里做
（发测试 → 测试人打开测试环境 → 测试记录点通过 / 打回，`05` 第 5–9 步），证据页只说清楚并带过去。
外壳复用 shell_pc.py、pc.css 的 .chip2 / .tag / .tbl / .card。
用法：python3 scripts/gen-evidence-verify-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:1060px;padding:22px 28px;box-sizing:border-box}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:16px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;gap:10px;padding:12px 18px}
.ep .row>.f13{white-space:nowrap}
.cards{display:flex;gap:14px;align-items:flex-start}
.cd{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px}
.box{height:128px;border-radius:14px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:14px 18px;text-align:center}
.box.src{align-items:flex-start;justify-content:flex-start;text-align:left;background:var(--well);border:1px solid var(--hair)}
.box.next{border:1.5px dashed color-mix(in srgb,var(--blue) 50%,transparent);background:color-mix(in srgb,var(--blue) 6%,transparent);color:var(--ink-blue)}
.box.info{border:1px solid var(--hair);background:var(--well);color:var(--text)}
.box.info svg{color:var(--ink-green)}
.box.ok{border:1.5px solid color-mix(in srgb,var(--green) 55%,transparent);background:color-mix(in srgb,var(--green) 7%,transparent);color:var(--ink-green)}
.box .f12{line-height:1.5}
.box .go{margin-top:6px;height:28px;padding:0 12px;border-radius:8px;display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;color:#fff;background:var(--btn-pri-bg)}
.vr{padding:10px 14px 2px}
.vr .tbl td{padding:5px 10px;font-size:12.5px}
.vr .tbl th{padding:0 10px 6px}'''

SRC = ('<div class="cd"><div class="box src"><span class="f13 w7">百万以上的金额千分位显示错误</span>'
       '<span class="f12 t2" style="line-height:1.55">一笔 1234567 元的报销，列表里金额显示成「¥1,234567.00」，少了一个逗号。</span></div>'
       '<div class="row g6"><span class="tag tg-n">原单材料</span><span class="f12 ell grow">原单文字</span><span class="f12 lnk">打开原单</span></div></div>')

RAN = [("B002.test.ts", "修前：退出码 1；修后：退出码 0"),
       ("既有测试全部通过", "在修复后的代码上运行"),
       ("类型检查通过", "在修复后的代码上运行")]


def toolbar(extra=""):
    return (f'<div class="row g8"><span class="f13 w7">第 1 轮</span>{extra}'
            f'<span class="chip2" style="height:26px">{I("layers",13)}验证 · 复现测试</span><span class="grow"></span>'
            '<div class="cc-seg cc-seg-sm"><span class="on">全部 2</span><span>原单材料 1</span><span>修前复现 0</span><span>修后复测 0</span></div></div>')


def record(summary, last):
    rows = "".join(f'<tr><td><span class="w6 mono">{a}</span></td><td class="t2">{b}</td><td><span class="tag tg-g">通过</span></td><td class="lnk">执行日志</td></tr>'
                   for a, b in RAN)
    a, b, tag, ev = last
    rows += f'<tr><td><span class="w6">{a}</span></td><td class="t2">{b}</td><td>{tag}</td><td class="{"lnk" if ev != "—" else "t3"}">{ev}</td></tr>'
    return (f'<div class="card vr"><div class="row g8" style="margin-bottom:8px"><span class="f14 w7 grow">验证记录</span><span class="f12 t3">{summary}</span></div>'
            f'<table class="tbl"><thead><tr><th style="width:27%">计划步骤</th><th>实际执行</th><th style="width:14%">结果</th><th style="width:15%">证据</th></tr></thead><tbody>{rows}</tbody></table></div>')


def card(kind, icon, title, sub, foot, extra=""):
    return (f'<div class="cd"><div class="box {kind}">{I(icon,22)}<span class="f13 w6">{title}</span>'
            f'<span class="f12 t2">{sub}</span>{extra}</div><div class="row g6">{foot}</div></div>')


def tile(no, name, when, body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'


def p_states():
    next_foot = '<span class="tag tg-b">审核后复测</span><span class="f12 grow t2 ell">通过后发到测试环境，在「发布」里复测</span>'
    t1 = tile(1, "审核时 · 后端或代码库的改动", "测试就是验证；实际效果审核通过后在测试环境复测",
              toolbar() + '<div class="cards">' + SRC +
              card("info", "check", "用测试验证过", "复现测试修前失败、修后通过",
                   next_foot, '<span class="f12 t3" style="margin-top:2px">这个仓库不在页面上验</span>') + '</div>' +
              record("计划 4 步 · 已执行 3 步 · 通过 3 · 审核后复测 1",
                     ("在测试环境复测", "审核通过、发到测试环境后再做", '<span class="tag tg-b">审核后</span>', "—")))
    t2 = tile(2, "审核时 · 能在页面上验的仓库，这一轮没验", "想在页面上看就打回让 Bot 补，打回原因已预填",
              toolbar() + '<div class="cards">' + SRC +
              card("info", "check", "用测试验证过", "这个仓库能在页面上验，这一轮 Bot 只用了测试",
                   next_foot, '<span class="f12 lnk" style="margin-top:2px">要在页面上验：打回让 Bot 补 ›</span>') + '</div>' +
              record("计划 4 步 · 已执行 3 步 · 通过 3 · 审核后复测 1",
                     ("在测试环境复测", "审核通过、发到测试环境后再做", '<span class="tag tg-b">审核后</span>', "—")))
    t3 = tile(3, "审核通过后 · 已发到测试环境，等你复测", "打开测试环境照原单操作，再在「发布」里点通过或打回",
              toolbar() + '<div class="cards">' + SRC +
              card("next", "monitor", "已发到测试环境，等你复测", "版本 1280831 · 照原单的步骤操作一遍",
                   '<span class="tag tg-b">等你复测</span><span class="f12 grow t2 ell">15:20 已通知你</span><span class="f12 lnk">去发布 ›</span>',
                   f'<span class="go">打开测试环境 {I("ext",12)}</span>') + '</div>' +
              record("计划 4 步 · 已执行 3 步 · 通过 3 · 等复测 1",
                     ("在测试环境复测", "已发到测试环境，版本 1280831，等你复测", '<span class="tag tg-b">等复测</span>', "发布记录")))
    t4 = tile(4, "复测通过", "测试人在「发布」里点了通过；之后合回主分支、发正式",
              toolbar() + '<div class="cards">' + SRC +
              card("ok", "check", "测试环境复测通过", "林某 · 12-09 15:42 · 版本 1280831",
                   '<span class="tag tg-g">复测通过</span><span class="f12 grow t2 ell">人工复测</span><span class="f12 lnk">看发布记录 ›</span>') + '</div>' +
              record("计划 4 步 · 已执行 4 步 · 通过 4",
                     ("在测试环境复测", "显示 ¥1,234,567.00，和原单要的一致", '<span class="tag tg-g">通过</span>', "发布记录")))
    return board_page("证据 · 没在页面上验过时去哪复测", f'<div class="eb">{t1}{t2}{t3}{t4}</div>', CSS)


(OUT / "pc-evidence-verify-states.html").write_text(p_states(), encoding="utf-8")
print("ok: pc-evidence-verify-states")
