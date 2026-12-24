#!/usr/bin/env python3
"""SE1 不停下来问 · 移动端一板（06 §16.20.1 第 U1～U11 条；01 §10.22）：
早上打开一次看完、看结果、真的停下了（3 屏）。零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-unattended.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, nav, feed, HOME, CMP, btns, ai, ail, fld, one, board, SEC, PRI  # noqa: E402


def item(ic, c, t, s, first=False):
    return (f'<div class="row g10" style="min-height:58px;padding:7px 0;{"" if first else "border-top:1px solid var(--hair)"}"><span style="display:flex;color:var(--ink-{c})">{I(ic,17,2.6)}</span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="ell" style="font-size:15px;font-weight:600">{t}</span><span class="f12 t3 ell">{s}</span></div>{I("chevr",15,st="color:var(--text-3)")}</div>')


DONE = [("补卡提交后一直转圈", "考勤 · 替你定了 2 件"), ("打卡页白屏", "考勤 · 改了 1 个文件"), ("审批撤回后状态不对", "审批 · 改了 3 个文件"), ("导出部门名乱码", "考勤 · 先按考勤修了"), ("日期选择少一天", "审批 · 改了 1 个文件")]
u1 = phone(HOME + feed(ail("08:30") + ai("早。昨晚修好 5 张，停下 1 张。")
                       + '<div class="dcard" style="margin:0;padding:5px 14px">' + "".join(item("check", "green", t, s, i == 0) for i, (t, s) in enumerate(DONE))
                       + item("alert", "orange", "工资条打不开", "停下了，缺工资页的测试账号") + '</div>' + btns(("一张张看", PRI), top=2)) + CMP)


def sect(t, body, first=False):
    return f'<div style="padding:10px 0;{"" if first else "border-top:1px solid var(--hair)"}"><div class="f12 t3" style="font-weight:600;margin-bottom:3px">{t}</div>{body}</div>'


def line(t, s, act):
    return (f'<div class="row g10" style="min-height:50px"><div class="col grow" style="gap:1px;min-width:0"><span style="font-size:14.5px;font-weight:600;line-height:1.4">{t}</span><span class="f12 t3" style="line-height:1.4">{s}</span></div>'
            f'<span class="chip" style="height:44px;padding:0 15px;background:var(--fill);flex:none">{act}</span></div>')


CKS = "".join(f'<div class="row g6 f13" style="min-height:25px"><span style="display:flex;color:var(--ink-green)">{I("check",14,2.8)}</span>{t}</div>' for t in ["失败时转圈会收起，能看到提示", "改之前不通过，改之后通过", "原有 214 个测试都通过"])
DOCK = f'''<div class="dock2 glass"><div class="f12 t2" style="text-align:center;line-height:1.5">通过后自动发到测试环境，通知周某复测</div>
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:48px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.8;height:48px;justify-content:center;border-radius:14px">{I("check",16,2.6)}通过</button></div></div>'''
HEAD = lambda no, tag, tone, t: f'''{nav("工单", no, f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:19px;font-weight:700">{t}</div><div class="row g6" style="margin-top:6px"><span class="tg tg-{tone}">{tag}</span></div></div>'''
u2 = phone(HEAD("1 / 5", "修好了，等你看", "b", "补卡提交后一直转圈") + feed(
    f'<div class="dcard" style="margin:0;padding:4px 14px">'
    + sect("改了什么", '<div style="font-size:14.5px;line-height:1.55">补卡接口报错后没有收起转圈。现在会收起，并显示提示。</div><div class="f13 lnk w6" style="min-height:32px;display:flex;align-items:center">2 个文件，看代码 ›</div>', True)
    + sect("检查过的", CKS)
    + sect("我替你定的 · 2 件", line("失败后留在原页面", "跳走的话，填好的原因就没了", "改") + line("只改补卡，没动补班次", "补班次没人反馈过", "改"))
    + sect("要你点头才做 · 1 件", line("在 Jira 原单上回一句", "会发给外面的人，所以先没发", "做")) + '</div>', 176, 150, False) + DOCK)
u3 = phone(HEAD("M-108", "停下了，缺测试账号", "o", "工资条打不开") + feed(
    one("check", "green", "找到代码，在薪酬", "页面地址就写在这里") + one("check", "green", "改好了，能跑的检查都过了", "2 个文件")
    + f'<div class="dcard" style="margin:0;padding:14px;border-color:color-mix(in srgb,var(--orange) 40%,var(--stroke))"><div style="font-size:15.5px;font-weight:700;line-height:1.45">缺一个能看工资条的测试账号</div>'
      f'<div class="f13 t2" style="margin-top:4px;line-height:1.6">工资条要登录才能打开，现有的账号看不到。补上以后我自己接着做，不用再点。</div>'
      f'{btns(("去加账号", PRI))}{btns(("不测这一步，直接给我看", SEC), top=8)}</div>'
      '<div class="f12 t3" style="padding:0 4px;line-height:1.6">这张等着，别的单照常修。</div>', 176, 110, False) + CMP)

board("m-result-once", "移动端 · 工单 · 一次看完结果", [(u1, "早上打开", "昨晚做完的一次列出来"), (u2, "看结果", "替你定的能改；左右滑看下一张"), (u3, "真的停下了", "只有缺账号、缺权限这类才停")])
