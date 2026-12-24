#!/usr/bin/env python3
"""SE1 记忆、共用经验与学到的草稿（06 §16.20；01 §10.20）：PC 四张。
① 在主对话里教它一次；② 教它一次的各种状态（12 格）；③ Skills → 学到的草稿；④ 学到的草稿的各种状态（9 格）。
外壳复用 shell_pc.py，左栏和收成一行的卡复用 pages_pc.py。
用法：python3 scripts/gen-learning.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page  # noqa: E402
from pages_pc import aside, ai_left, ai_line, ai_done, skills_left, SK_BG  # noqa: E402

FADE = "-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 36px);mask-image:linear-gradient(0deg,transparent 0,#000 36px)"


def btn(t, kind="sec", off=False):
    return f'<button class="cc-btn cc-btn-sm cc-btn-{kind}"{" disabled style=\"opacity:.45\"" if off else ""}>{t}</button>'


def ck(on=True, off=False, top=0):
    return f'<span class="cbx{" on" if on else ""}" style="flex:none;margin-top:{top}px{";opacity:.4" if off else ""}">{I("check",12,3) if on else ""}</span>'


def who(only_me=False):
    return (f'<div class="cc-seg cc-seg-sm" style="flex:none"><span{"" if only_me else " class=\"on\""}>全队</span>'
            f'<span{" class=\"on\"" if only_me else ""}>只有我</span></div>')


def note(t, tone="orange", ic="alert"):
    return (f'<div class="row g6 f12" style="padding:8px 11px;border-radius:10px;line-height:1.5;align-items:flex-start;color:var(--ink-{tone});'
            f'background:color-mix(in srgb,var(--{tone}) 11%,transparent)">{I(ic,13,2.2,style="flex:none;margin-top:2px")}<span class="grow">{t}</span></div>')


def head(title, meta="24 小时内有效"):
    return (f'<div class="row g8"><span class="ic-box" style="width:26px;height:26px;border-radius:8px;background:{SK_BG}">{I("book",13)}</span>'
            f'<span class="f14 w7 grow ell">{title}</span><span class="f12 t3" style="flex:none">{meta}</span></div>')


def item_ticket(ref, a, b, on=True, off=""):
    sub = f'<span class="f12" style="color:var(--ink-orange)">{off}</span>' if off else f'<span class="f12 t3">现在在「{a}」</span>'
    return (f'<div class="row g10" style="align-items:flex-start;padding:10px 0;border-top:1px solid var(--hair)">{ck(on, bool(off))}'
            f'<div class="col grow" style="gap:2px;min-width:0"><span class="f13 w6{" t3" if off else ""}">把 {ref} 改到「{b}」</span>{sub}</div></div>')


def item_lesson(text, use, when, tone="green", only_me=False, focus=False):
    ring = "border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo,color-mix(in srgb,var(--blue) 22%,transparent));" if focus else ""
    return (f'<div class="row g10" style="align-items:flex-start;padding:10px 0;border-top:1px solid var(--hair)">{ck(top=5)}'
            f'<div class="col g8 grow" style="min-width:0"><div class="row g8"><span class="f13 w6 grow">以后也这样</span>{who(only_me)}</div>'
            f'<div class="cc-textarea" style="height:auto;min-height:0;padding:8px 11px;font-size:13px;line-height:1.55;{ring}">{text}</div>'
            f'<div class="col g4 f12"><span class="t2">{use}</span><span style="color:var(--ink-{tone});font-weight:600">{when}</span></div></div></div>')


def card(*body, foot, tone="purple"):
    return (f'<div class="card" style="padding:14px 16px;border-color:color-mix(in srgb,var(--{tone}) 38%,var(--stroke))">'
            f'<div class="col" style="gap:8px">{"".join(body)}</div><div class="row g8" style="padding-top:10px;border-top:1px solid var(--hair)">{foot}</div></div>')


def me(t):
    return f'<div class="row" style="justify-content:flex-end"><div class="me" style="font-size:14px;padding:10px 15px;max-width:76%">{t}</div></div>'


def ai(t):
    return f'<div class="f14" style="line-height:1.65">{t}</div>'


COMPOSER = f'''<div style="padding:6px 40px 18px"><div class="gbord row g10" style="height:54px;padding:0 7px 0 18px"><span class="f14 t3 grow">跟 AI 同事说：查单、改代码、发测试…</span>{I("mic",17,style="color:var(--text-3)")}{I("paperclip",17,style="color:var(--text-3)")}<span class="snd ai" style="width:40px;height:40px;border-radius:13px">{I("arrowup",17,2.4)}</span></div></div>'''


# ---------- ① 教它一次 ----------
def p_teach():
    c = card(head("改这一张，以后也照做", "14:32 · 24 小时内有效"),
             item_ticket("TK-20915", "审批", "考勤"),
             item_lesson("补卡失败的单归考勤，就算是从审批页面点进去的。", "谁会用到：团队同事给全队分诊时", "你能管这两个项目，确认后马上生效"),
             foot=f'<span class="row g6 f12 grow" style="color:var(--ink-purple)">{I("spark",12)}照你刚说的写，字可以改</span>{btn("取消")}{btn("确认","pri")}')
    main = f'''<main class="glass pn grow" style="min-width:0">
  <div class="row g10" style="padding:14px 22px 12px;border-bottom:1px solid var(--hair)"><span class="orb" style="width:32px;height:32px">{I("spark",15,style="color:#fff")}</span>
    <div class="col grow" style="gap:1px"><span class="f16 w7">主对话</span><span class="f12 t3">教过一次，全队都会</span></div></div>
  <div class="col g12 grow" style="padding:10px 40px 8px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 28px);mask-image:linear-gradient(180deg,transparent 0,#000 28px)">
    {me("今天新进的单分得怎么样？")}
    {ai_line("AI 同事 · 14:30")}
    {ai("今天进了 6 张，都分好了：审批 4 张，考勤 2 张。TK-20915 我分到了审批，是从审批页面点进来的，不太确定。")}
    {me("TK-20915 你关联错了，应该归考勤。补卡失败的都归考勤。")}
    {ai_line("AI 同事 · 14:32")}
    {ai("明白，这张改到考勤。你说的是一条以后都用得上的规矩，要不要一起记下来？")}
    {c}
  </div>
  {COMPOSER}
</main>'''
    kv = lambda k, v: f'<div class="kv2"><span class="t2">{k}</span><span class="f13 w6">{v}</span></div>'
    right = aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini">这条会用在哪</div>{kv("团队同事分诊", "每张新单")}{kv("同事问 AI", "照样带上")}'
        f'<div class="f12 t3" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--hair);line-height:1.55">别人不用再教一遍，新同事也一样。</div></div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">什么留给自己</div><div class="f13 t2" style="line-height:1.6">「先说结论」这类个人习惯。在卡上选「只有我」，或者直接写进「设置 → 我的账号 → 个性化」。</div></div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">最近教过的</div>'
        + "".join(f'<div class="row g8" style="padding:7px 0;align-items:flex-start"><span style="display:flex;color:{c2};margin-top:2px">{I(ic,13,2.4)}</span><span class="f13 grow" style="line-height:1.45">{t}<br><span class="f12 t3">{s}</span></span></div>'
                  for ic, c2, t, s in [("check", "var(--ink-green)", "撤回后要清掉草稿缓存", "全队在用 · 带进 7 张单"), ("clock", "var(--ink-orange)", "收银组的单先看支付渠道", "等王敏批准")])
        + f'<div class="f12 lnk" style="margin-top:6px;font-weight:500">看全部 ›</div></div>')
    return ai_left("主对话") + main + right


def share_card():
    return (f'<div class="card" style="padding:14px 16px">{head("你教过的 6 条，给全队用？", "一周最多问一次")}'
             f'<div class="f12 t3" style="margin:6px 0 8px;line-height:1.55">现在只有你的 AI 会带上。给出去以后，新来的同事第一天就用得上。</div>'
             + "".join(f'<div class="row g10" style="padding:8px 0;border-top:1px solid var(--hair)">{ck(on)}<span class="f13 grow ell{"" if on else " t3"}">{t}</span><span class="tag tg-n" style="height:20px">{p}</span><span class="f12 t3">改</span></div>'
                       for t, p, on in [("补卡失败先查班次缓存，再看接口", "考勤", True), ("审批单撤回后要清掉草稿缓存", "审批中心", True), ("测试环境每周三 20:00 重置数据", "全团队", True), ("张伟提的单通常在 Safari 上复现", "审批中心", False)])
             + f'<div class="f12 t3" style="padding:8px 0;border-top:1px solid var(--hair)">还有 2 条 · 展开</div>'
             f'<div class="row g8" style="padding-top:10px;border-top:1px solid var(--hair)"><span class="grow f12 t3">去掉的以后不再问</span>{btn("先不")}{btn("给全队用（5）","pri")}</div></div>')


# ---------- 各种状态的画板 ----------
def board_css(h):
    return f'''.root{{height:{h}px;padding:22px 28px;box-sizing:border-box}}
.sg{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);gap:18px 18px;width:100%;height:100%}}
.et{{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}}.el{{display:flex;align-items:baseline;gap:8px;padding:0 4px;min-width:0}}
.el .no{{width:20px;height:20px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}}
.el b{{font-size:14.5px;flex:none}}.el em{{font-style:normal;font-size:12px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.ep{{flex:1;min-height:0;border-radius:20px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:11px;padding:14px 16px}}'''


def tile(no, name, when, *body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{"".join(body)}</section></div>'


def one(ic, c, t, s, right=""):
    """做完以后一行一项"""
    return (f'<div class="row g8" style="padding:9px 12px;border-radius:12px;background:var(--fill);align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:2px">{I(ic,14,2.6)}</span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6" style="line-height:1.45">{t}</span><span class="f12 t3" style="line-height:1.5">{s}</span></div>{right}</div>')


def p_teach_states():
    cancel = '<span class="grow"></span>' + btn("取消")
    s1 = (one("check", "green", "TK-20915 已改到「考勤」", "14:33"), one("check", "green", "记下了，全队马上能用", "补卡失败的单归考勤 · 不对的话在「记忆与规则」里停用"))
    s2 = (one("check", "green", "TK-20915 已改到「考勤」", "14:33"), one("clock", "orange", "记下了，等王敏批准", "批准前只有你的 AI 会带上"))
    s3 = (card(head("改这一张，以后也照做"), item_ticket("TK-20871", "审批", "考勤", False, "已经开修，不能换项目"),
               item_lesson("补卡失败的单归考勤。", "谁会用到：团队同事分诊时", "确认后马上生效"), foot=cancel + btn("确认", "pri")),)
    s4 = (me("这张应该归考勤"), ai("好。为什么该归考勤？说一句，我以后就照这个判断。"),
          f'<div class="row g8">{btn("就这一张")}<span class="f12 t3">选它就只改这张，不记</span></div>')
    s5 = (card(head("已经有一条很像的"), f'<div class="col g4" style="padding-top:8px;border-top:1px solid var(--hair)"><span class="f12 t3">现在这条 · 李娜教的</span><span class="f13 t2">补卡相关的单归审批</span></div>',
               item_lesson("补卡失败的单归考勤。", "确认后换掉李娜那条，李娜会收到通知", "确认后马上生效"), foot=cancel + btn("换掉旧的", "pri")),)
    s6 = (card(head("记一条审批中心的经验"), note("这一轮读过原单正文，写的人在公司外面。确认后先待批，看过原话再生效"),
               item_lesson("老接口 /v1/flow 下个月下线。", "谁会用到：修审批的每一单", "提交后等批准", "orange"), foot=cancel + btn("提交", "pri")),)
    s7 = (card(head("记一条"), item_lesson("先说结论，再讲过程。", "只有你的 AI 会带上，修单时不带", "确认后马上生效", only_me=True), foot=cancel + btn("确认", "pri")),)
    s8 = (f'<span class="f15 w7">打回 TK-20871 第 2 轮</span>', '<div class="cc-textarea" style="height:auto;min-height:0;padding:9px 12px;font-size:13px;line-height:1.55">不要自己写日期选择，用组件库里现成的。</div>',
          f'<div class="row g8" style="align-items:flex-start">{ck()}<div class="col grow" style="gap:1px"><span class="f13 w6">记成「审批中心」的经验</span><span class="f12 t3">以后修审批的每一单都带上，不用再打回一次</span></div></div>',
          f'<div class="row g8"><span class="grow"></span>{btn("取消")}{btn("打回重修","danger-solid")}</div>')
    s9 = (f'<div class="row g8"><span class="f14 w7 grow">第 3 轮 · 开始修</span><span class="f12 t3">15:10</span></div>',
          f'<div class="card" style="padding:10px 14px"><div class="row g8"><span style="display:flex;color:var(--ink-purple)">{I("book",14)}</span><span class="f13 w6 grow">带上了 3 条经验</span><span style="display:flex;color:var(--text-3)">{I("chevd",13)}</span></div>'
          + "".join(f'<div class="f13 t2" style="padding:7px 0 0;line-height:1.5">{t} <span class="f12 t3">· {w}</span></div>' for t, w in [("日期选择用组件库里现成的", "你教的"), ("撤回后要清掉草稿缓存", "周宁教的"), ("新代码用 /v2/flow", "全团队")]) + '</div>',
          '<div class="f12 t3" style="line-height:1.55">换谁来修，带的都是这 3 条。</div>')
    s11 = (f'<div class="col g8" style="align-items:center;text-align:center"><span class="orb" style="width:46px;height:46px">{I("spark",21,style="color:#fff")}</span><span class="f18 w7">你好，陈晨</span><span class="f13 t2">查单、改代码、发测试，直接说就行</span></div>',
           f'<div class="row g8" style="padding:11px 13px;border-radius:12px;background:color-mix(in srgb,var(--blue) 8%,transparent)"><span style="display:flex;color:var(--ink-blue)">{I("book",15)}</span><span class="f13 grow" style="line-height:1.55">已经带上团队的 23 条经验、5 份 Skill</span><span class="f12 lnk" style="flex:none">看一眼</span></div>')
    s12 = ('<span class="f15 w7">个性化</span>', '<div class="cc-textarea is-error" style="height:auto;min-height:0;padding:9px 12px;font-size:13px;line-height:1.55">先说结论。测试账号 test01 / 密码 abc12345</div>',
           note("里面像是有密码，没有保存。去掉以后再存", "red"), f'<div class="row g8"><span class="f12 t3 grow">写的内容还在</span>{btn("保存","pri")}</div>')
    return '<div class="sg">' + "".join([
        tile(1, "做完了", "两项都成", *s1), tile(2, "没有批准权限", "单子照改，经验待批", *s2), tile(3, "已经开修", "只记以后的，这张不动", *s3),
        tile(4, "没说原因", "先问一句再出卡", *s4), tile(5, "和旧的冲突", "给看旧的，再换掉", *s5), tile(6, "读过外部内容", "确认只算提交", *s6),
        tile(7, "选「只有我」", "个人习惯不给别人", *s7), tile(8, "打回时顺手记", "默认不勾", *s8), tile(9, "工单页", "这一轮带了哪几条", *s9),
        tile(10, "一次给全队用", "攒满 5 条或满一周出一张", share_card()), tile(11, "新同事第一次打开", "什么都不用设置", *s11), tile(12, "个性化没存上", "我的账号里", *s12)]) + '</div>'


# ---------- ③ 学到的草稿 ----------
def drow(name, why, tag, tone, on=False, ic="layers"):
    st = 'background:linear-gradient(180deg,var(--btn-pri-bg),var(--btn-pri-active));color:#fff;box-shadow:0 8px 18px -10px color-mix(in srgb,var(--btn-pri-bg) 88%,transparent)' if on else ''
    tg = f'<span class="tag" style="background:rgba(255,255,255,.22);color:#fff">{tag}</span>' if on else f'<span class="tag tg-{tone}">{tag}</span>'
    return (f'<div class="row g10" style="padding:10px;border-radius:14px;align-items:flex-start;margin-top:2px;{st}"><span class="ic-box" style="width:32px;height:32px;background:{SK_BG}">{I(ic,16,2)}</span>'
            f'<div class="col grow" style="min-width:0"><div class="row g6"><span class="t10 ell grow">{name}</span>{tg}</div><span class="f12" style="opacity:.72;margin-top:3px;line-height:1.45">{why}</span></div></div>')


def diff(rows):
    return "".join(f'<div class="cl{" add" if t=="add" else " del" if t=="del" else ""}" style="line-height:24px"><span class="n">{n}</span><span class="s">{"+" if t=="add" else "−" if t=="del" else ""}</span>'
                   f'<span class="c" style="padding-left:4px;white-space:normal;{"color:var(--ink-purple);font-weight:600" if t=="h" else ""}">{c}</span></div>' for n, c, t in rows)


def p_learned():
    left = skills_left(tab=1, items='<div class="g10h">等你看<span>3</span></div>'
                       + drow("改：收单分诊", "归错项目被改了 3 次", "变好", "g", True) + drow("改：复用表单组件", "「没复用现有组件」打回 2 次", "还没验证", "o")
                       + drow("经验：考勤", "复测没过 2 次，原因一样", "一句话", "n", ic="book")
                       + '<div class="g10h">看过的<span>2</span></div>' + drow("改：页面交互回归", "王敏 12 月 20 日采用", "已采用", "n") + drow("经验：审批中心", "你说只是那一张的问题", "没采用", "n", ic="book")
                       + '<div class="f12 t3" style="padding:12px 10px 0;line-height:1.6">同一类问题被纠正 2 次，AI 就起草一份。没人点「采用」就不生效。</div>')
    ev = "".join(f'<div class="row g10" style="padding:8px 0;border-top:1px solid var(--hair)"><span class="mono f12 lnk" style="width:76px;flex:none">{a}</span><span class="f13 grow ell">{b}</span><span class="f12 t3" style="flex:none">{c}</span></div>'
                 for a, b, c in [("TK-20915", "「补卡失败的都归考勤」", "你 · 今天 14:32"), ("TK-20902", "「班次的事归考勤，跟审批没关系」", "李娜 · 昨天"), ("TK-20877", "审批 → 考勤，没写原因", "王敏 · 12 月 21 日")])
    dl = diff([("11", "## 归哪个项目", "h"), ("12", "先看单子写的页面属于哪个项目。", ""), ("13", "从审批页面点进来的，归审批。", "del"),
               ("13", "从审批页面点进来的，再看问题出在哪一步：", "add"), ("14", "- 补卡、班次、排班出错，归考勤。", "add"), ("15", "- 审批流、撤回、抄送出错，归审批。", "add"), ("16", "两个项目都像时标「不太确定」，写明原因。", "")])
    main = f'''<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><span class="ic-box" style="width:40px;height:40px;border-radius:11px;background:{SK_BG}">{I("layers",20,2)}</span>
  <div class="col grow" style="min-width:0"><h1>收单分诊 · 学到的改法</h1><div class="f12 t3" style="margin-top:2px">从 3 次纠正里来 · 今天 14:40 起草 · 采用后成为 v3</div></div>
  <span class="btn2 a-sec" style="background:var(--fill)">不用</span><span class="btn2" style="background:var(--btn-pri-bg);color:#fff">采用</span></div></header>
<div class="col g12 grow" style="padding:16px 22px;min-height:0;overflow:hidden">
  <div class="card" style="padding:12px 16px 6px"><div class="row g8" style="margin-bottom:6px"><span class="sec grow">为什么要改</span><span class="f12 t3">点单号看原单</span></div>
    <div class="f13 t2" style="line-height:1.6;margin-bottom:8px">补卡失败的单从审批页面点进来，被分到审批，三次都被人改到考勤。</div>{ev}</div>
  <div class="col grow" style="min-height:0"><div class="row g8"><span class="sec grow">改了哪几行</span><span class="f12 t3">+3 −1 · 点进去能直接改</span><span class="cc-seg cc-seg-xs"><span class="on">只看改动</span><span>完整正文</span></span></div>
    <div class="code" style="margin-top:8px;border-radius:14px;background:var(--glass-2);border:1px solid var(--stroke);padding:8px 0;font-size:12.5px">{dl}</div></div>
</div></main>'''
    kv = lambda k, v, c="var(--text)": f'<div class="kv2"><span class="t2">{k}</span><span class="f13 w6" style="color:{c}">{v}</span></div>'
    right = aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini row g6"><span class="grow">拿以前的单试过</span><span class="tag tg-g" style="height:20px">变好</span></div>'
        f'{kv("出错的 3 张", "3 张都对了", "var(--ink-green)")}{kv("另外 10 张", "和原来一样")}'
        f'<div class="f12 t3" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--hair);line-height:1.55">只在后台比，没有动这些单。<br><span class="lnk" style="font-weight:500">再试一次</span></div></div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">采用以后</div><div class="f13 t2" style="line-height:1.6">下一张新单开始，全队都照 v3 分诊。旧版本留着，随时能换回去。</div></div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini row g6"><span class="grow">怎么学</span><span class="f12 lnk" style="font-weight:500">改</span></div>'
        f'{kv("从反馈里学", "开着")}{kv("同类纠正几次起草", "2 次")}{kv("每天最多起草", "3 份")}'
        f'<div class="f12 t3" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--hair);line-height:1.55">只看打回、改分诊、复测没过这些明确的反馈，不翻大家的对话。</div></div>')
    return left + main + right


def p_learned_states():
    def dr(name, sub, tag, tone, *body, foot=""):
        f = f'<div class="row g8">{foot}</div>' if foot else ""
        return (f'<div class="row g10"><span class="ic-box" style="width:32px;height:32px;background:{SK_BG}">{I("layers",16,2)}</span><div class="col grow" style="gap:1px;min-width:0"><span class="f14 w7 ell">{name}</span><span class="f12 t3 ell">{sub}</span></div>'
                f'<span class="tag tg-{tone}">{tag}</span></div>{"".join(body)}{f}')
    p = lambda t: f'<div class="f13 t2" style="line-height:1.6">{t}</div>'
    g = '<span class="grow"></span>'
    empty = lambda ic, t, s, b="": f'<div class="col g8" style="align-items:center;text-align:center"><span class="ic-box" style="width:44px;height:44px;border-radius:13px;background:{SK_BG}">{I(ic,21,2)}</span><span class="f15 w7">{t}</span><span class="f13 t2" style="line-height:1.6">{s}</span>{b}</div>'
    s1 = dr("改：复用表单组件", "「没复用现有组件」打回 2 次", "还没验证", "o", p("修单用的要真的修几张才比得出来，页面上不能试。可以先只在一个项目里用，看看再说。"), foot=g + btn("不用") + btn("先用在审批", "pri"))
    s2 = dr("改：收单分诊", "归错项目被改了 3 次", "变差", "r", note("出错的 3 张对了，另外 10 张里有 2 张变错：TK-20840、TK-20851", "red"), foot=g + btn("不用") + btn("仍然采用"))
    s3 = dr("改：收单分诊", "照 v2 起草的", "要更新", "o", note("王敏刚发布了 v3，这份是照 v2 写的。照新版再起草一次才能采用"), foot=g + btn("不用") + btn("照 v3 再起草", "pri"))
    s4 = dr("改：收单分诊", "从 3 次纠正里来", "变好", "g", note("能管这个项目的人才能采用", "blue", "lock"), foot=g + btn("不用", off=True) + btn("采用", "pri", off=True))
    s5 = empty("layers", "还没学到什么", "同一类问题被纠正 2 次，AI 会起草一份放在这里。<br>想让它马上记住，在对话里直接教。")
    s6 = empty("spark", "还没连上 AI", "起草要用到模型。连上以后，攒着的反馈会接着起草。", f'<div class="row" style="margin-top:4px">{btn("去连接 AI","pri")}</div>')
    s7 = note("今天的额度用完了，还有 2 份明天接着起草", "blue", "clock") + dr("改：复用表单组件", "14:20 起草失败 · 模型没有回答", "没写成", "r", foot=g + btn("不用") + btn("再试一次", "pri"))
    s8 = dr("旧版弹窗规范", "60 天没用过 · 没有地方在用", "没在用", "n", p("留着不影响修单，只是列表会变长。归档以后还能找回来。"), foot=g + btn("留着") + btn("归档", "pri"))
    s9 = dr("审批中心", "修单时能选的 Skill", "36 份", "o", note("AI 每次最多看 30 份的用途，排在后面的 6 份看不到。合并相近的，或停用不用的"), foot=g + btn("看是哪 6 份", "pri"))
    return '<div class="sg">' + "".join([
        tile(1, "还没验证", "改的是修单用的", s1), tile(2, "试过变差了", "再点一次才采用", s2), tile(3, "原来那份更新了", "不能直接盖掉", s3),
        tile(4, "没有权限", "看得到，点不了", s4), tile(5, "还没有草稿", "第一次进来", s5), tile(6, "没连上 AI", "不起草，反馈照样攒", s6),
        tile(7, "额度用完 / 没写成", "明天接着来", s7), tile(8, "长期没用", "只提醒，不自动删", s8), tile(9, "一个项目太多份", "在项目设置里提醒", s9)]) + '</div>'


for name, title, sel, body in [("teach", "AI 同事 · 教它一次", "ai", p_teach()), ("learned", "Skills · 学到的草稿", "sk", p_learned())]:
    (OUT / f"pc-{name}.html").write_text(page(title, sel, body), encoding="utf-8")
(OUT / "pc-teach-states.html").write_text(board_page("AI 同事 · 教它一次 · 各种状态", p_teach_states(), board_css(1720)), encoding="utf-8")
(OUT / "pc-learned-states.html").write_text(board_page("Skills · 学到的草稿 · 各种状态", p_learned_states(), board_css(860)), encoding="utf-8")
print("→ pc-teach / pc-teach-states / pc-learned / pc-learned-states")
