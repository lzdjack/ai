#!/usr/bin/env python3
"""SE2、SE3、SE7 说一句就行（06 §16.20.1 第 29～44 条；01 §10.21）：PC 四张。
① 新建工单只有一个输入框；② 新建工单的各种状态（12 格）；③ 在主对话里说一句就修；④ 连接器里管理员授权 AI 能看哪些代码。
外壳复用 shell_pc.py，零件在 se_parts.py。
用法：python3 scripts/gen-one-line.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page, ticket_list, avatar  # noqa: E402
from pages_pc import aside, ai_left, ai_line, chat_main_dim, p_connectors  # noqa: E402
from se_parts import btn, ck, note, head, field, foot, card, me, ai, one, shot, mono, chat, board, board_css  # noqa: E402

SAY = "补卡提交后一直转圈，没有提示。早上好几个人都这样。"


def orb(size=30):
    return f'<span class="orb" style="width:{size}px;height:{size}px;flex:none">{I("spark",int(size*.46),style="color:#fff")}</span>'


def spin(t, s=""):
    sub = f'<span class="f12 t3">{s}</span>' if s else ""
    return (f'<div class="row g10" style="padding:10px 13px;border-radius:12px;background:var(--fill)"><span class="cc-spinner" style="flex:none"></span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6">{t}</span>{sub}</div></div>')


def code(path, line, text):
    return (f'<div class="col g4" style="padding:9px 12px;border-radius:11px;background:var(--fill);min-width:0"><span class="mono f12 t3 ell">{path}:{line}</span>'
            f'<span class="mono f12 ell">{text}</span></div>')


# ---------- ① 新建工单 ----------
def p_new():
    overlay = f'''<!--OVERLAY--><div class="scrim"></div>
  <div class="dlg" style="left:50%;top:46%;width:600px;transform:translate(-50%,-50%);padding:22px 24px 18px">
    <div class="row g10">{orb(32)}<span class="f18 w7 grow">哪里不对？</span><span class="cc-close">{I("x",15,2.2)}</span></div>
    <div class="cc-textarea" style="height:auto;min-height:0;margin-top:14px;padding:13px 15px;border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo)">
      <div style="font-size:15px;line-height:1.7;min-height:78px">{SAY}</div>
      <div class="row g10" style="margin-top:10px">{shot("104px",68)}<span class="f12 t3 grow">也能直接粘贴截图，或把录屏拖进来</span>{I("mic",17,style="color:var(--text-3)")}{I("paperclip",17,style="color:var(--text-3)")}</div>
    </div>
    <div class="row g10" style="margin-top:16px"><span class="f13 t3 row g4" style="cursor:pointer">自己填更多{I("chevd",13)}</span><span class="grow"></span>
      <button class="cc-btn cc-btn-md cc-btn-pri" style="padding:0 22px">{I("arrowup",14,2.4)}交给 AI</button></div>
  </div>'''
    return ticket_list("20871") + chat_main_dim() + aside('') + overlay


# ---------- ② 各种状态 ----------
def at(ic, name, sub, bad=False, up=False):
    end = '<span class="f12 t3">64%</span>' if up else (f'<span class="f12 lnk w6">重试</span>' if bad else "")
    c = "red" if bad else "blue"
    return (f'<div class="row g8" style="padding:7px 10px;border-radius:11px;background:{"color-mix(in srgb,var(--red) 9%,transparent)" if bad else "var(--fill)"}"><span style="display:flex;color:var(--ink-{c})">{I(ic,15)}</span>'
            f'<div class="col grow" style="min-width:0"><span class="f13 w6 ell">{name}</span><span class="f12" style="color:{"var(--ink-red)" if bad else "var(--text-3)"}">{sub}</span></div>{end}<span style="display:flex;color:var(--text-3)">{I("x",13,2.2)}</span></div>')


def sel(k, v, ph=True):
    return (f'<div class="row g8"><span class="f13 t2" style="width:74px;flex:none">{k}</span><span class="cc-select cc-select-sm grow"><span class="cc-sel-val{" t3" if ph else ""}" style="{"font-weight:400" if ph else ""}">{v}</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></span></div>')


def pick(name, why, first=False):
    return (f'<div class="row g10" style="padding:9px 12px;border-radius:12px;border:1px solid var(--stroke);background:var(--glass-2)"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w7">{name}</span><span class="f12 t3 ell">{why}</span></div>'
            f'<span style="display:flex;color:var(--text-3)">{I("chevr",14)}</span></div>')


def p_states():
    g = '<span class="grow"></span>'
    s1 = (at("image", "补卡转圈.png", "428 KB · AI 能看到"), at("video", "操作过程.mov", "正在传", up=True), at("image", "报错.jpg", "没传上去：网断了", bad=True),
          f'<div class="row g8"><span class="f12 grow" style="color:var(--ink-red)">重试或去掉它，再交给 AI</span>{btn("交给 AI","pri",off=True)}</div>')
    s2 = (sel("代码在哪", "AI 自己找"), sel("多急", "AI 来定"), sel("谁来看结果", "林某（我）", False), sel("在哪复现", "测试环境", False), '<div class="f12 t3">都可以不填。你填了的，AI 不会改。</div>')
    s3 = (me(SAY), spin("在找代码", "看了 3 张相似的单，正在搜「补卡失败」"))
    s4 = (one("check", "green", "找到了，在考勤", "截图上的「补卡失败，请稍后重试」就写在这里"), code("src/attendance/patch.ts", 88, "message.error('补卡失败，请稍后重试')"),
          f'<div class="row g8"><span class="p-teal pill" style="height:24px">已经开始修</span>{g}<span class="f12 lnk w6">不是这里</span></div>')
    s5 = (one("check", "green", "先按考勤修了", "那句报错写在这里，相似的单 TK-20877 也在这里"),
          f'<div class="row g8" style="padding:9px 12px;border-radius:12px;border:1px solid var(--stroke);background:var(--glass-2)"><span class="f13 grow">审批里也有这句话</span>{btn("换成审批")}</div>',
          f'<div class="row g8"><span class="p-teal pill" style="height:24px">正在修</span>{g}<span class="f12 lnk w6">都不是</span></div>')
    s6 = (one("check", "green", "已经换到审批，重新开始修", "14:33 · 还是 M-105 这张单"), one("check", "green", "记住了，下次直接去审批", "提到「补卡失败」的单，代码在审批", '<span class="f12 lnk" style="flex:none">撤销</span>'))
    s7 = (one("check", "green", f"顺手把 {mono('attendance-web')} 接进来了", "这个分组你授权过「看和修」"),
          card(head(f"代码在 {mono('gate-sdk')}，要加进来吗？", "", "branch"), f'<div class="f12 t2" style="line-height:1.6">这个分组只授权了看。加进来以后，AI 能开分支、提合并请求；合并还是要人点。</div>',
               foot(btn("不是这个"), btn("加进来，开始修", "pri"))))
    s8 = (one("check", "green", "王敏看过了", "14:52"), one("clock", "blue", "在修了", "修好会通知你，你不用做什么"))
    s9 = (note("考勤、审批都查了，没找到。可能名字不一样，也可能是你没有权限", "orange", "search"), f'<div class="cc-input row g8" style="height:36px;padding:0 12px">{I("search",14,style="color:var(--text-3)")}<span class="f13 t3">说一句，或者搜代码的名字</span></div>',
          f'<div class="row g8">{btn("考勤")}{btn("审批")}{btn("OKR")}{g}{btn("请王敏看看","pri")}</div>')
    s10 = (note("今天找代码的额度用完了，明天恢复", "orange", "clock"), '<div class="f13 t2" style="line-height:1.6">你直接选一个，现在就能开始修：</div>', f'<div class="row g8">{btn("考勤")}{btn("审批")}{btn("OKR")}{btn("其他…")}</div>',
           note('还没设置模型，AI 找不了。<span class="lnk w6">去设置 ›</span>', 'orange', 'alert'))
    row = lambda who, gr, st, t, d, c="": f'<div class="r10" style="background:var(--glass-2)">{avatar(who, gr, st)}<div class="grow" style="min-width:0"><div class="t10 ell">{t}</div><div class="d10 ell" style="margin-top:3px{";color:var(--ink-" + c + ")" if c else ""}">{d}</div></div></div>'
    s11 = (row("林某", "#FFC9A8,#F08F7A", "teal", "补卡提交后一直转圈", "在找代码"), row("王芳", "#7FB2FF,#4C7DF0", "teal", "打卡页白屏", "先按考勤修了"), row("张伟", "#9EDB9A,#4FB06A", "orange", "工资调了页面不显示", "没找到代码 · 点开告诉它", "orange"))
    s12 = (f'<div class="col g6" style="align-items:flex-end"><div class="me" style="font-size:13.5px;max-width:86%">{SAY}</div><div class="row g8">{shot("92px",58)}{shot("92px",58,True)}</div><span class="f12 t3">林某 · 14:02</span></div>',
           f'<div class="card row g10" style="padding:10px 14px">{orb(24)}<span class="f13 w6 grow">正在修</span><span class="f12 t3">已 3 分钟</span></div>')
    return board(("带截图和录屏", "传失败的单独重试", *s1), ("点开「自己填更多」", "全都可以不填", *s2), ("在找代码", "一般几十秒", *s3),
                 ("找到了", "写清凭什么，直接开修", *s4), ("拿不准，先修", "先按最像的修，不停下来问", *s5), ("换了地方", "单号不变，下次记得", *s6),
                 ("代码还没接进来", "授权过的不问，没授权的问管理员", *s7), ("没找到", "没权限和没有，说同一句话", *s9), ("请人来看", "提单的人看得到进度", *s8),
                 ("额度用完、没设置模型", "不耽误开修", *s10), ("工单列表里", "走到哪都是一行", *s11), ("工单开头", "就是你说的那句话", *s12))


# ---------- ③ 主对话里说一句就修 ----------
def p_say():
    step = lambda t, s, last=False, on=False: (f'<div class="tlx"><div class="rail"><span class="bul" style="background:var(--{"teal" if on else "green"})"></span>{"" if last else "<i></i>"}</div>'
                                               f'<div style="padding-bottom:{0 if last else 9}px"><div class="f13 w6">{t}</div><div class="f12 t3" style="line-height:1.5">{s}</div></div></div>')
    done = f'''<div class="card" style="padding:14px 16px"><div class="col g10">
      <div class="row g8"><span class="f14 w7 grow">补卡提交后一直转圈</span><span class="pill p-teal" style="height:24px">正在修</span></div>
      {code("src/attendance/patch.ts", 88, "message.error('补卡失败，请稍后重试')")}
      <div class="f13 t2" style="line-height:1.6">代码在考勤：你截图上的那句提示就写在这里，周宁也教过「补卡失败的单，代码在考勤」。</div>
      {foot(btn("不是这里"), btn("看这张单 ›"), left="M-105")}</div></div>'''
    main = chat("说一句，它自己去找代码、修好", f'''<div class="col g6" style="align-items:flex-end">{shot("150px",92)}<div class="me" style="font-size:14px;padding:10px 15px;max-width:80%">补卡提交后一直转圈，修一下</div></div>
    {ai_line("AI 同事 · 14:02")}
    {ai("找到了，已经开始修。修好了给你看结果，大概要十几分钟。")}
    {done}
    {me("顺便把 Jira 上那几个补卡的也一起看看")}
    {ai_line("AI 同事 · 14:04")}
    {ai("有 3 张。2 张和这个是同一个原因，一起修；还有 1 张说的是补班次，我单独看。")}''')
    right = aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini">这张单走到哪了</div>{step("听懂了","补卡接口报错后没有收起转圈")}{step("找到代码","考勤 · 用了 21 秒")}{step("正在修","先复现，再改，再自己测", on=True)}{step("给你看结果","你点头才合并", True).replace("var(--green)","var(--text-3)")}</div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">用上了记住的</div><div class="f13" style="line-height:1.6">补卡失败的单，代码在考勤<br><span class="f12 t3">周宁教的</span></div></div>')
    return ai_left("主对话").replace("今天 14:32 · 等你确认 1 张卡", "今天 14:04 · 在修 3 张单") + main + right


# ---------- ④ AI 能看哪些代码 ----------
def p_scope():
    radio = lambda on, t, s: (f'<div class="row g10" style="padding:12px 14px;border-radius:13px;align-items:flex-start;border:1px solid {"color-mix(in srgb,var(--blue) 45%,transparent)" if on else "var(--stroke)"};background:{"color-mix(in srgb,var(--blue) 7%,var(--glass-2))" if on else "var(--glass-2)"}">'
                              f'<span class="cc-radio{" is-checked" if on else ""}" style="margin-top:1px"></span><div class="col grow" style="gap:2px"><span class="f14 w6">{t}</span><span class="f12 t3" style="line-height:1.5">{s}</span></div></div>')
    def grp(lv, n, c):
        """lv：0 没选，1 只看，2 看和修"""
        seg = "".join(f'<span{" class=\"on\"" if lv == i else ""}>{t}</span>' for i, t in [(1, "只看"), (2, "看和修")])
        right = f'<div class="cc-seg cc-seg-sm" style="flex:none">{seg}</div>' if lv else ""
        return f'<div class="row g10" style="height:44px;border-top:1px solid var(--hair)">{ck(bool(lv))}<span class="f13 w6{"" if lv else " t2"}">{n}</span><span class="f12 t3 grow">{c} 个仓库</span>{right}</div>'

    overlay = f'''<!--OVERLAY--><div class="scrim"></div>
  <div class="dlg" style="left:50%;top:50%;width:560px;transform:translate(-50%,-50%);padding:22px 24px 18px">
    <div class="row g10"><div class="col grow" style="gap:2px"><span class="f18 w7">AI 能看哪些代码</span><span class="f12 t3">公司 GitLab</span></div><span class="cc-close">{I("x",15,2.2)}</span></div>
    <div class="col g8" style="margin-top:16px">
      {radio(False, "只看已经接进来的", "现在有 12 个仓库")}
      {radio(True, "这几个分组", "新来的单，AI 自己去这里面找代码在哪")}
    </div>
    <div style="margin:10px 0 0 34px"><div class="cc-input row g8" style="height:34px;padding:0 10px;margin-bottom:6px">{I("search",13,style="color:var(--text-3)")}<span class="f12 t3">搜分组</span></div>
      {grp(1,"前端",64)}{grp(2,"人事与考勤",23)}{grp(0,"基础设施",41)}{grp(0,"算法",18)}</div>
    <div class="row g8 f12 t2" style="margin-top:14px;padding:10px 12px;border-radius:12px;background:var(--fill);line-height:1.6;align-items:flex-start">{I("shield",14,style="flex:none;margin-top:2px")}<span>看和修：AI 找到了就自己接进来修，不用再问你。合并和发布照旧要人点。</span></div>
    <div class="row g10" style="margin-top:16px"><span class="f12 t3 grow">选了 2 个分组，87 个仓库</span>{btn("取消")}{btn("保存","pri")}</div>
  </div>'''
    return p_connectors() + overlay


(OUT / "pc-one-line.html").write_text(page("新建工单 · 说一句", "chat", p_new()), encoding="utf-8")
(OUT / "pc-one-line-states.html").write_text(board_page("新建工单 · 说一句 · 各种状态", p_states(), board_css(1240)), encoding="utf-8")
(OUT / "pc-ai-say.html").write_text(page("AI 同事 · 说一句就修", "ai", p_say()), encoding="utf-8")
(OUT / "pc-ai-read.html").write_text(page("连接器 · AI 能看哪些代码", "set", p_scope()), encoding="utf-8")
print("→ pc-one-line / pc-one-line-states / pc-ai-say / pc-ai-read")
