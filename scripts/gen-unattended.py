#!/usr/bin/env python3
"""SE1 不停下来问（06 §16.20.1 第 U1～U11 条；01 §10.22）：PC 一张。
工单 · 一次看完结果：改了什么、检查、替你定的、要你点头才做的，一个「通过」，写清通过以后自动做什么。
外壳复用 shell_pc.py，零件在 se_parts.py。
用法：python3 scripts/gen-unattended.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, ticket_list, composer, page  # noqa: E402
from pages_pc import aside, CK  # noqa: E402
from se_parts import btn  # noqa: E402

TITLE = "补卡提交后一直转圈"


def head():
    tabs = "".join(f'<span{" class=\"on\"" if n == "对话" else ""}>{n}{(" <b>" + c + "</b>") if c else ""}</span>' for n, c in [("对话", ""), ("代码改动", "2"), ("证据", "6"), ("执行日志", ""), ("发布", "")])
    return f'''<header class="thead">
  <div class="row g12"><span class="ic-box" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",18,2.2)}</span>
    <div class="col grow" style="min-width:0"><h1 class="ell">{TITLE}</h1><div class="f12 t3" style="margin-top:2px">HR-3105 · 考勤 · 修复人 林某</div></div>
    <span class="pill p-blue" style="flex:none">修好了，等你看</span></div>
  <div class="row g10" style="margin-top:10px"><div class="tab2">{tabs}</div></div>
</header>'''


def sect(title, body, first=False):
    return f'<div style="padding:11px 0;{"" if first else "border-top:1px solid var(--hair)"}"><div class="f12 t3 w6" style="margin-bottom:5px">{title}</div>{body}</div>'


def line(t, why, act):
    return (f'<div class="row g10" style="padding:5px 0;align-items:center"><div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6" style="line-height:1.45">{t}</span>'
            f'<span class="f12 t3" style="line-height:1.45">{why}</span></div>{act}</div>')


def result():
    checks = "".join(f'<span class="row g6 f12" style="min-width:0">{CK()}<span class="ell">{c}</span></span>' for c in ["补卡失败时转圈会收起", "报错提示能看到", "改之前这两条不通过，改之后通过", "原有 214 个测试都通过"])
    return f'''<div class="card" style="padding:14px 18px 6px;margin-left:40px">
  <div class="row g8" style="padding-bottom:6px"><span class="f15 w7 grow">修好了，中间没停过</span><span class="f12 t3">02:47 开始 · 03:09 做完</span></div>
  {sect("改了什么", f'<div class="f13" style="line-height:1.6">补卡接口报错后，没有收起转圈，也没提示。现在会收起，并显示「补卡失败，请稍后重试」。</div><div class="row g8 f12 t3" style="margin-top:5px">{I("git",13)}<span>2 个文件 <span style="color:var(--ink-green)">+14</span> <span style="color:var(--ink-red)">−3</span></span><span class="lnk w6">看代码 ›</span></div>')}
  {sect("检查过的", f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:7px 16px">{checks}</div>')}
  {sect("我替你定的 · 2 件", line("失败后留在原页面，不跳回列表", "跳走的话，填好的补卡原因就没了", btn("改")) + line("只改补卡，没动补班次", "补班次也有同样的写法，但没人反馈过", btn("改")))}
  {sect("要你点头才做 · 1 件", line("在 Jira 原单上回一句「已修好，等发布」", "会发给外面的人看，所以先没发", btn("做")))}
</div>'''


def main():
    return f'''<main class="glass pn grow" style="min-width:0;position:relative">
{head()}
<div class="col g10 grow" style="padding:10px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 24px);mask-image:linear-gradient(180deg,transparent 0,#000 24px)">
  {result()}
</div>
<div class="row g10" style="padding:12px 22px;border-top:1px solid var(--hair)">
  <span class="f12 t2 grow" style="line-height:1.5">通过后自动发到测试环境，通知周某复测</span>
  <button class="cc-btn cc-btn-red">{I("undo",14)}打回</button>
  <button class="cc-btn cc-btn-pri" style="padding:0 26px">{I("check",15,2.6)}通过</button></div>
{composer("HR-3105", "问这张单，或说一句要改哪里…")}
</main>'''


def rail():
    step = lambda t, s, c, last=False: (f'<div class="tlx"><div class="rail"><span class="bul" style="background:var(--{c})"></span>{"" if last else "<i></i>"}</div>'
                                        f'<div style="padding-bottom:{0 if last else 9}px"><div class="f13 w6">{t}</div><div class="f12 t3" style="line-height:1.5">{s}</div></div></div>')
    return aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini">昨晚自己走完的</div>{step("收到","02:46 · Jira","green")}{step("算给你","你最近修过考勤，不对就转给别人","green")}{step("找到代码","考勤 · 用了 21 秒","green")}{step("修好，自己测过","报错断过一次，自己接上了","green")}{step("等你看","03:09","blue",True)}</div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">接下来</div>{step("通过","你点","blue")}{step("发到测试环境","自动","text-3")}{step("复测","周某点","text-3")}{step("发布到正式环境","你点一次","text-3",True)}</div>',
        '<div class="card" style="padding:12px 14px"><div class="mini">还有 1 张等你</div><div class="row g8" style="margin-top:4px"><span class="f13 grow ell">进度条切换周期不刷新</span><span class="f12 lnk w6" style="flex:none">下一张 ›</span></div></div>')


tl = ticket_list("20871").replace("点击分组后界面卡住", TITLE).replace("第 2 轮交付 · 验证 3/4", "修好了，等你看").replace("8 分钟", "03:09")
tl = tl.replace("Bot 在问你", "停下了").replace("复现用哪个角色？", "缺考勤的测试账号").replace("缺修复人 · 经办人没关联", "没找到代码")
tl = re.sub(r'(%s.*?)<span class="sc10 sc-t">Tita</span>' % TITLE, r'\1<span class="sc10 sc-j">Jira</span>', tl, count=1, flags=re.S)
(OUT / "pc-result-once.html").write_text(page("工单 · 一次看完结果", "chat", tl + main() + rail()), encoding="utf-8")
print("→ pc-result-once")
