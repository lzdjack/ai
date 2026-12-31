#!/usr/bin/env python3
"""AL3b 「撤回」按钮和「一起撤回」（10 §4.6、§6.8）：PC 一板六种状态，移动端一板三屏。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-undo.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from se_parts import btn, ck, me, ai, board, board_css  # noqa: E402
import se_parts_m as M  # noqa: E402

SAY = "M-8 严重程度改成高，负责人换成小林"
DID = [("改严重程度", "M-8 的严重程度改成了 高"), ("换负责人", "M-8 的负责人换成了 小林"), ("记住一条", "周报只写已经上线的")]
KEPT = ("换项目", "M-5 换到了「移动端」 · 后来又改过，没有撤回")
GONE = [("发测试", "M-3 发到了测试环境 · 已经发出去了；要退回去，重新发上一个版本"), ("审核通过", "M-2 审核通过了 · 打开这张单，从现在这一步接着处理")]


def line(what, right="", off=False):
    """对话里「已执行」那一行，后面跟「撤回」"""
    st = "color:var(--text-3)" if off else "color:var(--ink-green)"
    return f'<div class="row g6 f12" style="{st};min-height:28px">{I("check", 12, 2.6)}<span class="grow">{what}</span>{right}</div>'


def row(t, s, left="", i=0):
    return (f'<div class="row g10" style="padding:8px 0;{"border-top:1px solid var(--hair)" if i else ""}">{left}<div class="col grow" style="gap:1px;min-width:0">'
            f'<span class="f13 w6">{t}</span><span class="f12 t3">{s}</span></div></div>')


def group(name, rows):
    return f'<div class="f12 w6 t3" style="margin-top:10px">{name}</div>' + "".join(rows)


def dlg(title, sub, body, *b):
    return (f'<div class="card" style="padding:14px 18px"><div class="f15 w7">{title}</div><div class="f12 t3" style="margin-top:2px">{sub}</div>{body}'
            f'<div class="row g8" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hair)"><span class="grow"></span>{"".join(b)}</div></div>')


def key(name, sub, last="作废"):
    return (f'<div class="card" style="padding:12px 14px"><div class="row g10"><span style="display:flex;color:var(--text-2)">{I("lock", 16, 2.2)}</span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="f13 w7">{name}</span><span class="f12 t3">{sub}</span></div>{btn("做过的事")}{btn(last)}</div></div>')


can = lambda: group("能撤回的", [row(t, s, ck(), i) for i, (t, s) in enumerate(DID)])
kept = lambda: group("后来又改过的", [row(*KEPT)])
gone = lambda: group("撤不回的", [row(t, s, i=i) for i, (t, s) in enumerate(GONE)])
UNDO = btn("撤回")

PC = board(
    ("做完就能撤回", "能撤回的，后面跟一个「撤回」", me(SAY), line("改严重程度 M-8 · 已执行", UNDO), line("换负责人 M-8 · 已执行", UNDO),
     ai("M-8 严重程度从「中」改成「高」，负责人从小周换成小林。")),
    ("撤回以后", "写「已撤回」；直接说「撤回」也一样", me(SAY), line("改严重程度 M-8 · 已撤回", off=True), line("换负责人 M-8 · 已执行", UNDO),
     ai("M-8 严重程度从「中」改成「高」，负责人从小周换成小林。")),
    ("后来又改过的", "不动它，写明没有撤回", me(SAY), line("改严重程度 M-8 · 后来又改过，没有撤回", off=True), line("换负责人 M-8 · 已执行", UNDO)),
    ("一起撤回：先看清单", "对话右上角「做过的事」", dlg("这次对话做的", "一共 6 件，选中的一起撤回", can() + kept() + gone(), btn("关闭"), btn("撤回这 3 件", "pri"))),
    ("撤完以后", "每一件怎么样了都写清楚", dlg("这次对话做的", "撤回了 2 件，1 件没撤回",
     group("已撤回", [row(*DID[0]), row(*DID[1], i=1)]) + group("没撤回", [row(DID[2][0], "周报只写已经上线的 · 后来又改过，没有撤回")]) + gone(), btn("关闭"))),
    ("一把钥匙做的", "设置 → 我的账号 → 登录钥匙", key("值班脚本", "能做所有事 · 2 分钟前用过"), key("旧电脑上的命令行", "已作废，做过的事还能看、还能撤", "移除")),
)
(OUT / "pc-ai-undo.html").write_text(board_page("AI 同事 · 撤回和一起撤回", PC, board_css(1100) + ".sg{grid-template-rows:minmax(0,4fr) minmax(0,9fr);grid-auto-rows:auto}"), encoding="utf-8")
print("→ pc-ai-undo")


def m_line(what, undo=True, off=False):
    st = "var(--text-3)" if off else "var(--ink-green)"
    right = '<span class="chip" style="height:44px;padding:0 16px;font-size:14px">撤回</span>' if undo else ""
    return f'<div class="row g8 f13" style="color:{st};min-height:44px">{M.I("check", 14, 2.6)}<span class="grow">{what}</span>{right}</div>'


def m_row(t, s, left=""):
    return (f'<div class="row g10" style="min-height:48px;border-top:1px solid var(--hair);padding:6px 0">{left}<div class="col grow" style="gap:1px;min-width:0">'
            f'<span style="font-size:14.5px;font-weight:600">{t}</span><span class="f12 t3">{s}</span></div></div>')


m_group = lambda name, rows: f'<div class="f12 t3" style="margin:12px 0 4px;font-weight:600">{name}</div>' + "".join(rows)
HOME = M.HOME.replace('<span class="nb2 glass">', f'<span class="nb2 glass" style="margin-right:10px">{M.I("history", 17)}</span><span class="nb2 glass">', 1)
CHAT = M.me(SAY) + M.ail("14:32")
p1 = M.phone(HOME + M.feed(CHAT + m_line("改严重程度 M-8 · 已撤回", False, True) + m_line("换负责人 M-8 · 已执行") + M.ai("M-8 严重程度从「中」改成「高」，负责人从小周换成小林。")) + M.CMP)
p2 = M.phone(HOME + M.feed(CHAT) + M.CMP + M.sheet("这次对话做的", m_group("能撤回的", [m_row(t, s, M.ck()) for t, s in DID]) + m_group("后来又改过的", [m_row(*KEPT)])
             + m_group("撤不回的", [m_row(*GONE[0])]) + M.btns(("撤回这 3 件", M.PRI))))
p3 = M.phone(HOME + M.feed(CHAT) + M.CMP + M.sheet("这次对话做的", m_group("已撤回", [m_row(*DID[0]), m_row(*DID[1])]) + m_group("没撤回", [m_row(DID[2][0], "周报只写已经上线的 · 后来又改过，没有撤回")])
             + m_group("撤不回的", [m_row(*GONE[0])]) + M.btns(("关闭", ""))))
M.board("m-ai-undo", "移动端 · AI 同事 · 撤回和一起撤回", [
    (p1, "做完就能撤回", "撤了的写「已撤回」"), (p2, "一起撤回：先看清单", "右上角第一个图标点开"), (p3, "撤完以后", "每一件怎么样了都写清楚")])
