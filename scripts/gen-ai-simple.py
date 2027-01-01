#!/usr/bin/env python3
"""「AI 同事」页改简单 PC 一套（docs/10 §17，01 §10.28）：左边对话，右边任务；点任务先看结果，代码、证据、日志、发布按需在右边打开。
只改这一页，左侧菜单、顶栏、工单页照旧。一个 HTML，能点；出图用 ?view=<build-all.py 里登记的名字>。
外壳复用 shell_pc.py，样式只用 pc.css 和组件库已有的类，加本页排版。
用法：python3 scripts/gen-ai-simple.py
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5" / "pc-ai-simple.html"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, avatar, dock, make_topbar  # noqa: E402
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
.side{width:396px;flex:none}
.side.wide{width:min(592px,55%)}
.side.more{width:min(720px,58%)}
.hd{display:flex;align-items:center;gap:10px;height:60px;padding:0 16px 0 18px;flex:none;border-bottom:1px solid var(--hair)}
.pj{display:flex;align-items:center;gap:7px;height:36px;padding:0 10px;margin-left:-6px;border:0;border-radius:10px;background:none;font-size:16px;font-weight:700;cursor:pointer}
.pj:hover,.pj[aria-expanded=true]{background:var(--hover-tint)}
#pjm{background:var(--surface);position:absolute;left:14px;top:54px;width:290px;z-index:40}
#opm{background:var(--surface);position:absolute;right:14px;top:54px;width:270px;z-index:40}
#pjm .cc-menu-item,#opm .cc-menu-item{width:100%;border:0;background:none;text-align:left;cursor:pointer}
#log{padding:26px 0 18px;display:flex;flex-direction:column;gap:20px}
.me{max-width:78%}
.pic{align-self:flex-end;margin-bottom:-12px}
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
                dec=f'<span class="grow">做完会自动告诉你</span>{b("停下", act="stop")}', tail='<div class="me">切到季度也试一下</div><div class="f14">好，这一步会一起测季度。</div>',
                body=f'<div class="card" style="padding:12px 14px"><div class="row g10"><div class="col grow"><span class="f13 w6">AI 正在打开「目标」页面测</span><span class="f12 t3">用测试环境的普通员工账号，不占你的电脑</span></div>{b(I("eye", 14) + "看画面", sm=True)}</div></div>'),
    "run2": task("看板拖拽后弹回去", ME, "run", "", "M-109", "目标前端", "进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下", "我负责看板拖拽这一件，先重现一遍。", S4("2 分钟"), 1, ph="想补充什么？直接说", dec=f'<span class="grow">做完会自动告诉你</span>{b("停下", act="stop")}'),
    "d1": task("补卡提交后一直转圈", ZT, "done", "今天 11:20 发布", "HR-3105", "考勤前端", "补卡点提交后一直转圈", "我先重现一遍。", [("修好，自己测过", "昨天"), ("复测通过", "今天 10:40"), ("发布到正式环境", "今天 11:20")], 3, src="Jira", ph="还有问题？接着说", body="<div>已经发布，所有人都能用了。</div>"),
    "d2": task("考勤导出部门名乱码", ZL, "done", "昨天发布", "TK-20840", "考勤服务", "导出的表里部门名是乱码", "我先导一份看看。", [("修好，自己测过", "前天"), ("复测通过", "昨天"), ("发布到正式环境", "昨天")], 3, src="Tita", ph="还有问题？接着说", body="<div>已经发布，所有人都能用了。</div>"),
}

LOG = [
    {"me": "审批单要能归档，归档后列表里默认不显示"}, {"ai": "<p>这件事要改数据库，我先写计划给你看。</p>", "k": ["plan"]},
    {"me": "审批里点分组就卡死，帮我修一下", "pic": 1}, {"ai": "<p>我来修，先把卡住重现一遍。</p>", "k": ["bug"]},
    {"ai": "<p>修好了，等你看一眼。原因是每点一次分组，都会把全公司的人重新加载一遍；现在只加载你点的那一组。我在浏览器里测过，原来的测试也都通过。</p>", "see": "bug"},
    {"me": "审批单能导出吗，加一个"}, {"ai": "<p>我来加上，前端和服务都要改。</p>", "k": ["need"]},
    {"ai": "<p>导出做好了，等你看一眼。你没说的两处，我先这么定：</p><ul><li>导出成 Excel</li><li>不带附件，只写附件名</li></ul><p>手机上还不能导出，这次没做。</p>", "see": "need"},
    {"me": "进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下"}, {"ai": "<p>这是两件事，我分开同时修。</p>", "k": ["run", "run2"]},
]


def chat():
    return f'''<main class="glass pn chat">
<header class="hd"><span class="orb" style="width:30px;height:30px">{I("spark", 14, style="color:#fff")}</span><button class="pj" data-act="pj" aria-haspopup="menu" aria-expanded="false" style="margin-left:-4px"><span>主对话</span>{I("chevd", 15, 2.2, "color:var(--text-3)")}</button><span class="grow"></span><button class="cc-btn cc-btn-ghost cc-btn-sm" data-act="soon">{I("bell", 15)}动态<span class="cc-tag cc-tag-b">3</span></button></header>
<div id="pjm" class="cc-menu hide" role="menu">{topics()}</div>
<div class="sc" id="ls"><div class="mid" id="log"></div></div>
<div class="ft"><div class="mid"><form class="gbord" id="say"><input aria-label="说一句话" autocomplete="off" placeholder="说一句，或贴张截图"><button type="button" class="plain" data-act="soon" aria-label="说话">{I("mic", 18)}</button><button type="button" class="plain" data-act="soon" aria-label="加图片或文件">{I("paperclip", 18)}</button><button class="snd ai" style="width:40px;height:40px;border-radius:13px" aria-label="发送">{I("arrowup", 18, 2.4)}</button></form></div></div></main>'''


def mi(ic, t, d="", on=False, attr='data-act="soon"', n=""):
    sub = f"<em>{d}</em>" if d else ""
    return f'<button class="cc-menu-item op{" is-selected" if on else ""}" role="menuitem" {attr}>{I(ic, 16)}<span class="cc-mi-main"><b>{t}</b>{sub}</span>{f'<span class="n">{n}</span>' if n else ""}</button>'


HR = '<div class="cc-menu-divider"></div>'


def topics():
    """现在左栏里的话题、定时、记住的、我的电脑，都收进这个菜单"""
    return (mi("spark", "主对话", "平时都在这里说", True, 'data-act="shut"') + mi("msg", "下周发布节奏", "昨天 · 3 条") + mi("msg", "点击分组后界面卡住", "TK-20871 · 工作项话题") + mi("plus", "新话题")
            + HR + mi("clock", "定时", n="2") + mi("book", "AI 记住的", n="2 件等你点头") + mi("monitor", "我的电脑", n="休眠中"))


def opens():
    """右边能打开的：和工单页同一批标签，插件的也在这里"""
    o = lambda ic, t, k: mi(ic, t, attr=f'data-open="{k}"')
    return (o("code", "代码改动", "code") + o("image", "证据", "ev") + o("terminal", "执行日志", "logs") + o("rocket", "发布", "rel")
            + HR + mi("pkg", "看板", "来自插件「研发看板服务」") + HR + mi("expand", "到工单页看"))


def side():
    return f'''<aside class="glass pn side" id="side" aria-label="任务">
<div class="col grow" id="s-list" style="min-height:0"><header class="hd"><h2 class="f16 w7">任务</h2><span class="grow"></span><button class="cc-btn cc-btn-ghost cc-btn-sm" data-act="soon">全部工单{I("chevr", 13, 2.2)}</button></header>
  <div class="sc" style="padding:0 8px 16px" id="tasks"></div></div>
<div class="col grow hide" id="s-task" style="min-height:0"><header class="hd" style="padding-left:12px"><button class="cc-icon-btn" data-act="back" aria-label="回到任务列表">{I("chevl", 19, 2.2)}</button>
  <div class="grow" style="min-width:0"><h2 class="ell" id="tt" style="font-size:15px;font-weight:700;line-height:1.35"></h2><div class="f12 t3 ell" id="td"></div></div><span id="tg"></span><button class="cc-btn cc-btn-sec cc-btn-sm" data-act="op" id="opb" aria-haspopup="menu" aria-expanded="false">打开{I("chevd", 13, 2.2)}</button></header>
  <div id="opm" class="cc-menu hide" role="menu">{opens()}</div>
  <div class="tabs2 hide" id="tabs" role="tablist"></div>
  <div class="sc" id="ts"><div class="tbody" id="tb"></div></div>
  <div class="tf"><div class="dec" id="dec"></div><form class="box" id="re"><span class="idt mono" id="tid"></span><input aria-label="在这个任务里回话" autocomplete="off"><button class="snd" aria-label="发送">{I("arrowup", 17, 2.4)}</button></form></div></div></aside>'''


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


def release():
    bad = '<span class="cc-tag cc-tag-t">发布中</span>'
    return (pk("考勤服务", vst(("合回主分支", "ok", "14:12"), ("重新打包", "ok", "1 分 12 秒"), ("发布到正式环境", "ok", "14:14"), ("核对是不是真的生效", "run", "正在核对版本")), '<span class="mono f12 t2">2.31.0 → 2.31.1</span>' + bad)
            + pk("考勤前端", '<div class="f13 t2">等考勤服务生效了再发。服务没发成功，这个就不发。</div>', '<span class="mono f12 t2">2.17.4 → 2.17.5</span><span class="cc-tag cc-tag-n">等着</span>')
            + '<div class="card rc">' + sct("一起发出去的", f'<div class="row g8 f13"><span class="grow">别人的 4 个提交</span>{b("看是哪些", sm=True)}</div>') + sct("发完通知", '<div class="f13">李娜、赵磊，还有你</div>') + sct("出了问题", '<div class="f13 t2">哪一步没成就停在哪一步，能从那一步再来。</div>') + "</div>")


def dialogs():
    ship = f'''<div id="dlg" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="确认发布"><div style="padding:24px"><div class="f18 w7" style="line-height:1.4">发布「<span id="dn"></span>」到正式环境？</div>
  <p class="f14 t2" style="margin:6px 0 8px;line-height:1.6">发布后所有人都会用到。按顺序发，前一个没成功，后一个不会发。</p>{ORDER}<div class="f13 t2" style="padding:10px 0 0;border-top:1px solid var(--hair)">还会带上别人的 4 个提交。</div>
  <div class="row g10" style="justify-content:flex-end;margin-top:20px">{b("取消", "sec", "cancel")}{b("发布", "pri", "doship")}</div></div></div></div>'''
    return ship


TPL = {"check": CK(), "chevr": I("chevr", 14, 2.2), "x": I("x", 12, 2.4), "pic": shot("150px", 92), "code": code(), "ev": evidence(), "logs": logs(), "rel": release(),
       **{f"av-{k}-{s}": avatar(x["who"][0], x["who"][1], c, 34, 11 if len(x["who"][0]) > 1 else 13) for k, x in TASKS.items() for s, c in DOT.items()},
       **{f"avq-{k}": avatar(x["who"][0], x["who"][1], "green", 30, 10).replace('<i style="background:var(--green)"></i>', "") for k, x in TASKS.items() if x["src"]},
       **{f"av-new-{s}": avatar(ME[0], ME[1], c, 34, 13) for s, c in DOT.items()}, **{f"{f}-{k}": x[f] for k, x in TASKS.items() for f in ("body", "dec", "tail")},
       "dec-pub": '<span class="grow">发布好了会自动告诉你</span>', "dec-run": TASKS["run2"]["dec"], "dec-pass": PASS("王芳"), "dec-ship": TASKS["ship"]["dec"]}

JS = r"""
(function(){
var $=function(s){return document.querySelector(s)},T=function(k){var e=$('#tpl-'+k);return e?e.innerHTML:''},timer;
var esc=function(t){return t.replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var tasks=DATA.tasks,ids=Object.keys(tasks),log=DATA.log,NM={res:'结果',code:'代码改动',ev:'证据',logs:'执行日志',rel:'发布'};
var open=null,tab='res',seq=0;
var isw=function(x){return x.st==='wait'||x.st==='ask'};
function step(x){if(x.st==='ask')return x.sub;return x.at>=x.steps.length?x.steps.length+' 步都做完了':'第 '+(x.at+1)+' 步，共 '+x.steps.length+' 步：'+x.steps[x.at][0]}
function show(id,on){$(id).classList.toggle('hide',!on)}
function draw(){
  $('#log').innerHTML=log.length?log.map(function(m){
    if(m.me)return(m.pic?'<div class="pic">'+T('pic')+'</div>':'')+'<div class="me">'+esc(m.me)+'</div>';
    return'<div class="say">'+m.ai+(m.k||[]).map(function(k){return'<button class="ln0" data-task="'+k+'"><span class="el"></span><b class="ell">'+esc(tasks[k].t)+'</b><em>'+step(tasks[k])+'</em></button>'}).join('')+
      (m.see&&isw(tasks[m.see])?'<div style="margin-top:10px"><button class="cc-btn cc-btn-sec" data-task="'+m.see+'">看结果</button></div>':'')+'</div>'}).join('')
   :'<div style="padding-top:150px"><h1 style="font-size:26px;font-weight:700">有什么要做的？</h1><p class="f14 t2" style="margin:8px 0 18px">Bug、需求、想问的，直接说就行。</p><div class="row g10"><button class="cc-btn cc-btn-sec" data-act="plan">先帮我列个计划</button><button class="cc-btn cc-btn-sec" data-act="soon">看今天进了哪些单</button></div></div>';
  $('#tasks').innerHTML=[['等你处理',isw],['进行中',function(x){return x.st==='run'}],['停下的',function(x){return x.st==='stop'}],['已完成',function(x){return x.st==='done'}]].map(function(a){var g=ids.filter(function(k){return a[1](tasks[k])});
    return g.length?'<div class="gh">'+a[0]+'<em>'+g.length+'</em></div>'+g.map(function(k){var x=tasks[k];return'<button class="tk '+x.st+'" data-task="'+k+'">'+T('av-'+(x.nw?'new':k)+'-'+x.st)+'<span class="grow"><span class="nm ell">'+esc(x.t)+'</span><span class="sb ell'+(x.st==='ask'?' warn':'')+'">'+esc(x.st==='run'?step(x):x.sub)+'</span></span></button>'}).join(''):''}).join('')||'<div class="none">还没有任务<br>在左边说一句，AI 就开始做</div>';
  var x=open&&tasks[open],o=x?x.tabs||(x.tabs=[]):[];if(tab!=='res'&&o.indexOf(tab)<0)tab='res';
  $('#side').classList.toggle('wide',!!x&&tab==='res');$('#side').classList.toggle('more',!!x&&tab!=='res');show('#s-list',!x);show('#s-task',!!x);
  if(!x)return;
  $('#tt').textContent=x.t;$('#td').textContent=x.where+' · '+(x.who[0]==='林'?'你提的':x.who[0]+'在 '+x.src+' 里提的');$('#tid').textContent=x.no;
  show('#tabs',!!o.length);
  $('#tabs').innerHTML=['res'].concat(o).map(function(k){return'<button class="tb2'+(k===tab?' on':'')+'" role="tab" aria-selected="'+(k===tab)+'" data-tab="'+k+'">'+NM[k]+(k==='res'?'':'<span class="cls" data-close="'+k+'" aria-label="关掉">'+T('x')+'</span>')+'</button>'}).join('');
  $('#tg').innerHTML={wait:'<span class="cc-tag cc-tag-b">等你处理</span>',ask:'<span class="cc-tag cc-tag-o">停下了</span>',run:'<span class="cc-tag cc-tag-t">进行中</span>',stop:'<span class="cc-tag cc-tag-n">停下了</span>',done:'<span class="cc-tag cc-tag-g">已完成</span>'}[x.st];
  var fin=x.at>=x.steps.length,k=open;
  $('#tb').innerHTML=tab!=='res'?(x.nw||x.st==='done'&&tab!=='rel'||!DATA.has[k]||DATA.has[k].indexOf(tab)<0?'<div class="none">沿用工单页里的「'+NM[tab]+'」<br>这张单的内容预览里没有画</div>':T(tab)):'<div class="col" style="align-items:flex-end;gap:8px">'+(x.pic?T('pic'):'')+(x.src?'<div class="quo" style="width:100%">'+T('avq-'+k)+'<div><span class="f12 t3">'+x.who[0]+' · '+x.src+'</span><p>'+esc(x.say)+'</p></div></div>':'<div class="me">'+esc(x.say)+'</div>')+'</div><div>'+x.first+'</div>'+
    (fin?'<details><summary>'+T('chevr')+step(x)+'</summary>':'')+'<div class="ste">'+x.steps.map(function(s,i){var c=i<x.at?'d':i===x.at&&x.st!=='stop'?'n':'';return'<div class="'+c+'">'+(c==='d'?T('check'):c&&x.st==='run'?'<span class="cc-spinner"></span>':'<span class="w"></span>')+s[0]+'<em>'+(s[1]||'')+'</em></div>'}).join('')+'</div>'+(fin?'</details>':'')+
    (x.nw?(fin?'<div>做好了，你看一眼。<br><span class="t3">这是预览，没有真的改代码。</span></div>':''):T('body-'+k))+T('tail-'+k)+(x.talk||[]).map(function(m){return m.me?'<div class="me">'+esc(m.me)+'</div>':'<div>'+m.ai+'</div>'}).join('');
  var dec=x.decs?T('dec-'+x.decs):x.nw?T(isw(x)?'dec-pass':'dec-run'):x.st==='run'?T('dec-run'):isw(x)?T('dec-'+k):'';
  if(x.st==='stop'||x.st==='done')dec='';$('#dec').innerHTML=dec;show('#dec',!!dec);
  $('#re input').placeholder=tab==='code'?'问这段代码，或说一句要改哪里':x.ph;
}
function end(){var e=$('#ls');e.scrollTop=e.scrollHeight}
function toast(t){$('#toast').textContent=t;$('.toastw').classList.remove('hide');clearTimeout(timer);timer=setTimeout(function(){$('.toastw').classList.add('hide')},2400)}
function look(k,t){open=k;tab=t||'res';if(t){var o=tasks[k].tabs||(tasks[k].tabs=[]);if(o.indexOf(t)<0)o.push(t)}draw();$('#ts').scrollTop=0}
function menu(id,on){show(id,on);$(id==='#pjm'?'.pj':'#opb').setAttribute('aria-expanded',on)}
function isup(id){return!$(id).classList.contains('hide')}
// 演示：一步步往前走，走完自动回到左边的对话
function go(k,done){var x=tasks[k],run=x.run=(x.run||0)+1;x.st='run';x.decs='run';(function tick(){setTimeout(function(){if(x.st!=='run'||x.run!==run)return;x.at++;if(x.at>=x.steps.length)done(x);else tick();draw();end()},1500)})()}
function ready(k,txt){return function(x){x.st='wait';x.decs='pass';x.sub='改好了，等你看';x.ph=DATA.fixph;log.push({ai:'<p>「'+esc(x.t)+'」'+txt+'</p>',see:k})}}
function start(v){var k='n'+(++seq);tasks[k]={nw:1,t:v.length>22?v.slice(0,22)+'…':v,who:['林'],src:'',no:'M-'+(109+seq),where:'正在找代码',say:v,first:'我先看看现在是怎么做的。',sub:'',ph:'想补充什么？直接说',at:0,steps:[['看现有代码'],['动手改'],['在浏览器里自己测']]};
  ids.unshift(k);log.push({me:v},{ai:'<p>我来做，做完告诉你。</p>',k:[k]});go(k,ready(k,'做好了，等你看一眼。'));draw();end()}
function shut(){show('#dlg',false)}
var acts={soon:function(){toast('这里照旧，预览里没有画')},did:function(){toast('好，已经去做了')},shut:function(){},
 pj:function(){menu('#pjm',!isup('#pjm'))},op:function(){menu('#opm',!isup('#opm'))},back:function(){open=null;draw()},plan:function(){start('先帮我列个计划')},
 fix:function(a){var i=$('#re input');i.value='「'+a.dataset.fix+'」改成：';i.focus()},
 acct:function(){var k=open;tasks[k].at=3;go(k,ready(k,'用新账号测过了，等你看一眼。'));draw()},
 okplan:function(){var k=open,x=tasks[k];x.steps=x.steps.concat([['改代码'],['在浏览器里自己测']]);go(k,ready(k,'按计划做好了，等你看一眼。'));draw()},
 pass:function(){var k=open,x=tasks[k];x.steps=x.steps.concat([['发到测试环境'],['王芳复测']]);open=null;log.push({ai:'<p>好，「'+esc(x.t)+'」正在发到测试环境，发好了请王芳复测。</p>',k:[k]});go(k,function(x){x.st='wait';x.decs='ship';x.sub='王芳复测通过，可以发布了';x.ph='先不发？写一句为什么';log.push({ai:'<p>「'+esc(x.t)+'」王芳复测通过了，可以发布。</p>',see:k})});draw();end()},
 stop:function(){var x=tasks[open];x.st='stop';x.sub='你让它停下的';x.ph='接着做？说一句就行';draw()},
 ship:function(){$('#dn').textContent=tasks[open].t;show('#dlg',true)},cancel:shut,
 doship:function(){var k=open,x=tasks[k];shut();x.steps=x.steps.concat([['发布到正式环境']]);x.sub='';look(k,'rel');log.push({ai:'<p>「'+esc(x.t)+'」正在发布到正式环境，先发服务，再发前端。</p>',k:[k]});go(k,function(x){x.st='done';x.sub='刚刚发布';x.ph='还有问题？接着说';log.push({ai:'<p>「'+esc(x.t)+'」发布好了，所有人都能用了。</p>'})});x.decs='pub';x.ph='想补充什么？直接说';draw();end()}};
document.addEventListener('click',function(e){var q=e.target,c=q.closest('[data-close]'),a=q.closest('[data-act],[data-task],[data-open],[data-tab],.dki');
  if(!q.closest('.pj'))menu('#pjm',false);if(!q.closest('#opb'))menu('#opm',false);
  if(c){var o=tasks[open].tabs;o.splice(o.indexOf(c.dataset.close),1);if(tab===c.dataset.close)tab='res';draw();return}
  if(!a)return;var d=a.dataset;if(d.task)look(d.task);else if(d.open)look(open,d.open);else if(d.tab){tab=d.tab;draw();$('#ts').scrollTop=0}else if(d.act)acts[d.act](a);else if(!a.classList.contains('on'))acts.soon()});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(isup('#dlg'))shut();else if(isup('#pjm')||isup('#opm')){menu('#pjm',false);menu('#opm',false)}else if(open)acts.back()});
$('#say').addEventListener('submit',function(e){e.preventDefault();var i=$('#say input'),v=i.value.trim();if(!v)return;i.value='';start(v)});
$('#re').addEventListener('submit',function(e){e.preventDefault();var i=$('#re input'),v=i.value.trim(),x=tasks[open],k=open;if(!v)return;i.value='';
  x.talk=(x.talk||[]).concat([{me:v},{ai:x.st==='run'?'好，我一起改。':'好，我接着改，改完告诉你。'}]);
  if(x.st!=='run'){x.steps=x.steps.slice(0,x.at).concat([['按你说的接着改'],['再测一遍']]);go(k,ready(k,'按你说的改好了，再看一眼。'))}
  draw();var s=$('#ts');s.scrollTop=s.scrollHeight});
var v=new URLSearchParams(location.search).get('view')||'home',V={open:['bug'],code:['bug','code'],evidence:['bug','ev'],log:['stop','logs'],publish:['ship']};
if(v==='empty'){log=[];ids=[]}
if(v==='release'){var s=tasks.ship;s.st='run';s.decs='pub';s.ph='想补充什么？直接说';s.steps=s.steps.concat([['发布到正式环境']]);log.push({ai:'<p>「'+s.t+'」正在发布到正式环境，先发服务，再发前端。</p>',k:['ship']});look('ship','rel')}
else if(V[v])look(V[v][0],V[v][1]);else if(tasks[v])look(v);else draw();
end();if(v==='menu')menu('#pjm',true);if(v==='open')menu('#opm',true);if(v==='publish')acts.ship();
})();
"""


def main():
    top = make_topbar()
    keep = ("t", "who", "st", "sub", "no", "where", "say", "first", "steps", "at", "ph", "src", "pic")
    data = json.dumps({"tasks": {k: {f: x[f] for f in keep} for k, x in TASKS.items()}, "log": LOG, "fixph": FIXPH, "has": {"bug": ["code", "ev"], "stop": ["logs"], "ship": ["rel"]}}, ensure_ascii=False).replace("</", "<\\/")
    OUT.write_text(f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>云匠 · AI 同事</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css"><style>{CSS}</style>
<script>if(new URLSearchParams(location.search).get('mode')==='dark')document.documentElement.classList.add('dark')</script>
</head><body><div class="root">
{top}
<div class="panels">{chat()}{side()}</div>
{dock("ai")}
<div class="toastw hide"><span class="cc-toast" id="toast" role="status"></span></div>
{dialogs()}
<div hidden>{"".join(f'<div id="tpl-{k}">{v}</div>' for k, v in TPL.items())}</div>
</div><script src="../v3/shots.js"></script><script src="icons.js"></script><script>var DATA={data};{JS}</script></body></html>''', encoding="utf-8")
    print("→", OUT)


if __name__ == "__main__":
    main()
