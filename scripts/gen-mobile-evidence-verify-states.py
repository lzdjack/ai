#!/usr/bin/env python3
"""移动端 · 证据 · 没在页面上验过（2026-12-09 补图）：和 PC 定稿 `PC-证据-没在页面上验过` 同样四种情况。
手机证据页原来在没有浏览器复测时画橙色「没有浏览器复测 · 待确认 · 需要你自己打开页面确认」，和 PC 一起改掉。
手机的证据卡是两列、缩略图 92 高，装不下 PC 那张卡的说明和按钮：卡里只放图标、一句标题和一行小字，
要点的（打回让 Bot 补、打开测试环境）放到卡片下面一整行，按钮高 44。验证记录末尾同样加「在测试环境复测」一行。
外壳复用 shell_m.py（状态栏）、m.css 的 .phone / .nav / .cc-m-seg / .grp / .ir / .dock2。
用法：python3 scripts/gen-mobile-evidence-verify-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


CSS = '''.board{width:1880px;gap:48px}
.vc{height:92px;border-radius:10px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;padding:8px 10px;text-align:center}
.vc.v-info{border:1px solid var(--hair);background:var(--well);color:var(--text)}.vc.v-info svg{color:var(--ink-green)}
.vc.v-next{border:1.5px dashed color-mix(in srgb,var(--blue) 50%,transparent);background:color-mix(in srgb,var(--blue) 6%,transparent);color:var(--ink-blue)}
.vc.v-ok{border:1.5px solid color-mix(in srgb,var(--green) 55%,transparent);background:color-mix(in srgb,var(--green) 7%,transparent);color:var(--ink-green)}
.srcb{height:92px;border-radius:10px;box-sizing:border-box;padding:9px 10px;background:var(--well);border:1px solid var(--hair);overflow:hidden;display:flex;flex-direction:column;gap:3px}
.srcb .f11{line-height:1.45;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.ct{height:18px;font-size:11px}
.act{margin-top:10px;min-height:48px;box-sizing:border-box;padding:7px 8px 7px 14px;border-radius:14px;display:flex;align-items:center;gap:10px}
.act .go{height:36px;padding:0 14px;border-radius:11px;display:inline-flex;align-items:center;gap:5px;font-size:13px;font-weight:600;color:#fff;background:var(--btn-pri-bg);flex:none}
.ck3{width:22px;height:22px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;color:#fff;background:var(--btn-ok-bg)}
.ck3.b{background:var(--btn-pri-bg)}
.ir2{display:flex;align-items:flex-start;gap:11px;padding:11px 12px;font-size:13.5px}
.ir2+.ir2{border-top:1px solid var(--hair);margin-left:0}
.ir2 .em{font-size:12.5px;color:var(--ink-blue);flex:none;margin-top:2px}
.ir2 .em.t3{color:var(--text-3)}'''

TITLE = "百万以上的金额千分位显示错误"
BODY = "一笔 1234567 元的报销，列表里金额显示成「¥1,234567.00」，少了一个逗号。"


def nav():
    return (f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}工单</span>'
            f'<span style="text-align:center;font-weight:600;font-size:15px">M-2</span><span class="nb2 glass">{I("more",18)}</span></div>')


def tg(text, c):
    return f'<span class="tg" style="color:var(--ink-{c});background:color-mix(in srgb,var(--{c}) 12%,transparent)">{text}</span>'


def thead(tag):
    tabs = ["对话", "改动 2", "证据 1", "日志", "发布"]
    seg = '<div class="cc-m-seg" style="margin-top:12px">' + "".join(
        f'<span{" class=\"on\"" if i == 2 else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(tabs)) + "</div>"
    return f'''<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start"><span class="appic" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800;background:linear-gradient(150deg,#7FB2FF,#4C7DF0);color:#fff">M-2</span>
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3">{TITLE}</div><div class="row g6" style="margin-top:5px">{tag}</div></div></div>
  {seg}
</div>'''


def src_card():
    return (f'<div class="col g4" style="min-width:0"><div class="srcb"><span class="f12 w7 ell">{TITLE}</span><span class="f11 t2">{BODY}</span></div>'
            '<div class="row g4"><span class="tag tg-n ct">原单材料</span><span class="f11 t2 ell">原单文字</span></div></div>')


def v_card(kind, icon, title, sub, tag, label):
    return (f'<div class="col g4" style="min-width:0"><div class="vc {kind}">{I(icon,18)}<span class="f12 w6" style="max-width:100%">{title}</span>'
            f'<span class="f11 t2 ell" style="max-width:100%">{sub}</span></div>'
            f'<div class="row g4">{tag}<span class="f11 t2 ell">{label}</span></div></div>')


RAN = [("B002.test.ts", True), ("既有测试全部通过", False), ("类型检查通过", False)]


def record(note, last):
    rows = "".join(f'<div class="ir2"><span class="ck3">{I("check",12,3)}</span><span class="grow w6{" mono" if m else ""}" style="{"font-size:12.5px" if m else ""}">{t}</span><span class="em">执行日志</span></div>'
                   for t, m in RAN)
    ck, sub, em = last
    rows += (f'<div class="ir2">{ck}<div class="col grow" style="min-width:0;gap:2px"><span class="w6">在测试环境复测</span>'
             f'<span class="f12 t3">{sub}</span></div>{em}</div>')
    return f'<div class="sec2">验证记录<em>{note}</em></div><div class="grp glass" style="padding:2px 0">{rows}</div>'


def review_dock():
    return f'''<div class="dock2 glass">
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px">{I("check",16,2.6)}审核通过 1280831</button></div>
  <div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
</div>'''


def ai_dock():
    return (f'<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span>'
            f'<span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>')


def phone(tag, cards, act, rec, dock):
    inner = (f'{nav()}{thead(tag)}<div class="pad"><div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px;margin-top:12px">{cards}</div>'
             f'{act}{rec}</div>{dock}')
    return f'<div class="phone"><div class="scr">{status}{inner}<div class="home"></div></div></div>'


LATER = '<span class="tag tg-b ct">审核后复测</span>'
LATER_ROW = (f'<span class="ck3 b">{I("clock",12,2.6)}</span>', "审核通过、发到测试环境后再做", '<span class="em t3">审核后</span>')
REVIEW = tg("待我审核 · 第 1 轮", "blue")
APPROVED = tg("审核通过 · 第 1 轮", "green")


def build():
    p1 = phone(REVIEW,
               src_card() + v_card("v-info", "check", "用测试验证过", "这个仓库不在页面上验", LATER, "去「发布」复测"),
               "", record("4 步 · 通过 3 · 审核后复测 1", LATER_ROW), review_dock())
    p2 = phone(REVIEW,
               src_card() + v_card("v-info", "check", "用测试验证过", "这一轮只用了测试", LATER, "去「发布」复测"),
               f'<div class="act glass"><span class="f13 t2 grow">想在页面上看效果？</span><span class="lnk f13 w6" style="padding:0 6px">打回让 Bot 补 ›</span></div>',
               record("4 步 · 通过 3 · 审核后复测 1", LATER_ROW), review_dock())
    p3 = phone(APPROVED,
               src_card() + v_card("v-next", "monitor", "已发到测试环境", "版本 1280831", '<span class="tag tg-b ct">等你复测</span>', "15:20 已通知你"),
               f'<div class="act glass"><div class="col grow" style="min-width:0"><span class="f13 w6">照原单的步骤操作一遍</span><span class="f11 t3">结果在「发布」里点通过或打回</span></div><span class="go">打开测试环境 {I("ext",12)}</span></div>',
               record("4 步 · 通过 3 · 等复测 1",
                      (f'<span class="ck3 b">{I("clock",12,2.6)}</span>', "已发到测试环境，版本 1280831", '<span class="em">发布记录</span>')),
               ai_dock())
    p4 = phone(APPROVED,
               src_card() + v_card("v-ok", "check", "测试环境复测通过", "林某 · 12-09 15:42", '<span class="tag tg-g ct">复测通过</span>', "版本 1280831"),
               "",
               record("4 步 · 通过 4",
                      (f'<span class="ck3">{I("check",12,3)}</span>', "显示 ¥1,234,567.00，和原单要的一致", '<span class="em">发布记录</span>')),
               ai_dock())
    labels = [("审核时 · 后端或代码库的改动", "测试就是验证，不标警告"),
              ("审核时 · 能在页面上验，这一轮没验", "打回原因已预填"),
              ("审核通过后 · 等你复测", "打开测试环境，在「发布」里点结果"),
              ("复测通过", "谁、何时、哪个版本")]
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{a}<em>{b}</em></div></div>' for p, (a, b) in zip((p1, p2, p3, p4), labels))
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 证据 · 没在页面上验过</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css"><style>{CSS}</style>
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "m-evidence-verify-states.html").write_text(build(), encoding="utf-8")
print("ok: m-evidence-verify-states")
