#!/usr/bin/env python3
"""新首页预览第二版（2027-01-01，等用户确认，还没登记进 build-all.py 和总览页）：
照 Claude Code 的项目页，左边是和 AI 的对话，右边是任务；点一个任务就在右边打开，能直接在里面回话。其余收进「管理」。
依据见 docs/10 §17.2、§17.7。外壳复用 shell_pc.py。能点；出图用 ?view=home / task / need / run / files / empty / manage。
用法：python3 scripts/gen-simple-home.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5" / "pc-simple-home.html"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, LOGO, DOCK_ICONS  # noqa: E402

CSS = """
.root{width:100%;min-width:1080px;height:100vh;min-height:720px}
button{font-family:inherit}
.hide{display:none!important}
.dki{border:0;background:none;padding:0;cursor:pointer}
.scr{flex:1;min-height:0;overflow:auto;scrollbar-width:none;mask-image:linear-gradient(transparent,#000 18px,#000 calc(100% - 26px),transparent)}
.scr::-webkit-scrollbar{display:none}
.mid{width:min(680px,100% - 56px);margin:0 auto}
.hi{font-size:26px;font-weight:700;letter-spacing:.2px}
.chat,.manage{flex:1;min-width:0;position:relative}
.side{width:392px;flex:none;transition:width var(--dur-fast) var(--ease-std)}
.side.wide{width:min(580px,54%)}
.hd{display:flex;align-items:center;gap:10px;height:60px;padding:0 18px;flex:none;border-bottom:1px solid var(--hair)}
.pj{display:flex;align-items:center;gap:7px;height:36px;padding:0 10px;margin-left:-4px;border:0;border-radius:10px;background:none;color:var(--text);font-size:16px;font-weight:700;cursor:pointer}
.pj:hover{background:var(--hover-tint)}
#pjm{position:absolute;left:14px;top:54px;width:288px;z-index:40}
#pjm .cc-menu-item{width:100%;border:0;background:none;text-align:left;cursor:pointer}
/* 对话 */
#log{padding:26px 0 18px;display:flex;flex-direction:column;gap:20px}
.me{max-width:78%}
.ai{max-width:100%}
.say-ai{font-size:15px;line-height:1.7}
.say-ai p+p,.say-ai p+ul{margin-top:6px}
.say-ai ul,.tbody ul{margin:0;padding-left:20px;list-style:disc}
.ln0{display:flex;align-items:center;gap:8px;max-width:100%;min-height:32px;margin-top:4px;padding:0 10px 0 2px;border:0;border-radius:9px;background:none;color:var(--text-2);font-size:13px;cursor:pointer;text-align:left}
.ln0:hover{background:var(--hover-tint)}
.ln0 .el{width:12px;height:12px;margin:-8px 0 0 6px;border-left:1.5px solid var(--border-ctl);border-bottom:1.5px solid var(--border-ctl);border-bottom-left-radius:7px;flex:none}
.ln0 b{font-weight:600;color:var(--text)}
.ln0 em{font-style:normal;color:var(--text-3);flex:none}
.acts{display:flex;gap:10px;margin-top:10px}
.box{display:flex;align-items:center;gap:8px;min-height:54px;padding:0 8px 0 18px;border-radius:17px;background:var(--surface);border:1px solid var(--border-ctl);box-shadow:var(--shadow-ctl)}
.box:focus-within{border-color:var(--blue);box-shadow:var(--focus-halo)}
.box input{flex:1;min-width:0;height:44px;border:0;outline:0;background:none;font:inherit;font-size:15px;color:var(--text)}
.box input::placeholder{color:var(--text-3)}
.box .snd{border:0;cursor:pointer}
.ft{flex:none;padding:6px 0 20px}
/* 任务列表 */
.gh{display:flex;align-items:center;gap:7px;padding:18px 12px 6px;font-size:13px;font-weight:700;color:var(--text-2)}
.gh em{font-style:normal;font-weight:600;color:var(--text-3)}
.tk{display:flex;gap:12px;width:100%;padding:11px 12px;border:0;border-radius:13px;background:none;color:var(--text);text-align:left;cursor:pointer}
.tk:hover{background:var(--hover-tint)}
.tk .ic{width:18px;height:22px;display:flex;align-items:center;justify-content:center;flex:none}
.tk .nm{font-size:14.5px;font-weight:600;line-height:22px}
.tk .sb{font-size:13px;line-height:19px;color:var(--text-2);margin-top:1px}
.tk.done .nm{font-weight:500;color:var(--text-2)}
.dt{width:9px;height:9px;border-radius:50%;background:var(--blue)}
.ok{color:var(--ink-green)}
.cc-spinner{color:var(--teal)}
.none{padding:70px 30px;text-align:center;font-size:14px;line-height:1.7;color:var(--text-3)}
/* 打开的任务 */
.tbody{padding:22px 24px 26px;display:flex;flex-direction:column;gap:18px;font-size:14.5px;line-height:1.7}
.tbody .me{max-width:88%}
.st{border-radius:14px;background:var(--fill);padding:8px 14px}
.st div{display:flex;align-items:center;gap:10px;min-height:30px;font-size:13.5px;color:var(--text-3)}
.st .d{color:var(--text-2)}.st .n{color:var(--text);font-weight:600}
.st span{width:16px;display:flex;justify-content:center;flex:none}
.st .cc-spinner{width:12px;height:12px;display:block}
.st .w::before{content:"";width:7px;height:7px;border-radius:50%;border:1.5px solid var(--border-ctl)}
.h2{font-size:14.5px;font-weight:700;margin-bottom:3px}
.two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.two .shot{height:212px}
.chk{display:flex;align-items:center;gap:8px;font-size:14px;line-height:28px}
details summary{display:flex;align-items:center;gap:8px;height:36px;cursor:pointer;font-size:14px;font-weight:600;list-style:none}
details summary::-webkit-details-marker{display:none}
details[open] summary i,details[open] summary svg{transform:rotate(90deg)}
.dec{display:flex;align-items:center;gap:12px;margin-bottom:12px;font-size:13.5px;color:var(--text-2);line-height:1.5}
.tf{flex:none;padding:14px 20px 18px;border-top:1px solid var(--hair)}
.para{font-size:14px;line-height:1.7}
.fi{display:flex;align-items:center;gap:12px;padding:10px 12px;font-size:14px}
.fi .ib{width:32px;height:32px;border-radius:9px;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)}
.cardt{margin:0 12px;padding:12px 14px;border-radius:13px;background:var(--fill);font-size:14px;line-height:1.75}
.diff{font-variant-ligatures:none}
.dl.add{background:color-mix(in srgb,var(--green) 14%,transparent)}.dl.add .s{color:var(--ink-green)}
.dl.del{background:color-mix(in srgb,var(--red) 11%,transparent)}.dl.del .s{color:var(--ink-red)}
.mg{display:grid;grid-template-columns:1fr 1fr;gap:0 28px}
.mi{display:flex;align-items:center;gap:12px;padding:12px 4px;border-bottom:1px solid var(--hair)}
.mi .ib{width:34px;height:34px;border-radius:10px;background:var(--fill);display:flex;align-items:center;justify-content:center;flex:none;color:var(--text-2)}
.toastw{position:absolute;left:0;right:0;bottom:104px;display:flex;justify-content:center;z-index:70;pointer-events:none}
"""


def b(t, kind="sec", act="", extra=""):
    return f'<button class="cc-btn cc-btn-{kind}" data-act="{act}"{extra}>{t}</button>'


def box(fid, ph, label, pic=True):
    p = f'<button type="button" class="cc-icon-btn" data-act="pic" aria-label="加图片或文件">{I("paperclip",18)}</button>' if pic else ""
    return f'<form class="box" id="{fid}"><input aria-label="{label}" autocomplete="off" placeholder="{ph}">{p}<button class="snd" aria-label="发送">{I("arrowup",18,2.4)}</button></form>'


def chat():
    return f'''<main class="glass pn chat" data-page="home">
<header class="hd"><button class="pj" data-act="pj" aria-haspopup="menu"><span id="pjn"></span>{I("chevd",15,2.2,"color:var(--text-3)")}</button></header>
<div id="pjm" class="cc-menu hide" role="menu"></div>
<div class="scr" id="ls"><div class="mid" id="log"></div></div>
<div class="ft"><div class="mid">{box("say", "说一句话，或贴一张截图", "说一句话")}</div></div></main>'''


def side():
    return f'''<aside class="glass pn side" id="side" data-page="home" aria-label="任务和资料">
<div class="col grow hide" id="s-list" style="min-height:0"><header class="hd"><div class="cc-seg" role="tablist"><button role="tab" data-act="tab" data-k="tasks">任务</button><button role="tab" data-act="tab" data-k="files">资料</button></div></header>
  <div class="scr" style="padding:0 8px 16px"><div id="tasks"></div><div id="files" class="hide"></div></div></div>
<div class="col grow hide" id="s-task" style="min-height:0"><header class="hd" style="padding-left:12px"><button class="cc-icon-btn" data-act="back" aria-label="回到任务列表">{I("chevl",19,2.2)}</button><h2 class="grow ell" id="tt" style="font-size:15px;font-weight:700"></h2><span id="tg"></span></header>
  <div class="scr" id="ts"><div class="tbody" id="tb"></div></div>
  <div class="tf"><div class="dec" id="dec"></div>{box("re", "", "在这个任务里回话", False)}</div></div></aside>'''


def diff():
    L = [("", 41, "const onPick = (group) =&gt; {"), ("del", 42, "  loadAllMembers().then(() =&gt; onPick(group));"),
         ("add", 42, "  if (loading === group.id) return;"), ("add", 43, "  loadMembers(group.id);"), ("", 44, "  setActive(group);")]
    s = {"add": "+", "del": "−", "": " "}
    rows = "".join(f'<div class="dl {c}"><span class="n">{n}</span><span class="s">{s[c]}</span><span>{t}</span></div>' for c, n, t in L)
    return f'<div class="diff"><div class="fh"><span class="grow">GroupPicker.tsx</span><span style="color:var(--ink-green)">+2</span><span style="color:var(--ink-red)">−1</span></div>{rows}</div>'


def manage():
    def sec(t, rows):
        return f'<div class="gh" style="padding:22px 4px 2px">{t}</div><div class="mg">' + "".join(
            f'<div class="mi" data-act="soon" style="cursor:pointer"><span class="ib">{I(i,17)}</span><div class="grow"><div class="f14 w6">{n}</div><div class="f12 t3">{d}</div></div>{I("chevr",15,style="color:var(--text-3)")}</div>' for i, n, d in rows) + "</div>"
    return f'''<main class="glass pn manage hide" data-page="manage"><div class="scr"><div class="mid" style="padding:40px 0;width:min(900px,100% - 64px)"><h1 class="hi">管理</h1>
  {sec("我的", [("user","账号","资料、密码、登录的设备"),("bell","通知","什么事提醒你"),("book","AI 记住的","23 件事，能改能删"),("clock","定时","每天早报、每周回顾")])}
  {sec("团队", [("users","成员","邀请同事，设置权限"),("folder","代码和环境","仓库、测试环境、登录账号"),("link","连接器","Jira、Tita、GitLab"),("inbox","自动收单","哪些单会自动进来"),("branch","修复流程","每一步做什么、谁来审核"),("rocket","发布记录","每次发布的结果")])}
  {sec("高级", [("spark","AI 设置","模型、说明、能做的事"),("server","执行器","AI 干活用的电脑"),("layers","技能","教 AI 一套做法"),("pkg","插件市场","装更多功能"),("history","操作记录","谁在什么时候改了什么")])}
</div></div></main>'''



# 页面脚本里要用的图标和证据，先放在隐藏的模板里
TPL = {"check": I("check", 14, 2.8), "chevr": I("chevr", 14, 2.2), "plus": I("plus", 15, 2.2), "folder": I("folder", 16), "file": I("file", 16), "link": I("link", 16),
       "shots": '<div class="two"><div class="shot" data-s="before" data-cap="修之前"></div><div class="shot" data-s="after" data-cap="修好后"></div></div>', "diff": diff()}

JS = r"""
(function(){
var $=function(s){return document.querySelector(s)},T=function(k){return $('#tpl-'+k).innerHTML},timer;
var esc=function(t){return t.replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})};
var ck=function(a){return a.map(function(t){return'<div class="chk"><span class="ok">'+T('check')+'</span>'+t+'</div>'}).join('')};
var sec=function(t,h){return'<div><div class="h2">'+t+'</div>'+h+'</div>'};
var li=function(a){return'<ul>'+a.map(function(x){return'<li>'+x+'</li>'}).join('')+'</ul>'};
var more=function(t,h){return'<details><summary>'+T('chevr')+t+'</summary>'+h+'</details>'};
var tasks={
 bug:{t:'发起审批时点击分组，界面卡住',st:'wait',s:'修好了，等你看一眼',ask:'pass',say:'审批里点分组就卡死，帮我修一下',first:'我先照着点一遍，把卡住重现出来。',at:4,steps:['重现问题','找到原因','改代码','在浏览器里自己测'],
  out:function(){return'<p>修好了，你看一眼。</p>'+T('shots')+sec('什么原因','<p>每点一次分组，都会把全公司的人重新加载一遍，加载完又自动点一次，来回循环就卡死了。现在只加载你点的那一组。</p>')+'<div>'+ck(['点任意分组，人员 1 秒内出来','连续快点不同分组，不再卡住','原来的 214 个测试都通过'])+'</div>'+more('改了 1 个文件',T('diff'))}},
 need:{t:'审批单加导出',st:'wait',s:'做好了，有 2 处是 AI 定的',ask:'pass',say:'审批单能导出吗，加一个',first:'我先看看审批单列表和现有的导出怎么写的。',at:4,steps:['看现有的导出怎么做','加导出按钮','生成文件','在浏览器里自己测'],
  out:function(){return'<p>做好了。审批单列表右上角多了「导出」，按你当前筛选的结果导。</p>'+sec('我替你定的',li(['导出成 Excel，和考勤导出一样','不带附件，只写附件名']))+sec('没做的',li(['手机上还不能导出','超过 1 万条没试过']))+'<div>'+ck(['导出 320 条，和页面上一致','没有权限的人看不到按钮','原来的 214 个测试都通过'])+'</div>'+more('改了 4 个文件','<p class="t2">列表页、导出接口、权限、测试各 1 个</p>')}},
 ship:{t:'考勤部门筛选失效',st:'wait',s:'赵磊复测通过，可以发布了',ask:'ship',say:'部门选了研发，列表里还有别的部门的人',who:'赵磊 在 Jira 里提的',first:'我先看筛选条件传到哪一步丢了。',at:6,steps:['重现问题','找到原因','改代码','在浏览器里自己测','你通过，发到测试环境','赵磊复测通过'],
  out:function(){return'<p>赵磊今天 14:10 在测试环境复测通过，可以发布给所有人了。</p>'+sec('什么原因','<p>切换部门时，旧的筛选条件没有清掉。</p>')}},
 r1:{t:'进度条切换周期不刷新',st:'run',say:'进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下',first:'我负责进度条这一件，先重现一遍。',at:3,steps:['重现问题','找到原因','改代码','在浏览器里自己测']},
 r2:{t:'看板拖拽后弹回去',st:'run',say:'进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下',first:'我负责看板拖拽这一件，先重现一遍。',at:1,steps:['重现问题','找到原因','改代码','在浏览器里自己测']},
 d1:{t:'补卡提交后一直转圈',st:'done',s:'今天 11:20 发布',say:'补卡点提交后一直转圈',first:'我先重现一遍。',at:4,steps:['重现问题','找到原因','改代码','发布'],out:function(){return'<p>已经发布，所有人都能用了。</p>'}},
 d2:{t:'考勤导出部门名乱码',st:'done',s:'昨天发布',say:'导出的表里部门名是乱码',first:'我先导一份看看。',at:4,steps:['重现问题','找到原因','改代码','发布'],out:function(){return'<p>已经发布，所有人都能用了。</p>'}}};
var pjs=[{n:'我的事情',d:'只有我',ids:['bug','need','ship','r1','r2','d1','d2'],log:[
  {me:'审批里点分组就卡死，帮我修一下'},{ai:'<p>我来修，先把卡住重现一遍。</p>',k:['bug']},
  {ai:'<p>修好了，等你看一眼。原因是每点一次分组，都会把全公司的人重新加载一遍；现在只加载你点的那一组。我在浏览器里测过，原来的测试也都通过。</p>',see:'bug'},
  {me:'审批单能导出吗，加一个'},{ai:'<p>我来加上。</p>',k:['need']},
  {ai:'<p>导出做好了，等你看一眼。你没说的两处，我先这么定：</p><ul><li>导出成 Excel</li><li>不带附件，只写附件名</li></ul><p>手机上还不能导出，这次没做。</p>',see:'need'},
  {me:'进度条切换周期后不刷新，看板拖拽还会弹回去，都修一下'},{ai:'<p>这是两件事，我分开同时修。</p>',k:['r1','r2']}]},
 {n:'审批改版',d:'只有我',ids:[],log:[]},{n:'考勤上线',d:'和赵磊、周宁一起',ids:[],log:[]}],cur=0,open=null,tab='tasks',seq=0;
var P=function(){return pjs[cur]};
function step(x){return x.at>=x.steps.length?x.steps.length+' 步都做完了':'第 '+(x.at+1)+' 步，共 '+x.steps.length+' 步：'+x.steps[x.at]}
function ic(x){return x.st==='wait'?'<span class="dt"></span>':x.st==='run'?'<span class="cc-spinner cc-spinner-sm"></span>':x.st==='stop'?'<span class="dt" style="background:var(--text-3)"></span>':'<span class="ok">'+T('check')+'</span>'}
function draw(){
  $('#pjn').textContent=P().n;
  $('#log').innerHTML=P().log.length?P().log.map(function(m){
    if(m.me)return'<div class="me">'+esc(m.me)+'</div>';
    return'<div class="say-ai">'+m.ai+(m.k||[]).map(function(k){return'<button class="ln0" data-task="'+k+'"><span class="el"></span><b class="ell">'+esc(tasks[k].t)+'</b><em>'+step(tasks[k])+'</em></button>'}).join('')+
      (m.see&&tasks[m.see].st==='wait'?'<div class="acts"><button class="cc-btn cc-btn-sec" data-task="'+m.see+'">看结果</button></div>':'')+'</div>'}).join('')
   :'<div style="padding-top:150px"><h1 class="hi">有什么要做的？</h1><p class="para t2" style="margin:8px 0 18px">Bug、需求、想问的，直接说就行。</p><div class="row g10"><button class="cc-btn cc-btn-sec" data-act="plan">先帮我列个计划</button><button class="cc-btn cc-btn-sec" data-act="soon">连上 Jira、GitLab</button></div></div>';
  var g=[['wait','等你处理'],['run','进行中'],['stop','停下的'],['done','已完成']].map(function(a){var ids=P().ids.filter(function(k){return tasks[k].st===a[0]});
    return ids.length?'<div class="gh">'+a[1]+'<em>'+ids.length+'</em></div>'+ids.map(function(k){var x=tasks[k];return'<button class="tk '+x.st+'" data-task="'+k+'"><span class="ic">'+ic(x)+'</span><span class="grow"><span class="nm ell" style="display:block">'+esc(x.t)+'</span><span class="sb ell" style="display:block">'+esc(x.st==='run'?step(x):x.s)+'</span></span></button>'}).join(''):''}).join('');
  $('#tasks').innerHTML=g||'<div class="none">还没有任务<br>在左边说一句，AI 就开始做</div>';
  var n=pjs[0].ids.filter(function(k){return tasks[k].st==='wait'}).length,d=$('.dki b');d.textContent=n;d.classList.toggle('hide',!n);
  var x=open&&tasks[open];$('#side').classList.toggle('wide',!!x);$('#s-list').classList.toggle('hide',!!x);$('#s-task').classList.toggle('hide',!x);
  ['tasks','files'].forEach(function(k){$('#'+k).classList.toggle('hide',tab!==k);$('[data-k='+k+']').setAttribute('aria-selected',tab===k)});
  if(!x)return;
  $('#tt').textContent=x.t;$('#tg').innerHTML={wait:'<span class="cc-tag cc-tag-b">等你处理</span>',run:'<span class="cc-tag cc-tag-t">进行中</span>',stop:'<span class="cc-tag cc-tag-n">停下了</span>',done:'<span class="cc-tag cc-tag-g">已完成</span>'}[x.st];
  $('#tb').innerHTML='<div class="me">'+esc(x.say)+'</div>'+(x.who?'<div class="f12 t3" style="align-self:flex-end;margin-top:-12px">'+x.who+'</div>':'')+'<p>'+x.first+'</p>'+(x.at>=x.steps.length?'<details><summary class="t2">'+T('chevr')+step(x)+'</summary>':'')+'<div class="st">'+x.steps.map(function(s,i){var c=i<x.at?'d':i===x.at&&x.st==='run'?'n':'';return'<div class="'+c+'"><span class="'+(c==='d'?'ok':c?'':'w')+'">'+(c==='d'?T('check'):c?'<span class="cc-spinner cc-spinner-sm"></span>':'')+'</span>'+s+'</div>'}).join('')+'</div>'+(x.at>=x.steps.length?'</details>':'')+
    (x.out&&!x.hideout?x.out():'')+(x.talk||[]).map(function(m){return m.me?'<div class="me">'+esc(m.me)+'</div>':'<p>'+m.ai+'</p>'}).join('');
  $('#dec').innerHTML=x.st==='wait'?(x.ask==='ship'?'<span class="grow">发布后所有人都会用到</span><button class="cc-btn cc-btn-pri" data-act="ship">发布</button>':'<span class="grow">没问题就点通过，会先发到测试环境</span><button class="cc-btn cc-btn-pri" data-act="pass">'+T('check')+'通过</button>'):
    x.st==='run'?'<span class="grow">做完会自动告诉你</span><button class="cc-btn cc-btn-sec" data-act="stop">停下</button>':'';
  $('#dec').classList.toggle('hide',x.st==='done'||x.st==='stop');
  $('#re input').placeholder=x.st==='wait'?'哪里不对？写一句，AI 接着改':x.st==='run'?'想补充什么？直接说':'还有问题？接着说';
}
function end(){var e=$('#ls');e.scrollTop=e.scrollHeight}
function toast(t){$('#toast').textContent=t;$('.toastw').classList.remove('hide');clearTimeout(timer);timer=setTimeout(function(){$('.toastw').classList.add('hide')},2400)}
function page(v){document.querySelectorAll('[data-page]').forEach(function(e){e.classList.toggle('hide',e.dataset.page!==v)});document.querySelectorAll('.dki').forEach(function(e){e.classList.toggle('on',e.dataset.act===v)})}
function look(k){open=k;draw();$('#ts').scrollTop=0}
// 演示：一步步往前走，走完自动回到左边的对话
function go(k,p,done){var x=tasks[k],run=x.run=(x.run||0)+1;x.st='run';(function tick(){setTimeout(function(){if(x.st!=='run'||x.run!==run)return;x.at++;if(x.at>=x.steps.length)done(x,p);else tick();draw();if(p===P())end()},1500)})()}
function ready(txt){return function(x,p){x.st='wait';x.ask='pass';x.s='做好了，等你看一眼';x.hideout=false;p.log.push({ai:txt(x),see:x.id})}}
function start(v){var k='n'+(++seq),p=P();tasks[k]={id:k,t:v.length>22?v.slice(0,22)+'…':v,say:v,first:'我先看看现在是怎么做的。',st:'run',at:0,steps:['看现有代码','动手改','在浏览器里自己测'],hideout:true,out:function(){return'<p>做好了，你看一眼。</p><p class="t3">这是预览，没有真的改代码。</p>'}};
  p.ids.unshift(k);p.log.push({me:v},{ai:'<p>我来做，做完告诉你。</p>',k:[k]});draw();end();go(k,p,ready(function(x){return'<p>「'+esc(x.t)+'」做好了，等你看一眼。</p>'}))}
var acts={home:function(){page('home')},manage:function(){page('manage')},soon:function(){toast('这一页还没画')},pic:function(){toast('预览里先不能传')},
 pj:function(){var m=$('#pjm');m.innerHTML=pjs.map(function(p,i){return'<button class="cc-menu-item'+(i===cur?' is-selected':'')+'" role="menuitem" data-pj="'+i+'"><span class="cc-mi-main"><b>'+p.n+'</b><em>'+p.d+'</em></span></button>'}).join('')+'<div class="cc-menu-divider"></div><button class="cc-menu-item" role="menuitem" data-act="soon">'+T('plus')+'<span class="cc-mi-main"><b>新建项目</b></span></button>';m.classList.toggle('hide')},
 tab:function(a){tab=a.dataset.k;draw()},back:function(){open=null;draw()},plan:function(){start('先帮我列个计划')},
 pass:function(){var x=tasks[open],p=P(),k=open;x.id=k;x.steps=x.steps.concat(['发到测试环境']);open=null;p.log.push({ai:'<p>好，「'+esc(x.t)+'」正在发到测试环境，发好了告诉你。</p>',k:[k]});go(k,p,function(x){x.st='wait';x.ask='ship';x.s='测试环境好了，可以发布了';p.log.push({ai:'<p>「'+esc(x.t)+'」已经在测试环境了。你试一下，没问题就可以发布。</p>',see:k})});draw();end()},
 stop:function(){var x=tasks[open];x.st='stop';x.s='你让它停下的';draw()},
 ship:function(){$('#dn').textContent=tasks[open].t;$('#dlg').classList.remove('hide')},cancel:function(){$('#dlg').classList.add('hide')},
 doship:function(){var x=tasks[open];$('#dlg').classList.add('hide');x.st='done';x.s='刚刚发布';x.out=function(){return'<p>已经发布，所有人都能用了。</p>'};open=null;draw();toast('已发布，所有人都能用了')}};
document.addEventListener('click',function(e){var a=e.target.closest('[data-act],[data-task],[data-pj]');
  if(!e.target.closest('.pj'))$('#pjm').classList.add('hide');
  if(!a)return;if(a.dataset.task)return look(a.dataset.task);if(a.dataset.pj){cur=+a.dataset.pj;open=null;draw();end();return}acts[a.dataset.act](a)});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;if(!$('#dlg').classList.contains('hide'))acts.cancel();else if(!$('#pjm').classList.contains('hide'))$('#pjm').classList.add('hide');else if(open)acts.back()});
$('#say').addEventListener('submit',function(e){e.preventDefault();var i=$('#say input'),v=i.value.trim();if(!v)return;i.value='';start(v)});
$('#re').addEventListener('submit',function(e){e.preventDefault();var i=$('#re input'),v=i.value.trim(),x=tasks[open],k=open,p=P();if(!v)return;i.value='';x.id=k;
  x.talk=(x.talk||[]).concat([{me:v},{ai:x.st==='run'?'好，我一起改。':'好，我接着改，改完告诉你。'}]);
  if(x.st!=='run'){x.steps=x.steps.concat(['按你说的接着改','再测一遍']);go(k,p,ready(function(x){return'<p>「'+esc(x.t)+'」按你说的改好了，再看一眼。</p>'}))}
  draw();var s=$('#ts');s.scrollTop=s.scrollHeight});
var fi=function(i,n,d){return'<div class="fi"><span class="ib">'+T(i)+'</span><div class="grow"><div class="w6 ell">'+n+'</div><div class="f12 t3 ell">'+d+'</div></div></div>'};
$('#files').innerHTML='<div class="gh">规矩</div><div class="cardt">改数据库以前，先给我看计划。<br>界面上的字都用中文。</div><div class="gh">AI 记住的</div><div class="cardt">审批的测试账号只能看产品部。<br>考勤导出统一用 Excel。</div><div class="gh">代码和文件</div>'+fi('folder','审批前端','代码仓库')+fi('folder','审批服务','代码仓库')+fi('file','审批改版需求.docx','昨天加的')+fi('link','审批流程说明','网页链接')+'<div style="padding:10px 12px"><button class="cc-btn cc-btn-sec" data-act="pic">'+T('plus')+'加文件或链接</button></div>';
var v0=new URLSearchParams(location.search).get('view')||'home';
if(v0==='empty')cur=1;if(v0==='files')tab='files';open={task:'bug',need:'need',run:'r1',ship:'ship'}[v0]||null;
page(v0==='manage'?'manage':'home');draw();end();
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
  <button class="cc-icon-btn" data-act="soon" aria-label="搜索">{I("search",18)}</button><span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span></div>
<div class="panels">{chat()}{side()}{manage()}</div>
<nav class="dockv glass" aria-label="主菜单">{dk("home", "ai", "<b></b>")}<span class="grow"></span>{dk("manage", "set")}</nav>
<div class="toastw hide"><span class="cc-toast" id="toast" role="status"></span></div>
<div id="dlg" class="hide"><div class="cc-scrim"></div><div class="cc-dialog cc-dialog-sm" role="dialog" aria-modal="true" aria-label="确认发布"><div style="padding:24px"><div class="f18 w7">发布「<span id="dn"></span>」？</div>
  <p class="para t2" style="margin-top:8px">发布后所有人都会用到这次改动。</p><div class="row g10" style="justify-content:flex-end;margin-top:20px">{b("取消", "sec", "cancel")}{b("发布", "pri", "doship")}</div></div></div></div>
<div hidden>{"".join(f'<div id="tpl-{k}">{v}</div>' for k, v in TPL.items())}</div>
</div><script src="../v3/shots.js"></script><script src="icons.js"></script><script>{JS}</script></body></html>''', encoding="utf8")
    print(OUT)


if __name__ == "__main__":
    main()
