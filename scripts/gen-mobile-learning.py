#!/usr/bin/env python3
"""SE5、SE6、SE8 移动端两板（06 §16.20；01 §10.20）：
① 教它一次：教一句、改字、没说以后、攒下的一次告诉全队、打回时顺手记、个性化（6 屏）；
② AI 记住的：一个列表、点开一条、新同事第一次打开（3 屏）。
零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-learning.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, link, nav, feed, HOME, CMP, ck, btns, card, me, ai, ail, fld, one, sheet, board, SEC, PRI  # noqa: E402

SAY = me("TK-20915 不对，应该是考勤的。补卡失败的都是考勤。")
LESSON = "提到「补卡失败」的单，代码在考勤。"


LK = lambda *x: '<span class="row g12" style="flex:none;margin:-10px 0">' + "".join(f'<span class="lnk" style="font-size:14px;font-weight:600;min-height:44px;display:inline-flex;align-items:center">{t}</span>' for t in x) + '</span>'
MOVED = one("check", "green", "TK-20915 已改到考勤", "从审批换过来的", LK("撤销"))
KEPT = f'''<div style="padding:11px 13px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair)"><div class="row g8"><span style="display:flex;color:var(--ink-green)">{I("check",15,2.6)}</span><span class="grow" style="font-size:14.5px;font-weight:600">记住了，全队马上能用</span></div>
<div style="font-size:14.5px;line-height:1.55;margin-top:5px">{LESSON}</div><div class="row g12" style="margin:2px 0 -8px">{LK("改", "撤销").replace("margin:-10px 0", "margin:0")}</div></div>'''


t1 = phone(HOME + feed(SAY + ail() + MOVED + KEPT) + CMP)
t2 = phone(HOME + feed(SAY + ail() + MOVED + KEPT) + CMP, sheet("改这一句", fld("提到「补卡失败」「班次对不上」的单，代码在考勤。" + '<span style="display:inline-block;width:2px;height:17px;background:var(--blue);vertical-align:-3px;margin-left:1px"></span>', True, 84)
           + '<div class="f13" style="margin-top:9px;color:var(--ink-orange);line-height:1.5">等王敏点头后全队生效；你的 AI 现在就会用。</div>' + btns(("取消", SEC), ("保存", PRI))))
t3 = phone(HOME + feed(me("TK-20920 也改到考勤") + ail("14:36") + one("check", "green", "TK-20920 已改到考勤", "只改了这一张", LK("撤销"))
                       + '<div class="row"><span class="chip" style="height:44px;padding:0 16px;background:var(--fill)">以后都这样</span></div>'
                       + ai("顺便问一句，这张为什么是考勤的？不答也行，我先照做了。")) + CMP)
ROWS = ["补卡失败先查班次缓存，再看接口", "审批单撤回后要清掉草稿缓存", "测试环境每周三 20:00 重置数据", "老弹窗的层级要手动加 10", "排班导出超过 500 行会超时", "收银的单先看支付渠道"]
t4 = phone(HOME + feed(card("这 6 件事也告诉全队？", "".join(
    f'<div class="row g10" style="min-height:48px;border-top:1px solid var(--hair);{"margin-top:10px" if i == 0 else ""}">{ck()}<span class="grow ell" style="font-size:14.5px;min-width:0">{t}</span>{I("edit",15,st="color:var(--text-3)")}</div>' for i, t in enumerate(ROWS))
    + btns(("先不", SEC), ("告诉全队（6）", PRI)), "现在只有你的 AI 知道")) + CMP)
t5 = phone(nav("工单", "TK-20871") + feed(
    f'<div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8" style="min-height:32px"><span style="display:flex;color:var(--ink-purple)">{I("book",16)}</span><span class="grow" style="font-size:14.5px;font-weight:600">这一轮带上了 2 件记住的事</span>{I("chevd",15,st="color:var(--text-3)")}</div>'
    + "".join(f'<div style="font-size:14px;line-height:1.5;padding:9px 0;border-top:1px solid var(--hair)">{t}<br><span class="f12 t3">{w}</span></div>' for t, w in [("撤回后要清掉草稿缓存", "周宁教的（已离开）"), ("新代码用 /v2/flow", "李娜教的")]) + '</div>', 104, 420, False),
    sheet("打回重修", fld("不要自己写日期选择，用组件库里现成的。", h=96)
          + f'<div class="row g10" style="margin-top:12px;min-height:44px">{ck()}<span style="font-size:15px;font-weight:600">以后修审批都这样</span></div>'
          + f'<button class="bigbtn" style="margin-top:10px;height:48px;background:var(--btn-danger-bg);color:#fff">打回</button>'))
t6 = phone(nav("账号", "个性化", link("保存")) + f'''<div class="pad" style="padding-top:4px">
  <div class="f14 t2" style="line-height:1.6;padding:0 4px">希望 AI 怎么跟你说话？只对你自己有效。</div>
  {fld("用中文回答，先说结论再讲过程，少用术语。<br>我管审批和考勤，不用从头介绍。", h=190)}
  <div class="f12 t3" style="text-align:right;margin-top:6px">36 / 1500</div>
  <div class="row g8 f13 t2" style="margin-top:12px;padding:12px 14px;border-radius:14px;background:var(--fill);line-height:1.55;align-items:flex-start">{I("lock",15,st="flex:none;margin-top:3px")}<span>不影响修单。想让全队都照着做的，在对话里说一句就行。</span></div>
</div>''')


# ---------- AI 记住的 ----------
def row(t, m, first=False):
    return (f'<div class="row g8" style="padding:11px 0;{"" if first else "border-top:1px solid var(--hair);"}min-height:44px;align-items:center"><div class="col grow" style="gap:3px;min-width:0"><span style="font-size:15px;line-height:1.5">{t}</span>'
            f'<span class="f12 t3">{m}</span></div><span style="display:flex;color:var(--text-3);flex:none">{I("more",17)}</span></div>')


MEM = [("补卡失败的单，代码在考勤", "分单时用 · 你教的 · 用在 5 张单上"), ("撤回后要清掉草稿缓存，不然再提交状态会错", "修审批时用 · 你教的 · 用在 7 张单上"), ("先给我看结论，再讲过程", "只有你 · 12 月 3 日"),
       ("正式环境只在工作日 10:00–17:00 发布", "全队都用 · 王敏教的 · 用在 31 张单上"), ("改动超过 3 个文件先问我", "只有你 · 12 月 9 日"), ("审批单的打印样式在 print.less", "修审批时用 · 周宁教的（已离开）")]
LIST = '<div class="dcard" style="margin:0;padding:3px 14px">' + "".join(row(a, b, i == 0) for i, (a, b) in enumerate(MEM)) + '</div>'
SRCH = f'<div class="search glass" style="margin:0;flex:none">{I("search",17)}<span>搜一搜</span></div>'
PEND = (f'<div class="dcard" style="margin:0;padding:14px;border-color:color-mix(in srgb,var(--orange) 40%,var(--stroke))"><div style="font-size:15px;line-height:1.5">老接口 /v1/flow 下个月下线，新代码用 /v2/flow</div>'
        f'<div class="f12 t3" style="margin-top:3px">以后修审批都这样？ · 李娜教的</div>{btns(("不对", SEC), ("对", PRI))}</div>')
TEACH = f'<div class="aicmp glass" style="bottom:34px"><span class="grow t3 ell">教它一句</span>{I("mic",17,st="color:var(--text-3)")}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'
r1 = phone(nav("话题和任务", "AI 记住的") + feed(SRCH + PEND + LIST, 100, 100, False) + TEACH)
r2 = phone(nav("话题和任务", "AI 记住的") + feed(SRCH + LIST, 100, 100, False), sheet("撤回后要清掉草稿缓存，不然再提交状态会错",
           f'<div class="f13 t3" style="margin-top:6px;line-height:1.6">修审批时用 · 你 11 月 28 日从 TK-20846 教的<br>近 60 天用在 7 张单上</div>'
           + btns(("删掉", SEC + ";color:var(--ink-red)"), ("改字", PRI), top=16) + '<div class="f12 t3" style="text-align:center;margin-top:10px">删了可以撤回</div>'))
r3 = phone(HOME + feed(ail("09:12") + ai("你好，我是 AI 同事。哪里不对，跟我说一句，或者贴张截图，我自己去找代码、修好给你看。")
                       + f'<div class="row g8" style="padding:12px 14px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair);min-height:48px"><span style="display:flex;color:var(--ink-purple)">{I("book",17)}</span><span class="grow" style="font-size:14.5px;font-weight:600">团队教过的 23 件事我都记得</span>{I("chevr",15,st="color:var(--text-3)")}</div>') + CMP)

board("m-teach", "移动端 · 教它一次", [(t1, "教它一次", "纠正一句就照做，做错了能撤销"), (t2, "改字 · 要别人点头", "点「改」打开"), (t3, "没说以后都这样", "只改这一张，问一句可以不答"),
                                (t4, "告诉全队", "平时攒下的，一周最多问一次"), (t5, "打回时顺手记", "默认不勾"), (t6, "个性化", "「我的账号」里进来")], 2756)
board("m-ai-memory", "移动端 · AI 记住的", [(r1, "AI 记住的", "一个列表；等你点头的排最前"), (r2, "点开一条", "能改能删，写清从哪来"), (r3, "新同事第一次打开", "不用自己从头教")])
