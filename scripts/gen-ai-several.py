#!/usr/bin/env python3
"""AL3e 好几件事一张确认卡、一次改很多处先问、打开页面（10 §3.6、§4.7）：PC 一板六种状态，移动端一板三屏。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-several.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from se_parts import btn, ck, me, ai, board, board_css  # noqa: E402
import se_parts_m as M  # noqa: E402

SAY = "M-3、M-5 换成小林，再跟 TK-207 的提单人说一声，最后把 M-9 删了"
PLAN = "先把 M-3、M-5 换成小林；给提单人发评论、删 M-9 要你点头，放在一张卡里。"
ORDER = "照这个顺序做，不想做的去掉勾；前一件没做成，后面的就停下"
MAIL = ("在 Jira 给 TK-207 发一条评论", [("内容", "已换人处理，明天给结果")], False)
WIPE = ("删除 M-9「登录页错位」", [("现在", "没人在修"), ("以后", "30 天内能在「操作记录」里恢复")], True)
MANY = ["M-11 的负责人换成 小林", "M-12 的负责人换成 小林", "M-14 的负责人换成 小林"]


def did(what):
    return f'<div class="row g6 f12" style="color:var(--ink-green);min-height:24px">{I("check", 12, 2.6)}<span class="grow">{what}</span></div>'


def item(t, fields=(), strong=False, on=True, i=0):
    kv = "".join(f'<div class="row g8 f12" style="align-items:flex-start;line-height:1.5"><span class="t3" style="width:34px;flex:none">{k}</span><span class="t2 grow">{v}</span></div>' for k, v in fields)
    tag = '<span class="tag tg-r" style="flex:none">要验证本人</span>' if strong else ""
    return (f'<div class="row g10" style="padding:9px 0;align-items:flex-start;{"border-top:1px solid var(--hair)" if i else ""}">{ck(on, top=1)}'
            f'<div class="col grow" style="gap:3px;min-width:0{"" if on else ";opacity:.5"}"><span class="row g8"><span class="f13 w6 grow" style="line-height:1.45">{t}</span>{tag}</span>{kv if on else ""}</div></div>')


def total(n):
    return (f'<div class="row g6 f12 w6" style="margin-top:8px;color:var(--ink-orange)">{I("alert", 13, 2.2)}这次一共要改 {n} 处，先给你看过再做</div>')


def card(title, items, *b, icon="alert", bg="var(--btn-danger-bg)", extra="", meta="14:32 · 24 小时内有效"):
    note = f'<div class="f12 t3" style="margin-top:4px;line-height:1.5">{ORDER}</div>'
    return (f'<div class="card" style="padding:13px 15px"><div class="row g8"><span class="ic-box" style="width:26px;height:26px;border-radius:8px;background:{bg}">{I(icon, 13)}</span>'
            f'<span class="f14 w7 grow ell">{title}</span><span class="f12 t3" style="flex:none">{meta}</span></div>{extra}{note}<div style="margin-top:4px">{"".join(items)}</div>'
            f'<div class="row g8" style="margin-top:8px"><span class="grow"></span>{"".join(b)}</div></div>')


def see(name):
    """打开了哪里：和「已执行」同一种行，后面跟「打开」"""
    return f'<div class="row g6 f12" style="color:var(--ink-green);min-height:28px">{I("eye", 12, 2.4)}<span class="grow">看：{name}</span>{btn("打开")}</div>'


OPENED = (f'<div class="row g8" style="align-self:center;height:38px;padding:0 8px 0 13px;border-radius:19px;background:var(--glass-2);border:1px solid var(--stroke);box-shadow:var(--shadow-1,0 6px 20px rgba(0,0,0,.10))">'
          f'<span style="display:flex;color:var(--ink-purple)">{I("spark", 13)}</span><span class="f13 w6">AI 打开了「事项 · 我的 Bug」</span>{btn("回到对话")}</div>')
LIST = "".join(f'<div class="row g10" style="padding:9px 12px;border-top:1px solid var(--hair)"><span class="f12 t3" style="width:38px">{n}</span><span class="f13 grow ell">{t}</span><span class="tag tg-{c}">{s}</span></div>'
               for n, t, s, c in (("M-8", "购物车点结算没反应", "修复中", "b"), ("M-12", "商品图放大后模糊", "等审核", "o"), ("M-17", "收货地址存不上", "新建", "n")))
NO, WIPE_BTN = btn("取消"), f'<button class="cc-btn cc-btn-sm cc-btn-danger-solid">验证本人后确认</button>'

PC = board(
    ("好几件事，一张卡", "能直接做的先做，要确认的合在一起", me(SAY), ai(PLAN), did("换负责人 M-3 · 已执行"), did("换负责人 M-5 · 已执行"),
     card("2 件事要你确认", [item(*MAIL), item(*WIPE, i=1)], NO, WIPE_BTN)),
    ("去掉一件", "去掉要验证的那件，就不用验证", card("2 件事要你确认", [item(*MAIL), item(*WIPE, on=False, i=1)], NO, btn("确认 1 件", "pri"))),
    ("前一件没做成", "后面的停下，说清楚哪些没做", did("换负责人 M-3 · 已执行"), did("换负责人 M-5 · 已执行"),
     f'<div class="row g6 f12" style="color:var(--ink-red);min-height:24px">{I("x", 12, 2.6)}<span class="grow">发评论 TK-207 · 没有做成</span></div>',
     f'<div class="row g8 f12" style="min-height:24px;color:var(--text-3)">{I("x", 12, 2.4)}<span class="w6">已作废</span><span class="grow">删除 M-9「登录页错位」</span><span>前一件没做成 · 没做</span></div>',
     ai("M-3、M-5 换好了。评论没发出去：Jira 说你的账号没有权限，所以 M-9 也还没删。要不要先删 M-9？")),
    ("一次要改很多处", "平时直接做的，也先问一次", me("小周的单都换给小林"),
     card("23 件事要你确认", [item(t, i=i) for i, t in enumerate(MANY)] + ['<div class="f13 w6" style="padding:9px 0 0 28px;border-top:1px solid var(--hair);color:var(--ink-blue)">看另外 20 件</div>'],
          NO, btn("确认 23 件", "pri"), icon="terminal", bg="linear-gradient(160deg,#8E9AAF,#5B6478)", extra=total(23))),
    ("说一句，打开页面", "答完自己打开，也能再点一次", me("我的 bug 有哪些，打开看看"), see("事项 · 我的 Bug"), ai("打开了只看你的 Bug 的列表，一共 3 张。")),
    ("打开以后", "上边说一句，能回到对话", OPENED, f'<div class="card" style="padding:4px 0 2px"><div class="row g8" style="padding:9px 12px"><span class="f14 w7 grow">事项</span><span class="chip2 on">我的</span><span class="chip2 on">Bug</span></div>{LIST}</div>'),
)
(OUT / "pc-ai-several.html").write_text(board_page("AI 同事 · 好几件事一张卡和打开页面", PC, board_css(1060) + ".sg{grid-template-rows:minmax(0,11fr) minmax(0,9fr);grid-auto-rows:auto}"), encoding="utf-8")
print("→ pc-ai-several")


def m_item(t, fields=(), strong=False, on=True):
    kv = "".join(f'<div class="row g8" style="font-size:13px;align-items:flex-start;line-height:1.45"><span class="t3" style="flex:none">{k}</span><span class="t2 grow">{v}</span></div>' for k, v in fields)
    tag = '<span class="f12" style="color:var(--ink-red);font-weight:600">要验证本人</span>' if strong else ""
    return (f'<div class="row g10" style="min-height:48px;border-top:1px solid var(--hair);padding:9px 0;align-items:flex-start">{M.ck(on)}<div class="col grow" style="gap:3px;min-width:0{"" if on else ";opacity:.5"}">'
            f'<span style="font-size:14.5px;font-weight:600;line-height:1.4">{t}</span>{kv if on else ""}{tag if on else ""}</div></div>')


def m_card(title, items, *b, extra=""):
    note = f'{extra}<div class="f12 t3" style="margin:6px 0 8px;line-height:1.5">{ORDER}</div>'
    return M.card(title, note + "".join(items) + M.btns(*b), ring="blue", ic="alert")


DANGER = "background:var(--btn-danger-bg);color:#fff"
M_SEE = f'<div class="row g6 f12" style="min-height:44px"><span style="display:flex;color:var(--ink-green)">{M.I("eye", 12, 2.4)}</span><span class="grow">看：事项 · 我的 Bug</span><span class="lnk" style="font-size:13px;font-weight:600;padding:0 14px">打开</span></div>'
p1 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail() + M.ai(PLAN) + m_card("2 件事要你确认", [m_item(*MAIL), m_item(*WIPE)], ("取消", M.SEC), ("用面容 ID 确认", DANGER))) + M.CMP)
p2 = M.phone(M.HOME + M.feed(M.me("小周的单都换给小林") + M.ail() + m_card("23 件事要你确认", [m_item(MANY[0]), m_item(MANY[1], on=False), m_item(MANY[2])] + ['<div class="lnk" style="font-size:13px;font-weight:600;height:44px;display:flex;align-items:center;border-top:1px solid var(--hair)">看另外 20 件</div>'],
                                                     ("取消", M.SEC), ("确认 22 件", M.PRI), extra=total(23))) + M.CMP)
p3 = M.phone(M.HOME + M.feed(M.me("我的 bug 有哪些，打开看看") + M.ail() + M_SEE + M.ai("点上面的「打开」，看只有你的 Bug 的列表，一共 3 张。")) + M.CMP)
M.board("m-ai-several", "移动端 · AI 同事 · 好几件事一张卡和打开页面", [
    (p1, "好几件事，一张卡", "每件一行，不想做的去掉勾"), (p2, "一次要改很多处", "写明一共几处，先看过再做"), (p3, "说一句，打开页面", "手机上点一下才打开")])
