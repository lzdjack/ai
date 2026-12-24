#!/usr/bin/env python3
"""SE5、SE6、SE8、SE9 AI 记得住（06 §16.20.1 第 9～27 条；01 §10.20）：PC 三张。
① 在主对话里教它一次；② 教它一次的各种状态（9 格）；③ 「AI 记住的」的各种状态（9 格）。
「AI 记住的」主图在 pages_pc.py 的 p_aimemory。外壳复用 shell_pc.py，零件在 se_parts.py。
用法：python3 scripts/gen-learning.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page  # noqa: E402
from pages_pc import aside, ai_left, ai_line, mem_row  # noqa: E402
from se_parts import btn, ck, note, head, field, foot, card, me, ai, one, chat, board, board_css  # noqa: E402

RULE = "提到「补卡失败」的单，代码在考勤。"


def teach_card(wait=False, moved=True):
    """已经照做的结果卡：每行能撤销，记住的那句能改"""
    act = lambda *x: '<span class="row g12 f12 w6" style="flex:none;margin-top:2px">' + "".join(f'<span class="lnk">{t}</span>' for t in x) + '</span>'
    got = (one("clock", "orange", "记下了，等王敏点头后全队生效", RULE + "你的 AI 现在就会用", act("改", "撤销")) if wait
           else one("check", "green", "记住了，全队马上能用", RULE, act("改", "撤销")))
    return card(*([one("check", "green", "TK-20915 已改到考勤", "从审批换过来的", act("撤销"))] if moved else []), got)


# ---------- ① 教它一次 ----------
def p_teach():
    main = chat("教过一次，全队都会", f'''{me("今天新进的单分得怎么样？")}
    {ai_line("AI 同事 · 14:30")}
    {ai("今天进了 6 张，都找到代码了：审批 4 张，考勤 2 张。TK-20915 是从审批页面点进来的，我当成审批的了，不太确定。")}
    {me("TK-20915 不对，应该是考勤的。补卡失败的都是考勤。")}
    {ai_line("AI 同事 · 14:32")}
    {teach_card()}''')
    kv = lambda a, b: f'<div class="kv2"><span class="t2">{a}</span><span class="f13 w6">{b}</span></div>'
    row = lambda ic, c, t, s: (f'<div class="row g8" style="padding:7px 0;align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:2px">{I(ic,13,2.4)}</span>'
                               f'<span class="f13 grow" style="line-height:1.45">{t}<br><span class="f12 t3">{s}</span></span></div>')
    right = aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini">以后会怎样</div>{kv("TK-20915","已经在考勤修")}{kv("以后的新单","自动去考勤")}{kv("同事","不用再教一遍")}</div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">最近记住的</div>{row("check","green","撤回后要清掉草稿缓存","全队在用 · 用在 7 张单上")}{row("clock","orange","收银的单先看支付渠道","等王敏点头")}{row("user","blue","先给我看结论，再讲过程","只有你")}'
        '<div class="f12 lnk" style="margin-top:6px;font-weight:500">看全部 ›</div></div>',
        '<div class="card" style="padding:12px 14px"><div class="mini">只想留给自己</div><div class="f13 t2" style="line-height:1.6">说一句「只给我自己用」就行。</div></div>')
    return ai_left("主对话").replace("等你确认 1 张卡", "教了它 1 件事") + main + right


def share_card():
    rows = [("补卡失败先查班次缓存，再看接口", True), ("张伟提的单通常在 Safari 上复现", False)]
    return card(head("这 6 件事也告诉全队？", "一周最多问一次"),
                '<div class="col">' + "".join(f'<div class="row g10" style="padding:8px 0;border-top:1px solid var(--hair)">{ck(on)}<span class="f13 grow ell{"" if on else " t3"}">{t}</span><span class="f12 t3">改</span></div>' for t, on in rows)
                + '<div class="f12 t3" style="padding:8px 0 0;border-top:1px solid var(--hair)">还有 4 件 · 展开</div></div>',
                foot(btn("先不"), btn("告诉全队（5）", "pri"), left="去掉的以后不再问"))


# ---------- ② 教它一次的各种状态 ----------
def p_teach_states():
    s1 = (me("20915 应该是考勤的，补卡失败的都是"), teach_card())
    s2 = (teach_card(wait=True),)
    s3 = (me("这张改到考勤"), card(one("check", "green", "TK-20915 已改到考勤", "14:33", '<span class="f12 lnk w6" style="flex:none;margin-top:2px">撤销</span>'),
                             f'<div class="row g8"><span class="f12 t3 grow">只改了这一张</span>{btn("以后都这样")}</div>'))
    s4 = (me("这张应该是考勤的"), ai_line("AI 同事 · 14:40"), ai("好，已经改过去了。是哪种单都该去考勤？说一句，下次我就不用问了。"), f'<div class="row g8">{btn("就这一张")}</div>')
    s5 = (card(head("换成你这句了", "14:41"), f'<div class="row g8 f13 t3" style="line-height:1.5"><span style="text-decoration:line-through" class="grow">补卡的单，代码在审批</span><span class="f12" style="flex:none">李娜 11 月教的</span></div>', f'<div class="f13 w6">{RULE}</div>',
               foot(btn("改"), btn("撤销"), left="已经告诉李娜")),)
    s6 = (card(one("clock", "orange", "先没记：老接口 /v1/flow 下个月下线", "这句是从外面写进来的单里看到的，不是你说的"), foot(btn("不用记"), btn("看原话"), left="放在「AI 记住的」最前面"), tone="orange"),)
    s7 = (share_card(),)
    s8 = ('<span class="f15 w7">打回 TK-20871 第 2 轮</span>', field("不要自己写日期选择，用组件库里现成的。"),
          f'<div class="row g8">{ck()}<span class="f13 w6 grow">以后修审批都这样</span></div>',
          f'<div class="row g8"><span class="grow"></span>{btn("取消")}{btn("打回重修","danger-solid")}</div>')
    s9 = (f'<div class="row g8"><span class="f14 w7 grow">第 3 轮 · 开始修</span><span class="f12 t3">15:10</span></div>',
          f'<div class="card" style="padding:10px 14px"><div class="row g8"><span style="display:flex;color:var(--ink-purple)">{I("book",14)}</span><span class="f13 w6 grow">带上了 3 件记住的事</span><span style="display:flex;color:var(--text-3)">{I("chevd",13)}</span></div>'
          + "".join(f'<div class="f13 t2" style="padding:7px 0 0;line-height:1.5">{t} <span class="f12 t3">· {w}</span></div>' for t, w in [("日期选择用组件库里现成的", "你教的"), ("撤回后要清掉草稿缓存", "周宁教的"), ("新代码用 /v2/flow", "王敏教的")]) + '</div>',
          '<div class="f12 t3">换谁来修，带的都一样。</div>')
    return board(("说一句就照做", "不先问「对吗」，做错了能撤销", *s1), ("要别人点头", "这份代码归王敏管", *s2), ("没说以后", "只改这一张", *s3),
                 ("没说原因", "先照做，再问一句", *s4), ("和以前教的不一样", "照新的来，写清换掉了哪句", *s5), ("话是外面的人写的", "不当成你说的", *s6),
                 ("攒了几件，告诉全队", "AI 平时自己记的，不打断你", *s7), ("打回时顺手记", "默认不勾，勾了才记", *s8), ("工单页", "这一轮带了哪几件", *s9))


# ---------- ③ 「AI 记住的」的各种状态 ----------
def p_remembered_states():
    g = '<span class="grow"></span>'
    empty = lambda ic, t, s, b="": f'<div class="col g8" style="align-items:center;text-align:center"><span class="ic-box" style="width:44px;height:44px;border-radius:13px;background:var(--fill);color:var(--text-2)">{I(ic,21,2)}</span><span class="f15 w7">{t}</span><span class="f13 t2" style="line-height:1.6">{s}</span>{b}</div>'
    wrap = lambda *x: f'<div class="card" style="padding:4px 14px">{"".join(x)}</div>'
    yes = f'<span class="row g8" style="flex:none">{btn("不对")}{btn("对","pri")}</span>'
    s1 = (wrap(mem_row("修审批的弹窗，直接用组件库的，不要自己写", "修审批时用 · AI 从 2 次打回里学到的", yes, first=True)),
          f'<div class="col g4 f12 t2" style="padding:0 4px;line-height:1.6"><span><span class="mono lnk">TK-20846</span> 「没用现成的弹窗」· 你，昨天</span><span><span class="mono lnk">TK-20871</span> 「又自己写了一个弹窗」· 李娜，今天</span></div>')
    s2 = (wrap(mem_row("老接口 /v1/flow 下个月下线，用 /v2/flow", "修审批时用 · 李娜教的", '<span class="f12" style="color:var(--ink-orange);flex:none">等王敏点头</span>', first=True)),
          '<div class="f12 t3" style="padding:0 4px;line-height:1.6">看得到，点不了。这份代码归王敏管。</div>')
    s3 = (card(field("补卡失败的单，代码在考勤；补班次的也是。", True), foot(btn("取消"), btn("保存", "pri"), left="改完全队马上用新的")),)
    s4 = (f'<div class="row g8" style="padding:10px 14px;border-radius:12px;background:var(--fill)"><span class="f13 grow">忘掉了「测试环境每周三重置」</span><span class="f13 lnk w6">撤销</span></div>',
          '<div class="f12 t3" style="padding:0 4px;line-height:1.6">下一张单开始不再带上；正在修的不受影响。</div>')
    s5 = (note("王敏刚改过这一句，先看看再改", "orange"), wrap(mem_row("补卡、补班次的单，代码都在考勤", "分单时用 · 王敏 1 分钟前改的", first=True)), f'<div class="row g8">{g}{btn("用我写的盖掉")}{btn("留着王敏的","pri")}</div>')
    s6 = (empty("book", "还没记住什么", "平时怎么跟同事说，就怎么跟它说。<br>纠正它一次，它就记在这里。"),)
    s7 = (f'<div class="cc-input row g8" style="height:36px;padding:0 12px">{I("search",14,style="color:var(--text-3)")}<span class="f13">打印样式</span></div>', empty("search", "没有找到「打印样式」", "换个说法试试，或者直接教它一句。"))
    s8 = (one("alert", "red", "没存上：里面像是有密码", "去掉以后再保存，写的内容还在"), card(field("测试账号 test01 / 密码 abc12345", True), foot(btn("取消"), btn("保存", "pri"))))
    s9 = (note("审批已经记了 50 件，满了。删几条，或者让 AI 整理成一份 Skill", "orange"), f'<div class="row g8">{g}{btn("看哪些没用过")}{btn("整理成 Skill","pri")}</div>')
    return board(("AI 从打回里学到的", "同类两次才写一句，等你点头", *s1), ("你不能点头", "写清等谁", *s2), ("改字", "点「改」原地改", *s3),
                 ("删掉以后", "能撤销", *s4), ("两个人同时改", "先给看别人的", *s5), ("第一次打开", "一条都没有", *s6),
                 ("搜不到", "", *s7), ("像密码的存不上", "内容不丢", *s8), ("记满了", "每份代码最多 50 件", *s9))


(OUT / "pc-teach.html").write_text(page("AI 同事 · 教它一次", "ai", p_teach()), encoding="utf-8")
(OUT / "pc-teach-states.html").write_text(board_page("AI 同事 · 教它一次 · 各种状态", p_teach_states(), board_css(960)), encoding="utf-8")
(OUT / "pc-remembered-states.html").write_text(board_page("AI 记住的 · 各种状态", p_remembered_states(), board_css(860)), encoding="utf-8")
print("→ pc-teach / pc-teach-states / pc-remembered-states")
