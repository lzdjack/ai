#!/usr/bin/env python3
"""新首页预览（2027-01-01，等用户确认，还没登记进 build-all.py 和总览页）：
第一层 = 一个输入框 +「等你处理 / 进行中 / 已完成」；第二层 = 点进一件事只看原因、改动、证据；其余收进「管理」。
外壳复用 shell_pc.py。能点：地址加 ?view=detail / manage 直接打开那一层，出图用。
用法：python3 scripts/gen-simple-home.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5" / "pc-simple-home.html"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, LOGO, DOCK_ICONS, avatar  # noqa: E402

CSS = """
.root{width:100%;min-width:1080px;height:100vh;min-height:720px}
button{font-family:inherit}
.hide{display:none!important}
.dki{border:0;background:none;padding:0;cursor:pointer}
.view{flex:1;min-width:0;position:relative}
.scr{flex:1;min-height:0;overflow:auto;scrollbar-width:none}
.scr::-webkit-scrollbar{display:none}
.mid{width:min(820px,100% - 64px);margin:0 auto}
.hi{font-size:26px;font-weight:700;letter-spacing:.2px}
.say{display:flex;align-items:center;gap:12px;height:64px;padding:0 10px 0 20px;border-radius:20px;border:2px solid transparent;
  background:linear-gradient(var(--surface),var(--surface)) padding-box,linear-gradient(100deg,var(--blue),var(--indigo) 55%,var(--purple)) border-box;box-shadow:var(--shadow-pop)}
.say input{flex:1;min-width:0;border:0;outline:0;background:none;font-size:16px;color:var(--text)}
.say input::placeholder{color:var(--text-3)}
.say .snd{border:0;cursor:pointer;width:44px;height:44px;border-radius:13px}
.gh{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;padding:0 4px 8px}
.gh em{font-style:normal;font-size:12px;font-weight:600;color:var(--text-3)}
.grp{border-radius:20px;background:var(--glass-2);border:1px solid var(--stroke);overflow:hidden}
.it{display:flex;align-items:center;gap:14px;padding:14px 16px;min-height:66px}
.it[data-open]{cursor:pointer}
.it:not(.hide)~.it{border-top:1px solid var(--hair)}
.it[data-open]:hover{background:var(--hover-tint)}
.it .av10{margin-top:0}
.it .nm{font-size:15px;font-weight:600;line-height:1.35}
.it .sb{font-size:13px;color:var(--text-2);margin-top:2px;line-height:1.45}
.pgb{width:120px;height:4px;border-radius:2px;background:var(--fill);overflow:hidden;flex:none}
.pgb i{display:block;height:100%;border-radius:2px;background:var(--teal)}
.it.lite{min-height:0;padding:12px 16px}.it.lite .nm{font-size:14px;font-weight:500}
.h2{font-size:15px;font-weight:700;margin-bottom:8px}
.para{font-size:14px;line-height:1.7;color:var(--text)}
.two{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.two .shot{height:250px}
.diff{font-variant-ligatures:none}
.dl.add{background:color-mix(in srgb,var(--green) 14%,transparent)}.dl.add .s{color:var(--ink-green)}
.dl.del{background:color-mix(in srgb,var(--red) 11%,transparent)}.dl.del .s{color:var(--ink-red)}
.stx{display:flex;gap:14px;padding-bottom:26px;position:relative;opacity:.55}
.stx:not(:last-child)::after{content:"";position:absolute;left:13px;top:32px;bottom:4px;width:2px;background:var(--hair)}
.stx .bb{width:28px;height:28px;border-radius:50%;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:transparent}
.stx.ok,.stx.now{opacity:1}.stx.ok .bb{background:var(--btn-ok-bg);color:#fff}
.stx.now .bb{background:var(--btn-run-bg);box-shadow:0 0 0 5px color-mix(in srgb,var(--teal) 24%,transparent)}
.foot{display:flex;align-items:center;gap:10px;padding:14px 24px;border-top:1px solid var(--hair)}
.foot .cc-input{flex:1}
.mg{display:grid;grid-template-columns:1fr 1fr;gap:0 28px}
.mi{display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid var(--hair)}
.mi .ib{width:34px;height:34px;border-radius:10px;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)}
.toastw{position:absolute;left:0;right:0;bottom:34px;display:flex;justify-content:center;z-index:70;pointer-events:none}
"""


def b(t, kind="sec", act="", extra=""):
    return f'<button class="cc-btn cc-btn-{kind}" data-act="{act}"{extra}>{t}</button>'


def item(key, who, title, sub, right, small=False, hidden=False, step=None):
    return (f'<div class="it{" lite" if small else ""}{" hide" if hidden else ""}" id="it-{key}"{f" data-open={chr(34)}{key}{chr(34)}" if key == "review" or step is not None else ""}{f" data-step={chr(34)}{step}{chr(34)}" if step is not None else ""}>{avatar(*who, fs=13)}'
            f'<div class="grow"><div class="nm ell">{title}</div><div class="sb ell">{sub}</div></div>{right}</div>')


def old(key, title, sub):
    return (f'<div class="it lite" id="it-{key}"><span style="width:34px;display:flex;justify-content:center;color:var(--ink-green)">{I("check",16,2.6)}</span>'
            f'<span class="nm grow ell">{title}</span><span class="f12 t3">{sub}</span></div>')


def prog(n):
    return f'<span class="pgb"><i style="width:{n}%"></i></span>'


W = lambda n, g, s: (n, g, s)
WF, CC, LN = ("王", "#7FB2FF,#4C7DF0"), ("陈", "#FFC38A,#F08A5D"), ("李", "#F5A3C7,#D96BA0")
ZT, ZL, LM = ("周", "#C3A8FF,#8E6BEA"), ("赵", "#8FD8C9,#3FAE9A"), ("林", "#FFC9A8,#F08F7A")
TITLE = "发起审批时点击分组，界面卡住"


def group(gid, name, rows, count=True):
    n = f'<em id="n-{gid}"></em>' if count else ""
    return f'<section id="g-{gid}" style="margin-top:26px"><div class="gh">{name}{n}</div><div class="grp">{"".join(rows)}</div></section>'


def home():
    wait = [
        item("review", W(*WF, "blue"), TITLE, "修好了，自己测过 · 等你看一眼", b("看结果", "pri", "open")),
        item("ask", W(*LN, "orange"), "审批单加导出", "问你：导出的文件要不要带附件？", b("带上", "sec", "yes") + b("不带", "sec", "no")),
        item("ship", W(*ZL, "green"), "考勤部门筛选失效", "赵磊复测通过 · 可以给所有人用了", b("发布", "sec", "ship")),
    ]
    run = [
        item("new", W(*LM, "teal"), "", "收到，正在找代码在哪", prog(8), hidden=True, step=0),
        item("passed", W(*WF, "teal"), TITLE, "你通过了 · 正在发到测试环境", prog(70), hidden=True, step=4),
        item("asked", W(*LN, "teal"), "审批单加导出", "", prog(55), hidden=True, step=2),
        item("r1", W(*CC, "teal"), "进度条切换周期不刷新", "改好了，正在浏览器里自己测", prog(80), step=3),
        item("r2", W(*ZT, "teal"), "看板拖拽后回弹", "正在找原因", prog(30), step=1),
    ]
    done = [old("d0", "考勤部门筛选失效", "刚刚发布").replace('class="it lite"', 'class="it lite hide"'),
            old("d1", "补卡提交后一直转圈", "今天 11:20 发布"), old("d2", "考勤导出部门名乱码", "昨天发布")]
    return f'''<main class="glass pn view" data-view="home"><div class="scr"><div class="mid" style="padding:52px 0 40px">
  <h1 class="hi" style="margin-bottom:18px">有什么要修的？</h1>
  <form class="say" id="say"><input id="q" aria-label="说一句话" autocomplete="off" placeholder="说一句话，或贴一张截图"><button type="button" class="cc-icon-btn" aria-label="加截图">{I("image",19)}</button><button class="snd ai" aria-label="发送">{I("arrowup",20,2.4)}</button></form>
  {group("wait", "等你处理", wait)}
  {group("run", "进行中", run)}
  {group("done", "已完成", done, False)}
</div></div></main>'''


def diff():
    L = [("", 41, "  const onPick = (group) =&gt; {"), ("del", 42, "    loadAllMembers().then(() =&gt; onPick(group));"),
         ("add", 42, "    if (loading === group.id) return;"), ("add", 43, "    loadMembers(group.id);"), ("", 44, "    setActive(group);")]
    s = {"add": "+", "del": "−", "": " "}
    rows = "".join(f'<div class="dl {c}"><span class="n">{n}</span><span class="s">{s[c]}</span><span>{t}</span></div>' for c, n, t in L)
    return f'<div class="diff"><div class="fh"><span class="grow">选人弹窗 · GroupPicker.tsx</span><span style="color:var(--ink-green)">+2</span><span style="color:var(--ink-red)">−1</span></div>{rows}</div>'


def detail():
    checks = "".join(f'<div class="row g8 f14" style="padding:4px 0"><span style="color:var(--ink-green);display:flex">{I("check",16,2.8)}</span>{c}</div>'
                     for c in ["点任意分组，人员 1 秒内出来", "连续快点不同分组，不再卡住", "原来的 214 个测试都通过"])
    return f'''<main class="glass pn view hide" data-view="detail">
<header class="row g12" style="padding:16px 24px;border-bottom:1px solid var(--hair)"><button class="cc-icon-btn" data-act="home" aria-label="返回">{I("chevl",20,2.2)}</button>
  <div class="grow"><h1 class="ell" style="font-size:19px;font-weight:700">{TITLE}</h1><div class="f12 t3" style="margin-top:2px">王芳提的 · 来自 Tita · TK-20871</div></div><span class="cc-tag cc-tag-b">等你看</span></header>
<div class="scr"><div class="mid" style="padding:24px 0 30px;width:min(900px,100% - 64px)">
  <div class="h2">什么原因</div><p class="para">每点一次分组，系统都会把全公司的人重新加载一遍，加载完又自动点了一次，来回循环，界面就卡死了。现在只加载你点的那一组，也不会重复触发。</p>
  <div class="h2" style="margin-top:24px">修好了没有</div>
  <div class="two"><div class="shot" data-s="before" data-cap="修之前"></div><div class="shot" data-s="after" data-cap="修好后"></div></div>
  <div style="margin-top:10px">{checks}</div>
  <div class="row g10" style="margin:24px 0 8px"><span class="h2 grow" style="margin:0">改了哪里</span><span class="f12 t3">1 个文件</span></div>{diff()}
</div></div>
<div class="foot"><input class="cc-input cc-input-lg" id="back" aria-label="哪里不对" placeholder="哪里不对？写一句，AI 接着改">{b(I("undo",15) + "打回", "sec cc-btn-lg", "reject")}{b(I("check",16,2.6) + "通过", "pri cc-btn-lg", "pass")}</div></main>'''


def doing():
    steps = "".join(f'<div class="stx" data-n="{i}"><span class="bb">{I("check",13,3)}</span><div><div class="f15 w6">{n}</div><div class="f13 t3">{d}</div></div></div>'
                    for i, (n, d) in enumerate([("找到代码在哪", "考勤、审批等仓库里自己找"), ("找到原因", "先把问题重现一遍"), ("改代码", "在单独的分支上改，不影响别人"), ("自己测", "打开浏览器照着点一遍"), ("发到测试环境", "你通过以后才会发")]))
    return f'''<main class="glass pn view hide" data-view="doing">
<header class="row g12" style="padding:16px 24px;border-bottom:1px solid var(--hair)"><button class="cc-icon-btn" data-act="home" aria-label="返回">{I("chevl",20,2.2)}</button>
  <div class="grow"><h1 class="ell" id="dt" style="font-size:19px;font-weight:700"></h1><div class="f12 t3 ell" id="ds" style="margin-top:2px"></div></div><span class="cc-tag cc-tag-t">进行中</span></header>
<div class="scr"><div class="mid" style="padding:32px 0">{steps}</div></div>
<div class="foot"><input class="cc-input cc-input-lg" id="more" aria-label="补充一句" placeholder="想补充什么？直接说，AI 马上看到">{b("停下", "red cc-btn-lg", "stop")}{b("告诉 AI", "pri cc-btn-lg", "tell")}</div></main>'''


def manage():
    def sec(t, rows):
        return f'<div class="gh" style="padding:22px 4px 2px">{t}</div><div class="mg">' + "".join(
            f'<div class="mi" data-act="soon" style="cursor:pointer"><span class="ib">{I(i,17)}</span><div class="grow"><div class="f14 w6">{n}</div><div class="f12 t3">{d}</div></div>{I("chevr",15,style="color:var(--text-3)")}</div>' for i, n, d in rows) + "</div>"
    return f'''<main class="glass pn view hide" data-view="manage"><div class="scr"><div class="mid" style="padding:40px 0;width:min(900px,100% - 64px)"><h1 class="hi">管理</h1>
  {sec("我的", [("user","账号","资料、密码、登录的设备"),("bell","通知","什么事提醒你"),("book","AI 记住的","23 件事，能改能删"),("clock","定时","每天早报、每周回顾")])}
  {sec("团队", [("users","成员","邀请同事，设置权限"),("folder","代码和环境","仓库、测试环境、登录账号"),("link","连接器","Jira、Tita、GitLab"),("inbox","自动收单","哪些单会自动进来"),("branch","修复流程","每一步做什么、谁来审核"),("rocket","发布记录","每次发布的结果")])}
  {sec("高级", [("spark","AI 设置","模型、说明、能做的事"),("server","执行器","AI 干活用的电脑"),("layers","技能","教 AI 一套做法"),("pkg","插件市场","装更多功能"),("history","操作记录","谁在什么时候改了什么")])}
</div></div></main>'''


JS = """
(function(){
var $=function(s){return document.querySelector(s)},root=$('.root'),timer;
function view(v){document.querySelectorAll('[data-view]').forEach(function(e){e.classList.toggle('hide',e.dataset.view!==v)});
  document.querySelectorAll('.dki').forEach(function(e){e.classList.toggle('on',e.dataset.act===(v==='manage'?'manage':'home'))})}
function count(){['wait','run'].forEach(function(g){var n=document.querySelectorAll('#g-'+g+' .it:not(.hide)').length;$('#n-'+g).textContent=n;$('#g-'+g).classList.toggle('hide',!n)});
  var n=document.querySelectorAll('#g-wait .it:not(.hide)').length,d=$('.dki b');d.textContent=n;d.classList.toggle('hide',!n)}
function toast(t){$('#toast').textContent=t;$('.toastw').classList.remove('hide');clearTimeout(timer);timer=setTimeout(function(){$('.toastw').classList.add('hide')},2600)}
function move(a,c){$('#it-'+a).classList.add('hide');$('#it-'+c).classList.remove('hide');count()}
function sub(id,t){$('#it-'+id+' .sb').textContent=t}
function dialog(on){$('#dlg').classList.toggle('hide',!on)}
var cur;
function doing(row){cur=row;$('#dt').textContent=row.querySelector('.nm').textContent;$('#ds').textContent=row.querySelector('.sb').textContent;
  document.querySelectorAll('.stx').forEach(function(e){var n=+e.dataset.n,s=+row.dataset.step;e.classList.toggle('ok',n<s);e.classList.toggle('now',n===s)});view('doing')}
var acts={soon:function(){toast('这一页还没画，先看首页')},
 stop:function(){cur.classList.add('hide');count();view('home');toast('已停下')},
 tell:function(){var i=$('#more');if(!i.value.trim()){i.focus();return}i.value='';toast('告诉 AI 了')},home:function(){view('home')},manage:function(){view('manage')},open:function(){view('detail')},
 yes:function(){sub('asked','带上附件 · 正在改代码');move('ask','asked')},no:function(){sub('asked','不带附件 · 正在改代码');move('ask','asked')},
 ship:function(){dialog(true)},cancel:function(){dialog(false)},
 doship:function(){dialog(false);move('ship','d0');toast('已发布，所有人都能用了')},
 pass:function(){sub('passed','你通过了 · 正在发到测试环境');move('review','passed');view('home');toast('已通过，发到测试环境后请王芳复测')},
 reject:function(){var i=$('#back'),v=i.value.trim();if(!v){i.focus();toast('先写一句哪里不对');return}$('#it-passed').dataset.step=2;$('#it-passed .pgb i').style.width='45%';sub('passed','按你说的接着改：'+v);move('review','passed');i.value='';view('home')}};
document.addEventListener('click',function(e){var a=e.target.closest('[data-act]');if(a){acts[a.dataset.act]();return}
  var o=e.target.closest('[data-open]');if(o){o.dataset.open==='review'?view('detail'):doing(o)}});
$('#say').addEventListener('submit',function(e){e.preventDefault();var i=$('#q'),v=i.value.trim();if(!v)return;$('#it-new .nm').textContent=v;$('#it-new').classList.remove('hide');i.value='';count()});
count();var v0=new URLSearchParams(location.search).get('view');if(v0==='doing')doing($('#it-r1'));else view(new URLSearchParams(location.search).get('view')||'home');
})();
"""


def main():
    dk = lambda act, k, badge="": f'<button class="dki" data-act="{act}" aria-label="{"首页" if act == "home" else "管理"}"><span class="ap ap-{k}">{DOCK_ICONS[k]}</span>{badge}</button>'
    OUT.write_text(f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>云匠 · 新首页预览</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css"><style>{CSS}</style>
<script>if(new URLSearchParams(location.search).get('mode')==='dark')document.documentElement.classList.add('dark')</script>
</head><body><div class="root">
<div class="tbar"><div class="br">{LOGO}<span class="tt"><b>云匠</b><em>CloudCraft</em></span></div><span class="grow"></span>
  <button class="cc-icon-btn" aria-label="搜索">{I("search",18)}</button><span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span></div>
<div class="panels">{home()}{detail()}{doing()}{manage()}</div>
<nav class="dockv glass" aria-label="主菜单">{dk("home", "ai", "<b></b>")}<span class="grow"></span>{dk("manage", "set")}</nav>
<div class="toastw hide"><span class="cc-toast" id="toast" role="status"></span></div>
<div id="dlg" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="确认发布"><div style="padding:24px"><div class="f18 w7">发布「考勤部门筛选失效」？</div>
  <p class="para t2" style="margin-top:8px">发布后所有人都会用到这次改动。赵磊今天 14:10 复测通过。</p><div class="row g10" style="justify-content:flex-end;margin-top:20px">{b("取消", "sec", "cancel")}{b("发布", "pri", "doship")}</div></div></div></div>
</div><script src="../v3/shots.js"></script><script src="icons.js"></script><script>{JS}</script></body></html>''', encoding="utf8")
    print(OUT)


if __name__ == "__main__":
    main()
