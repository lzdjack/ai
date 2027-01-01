#!/usr/bin/env python3
"""新首页移动端两板（docs/10 §17，01 §10.28）：打开就是对话，右上角进任务；点任务看结果、点头、发布。
m-home：首页、任务、看 Bug 结果、看需求结果、停下了、确认发布；m-home-more：看计划、进行中、换项目、新建项目、资料、管理。
任务数据和 PC 共用 gen-home.py 的 TASKS，零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-home.py
"""
import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from se_parts_m import I, phone, nav, feed, btns, me, ai, fld, sheet, board, SEC, PRI  # noqa: E402
from shell_m import av  # noqa: E402

spec = importlib.util.spec_from_file_location("gen_home", HERE / "gen-home.py")
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)
TASKS, DOT = pc.TASKS, pc.DOT
RING = "border:1px solid color-mix(in srgb,var(--orange) 45%,var(--stroke))"


def head(name="我的事情", n=5):
    return f'''<div class="pad"><div class="row g10" style="height:48px;margin-top:4px"><span class="row g6" style="font-size:20px;font-weight:700;min-height:44px">{name}{I("chevd",17,2.2,"color:var(--text-3)")}</span><span class="grow"></span>
  <span class="chip glass" style="height:36px;border-radius:18px;padding:0 13px;font-size:14px;color:var(--text)">{I("list",16)}任务{f'<b style="min-width:19px;height:19px;border-radius:10px;padding:0 5px;box-sizing:border-box;background:var(--btn-pri-bg);color:#fff;font-size:12px;display:inline-flex;align-items:center;justify-content:center">{n}</b>' if n else ""}</span>
  <span class="av2" style="width:36px;height:36px;font-size:14px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span></div></div>'''


def say(ph, no=""):
    tag = f'<span class="mono" style="font-size:12px;font-weight:600;color:var(--text-2);background:color-mix(in srgb,var(--purple) 11%,transparent);border-radius:9px;padding:7px 9px;margin-left:-8px;flex:none">{no}</span>' if no else ""
    right = I("camera", 18, st="color:var(--text-3)") if not no else ""
    return f'<div class="aicmp glass" style="bottom:30px">{tag}<span class="grow t3 ell">{ph}</span>{right}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'


def tl(k):
    """对话里任务只占一行"""
    x = TASKS[k]
    st = f'{len(x["steps"])} 步都做完了' if x["at"] >= len(x["steps"]) else f'第 {x["at"] + 1} 步，共 {len(x["steps"])} 步'
    return (f'<div class="row g8" style="min-height:44px"><span style="width:11px;height:11px;margin:-8px 0 0 4px;border-left:1.5px solid var(--border-ctl);border-bottom:1.5px solid var(--border-ctl);border-bottom-left-radius:7px;flex:none"></span>'
            f'<span class="ell" style="font-size:14px;font-weight:600">{x["t"]}</span><span class="f12 t3" style="flex:none">{st}</span></div>')


def see():
    return f'<div class="row"><span class="chip" style="height:44px;padding:0 17px;border-radius:14px;background:var(--fill);font-size:14.5px;color:var(--text)">看结果</span></div>'


def step(x):
    return f'第 {x["at"] + 1} 步，共 {len(x["steps"])} 步：{x["steps"][x["at"]][0]}' if x["st"] == "run" else x["sub"]


def rows(t, ks):
    r = ""
    for i, k in enumerate(ks):
        x = TASKS[k]
        r += (f'<div class="row g10" style="min-height:60px;{"border-top:1px solid var(--hair)" if i else ""}">{av(x["who"][0], x["who"][1], DOT[x["st"]], 38)}<div class="grow" style="min-width:0"><div class="ell" style="font-size:15px;font-weight:600">{x["t"]}</div>'
              f'<div class="ell" style="font-size:13px;margin-top:2px;color:var({"--ink-orange" if x["st"] == "ask" else "--text-2"})">{step(x)}</div></div></div>')
    return f'<div><div class="row g6" style="padding:0 4px 6px;font-size:13px;font-weight:700;color:var(--text-2)">{t}<span class="t3">{len(ks)}</span></div><div class="dcard" style="margin:0;padding:2px 14px">{r}</div></div>'


def top(k, tag, tone):
    x = TASKS[k]
    who = "你提的" if not x["src"] else f'{x["who"][0]}在 {x["src"]} 里提的'
    return f'''{nav("任务", "", f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:20px;font-weight:700">{x["t"]}</div><div class="row g8" style="margin-top:6px"><span class="tg tg-{tone}">{tag}</span><span class="f12 t3 ell">{x["where"]} · {who}</span></div></div>'''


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
LISTS = rows("等你处理", ["bug", "need", "plan", "stop", "ship"]) + rows("进行中", ["run", "run2"]) + rows("已完成", ["d1", "d2"])
SEG = lambda on: '<div class="pad"><div class="row seg" style="margin-top:4px">' + "".join(f'<span class="row grow{" on" if n == on else ""}">{n}</span>' for n in ["任务", "资料"]) + "</div></div>"
T = TASKS

p1 = phone(head() + feed(me(T["bug"]["say"]) + ai("修好了，等你看一眼。我在浏览器里测过，原来的测试也都通过。") + see() + me(T["need"]["say"]) + ai("我来加上，前端和服务都要改。") + tl("need") + ai("导出做好了，等你看一眼。你没说的两处，我先这么定：导出成 Excel；不带附件，只写附件名。") + see()
                         + me(T["run"]["say"]) + ai("这是两件事，我分开同时修。") + f'<div>{tl("run")}{tl("run2")}</div>', 108, 96) + say("说一句，或贴张截图"))
p2 = phone(nav("我的事情", "", f'<span class="nb2 glass">{I("search",18)}</span>') + SEG("任务") + feed(f'<div class="col" style="gap:16px;padding-top:6px">{LISTS}</div>', 158, 24, False))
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

q1 = phone(top("plan", "等你处理", "b") + feed(me(T["plan"]["say"]) + ai("这件事要改数据库。你定过「改数据库以前先给我看计划」，所以还没动代码。") + box(
    sect("打算这么做", '<ol style="margin:0;padding-left:20px;font-size:14.5px;line-height:1.6"><li>审批单表加一列「归档时间」</li><li>审批单详情加「归档」，能撤回</li><li>列表默认不显示归档的</li></ol>', True), sect("这次不做", txt("自动归档、批量归档。")), sect("会改到", txt("审批服务、审批前端"))), 176, 184, False)
           + act("你点头以前，AI 改不了代码", "就按这个做", "想改哪一条？写一句", "M-105", ""))
q2 = phone(top("run", "进行中", "t") + feed(me(T["run"]["say"]) + ai(T["run"]["first"]) + steps(T["run"]) + f'<div class="dcard row g10" style="margin:0;padding:12px 14px"><div class="grow"><div style="font-size:14.5px;font-weight:600">AI 正在打开「目标」页面测</div><div class="f12 t3" style="margin-top:2px">用普通员工的测试账号</div></div><span class="chip" style="height:44px;padding:0 13px;background:var(--fill);flex:none">{I("eye",15)}看画面</span></div>'
           + me("切到季度也试一下") + ai("好，这一步会一起测季度。"), 176, 184, False) + act("做完会自动告诉你", "停下", "想补充什么？直接说", "M-108", "", "sec"))


def pj(n, d, on=False):
    return f'<div class="row g10" style="min-height:60px;border-top:1px solid var(--hair)"><div class="grow"><div style="font-size:16px;font-weight:600{";color:var(--ink-blue)" if on else ""}">{n}</div><div class="f12 t3" style="margin-top:1px">{d}</div></div>{I("check",18,2.6,"color:var(--ink-blue)") if on else ""}</div>'


HOMEBG = head() + feed(me(T["run"]["say"]) + ai("这是两件事，我分开同时修。") + f'<div>{tl("run")}{tl("run2")}</div>', 108, 96)
q3 = phone(HOMEBG, sheet("换个项目", '<div style="margin-top:8px"></div>' + pj("我的事情", "不分项目，都在这", True) + pj("审批改版", "只有你 · 2 个仓库") + pj("考勤上线", "你、赵磊、周婷 · 3 个仓库") + btns((I("plus", 16, 2.2) + "新建项目", SEC + ";height:48px"))))
lab = lambda t, o="": f'<div style="font-size:14px;font-weight:600;margin:14px 0 -4px">{t}<span class="t3" style="font-weight:400;margin-left:6px">{o}</span></div>'
tag = lambda t: f'<span class="chip" style="height:44px;border-radius:13px;background:var(--fill);font-size:14px;color:var(--text)">{t}{I("x",13,2.2)}</span>'
q4 = phone(HOMEBG, sheet("新建项目", lab("名字") + fld("审批改版") + lab("想做什么", "选填") + fld("审批列表能导出、能归档，手机上也能用", h=76) + lab("资料", "选填，代码、文件、链接都行")
                         + f'<div class="row g8" style="flex-wrap:wrap;margin-top:12px">{tag("审批前端")}{tag("审批改版需求.docx")}<span class="chip" style="height:44px;border-radius:13px;background:var(--fill);font-size:14px;color:var(--text)">{I("plus",14,2.2)}加</span></div><div class="f12 t3" style="margin-top:14px">只有你看得到，建好后能加人</div>'
                         + btns(("取消", SEC + ";height:48px"), ("建好", PRI + ";height:48px"))))


def grp(t, a, body):
    return f'<div><div class="row" style="padding:0 4px 6px;font-size:13px;font-weight:700;color:var(--text-2)"><span class="grow">{t}</span><span class="lnk" style="font-weight:600">{a}</span></div><div class="dcard" style="margin:0;padding:3px 14px">{body}</div></div>'


def it(ic, n, d, first=False, more=False):
    return (f'<div class="row g10" style="min-height:56px;{"" if first else "border-top:1px solid var(--hair)"}"><span style="width:34px;height:34px;border-radius:10px;background:var(--fill);display:flex;align-items:center;justify-content:center;color:var(--text-2);flex:none">{I(ic,17)}</span>'
            f'<div class="grow" style="min-width:0"><div class="ell" style="font-size:15px;font-weight:600">{n}</div><div class="f12 t3 ell" style="margin-top:1px">{d}</div></div>{I("chevr",15,st="color:var(--text-3)") if more else ""}</div>')


para = lambda *a: f'<div style="font-size:14.5px;line-height:1.75;padding:8px 0">{"<br>".join(a)}</div>'
q5 = phone(nav("审批改版", "", "") + SEG("资料") + feed('<div class="col" style="gap:15px;padding-top:6px">' + grp("规矩", "改", para("改数据库以前，先给我看计划。", "界面上的字都用中文。")) + grp("AI 记住的", "看全部", para("审批的测试账号只能看产品部。", "考勤导出统一用 Excel。"))
           + grp("代码", "加仓库", it("git", "审批前端", "从 main 开分支 · 能发测试和正式", True) + it("git", "审批服务", "从 main 开分支 · 能发测试和正式")) + grp("文件和链接", "加", it("file", "审批改版需求.docx", "昨天加的", True) + it("link", "审批流程说明", "网页链接")) + grp("谁能看", "加人", it("user", "只有你", "要别人一起看、复测时再加", True)) + "</div>", 158, 24, False))
q6 = phone(nav("返回", "管理", "") + feed('<div class="col" style="gap:15px;padding-top:6px">' + "".join(grp(t, "", "".join(it(ic, n, d, i == 0, True) for i, (ic, n, d) in enumerate(r))) for t, r in [
    ("常用", [("rocket", "发布记录", "每次发布到哪、成没成"), ("history", "紧急回滚", "出事时退回上一版"), ("clock", "定时", "每天早报、每周发布回顾"), ("book", "AI 记住的", "23 件，2 件等你点头")]),
    ("团队", [("folder", "项目", "仓库、测试环境、发布"), ("users", "成员与身份", "邀请同事，设置权限"), ("inbox", "来源采集", "Tita 采集失败，正在重试")]),
    ("其他", [("user", "我的账号", "资料、密码、登录钥匙"), ("bell", "通知", "什么事提醒你")])]) + "</div>", 104, 24, False))

board("m-home", "移动端 · 首页与任务", [(p1, "首页", "打开就是对话"), (p2, "任务", "要你处理的在最上面"), (p3, "看结果", "前后对比，一个「通过」"), (p4, "替你定的", "没说清的能改"), (p5, "停下了", "缺账号就地补"), (p6, "发布", "先看清会影响谁")], 2756)
board("m-home-more", "移动端 · 首页 · 计划、项目与管理", [(q1, "先看计划", "点头才动代码"), (q2, "进行中", "随时插一句"), (q3, "换项目", "点左上角名字"), (q4, "新建项目", "只填名字就行"), (q5, "资料", "规矩、代码、文件"), (q6, "管理", "点右上角头像")], 2756)
