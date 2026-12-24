#!/usr/bin/env python3
"""SE1 移动端两板（06 §16.20；01 §10.20）：
① 教它一次：出卡、改字和选「只有我」、做完了、攒下的一次给全队用、个性化（5 屏）；
② 学到的草稿：列表、看一份、没有权限、打回时顺手记（4 屏）。
外壳复用 shell_m.py 的状态栏和 m.css 的 .phone / .nav / .dock2 / .sheet，控件用组件库 .cc-m-*。
用法：python3 scripts/gen-mobile-learning.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402

BG = "linear-gradient(160deg,#C58BFF,#6A3DF0)"
SEC, PRI = "background:var(--fill)", "background:var(--btn-pri-bg);color:#fff"


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav(back, title, right='<span aria-hidden="true"></span>'):
    return f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px;white-space:nowrap">{title}</span>{right}</div>'


def feed(body, top=108, bottom=104, end=True):
    m = "180deg,transparent 4px,#000 24px" if end else "0deg,transparent 0,#000 28px"
    return (f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;{"justify-content:flex-end;" if end else ""}gap:10px;padding-bottom:4px;overflow:hidden;'
            f'-webkit-mask-image:linear-gradient({m});mask-image:linear-gradient({m})">{body}</div>')


HOME = f'''<div class="pad"><div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div></div>'''
CMP = f'<div class="aicmp glass" style="bottom:34px"><span class="grow t3 ell">跟 AI 同事说：查单、改代码…</span>{I("paperclip",17,st="color:var(--text-3)")}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'


def ck(on=True):
    return f'<span class="cc-m-checkbox{" is-checked" if on else ""}" style="flex:none">{I("check",14,3,"color:#fff") if on else ""}</span>'


def btns(*bs):
    return '<div class="row g8" style="margin-top:12px">' + "".join(f'<span class="chip" style="flex:1;height:44px;justify-content:center;{st}">{t}</span>' for t, st in bs) + '</div>'


def seg(items, on, st=""):
    return f'<div class="cc-m-seg" style="{st}">' + "".join(f'<span{" class=\"on\"" if i == on else ""}>{t}</span>' for i, t in enumerate(items)) + "</div>"


def card(title, meta, body, ring="var(--purple)"):
    return (f'<div class="dcard" style="margin:0;padding:13px 14px;box-shadow:0 0 0 2px color-mix(in srgb,{ring} 40%,transparent)"><div class="row g8"><span style="width:24px;height:24px;border-radius:7px;background:{BG};color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("book",13)}</span>'
            f'<span class="grow ell" style="font-size:15px;font-weight:700">{title}</span><span class="f11 t3">{meta}</span></div>{body}</div>')


def me(t):
    return f'<div class="row" style="justify-content:flex-end"><div style="max-width:82%;padding:10px 14px;border-radius:18px 18px 5px 18px;background:var(--btn-pri-bg);color:#fff;font-size:15px;line-height:1.5">{t}</div></div>'


def fld(t, focus=False):
    ring = ";border-color:var(--focus-ring);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 22%,transparent)" if focus else ""
    return f'<div class="fld" style="height:auto;min-height:44px;padding:9px 12px;font-size:14px;line-height:1.5;white-space:normal{ring}">{t}</div>'


def one(ic, c, t, s):
    return (f'<div class="row g8" style="padding:11px 13px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair);align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:3px">{I(ic,15,2.6)}</span>'
            f'<div class="col grow" style="gap:2px"><span style="font-size:14.5px;font-weight:600;line-height:1.45">{t}</span><span class="f12 t3" style="line-height:1.5">{s}</span></div></div>')


LINE = "border-top:1px solid var(--hair);padding-top:11px;margin-top:11px"
AIL = f'<div class="row g8"><span class="aid" style="width:22px;height:22px;border-radius:7px">{I("spark",12)}</span><span class="f12 t3">AI 同事 · 14:32</span></div>'


def teach(only=False):
    use = ("只有你的 AI 会带上，修单时不带", "确认后马上生效") if only else ("谁会用到：团队同事给全队分诊时", "你能管这两个项目，马上生效")
    return card("改这一张，以后也照做", "24 小时内有效",
                f'<div class="row g10" style="{LINE};align-items:flex-start">{ck()}<div class="col grow" style="gap:2px"><span style="font-size:14.5px;font-weight:600">把 TK-20915 改到「考勤」</span><span class="f12 t3">现在在「审批」</span></div></div>'
                f'<div class="row g10" style="{LINE};align-items:flex-start">{ck()}<div class="col g8 grow" style="min-width:0"><span style="font-size:14.5px;font-weight:600">以后也这样</span>'
                f'{fld("补卡失败的单归考勤，就算是从审批页面点进去的。" if not only else "补卡失败的单，先给我看班次。", only)}{seg(["全队", "只有我"], 1 if only else 0)}'
                f'<div class="col f12" style="gap:3px;line-height:1.5"><span class="t2">{use[0]}</span><span style="color:var(--ink-green);font-weight:600">{use[1]}</span></div></div></div>'
                + btns(("取消", SEC), ("确认", PRI)))


t1 = phone(HOME + feed(me("TK-20915 你关联错了，应该归考勤。补卡失败的都归考勤。") + AIL + teach()) + CMP)
t2 = phone(HOME + feed(AIL + teach(True)) + CMP)
t3 = phone(HOME + feed(me("TK-20915 你关联错了，应该归考勤。补卡失败的都归考勤。") + AIL
                       + one("check", "green", "TK-20915 已改到「考勤」", "14:33") + one("clock", "orange", "记下了，等王敏批准", "批准前只有你的 AI 会带上")
                       + me("这张 TK-20920 也归考勤") + AIL + '<div style="font-size:15px;line-height:1.6">好。为什么该归考勤？说一句，我以后就照这个判断。</div>'
                       + '<div class="row"><span class="chip" style="height:44px;padding:0 16px;background:var(--fill)">就这一张</span></div>') + CMP)
ROWS = [("补卡失败先查班次缓存，再看接口", "考勤", True), ("审批单撤回后要清掉草稿缓存", "审批中心", True), ("测试环境每周三 20:00 重置数据", "全团队", True), ("老弹窗的层级要手动加 10", "审批中心", True), ("排班导出超过 500 行会超时", "考勤", True), ("张伟提的单通常在 Safari 上复现", "审批中心", False)]
t4 = phone(HOME + feed(card("你教过的 6 条，给全队用？", "", '<div class="f13 t2" style="margin-top:8px;line-height:1.55">现在只有你的 AI 会带上。给出去以后，新来的同事第一天就用得上。</div>'
                            + "".join(f'<div class="row g10" style="min-height:50px;border-top:1px solid var(--hair);{"margin-top:9px" if i == 0 else ""}">{ck(on)}<div class="col grow" style="gap:1px;min-width:0"><span class="ell{"" if on else " t3"}" style="font-size:14px">{t}</span><span class="f12 t3">{p}</span></div>{I("edit",15,st="color:var(--text-3)")}</div>' for i, (t, p, on) in enumerate(ROWS))
                            + btns(("先不", SEC), ("给全队用（5）", PRI)))) + CMP)
t5 = phone(nav("账号", "个性化", '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;min-height:var(--m-touch);display:inline-flex;align-items:center">保存</span>')
           + f'''<div class="pad" style="padding-top:4px">
  <div class="f14 t2" style="line-height:1.6;padding:0 4px">你希望 AI 同事怎么跟你说话？每次回答都会带上，只对你自己有效。</div>
  <div class="fld" style="height:210px;margin-top:12px;padding:12px 14px;font-size:15px;line-height:1.65;white-space:normal;align-items:flex-start;display:block">用中文回答，先说结论再讲过程，少用术语。<br>我管审批和考勤，不用从头介绍这两个项目。</div>
  <div class="f12 t3" style="text-align:right;margin-top:6px">40 / 1500</div>
  <div class="row g8 f13 t2" style="margin-top:12px;padding:12px 14px;border-radius:14px;background:var(--fill);line-height:1.55;align-items:flex-start">{I("lock",15,st="flex:none;margin-top:3px")}<span>不影响修单：同一张单谁来修，带的东西都一样。项目的规矩请在对话里教，全队都用得上。</span></div>
</div>''')


# ---------- 学到的草稿 ----------
def lr(n, d, tag, tone, ic="layers"):
    return f'<div class="lr"><span class="av2" style="width:38px;height:38px;border-radius:11px;background:{BG}">{I(ic,18,2)}</span><div class="grow mn"><div class="row g6"><span class="lt ell grow">{n}</span><span class="tag tg-{tone}">{tag}</span></div><div class="ls ell" style="margin-top:2px">{d}</div></div></div>'


d1 = phone(f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">AI 照着做的方法</div><div class="lgt">Skills</div></div><span class="nb2 glass">{I("download",17)}</span><span class="nb2" style="margin-left:8px;background:var(--btn-pri-bg);color:#fff">{I("plus",18,2.4)}</span></div>
  {seg(["Skills", "学到的 3"], 1, "margin-top:12px")}
  <div class="gh">等你看<span>3</span></div>
  <div class="grp glass">{lr("改：收单分诊","归错项目被改了 3 次","变好","g")}{lr("改：复用表单组件","「没复用现有组件」打回 2 次","还没验证","o")}{lr("经验：考勤","复测没过 2 次，原因一样","一句话","n","book")}</div>
  <div class="gh">看过的<span>2</span></div>
  <div class="grp glass">{lr("改：页面交互回归","王敏 12 月 20 日采用","已采用","n")}{lr("经验：审批中心","你说只是那一张的问题","没采用","n","book")}</div>
  <div class="f13 t3" style="padding:12px 6px;line-height:1.6">同一类问题被纠正 2 次，AI 就起草一份。没人点「采用」就不生效。</div>
</div>''')


def draft(bottom):
    ev = "".join(f'<div style="padding:9px 0;border-top:1px solid var(--hair)"><div class="row g8"><span class="mono f12 lnk grow">{a}</span><span class="f12 t3">{c}</span></div><div style="font-size:14px;margin-top:3px;line-height:1.5">{b}</div></div>'
                 for a, b, c in [("TK-20915", "「补卡失败的都归考勤」", "你 · 今天"), ("TK-20902", "「班次的事归考勤」", "李娜 · 昨天"), ("TK-20877", "审批 → 考勤，没写原因", "王敏 · 12-21")])
    rows = "".join(f'<div class="l{" " + k if k else ""}" style="line-height:23px;white-space:normal"><span class="c" style="padding:0 10px">{t}</span></div>' for t, k in
                   [("− 从审批页面点进来的，归审批。", "del"), ("+ 从审批页面点进来的，再看问题出在哪一步：", "add"), ("+ - 补卡、班次、排班出错，归考勤。", "add"), ("+ - 审批流、撤回、抄送出错，归审批。", "add")])
    return phone(nav("学到的", "收单分诊") + feed(f'''
  <div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">拿以前的单试过</span><span class="tag tg-g">变好</span></div><div class="f13 t2" style="margin-top:6px;line-height:1.6">出错的 3 张都对了，另外 10 张和原来一样</div></div>
  <div class="dcard" style="margin:0;padding:13px 14px 5px"><div style="font-size:15px;font-weight:700;margin-bottom:9px">为什么要改</div>{ev}</div>
  <div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">改了哪几行</span><span class="f12 t3">要改字请在电脑上</span></div><div class="cd" style="font-size:12.5px;padding:6px 0;margin-top:8px">{rows}</div></div>''', 104, 128, False), bottom)


d2 = draft(f'<div class="dock2 glass"><div class="row g8"><button class="bigbtn" style="flex:1;height:48px;{SEC};color:var(--text)">不用</button><button class="bigbtn" style="flex:1.6;height:48px;{PRI}">采用</button></div><div class="f11 t3" style="text-align:center">下一张新单开始，全队都照新版分诊</div></div>')
d3 = draft(f'<div class="dock2 glass"><div class="row g8"><button class="bigbtn" style="flex:1;height:48px;{SEC};color:var(--text);opacity:.45">不用</button><button class="bigbtn" style="flex:1.6;height:48px;{PRI};opacity:.45">采用</button></div><div class="row g6 f12 t2" style="justify-content:center">{I("lock",13)}能管这个项目的人才能采用</div></div>')
d4 = phone(nav("工单", "TK-20871") + feed(f'<div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8" style="min-height:32px"><span style="display:flex;color:var(--ink-purple)">{I("book",16)}</span><span class="grow" style="font-size:14.5px;font-weight:600">第 2 轮带上了 2 条经验</span>{I("chevd",15,st="color:var(--text-3)")}</div>'
                                         + "".join(f'<div style="font-size:14px;line-height:1.5;padding:9px 0;border-top:1px solid var(--hair)">{t}<br><span class="f12 t3">{w}</span></div>' for t, w in [("撤回后要清掉草稿缓存", "周宁教的（已离开）"), ("新代码用 /v2/flow", "全团队")]) + '</div>', 104, 420, False),
           f'''<div class="cc-m-scrim" style="position:absolute;inset:0"></div><div class="sheet"><div class="grab"></div>
<div style="font-size:18px;font-weight:700">打回重修</div>
<div class="fld" style="height:104px;margin-top:12px;padding:11px 13px;font-size:15px;line-height:1.55;white-space:normal;display:block">不要自己写日期选择，用组件库里现成的。</div>
<div class="row g10" style="margin-top:14px;align-items:flex-start;min-height:44px">{ck()}<div class="col grow" style="gap:2px"><span style="font-size:15px;font-weight:600">记成「审批中心」的经验</span><span class="f13 t3" style="line-height:1.5">以后修审批的每一单都带上，不用再打回一次</span></div></div>
<button class="bigbtn" style="margin-top:14px;height:48px;background:var(--btn-danger-bg);color:#fff">打回</button></div>''')

BOARDS = {
    "m-teach": ("移动端 · 教它一次", 2320, [(t1, "教它一次", "纠正一句，出一张卡：改这张，以后也照做"), (t2, "改字 · 只有我", "字能改；默认给全队"), (t3, "做完了 · 没说原因", "没批准权限先待批；没说原因先问"),
                                    (t4, "给全队用", "攒下的一次给出去，一周最多一次"), (t5, "个性化", "「我的账号」里进来，只对自己有效")]),
    "m-learned": ("移动端 · 学到的草稿", 1880, [(d1, "学到的", "Skills 里的第二个页签"), (d2, "看一份", "依据、试的结果、改了哪几行"), (d3, "没有权限", "看得到，点不了"), (d4, "打回时顺手记", "默认不勾；后面是这一轮带了哪几条")]),
}
for name, (title, w, phones) in BOARDS.items():
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in phones)
    (OUT / f"{name}.html").write_text(f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:{w}px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>''', encoding="utf-8")
    print("→", OUT / f"{name}.html")
