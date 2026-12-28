#!/usr/bin/env python3
"""AL3c 「差一步，你来填」的卡和点开的表单（10 §6.6）：PC 一板六种状态，移动端一板三屏。
外壳复用 shell_pc.py，零件在 se_parts.py、se_parts_m.py。
用法：python3 scripts/gen-ai-forms.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from se_parts import btn, field, me, ai, board, board_css  # noqa: E402
import se_parts_m as M  # noqa: E402

ACCOUNT = [("项目", "商城"), ("环境", "测试环境"), ("角色", "买家"), ("登录方式", "账号密码"), ("账号", "buyer02"), ("数据权限", "只能看")]
ADD = "给「商城」加一个测试账号"
SAY = "给商城测试环境加个买家账号 buyer02"
READY = "表单准备好了，点开填上密码就能保存。"


def tag(t, c):
    return f'<span class="f11 w6" style="flex:none;padding:2px 8px;border-radius:7px;color:var(--ink-{c});background:color-mix(in srgb,var(--{c}) 14%,transparent)">{t}</span>'


def form_card(title, rows, left="", done=False):
    """和结果卡同一套样子：头上一把锁，中间是 AI 填好的，下面是还差什么"""
    body = "".join(
        f'<div class="row g8 f13" style="min-height:34px;{"border-top:1px solid var(--hair)" if i else ""}"><span class="t3">{k}</span><span class="grow"></span><span>{v}</span></div>'
        for i, (k, v) in enumerate(rows))
    rows_html = f'<div style="margin-top:10px;padding:1px 12px;border-radius:12px;background:var(--fill)">{body}</div>' if rows else ""
    foot = "" if done else (f'<div class="row g8 f12 t3" style="margin-top:10px">{I("lock", 13, 2.2)}<span class="grow">你来填：{left}</span></div>'
                            f'<div class="row" style="margin-top:10px;justify-content:flex-end">{btn("打开表单", "pri")}</div>')
    return (f'<div class="card" style="padding:14px 16px"><div class="row g8"><span style="width:26px;height:26px;border-radius:8px;flex:none;background:var(--fill);color:var(--text-2);display:inline-flex;align-items:center;justify-content:center">{I("lock", 14, 2.2)}</span>'
            f'<span class="f15 w7 grow">{title}</span>{tag("已保存", "green") if done else tag("差一步，你来填", "orange")}</div>{rows_html}{foot}</div>')


def lab(t, body):
    return f'<div style="margin-top:10px"><div class="f12 t3" style="margin-bottom:5px">{t}</div>{body}</div>'


FORM = f'''<div class="card" style="padding:16px"><div class="f15 w7">添加测试账号</div>
  <div class="row g10"><div class="grow">{lab("环境", field("测试环境"))}</div><div class="grow">{lab("角色", field("买家"))}</div></div>
  <div class="row g10"><div class="grow">{lab("账号", field("buyer02"))}</div><div class="grow">{lab("密码", field("••••••••", True))}</div></div>
  {lab("数据权限", field("只能看"))}
  <div class="row g8" style="margin-top:14px"><span class="grow"></span>{btn("先试登录")}{btn("保存账号", "pri")}</div></div>'''

PC = board(
    ("AI 准备好表单", "你说过的都填上，密码等你填", me(SAY), form_card(ADD, ACCOUNT, "登录密码")),
    ("点开就是平时那张表单", "在对话上面打开，不跳走；密码只有你能填", FORM),
    ("保存以后", "卡上写「已保存」，不能再存第二次", me(SAY), form_card(ADD, ACCOUNT, done=True), ai(READY)),
    ("连接一个平台", "令牌你来填，连得上才会存", me("接一个 Demo tickets，地址是 http://tickets.test"),
     form_card("连接 Demo tickets", [("平台", "Demo tickets"), ("地址", "http://tickets.test")], "访问令牌")),
    ("登记一台执行器", "登记以后给你一条安装命令，只显示这一次", me("加一台修单执行器，叫三号机"),
     form_card("登记一台执行器", [("名字", "三号机"), ("用来做什么", "修单")], "登记以后，到那台电脑上运行安装命令")),
    ("换自己的模型服务", "密钥你来填", me("模型换成我们自己的网关，地址 https://llm.example.com/v1，模型用 model-c"),
     form_card("换成自己的模型服务", [("地址", "https://llm.example.com/v1"), ("模型", "model-c")], "模型服务的密钥")),
)
(OUT / "pc-ai-forms.html").write_text(board_page("AI 同事 · 差一步，你来填", PC, board_css(1000)), encoding="utf-8")
print("→ pc-ai-forms")


def m_card(title, rows, foot, done=False):
    kv = "".join(f'<div class="row g8 f13" style="margin-top:9px"><span class="t3">{k}</span><span class="grow"></span><span>{v}</span></div>' for k, v in rows)
    return (f'<div class="dcard" style="margin:0;padding:14px"><div class="row g8"><span style="display:flex;color:var(--text-2)">{M.I("lock", 16, 2.2)}</span>'
            f'<span class="grow" style="font-size:14px;font-weight:700">{title}</span>{tag("已保存", "green") if done else tag("差一步，你来填", "orange")}</div>{kv}{foot}</div>')


left = lambda t: f'<div class="f12 t3" style="margin-top:10px;line-height:1.5">你来填：{t}</div>'
OPEN = M.btns(("打开表单", M.PRI))
m_lab = lambda t, body: f'<div style="margin-top:10px"><div class="f12 t3" style="margin-bottom:5px">{t}</div>{body}</div>'
p1 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:24") + m_card(ADD, ACCOUNT, left("登录密码") + OPEN) + M.ai(READY)) + M.CMP)
p2 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:24")) + M.CMP + M.sheet("给「测试环境」加账号", m_lab("角色", M.fld("买家")) + m_lab("账号", M.fld("buyer02"))
             + m_lab("密码", M.fld("••••••••", True)) + m_lab("数据权限", M.fld("只能看")) + M.btns(("保存", M.PRI))))
p3 = M.phone(M.HOME + M.feed(M.me(SAY) + M.ail("14:24") + m_card(ADD, ACCOUNT, "", True) + M.me("再接一个 Demo tickets") + M.ail("14:26")
             + m_card("连接 Demo tickets", [("平台", "Demo tickets")], left("访问令牌") + '<div class="f12 t3" style="margin-top:6px;line-height:1.5">这张表单在电脑上填，打开这个对话就能看到</div>')) + M.CMP)
M.board("m-ai-forms", "移动端 · AI 同事 · 差一步，你来填", [
    (p1, "AI 准备好表单", "测试账号在手机上就能填"), (p2, "点开填密码", "AI 说好的先填上了，你还能改"), (p3, "保存以后；手机没有的表单", "平台、执行器、模型服务到电脑上填")])
