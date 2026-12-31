#!/usr/bin/env python3
"""AL4a 前面还有几个、用量用完了（10 §12.5、§12.8）：PC 一板六种状态，移动端一板三屏。
设置里的用量和上限在 pages_pc.py `p_aiset_usage`（PC）和 gen-mobile-settings-pages.py（移动端，只看）。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-usage.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from se_parts import me, ai, board, board_css, note  # noqa: E402
import se_parts_m as M  # noqa: E402

SAY = "这周还有几张单没修好？"
MONTH = "这个月的 AI 用量用完了。找林某加一些，就能接着用。"
DAY = "你今天的 AI 用量用完了。找林某加一些，或者明天再用。"


def wait(t, side="flex-end", back=""):
    return f'<div class="row g6 f12 t3" style="justify-content:{side}">{I("clock", 12, 2.2)}<span>{t}</span>{back}</div>'


BACK = '<b class="w6" style="color:var(--ink-blue)">撤回</b>'


def bell(t, s):
    return f'''<div class="card row g10" style="padding:12px 14px;align-items:flex-start"><span style="display:flex;flex:none;color:var(--ink-orange);margin-top:2px">{I("alert", 15, 2.4)}</span><div class="col grow" style="gap:3px"><span class="f13 w7" style="line-height:1.5">{t}</span><span class="f12 t3" style="line-height:1.6">{s}</span></div></div>'''


PC = board(
    ("前面还有别人的", "位子都占着的时候才出现", me(SAY), wait("前面还有 3 个，大约 1 分钟", back=BACK)),
    ("估不出多久", "只说前面几个", me(SAY), wait("前面还有 3 个", back=BACK)),
    ("修单在排队", "同时修的到了上限，排着等", me("修一下 TK-20871"), ai("好，已经排上了，轮到就开始修。"), wait("前面还有 2 个，大约 8 分钟", "flex-start")),
    ("这个月的用完了", "写清楚找谁加", me(SAY), note(MONTH)),
    ("自己今天的用完了", "找人加，或者明天再用", me(SAY), note(DAY)),
    ("管理员收到的", "用到八成、用完了各提醒一次", bell("这个月的 AI 用量用到八成了", "用完以后 AI 会停下来。要接着用，到「设置 → 全局 AI」加上限。"),
     bell("周某今天的 AI 用量用完了", "周某今天不能再和 AI 对话，正在修的 Bug 停下来，明天自己接着修。想现在就接着用，到「设置 → 全局 AI」加上限。")),
)
(OUT / "pc-ai-usage.html").write_text(board_page("AI 同事 · 排队和用量用完", PC, board_css(900)), encoding="utf-8")
print("→ pc-ai-usage")

m_wait = lambda t: f'<div class="row g6 f12 t3" style="justify-content:flex-end">{M.I("clock", 12, 2.2)}<span>{t}</span></div>'
m_stop = lambda t: (f'<div style="padding:11px 13px;border-radius:14px;background:color-mix(in srgb,var(--orange) 11%,transparent)"><div class="row g8" style="align-items:flex-start;color:var(--ink-orange)">'
                    f'<span style="display:flex;margin-top:3px">{M.I("alert", 14, 2.4)}</span><span class="grow" style="font-size:14px;line-height:1.5">{t}</span></div></div>')
p1 = M.phone(M.HOME + M.feed(M.me(SAY) + m_wait("前面还有 3 个，大约 1 分钟")) + M.CMP)
p2 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:40") + m_stop(MONTH)) + M.CMP)
p3 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("15:02") + m_stop(DAY)) + M.CMP)
M.board("m-ai-usage", "移动端 · AI 同事 · 排队和用量用完", [
    (p1, "前面还有别人的", "估不出多久就只说前面几个"), (p2, "这个月的用完了", "写清楚找谁加"), (p3, "自己今天的用完了", "找人加，或者明天再用")])
