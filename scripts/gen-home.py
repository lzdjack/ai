#!/usr/bin/env python3
"""新首页 PC 一套（docs/10 §17，01 §10.28）：左边和 AI 说话，右边任务；点任务在右边打开，放大才看代码、证据、日志、发布。
把现在的「AI 同事」和「工单」两页并成一页。一个 HTML，能点；出图用 ?view=<VIEWS 里的名字>。
外壳复用 shell_pc.py，样式只用 pc.css 和组件库已有的类，加本页排版。
用法：python3 scripts/gen-home.py
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5" / "pc-home.html"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, DOCK_ICONS, avatar, make_topbar  # noqa: E402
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
.chat,.manage{flex:1;min-width:0;position:relative}
.side{width:396px;flex:none}
.side.wide{width:min(592px,55%)}
.side.big{width:auto;flex:1;min-width:0}
.hd{display:flex;align-items:center;gap:10px;height:60px;padding:0 16px 0 18px;flex:none;border-bottom:1px solid var(--hair)}
.pj{display:flex;align-items:center;gap:7px;height:36px;padding:0 10px;margin-left:-6px;border:0;border-radius:10px;background:none;font-size:16px;font-weight:700;cursor:pointer}
.pj:hover,.pj[aria-expanded=true]{background:var(--hover-tint)}
#pjm{background:var(--surface);position:absolute;left:14px;top:54px;width:300px;z-index:40}
#pjm .cc-menu-item{width:100%;border:0;background:none;text-align:left;cursor:pointer}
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
.fi .ib,.mi .ib{width:34px;height:34px;border-radius:10px;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)}
.cardt{margin:0 12px;padding:12px 14px;border-radius:13px;background:var(--fill);font-size:13.5px;line-height:1.75}
.cdv{display:grid;grid-template-columns:252px minmax(0,1fr);gap:16px;padding:18px 22px;height:100%;box-sizing:border-box}
.fl{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:11px;font-size:13px}
.fl.on{background:var(--active-tint);font-weight:600}
.diff{font-variant-ligatures:none;border-radius:14px}
.dl{line-height:25px}
.dl.add{background:color-mix(in srgb,var(--green) 14%,transparent)}.dl.add .s{color:var(--ink-green)}
.dl.del{background:color-mix(in srgb,var(--red) 11%,transparent)}.dl.del .s{color:var(--ink-red)}
.all{padding:6px 22px 20px}
.all .cc-table{width:100%}.all td{height:50px;font-size:13.5px}
.mg{display:grid;grid-template-columns:1fr 1fr;gap:0 28px}
.mi{display:flex;align-items:center;gap:12px;padding:10px 4px;border-bottom:1px solid var(--hair);cursor:pointer}
.ord{display:flex;align-items:center;gap:11px;padding:9px 0;font-size:13.5px}
.ord .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.ord+.ord{border-top:1px solid var(--hair)}
#dlgn .cc-input{width:100%}
.lab{display:block;font-size:13px;font-weight:600;margin:14px 0 6px}.lab em{font-style:normal;font-weight:400;color:var(--text-3);margin-left:6px}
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
            f'<span style="color:var(--ink-red)">−{rm}</span></span><button class="cc-btn cc-btn-sec cc-btn-sm" data-act="code">看代码</button></div>')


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
                + sct("修好了，看一眼", SHOTS) + sct("什么原因", '<div class="f14">每点一次分组，都会把全公司的人重新加载一遍，加载完又自动点一次，来回循环就卡死了。现在只加载你点的那一组。</div>')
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
                 f'<div class="row g10">{b("加上，接着做", "pri", "acct")}{b("不测这一步，直接给我看")}</div></div>'),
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
    return f'''<main class="glass pn chat" data-page="home">
<header class="hd"><button class="pj" data-act="pj" aria-haspopup="menu" aria-expanded="false"><span id="pjn"></span>{I("chevd", 15, 2.2, "color:var(--text-3)")}</button></header>
<div id="pjm" class="cc-menu hide" role="menu"></div>
<div class="sc" id="ls"><div class="mid" id="log"></div></div>
<div class="ft"><div class="mid"><form class="gbord" id="say"><input aria-label="说一句话" autocomplete="off" placeholder="说一句，或贴张截图"><button type="button" class="plain" data-act="soon" aria-label="说话">{I("mic", 18)}</button><button type="button" class="plain" data-act="soon" aria-label="加图片或文件">{I("paperclip", 18)}</button><button class="snd ai" style="width:40px;height:40px;border-radius:13px" aria-label="发送">{I("arrowup", 18, 2.4)}</button></form></div></div></main>'''


def side():
    seg = lambda k, n, act: f'<button role="tab" data-act="{act}" data-k="{k}">{n}</button>'
    return f'''<aside class="glass pn side" id="side" data-page="home" aria-label="任务和资料">
<div class="col grow" id="s-list" style="min-height:0"><header class="hd"><div class="cc-seg" role="tablist">{seg("tasks", "任务", "tab")}{seg("files", "资料", "tab")}</div><span class="grow"></span><div class="cc-seg cc-seg-sm" id="who" role="tablist">{seg("me", "我的", "who")}{seg("all", "全部", "who")}</div></header>
  <div class="sc" style="padding:0 8px 16px"><div id="tasks"></div><div id="files" class="hide">{res()}</div></div></div>
<div class="col grow hide" id="s-all" style="min-height:0">{everyone()}</div>
<div class="col grow hide" id="s-task" style="min-height:0"><header class="hd" style="padding-left:12px"><button class="cc-icon-btn" data-act="back" aria-label="回到任务列表">{I("chevl", 19, 2.2)}</button>
  <div class="grow"><h2 class="ell" id="tt" style="font-size:15px;font-weight:700;line-height:1.35"></h2><div class="f12 t3 ell" id="td"></div></div><div class="tab2 hide" id="tabs"></div><span id="tg"></span><button class="cc-icon-btn" data-act="big" aria-label="放大">{I("expand", 16)}</button></header>
  <div class="sc" id="ts"><div class="tbody" id="tb"></div></div>
  <div class="tf"><div class="dec" id="dec"></div><form class="box" id="re"><span class="idt mono" id="tid"></span><input aria-label="在这个任务里回话" autocomplete="off"><button class="snd" aria-label="发送">{I("arrowup", 17, 2.4)}</button></form></div></div></aside>'''


def res():
    fi = lambda ic, n, d: f'<div class="fi"><span class="ib">{I(ic, 16)}</span><div class="grow"><div class="w6 ell">{n}</div><div class="f12 t3 ell">{d}</div></div></div>'
    gh = lambda t, act="改": f'<div class="gh"><span class="grow">{t}</span><button class="cc-btn cc-btn-ghost cc-btn-xs" data-act="soon">{act}</button></div>'
    return (gh("规矩") + '<div class="cardt">改数据库以前，先给我看计划。<br>界面上的字都用中文。</div>' + gh("AI 记住的", "看全部 23 件") + '<div class="cardt">审批的测试账号只能看产品部。<br>考勤导出统一用 Excel。</div>'
            + gh("代码", "加仓库") + fi("git", "审批前端", "从 main 开分支 · 能发测试和正式") + fi("git", "审批服务", "从 main 开分支 · 能发测试和正式")
            + gh("文件和链接", "加") + fi("file", "审批改版需求.docx", "昨天加的") + fi("link", "审批流程说明", "网页链接") + gh("谁能看", "加人") + f'<div class="fi">{avatar("林", ME[1], "green", 34, 12)}<div class="grow"><div class="w6">只有你</div><div class="f12 t3">要别人一起看、复测时再加</div></div></div>')


def everyone():
    rows = [("bug", "", "林某", "修好了，等人看", "b", "10:12"), ("need", "", "林某", "做好了，等人看", "b", "10:31"), ("plan", "", "林某", "计划等点头", "b", "10:05"), ("stop", "Jira", "林某", "停下了，缺测试账号", "o", "昨晚 03:09"), ("ship", "Tita", "林某", "可以发布了", "b", "14:10"),
            ("run", "", "林某", "进行中", "t", "刚刚"), ("run2", "", "林某", "进行中", "t", "刚刚"), (("目标对齐后父目标不更新", CC), "Jira", "还没人", "没找到代码，等人认领", "r", "09:40"), (("审批单撤回后状态错乱", ("孙浩", "#9EDB9A,#4FB06A")), "Tita", "陈晨", "等提单人确认", "g", "昨天"),
            (("请假天数多算一天", ZT), "Jira", "周婷", "进行中", "t", "3 分钟前"), ("d1", "Jira", "林某", "已发布", "g", "11:20"), ("d2", "Tita", "林某", "已发布", "g", "昨天")]
    tr = ""
    for k, src, fix, st, c, tm in rows:
        t, who = (TASKS[k]["t"], TASKS[k]["who"]) if isinstance(k, str) else k
        tag = f'<span class="sc10 sc-{"j" if src == "Jira" else "t"}">{src}</span>' if src else '<span class="f12 t3">自己说的</span>'
        open_ = f' data-task="{k}" style="cursor:pointer"' if isinstance(k, str) else ""
        tr += (f'<tr{open_}><td><div class="row g10">{avatar(who[0], who[1], {"b": "blue", "o": "orange", "t": "teal", "r": "red", "g": "green"}[c], 30, 10)}<span class="w6 ell">{t}</span></div></td><td>{tag}</td>'
               f'<td>{"林某" if who is ME else who[0]}</td><td{" class=warn" if fix == "还没人" else ""}>{fix}</td><td><span class="cc-tag cc-tag-{c}">{st}</span></td><td class="t3">{tm}</td></tr>')
    sel = lambda n: f'<button class="cc-btn cc-btn-sec cc-btn-sm" data-act="soon">{n}{I("chevd", 13, 2.2)}</button>'
    return f'''<header class="hd"><button class="cc-icon-btn" data-act="mine" aria-label="回到我的任务">{I("chevl", 19, 2.2)}</button><h2 class="f16 w7">全部任务</h2><span class="f13 t3">你能看到的 23 件</span><span class="grow"></span>
  {sel("来源")}{sel("状态")}{sel("修复人")}<label class="cc-search" style="width:220px;height:32px">{I("search", 14)}<input aria-label="搜任务" placeholder="搜任务"></label></header>
  <div class="sc all"><table class="cc-table"><thead><tr><th>问题</th><th style="width:90px">来源</th><th style="width:90px">谁提的</th><th style="width:90px">谁在修</th><th style="width:190px">到哪了</th><th style="width:100px">更新</th></tr></thead><tbody>{tr}</tbody></table></div>'''


def code():
    L = [("", 38, "export function GroupPicker({ onSelect }) {"), ("", 39, "  const { loading, loadMembers } = useMembers();"), ("", 40, ""), ("", 41, "  const onPick = (group) =&gt; {"), ("del", 42, "    loadAllMembers().then(() =&gt; onPick(group));"),
         ("add", 42, "    if (loading === group.id) return;"), ("add", 43, "    loadMembers(group.id);"), ("", 44, "    setActive(group);"), ("", 45, "    onSelect(group);"), ("", 46, "  };"), ("", 47, ""), ("", 48, "  return ("), ("", 49, "    &lt;GroupList groups={groups} active={active} onPick={onPick} /&gt;"), ("", 50, "  );"), ("", 51, "}")]
    s = {"add": "+", "del": "−", "": " "}
    rows = "".join(f'<div class="dl {c}"><span class="n">{n}</span><span class="s">{s[c]}</span><span>{t}</span></div>' for c, n, t in L)
    return f'''<div class="cdv"><div class="col g6"><div class="mini" style="padding:0 11px">审批前端 · 改了 1 个文件</div><div class="fl on">{I("file", 15)}<span class="grow ell">GroupPicker.tsx</span><span style="color:var(--ink-green)">+2</span><span style="color:var(--ink-red)">−1</span></div>
  <div class="mini" style="padding:14px 11px 0">AI 说为什么这么改</div><div class="f13 t2" style="padding:0 11px;line-height:1.65">原来每次点击都重新加载全部人员，加载完又触发一次点击。现在同一组正在加载时不重复触发，也只加载这一组。</div>
  <div class="mini" style="padding:14px 11px 0">第二个 AI 又看了一遍</div><div class="row g8 f13" style="padding:0 11px">{CK()}没有发现问题</div></div>
  <div class="col g10"><div class="diff"><div class="fh"><span class="grow mono">src/approval/GroupPicker.tsx</span></div>{rows}</div><div class="f12 t3">选中几行，就能在下面直接问这几行。</div></div></div>'''


def manage():
    def sec(t, rows):
        return f'<div class="gh" style="padding:20px 4px 2px">{t}</div><div class="mg">' + "".join(
            f'<div class="mi" data-act="soon"><span class="ib">{I(i, 17)}</span><div class="grow"><div class="f14 w6">{n}</div><div class="f12 t3">{d}</div></div>{I("chevr", 15, style="color:var(--text-3)")}</div>' for i, n, d in rows) + "</div>"
    return f'''<main class="glass pn manage hide" data-page="manage"><div class="sc"><div class="mid" style="padding:32px 0;width:min(900px,100% - 64px)"><h1 style="font-size:26px;font-weight:700">管理</h1>
  {sec("常用", [("rocket", "发布记录", "每次发布到哪、成没成"), ("history", "紧急回滚", "出事时退回上一版"), ("clock", "定时", "每天早报、每周发布回顾"), ("layers", "技能", "教 AI 一套做法"), ("book", "AI 记住的", "23 件，2 件等你点头"), ("monitor", "我的电脑", "AI 开浏览器、跑命令用的")])}
  {sec("团队", [("folder", "项目", "仓库、测试环境、发布、每一步谁审核"), ("users", "成员与身份", "邀请同事，设置权限"), ("inbox", "来源采集", "哪些单自动进来 · Tita 采集失败"), ("link", "连接器", "Jira、Tita、GitLab")])}
  {sec("其他", [("user", "我的账号", "资料、密码、登录钥匙"), ("bell", "通知", "什么事提醒你"), ("spark", "全局 AI", "模型、说明、能做的操作"), ("server", "执行器", "3 台在线"), ("pkg", "插件市场", "装更多功能"), ("list", "操作记录", "谁在什么时候改了什么")])}
</div></div></main>'''


def dialogs():
    ship = f'''<div id="dlg" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="确认发布"><div style="padding:24px"><div class="f18 w7" style="line-height:1.4">发布「<span id="dn"></span>」到正式环境？</div>
  <p class="f14 t2" style="margin:6px 0 8px;line-height:1.6">发布后所有人都会用到。按顺序发，前一个没成功，后一个不会发。</p>{ORDER}<div class="f13 t2" style="padding:10px 0 0;border-top:1px solid var(--hair)">还会带上别人的 4 个提交。</div>
  <div class="row g10" style="justify-content:flex-end;margin-top:20px">{b("取消", "sec", "cancel")}{b("发布", "pri", "doship")}</div></div></div></div>'''
    tag = lambda t: f'<span class="cc-chip">{t}{I("x", 12, 2.2)}</span>'
    new = f'''<div id="dlgn" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="新建项目"><form id="newf" style="padding:24px"><div class="f18 w7">新建项目</div>
  <label class="lab" for="n1">名字</label><input id="n1" class="cc-input" autocomplete="off" placeholder="比如：审批改版">
  <label class="lab" for="n2">想做什么<em>选填</em></label><textarea id="n2" class="cc-textarea" style="height:76px" placeholder="一句话就行，以后能改"></textarea>
  <div class="lab">资料<em>选填，代码、文件、链接都行</em></div><div class="row g8 wrap"><span id="ntag" class="row g8 hide">{tag("审批前端")}{tag("审批改版需求.docx")}</span><button type="button" class="cc-btn cc-btn-sec cc-btn-sm" data-act="soon">{I("plus", 13, 2.2)}加</button></div>
  <div class="row g10" style="margin-top:22px"><span class="f13 t3 grow">只有你看得到，建好后能加人</span><button type="button" class="cc-btn cc-btn-sec" data-act="cancel">取消</button><button class="cc-btn cc-btn-pri">建好</button></div></form></div></div>'''
    return ship + new


TPL = {"check": CK(), "chevr": I("chevr", 14, 2.2), "plus": I("plus", 15, 2.2), "pic": shot("150px", 92), "code": code(),
       **{f"av-{k}-{s}": avatar(x["who"][0], x["who"][1], c, 34, 11 if len(x["who"][0]) > 1 else 13) for k, x in TASKS.items() for s, c in DOT.items()},
       **{f"avq-{k}": avatar(x["who"][0], x["who"][1], "green", 30, 10).replace('<i style="background:var(--green)"></i>', "") for k, x in TASKS.items() if x["src"]},
       **{f"av-new-{s}": avatar(ME[0], ME[1], c, 34, 13) for s, c in DOT.items()}, **{f"{f}-{k}": x[f] for k, x in TASKS.items() for f in ("body", "dec", "tail")},
       "dec-run": TASKS["run2"]["dec"], "dec-pass": PASS("王芳"), "dec-ship": TASKS["ship"]["dec"]}

JS = r"""
(function(){
var $=function(s){return document.querySelector(s)},T=function(k){var e=$('#tpl-'+k);return e?e.innerHTML:''},timer;
var esc=function(t){return t.replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var tasks=DATA.tasks,pjs=[{n:'我的事情',d:'不分项目，都在这',ids:Object.keys(tasks),log:DATA.log},{n:'审批改版',d:'只有你 · 2 个仓库',ids:['need','plan'],log:[DATA.log[0],DATA.log[1]].concat(DATA.log.slice(5,8))},{n:'考勤上线',d:'你、赵磊、周婷 · 3 个仓库',ids:[],log:[]}];
var cur=0,open=null,tab='tasks',big='',seq=0,P=function(){return pjs[cur]};
var isw=function(x){return x.st==='wait'||x.st==='ask'};
function step(x){if(x.st==='ask')return x.sub;return x.at>=x.steps.length?x.steps.length+' 步都做完了':'第 '+(x.at+1)+' 步，共 '+x.steps.length+' 步：'+x.steps[x.at][0]}
function show(id,on){$(id).classList.toggle('hide',!on)}
function draw(){
  $('#pjn').textContent=P().n;
  $('#log').innerHTML=P().log.length?P().log.map(function(m){
    if(m.me)return(m.pic?'<div class="pic">'+T('pic')+'</div>':'')+'<div class="me">'+esc(m.me)+'</div>';
    return'<div class="say">'+m.ai+(m.k||[]).map(function(k){return'<button class="ln0" data-task="'+k+'"><span class="el"></span><b class="ell">'+esc(tasks[k].t)+'</b><em>'+step(tasks[k])+'</em></button>'}).join('')+
      (m.see&&isw(tasks[m.see])?'<div style="margin-top:10px"><button class="cc-btn cc-btn-sec" data-task="'+m.see+'">看结果</button></div>':'')+'</div>'}).join('')
   :'<div style="padding-top:150px"><h1 style="font-size:26px;font-weight:700">有什么要做的？</h1><p class="f14 t2" style="margin:8px 0 18px">Bug、需求、想问的，直接说就行。</p><div class="row g10"><button class="cc-btn cc-btn-sec" data-act="plan">先帮我列个计划</button><button class="cc-btn cc-btn-sec" data-act="soon">连上代码仓库</button></div></div>';
  $('#tasks').innerHTML=[['等你处理',isw],['进行中',function(x){return x.st==='run'}],['停下的',function(x){return x.st==='stop'}],['已完成',function(x){return x.st==='done'}]].map(function(a){var ids=P().ids.filter(function(k){return a[1](tasks[k])});
    return ids.length?'<div class="gh">'+a[0]+'<em>'+ids.length+'</em></div>'+ids.map(function(k){var x=tasks[k];return'<button class="tk '+x.st+'" data-task="'+k+'">'+T('av-'+(x.nw?'new':k)+'-'+x.st)+'<span class="grow"><span class="nm ell">'+esc(x.t)+'</span><span class="sb ell'+(x.st==='ask'?' warn':'')+'">'+esc(x.st==='run'?step(x):x.sub)+'</span></span></button>'}).join(''):''}).join('')||'<div class="none">还没有任务<br>在左边说一句，AI 就开始做</div>';
  var n=pjs[0].ids.filter(function(k){return isw(tasks[k])}).length,d=$('.dki b');d.textContent=n;d.classList.toggle('hide',!n);
  var x=open&&tasks[open],all=big==='all'&&!x;
  $('#side').classList.toggle('wide',!!x&&!big);$('#side').classList.toggle('big',!!big);
  if($('.manage').classList.contains('hide'))$('.chat').classList.toggle('hide',!!big);
  show('#s-list',!x&&!all);show('#s-task',!!x);show('#s-all',all);
  ['tasks','files'].forEach(function(k){show('#'+k,tab===k);$('[data-k='+k+']').setAttribute('aria-selected',tab===k)});show('#who',tab==='tasks');$('[data-k=me]').setAttribute('aria-selected',true);
  if(!x)return;
  $('#tt').textContent=x.t;$('#td').textContent=x.where+' · '+(x.who[0]==='林'?'你提的':x.who[0]+'在 '+x.src+' 里提的');$('#tid').textContent=x.no;
  show('#tabs',!!big&&big!=='all');show('#tg',!big);$('#ts').style.maskImage=$('#ts').style.webkitMaskImage=big==='code'?'none':'';
  $('#tabs').innerHTML=[['res','结果'],['code','代码'],['ev','证据'],['logs','日志'],['rel','发布']].map(function(a){return'<span class="'+(a[0]===big?'on':'')+'" data-big="'+a[0]+'" style="cursor:pointer">'+a[1]+'</span>'}).join('');
  $('#tg').innerHTML={wait:'<span class="cc-tag cc-tag-b">等你处理</span>',ask:'<span class="cc-tag cc-tag-o">停下了</span>',run:'<span class="cc-tag cc-tag-t">进行中</span>',stop:'<span class="cc-tag cc-tag-n">停下了</span>',done:'<span class="cc-tag cc-tag-g">已完成</span>'}[x.st];
  var fin=x.at>=x.steps.length,k=open;
  $('#tb').className=big==='code'?'':'tbody';if(big&&big!=='code')$('#tb').className='tbody mid';
  $('#tb').innerHTML=big==='code'?T('code'):'<div class="col" style="align-items:flex-end;gap:8px">'+(x.pic?T('pic'):'')+(x.src?'<div class="quo" style="width:100%">'+T('avq-'+k)+'<div><span class="f12 t3">'+x.who[0]+' · '+x.src+'</span><p>'+esc(x.say)+'</p></div></div>':'<div class="me">'+esc(x.say)+'</div>')+'</div><div>'+x.first+'</div>'+
    (fin?'<details><summary>'+T('chevr')+step(x)+'</summary>':'')+'<div class="ste">'+x.steps.map(function(s,i){var c=i<x.at?'d':i===x.at&&x.st!=='stop'?'n':'';return'<div class="'+c+'">'+(c==='d'?T('check'):c&&x.st==='run'?'<span class="cc-spinner"></span>':'<span class="w"></span>')+s[0]+'<em>'+(s[1]||'')+'</em></div>'}).join('')+'</div>'+(fin?'</details>':'')+
    (x.nw?(fin?'<div>做好了，你看一眼。<br><span class="t3">这是预览，没有真的改代码。</span></div>':''):T('body-'+k))+T('tail-'+k)+(x.talk||[]).map(function(m){return m.me?'<div class="me">'+esc(m.me)+'</div>':'<div>'+m.ai+'</div>'}).join('');
  var dec=x.decs?T('dec-'+x.decs):x.nw?T(isw(x)?'dec-pass':'dec-run'):x.st==='run'?T('dec-run'):isw(x)?T('dec-'+k):'';
  if(x.st==='stop'||x.st==='done')dec='';$('#dec').innerHTML=dec;show('#dec',!!dec);
  $('#re input').placeholder=big==='code'?'问这段代码，或说一句要改哪里':x.ph;
}
function end(){var e=$('#ls');e.scrollTop=e.scrollHeight}
function toast(t){$('#toast').textContent=t;$('.toastw').classList.remove('hide');clearTimeout(timer);timer=setTimeout(function(){$('.toastw').classList.add('hide')},2400)}
function page(v){document.querySelectorAll('[data-page]').forEach(function(e){e.classList.toggle('hide',e.dataset.page!==v)});document.querySelectorAll('.dki').forEach(function(e){e.classList.toggle('on',e.dataset.act===v)});draw()}
function look(k){open=k;if(big==='all')big='';draw();$('#ts').scrollTop=0}
function menu(on){if(on)$('#pjm').innerHTML=pjs.map(function(p,i){return'<button class="cc-menu-item'+(i===cur?' is-selected':'')+'" role="menuitem" data-pj="'+i+'"><span class="cc-mi-main"><b>'+esc(p.n)+'</b><em>'+p.d+'</em></span></button>'}).join('')+'<div class="cc-menu-divider"></div><button class="cc-menu-item" role="menuitem" data-act="newp">'+T('plus')+'<span class="cc-mi-main"><b>新建项目</b></span></button>';show('#pjm',on);$('.pj').setAttribute('aria-expanded',on)}
// 演示：一步步往前走，走完自动回到左边的对话
function go(k,p,done){var x=tasks[k],run=x.run=(x.run||0)+1;x.st='run';x.decs='run';(function tick(){setTimeout(function(){if(x.st!=='run'||x.run!==run)return;x.at++;if(x.at>=x.steps.length)done(x,p);else tick();draw();if(p===P())end()},1500)})()}
function ready(k,txt){return function(x,p){x.st='wait';x.decs='pass';x.sub='改好了，等你看';x.ph=DATA.fixph;p.log.push({ai:'<p>「'+esc(x.t)+'」'+txt+'</p>',see:k})}}
function start(v){var k='n'+(++seq),p=P();tasks[k]={nw:1,t:v.length>22?v.slice(0,22)+'…':v,who:['林'],src:'',no:'M-'+(109+seq),where:'正在找代码',say:v,first:'我先看看现在是怎么做的。',sub:'',ph:'想补充什么？直接说',at:0,steps:[['看现有代码'],['动手改'],['在浏览器里自己测']]};
  p.ids.unshift(k);p.log.push({me:v},{ai:'<p>我来做，做完告诉你。</p>',k:[k]});go(k,p,ready(k,'做好了，等你看一眼。'));draw();end()}
function shut(){show('#dlg',false);show('#dlgn',false)}
var acts={home:function(){big='';page('home')},manage:function(){page('manage')},soon:function(){toast('预览里先不能点')},did:function(){toast('好，已经去做了')},
 pj:function(){menu($('#pjm').classList.contains('hide'))},newp:function(){show('#dlgn',true);$('#n1').focus()},tab:function(a){tab=a.dataset.k;draw()},
 who:function(a){if(a.dataset.k==='all'){big='all';open=null}draw()},mine:function(){big='';draw()},back:function(){open=null;big='';draw()},
 big:function(){big=big?'':'res';draw()},code:function(){big='code';draw()},plan:function(){start('先帮我列个计划')},
 fix:function(a){var i=$('#re input');i.value='「'+a.dataset.fix+'」改成：';i.focus()},
 acct:function(){var k=open;tasks[k].at=3;go(k,P(),ready(k,'用新账号测过了，等你看一眼。'));draw()},
 okplan:function(){var k=open,x=tasks[k];x.steps=x.steps.concat([['改代码'],['在浏览器里自己测']]);go(k,P(),ready(k,'按计划做好了，等你看一眼。'));draw()},
 pass:function(){var k=open,x=tasks[k],p=P();x.steps=x.steps.concat([['发到测试环境'],['王芳复测']]);open=null;big='';p.log.push({ai:'<p>好，「'+esc(x.t)+'」正在发到测试环境，发好了请王芳复测。</p>',k:[k]});go(k,p,function(x){x.st='wait';x.decs='ship';x.sub='王芳复测通过，可以发布了';x.ph='先不发？写一句为什么';p.log.push({ai:'<p>「'+esc(x.t)+'」王芳复测通过了，可以发布。</p>',see:k})});draw();end()},
 stop:function(){var x=tasks[open];x.st='stop';x.sub='你让它停下的';x.ph='接着做？说一句就行';draw()},
 ship:function(){$('#dn').textContent=tasks[open].t;show('#dlg',true)},cancel:shut,
 doship:function(){var x=tasks[open];shut();x.st='done';x.sub='刚刚发布';open=null;big='';draw();toast('已发布，所有人都能用了')}};
document.addEventListener('click',function(e){var a=e.target.closest('[data-act],[data-task],[data-pj],[data-big]');
  if(!e.target.closest('.pj'))menu(false);
  if(!a)return;if(a.dataset.task)return look(a.dataset.task);if(a.dataset.pj){cur=+a.dataset.pj;open=null;draw();end();return}
  if(a.dataset.big){if(a.dataset.big==='res'||a.dataset.big==='code'){big=a.dataset.big;draw()}else toast('沿用现在工单里的这一页');return}acts[a.dataset.act](a)});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(!$('#dlg').classList.contains('hide')||!$('#dlgn').classList.contains('hide'))shut();else if(!$('#pjm').classList.contains('hide'))menu(false);else if(open||big)acts.back()});
$('#say').addEventListener('submit',function(e){e.preventDefault();var i=$('#say input'),v=i.value.trim();if(!v)return;i.value='';start(v)});
$('#newf').addEventListener('submit',function(e){e.preventDefault();var v=$('#n1').value.trim();if(!v){$('#n1').focus();return}pjs.push({n:v,d:'只有你',ids:[],log:[]});cur=pjs.length-1;open=null;this.reset();shut();draw()});
$('#re').addEventListener('submit',function(e){e.preventDefault();var i=$('#re input'),v=i.value.trim(),x=tasks[open],k=open;if(!v)return;i.value='';
  x.talk=(x.talk||[]).concat([{me:v},{ai:x.st==='run'?'好，我一起改。':'好，我接着改，改完告诉你。'}]);
  if(x.st!=='run'){x.steps=x.steps.slice(0,x.at).concat([['按你说的接着改'],['再测一遍']]);go(k,P(),ready(k,'按你说的改好了，再看一眼。'))}
  draw();var s=$('#ts');s.scrollTop=s.scrollHeight});
var v=new URLSearchParams(location.search).get('view')||'home';
if(tasks[v])open=v;if(v==='publish')open='ship';if(v==='code'){open='bug';big='code'}if(v==='all')big='all';if(v==='empty'){pjs.push({n:'报销改版',d:'只有你',ids:[],log:[]});cur=pjs.length-1}if(v==='files'){cur=1;tab='files'}
page(v==='manage'?'manage':'home');end();
if(v==='project')menu(true);if(v==='publish')acts.ship();if(v==='new'){show('#dlgn',true);$('#n1').value='审批改版';$('#n2').value='审批列表能导出、能归档，手机上也能用';show('#ntag',true)}
})();
"""


def main():
    dk = lambda act, k, badge="": f'<button class="dki" data-act="{act}" aria-label="{"首页" if act == "home" else "管理"}"><span class="ap ap-{k}">{DOCK_ICONS[k]}</span>{badge}</button>'
    only_bad = '<span class="pill glass tpill" style="color:var(--ink-orange)"><span class="dot" style="width:7px;height:7px;background:var(--orange)"></span>Tita 采集失败 · 重试中</span>'
    top = make_topbar(right_extra=only_bad).replace("搜索工单、MR、发布记录", "搜任务、代码改动、发布记录")
    keep = ("t", "who", "st", "sub", "no", "where", "say", "first", "steps", "at", "ph", "src", "pic")
    data = json.dumps({"tasks": {k: {f: x[f] for f in keep} for k, x in TASKS.items()}, "log": LOG, "fixph": FIXPH}, ensure_ascii=False).replace("</", "<\\/")
    OUT.write_text(f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>云匠 · 首页</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css"><style>{CSS}</style>
<script>if(new URLSearchParams(location.search).get('mode')==='dark')document.documentElement.classList.add('dark')</script>
</head><body><div class="root">
{top}
<div class="panels">{chat()}{side()}{manage()}</div>
<nav class="dockv glass" aria-label="主菜单">{dk("home", "ai", "<b></b>")}<span class="grow"></span>{dk("manage", "set")}</nav>
<div class="toastw hide"><span class="cc-toast" id="toast" role="status"></span></div>
{dialogs()}
<div hidden>{"".join(f'<div id="tpl-{k}">{v}</div>' for k, v in TPL.items())}</div>
</div><script src="../v3/shots.js"></script><script src="icons.js"></script><script>var DATA={data};{JS}</script></body></html>''', encoding="utf-8")
    print("→", OUT)


if __name__ == "__main__":
    main()
