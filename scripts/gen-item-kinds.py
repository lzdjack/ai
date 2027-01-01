#!/usr/bin/env python3
"""AL7a 事项的种类（10 §8.5、§8.7、§8.9）：在列表的筛选里选种类、加一种、改一种。
PC 三张：筛选里选种类（管理员看得到「改」和「加一种」）；改一种的弹窗；各种状态。
手机一板四屏：筛选里选种类、加一种、改一种、删除前的确认。
外壳复用 shell_pc.py、shell_m.py，控件用组件库 .cc-*。
用法：python3 scripts/gen-item-kinds.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402
from shell_pc import I, board_page, composer, page, ticket_head, ticket_list  # noqa: E402

CHEV = f'<span class="cc-sel-caret">{I("chevd",13)}</span>'
CSS = '''
.kno{font-size:11.5px;color:var(--text-3);font-variant-numeric:tabular-nums;flex:none}
.kpen{width:24px;height:24px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;color:var(--text-3);flex:none}
.kinfo{border-radius:12px;background:var(--glass-2);border:1px solid var(--hair);padding:0 14px}
.kinfo>div{display:flex;align-items:center;gap:10px;min-height:40px;font-size:12.5px}.kinfo>div+div{border-top:1px solid var(--hair)}
'''


def field(name, ctl, help_="", err="", st=""):
    tail = f'<div class="cc-field-err">{I("alert",12)}{err}</div>' if err else f'<div class="cc-field-help">{help_}</div>' if help_ else ""
    return f'<div class="cc-field" style="{st}"><div class="cc-field-hd"><span>{name}</span></div>{ctl}{tail}</div>'


def inp(v, cls="", ph=False):
    return f'<div class="cc-input {cls}"><span class="grow{" cc-placeholder" if ph else ""}">{v}</span></div>'


def area(v, ph=False, h=64):
    return f'<div class="cc-textarea" style="height:{h}px;box-sizing:border-box;line-height:1.6{";color:var(--text-3)" if ph else ""}">{v}</div>'


def sel(v):
    return f'<div class="cc-select"><span class="cc-sel-val">{v}</span><span class="cc-sel-sp"></span>{CHEV}</div>'


def warn(t):
    return f'<div class="row g8 f12" style="color:var(--ink-orange);line-height:1.6;align-items:flex-start">{I("alert",13)}<span class="grow">{t}</span></div>'


# ---------- ① 筛选里选种类 ----------
def kind(n, letter, on=False, off=False, pen=True):
    return (f'<div class="cc-menu-item{" is-selected" if on else ""}"><span class="cc-mi-ck">{I("check",12,3) if on else ""}</span><span class="cc-mi-main">{n}</span>'
            + ('<span class="cc-tag cc-tag-n">已停用</span>' if off else f'<span class="kno">{letter}</span>')
            + (f'<span class="kpen">{I("edit",13)}</span>' if pen else "") + "</div>")


def pop(pos="position:absolute;left:312px;top:88px;z-index:30;", pen=True):
    add = f'<div class="cc-menu-item"><span class="cc-mi-ck" style="color:var(--ink-blue)">{I("plus",12,2.4)}</span><span class="cc-mi-main lnk w6">加一种</span></div>' if pen else ""
    more = lambda n: f'<div class="cc-menu-item"><span class="cc-mi-main">{n}</span><span class="f12 t3">全部</span>{I("chevr",12)}</div>'
    return f'''<div class="cc-menu" style="{pos}width:262px">
  <div class="row g8" style="padding:6px 10px 8px"><span class="f13 w7 grow">筛选</span><span class="f12 lnk">清除</span></div>
  <div class="row g8 f12 t3" style="padding:6px 10px 4px"><span class="grow">类型</span></div>
  {kind("Bug","M",pen=pen)}{kind("需求","M",pen=pen)}{kind("性能优化","P",True,pen=pen)}{kind("安全问题","S",pen=pen)}{kind("文案调整","",off=True,pen=pen)}{add}
  <div class="cc-menu-divider"></div>{more("状态")}{more("标签")}</div>'''


def back():
    tl = ticket_list("20871")
    bar = f'<div class="row g6" style="padding:8px 8px 2px"><span class="cc-btn cc-btn-xs cc-btn-glass">{I("filter",12)}筛选 1 项</span><span class="cc-tag cc-tag-b">类型：性能优化 ×</span></div>'
    i = tl.index('<div class="g10h')
    from shell_pc import trow
    rows = [("129", "王芳", "#7FB2FF,#4C7DF0", "blue", "订单列表打开要 6 秒", "t", "P-129 · 修好了，等你看", "8 分钟", "", None),
            ("126", "赵磊", "#7FD6C2,#3BAE97", "teal", "导出一万行会卡住", "t", "P-126 · Bot 修复中 · 第 1 轮", "", "", 62)]
    body = "".join(f'<div class="g10h">{g}<span>1</span></div>{trow(r, r[0] == "129")}' for g, r in zip(["等你决定", "Bot 修复中"], rows)).replace('<span class="sc10 sc-t">Tita</span>', "")
    left = tl[:i].replace('class="f13 t3">8<', 'class="f13 t3">2<') + bar + body + "</section>"
    head = ticket_head("对话", title="订单列表打开要 6 秒", tid="P-129", src="P",
                       meta='P-129 · 性能优化 · 收银 · 修复人 林某', pill=("p-blue", "等你看 · 第 1 轮")).replace(" <b>3</b>", "").replace(" <b>4</b>", "")
    head = head.replace('<span class="f12 lnk">打开 Tita 原单 ↗</span>', "").replace('class="appic ic-p" style="', 'class="appic" style="background:linear-gradient(155deg,#8E7BFF,#5B4BE0);color:#fff;')
    assert "原单" not in head
    main = f'''<main class="glass pn grow" style="min-width:0">{head}
<div class="col g12 grow" style="padding:16px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden">
  <div class="card flat" style="padding:12px 16px;margin-left:40px"><div class="row g8"><span class="f13 w7 grow">王芳 提的</span><span class="f12 t3">今天 14:50</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">订单多的店打开列表要等 6 秒，希望两秒内出来。</div></div>
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span><div class="card row g12 grow" style="padding:11px 14px;min-width:0"><span class="f14 w7">第 1 轮</span><span class="f12 t2 grow ell">改好了：一次只取当前一页，1.3 秒打开</span><span class="cc-btn cc-btn-sm cc-btn-pri">去审核</span></div></div>
</div>{composer("P-129")}</main>'''
    return left + main


# ---------- ② 改一种 ----------
def dlg(title, sub, body, foot, st=""):
    return f'''<div class="cc-dialog cc-dialog-lg" style="{st}">
  <div class="row g10" style="padding:18px 22px 12px"><div class="col grow" style="min-width:0"><span class="f17 w7">{title}</span><span class="f12 t3">{sub}</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="col" style="padding:0 22px 16px;gap:14px">{body}</div><div class="cc-drawer-ft">{foot}</div></div>'''


def two(a, b):
    return f'<div class="row" style="gap:14px;align-items:flex-start">{a}{b}</div>'


HELP_NAME = "列表、筛选和 AI 都用这个名字"
WHO = two(field("谁能建", sel("能提单的人都行"), "", st="flex:1"), field("谁能改", sel("项目经理、测试"), "", st="flex:1"))
WHO_HELP = '<div class="cc-field-help" style="margin-top:-6px">只能在这个人本来的权限里再收紧，不会多给权限</div>'


def edit():
    body = (two(field("名字", inp("性能优化"), HELP_NAME, st="flex:1"), field("编号开头的字母", inp("P"), "改了只管以后新建的，以前的编号不变", st="width:230px;flex:none"))
            + field("给 AI 的说明", area("页面或接口慢，要改代码才能变快。报错、打不开的算 Bug。"), "AI 靠它判断一句话该建哪一种")
            + WHO + WHO_HELP
            + f'<div class="kinfo"><div><span class="t2" style="width:72px">怎么走</span><span class="grow">和 Bug 一样：AI 修，人审核，再发布</span></div><div><span class="t2" style="width:72px">用着的</span><span class="grow">12 张，3 张没做完</span></div><div><span class="t2" style="width:72px">改过</span><span class="grow">林某 昨天 16:20 改了说明</span><span class="lnk w6">以前的版本 ›</span></div></div>')
    foot = '<button class="cc-btn cc-btn-ghost" style="padding:0 8px">停用</button><button class="cc-btn cc-btn-ghost" style="color:var(--ink-red);padding:0 8px">删除</button><span class="grow"></span><button class="cc-btn cc-btn-sec">取消</button><button class="cc-btn cc-btn-pri">保存</button>'
    return back() + '<div class="cc-scrim" style="z-index:var(--z-dialog)"></div>' + dlg("改「性能优化」", "保存以后整个工作空间都用新的，可以撤回", body, foot)


# ---------- ③ 各种状态 ----------
BCSS = CSS + '''.root{height:1700px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:548px repeat(4,minmax(0,1fr));gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:16px 20px;position:relative}
.ep .cc-dialog{position:relative;left:auto;top:auto;transform:none;width:100%;max-height:none;flex:none;box-sizing:border-box}
'''


def tile(no, name, when, body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'


def ask(title, text, foot):
    return f'<div class="card" style="padding:16px 18px"><div class="f15 w7">{title}</div><div class="f13 t2" style="margin:8px 0 14px;line-height:1.65">{text}</div><div class="row g10"><span class="grow"></span>{foot}</div></div>'


def btn(t, c="sec", s=""):
    return f'<span class="cc-btn cc-btn-{c}" style="{s}">{t}</span>'


def states():
    add = dlg("加一种事项", "加好以后全队能用；流程和 Bug 一样，AI 修，人审核",
              two(field("名字", inp("例如：性能优化", ph=True), HELP_NAME, st="flex:1"), field("编号开头的字母", inp("例如：P", ph=True), "1 到 4 个字母，下一张是 P-130", st="width:230px;flex:none"))
              + field("给 AI 的说明", area("例如：页面或接口慢，要改代码才能变快。报错的算 Bug。", True, 56), "AI 靠它判断一句话该建哪一种")
              + WHO.replace("项目经理、测试", "能改工单的人都行"),
              f'<span class="row g6 f12 lnk w6">{I("spark",13)}让 AI 帮我写</span><span class="grow"></span>{btn("取消")}{btn("加上","pri","opacity:.48")}')
    taken = (two(field("名字", inp("安全漏洞"), HELP_NAME, st="flex:1"), field("编号开头的字母", inp("S", "is-error"), err="「安全问题」在用 S，换一个", st="width:230px;flex:none"))
             + '<div class="f12 t3" style="line-height:1.6">Bug 和需求都用 M，R 是发布记录的编号，也不能用。</div>')
    no_del = ask("还不能删除「性能优化」", "还有 3 张没做完：P-126、P-129、P-131。做完或者关掉以后再删；现在不想让人再建，可以先停用。",
                 btn("看这 3 张") + btn("先停用", "pri"))
    yes_del = ask("删除「文案调整」？", "以后不能再建这一种。用过它的 8 张都做完了，还能打开、能查到，编号和内容都不变。删错了能从操作记录里恢复。",
                  btn("取消") + btn("删除", "red"))
    stop = (f'<div class="kinfo"><div>{I("check",13,3,"color:var(--ink-green)")}<span class="grow">「性能优化」停用了，没做完的 3 张照常走完</span><span class="lnk w6">撤回</span></div></div>'
            + f'<div class="cc-menu" style="position:relative">{kind("性能优化","",off=True)}</div><div class="f12 t3" style="line-height:1.6">停用以后，新建和 AI 建单都选不到它；筛选里还能选，用来查以前的。点铅笔可以重新启用。</div>')
    builtin = dlg("改「Bug」", "自带的种类，不能删除；恢复默认以后，改过的几版还留着，能换回来",
                  two(field("名字", inp("线上问题"), HELP_NAME, st="flex:1"), field("编号开头的字母", inp("M"), "Bug 和需求都用 M", st="width:230px;flex:none"))
                  + field("给 AI 的说明", area("线上用着不对：报错、打不开、结果错了。慢算性能优化。", h=56), "AI 靠它判断一句话该建哪一种")
                  + '<div class="kinfo"><div><span class="t2" style="width:72px">用着的</span><span class="grow">86 张，14 张没做完</span></div><div><span class="t2" style="width:72px">改过</span><span class="grow">现在是第 3 版，名字和说明改过</span><span class="lnk w6">以前的版本 ›</span></div></div>',
                  f'{btn("停用","ghost","padding:0 8px")}{btn("恢复默认","ghost","padding:0 8px")}<span class="grow"></span>{btn("取消")}{btn("保存","pri")}')
    both = (warn("王芳 刚改过「性能优化」，和你改的不是同一版。")
            + '<div class="kinfo"><div><span class="t2" style="width:112px">对方改的</span><span class="grow">编号开头的字母：P 改成 PF</span></div><div><span class="t2" style="width:112px">你改的</span><span class="grow">给 AI 的说明</span></div></div>'
            + f'<div class="row g10"><span class="grow"></span>{btn("用对方的")}{btn("还是用我的","pri")}</div>')
    binned = ask("还不能删除「性能优化」", "还有 1 张没做完：P-126，回收站里另有 2 张没做完。做完或者关掉以后再删；现在不想让人再建，可以先停用。<div>回收站里的，恢复出来做完，或者过了能恢复的日子，就不算了。</div>",
                 btn("看这 1 张") + btn("先停用", "pri"))
    gone = (two(field("谁能建", sel("已删除的角色"), "", st="flex:1"), field("谁能改", sel("能改工单的人都行"), "", st="flex:1"))
            + warn("「谁能建」选的角色都删掉了，现在只有能管理工作空间的人能建。重新选一下。") + WHO_HELP.replace("margin-top:-6px", ""))
    full = (f'<div class="cc-menu" style="position:relative"><div class="cc-menu-item is-disabled"><span class="cc-mi-ck">{I("plus",12,2.4)}</span><span class="cc-mi-main">加一种</span></div></div>'
            + warn("一个工作空间最多 20 种，现在已经满了。先删掉不用的，或者让管理员调高上限。")
            + f'<div class="kinfo"><div>{I("lock",13)}<span class="grow">没有「管理工作空间」权限的人看不到「改」和「加一种」，可以让 AI 搭好，请管理员启用</span></div></div>')
    t = [("加一种", "刚打开，没填的都写了例子", add), ("改自带的 Bug、需求", "能改、能停用、能恢复默认，不能删", builtin),
         ("字母被别的种类用了", "填完就告诉你，保存不了", taken), ("还有没做完的，不能删", "说清是哪几张，给一条能走的路", no_del),
         ("可以删，先确认", "写清影响几张；以前的事项不受影响", yes_del), ("停用以后", "在走的走完，以前的照样查得到", stop),
         ("两个人同时改", "后保存的人先看到差别，再决定用谁的", both), ("满了、没有权限", "上限可以调", full),
         ("回收站里也有没做完的", "分开说几张，只写张数", binned), ("选的角色都删掉了", "不会变成谁都能用，提醒重新选", gone)]
    return '<div class="sg">' + "".join(tile(i + 1, *x) for i, x in enumerate(t)) + "</div>"


# ---------- ④ 手机 ----------
def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


GRAB = '<div style="width:38px;height:5px;border-radius:9px;background:var(--text-3);opacity:.4;margin:0 auto 10px"></div>'


def list_back():
    r = lambda t, s: f'<div class="dcard" style="margin:0 0 10px;padding:14px;border-radius:18px"><div style="font-size:15px;font-weight:600">{t}</div><div class="f12 t3" style="margin-top:3px">{s}</div></div>'
    return f'<div class="pad"><div class="lgt" style="margin:8px 0 14px">工单</div>{r("订单列表打开要 6 秒","P-129 · 修好了，等你看")}{r("导出一万行会卡住","P-126 · Bot 修复中 · 第 1 轮")}</div>'


def sheet(s):
    return phone(list_back(), f'<div class="cc-m-scrim" style="position:absolute;inset:0"></div><div class="sheet">{GRAB}{s}</div>')


def mrow(a, b, c="var(--text-2)"):
    return f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">{a}</span><span class="ell" style="font-size:15px;color:{c};max-width:210px">{b}</span></div>'


def mk(n, letter, on=False, off=False):
    r = '<span class="cc-tag cc-tag-n">已停用</span>' if off else f'<span class="f13 t3">{letter}</span>'
    return f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span style="width:16px;color:var(--ink-blue)">{I("check",14,3) if on else ""}</span><span class="grow" style="font-size:15px;{"font-weight:600;color:var(--ink-blue)" if on else ""}">{n}</span>{r}<span style="width:44px;height:44px;margin-right:-12px;display:inline-flex;align-items:center;justify-content:center;color:var(--text-3)">{I("edit",15)}</span></div>'


def m_filter():
    return sheet(f'''<div class="row"><span class="grow" style="font-size:18px;font-weight:700">筛选</span><span class="f14 lnk">清除</span></div>
<div class="f13 t3" style="margin:12px 0 6px">类型</div>{mk("Bug","M")}{mk("需求","M")}{mk("性能优化","P",True)}{mk("安全问题","S")}{mk("文案调整","",off=True)}
<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair);color:var(--ink-blue);font-size:15px;font-weight:600">{I("plus",16,2.4)}加一种</div>
{mrow("状态","全部 ›")}{mrow("标签","全部 ›")}<button class="cc-m-btn cc-m-btn-lg cc-m-btn-pri" style="width:100%;margin-top:12px">看 2 张单</button>''')


def nav(title, act, dim=False):
    return f'<div class="nav"><span class="bk">{I("chevr",20,style="transform:rotate(180deg)")}筛选</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span><span style="justify-self:end;font-size:15px;font-weight:600;color:var(--ink-blue){";opacity:.45" if dim else ""}">{act}</span></div>'


def mgrp(t, rows, help_=""):
    h = f'<div class="f12 t3" style="margin:7px 4px 0;line-height:1.6">{help_}</div>' if help_ else ""
    return f'<div class="f13 t3" style="margin:16px 4px 7px">{t}</div><div class="dcard" style="margin:0;padding:0 14px;border-radius:18px">{rows}</div>{h}'


def m_form(new):
    ph = lambda x: (x, "var(--text-3)") if new else (x, "var(--text)")
    base = mgrp("名字和编号", mrow("名字", *ph("例如：性能优化" if new else "性能优化")) + mrow("编号开头的字母", *ph("例如：P" if new else "P")),
                "1 到 4 个字母，下一张是 P-130" if new else "改了只管以后新建的，以前的编号不变")
    say = mgrp("给 AI 的说明", f'<div style="padding:12px 0;font-size:15px;line-height:1.6;{"color:var(--text-3)" if new else ""}">{"例如：" if new else ""}页面或接口慢，要改代码才能变快。报错、打不开的算 Bug。</div>', "AI 靠它判断一句话该建哪一种")
    who = mgrp("谁能用", mrow("谁能建", "能提单的人都行 ›") + mrow("谁能改", ("能改工单的人都行" if new else "项目经理、测试") + " ›"), "只能在这个人本来的权限里再收紧")
    end = "" if new else mgrp("用着 12 张，3 张没做完", mrow("以前的版本", "3 版 ›") + mrow("停用", "") + mrow('<span style="color:var(--ink-red)">删除</span>', ""))
    return phone(nav("加一种事项" if new else "改「性能优化」", "加上" if new else "保存", new) + f'<div class="pad">{base}{say}{who}{end}</div>')


def m_confirm():
    return sheet(f'''<div style="font-size:18px;font-weight:700">删除「文案调整」？</div>
<div style="font-size:15px;line-height:1.65;color:var(--text-2);margin:10px 0 18px">以后不能再建这一种。用过它的 8 张都做完了，还能打开、能查到，编号和内容都不变。删错了能从操作记录里恢复。</div>
<button class="cc-m-btn cc-m-btn-lg cc-m-btn-red" style="width:100%">删除</button><button class="cc-m-btn cc-m-btn-lg cc-m-btn-sec" style="width:100%;margin-top:10px">取消</button>''')


def m_no_del():
    return sheet(f'''<div style="font-size:18px;font-weight:700">还不能删除「性能优化」</div>
<div style="font-size:15px;line-height:1.65;color:var(--text-2);margin:10px 0 18px">还有 1 张没做完：P-126，回收站里另有 2 张没做完。做完或者关掉以后再删；现在不想让人再建，可以先停用。<br>回收站里的，恢复出来做完，或者过了能恢复的日子，就不算了。</div>
<button class="cc-m-btn cc-m-btn-lg cc-m-btn-sec" style="width:100%">看这 1 张</button><button class="cc-m-btn cc-m-btn-lg cc-m-btn-pri" style="width:100%;margin-top:10px">先停用</button>''')


def m_gone():
    who = mgrp("谁能用", mrow("谁能建", "已删除的角色 ›") + mrow("谁能改", "能改工单的人都行 ›"),
               '<span style="color:var(--ink-red)">「谁能建」选的角色都删掉了，现在只有能管理工作空间的人能建。重新选一下。</span>')
    say = mgrp("给 AI 的说明", '<div style="padding:12px 0;font-size:15px;line-height:1.6">页面或接口慢，要改代码才能变快。报错、打不开的算 Bug。</div>', "AI 靠它判断一句话该建哪一种")
    end = mgrp("用着 12 张，3 张没做完", mrow("以前的版本", "3 版 ›") + mrow("停用", ""))
    return phone(nav("改「性能优化」", "保存", True) + f'<div class="pad">{say}{who}{end}</div>')


def m_board():
    ph = [(m_filter, "筛选里选种类", "有权限的人才看得到铅笔和「加一种」"), (lambda: m_form(True), "加一种", "名字、字母、说明都填了才能点「加上」"),
          (lambda: m_form(False), "改一种", "自带的 Bug、需求没有「删除」，有「恢复默认」"), (m_confirm, "删除前确认", "还有没做完的不让删，写明是哪几张"),
          (m_no_del, "回收站里也有没做完的", "分开说几张，只写张数"), (m_gone, "选的角色都删掉了", "不会变成谁都能用，提醒重新选")]
    cols = "".join(f'<div class="col3">{f()}<div class="lbl">{t}<em>{d}</em></div></div>' for f, t, d in ph)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 事项的种类</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1880px;height:1900px;flex-wrap:wrap;align-content:center;row-gap:36px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


def styled(html):
    return html.replace("</head>", f"<style>{CSS}</style></head>", 1)


FILES = {
    "pc-kinds-filter.html": styled(page("工单 · 筛选里选种类", "chat", back() + pop())),
    "pc-kinds-edit.html": styled(page("工单 · 改一种事项", "chat", edit())),
    "pc-kinds-states.html": board_page("事项的种类 · 各种状态", states(), BCSS),
    "m-kinds.html": m_board(),
}
for name, html in FILES.items():
    (OUT / name).write_text(html, encoding="utf-8")
