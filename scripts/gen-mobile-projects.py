#!/usr/bin/env python3
"""项目 移动端三板（docs/10 §17，01 §10.28）：底部第一个是「全局 AI」，打开就在这里；第二个是「项目」，先选项目再进对话；右上角进任务；点任务先看结果，细的从「打开」里进。
m-projects：全局 AI、项目、项目对话、任务、资料、新建项目；m-projects-task：看 Bug 结果、看需求结果、看计划、停下了、打开菜单、看代码；m-projects-ship：进行中、确认发布、发布进度；
m-projects-more：拆出子任务、回报和在等、动态、放哪个项目、任务信息、全部任务；m-projects-states：各种状态。
任务数据和 PC 共用 gen-projects.py 的 TASKS，零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-projects.py
"""
import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from se_parts_m import I, phone, nav, feed, btns, me, ai, fld, sheet, board, SEC, PRI  # noqa: E402
from shell_m import av, tabbar_pj  # noqa: E402

spec = importlib.util.spec_from_file_location("gen_projects", HERE / "gen-projects.py")
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)
TASKS, DOT = pc.TASKS, pc.DOT
RING = "border:1px solid color-mix(in srgb,var(--orange) 45%,var(--stroke))"


ORB = f'<span class="orb" style="width:26px;height:26px;border-radius:50%;margin-top:1px;flex:none;display:flex;align-items:center;justify-content:center">{I("spark", 12, st="color:#fff")}</span>'


def head(name="全局 AI", n=5):
    glob = name == "全局 AI"
    back = "" if glob else I("chevl", 21, 2.2, "color:var(--ink-blue)")
    bell = f'<span class="nb2 glass" style="position:relative;width:44px;height:44px;border-radius:22px">{I("bell",18)}<b style="position:absolute;right:-3px;top:-3px;min-width:18px;height:18px;border-radius:9px;box-sizing:border-box;padding:0 4px;background:var(--btn-pri-bg);color:#fff;font-size:11px;display:flex;align-items:center;justify-content:center">3</b></span>' if glob else ""
    return f'''<div class="pad"><div class="row g10" style="height:48px;margin-top:4px"><span class="row g6" style="font-size:22px;font-weight:700;min-height:44px">{back}{name}</span><span class="grow"></span>{bell}
  <span class="chip glass" style="height:44px;border-radius:22px;padding:0 15px;font-size:14.5px;color:var(--text)">{I("list",16)}任务<b style="min-width:20px;height:20px;border-radius:10px;padding:0 5px;box-sizing:border-box;background:var(--btn-pri-bg);color:#fff;font-size:12px;display:inline-flex;align-items:center;justify-content:center">{n}</b></span></div></div>'''


def aim(t, *more, first=True):
    """AI 同事说的话：连着说的只在第一句放头像"""
    return (f'<div class="row g8" style="align-items:flex-start">{ORB if first else '<span style="width:26px;flex:none"></span>'}<div class="grow" style="min-width:0">{'<div class="f12 t3" style="font-weight:600;line-height:18px">AI 同事</div>' if first else ""}'
            f'<div style="font-size:15px;line-height:1.6">{t}</div>{"".join(more)}</div></div>')


def say(ph, no="", bottom=30):
    tag = f'<span class="mono" style="font-size:12px;font-weight:600;color:var(--text-2);background:color-mix(in srgb,var(--purple) 11%,transparent);border-radius:9px;padding:7px 9px;margin-left:-8px;flex:none">{no}</span>' if no else ""
    right = I("camera", 18, st="color:var(--text-3)") if not no else ""
    return f'<div class="aicmp glass" style="bottom:{bottom}px">{tag}<span class="grow t3 ell">{ph}</span>{right}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'


def tl(k):
    """对话里任务只占一行"""
    x = TASKS[k]
    st = f'{len(x["steps"])} 步都做完了' if x["at"] >= len(x["steps"]) else f'第 {x["at"] + 1} 步，共 {len(x["steps"])} 步'
    return (f'<div class="row g8" style="min-height:44px"><span style="width:11px;height:11px;margin:-8px 0 0 4px;border-left:1.5px solid var(--border-ctl);border-bottom:1.5px solid var(--border-ctl);border-bottom-left-radius:7px;flex:none"></span>'
            f'<span class="ell" style="font-size:14px;font-weight:600">{x["t"]}</span><span class="f12 t3" style="flex:none">{st}</span></div>')


def see(t="看结果"):
    return f'<div class="row" style="margin-top:8px"><span class="chip" style="height:44px;padding:0 17px;border-radius:14px;background:var(--fill);font-size:14.5px;color:var(--text)">{t}</span></div>'


def step(x):
    return f'第 {x["at"] + 1} 步，共 {len(x["steps"])} 步：{x["steps"][x["at"]][0]}' if x["st"] == "run" else x["sub"]


def rows(t, ks, pj=False):
    r = ""
    for i, k in enumerate(ks):
        x = TASKS[k]
        r += (f'<div class="row g10" style="min-height:60px;{"border-top:1px solid var(--hair)" if i else ""}">{av(x["who"][0], x["who"][1], DOT[x["st"]], 38)}<div class="grow" style="min-width:0"><div class="ell" style="font-size:15px;font-weight:600">{x["t"]}</div>'
              f'<div class="ell" style="font-size:13px;margin-top:2px;color:var({"--ink-orange" if x["st"] == "ask" else "--text-2"})">{pc.PJ[x["pj"]] + " · " if pj else ""}{step(x)}</div></div></div>')
    return f'<div><div class="row g6" style="padding:0 4px 6px;font-size:13px;font-weight:700;color:var(--text-2)">{t}<span class="t3">{len(ks)}</span></div><div class="dcard" style="margin:0;padding:2px 14px">{r}</div></div>'


def top(k, tag, tone):
    x = TASKS[k]
    who = "你提的" if not x["src"] else f'{x["who"][0]}在 {x["src"]} 里提的'
    return f'''{nav(pc.PJ[x["pj"]], "", f'<span class="chip glass" style="height:44px;border-radius:22px;padding:0 14px;font-size:14px;color:var(--text);justify-self:end">打开{I("chevd",14,2.2)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:20px;font-weight:700">{x["t"]}</div><div class="row g8" style="margin-top:6px"><span class="tg tg-{tone}">{tag}</span><span class="f12 t3 ell">{who}</span></div></div>'''


def sect(t, body, first=False):
    return f'<div style="padding:11px 0;{"" if first else "border-top:1px solid var(--hair)"}"><div class="f12 t3" style="font-weight:600;margin-bottom:4px">{t}</div>{body}</div>'


def box(*b):
    return f'<div class="dcard" style="margin:0;padding:3px 14px">{"".join(b)}</div>'


def done(n):
    return f'<div class="row g6" style="font-size:14px;font-weight:600;color:var(--text-2);min-height:32px;flex:none">{I("chevr",15,2.2)}{n} 步都做完了</div>'


def checks(*a):
    return "".join(f'<div class="row g8" style="min-height:27px;font-size:14px"><span style="display:flex;color:var(--ink-green)">{I("check",15,2.8)}</span>{t}</div>' for t in a)


def mine(t, why):
    return (f'<div class="row g10" style="min-height:52px"><div class="grow" style="min-width:0"><div style="font-size:14.5px;font-weight:600;line-height:1.4">{t}</div><div class="f12 t3" style="line-height:1.45">{why}</div></div>'
            f'<span class="chip" style="height:44px;padding:0 15px;background:var(--fill);flex:none">改</span></div>')


def txt(t):
    return f'<div style="font-size:14.5px;line-height:1.6">{t}</div>'


def act(note, label, ph, no, ic="check", kind="pri"):
    return f'''<div class="dock2 glass"><div class="f12 t2" style="text-align:center;line-height:1.5">{note}</div><button class="abtn a-{kind}" style="height:48px;justify-content:center;border-radius:14px">{I(ic,16,2.4) if ic else ""}{label}</button>
  <div class="cmp" style="height:48px;background:var(--glass-2);padding-left:14px"><span class="grow t3 ell">{ph}</span><span class="snd" style="width:38px;height:38px;border-radius:12px">{I("arrowup",15,2.4)}</span></div></div>'''


def steps(x):
    r = ""
    for i, (n, m) in enumerate(x["steps"]):
        mark = (f'<span style="display:flex;color:var(--ink-green)">{I("check",16,2.8)}</span>' if i < x["at"] else
                '<span class="cc-spinner" style="width:15px;height:15px;color:var(--teal)"></span>' if i == x["at"] and x["st"] == "run" else '<span style="width:9px;height:9px;margin:0 3.5px;border-radius:50%;border:1.5px solid var(--border-ctl);box-sizing:border-box"></span>')
        r += f'<div class="row g8" style="min-height:33px;font-size:14px;{"font-weight:600" if i == x["at"] else "color:var(--text-2)"}">{mark}<span class="grow">{n}</span><span class="f12 t3" style="font-weight:400">{m}</span></div>'
    return f'<div style="border-radius:16px;background:var(--fill);padding:6px 14px">{r}</div>'


def quote(x):
    return f'<div class="row g8" style="align-items:flex-start">{av(x["who"][0], x["who"][1], "green", 30).replace("<i style=\"background:var(--green)\"></i>", "")}<div><div class="f12 t3">{x["who"][0]} · {x["src"]}</div><div style="margin-top:3px;padding:9px 13px;border-radius:5px 16px 16px 16px;background:var(--fill);font-size:14.5px;line-height:1.5">{x["say"]}</div></div></div>'


SHOTS = ('<style>.tita .tb{width:auto;height:auto;justify-content:flex-start}</style><div class="row seg" style="margin-bottom:8px"><span class="row grow">修之前</span><span class="row grow on">修好后</span></div>'
         '<div class="shot" data-s="after" data-cap="none" style="height:178px"></div>')
ORDER = "".join(f'<div class="row g10" style="min-height:54px;{"border-top:1px solid var(--hair)" if i else ""}"><span style="width:24px;height:24px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12.5px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none">{i + 1}</span>'
                f'<div class="grow"><div style="font-size:15px;font-weight:600">{n}</div><div class="f12 t3">{d}</div></div><span class="mono f12 t2">{v}</span></div>' for i, (n, d, v) in enumerate([("考勤服务", "先发", "2.31.0 → 2.31.1"), ("考勤前端", "服务发成功了才发", "2.17.4 → 2.17.5")]))
LISTS = rows("等你处理", ["bug", "need", "plan", "stop", "ship"], True) + rows("进行中", ["run", "run2"], True) + rows("已完成", ["d1", "d2"], True)
T = TASKS

TAB, TAB2 = tabbar_pj("ai", 901), tabbar_pj("chat", 902)
segs = lambda k: '<span class="row seg" style="width:136px">' + "".join(f'<span class="row grow{" on" if k == t else ""}">{t}</span>' for t in ("任务", "资料")) + "</span>"
MINE = (me(T["bug"]["say"]) + aim("这是「审批」的事，已经交过去修了。", tl("bug")) + aim("「审批」那边修好了，等你看一眼。", see("去「审批」看"), first=False)
        + me("工资条打不开那件，到哪了？") + aim("在「薪酬」里，代码改完了，缺一个能看工资条的测试账号。", see("去「薪酬」处理")) + me("所有项目里，还有哪些在等我？") + aim("5 件：审批 3 件，考勤 1 件，薪酬 1 件。最急的是考勤那件，就等你点发布。"))
p1 = phone(head() + feed(MINE, 108, 170) + say("问进度、找任务，或说件新的事", bottom=106) + TAB)
p2 = phone(nav("全局 AI", segs("任务"), '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;padding-right:6px">全部任务</span>') + feed(f'<div class="col" style="gap:16px;padding-top:6px">{LISTS}</div>', 104, 24, False))
p3 = phone(top("bug", "等你处理", "b") + feed(me(T["bug"]["say"]) + done(4) + box(sect("修好了，看一眼", SHOTS, True), sect("什么原因", txt("每点一次分组都重新加载全公司的人，来回循环就卡死了。现在只加载你点的那一组。")),
           sect("检查过的", checks("点任意分组，1 秒内出来", "改之前不通过，改之后通过", "原有 214 个测试都通过"))), 176, 184, False) + act("通过后自动发到测试环境，通知王芳复测", "通过", pc.FIXPH, "M-106"))
p4 = phone(top("need", "等你处理", "b") + feed(box(sect("做了什么", txt("审批单列表右上角多了「导出」，按你当前筛选的结果导出。"), True), sect("我替你定的 · 2 件", mine("导出成 Excel", "和考勤导出一样") + mine("不带附件，只写附件名", "带附件单子多时要等几分钟")),
           sect("没做的", f'<div class="t2" style="font-size:14px;line-height:1.55">手机上还不能导出；超过 1 万条没试过。</div>'), sect("检查过的", checks("导出 320 条，和页面一致", "没权限的单不会导出来", "原有 214 个测试都通过"))), 176, 184, False)
           + act("通过后自动发到测试环境，通知王芳复测", "通过", pc.FIXPH, "M-107"))
p5 = phone(top("stop", "停下了", "o") + feed(quote(T["stop"]) + f'<div class="row g6" style="font-size:14px;font-weight:600;color:var(--text-2);min-height:32px;flex:none">{I("chevr",15,2.2)}前 3 步做完了，停在「在浏览器里自己测」</div>' + f'<div class="dcard" style="margin:0;padding:15px;{RING}"><div class="row g8" style="font-size:16px;font-weight:700">{I("alert",18,2.2,"color:var(--ink-orange)")}缺一个能看工资条的测试账号</div>'
           f'<div class="t2" style="font-size:13.5px;margin-top:4px;line-height:1.55">现有的账号看不到工资条。加上以后 AI 自己接着做。</div>{fld("<span class=t3>账号</span>")}{fld("<span class=t3>密码</span>")}<div class="f12 t3" style="margin-top:7px;line-height:1.5">加密保存，只用来测试，AI 看不到密码。</div>'
           f'{btns(("加上，接着做", PRI))}{btns(("不测这一步，直接给我看", SEC), top=8)}</div>', 176, 94, False) + say("或者告诉 AI 别的办法", "HR-3107"))
p6 = phone(top("ship", "等你处理", "b") + feed(box(sect("复测结果", txt("赵磊：通过。选了 3 个部门，人都对得上。"), True), sect("什么原因", txt("切换部门时，旧的筛选条件没有清掉。"))), 176, 184, False),
           sheet("发布到正式环境？", f'<div class="t2" style="font-size:14.5px;line-height:1.6;margin:5px 0 8px">发布后所有人都会用到。按顺序发，前一个没成功，后一个不会发。</div>{ORDER}'
                 f'<div class="t2" style="font-size:13.5px;padding:11px 0 4px;border-top:1px solid var(--hair)">还会带上别人的 4 个提交。</div>{btns(("取消", SEC + ";height:48px"), ("发布", PRI + ";height:48px"))}'))

q1 = phone(top("plan", "等你处理", "b") + feed(me(T["plan"]["say"]) + aim("这件事要改数据库。你定过「改数据库以前先给我看计划」，所以还没动代码。") + box(
    sect("打算这么做", '<ol style="margin:0;padding-left:20px;font-size:14.5px;line-height:1.6"><li>审批单表加一列「归档时间」</li><li>审批单详情加「归档」，能撤回</li><li>列表默认不显示归档的</li></ol>', True), sect("这次不做", txt("自动归档、批量归档。")), sect("会改到", txt("审批服务、审批前端"))), 176, 184, False)
           + act("你点头以前，AI 改不了代码", "就按这个做", "想改哪一条？写一句", "M-105", ""))
q2 = phone(top("run", "进行中", "t") + feed(me(T["run"]["say"])  + steps(T["run"]) + f'<div class="dcard row g10" style="margin:0;padding:12px 14px"><div class="grow"><div style="font-size:14.5px;font-weight:600">AI 正在打开「目标」页面测</div><div class="f12 t3" style="margin-top:2px">用普通员工的测试账号</div></div><span class="chip" style="height:44px;padding:0 13px;background:var(--fill);flex:none">{I("eye",15)}看画面</span></div>'
           + me("切到季度也试一下") + aim("好，这一步会一起测季度。"), 176, 184, False) + act("做完会自动告诉你", "停下", "想补充什么？直接说", "M-108", "", "sec"))


def li(ic, n, d="", right="", on=False, first=False):
    return (f'<div class="row g10" style="min-height:56px;{"" if first else "border-top:1px solid var(--hair)"}"><span style="display:flex;color:var({"--ink-blue" if on else "--text-2"});width:24px;justify-content:center;flex:none">{I(ic,18)}</span><div class="grow" style="min-width:0"><div class="ell" style="font-size:16px;font-weight:600{";color:var(--ink-blue)" if on else ""}">{n}</div>'
            f'{f'<div class="f12 t3 ell" style="margin-top:1px">{d}</div>' if d else ""}</div><span class="f12 t3" style="flex:none">{right}</span>{I("check",18,2.6,"color:var(--ink-blue)") if on else ""}</div>')


GAP = '<div style="height:8px;margin:0 -20px;background:var(--fill)"></div>'


def pjrow(ch, n, d, cnt=0, on=False, first=False):
    tile = ch
    num = f'<b style="min-width:22px;height:22px;border-radius:11px;padding:0 6px;box-sizing:border-box;background:var(--btn-pri-bg);color:#fff;font-size:12.5px;display:flex;align-items:center;justify-content:center;flex:none">{cnt}</b>' if cnt else ""
    return (f'<div class="row g12" style="min-height:60px;{"" if first else "border-top:1px solid var(--hair)"}"><span style="width:38px;height:38px;border-radius:11px;display:flex;align-items:center;justify-content:center;flex:none;font-size:16px;font-weight:700;color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 13%,transparent)">{tile}</span>'
            f'<div class="grow" style="min-width:0"><div class="ell" style="font-size:16px;font-weight:600">{n}</div><div class="f12 t3 ell" style="margin-top:1px">{d}</div></div>{I("check",18,2.6,"color:var(--ink-blue)") if on else ""}{num}</div>')


PJS = (f'<div class="pad"><div class="row" style="height:48px;margin-top:4px"><span class="grow" style="font-size:22px;font-weight:700">项目</span><span class="nb2 glass" style="width:44px;height:44px;border-radius:22px">{I("plus",20,2.2)}</span></div>'
       f'<div class="dcard" style="margin:10px 0 0;padding:2px 14px">' + pjrow("审", "审批", "你、王芳", 3, first=True) + pjrow("考", "考勤", "你、赵磊、李娜", 1) + pjrow("目", "目标", "只有你") + pjrow("薪", "薪酬", "你、王芳", 1) + "</div></div>" + TAB2)
q3 = phone(PJS)
pj1 = phone(head("审批", 3) + feed(me("审批单能导出吗，加一个。考勤那边是导出成什么的？") + aim("我查了「考勤」项目，那边导出的是 Excel，这边照着做。", tl("need"))
                                 + aim('导出做好了，等你看一眼。你没说的两处，我先这么定：<ul style="margin:4px 0 0;padding-left:20px"><li>导出成 Excel，和考勤一样</li><li>不带附件，只写附件名</li></ul>', see(), first=False), 108, 170, False) + say("说说「审批」的事，或贴张截图", bottom=106) + TAB2)


def gh(t, act_=""):
    return f'<div class="row" style="padding:0 4px 6px;font-size:13px;font-weight:700;color:var(--text-2)"><span class="grow">{t}</span><span class="lnk" style="font-size:14px;font-weight:600">{act_}</span></div>'


lab = lambda t, d="": f'<div style="font-size:13.5px;font-weight:600;margin:14px 2px -4px">{t}<span class="t3" style="font-weight:400;margin-left:6px">{d}</span></div>'
card = lambda *x: f'<div class="dcard" style="margin:0;padding:2px 14px">{"".join(x)}</div>'
note = lambda t: f'<div class="dcard" style="margin:0;padding:11px 14px;font-size:14.5px;line-height:1.7">{t}</div>'
pj2 = phone(nav("审批", segs("资料"), '<span aria-hidden="true"></span>') + feed(f'<div class="col" style="gap:15px;padding-top:6px"><div>{gh("规矩", "改")}{note("改数据库以前，先给我看计划。<br>界面上的字都用中文。")}</div><div>{gh("AI 记住的", "全部 23 件")}{note("审批的测试账号只能看产品部。<br>导出统一用 Excel。")}</div>'
            f'<div>{gh("代码", "加")}{card(li("git", "审批前端", "能发测试和正式", first=True), li("git", "审批服务", "能发测试和正式"))}</div><div>{gh("文件和链接", "加")}{card(li("file", "审批改版需求.docx", "昨天加的", first=True))}</div><div>{gh("谁能看", "加人")}{card(li("users", "你、王芳", "王芳能提事情、复测", first=True))}</div></div>', 104, 24, False))
pj3 = phone(PJS, sheet("新建项目", f'<div class="t2" style="font-size:14px;margin:4px 0 2px">只有你看得到，建好后能加人。</div>{lab("名字")}{fld("报销改版", focus=True)}{lab("想做什么", "选填")}{fld("报销能在手机上提，发票拍照就能填")}{lab("资料", "选填，代码、文件、链接都行")}{fld("报销前端、报销改版需求.docx")}{btns(("取消", SEC + ";height:48px"), ("建好", PRI + ";height:48px"))}'))
q4 = phone(top("bug", "等你处理", "b") + feed(me(T["bug"]["say"]) + done(4) + box(sect("修好了，看一眼", SHOTS, True)), 176, 184, False),
           sheet("打开", '<div style="height:6px"></div>' + li("code", "代码改动", first=True) + li("image", "证据") + li("terminal", "执行日志") + li("rocket", "发布") + li("list", "任务信息") + GAP + li("pkg", "看板", "来自插件「研发看板服务」", first=True)))


def page(k, title, right=""):
    x = TASKS[k]
    return f'''{nav("结果", title, right or '<span aria-hidden="true"></span>')}<div class="pad"><div class="ell t2" style="font-size:13.5px;text-align:center">{x["t"]}</div></div>'''


CODE = [("", 41, "const onPick = (group) =&gt; {"), ("del", 42, "  loadAllMembers().then(() =&gt; onPick(group));"), ("add", 42, "  if (loading === group.id) return;"), ("add", 43, "  loadMembers(group.id);"), ("", 44, "  setActive(group);"), ("", 45, "  onSelect(group);"), ("", 46, "};"), ("", 47, ""), ("", 48, "return (")]
TINT = {"": "", "add": "background:color-mix(in srgb,var(--green) 14%,transparent);", "del": "background:color-mix(in srgb,var(--red) 11%,transparent);"}
rows_ = "".join(f'<div class="mono" style="{TINT[c]}display:flex;gap:10px;font-size:12.5px;line-height:25px;min-height:25px;white-space:pre;font-variant-ligatures:none;padding:0 12px"><span class="t3" style="width:20px;flex:none;text-align:right">{n}</span><span style="width:8px;flex:none">{dict(add="+", **{"del": "−"}).get(c, " ")}</span><span>{t}</span></div>' for c, n, t in CODE)
q5 = phone(page("bug", "代码改动") + feed(f'<div class="dcard" style="margin:0;padding:0;overflow:hidden"><div class="row g8" style="min-height:46px;padding:0 14px;border-bottom:1px solid var(--hair);font-size:14px;font-weight:600">{I("file",16)}<span class="grow">GroupPicker.tsx</span><span style="color:var(--ink-green)">+2</span><span style="color:var(--ink-red)">−1</span></div><div style="padding:8px 0">{rows_}</div></div>'
           + box(sect("AI 说为什么这么改", txt("原来每次点击都重新加载全部人员，加载完又触发一次点击。现在同一组正在加载时不重复触发。"), True), sect("第二个 AI 又看了一遍", checks("没有发现问题"))), 140, 184, False) + act("通过后自动发到测试环境，通知王芳复测", "通过", "问这段代码，或说一句要改哪里", "M-106"))


def rel(n, v, tag, tone, body):
    return f'<div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8"><span class="grow" style="font-size:16px;font-weight:700">{n}</span><span class="tg tg-{tone}">{tag}</span></div><div class="mono f12 t2" style="margin:2px 0 6px">{v}</div>{body}</div>'


PUB = dict(steps=[("合回主分支", "14:12"), ("重新打包", "1 分 12 秒"), ("发布到正式环境", "14:14"), ("核对是不是真的生效", "正在核对")], at=3, st="run")
q6 = phone(page("ship", "发布") + feed(rel("考勤服务", "2.31.0 → 2.31.1", "发布中", "t", steps(PUB).replace("background:var(--fill);padding:6px 14px", "padding:0")) + rel("考勤前端", "2.17.4 → 2.17.5", "等着", "n", '<div class="t2" style="font-size:14px;line-height:1.55">等考勤服务生效了再发。服务没发成功，这个就不发。</div>')
           + box(sect("一起发出去的", txt("别人的 4 个提交"), True), sect("发完通知", txt("李娜、赵磊，还有你"))), 140, 96, False) + say("想补充什么？直接说", "TK-20862"))

board("m-projects", "移动端 · 项目与对话", [(p1, "全局 AI", "只查和分派，不写代码"), (q3, "项目", "底部第二个图标"), (pj1, "项目里的对话", "还是同一个 AI 同事"), (p2, "任务", "点哪件就到它的项目里"), (pj2, "资料", "规矩、代码、谁能看"), (pj3, "新建项目", "只有名字必填")], 2756)
board("m-projects-task", "移动端 · 项目 · 看任务", [(p3, "看结果", "前后对比，一个「通过」"), (p4, "替你定的", "没说清的能改"), (q1, "先看计划", "点头才动代码"), (p5, "停下了", "缺账号就地补"), (q4, "打开", "细的都在这里"), (q5, "看代码", "看完返回结果")], 2756)
board("m-projects-ship", "移动端 · 项目 · 进行中与发布", [(q2, "进行中", "随时插一句"), (p6, "确认发布", "先看清会影响谁"), (q6, "发布进度", "先服务，再前端")], 1454)


# PJ2 补的：子任务、回报和在等、动态、放哪个项目、任务信息、全部任务
kdot = lambda c: f'<span style="width:9px;height:9px;border-radius:50%;background:var(--{c});flex:none"></span>'
kid = lambda c, t, d, warn=False, first=False: f'<div class="row g10" style="min-height:48px;{"" if first else "border-top:1px solid var(--hair)"}">{kdot(c)}<span class="grow ell" style="font-size:15px;font-weight:600">{t}</span><span class="f12" style="flex:none;color:var({"--ink-orange" if warn else "--text-3"});{"font-weight:600" if warn else ""}">{d}</span></div>'
KID = (f'<div class="dcard" style="margin:0;padding:11px 14px 3px"><div class="f12 t3" style="font-weight:600">分成 3 件同时做</div>{kid("orange", "转交接口", "停下来问你", True, True)}'
       f'<div style="margin:0 0 12px;padding:12px 13px;border-radius:14px;background:var(--fill)"><div style="font-size:14.5px;font-weight:600;line-height:1.5">已经批完的单，也要一起转吗？</div><div class="f12 t3" style="margin-top:3px;line-height:1.5">我建议只转没批完的：批完的单换了人，以后查不到是谁批的。</div>{btns(("只转没批完的", PRI), ("全都转", SEC), top=10)}</div>'
       f'{kid("teal", "选人和转交按钮", "第 2 步，共 3 步")}{kid("green", "转交记录", "3 步都做完了")}</div>')
r1 = phone(top("multi", "停下了", "o") + feed(me(T["multi"]["say"]) + aim("这件事分得开，我拆成 3 件同时做，做完一起给你看。") + KID, 176, 94, False) + say("想补充什么？直接说", "M-110"))
rep_ = f'<div class="dcard row g10" style="margin:0 0 8px;padding:0 14px;min-height:48px">{kdot("blue")}<span class="grow ell" style="font-size:14.5px;font-weight:600">{T["run2"]["t"]}</span><span class="f12 t2" style="flex:none">做完了，等你看</span></div>'
WAIT = f'<div class="row g6" style="position:absolute;left:24px;right:24px;bottom:166px;min-height:44px;font-size:13px;color:var(--text-2)">{I("clock",15)}<span class="grow ell">在等 2 件事，都通过就告诉你 <span class="t3">发到测试环境</span></span><span class="lnk" style="font-size:14px;font-weight:600;min-height:44px;display:inline-flex;align-items:center">取消</span></div>'
r2 = phone(head("目标", 1) + feed(me("这两件都通过了再发测试") + aim("好，两件都通过了我来提，发之前给你看一眼要发什么。") + f'<div style="padding-left:34px">{rep_}<div style="font-size:15px;line-height:1.6">看板拖拽修好了：松手以后卡片留在新的位置，刷新也不变。进度条那件还在自己测。</div>{see()}</div>', 108, 216, False) + WAIT + say("说说「目标」的事，或贴张截图", bottom=106) + TAB2)
nw = lambda t, d, old=False, first=False: f'<div class="row g10" style="align-items:flex-start;padding:12px 0;{"" if first else "border-top:1px solid var(--hair)"}"><span style="width:8px;height:8px;border-radius:50%;margin-top:7px;flex:none;background:{"none" if old else "var(--blue)"}"></span><div class="grow" style="min-width:0"><div style="font-size:15px;font-weight:600;line-height:1.45">{t}</div><div class="f12 t3" style="margin-top:2px">{d}</div></div></div>'
r3 = phone(nav("全局 AI", "动态", '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;padding-right:6px">都看过了</span>') + feed(f'<div class="col" style="gap:15px;padding-top:6px"><div>{gh("今天")}{card(nw("赵磊复测通过了「考勤部门筛选失效」", "考勤 · 14:10 · 可以发布了", first=True), nw("「补卡提交后一直转圈」发布好了", "考勤 · 11:20", True), nw("「工资条打不开」停下了", "薪酬 · 03:09 · 缺一个测试账号"), nw("从 Jira 收进来 2 件，已经开始修", "目标、考勤 · 02:00"))}</div><div>{gh("更早")}{card(nw("这周发布了 6 件，平均 1 天修好", "每周发布回顾 · 周五 17:00", True, True))}</div></div>', 104, 24, False))
r4 = phone(nav("全局 AI", segs("任务"), '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;padding-right:6px">全部任务</span>') + feed(f'<div class="col" style="gap:16px;padding-top:6px">{LISTS}</div>', 104, 24, False),
           sheet("打印出来少一页", f'<div class="f12 t3" style="margin-top:2px">孙浩 · Jira HR-3121</div><div style="font-size:15px;line-height:1.6;margin:8px 0 4px">「请假单打印出来只有第一页，第二页没了。」</div><div class="t2" style="font-size:13.5px;line-height:1.55;margin-bottom:10px">放哪个项目？我觉得像「考勤」：请假单在那边，只是没找到打印的代码。</div>{pjrow("考", "考勤", "最像", first=True)}{pjrow("审", "审批", "也有打印")}{li("search", "别的项目")}{btns(("不用修", SEC + ";height:48px"), ("放到「考勤」，开始修", PRI + ";height:48px;flex:1.8"))}'))
kv = lambda k, v, first=False: f'<div class="row g10" style="min-height:44px;font-size:14.5px;{"" if first else "border-top:1px solid var(--hair)"}"><span class="t3" style="width:74px;flex:none">{k}</span><span class="grow ell">{v}</span></div>'
r5 = phone(page("ship", "任务信息") + feed(f'<div class="col" style="gap:15px"><div>{gh("谁来处理", "改")}{card(kv("修", "你", True), kv("复测", "赵磊 · 今天 14:10 通过"), kv("提出", "李娜 · 在 Tita 里提的"))}</div><div>{gh("原单", "去 Tita 看")}{card(kv("编号", "TK-20862", True), kv("所属模块", "考勤"), kv("要求完成", "1 月 5 日"))}</div><div>{gh("现在各处是哪一版")}{card(kv("测试环境", "2.31.1 · 2.17.5", True), kv("正式环境", "2.31.0 · 2.17.4"))}</div><div>{gh("经过")}{card(li("clock", "一共 2 轮", "第 1 轮你打回过", "看", first=True))}</div>'
           f'<div>{card(li("refresh", "从头再来一轮", first=True), li("folder", "换个项目"), li("check", "标成完成"))}</div></div>', 140, 24, False))
ALLROWS = rows("等你处理", ["bug", "ship"], True) + rows("进行中", ["run"], True) + rows("已完成", ["d1", "d2"], True)
chipx = lambda t: f'<span class="chip glass" style="height:44px;padding:0 13px;font-size:14px;flex:none">{t}{I("chevd",13,2.2)}</span>'
r6 = phone(nav("任务", "全部任务", f'<span style="justify-self:end;width:44px;height:44px;display:flex;align-items:center;justify-content:center">{I("plus",20,2.2)}</span>') + f'<div class="pad" style="padding-top:4px"><div class="fld row g8" style="height:44px;margin-top:4px">{I("search",16)}<span class="t3">搜任务</span></div><div class="row g8" style="margin-top:10px;overflow:hidden">{chipx("项目")}{chipx("来源")}{chipx("状态")}{chipx("谁在修")}</div></div>'
           + feed(f'<div class="col" style="gap:16px;padding-top:6px">{ALLROWS}</div>', 218, 24, False))
board("m-projects-more", "移动端 · 项目 · 子任务、回报、动态", [(r1, "拆出子任务", "收在任务里，能直接答"), (r2, "做完自己来说", "上面一行写在等什么"), (r3, "动态", "全局 AI 右上角的铃铛"), (r4, "放哪个项目", "找不到代码的，选一下就开始修"), (r5, "任务信息", "不常用的都在这里"), (r6, "全部任务", "你看得到的，别人的也在")], 2756)

center = lambda ic, t, d, b_="": f'<div style="position:absolute;left:30px;right:30px;top:290px;text-align:center"><span style="display:inline-flex;width:56px;height:56px;border-radius:18px;background:var(--fill);align-items:center;justify-content:center;color:var(--text-2)">{I(ic,24)}</span><div style="font-size:18px;font-weight:700;margin-top:14px">{t}</div><div class="t2" style="font-size:14.5px;line-height:1.6;margin-top:6px">{d}</div>{f'<div class="row" style="justify-content:center;margin-top:16px"><span class="chip" style="height:48px;padding:0 22px;border-radius:14px;font-size:15px;{PRI}">{b_}</span></div>' if b_ else ""}</div>'
sk = lambda w, h=13: f'<span class="cc-skeleton" style="display:block;width:{w};height:{h}px;border-radius:7px"></span>'
NOB = lambda t: t.replace("<b>5</b>", "").replace("<b>1</b>", "")   # 刚开始用，没有角标
SKR = "".join(f'<div class="row g10" style="min-height:60px;{"border-top:1px solid var(--hair)" if i else ""}"><span class="cc-skeleton" style="width:38px;height:38px;border-radius:50%;flex:none"></span><div class="col g8 grow">{sk("60%", 14)}{sk("82%", 11)}</div></div>' for i in range(5))
LN = nav("全局 AI", segs("任务"), '<span aria-hidden="true"></span>')
s1 = phone(LN + feed(f'<div style="padding-top:12px">{sk("88px")}<div class="dcard" style="margin:12px 0 0;padding:2px 14px">{SKR}</div></div>', 104, 24, False))
s2 = phone(LN + feed(f'<div class="col" style="gap:16px;padding-top:6px"><div class="dcard row g10" style="margin:0;padding:10px 10px 10px 14px;{RING}"><span class="grow" style="font-size:14px;line-height:1.5">没读到新的，下面是 2 分钟前的</span><span class="chip" style="height:44px;padding:0 14px;background:var(--fill);flex:none">再试一次</span></div>{rows("等你处理", ["bug", "stop", "ship"], True)}</div>', 104, 24, False))
ex = lambda t: f'<div class="dcard" style="margin:0;min-height:48px;padding:0 15px;display:flex;align-items:center;font-size:15px">{t}</div>'
s3 = phone(head("全局 AI", 0).replace('<b style="min-width:20px', '<b style="display:none;min-width:20px').replace("display:inline-flex;align-items:center;justify-content:center\">0</b>", "\">0</b>").replace('<b style="position:absolute', '<b style="display:none!important;position:absolute') + f'<div class="pad" style="position:absolute;left:0;right:0;top:210px"><div style="font-size:24px;font-weight:700">有什么要做的？</div><div class="t2" style="font-size:14.5px;line-height:1.6;margin:6px 0 16px">说一件坏了的、想加的，或者直接问。我来看是哪个项目的事。</div><div class="col" style="gap:10px">{ex("审批里点分组就卡死，帮我修一下")}{ex("所有项目里，还有哪些在等我？")}{ex("考勤这周发了什么？")}</div></div>' + say("问进度、找任务，或说件新的事", bottom=106) + NOB(TAB))
s4 = phone(center("folder", "还没有能看的项目", "请管理员把你加进项目。<br>你能建项目的话，到电脑上的设置里建一个。") + NOB(TAB2))
s5 = phone(nav("任务", "") + center("eye", "看不到这件任务", "可能已经删了，<br>或者你不在这个项目里。", "回到任务列表"))
s6 = phone(nav("审批", "", f'<span class="chip glass" style="height:44px;border-radius:22px;padding:0 14px;font-size:14px;color:var(--text);justify-self:end">打开{I("chevd",14,2.2)}</span>') + '<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:20px;font-weight:700">审批单撤回后状态错乱</div><div class="row g8" style="margin-top:6px"><span class="tg tg-t">进行中</span><span class="f12 t3 ell">孙浩在 Tita 里提的 · 陈晨在修</span></div></div>'
           + feed(quote(dict(who=("孙浩", "#9EDB9A,#4FB06A"), src="Tita", say="撤回以后还显示「审批中」")) + steps(dict(steps=[("找到原因", "2 分钟"), ("改代码", "3 分钟"), ("在浏览器里自己测", "4 分钟")], at=3, st="wait")) + '<div class="t2" style="font-size:14.5px">等陈晨看结果。</div>', 176, 94, False) + say("问问这件事", "TK-20871"))
board("m-projects-states", "移动端 · 项目 · 各种状态", [(s1, "正在读", "等了一会儿才出现"), (s2, "没读到", "已经有的不清空"), (s3, "第一次打开", "例子按你有的项目写"), (s4, "还没有项目", "在电脑上建"), (s5, "看不到这件任务", "不说它叫什么"), (s6, "别人负责的", "能看能问，不能替他点")], 2756)
