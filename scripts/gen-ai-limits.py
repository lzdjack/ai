#!/usr/bin/env python3
"""AL1b 发测试先确认、「AI 只能看、不能改」、改太多停下来（10 §3.5、§4.5、§6.4、§6.8）：PC 一板六种状态，移动端一板三屏。
设置里的开关和次数在 pages_pc.py `_guard_main`（PC）和 gen-mobile-settings-pages.py（移动端，只看）。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-limits.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from pages_pc import ai_done  # noqa: E402
from se_parts import btn, me, ai, board, board_css  # noqa: E402
import se_parts_m as M  # noqa: E402

GRAY = "linear-gradient(160deg,#8E9AAF,#5B6478)"
WHAT = "把 TK-20871 第 2 轮发到测试环境"
ROWS = [("工单", "点击分组后界面卡住"), ("发到", "测试环境 · 你没说哪个，用第一个"), ("复测人", "赵某 · 你没说，找提单人"),
        ("现在", "第 2 轮审核通过，还没发"), ("确认后", "开始发布，发好了通知赵某复测")]
# 改了东西的一做完就写「已执行」，绿勾、正文颜色；只看过的照旧是灰的
DID = [f"{d} · 已执行" for d in ("打回 M-31 第 1 轮", "打回 M-32 第 2 轮", "打回 M-35 第 1 轮")]
ONLY_LOOK = "管理员打开了「AI 只能看、不能改」，所以我没发。你可以打开这张单，自己点「发测试」。"


def ln(ic, c, t, size=12):
    return f'<div class="row g6 f{size}" style="color:var(--{c});line-height:1.5"><span style="display:flex;flex:none">{I(ic, size, 2.4)}</span><span>{t}</span></div>'


def did(d):
    return f'<div class="row g6 f12" style="line-height:1.5"><span style="display:flex;flex:none;color:var(--ink-green)">{I("check", 12, 2.4)}</span><span>{d}</span></div>'


def pc_card():
    kv = "".join(f'<span class="f13 t3">{k}</span><span class="f13">{v}</span>' for k, v in ROWS)
    return f'''<div class="card" style="padding:14px 16px">
  <div class="row g10"><span class="ic-box" style="width:26px;height:26px;border-radius:8px;background:{GRAY}">{I("terminal", 14)}</span><span class="f15 w7 grow" style="line-height:1.4">{WHAT}</span></div>
  <div class="f12 t3" style="margin:3px 0 0 36px">14:24 · 24 小时内有效</div>
  <div style="display:grid;grid-template-columns:52px 1fr;gap:5px 10px;margin-top:10px;line-height:1.5">{kv}</div>
  <div class="row g8" style="margin-top:12px;justify-content:flex-end">{btn("取消")}{btn("确认", "pri")}</div></div>'''


def stopped(t, act=""):
    return (f'<div class="row g8" style="padding:9px 12px;border-radius:12px;color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 11%,transparent)">'
            f'<span style="display:flex;flex:none">{I("alert", 14, 2.4)}</span><span class="f13 grow" style="line-height:1.5">{t}</span>{act}</div>')


SAY = "把 20871 发到测试"
PC = board(
    ("发测试先问一次", "写清发什么、发到哪、谁来测", me(SAY), pc_card()),
    ("点了确认", "再查一遍才发，点两下也只发一次", me(SAY), ai_done("check", "var(--ink-green)", "已确认", WHAT, "14:25 · 已执行"), ai("在发了。发好以后通知赵某来复测。")),
    ("点的时候情况变了", "卡上写的对不上了，就不做", me(SAY), ai_done("check", "var(--ink-green)", "已确认", WHAT, "14:31 · 执行失败"), ai("没发。你点确认之前，周某刚把第 2 轮打回了。等新一轮审核通过，再跟我说一声。")),
    ("只能看的时候", "管理员打开了「AI 只能看、不能改」", me(SAY), ai(ONLY_LOOK)),
    ("改太多，先停下来", "默认一次最多 20 处，管理员能改", me("这些没修好的单都打回，重新改"), '<div class="col g6">' + ln("more", "text-3", "上面还有 17 处") + "".join(did(d) for d in DID) + '</div>',
     stopped("这次已经改了 20 处，先停下来。上面这些都做完了，后面的还没做。", btn("接着做"))),
    ("修单的任务", "停在原地等，关掉开关后自己接着做", ln("check", "text-3", "看了代码改动"), ln("check", "text-3", "跑完 214 个测试，都通过"),
     stopped("管理员打开了「AI 只能看、不能改」，先停在这里。关掉以后自己接着做，不用再点。")),
)
(OUT / "pc-ai-limits.html").write_text(board_page("AI 同事 · 发测试确认和停下来", PC, board_css(900)), encoding="utf-8")
print("→ pc-ai-limits")

m_kv = "".join(f'<div class="row g8 f13" style="margin-top:7px;align-items:flex-start;line-height:1.5"><span class="t3" style="width:44px;flex:none">{k}</span><span class="grow">{v}</span></div>' for k, v in ROWS)
m_card = f'''<div class="dcard" style="margin:0;padding:14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--blue) 40%,transparent)">
  <div class="row g8" style="align-items:flex-start"><span style="width:24px;height:24px;border-radius:7px;background:{GRAY};color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{M.I("terminal", 13)}</span>
  <div class="grow" style="min-width:0"><div style="font-size:15.5px;font-weight:700;line-height:1.45">{WHAT}</div><div class="f12 t3" style="margin-top:2px">14:24 · 24 小时内有效</div></div></div>
  {m_kv}{M.btns(("取消", M.SEC), ("确认", M.PRI))}</div>'''
m_line = lambda ic, t: f'<div class="row g6 f12 t3">{M.I(ic, 12, 2.4)}<span>{t}</span></div>'
m_did = lambda t: f'<div class="row g6 f12"><span style="display:flex;color:var(--ink-green)">{M.I("check", 12, 2.4)}</span><span>{t}</span></div>'
m_stop = lambda t, act="": (f'<div style="padding:11px 13px;border-radius:14px;background:color-mix(in srgb,var(--orange) 11%,transparent)"><div class="row g8" style="align-items:flex-start;color:var(--ink-orange)">'
                            f'<span style="display:flex;margin-top:3px">{M.I("alert", 14, 2.4)}</span><span class="grow" style="font-size:14px;line-height:1.5">{t}</span></div>{act}</div>')
p1 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:24") + m_card) + M.CMP)
p2 = M.phone(M.HOME + M.feed(M.me("这些没修好的单都打回，重新改") + M.ail("14:40") + m_line("more", "上面还有 17 处") + "".join(m_did(d) for d in DID)
                             + m_stop("这次已经改了 20 处，先停下来。上面这些都做完了，后面的还没做。", M.btns(("接着做", M.SEC), top=10))) + M.CMP)
p3 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("15:02") + M.ai(ONLY_LOOK)) + M.CMP)
M.board("m-ai-limits", "移动端 · AI 同事 · 发测试确认和停下来", [
    (p1, "发测试先问一次", "写清发什么、发到哪、谁来测"), (p2, "改太多，先停下来", "做完的留着，点「接着做」才继续"), (p3, "只能看的时候", "管理员打开了「AI 只能看、不能改」")])
