#!/usr/bin/env python3
"""AL4b 模型慢了、换备用、四种结果、两边同时改（10 §13.2～§13.5）：PC 两板各六种状态，移动端两板各三屏。
设置里的快的模型和备用模型在 pages_pc.py `p_aiset_models`、`p_aiset_backup_dlg`（PC）和 gen-mobile-settings-pages.py（移动端，只看）。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-trouble.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from se_parts import me, ai, board, board_css, note, btn, card, head  # noqa: E402
import se_parts_m as M  # noqa: E402

SAY = "这周还有几张单没修好？"
ANSWER = "还有 3 张：TK-20871、TK-20866 和 TK-20859。前两张在等复测，最后一张还在修。"
SLOW = "模型有点慢，还在等"
BACKUP = "这句是备用模型答的"
DOWN = "AI 现在用不了，按钮可以照常用。"
UNTESTED = "备用模型还没考过，改东西先问你"
# 四种结果：图标、颜色、哪件事、写什么
FOUR = [("check", "green", "打回 M-31 第 1 轮", "已执行"), ("x", "red", "把 M-32 交给王某", "没做成"),
        ("more", "text-3", "发到测试环境", "没有做"), ("alert", "orange", "给客户发邮件", "不确定做成没有")]
# 放到后台、还没有结果的；做完换成上面四种之一
ON = ("loader", "text-3", "同步 M-33 到看板", "还在做，好了告诉你")


def ln(ic, c, t, s="", size=12):
    col = c if c.startswith("text") else f"ink-{c}"
    return (f'<div class="row g6 f{size}" style="line-height:1.5"><span style="display:flex;flex:none;color:var(--{col})">{I(ic, size, 2.4)}</span>'
            f'<span class="{"t3" if c.startswith("text") else ""}">{t}{f" · {s}" if s else ""}</span></div>')


def small(t, ic="refresh"):
    return f'<div class="row g6 f12 t3" style="line-height:1.5">{I(ic, 12, 2.2)}<span>{t}</span></div>'


def stop_box():
    return f'<div class="gbord row g10" style="height:46px;padding:0 6px 0 16px"><span class="f13 t3 grow">说一句，或贴张截图</span><span class="cc-btn cc-btn-sm cc-btn-sec">停止</span></div>'


CARD = card(head("把 TK-20859 打回，重新改", "24 小时内有效", "refresh"),
            '<div class="f13 t2" style="line-height:1.6">说明：导出还是少一列</div>',
            f'<div class="row g8"><span class="f12 t3 grow">{UNTESTED}</span>{btn("取消")}{btn("确认", "pri")}</div>', tone="blue")
PC = board(
    ("10 秒还没有第一个字", "一直没字才出现，随时能停", me(SAY), small(SLOW, "loader"), stop_box()),
    ("主模型不行，换成备用的", "只有备用模型答的这句下面有", me(SAY), ai(ANSWER), small(BACKUP)),
    ("没有备用模型", "看代码、审核、发布都是按钮，不经过模型", me(SAY), note(DOWN)),
    ("做成没做成，只有四种", "还没有结果的写「还在做」", me("把没修好的都处理一下，再告诉客户"), '<div class="col g8">' + "".join(ln(*x) for x in [*FOUR, ON]) + "</div>",
     ai("M-32 没交出去：王某不在这个项目里，要先加进来。邮件发出去了没等到回话，请看一眼客户收到没有。")),
    ("备用模型还没考过", "它要改东西，都先出卡问人", me("20859 打回重修，导出还是少一列"), CARD),
    ("点的时候内容变了", "旧的卡不算了，按新的再出一张", ln("more", "text-3", "把 TK-20859 打回，重新改", "内容变了，没有做"),
     card(head("把 TK-20859 打回，重新改", "24 小时内有效", "refresh"), '<div class="f13 t2" style="line-height:1.6">现在是第 3 轮，刚才那张写的是第 2 轮</div>',
          f'<div class="row g8" style="justify-content:flex-end">{btn("取消")}{btn("确认", "pri")}</div>', tone="blue")),
)
(OUT / "pc-ai-trouble.html").write_text(board_page("AI 同事 · 模型慢了和四种结果", PC, board_css(900)), encoding="utf-8")
print("→ pc-ai-trouble")

# ---------- 两边同时改 ----------
SIDES = [("修好的标准", "导出的表和页面上的列一样多", "导出的表和页面一样，还要带上备注列")]


def side(k, v, mine=False):
    ring = "border-color:var(--focus-ring)" if mine else ""
    return f'<div class="col g6" style="padding:10px 12px;border-radius:12px;background:var(--fill);border:1px solid var(--hair);{ring}"><span class="f12 t3">{k}</span><span class="f13" style="line-height:1.55">{v}</span></div>'


def clash(k, now, mine):
    return (f'<div class="card" style="padding:18px 20px"><div class="f16 w7">刚刚被改过</div><div class="f13 t2" style="margin-top:4px;line-height:1.6">周某 14:25 改了同一处，你的还没存。</div>'
            f'<div class="col g8" style="margin-top:12px"><span class="f13 w6">{k}</span>{side("现在的", now)}{side("你写的", mine, True)}</div>'
            f'<div class="row g8" style="margin-top:14px;justify-content:flex-end">{btn("留着现在的")}{btn("改成我写的", "pri")}</div></div>')


FORM = '<div class="col g6"><span class="f13 w6">修好的标准</span><div class="cc-textarea" style="height:auto;min-height:0;padding:9px 12px;font-size:13.5px;line-height:1.55;border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo)">导出的表和页面一样，还要带<span style="border-right:2px solid var(--blue)"></span></div></div>'
PC2 = board(
    ("改的是同一处", "后来的不直接盖掉，看两边再选", clash(*SIDES[0])),
    ("改的不是同一处", "两个都留下，不用选", '<div class="kv2"><span class="t2">负责人</span><span class="f13">王某</span></div><div class="kv2"><span class="t2">修好的标准</span><span class="f13">导出的表和页面一样，还要带上备注列</span></div>'),
    ("你正在写，还没存", "别处变了提示一句，不动你写的", FORM, small("AI 刚刚改了这张单别的地方，你正在写的没有动", "spark")),
    ("AI 要改的，刚被人改过", "停下来，告诉你现在的样子", me("把 20871 的标题改成「导出少一列」"), ln("more", "text-3", "改 TK-20871 的标题", "没有做"), ai("没改。周某刚把标题改成了「审批导出少备注列」。还要改成「导出少一列」吗？")),
    ("两个人点同一张卡", "只算先到的", ln("check", "green", "把 TK-20871 发到测试环境", "已确认"), note("周某刚刚点过了，不用再点。", "blue", "check")),
    ("两个人点同一个按钮", "后到的看到是谁点的", note("周某刚刚点过了。这一轮已经打回，不能再打回一次。")),
)
(OUT / "pc-ai-clash.html").write_text(board_page("两边同时改", PC2, board_css(900)), encoding="utf-8")
print("→ pc-ai-clash")

m_small = lambda t, ic="refresh": f'<div class="row g6 f12 t3">{M.I(ic, 12, 2.2)}<span>{t}</span></div>'
m_note = lambda t, tone="orange", ic="alert": (f'<div style="padding:11px 13px;border-radius:14px;background:color-mix(in srgb,var(--{tone}) 11%,transparent)"><div class="row g8" style="align-items:flex-start;color:var(--ink-{tone})">'
                    f'<span style="display:flex;margin-top:3px">{M.I(ic, 14, 2.4)}</span><span class="grow" style="font-size:14px;line-height:1.5">{t}</span></div></div>')


def m_ln(ic, c, t, s):
    col = c if c.startswith("text") else f"ink-{c}"
    return f'<div class="row g6 f12"><span style="display:flex;color:var(--{col})">{M.I(ic, 12, 2.4)}</span><span class="{"t3" if c.startswith("text") else ""}">{t} · {s}</span></div>'


p1 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:24") + m_small(SLOW, "loader")) + M.CMP)
p2 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:25") + M.ai(ANSWER) + m_small(BACKUP) + M.me("把没修好的都处理一下，再告诉客户") + M.ail("14:26") + "".join(m_ln(*x) for x in [*FOUR, ON])) + M.CMP)
p3 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:40") + m_note(DOWN)) + M.CMP)
M.board("m-ai-trouble", "移动端 · AI 同事 · 模型慢了和四种结果", [
    (p1, "10 秒还没有第一个字", "随时能停"), (p2, "备用模型答的、四种结果", "每件事后面都写着是哪一种"), (p3, "没有备用模型", "按钮不经过模型，照常用")])

m_side = lambda k, v, mine=False: f'<div style="margin-top:10px;padding:11px 13px;border-radius:14px;background:var(--fill);border:1px solid var(--{"focus-ring" if mine else "hair"})"><div class="f12 t3">{k}</div><div style="font-size:14.5px;line-height:1.55;margin-top:3px">{v}</div></div>'
k, now, mine = SIDES[0]
q1 = M.phone(M.HOME + M.feed(M.me(SAY)) + M.CMP, M.sheet("刚刚被改过", f'<div class="f14 t2" style="margin-top:4px;line-height:1.55">周某 14:25 改了同一处，你的还没存。</div><div style="font-size:14.5px;font-weight:600;margin-top:14px">{k}</div>'
             + m_side("现在的", now) + m_side("你写的", mine, True) + M.btns(("留着现在的", M.SEC), ("改成我写的", M.PRI), top=16)))
q2 = M.phone(M.HOME + M.feed(m_ln("check", "green", "把 TK-20871 发到测试环境", "已确认") + m_note("周某刚刚点过了，不用再点。", "blue", "check")) + M.CMP)
q3 = M.phone(M.HOME + M.feed(M.me("把 20871 的标题改成「导出少一列」") + M.ail("14:26") + m_ln("more", "text-3", "改 TK-20871 的标题", "没有做") + M.ai("没改。周某刚把标题改成了「审批导出少备注列」。还要改成「导出少一列」吗？")) + M.CMP)
M.board("m-ai-clash", "移动端 · 两边同时改", [
    (q1, "改的是同一处", "看两边再选"), (q2, "两个人点同一张卡", "只算先到的"), (q3, "AI 要改的，刚被人改过", "停下来，告诉你现在的样子")])
