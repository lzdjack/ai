#!/usr/bin/env python3
"""「AI 同事」页改简单，移动端两板（docs/10 §17，01 §10.28）：打开就是对话，右上角进任务；点任务先看结果，细的从「打开」里进。底部图标照旧。
m-ai-simple：对话、任务、看 Bug 结果、看需求结果、停下了、确认发布；m-ai-simple-more：看计划、进行中、换话题、打开菜单、看代码、发布进度。
任务数据和 PC 共用 gen-ai-simple.py 的 TASKS，零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-ai-simple.py
"""
import importlib.util
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from se_parts_m import I, phone, nav, feed, btns, me, ai, fld, sheet, board, SEC, PRI  # noqa: E402
from shell_m import av, tabbar  # noqa: E402

spec = importlib.util.spec_from_file_location("gen_ai_simple", HERE / "gen-ai-simple.py")
pc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pc)
TASKS, DOT = pc.TASKS, pc.DOT
RING = "border:1px solid color-mix(in srgb,var(--orange) 45%,var(--stroke))"


def head(n=5):
    return f'''<div class="pad"><div class="row g10" style="height:48px;margin-top:4px"><span class="row g6" style="font-size:22px;font-weight:700;min-height:44px">主对话{I("chevd",17,2.2,"color:var(--text-3)")}</span><span class="grow"></span>
  <span class="chip glass" style="height:44px;border-radius:22px;padding:0 15px;font-size:14.5px;color:var(--text)">{I("list",16)}任务<b style="min-width:20px;height:20px;border-radius:10px;padding:0 5px;box-sizing:border-box;background:var(--btn-pri-bg);color:#fff;font-size:12px;display:inline-flex;align-items:center;justify-content:center">{n}</b></span></div></div>'''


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
    return f'''{nav("任务", "", f'<span class="chip glass" style="height:44px;border-radius:22px;padding:0 14px;font-size:14px;color:var(--text);justify-self:end">打开{I("chevd",14,2.2)}</span>')}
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
T = TASKS

p1 = phone(head() + feed(me(T["bug"]["say"]) + ai("修好了，等你看一眼。我在浏览器里测过，原来的测试也都通过。") + see() + me(T["need"]["say"]) + ai("我来加上，前端和服务都要改。") + tl("need") + ai("导出做好了，等你看一眼。你没说的两处，我先这么定：导出成 Excel；不带附件，只写附件名。") + see()
                         + me(T["run"]["say"]) + ai("这是两件事，我分开同时修。") + f'<div>{tl("run")}{tl("run2")}</div>', 108, 170) + say("说一句，或贴张截图", bottom=106) + tabbar("ai", 901))
p2 = phone(nav("主对话", "任务", '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;padding-right:6px">全部工单</span>') + feed(f'<div class="col" style="gap:16px;padding-top:6px">{LISTS}</div>', 104, 24, False))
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


def li(ic, n, d="", right="", on=False, first=False):
    return (f'<div class="row g10" style="min-height:56px;{"" if first else "border-top:1px solid var(--hair)"}"><span style="display:flex;color:var({"--ink-blue" if on else "--text-2"});width:24px;justify-content:center;flex:none">{I(ic,18)}</span><div class="grow" style="min-width:0"><div class="ell" style="font-size:16px;font-weight:600{";color:var(--ink-blue)" if on else ""}">{n}</div>'
            f'{f'<div class="f12 t3 ell" style="margin-top:1px">{d}</div>' if d else ""}</div><span class="f12 t3" style="flex:none">{right}</span>{I("check",18,2.6,"color:var(--ink-blue)") if on else ""}</div>')


BG = head() + feed(me(T["run"]["say"]) + ai("这是两件事，我分开同时修。") + f'<div>{tl("run")}{tl("run2")}</div>', 108, 170)
GAP = '<div style="height:8px;margin:0 -20px;background:var(--fill)"></div>'
q3 = phone(BG, sheet("换个话题", '<div style="height:6px"></div>' + li("spark", "主对话", "平时都在这里说", on=True, first=True) + li("msg", "下周发布节奏", "昨天 · 3 条") + li("msg", "点击分组后界面卡住", "TK-20871 · 工作项话题") + li("plus", "新话题")
                       + GAP + li("bell", "动态", right="3 条没看", first=True) + li("clock", "定时", right="2 个") + li("book", "AI 记住的", right="2 件等你点头") + li("monitor", "我的电脑", right="休眠中")))
q4 = phone(top("bug", "等你处理", "b") + feed(me(T["bug"]["say"]) + done(4) + box(sect("修好了，看一眼", SHOTS, True)), 176, 184, False),
           sheet("打开", '<div style="height:6px"></div>' + li("code", "代码改动", first=True) + li("image", "证据") + li("terminal", "执行日志") + li("rocket", "发布") + GAP + li("pkg", "看板", "来自插件「研发看板服务」", first=True) + GAP + li("expand", "到工单页看", first=True)))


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

board("m-ai-simple", "移动端 · AI 同事改简单 · 对话与任务", [(p1, "对话", "打开就是这里"), (p2, "任务", "要你处理的在最上面"), (p3, "看结果", "前后对比，一个「通过」"), (p4, "替你定的", "没说清的能改"), (p5, "停下了", "缺账号就地补"), (p6, "发布", "先看清会影响谁")], 2756)
board("m-ai-simple-more", "移动端 · AI 同事改简单 · 计划与打开", [(q1, "先看计划", "点头才动代码"), (q2, "进行中", "随时插一句"), (q3, "换话题", "点左上角「主对话」"), (q4, "打开", "细的都在这里"), (q5, "看代码", "看完返回结果"), (q6, "发布进度", "先服务，再前端")], 2756)
