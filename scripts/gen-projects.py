#!/usr/bin/env python3
"""全局 AI 和项目 PC 一套（docs/10 §17，01 §10.28）：全局 AI 是菜单第一个，中间对话、右边所有项目的任务；项目页左边多一栏项目列表。点任务先看结果，代码、证据、日志、发布按需在右边打开。
「项目」接替「工单」。一个 HTML，能点；出图用 ?view=<build-all.py 里登记的名字>。
外壳复用 shell_pc.py，样式只用 pc.css 和组件库已有的类，加本页排版。
用法：python3 scripts/gen-projects.py
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5" / "pc-projects.html"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, avatar, dock_pj, make_topbar  # noqa: E402
from pages_pc import CK  # noqa: E402
from se_parts import shot  # noqa: E402

CSS = """
.root{width:100%;min-width:1080px;height:100vh;min-height:720px}
button{font-family:inherit;color:inherit}
.hide{display:none!important}
.dki{border:0;background:none;padding:0;cursor:pointer}
.sc{flex:1;min-height:0;overflow:auto;scrollbar-width:none;-webkit-mask-image:linear-gradient(transparent,#000 18px,#000 calc(100% - 26px),transparent);mask-image:linear-gradient(transparent,#000 18px,#000 calc(100% - 26px),transparent)}
.sc::-webkit-scrollbar{display:none}
.mid{width:min(680px,100% - 56px);margin:0 auto}
.chat{flex:1;min-width:0;position:relative}
.side{width:372px;flex:none}
.side.wide{width:min(560px,48%)}
.side.more{width:min(700px,56%)}
.side.big{width:auto;flex:1;min-width:0}
#plist{width:212px;flex:none}
.pr{display:flex;align-items:center;gap:10px;width:100%;min-height:50px;padding:7px 9px;border:0;border-radius:13px;background:none;text-align:left;cursor:pointer}
.pr:hover{background:var(--hover-tint)}.pr.on{background:var(--active-tint)}
.pr b{display:block;font-size:14px;font-weight:600;line-height:19px}.pr em{display:block;font-style:normal;font-size:12px;line-height:16px;color:var(--text-3)}
.tile{width:32px;height:32px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:none;font-size:14px;font-weight:700;color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 13%,transparent);position:relative}
.cnt{min-width:20px;height:20px;padding:0 5px;box-sizing:border-box;border-radius:10px;background:var(--btn-pri-bg);color:#fff;font-size:11.5px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
#plist.mini{width:60px}.mini .pr{justify-content:center;padding:7px 0;position:relative}.mini .pr .grow,.mini .ph h2{display:none}.mini .ph{padding:0;justify-content:center}
.mini .cnt{position:absolute;right:-1px;top:0;min-width:17px;height:17px;font-size:10.5px;padding:0 4px}
.aim{display:flex;gap:11px;align-items:flex-start}.aim>.grow{min-width:0}
.orb.o28{width:28px;height:28px;margin-top:1px}.aim .sp{width:28px;flex:none}
.aim .by{font-size:12px;font-weight:600;color:var(--text-3);line-height:18px}
.all{padding:6px 22px 20px}.all .cc-table{width:100%}.all td{height:50px;font-size:13.5px}
.big .tbody{width:min(940px,100%);margin:0 auto;box-sizing:border-box}
#dlgn .cc-input,#dlgn .cc-textarea{width:100%}
.lab{display:block;font-size:13px;font-weight:600;margin:14px 0 6px}.lab em{font-style:normal;font-weight:400;color:var(--text-3);margin-left:6px}
.hd{display:flex;align-items:center;gap:10px;height:60px;padding:0 16px 0 18px;flex:none;border-bottom:1px solid var(--hair)}
#opm{background:var(--surface);position:absolute;right:14px;top:54px;width:270px;z-index:40}
#opm .cc-menu-item{width:100%;border:0;background:none;text-align:left;cursor:pointer}
#log{padding:26px 0 18px;display:flex;flex-direction:column;gap:20px}
.me{max-width:78%}
.pic{align-self:flex-end;margin-bottom:-12px}
.frm{align-self:flex-end;font-size:12px;color:var(--text-3);margin-bottom:-14px}
.say{font-size:15px;line-height:1.7}
.say p+p,.say p+ul,.say ul+p{margin-top:6px}
.say ul{margin-bottom:0;padding-left:20px;list-style:disc}
.ln0{display:flex;align-items:center;gap:8px;max-width:100%;min-height:34px;margin-top:3px;padding:0 10px 0 2px;border:0;border-radius:9px;background:none;font-size:13px;cursor:pointer;text-align:left}
.ln0:hover{background:var(--hover-tint)}
.ln0 .el{width:12px;height:12px;margin:-8px 0 0 6px;border-left:1.5px solid var(--border-ctl);border-bottom:1.5px solid var(--border-ctl);border-bottom-left-radius:7px;flex:none}
.ln0 b{font-weight:600}.ln0 em{font-style:normal;color:var(--text-3);flex:none}
.ft{flex:none;padding:6px 0 20px}
.gbord{display:flex;align-items:center;gap:10px;height:56px;padding:0 8px 0 18px}
.box{display:flex;align-items:center;gap:10px;height:52px;padding:0 7px 0 8px;border-radius:16px;background:var(--glass-2);border:1px solid var(--border-ctl)}
.box:focus-within{border-color:var(--blue);box-shadow:var(--focus-halo)}
.gbord input,.box input{flex:1;min-width:0;height:44px;border:0;outline:0;background:none;font:inherit;font-size:14.5px;color:var(--text)}
.gbord input::placeholder,.box input::placeholder{color:var(--text-3);opacity:1}
.gbord .snd,.box .snd{border:0;cursor:pointer;color:#fff}
.idt{display:inline-flex;align-items:center;height:34px;padding:0 10px;border-radius:10px;background:color-mix(in srgb,var(--purple) 11%,transparent);font-size:12px;font-weight:600;color:var(--text-2);flex:none}
.plain{border:0;background:none;padding:6px;border-radius:9px;color:var(--text-3);display:flex;cursor:pointer}
.plain:hover{background:var(--hover-tint)}
.gh{display:flex;align-items:center;gap:7px;padding:17px 12px 5px;font-size:12.5px;font-weight:700;color:var(--text-2)}
.gh em{font-style:normal;font-weight:600;color:var(--text-3)}
.tk{display:flex;gap:11px;width:100%;padding:9px 12px;border:0;border-radius:13px;background:none;text-align:left;cursor:pointer}
.tk:hover{background:var(--hover-tint)}
.tk .nm{display:block;font-size:14.5px;font-weight:600;line-height:20px}
.tk .sb{display:block;font-size:12.5px;line-height:18px;color:var(--text-2);margin-top:1px}
.tk.done .nm{font-weight:500;color:var(--text-2)}
.warn{color:var(--ink-orange)!important}
.none{padding:70px 30px;text-align:center;font-size:14px;line-height:1.7;color:var(--text-3)}
.tbody{padding:20px 22px 24px;display:flex;flex-direction:column;gap:14px;font-size:14.5px;line-height:1.65}
.tbody .me{max-width:88%}
.sct{padding:12px 0;border-top:1px solid var(--hair)}.sct:first-child{border:0}
.sct>.f12{margin-bottom:5px}
.rc{padding:3px 16px}
.cks{display:grid;grid-template-columns:1fr 1fr;gap:8px 16px}
.cks>span{display:flex;align-items:center;gap:7px;font-size:13px;line-height:1.4}
.ck{width:18px;height:18px;font-size:10px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.two .shot{height:178px}
.quo{display:flex;gap:10px;align-items:flex-start}.quo p{margin:3px 0 0;padding:9px 14px;border-radius:5px 16px 16px 16px;background:var(--fill);font-size:14px;line-height:1.6}
.ste{border-radius:14px;background:var(--fill);padding:7px 14px}
.ste>div{display:flex;align-items:center;gap:10px;min-height:31px;font-size:13.5px;color:var(--text-3)}
.ste .d{color:var(--text-2)}.ste .n{color:var(--text);font-weight:600}
.ste em{font-style:normal;font-weight:400;font-size:12px;color:var(--text-3);margin-left:auto}
.ste .w{width:18px;display:flex;justify-content:center;flex:none}
.ste .w::before{content:"";width:8px;height:8px;border-radius:50%;border:1.5px solid var(--border-ctl)}
.ste .cc-spinner{width:13px;height:13px;margin:0 2.5px;color:var(--teal);flex:none}
details summary{display:flex;align-items:center;gap:7px;min-height:32px;cursor:pointer;font-size:13px;font-weight:600;color:var(--text-2);list-style:none}
details summary::-webkit-details-marker{display:none}
details[open] summary svg{transform:rotate(90deg)}
.pln{margin:0;padding-left:20px;display:flex;flex-direction:column;gap:7px;font-size:14px;line-height:1.55}
.tf{flex:none;padding:13px 20px 18px;border-top:1px solid var(--hair)}
.dec{display:flex;align-items:center;gap:12px;margin-bottom:12px;font-size:13px;color:var(--text-2);line-height:1.5}
.fi{display:flex;align-items:center;gap:12px;padding:8px 12px;font-size:14px}
.ib{width:34px;height:34px;border-radius:10px;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)}
.cardt{margin:0 12px;padding:12px 14px;border-radius:13px;background:var(--fill);font-size:13.5px;line-height:1.75}
.fl{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:11px;font-size:13px}
.fl.on{background:var(--active-tint);font-weight:600}
.diff{font-variant-ligatures:none;border-radius:14px}
.dl{line-height:25px}
.dl.add{background:color-mix(in srgb,var(--green) 14%,transparent)}.dl.add .s{color:var(--ink-green)}
.dl.del{background:color-mix(in srgb,var(--red) 11%,transparent)}.dl.del .s{color:var(--ink-red)}
.ord{display:flex;align-items:center;gap:11px;padding:9px 0;font-size:13.5px}
.ord .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.ord+.ord{border-top:1px solid var(--hair)}
.tabs2{display:flex;align-items:center;gap:6px;height:46px;padding:0 16px;border-bottom:1px solid var(--hair);flex:none}
.tb2{display:inline-flex;align-items:center;gap:5px;height:30px;padding:0 11px;border:0;border-radius:9px;background:none;font-size:13px;color:var(--text-2);cursor:pointer}
.tb2:hover{background:var(--hover-tint)}.tb2.on{background:var(--active-tint);color:var(--text);font-weight:600}
.cls{display:flex;padding:5px;margin:0 -7px 0 1px;border-radius:7px;color:var(--text-3)}.cls:hover{background:var(--hover-tint)}
.op .n{margin-left:auto;font-size:12px;color:var(--text-3)}
.pk{padding:16px 18px}.pk>h3{margin:0 0 10px;font-size:15px;font-weight:700}
.vst{display:flex;align-items:center;gap:11px;min-height:42px;font-size:13.5px}.vst+.vst{border-top:1px solid var(--hair)}
.vst em{font-style:normal;color:var(--text-3);font-size:12.5px;margin-left:auto}
.vst .cc-spinner{width:15px;height:15px;margin:0 1.5px;color:var(--teal);flex:none}.vst .o{width:9px;height:9px;margin:0 4.5px;border-radius:50%;border:1.5px solid var(--border-ctl);box-sizing:border-box;flex:none}
.err{white-space:pre-wrap;word-break:break-word}
.kid{width:100%;display:flex;align-items:center;gap:10px;min-height:46px;padding:0;border:0;background:none;text-align:left;cursor:pointer;font-size:14px}
.kid em{font-style:normal;font-size:12.5px;color:var(--text-3);margin-left:auto;flex:none}.kid em.warn{font-weight:600}
.kdot{width:9px;height:9px;border-radius:50%;flex:none;margin:0 2px}
.kin{margin:0 0 12px 23px;padding:12px 14px;border-radius:13px;background:var(--fill);font-size:13.5px;line-height:1.6}
.wts{display:flex;align-items:center;gap:8px;padding:0 6px 9px;font-size:13px;color:var(--text-2)}
.rpt{display:flex;flex-direction:column;padding:4px 14px;margin-bottom:8px}
.rpt button{display:flex;align-items:center;gap:10px;min-height:42px;padding:0;border:0;background:none;font-size:13.5px;text-align:left;cursor:pointer}.rpt button+button{border-top:1px solid var(--hair)}
#feed{background:var(--surface);position:absolute;right:14px;top:54px;width:392px;z-index:40;padding:6px 8px 10px}
.nw{display:flex;gap:11px;padding:10px 10px;border-radius:12px;font-size:13.5px;line-height:1.5}.nw+.nw{margin-top:1px}.nw b{font-weight:600}.nw .f12{display:block;margin-top:1px}
.nw>i{width:8px;height:8px;border-radius:50%;background:var(--blue);flex:none;margin-top:7px}.nw.old>i{background:none}
.pkp{margin:2px 10px 10px 57px;padding:12px 14px;border-radius:13px;background:var(--fill);font-size:13px;line-height:1.55}
.kv{display:grid;grid-template-columns:92px 1fr;gap:9px 12px;font-size:13.5px}.kv>span:nth-child(odd){color:var(--text-3)}
.toastw{position:absolute;left:0;right:0;bottom:104px;display:flex;justify-content:center;z-index:70;pointer-events:none}
"""

ME, WF, LN, ZL, ZT, CC = (("林", "#FFC9A8,#F08F7A"), ("王芳", "#7FB2FF,#4C7DF0"), ("李娜", "#F5A3C7,#D96BA0"), ("赵磊", "#8FD8C9,#3FAE9A"),
                          ("周婷", "#C3A8FF,#8E6BEA"), ("陈晨", "#FFC38A,#F08A5D"))
DOT = {"wait": "blue", "ask": "orange", "run": "teal", "done": "green", "stop": "text-3"}


def b(t, kind="sec", act="soon", sm=False, extra=""):
    return f'<button class="cc-btn cc-btn-{kind}{" cc-btn-sm" if sm else ""}" data-act="{act}"{extra}>{t}</button>'


def sct(t, body):
    return f'<div class="sct"><div class="f12 t3 w6">{t}</div>{body}</div>'


def checks(*a):
    return '<div class="cks">' + "".join(f"<span>{CK()}{t}</span>" for t in a) + "</div>"


def mine(t, why, act="改"):
    fix = f' data-fix="{t}"' if act == "改" else ""
    return (f'<div class="row g10" style="padding:5px 0"><div class="col grow" style="min-width:0"><span class="f13 w6" style="line-height:1.5">{t}</span>'
            f'<span class="f12 t3" style="line-height:1.5">{why}</span></div>{b(act, act="fix" if act == "改" else "did", sm=True, extra=fix)}</div>')


def files(n, add, rm, where):
    return (f'<div class="row g8 f13">{I("git", 14, style="color:var(--text-3)")}<span class="grow">{where} · {n} 个文件 <span style="color:var(--ink-green)">+{add}</span> '
            f'<span style="color:var(--ink-red)">−{rm}</span></span><button class="cc-btn cc-btn-sec cc-btn-sm" data-open="code">看代码</button></div>')


def more(t, k):
    """结果里的小链接：在右边打开一个标签"""
    return f'<button class="cc-btn cc-btn-ghost cc-btn-sm" style="margin:8px 0 0 -10px" data-open="{k}">{t}{I("chevr", 13, 2.2)}</button>'


def order(*rows):
    return "".join(f'<div class="ord"><span class="no">{i}</span><div class="grow"><div class="w6">{n}</div><div class="f12 t3">{d}</div></div><span class="mono f12 t2">{v}</span></div>' for i, (n, d, v) in enumerate(rows, 1))


ORDER = order(("考勤服务", "先发", "2.31.0 → 2.31.1"), ("考勤前端", "服务发成功了才发", "2.17.4 → 2.17.5"))
SHOTS = '<div class="two"><div class="shot" data-s="before" data-cap="修之前"></div><div class="shot" data-s="after" data-cap="修好后"></div></div>'


def task(t, who, st, sub, no, where, say, first, steps, at, body="", dec="", ph="", src="", pic=False, tail=""):
    """一个任务：列表里一行 + 右边打开后的内容。steps = [(名字, 用时)]，at = 做到第几步（从 0 数）"""
    return dict(t=t, who=who, st=st, sub=sub, no=no, where=where, say=say, first=first, steps=steps, at=at, body=body, dec=dec, ph=ph, src=src, pic=pic, tail=tail)


S4 = lambda *m: list(zip(["重现问题", "找到原因", "改代码", "在浏览器里自己测"], m + ("",) * 4))
PASS = lambda who: f'<span class="grow">通过后自动发到测试环境，通知{who}复测</span>{b(I("check", 15, 2.6) + "通过", "pri", "pass")}'
FIXPH = "哪里不对？写一句，AI 接着改"

ORB = f'<span class="orb o28">{I("spark", 13, style="color:#fff")}</span>'
TASKS = {
    "bug": task("发起审批时点击分组，界面卡住", ME, "wait", "修好了，等你看", "M-106", "审批前端", "审批里点分组就卡死，帮我修一下", "代码在审批前端。我先照着点一遍，把卡住重现出来。",
                S4("1 分钟", "2 分钟", "3 分钟", "4 分钟"), 4, pic=True, dec=PASS("王芳"), ph=FIXPH, body='<div class="card rc">'
                + sct("修好了，看一眼", SHOTS + more("看录屏和截图", "ev")) + sct("什么原因", '<div class="f14">每点一次分组，都会把全公司的人重新加载一遍，加载完又自动点一次，来回循环就卡死了。现在只加载你点的那一组。</div>')
                + sct("检查过的", checks("点任意分组，1 秒内出来", "连续快点，不再卡住", "改之前不通过，改之后通过", "原有 214 个测试都通过")) + sct("改了哪里", files(1, 2, 1, "审批前端")) + "</div>"),
    "need": task("审批单加导出", ME, "wait", "做好了，替你定了 2 件", "M-107", "审批前端、审批服务", "审批单能导出吗，加一个", "我先看审批单列表，和考勤现有的导出怎么写的。",
                 [("看现有的导出", "2 分钟"), ("服务端加导出接口", "5 分钟"), ("列表页加按钮", "3 分钟"), ("在浏览器里自己测", "4 分钟")], 4, dec=PASS("王芳"), ph=FIXPH, body='<div class="card rc">'
                 + sct("做了什么", '<div class="f14">审批单列表右上角多了「导出」，按你当前筛选的结果导出。</div>')
                 + sct("我替你定的 · 2 件", mine("导出成 Excel", "和考勤导出一样") + mine("不带附件，只写附件名", "带附件要打成压缩包，单子多时要等几分钟"))
                 + sct("没做的", '<div class="f13 t2">手机上还不能导出；超过 1 万条没试过。</div>')
                 + sct("检查过的", checks("导出 320 条，和页面一致", "没权限的单不会导出来", "没权限的人看不到按钮", "原有 214 个测试都通过")) + sct("改了哪里", files(4, 98, 7, "2 个仓库")) + "</div>"),
    "plan": task("审批单加归档", ME, "wait", "计划写好了，等你点头", "M-105", "审批服务、审批前端", "审批单要能归档，归档后列表里默认不显示", "这件事要改数据库。你定过「改数据库以前先给我看计划」，所以我先写计划，还没动代码。",
                 [("看现在的审批单怎么存", "2 分钟"), ("写计划", "1 分钟")], 2, ph="想改哪一条？写一句", dec=f'<span class="grow">你点头以前，AI 改不了代码</span>{b("就按这个做", "pri", "okplan")}', body='<div class="card rc">'
                 + sct("打算这么做", '<ol class="pln"><li>审批单表加一列「归档时间」，已有的单都算没归档</li><li>审批单详情加「归档」，能撤回</li><li>列表默认不显示归档的，筛选里能选出来</li></ol>')
                 + sct("这次不做", '<div class="f13 t2">自动归档、批量归档。</div>') + sct("怎么算做好", '<div class="f13 t2">归档后列表里看不到，筛选能找到；撤回后又回到列表；已有的单一张不少。</div>')
                 + sct("会改到", f'<div class="row g8 f13">{I("server", 14, style="color:var(--text-3)")}<span>审批服务：数据库 1 张表、2 个接口</span></div><div class="row g8 f13" style="margin-top:5px">{I("git", 14, style="color:var(--text-3)")}<span>审批前端：详情页、列表页</span></div>') + "</div>"),
    "stop": task("工资条打不开", WF, "ask", "停下了，缺测试账号", "HR-3107", "薪酬前端", "点「我的工资条」一直白屏，别的同事也一样", "页面地址写在单子里，代码在薪酬前端。", [("找到原因", "3 分钟"), ("改代码", "2 分钟"), ("跑能跑的检查", "1 分钟"), ("在浏览器里自己测", "缺账号")], 3,
                 src="Jira", ph="或者告诉 AI 别的办法", body='<div class="card" style="padding:16px;border-color:color-mix(in srgb,var(--orange) 45%,var(--stroke))">'
                 f'<div class="row g8">{I("alert", 17, 2.2, "color:var(--ink-orange)")}<span class="f15 w7">缺一个能看工资条的测试账号</span></div><div class="f13 t2" style="margin:5px 0 12px">工资条要登录才能打开，现有的账号看不到。加上以后 AI 自己接着做，不用再点。</div>'
                 f'<div class="two"><input class="cc-input" aria-label="账号" placeholder="账号"><input class="cc-input" type="password" aria-label="密码" placeholder="密码"></div><div class="f12 t3" style="margin:8px 0 14px">加密存在「薪酬前端」的测试环境里，只用来测试，AI 看不到密码。</div>'
                 f'<div class="row g10">{b("加上，接着做", "pri", "acct")}{b("不测这一步，直接给我看")}<span class="grow"></span>{more("看日志", "logs").replace("margin:8px 0 0 -10px", "")}</div></div>'),
    "ship": task("考勤部门筛选失效", LN, "wait", "赵磊复测通过，可以发布了", "TK-20862", "考勤服务、考勤前端", "部门选了研发，列表里还有别的部门的人", "先看筛选条件传到哪一步丢了。",
                 [("修好，自己测过", "昨天 16:20"), ("林某看过，通过", "昨天 17:05"), ("发到测试环境", "昨天 17:12"), ("赵磊复测通过", "今天 14:10")], 4, src="Tita", ph="先不发？写一句为什么", dec=f'<span class="grow">发布后所有人都会用到</span>{b(I("rocket", 15) + "发布到正式环境", "pri", "ship")}', body='<div class="card rc">'
                 + sct("复测结果", f'<div class="row g10">{avatar("赵磊", "#8FD8C9,#3FAE9A", "green", 30, 10)}<div><div class="f13 w6">赵磊：通过</div><div class="f12 t3">选了 3 个部门，人都对得上</div></div></div>')
                 + sct("要发布 2 个，按顺序", ORDER) + sct("一起发出去的", f'<div class="row g8 f13"><span class="grow">还会带上别人的 4 个提交</span>{b("看是哪些", sm=True)}</div>')
                 + sct("什么原因", '<div class="f13 t2">切换部门时，旧的筛选条件没有清掉。</div>') + "</div>"),
    "run": task("进度条切换周期不刷新", ME, "run", "", "M-108", "目标前端", "进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下", "我负责进度条这一件，看板拖拽在另一个任务里。", S4("2 分钟", "3 分钟", "2 分钟", "1 分钟"), 3, ph="想补充什么？直接说",
                dec=f'<span class="grow">做完会自动告诉你</span>{b("停下", act="stop")}', tail='<div class="me">切到季度也试一下</div><div class="aim">' + ORB + '<div class="grow"><div class="by">AI 同事</div>好，这一步会一起测季度。</div></div>',
                body=f'<div class="card" style="padding:12px 14px"><div class="row g10"><div class="col grow"><span class="f13 w6">AI 正在打开「目标」页面测</span><span class="f12 t3">用测试环境的普通员工账号，不占你的电脑</span></div>{b(I("eye", 14) + "看画面", sm=True)}</div></div>'),
    "run2": task("看板拖拽后弹回去", ME, "run", "", "M-109", "目标前端", "进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下", "我负责看板拖拽这一件，先重现一遍。", S4("2 分钟"), 1, ph="想补充什么？直接说", dec=f'<span class="grow">做完会自动告诉你</span>{b("停下", act="stop")}'),
    "multi": task("审批单能批量转交", ME, "ask", "拆出来的「转交接口」要问你", "M-110", "审批服务、审批前端", "离职的人名下的审批单，要能一次转给别人", "这件事分得开，我拆成 3 件同时做，做完一起给你看。",
                  [("看现在怎么转交", "2 分钟"), ("分成 3 件同时做", ""), ("合在一起测一遍", "")], 1, ph="想补充什么？直接说", body="@KIDS@"),
    "d1": task("补卡提交后一直转圈", ZT, "done", "今天 11:20 发布", "HR-3105", "考勤前端", "补卡点提交后一直转圈", "我先重现一遍。", [("修好，自己测过", "昨天"), ("复测通过", "今天 10:40"), ("发布到正式环境", "今天 11:20")], 3, src="Jira", ph="还有问题？接着说", body="<div>已经发布，所有人都能用了。</div>"),
    "d2": task("考勤导出部门名乱码", ZL, "done", "昨天发布", "TK-20840", "考勤服务", "导出的表里部门名是乱码", "我先导一份看看。", [("修好，自己测过", "前天"), ("复测通过", "昨天"), ("发布到正式环境", "昨天")], 3, src="Tita", ph="还有问题？接着说", body="<div>已经发布，所有人都能用了。</div>"),
}

KIDS = ('<div class="card rc"><div class="sct"><div class="f12 t3 w6">分成 3 件同时做</div>'
        '<button class="kid" aria-expanded="true"><span class="kdot" style="background:var(--orange)"></span><b class="ell">转交接口</b><em class="warn">停下来问你</em></button>'
        f'<div class="kin"><div class="f12 t3">审批服务 · 第 2 步，共 3 步</div><div class="w6" style="margin:4px 0 10px;font-size:14px">已经批完的单，也要一起转吗？</div><div class="row g8">{b("只转没批完的", "pri", sm=True)}{b("全都转", sm=True)}</div>'
        '<div class="f12 t3" style="margin-top:9px">我建议只转没批完的：批完的单换了人，以后查不到是谁批的。</div></div>'
        '<button class="kid" aria-expanded="false" style="border-top:1px solid var(--hair)"><span class="kdot" style="background:var(--teal)"></span><b class="ell">选人和转交按钮</b><em>第 2 步，共 3 步</em></button>'
        '<button class="kid" aria-expanded="false" style="border-top:1px solid var(--hair)"><span class="kdot" style="background:var(--green)"></span><b class="ell">转交记录</b><em>3 步都做完了</em></button></div></div>')
TASKS["multi"]["body"] = KIDS
TASKS["multi"]["only"] = "split"

PJ = {"appr": "审批", "att": "考勤", "goal": "目标", "pay": "薪酬"}
for _k, _p in {"bug": "appr", "need": "appr", "plan": "appr", "multi": "appr", "ship": "att", "d1": "att", "d2": "att", "run": "goal", "run2": "goal", "stop": "pay"}.items():
    TASKS[_k]["pj"] = _p

# 第一个是全局 AI，不在项目列表里，能看到自己有权限的所有项目；后面是项目
PROJECTS = [
    dict(id="mine", n="全局 AI", d="看得到所有项目", log=[
        {"ai": "<p>早上好，有 2 件要你处理：</p><ul><li>考勤：部门筛选失效，赵磊复测通过，可以发布了</li><li>薪酬：工资条打不开，缺一个测试账号</li></ul>", "k": ["ship", "stop"]},
        {"me": "审批里点分组就卡死，帮我修一下", "pic": 1}, {"ai": "<p>这是「审批」的事，已经交过去修了。</p>", "k": ["bug"]},
        {"ai": "<p>「审批」那边修好了，等你看一眼。</p>", "see": "bug"},
        {"me": "工资条打不开那件，到哪了？"}, {"ai": "<p>在「薪酬」里。代码改完了，停在最后一步：缺一个能看工资条的测试账号。</p>", "see": "stop"},
        {"me": "所有项目里，还有哪些在等我？"}, {"ai": "<p>5 件：审批 3 件，考勤 1 件，薪酬 1 件。最急的是考勤那件，就等你点发布。</p>", "see": "ship"}]),
    dict(id="appr", n="审批", d="你、王芳", log=[
        {"me": "审批里点分组就卡死，帮我修一下", "pic": 1, "g": 1}, {"ai": "<p>我来修，先把卡住重现一遍。</p>", "k": ["bug"]},
        {"ai": "<p>修好了，等你看一眼。原因是每点一次分组，都会把全公司的人重新加载一遍；现在只加载你点的那一组。</p>", "see": "bug"},
        {"me": "审批单要能归档，归档后列表里默认不显示"}, {"ai": "<p>这件事要改数据库，我先写计划给你看。</p>", "k": ["plan"]},
        {"me": "审批单能导出吗，加一个。考勤那边是导出成什么的？"}, {"ai": "<p>我查了「考勤」项目，那边导出的是 Excel，这边照着做。前端和服务都要改。</p>", "k": ["need"]},
        {"ai": "<p>导出做好了，等你看一眼。你没说的两处，我先这么定：</p><ul><li>导出成 Excel，和考勤一样</li><li>不带附件，只写附件名</li></ul><p>手机上还不能导出，这次没做。</p>", "see": "need"}]),
    dict(id="att", n="考勤", d="你、赵磊、李娜", log=[{"me": "考勤这周还有什么没发？"}, {"ai": "<p>还有 1 件：「考勤部门筛选失效」。赵磊刚复测通过，要先发服务，再发前端。</p>", "see": "ship"}]),
    dict(id="goal", n="目标", d="只有你", log=[{"me": "进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下"}, {"ai": "<p>这是两件事，我分开同时修。</p>", "k": ["run", "run2"]}]),
    dict(id="pay", n="薪酬", d="你、王芳", log=[{"me": "工资条打不开是怎么回事？"}, {"ai": "<p>代码已经改完了，停在最后一步：要打开工资条看一眼，现有的测试账号没有权限。</p>", "see": "stop"}]),
]


def plist():
    return f'''<nav class="glass pn plist" id="plist" aria-label="项目"><header class="hd ph" style="padding-right:10px"><h2 class="f16 w7 grow">项目</h2><button class="cc-icon-btn" data-act="newp" aria-label="新建项目">{I("plus", 17, 2.2)}</button></header>
  <div class="sc" style="padding:12px 8px" id="pjs"></div></nav>'''


def chat():
    return f'''<main class="glass pn chat">
<header class="hd"><div class="grow" style="min-width:0"><h1 class="ell" id="pjn" style="font-size:16px;font-weight:700;line-height:1.35"></h1><div class="f12 t3 ell" id="pjd"></div></div><button class="cc-btn cc-btn-ghost cc-btn-sm" id="news" data-act="news" aria-haspopup="dialog">{I("bell", 15)}动态<span class="cc-tag cc-tag-b">3</span></button></header>
<div id="feed" class="cc-menu hide" role="dialog" aria-label="动态">{feed()}</div>
<div class="sc" id="ls"><div class="mid" id="log"></div></div>
<div class="ft"><div class="mid"><div id="wts" class="hide">{waits()}</div><form class="gbord" id="say"><input aria-label="和 AI 同事说" autocomplete="off"><button type="button" class="plain" data-act="soon" aria-label="说话">{I("mic", 18)}</button><button type="button" class="plain" data-act="soon" aria-label="加图片或文件">{I("paperclip", 18)}</button><button class="snd ai" style="width:40px;height:40px;border-radius:13px" aria-label="发送">{I("arrowup", 18, 2.4)}</button></form></div></div></main>'''


def mi(ic, t, d="", on=False, attr='data-act="soon"', n=""):
    sub = f"<em>{d}</em>" if d else ""
    return f'<button class="cc-menu-item op{" is-selected" if on else ""}" role="menuitem" {attr}>{I(ic, 16)}<span class="cc-mi-main"><b>{t}</b>{sub}</span>{f'<span class="n">{n}</span>' if n else ""}</button>'


HR = '<div class="cc-menu-divider"></div>'


def opens():
    """任务右边能打开的标签，插件带来的也在这里"""
    o = lambda ic, t, k: mi(ic, t, attr=f'data-open="{k}"')
    return (o("code", "代码改动", "code") + o("image", "证据", "ev") + o("terminal", "执行日志", "logs") + o("rocket", "发布", "rel")
            + o("list", "任务信息", "info")
            + HR + mi("pkg", "看板", "来自插件「研发看板服务」") + HR + mi("expand", "放大看", attr='data-act="big"'))


def side():
    return f'''<aside class="glass pn side" id="side" aria-label="任务">
<div class="col grow" id="s-list" style="min-height:0"><header class="hd"><div class="cc-seg" role="tablist"><button role="tab" data-act="tab" data-k="tasks">任务</button><button role="tab" data-act="tab" data-k="files">资料</button></div><span class="grow"></span><button class="cc-btn cc-btn-ghost cc-btn-sm" id="allb" data-act="all">全部任务{I("chevr", 13, 2.2)}</button></header>
  <div class="sc" style="padding:0 8px 16px"><div id="tasks"></div><div id="files" class="hide"></div></div></div>
<div class="col grow hide" id="s-all" style="min-height:0">{everyone()}</div>
<div class="col grow hide" id="s-task" style="min-height:0"><header class="hd" style="padding-left:12px"><button class="cc-icon-btn" data-act="back" aria-label="回到任务列表">{I("chevl", 19, 2.2)}</button>
  <div class="grow" style="min-width:0"><h2 class="ell" id="tt" style="font-size:15px;font-weight:700;line-height:1.35"></h2><div class="f12 t3 ell" id="td"></div></div><span id="tg"></span><button class="cc-btn cc-btn-sec cc-btn-sm" data-act="op" id="opb" aria-haspopup="menu" aria-expanded="false">打开{I("chevd", 13, 2.2)}</button><button class="cc-icon-btn hide" id="small" data-act="small" aria-label="缩回右边">{I("x", 17, 2.2)}</button></header>
  <div id="opm" class="cc-menu hide" role="menu">{opens()}</div>
  <div class="tabs2 hide" id="tabs" role="tablist"></div>
  <div class="sc" id="ts"><div class="tbody" id="tb"></div></div>
  <div class="tf"><div class="dec" id="dec"></div><form class="box" id="re"><span class="idt mono" id="tid"></span><input aria-label="在这个任务里回话" autocomplete="off"><button class="snd" aria-label="发送">{I("arrowup", 17, 2.4)}</button></form></div></div></aside>'''


def res(mine):
    """右栏「资料」：项目的规矩、记住的、代码、文件、谁能看；全局 AI 放跨项目的那几样"""
    fi = lambda ic, n, d: f'<div class="fi"><span class="ib">{I(ic, 16)}</span><div class="grow" style="min-width:0"><div class="w6 ell">{n}</div><div class="f12 t3 ell">{d}</div></div></div>'
    gh = lambda t, act="改": f'<div class="gh"><span class="grow">{t}</span>{f'<button class="cc-btn cc-btn-ghost cc-btn-xs" data-act="soon">{act}</button>' if act else ""}</div>'
    who = lambda n, g, t, d: f'<div class="fi">{avatar(n, g, "green", 34, 12 if len(n) == 1 else 11)}<div class="grow"><div class="w6">{t}</div><div class="f12 t3">{d}</div></div></div>'
    if mine:
        return (gh("AI 同事在这里做什么", "") + '<div class="cardt">你有权限的 4 个项目都能查，不用每次问你。<br>要改代码的，交给那个项目去做，这里不改。<br>要把查到的写进别人也看得到的项目，会先问你。</div>'
                + gh("你的习惯", "看全部 6 件") + '<div class="cardt">先说结论，再说过程。<br>发布以前提醒你看一眼影响谁。</div>'
                + gh("定时", "加") + fi("clock", "每天早报", "工作日 9:00 · 发到这段对话") + fi("clock", "每周发布回顾", "周五 17:00 · 发到这段对话")
                + gh("我的电脑", "") + fi("monitor", "AI 同事用的电脑", "休眠中，要用时自己醒"))
    return (gh("规矩") + '<div class="cardt">改数据库以前，先给我看计划。<br>界面上的字都用中文。</div>' + gh("AI 记住的", "看全部 23 件") + '<div class="cardt">审批的测试账号只能看产品部。<br>导出统一用 Excel。</div>'
            + gh("代码", "加仓库") + fi("git", "审批前端", "从 main 开分支 · 能发测试和正式") + fi("git", "审批服务", "从 main 开分支 · 能发测试和正式")
            + gh("文件和链接", "加") + fi("file", "审批改版需求.docx", "昨天加的") + fi("link", "审批流程说明", "网页链接")
            + gh("谁能看", "加人") + who("林", ME[1], "你", "建项目的人") + who("王芳", WF[1], "王芳", "能提事情、复测"))


def everyone():
    """全部任务：你有权限的项目里所有人的事，原来的工单列表"""
    rows = [("bug", "", "林某", "修好了，等人看", "b", "10:12"), ("need", "", "林某", "做好了，等人看", "b", "10:31"), ("plan", "", "林某", "计划等点头", "b", "10:05"), ("stop", "Jira", "林某", "停下了，缺测试账号", "o", "昨晚 03:09"), ("ship", "Tita", "林某", "可以发布了", "b", "14:10"),
            ("run", "", "林某", "进行中", "t", "刚刚"), ("run2", "", "林某", "进行中", "t", "刚刚"), (("目标对齐后父目标不更新", CC, "目标"), "Jira", "还没人", "没找到代码，等人认领", "r", "09:40"), (("审批单撤回后状态错乱", ("孙浩", "#9EDB9A,#4FB06A"), "审批"), "Tita", "陈晨", "等提单人确认", "g", "昨天"),
            (("请假天数多算一天", ZT, "考勤"), "Jira", "周婷", "进行中", "t", "3 分钟前"), ("d1", "Jira", "林某", "已发布", "g", "11:20"), ("d2", "Tita", "林某", "已发布", "g", "昨天")]
    tr = ""
    for k, src, fix, st, c, tm in rows:
        t, who, pj = (TASKS[k]["t"], TASKS[k]["who"], PJ[TASKS[k]["pj"]]) if isinstance(k, str) else k
        tag = f'<span class="sc10 sc-{"j" if src == "Jira" else "t"}">{src}</span>' if src else '<span class="f12 t3">自己说的</span>'
        open_ = f' data-task="{k}" style="cursor:pointer"' if isinstance(k, str) else ""
        tr += (f'<tr{open_}><td><div class="row g10">{avatar(who[0], who[1], {"b": "blue", "o": "orange", "t": "teal", "r": "red", "g": "green"}[c], 30, 10)}<span class="w6 ell">{t}</span></div></td><td>{pj}</td><td>{tag}</td>'
               f'<td{" class=warn" if fix == "还没人" else ""}>{fix}</td><td><span class="cc-tag cc-tag-{c}">{st}</span></td><td class="t3">{tm}</td></tr>')
    sel = lambda n: f'<button class="cc-btn cc-btn-sec cc-btn-sm" data-act="soon">{n}{I("chevd", 13, 2.2)}</button>'
    return f'''<header class="hd"><button class="cc-icon-btn" data-act="small" aria-label="回到全局 AI">{I("chevl", 19, 2.2)}</button><h2 class="f16 w7" style="white-space:nowrap">全部任务</h2><span class="f13 t3" style="white-space:nowrap">你能看到的 23 件</span><span class="grow"></span>
  {sel("项目")}{sel("来源")}{sel("状态")}{sel("谁在修")}{sel("类型")}<label class="cc-search" style="width:170px;height:32px">{I("search", 14)}<input aria-label="搜任务" placeholder="搜任务"></label>{b(I("plus", 14, 2.2) + "新建", "pri", sm=True)}</header>
  <div class="sc all"><table class="cc-table"><thead><tr><th>什么事</th><th style="width:80px">项目</th><th style="width:90px">来源</th><th style="width:90px">谁在修</th><th style="width:190px">到哪了</th><th style="width:100px">更新</th></tr></thead><tbody>{tr}</tbody></table></div>'''


def pk(t, body, right=""):
    return f'<div class="card pk"><div class="row g8" style="margin-bottom:10px"><span class="sec grow">{t}</span>{right}</div>{body}</div>'


def vst(*rows):
    """竖着排的步骤：(名字, 状态 ok/run/err/wait, 右边的话)"""
    mk = {"ok": CK(), "run": '<span class="cc-spinner"></span>', "err": CK("orange", "!"), "wait": '<span class="o"></span>'}
    return "".join(f'<div class="vst">{mk[s]}<span class="{"t3" if s == "wait" else "w6" if s != "ok" else ""}">{n}</span><em>{d}</em></div>' for n, s, d in rows)


def code():
    L = [("", 38, "export function GroupPicker({ onSelect }) {"), ("", 39, "  const { loading, loadMembers } = useMembers();"), ("", 40, ""), ("", 41, "  const onPick = (group) =&gt; {"), ("del", 42, "    loadAllMembers().then(() =&gt; onPick(group));"),
         ("add", 42, "    if (loading === group.id) return;"), ("add", 43, "    loadMembers(group.id);"), ("", 44, "    setActive(group);"), ("", 45, "    onSelect(group);"), ("", 46, "  };"), ("", 47, ""), ("", 48, "  return ("), ("", 49, "    &lt;GroupList groups={groups} active={active} /&gt;"), ("", 50, "  );"), ("", 51, "}")]
    s = {"add": "+", "del": "−", "": " "}
    rows = "".join(f'<div class="dl {c}"><span class="n">{n}</span><span class="s">{s[c]}</span><span>{t}</span></div>' for c, n, t in L)
    return f'''<div class="row g8"><span class="fl on">{I("file", 15)}GroupPicker.tsx<span style="color:var(--ink-green)">+2</span><span style="color:var(--ink-red)">−1</span></span><span class="grow"></span><span class="f12 t3">审批前端 · 改了 1 个文件</span></div>
<div class="diff"><div class="fh"><span class="grow mono">src/approval/GroupPicker.tsx</span></div>{rows}</div>
<div class="card rc">{sct("AI 说为什么这么改", '<div class="f13 t2">原来每次点击都重新加载全部人员，加载完又触发一次点击。现在同一组正在加载时不重复触发，也只加载这一组。</div>')}{sct("第二个 AI 又看了一遍", f'<div class="row g8 f13">{CK()}没有发现问题</div>')}</div>'''


def evidence():
    m = lambda s, tag, c, d: f'<div class="col g8"><div class="shot" data-s="{s}" data-cap="none" style="height:190px"></div><div class="row g8 f13"><span class="tag tg-{c}">{tag}</span><span class="t2">{d}</span></div></div>'
    return (f'<div class="two">{m("before", "修之前", "o", "录屏 18 秒")}{m("after", "修好后", "g", "录屏 41 秒")}</div>'
            + pk("一步步测过的", vst(("打开「发起审批」", "ok", "录屏 0:00"), ("依次点 3 个分组，都等人员出来", "ok", "录屏 0:12"), ("连续快点，不再卡住", "ok", "录屏 0:31"), ("选中审批人，能提交", "ok", "截图 2")), '<span class="f12 t3">用普通员工账号，在测试环境</span>')
            + pk("你发来的", f'<div class="row g12">{shot("150px", 92)}<span class="f13 t2">卡住时的截图</span></div>'))


def logs():
    err = '''<span class="d">[03:08:41] 打开 https://test.example.com/salary/mine</span>
<span class="d">[03:08:43] 用 salary-staff-02 登录（普通员工）</span>
<span class="h"><span class="e">403 没有权限：这个账号不能看工资条</span></span>    at checkAccess (salary-web/src/router/guard.ts:88)
    返回：{"msg":"当前账号无工资条查看权限"}
    登录信息：<span class="w">••••••••（已隐藏）</span>
<span class="d">[03:09:02] 停下，等人补账号</span>'''
    copy = f'<button class="cc-btn cc-btn-ghost cc-btn-sm" data-act="soon">{I("copy", 14)}复制</button>'
    return (pk("走到哪了", vst(("找到原因", "ok", "3 分钟"), ("改代码", "ok", "2 分钟"), ("跑能跑的检查", "ok", "1 分钟"), ("在浏览器里自己测", "err", "停在这里 · 试了 2 次")))
            + pk("第 2 次 · 昨晚 03:08", f'<div class="err">{err}</div>', copy)
            + pk("AI 怎么看", '<div class="f13" style="line-height:1.75">代码改完了，检查也通过；只差在页面上看一眼。两个测试账号都没有看工资条的权限，不是代码的问题。</div>'))


def release(ok=False):
    bad = '<span class="cc-tag cc-tag-g">已发布</span>' if ok else '<span class="cc-tag cc-tag-t">发布中</span>'
    return (pk("考勤服务", vst(("合回主分支", "ok", "14:12"), ("重新打包", "ok", "1 分 12 秒"), ("发布到正式环境", "ok", "14:14"), ("核对是不是真的生效", "ok" if ok else "run", "14:15" if ok else "正在核对版本")), '<span class="mono f12 t2">2.31.0 → 2.31.1</span>' + bad)
            + pk("考勤前端", vst(("发布到正式环境", "ok", "14:17"), ("核对是不是真的生效", "ok", "14:18")) if ok else '<div class="f13 t2">等考勤服务生效了再发。服务没发成功，这个就不发。</div>', '<span class="mono f12 t2">2.17.4 → 2.17.5</span>' + (bad if ok else '<span class="cc-tag cc-tag-n">等着</span>'))
            + '<div class="card rc">' + sct("一起发出去的", f'<div class="row g8 f13"><span class="grow">别人的 4 个提交</span>{b("看是哪些", sm=True)}</div>') + sct("发完通知", '<div class="f13">李娜、赵磊，还有你</div>') + sct("出了问题", '<div class="f13 t2">哪一步没成就停在哪一步，能从那一步再来。</div>') + "</div>")


def info():
    """「任务信息」：原来工单页右栏的内容和不常用的操作，没有的不显示"""
    who = lambda r, n, g, d: f'<div class="row g10" style="min-height:38px">{avatar(n, g, "green", 28, 10 if len(n) > 1 else 12).replace('<i style="background:var(--green)"></i>', "")}<span class="f13 w6">{n if n != "林" else "你"}</span><span class="f12 t3">{d}</span><span class="grow"></span><span class="f12 t3">{r}</span></div>'
    kv = lambda *a: '<div class="kv">' + "".join(f"<span>{k}</span><span>{v}</span>" for k, v in a) + "</div>"
    link = lambda t: f'<button class="cc-btn cc-btn-ghost cc-btn-sm" data-act="soon">{t}</button>'
    return (pk("谁来处理", who("修", "林", ME[1], "负责人") + who("复测", "赵磊", ZL[1], "今天 14:10 通过") + who("提出", "李娜", LN[1], "在 Tita 里提的"), link("改"))
            + pk("原单", kv(("编号", '<span class="mono">TK-20862</span>'), ("所属模块", "考勤"), ("优先级", "高"), ("要求完成", "1 月 5 日"), ("关注的人", "周婷、王芳")), link("去 Tita 看"))
            + pk("现在各处是哪一版", kv(("测试环境", '考勤服务 2.31.1 · 考勤前端 2.17.5 <span class="t3">昨天 17:12</span>'), ("正式环境", '考勤服务 2.31.0 · 考勤前端 2.17.4 <span class="t3">还没有这次的修改</span>')))
            + pk("经过", vst(("第 1 轮：你打回「换部门后页码没回到第 1 页」", "ok", "昨天 15:02"), ("第 2 轮：修好，你点了通过", "ok", "昨天 17:05"), ("赵磊复测通过", "ok", "今天 14:10")), link("每一轮改了什么"))
            + pk("和它一样的", f'<div class="row g10 f13"><span class="sc10 sc-j">Jira</span><span class="grow">HR-3098 部门选了研发还有别人</span><span class="t3">跟着这件一起好</span></div>')
            + f'<div class="row g8 wrap">{b("从头再来一轮")}{b("换个项目")}{b("标成完成")}{b("不修了", "ghost")}</div>')


def feed():
    """「动态」：全局 AI 对话头右边点开"""
    n = lambda t, d, old=False: f'<div class="nw{" old" if old else ""}"><i></i><div><b>{t}</b><span class="f12 t3">{d}</span></div></div>'
    return (f'<div class="row g8" style="padding:8px 10px 4px"><b class="f15 grow">动态</b>{b("都看过了", "ghost", sm=True)}</div>'
            + n("赵磊复测通过了「考勤部门筛选失效」", "考勤 · 14:10 · 可以发布了") + n("「工资条打不开」停下了", "薪酬 · 昨晚 03:09 · 缺一个测试账号") + n("从 Jira 收进来 2 件，已经开始修", "目标、考勤 · 昨晚 02:00")
            + n("这周发布了 6 件，平均 1 天修好", "每周发布回顾 · 周五 17:00", True) + n("「补卡提交后一直转圈」发布好了", "考勤 · 11:20", True))


def place():
    """还不知道放哪个项目的：在「等你处理」最上面，原地选"""
    b_ = lambda t, pri=False: b(t, "pri" if pri else "sec", sm=True)
    return (f'<button class="tk">{avatar("孙浩", "#9EDB9A,#4FB06A", "blue", 34, 11)}<span class="grow"><span class="nm ell">打印出来少一页</span><span class="sb ell">还不知道放哪个项目，选一下就开始修</span></span></button>'
            f'<div class="pkp"><div class="f12 t3">孙浩 · Jira HR-3121</div><div style="margin:3px 0 10px">「请假单打印出来只有第一页，第二页没了。」</div><div class="row g8 wrap">{b_("考勤", True)}{b_("审批")}{b_("别的项目")}{b("不用修", "ghost", sm=True)}</div>'
            '<div class="f12 t3" style="margin-top:9px">我觉得像「考勤」：请假单在那边，只是没找到打印的代码。</div></div>')


def waits():
    return f'<div class="wts">{I("clock", 14)}<span>在等 2 件事，都通过就告诉你</span><span class="t3 grow ell">发到测试环境</span>{b("取消", "ghost", "did", sm=True)}</div>'


def report(*rows):
    col = {"wait": "blue", "ask": "orange"}
    return '<div class="card rpt">' + "".join(f'<button data-task="{k}"><span class="kdot" style="background:var(--{col[TASKS[k]["st"] if s is None else s]})"></span><span class="f12 t3">{TASKS[k]["no"]}</span><b class="grow ell">{TASKS[k]["t"]}</b><span class="f12 t2">{w}</span></button>' for k, s, w in rows) + "</div>"


def dialogs():
    ship = f'''<div id="dlg" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="确认发布"><div style="padding:24px"><div class="f18 w7" style="line-height:1.4">发布「<span id="dn"></span>」到正式环境？</div>
  <p class="f14 t2" style="margin:6px 0 8px;line-height:1.6">发布后所有人都会用到。按顺序发，前一个没成功，后一个不会发。</p>{ORDER}<div class="f13 t2" style="padding:10px 0 0;border-top:1px solid var(--hair)">还会带上别人的 4 个提交。</div>
  <div class="row g10" style="justify-content:flex-end;margin-top:20px">{b("取消", "sec", "cancel")}{b("发布", "pri", "doship")}</div></div></div></div>'''
    tag = lambda t: f'<span class="cc-chip">{t}{I("x", 12, 2.2)}</span>'
    new = f'''<div id="dlgn" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="新建项目"><form id="newf" style="padding:24px"><div class="f18 w7">新建项目</div>
  <label class="lab" for="n1">名字</label><input id="n1" class="cc-input" autocomplete="off" placeholder="比如：报销改版">
  <label class="lab" for="n2">想做什么<em>选填</em></label><textarea id="n2" class="cc-textarea" style="height:76px" placeholder="一句话就行，以后能改"></textarea>
  <div class="lab">资料<em>选填，代码、文件、链接都行</em></div><div class="row g8 wrap"><span id="ntag" class="row g8 hide">{tag("报销前端")}{tag("报销改版需求.docx")}</span><button type="button" class="cc-btn cc-btn-sec cc-btn-sm" data-act="soon">{I("plus", 13, 2.2)}加</button></div>
  <div class="row g10" style="margin-top:22px"><span class="f13 t3 grow">只有你看得到，建好后能加人</span><button type="button" class="cc-btn cc-btn-sec" data-act="cancel">取消</button><button class="cc-btn cc-btn-pri">建好</button></div></form></div></div>'''
    return ship + new


TPL = {"check": CK(), "chevr": I("chevr", 14, 2.2), "x": I("x", 12, 2.4), "pic": shot("150px", 92), "code": code(), "ev": evidence(), "logs": logs(), "rel": release(), "relok": release(True), "info": info(), "place": place(), "rep2": report(("run2", "wait", "做完了，等你看")), "orb": ORB, "res-mine": res(True), "res-appr": res(False),
       **{f"av-{k}-{s}": avatar(x["who"][0], x["who"][1], c, 34, 11 if len(x["who"][0]) > 1 else 13) for k, x in TASKS.items() for s, c in DOT.items()},
       **{f"avq-{k}": avatar(x["who"][0], x["who"][1], "green", 30, 10).replace('<i style="background:var(--green)"></i>', "") for k, x in TASKS.items() if x["src"]},
       **{f"av-new-{s}": avatar(ME[0], ME[1], c, 34, 13) for s, c in DOT.items()}, **{f"{f}-{k}": x[f] for k, x in TASKS.items() for f in ("body", "dec", "tail")},
       "dec-pub": '<span class="grow">发布好了会自动告诉你</span>', "dec-run": TASKS["run2"]["dec"], "dec-pass": PASS("王芳"), "dec-ship": TASKS["ship"]["dec"]}

JS = r"""
(function(){
var $=function(s){return document.querySelector(s)},T=function(k){var e=$('#tpl-'+k);return e?e.innerHTML:''},timer;
var esc=function(t){return t.replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var v=new URLSearchParams(location.search).get('view')||'home',tasks=DATA.tasks,ids=Object.keys(tasks).filter(function(k){return!tasks[k].only||tasks[k].only===v}),pjs=DATA.pjs,cur='mine',last='appr',NM={res:'结果',code:'代码改动',ev:'证据',logs:'执行日志',rel:'发布',info:'任务信息'};
var open=null,tab='res',seq=0,pane='tasks',big=false,all=false;
var P=function(id){return pjs.filter(function(p){return p.id===(id||cur)})[0]},mineOf=function(id){return ids.filter(function(k){return id==='mine'||tasks[k].pj===id})};
var say=function(h,first){return'<div class="aim">'+(first?T('orb'):'<span class="sp"></span>')+'<div class="grow">'+(first?'<div class="by">AI 同事</div>':'')+h+'</div></div>'};
var isw=function(x){return x.st==='wait'||x.st==='ask'};
function step(x){if(x.st==='ask')return x.sub;return x.at>=x.steps.length?x.steps.length+' 步都做完了':'第 '+(x.at+1)+' 步，共 '+x.steps.length+' 步：'+x.steps[x.at][0]}
function show(id,on){$(id).classList.toggle('hide',!on)}
function draw(){
  var p=P(),log=p.log,mi=cur==='mine';
  document.querySelectorAll('.dki[data-go]').forEach(function(d){d.classList.toggle('on',(d.dataset.go==='mine')===mi)});if(!mi)last=cur;show('#plist',!mi);
  $('#pjs').innerHTML=pjs.slice(1).map(function(q){var n=mineOf(q.id).filter(function(k){return isw(tasks[k])}).length;return'<button class="pr'+(q.id===cur?' on':'')+'" data-pj="'+q.id+'" title="'+esc(q.n)+'"><span class="tile">'+esc(q.n[0])+'</span><span class="grow" style="min-width:0"><b class="ell">'+esc(q.n)+'</b><em class="ell">'+esc(q.d)+'</em></span>'+(n?'<span class="cnt">'+n+'</span>':'')+'</button>'}).join('');
  $('#pjn').textContent=p.n;$('#pjd').textContent=mi?'查所有项目的事，帮你找任务；要动手的交给对应的项目':'你和 AI 同事的对话 · 只有你看得到';show('#news',mi);show('#wts',v==='report'&&cur==='goal');show('#allb',mi&&pane==='tasks');
  $('#say input').placeholder=mi?'问进度、找任务，或说件新的事':'说说「'+p.n+'」的事，或贴张截图';
  var nb=mineOf('mine').filter(function(k){return isw(tasks[k])}).length+(v==='where'?1:0),d=$('[data-go=pj] b');d.textContent=nb;d.classList.toggle('hide',!nb);
  $('#log').innerHTML=log.length?log.map(function(m,i){
    if(m.me)return(m.g?'<div class="frm">从全局 AI 交过来的</div>':'')+(m.pic?'<div class="pic">'+T('pic')+'</div>':'')+'<div class="me">'+esc(m.me)+'</div>';
    return say('<div class="say">'+(m.rep?T(m.rep):'')+m.ai+(m.k||[]).map(function(k){return'<button class="ln0" data-task="'+k+'"><span class="el"></span><b class="ell">'+esc(tasks[k].t)+'</b><em>'+step(tasks[k])+'</em></button>'}).join('')+
      (m.see&&isw(tasks[m.see])?'<div style="margin-top:10px"><button class="cc-btn cc-btn-sec" data-task="'+m.see+'">'+(mi?'去「'+P(tasks[m.see].pj).n+'」'+(tasks[m.see].st==='ask'?'处理':'看'):tasks[m.see].st==='ask'?'去处理':'看结果')+'</button></div>':'')+(m.pick?'<div class="row g8" style="margin-top:10px;flex-wrap:wrap">'+pjs.slice(1).map(function(q){return'<button class="cc-btn cc-btn-sec" data-pick="'+q.id+'" data-i="'+i+'">'+esc(q.n)+'</button>'}).join('')+'</div>':'')+'</div>',!i||!!log[i-1].me)}).join('')
   :'<div style="padding-top:150px"><h1 style="font-size:26px;font-weight:700">有什么要做的？</h1><p class="f14 t2" style="margin:8px 0 18px">Bug、需求、想问的，直接跟 AI 同事说就行。</p><div class="row g10"><button class="cc-btn cc-btn-sec" data-act="plan">先帮我列个计划</button><button class="cc-btn cc-btn-sec" data-act="soon">连上代码仓库</button></div></div>';
  $('#tasks').innerHTML=[['等你处理',isw],['进行中',function(x){return x.st==='run'}],['停下的',function(x){return x.st==='stop'}],['已完成',function(x){return x.st==='done'}]].map(function(a){var g=mineOf(cur).filter(function(k){return a[1](tasks[k])});
    var pl=v==='where'&&mi&&a[0]==='等你处理';return g.length?'<div class="gh">'+a[0]+'<em>'+(g.length+(pl?1:0))+'</em></div>'+(pl?T('place'):'')+g.map(function(k){var x=tasks[k];return'<button class="tk '+x.st+'" data-task="'+k+'">'+T('av-'+(x.nw?'new':k)+'-'+x.st)+'<span class="grow"><span class="nm ell">'+esc(x.t)+'</span><span class="sb ell'+(x.st==='ask'?' warn':'')+'">'+esc((mi&&x.pj?P(x.pj).n+' · ':'')+(x.st==='run'?step(x):x.sub))+'</span></span></button>'}).join(''):''}).join('')||'<div class="none">还没有任务<br>在对话里说一句，AI 就开始做</div>';
  $('#files').innerHTML=T('res-'+(mi?'mine':'appr'));show('#tasks',pane==='tasks');show('#files',pane==='files');['tasks','files'].forEach(function(k){$('[data-k='+k+']').setAttribute('aria-selected',pane===k)});
  var x=open&&tasks[open],o=x?big?['code','ev','logs','rel','info']:x.tabs||(x.tabs=[]):[];if(tab!=='res'&&o.indexOf(tab)<0)tab='res';if(!x)big=false;if(x)all=false;
  var full=big||all;$('#side').classList.toggle('wide',!!x&&!big&&tab==='res');$('#side').classList.toggle('more',!!x&&!big&&tab!=='res');$('#side').classList.toggle('big',full);$('#plist').classList.toggle('mini',!!x&&!big&&tab!=='res');
  $('.chat').classList.toggle('hide',full);show('#s-list',!x&&!all);show('#s-all',all);show('#s-task',!!x);show('#opb',!big);show('#small',big);
  if(!x)return;
  $('#tt').textContent=x.t;$('#td').textContent=(x.pj?P(x.pj).n+' · ':'')+x.where+' · '+(x.who[0]==='林'?'你提的':x.who[0]+'在 '+x.src+' 里提的');$('#tid').textContent=x.no;
  show('#tabs',!!o.length);
  $('#tabs').innerHTML=['res'].concat(o).map(function(k){return'<button class="tb2'+(k===tab?' on':'')+'" role="tab" aria-selected="'+(k===tab)+'" data-tab="'+k+'">'+NM[k]+(k==='res'||big?'':'<span class="cls" data-close="'+k+'" aria-label="关掉">'+T('x')+'</span>')+'</button>'}).join('');
  $('#tg').innerHTML={wait:'<span class="cc-tag cc-tag-b">等你处理</span>',ask:'<span class="cc-tag cc-tag-o">停下了</span>',run:'<span class="cc-tag cc-tag-t">进行中</span>',stop:'<span class="cc-tag cc-tag-n">停下了</span>',done:'<span class="cc-tag cc-tag-g">已完成</span>'}[x.st];
  var fin=x.at>=x.steps.length,k=open;
  $('#tb').innerHTML=tab!=='res'?(x.nw||x.st==='done'&&tab!=='rel'||!DATA.has[k]||DATA.has[k].indexOf(tab)<0?'<div class="none">这件事的「'+NM[tab]+'」预览里没有画</div>':T(tab==='rel'&&x.st==='done'?'relok':tab)):'<div class="col" style="align-items:flex-end;gap:8px">'+(x.pic?T('pic'):'')+(x.src?'<div class="quo" style="width:100%">'+T('avq-'+k)+'<div><span class="f12 t3">'+x.who[0]+' · '+x.src+'</span><p>'+esc(x.say)+'</p></div></div>':'<div class="me">'+esc(x.say)+'</div>')+'</div>'+say('<div>'+x.first+'</div>',1)+
    (fin?'<details><summary>'+T('chevr')+step(x)+'</summary>':'')+'<div class="ste">'+x.steps.map(function(s,i){var c=i<x.at?'d':i===x.at&&x.st!=='stop'?'n':'';return'<div class="'+c+'">'+(c==='d'?T('check'):c&&x.st==='run'?'<span class="cc-spinner"></span>':'<span class="w"></span>')+s[0]+'<em>'+(s[1]||'')+'</em></div>'}).join('')+'</div>'+(fin?'</details>':'')+
    (x.nw?(fin?'<div>做好了，你看一眼。<br><span class="t3">这是预览，没有真的改代码。</span></div>':''):T('body-'+k))+T('tail-'+k)+(x.talk||[]).map(function(m){return m.me?'<div class="me">'+esc(m.me)+'</div>':say('<div>'+m.ai+'</div>',1)}).join('');
  var dec=x.decs?T('dec-'+x.decs):x.nw?T(isw(x)?'dec-pass':'dec-run'):x.st==='run'?T('dec-run'):isw(x)?T('dec-'+k):'';
  if(x.st==='stop'||x.st==='done')dec='';$('#dec').innerHTML=dec;show('#dec',!!dec);
  $('#re input').placeholder=tab==='code'?'问这段代码，或说一句要改哪里':x.ph;
}
function end(){var e=$('#ls');e.scrollTop=e.scrollHeight}
function toast(t){$('#toast').textContent=t;$('.toastw').classList.remove('hide');clearTimeout(timer);timer=setTimeout(function(){$('.toastw').classList.add('hide')},2400)}
// 全局 AI 只查和分派，不在那里打开任务：点到哪件，就跳到那件所在的项目
function look(k,t){var from=cur;cur=tasks[k].pj||cur;pane='tasks';all=false;open=k;tab=t||'res';if(t){var o=tasks[k].tabs||(tasks[k].tabs=[]);if(o.indexOf(t)<0)o.push(t)}draw();$('#ts').scrollTop=0;if(from!==cur){var e=$('#log [data-task='+k+']');end();if(e){e=e.closest('.aim').previousElementSibling||e;$('#ls').scrollTop+=e.getBoundingClientRect().top-$('#ls').getBoundingClientRect().top-70}}}
function menu(id,on){show(id,on);$('#opb').setAttribute('aria-expanded',on)}
function isup(id){return!$(id).classList.contains('hide')}
// 演示：一步步往前走，走完自动回到左边的对话
function go(k,done){var x=tasks[k],run=x.run=(x.run||0)+1;x.st='run';x.decs='run';(function tick(){setTimeout(function(){if(x.st!=='run'||x.run!==run)return;x.at++;if(x.at>=x.steps.length)done(x);else tick();draw();end()},1500)})()}
function ready(k,txt){var log=P().log;return function(x){x.st='wait';x.decs='pass';x.sub='改好了，等你看';x.ph=DATA.fixph;log.push({ai:'<p>「'+esc(x.t)+'」'+txt+'</p>',see:k});if(x.g)pjs[0].log.push({ai:'<p>「'+P(x.pj).n+'」那边的「'+esc(x.t)+'」'+txt+'</p>',see:k})}}
function start(v){if(cur!=='mine'){give(v,cur);return}
  var g=P().log,to=pjs.slice(1).filter(function(p){return v.indexOf(p.n)>=0})[0],hit=/哪|找|打开|看看|怎么样/.test(v)?ids.filter(function(k){var t=tasks[k].t;for(var i=0;i+3<=t.length;i++)if(v.indexOf(t.substr(i,3))>=0)return true;return false}):[];
  g.push({me:v});
  if(hit.length===1){g.push({ai:'<p>找到了，在「'+P(tasks[hit[0]].pj).n+'」里，已经帮你打开。</p>',k:hit});look(hit[0]);return}
  if(hit.length){g.push({ai:'<p>有 '+hit.length+' 件像的，点一件过去看。</p>',k:hit});draw();end();return}
  if(to)give(v,to.id,1);else{g.push({ai:'<p>没看出是哪个项目的事，放哪个？</p>',pick:v});draw();end()}}
// 开任务：总是开在项目里；从全局 AI 交过去的，那边也留一份原话
function give(v,to,g){var k='n'+(++seq);tasks[k]={nw:1,g:g,t:v.length>22?v.slice(0,22)+'…':v,who:['林'],src:'',no:'M-'+(109+seq),where:'正在找代码',say:v,first:'我先看看现在是怎么做的。',sub:'',ph:'想补充什么？直接说',at:0,steps:[['看现有代码'],['动手改'],['在浏览器里自己测']],pj:to};
  ids.unshift(k);P(to).log.push({me:v,g:g},{ai:'<p>我来做，做完告诉你。</p>',k:[k]});if(g)pjs[0].log.push({ai:'<p>这是「'+P(to).n+'」的事，已经交过去了，在那边做。</p>',k:[k]});
  var c=cur;cur=to;go(k,ready(k,'做好了，等你看一眼。'));cur=c;draw();end()}
function shut(){show('#dlg',false);show('#dlgn',false)}
var acts={soon:function(){toast('这里照旧，预览里没有画')},did:function(){toast('好，已经去做了')},shut:function(){},
 news:function(){show('#feed',!isup('#feed'))},newp:function(){show('#dlgn',true);$('#n1').focus()},tab:function(a){pane=a.dataset.k;draw()},all:function(){all=true;draw()},big:function(){big=true;draw();$('#ts').scrollTop=0},small:function(){big=all=false;draw();end()},op:function(){menu('#opm',!isup('#opm'))},back:function(){open=null;big=false;draw();end()},plan:function(){start('先帮我列个计划')},
 fix:function(a){var i=$('#re input');i.value='「'+a.dataset.fix+'」改成：';i.focus()},
 acct:function(){var k=open;tasks[k].at=3;go(k,ready(k,'用新账号测过了，等你看一眼。'));draw()},
 okplan:function(){var k=open,x=tasks[k];x.steps=x.steps.concat([['改代码'],['在浏览器里自己测']]);go(k,ready(k,'按计划做好了，等你看一眼。'));draw()},
 pass:function(){var log=P().log,k=open,x=tasks[k];big=false;x.steps=x.steps.concat([['发到测试环境'],['王芳复测']]);open=null;log.push({ai:'<p>好，「'+esc(x.t)+'」正在发到测试环境，发好了请王芳复测。</p>',k:[k]});go(k,function(x){x.st='wait';x.decs='ship';x.sub='王芳复测通过，可以发布了';x.ph='先不发？写一句为什么';log.push({ai:'<p>「'+esc(x.t)+'」王芳复测通过了，可以发布。</p>',see:k})});draw();end()},
 stop:function(){var x=tasks[open];x.st='stop';x.sub='你让它停下的';x.ph='接着做？说一句就行';draw()},
 ship:function(){$('#dn').textContent=tasks[open].t;show('#dlg',true)},cancel:shut,
 doship:function(){var log=P().log,k=open,x=tasks[k];shut();x.steps=x.steps.concat([['发布到正式环境']]);x.sub='';look(k,'rel');log.push({ai:'<p>「'+esc(x.t)+'」正在发布到正式环境，先发服务，再发前端。</p>',k:[k]});go(k,function(x){x.st='done';x.sub='刚刚发布';x.ph='还有问题？接着说';log.push({ai:'<p>「'+esc(x.t)+'」发布好了，所有人都能用了。</p>'})});x.decs='pub';x.ph='想补充什么？直接说';draw();end()}};
document.addEventListener('click',function(e){var q=e.target,c=q.closest('[data-close]'),a=q.closest('[data-act],[data-task],[data-open],[data-tab],[data-pj],[data-go],[data-pick],.dki');
  if(!q.closest('#opb'))menu('#opm',false);if(!q.closest('#news')&&!q.closest('#feed'))show('#feed',false);
  if(c){var o=tasks[open].tabs;o.splice(o.indexOf(c.dataset.close),1);if(tab===c.dataset.close)tab='res';draw();return}
  if(!a)return;var d=a.dataset;if(d.go||d.pj){cur=d.pj||(d.go==='mine'?'mine':last);open=null;big=all=false;pane='tasks';draw();end()}else if(d.pick){var m=P().log[d.i],w=m.pick;m.pick='';give(w,d.pick,1)}else if(d.task)look(d.task);else if(d.open)look(open,d.open);else if(d.tab){tab=d.tab;draw();$('#ts').scrollTop=0}else if(d.act)acts[d.act](a);else if(!a.classList.contains('on'))acts.soon()});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(isup('#dlg')||isup('#dlgn'))shut();else if(isup('#opm'))menu('#opm',false);else if(isup('#feed'))show('#feed',false);else if(big||all)acts.small();else if(open)acts.back()});
$('#newf').addEventListener('submit',function(e){e.preventDefault();var v=$('#n1').value.trim();if(!v){$('#n1').focus();return}var id='p'+(++seq);pjs.push({id:id,n:v,d:'只有你',log:[]});cur=id;open=null;big=all=false;pane='tasks';this.reset();shut();draw()});
$('#say').addEventListener('submit',function(e){e.preventDefault();var i=$('#say input'),v=i.value.trim();if(!v)return;i.value='';start(v)});
$('#re').addEventListener('submit',function(e){e.preventDefault();var i=$('#re input'),v=i.value.trim(),x=tasks[open],k=open;if(!v)return;i.value='';
  x.talk=(x.talk||[]).concat([{me:v},{ai:x.st==='run'?'好，我一起改。':'好，我接着改，改完告诉你。'}]);
  if(x.st!=='run'){x.steps=x.steps.slice(0,x.at).concat([['按你说的接着改'],['再测一遍']]);go(k,ready(k,'按你说的改好了，再看一眼。'))}
  draw();var s=$('#ts');s.scrollTop=s.scrollHeight});
var V={project:['appr'],files:['appr'],need:['appr','need'],plan:['appr','plan'],bug:['appr','bug'],stop:['pay','stop'],run:['goal','run'],open:['appr','bug'],code:['appr','bug','code'],evidence:['appr','bug','ev'],big:['appr','bug','code'],log:['pay','stop','logs'],ship:['att','ship'],publish:['att','ship'],release:['att','ship','rel'],info:['att','ship','info'],split:['appr','multi'],report:['goal'],new:['appr']}[v]||['mine'];
if(!V[1])cur=V[0];if(v==='files'||v==='myfiles')pane='files';if(v==='all')all=true;if(v==='big')big=true;
if(v==='empty'){pjs.push({id:'p0',n:'报销改版',d:'只有你',log:[]});cur='p0'}
if(v==='release'){var s=tasks.ship;s.st='run';s.decs='pub';s.ph='想补充什么？直接说';s.steps=s.steps.concat([['发布到正式环境']]);P('att').log.push({ai:'<p>正在发布到正式环境，先发服务，再发前端。</p>',k:['ship']})}
if(v==='split')P('appr').log=[{me:'离职的人名下的审批单，要能一次转给别人'},{ai:'<p>这件事分得开，我拆成 3 件同时做，做完一起给你看。</p>',k:['multi']},{ai:'<p>停下来问你一句：已经批完的单，也要一起转吗？我建议只转没批完的。</p>',see:'multi'}];
if(v==='report'){var r=tasks.run2;r.st='wait';r.at=4;r.sub='做完了，等你看';P('goal').log.push({me:'这两件都通过了再发测试'},{ai:'<p>好，两件都通过了我来提，发之前给你看一眼要发什么。</p>'},{rep:'rep2',ai:'<p>看板拖拽修好了：松手以后卡片留在新的位置，刷新也不变。你没说的一处，我先这么定：没有权限的人拖不动，不弹提示。</p><p>进度条那件还在自己测。</p>',see:'run2'})}
if(v==='where')P('mine').log=[{me:'提交以后一直转圈，点不动'},{ai:'<p>我在 4 个项目的代码里都找过了，没找到对得上的。是哪个项目的事？</p>',pick:'提交以后一直转圈，点不动'}];
if(V[1])look(V[1],V[2]);else{draw();end()}
if(v==='open')menu('#opm',true);if(v==='news')show('#feed',true);if(v==='publish')acts.ship();if(v==='new'){show('#dlgn',true);$('#n1').value='报销改版';$('#n2').value='报销能在手机上提，发票拍照就能填';show('#ntag',true)}
})();
"""


def states():
    """各种状态：一块板，每格一种"""
    tile = lambda t, body, d: f'<div class="col st"><div class="f14 w7">{t}<span class="f12 t3">{d}</span></div><div class="glass pn">{body}</div></div>'
    hd = lambda t, right="": f'<header class="hd"><b class="f15 grow ell">{t}</b>{right}</header>'
    ai = lambda t, *more: f'<div class="aim">{ORB}<div class="grow"><div class="by">AI 同事</div><div class="say" style="font-size:14px">{t}</div>{"".join(more)}</div></div>'
    mid = lambda ic, t, d, btn="": f'<div class="col" style="flex:1;align-items:center;justify-content:center;text-align:center;padding:0 26px;gap:6px"><span class="ib" style="width:44px;height:44px;border-radius:14px;margin-bottom:6px">{I(ic, 20)}</span><b class="f15">{t}</b><span class="f13 t2" style="line-height:1.6">{d}</span>{f'<div style="margin-top:8px">{btn}</div>' if btn else ""}</div>'
    sk = lambda w, h=13: f'<span class="cc-skeleton" style="display:block;width:{w};height:{h}px;border-radius:7px"></span>'
    row = f'<div class="row g12" style="padding:9px 6px"><span class="cc-skeleton" style="width:34px;height:34px;border-radius:50%;flex:none"></span><div class="col g8 grow">{sk("62%")}{sk("84%", 11)}</div></div>'
    log = lambda *a: f'<div class="col" style="flex:1;padding:16px 18px;gap:14px;justify-content:flex-start">{"".join(a)}</div>'
    me = lambda t: f'<div class="me" style="align-self:flex-end;font-size:14px">{t}</div>'
    ln = lambda t, d: f'<div class="ln0" style="cursor:default"><span class="el"></span><b class="ell">{t}</b><em>{d}</em></div>'
    box = lambda no, ph: f'<div class="tf" style="padding:12px 14px 14px"><div class="box"><span class="idt mono">{no}</span><span class="grow f13 t3 ell">{ph}</span><span class="snd">{I("arrowup", 16, 2.4)}</span></div></div>'
    tiles = [
        tile("正在读", hd("任务") + f'<div style="padding:10px 12px">{row * 4}</div>', "等了一会儿才出现，不闪"),
        tile("没读到", hd("任务") + f'<div style="padding:12px 14px"><div class="cc-banner cc-banner-warn" style="display:flex;align-items:center;gap:10px"><span class="grow f13">没读到新的，下面是 2 分钟前的</span>{b("再试一次", sm=True)}</div></div><div style="padding:0 8px"><div class="tk">{avatar("林", ME[1], "blue", 34, 13)}<span class="grow"><span class="nm ell">发起审批时点击分组，界面卡住</span><span class="sb ell">审批 · 修好了，等你看</span></span></div><div class="tk">{avatar("王芳", WF[1], "orange", 34, 11)}<span class="grow"><span class="nm ell">工资条打不开</span><span class="sb ell warn">薪酬 · 停下了，缺测试账号</span></span></div></div>', "已经有的不清空"),
        tile("第一次打开全局 AI", hd("全局 AI") + log('<div style="padding-top:20px"><b style="font-size:20px">有什么要做的？</b><p class="f13 t2" style="margin:6px 0 14px;line-height:1.6">说一件坏了的、想加的，或者直接问。<br>我来看是哪个项目的事。</p><div class="col g8" style="align-items:flex-start">' + b("审批里点分组就卡死，帮我修一下") + b("所有项目里，还有哪些在等我？") + b("考勤这周发了什么？") + "</div></div>"), "例子按你有的项目写"),
        tile("还没有项目", mid("folder", "还没有能看的项目", "请管理员把你加进项目；<br>你能建项目的话，去设置里建一个。", b("去设置", "pri")), "菜单里点「项目」"),
        tile("看不到这件任务", mid("eye", "看不到这件任务", "可能已经删了，<br>或者你不在这个项目里。", b("回到任务列表")), "不说它叫什么"),
        tile("别人负责的", hd("审批单撤回后状态错乱", '<span class="cc-tag cc-tag-t">进行中</span>') + log(f'<div class="quo">{avatar("孙浩", "#9EDB9A,#4FB06A", "green", 30, 10).replace('<i style="background:var(--green)"></i>', "")}<div><span class="f12 t3">孙浩 · Tita</span><p>撤回以后还显示「审批中」</p></div></div>', f'<div class="ste"><div class="d">{CK()}找到原因<em>2 分钟</em></div><div class="d">{CK()}改好，自己测过<em>6 分钟</em></div></div>', '<div class="f13 t2">等陈晨看结果。</div>') + box("TK-20871", "问问这件事，回答在左边的对话里"), "能看能问，不能替他点"),
        tile("要它在这里改代码", hd("全局 AI") + log(me("别交了，你就在这里把代码改了"), ai("这里只查和分派，改不了代码。已经交给「审批」去做，做完告诉你。", ln("审批单加导出", "第 1 步，共 4 步"))), "系统拦着，怎么说都一样"),
        tile("交过去，那边在问你", hd("全局 AI") + log(me("审批和考勤的列表，都加个「只看我的」"), ai("是两个项目的事，各交过去了。", ln("审批 · 列表加「只看我的」", "第 2 步，共 3 步"), ln("考勤", "在那边问你一句"), f'<div style="margin-top:8px">{b("去「考勤」看")}</div>')), "还没开任务也找得到"),
        tile("别人先选了项目", hd("任务") + f'<div style="padding:12px 14px"><div class="cc-banner cc-banner-info f13">王芳已经放到「目标」了，正在修。</div></div><div style="padding:0 8px"><div class="tk">{avatar("孙浩", "#9EDB9A,#4FB06A", "teal", 34, 11)}<span class="grow"><span class="nm ell">打印出来少一页</span><span class="sb ell">目标 · 第 1 步，共 4 步：重现问题</span></span></div></div>', "两个人同时点，只算第一个"),
    ]
    css = CSS + """
.bd.root{width:1440px;height:auto;min-height:100vh;box-sizing:border-box;padding:28px 32px;display:grid;grid-template-columns:repeat(3,1fr);gap:24px 22px;align-content:start}
.st{gap:9px}.st>div:first-child span{font-weight:400;margin-left:8px}.st .pn{height:344px;display:flex;flex-direction:column;overflow:hidden}.st .hd{height:50px}.st .aim .say{line-height:1.6}"""
    out = OUT.with_name("pc-projects-states.html")
    out.write_text(f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>云匠 · 项目 · 各种状态</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css"><style>{css}</style>
<script>if(new URLSearchParams(location.search).get('mode')==='dark')document.documentElement.classList.add('dark')</script>
</head><body><div class="root bd">{"".join(tiles)}</div><script src="icons.js"></script></body></html>''', encoding="utf-8")
    print("→", out)


def main():
    states()
    top = make_topbar().replace("搜索工单、MR、发布记录", "搜任务、代码改动、发布记录")
    keep = ("t", "who", "st", "sub", "no", "where", "say", "first", "steps", "at", "ph", "src", "pic", "pj", "only")
    data = json.dumps({"tasks": {k: {f: x[f] for f in keep if f in x} for k, x in TASKS.items()}, "pjs": PROJECTS, "fixph": FIXPH, "has": {"bug": ["code", "ev"], "stop": ["logs"], "ship": ["rel", "info"]}}, ensure_ascii=False).replace("</", "<\\/")
    OUT.write_text(f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>云匠 · 项目</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css"><style>{CSS}</style>
<script>if(new URLSearchParams(location.search).get('mode')==='dark')document.documentElement.classList.add('dark')</script>
</head><body><div class="root">
{top}
<div class="panels">{plist()}{chat()}{side()}</div>
{dock_pj()}
<div class="toastw hide"><span class="cc-toast" id="toast" role="status"></span></div>
{dialogs()}
<div hidden>{"".join(f'<div id="tpl-{k}">{v}</div>' for k, v in TPL.items())}</div>
</div><script src="../v3/shots.js"></script><script src="icons.js"></script><script>var DATA={data};{JS}</script></body></html>''', encoding="utf-8")
    print("→", OUT)


if __name__ == "__main__":
    main()
