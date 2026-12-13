import sys
out=sys.argv[1]
W='width="24" height="24" viewBox="0 0 24 24"'
ai=f'<svg {W} fill="#fff"><path d="M10 3l1.9 5.6 5.6 1.9-5.6 1.9L10 18l-1.9-5.6L2.5 10.5l5.6-1.9z"/><path d="M18 13.5l.9 2.6 2.6.9-2.6.9-.9 2.6-.9-2.6-2.6-.9 2.6-.9z" opacity=".8"/></svg>'
def chat(i): return f'<svg width="28" height="28" viewBox="0 0 24 24"><defs><linearGradient id="cb{i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6CC4FF"/><stop offset="1" stop-color="#1673FF"/></linearGradient></defs><path d="M15 9.6c3.4 0 6.1 2.2 6.1 4.9 0 1.4-.7 2.6-1.8 3.5l.5 2.5-2.9-1.4c-.6.2-1.2.3-1.9.3-3.4 0-6.1-2.2-6.1-4.9s2.7-4.9 6.1-4.9z" fill="#B9DBFF"/><path d="M9.6 3.2c-4 0-7.2 2.6-7.2 5.8 0 1.7.9 3.2 2.3 4.2l-.6 3 3.5-1.7c.6.2 1.3.2 2 .2 4 0 7.2-2.6 7.2-5.8S13.6 3.2 9.6 3.2z" fill="url(#cb{i})"/><circle cx="6.8" cy="9" r="1" fill="#fff"/><circle cx="9.6" cy="9" r="1" fill="#fff"/><circle cx="12.4" cy="9" r="1" fill="#fff"/></svg>'
pub=f'<svg {W}><path d="M12 2.6l8.4 4.7L12 12 3.6 7.3z" fill="#FFE2A8"/><path d="M3.6 7.3L12 12v9.4l-8.4-4.7z" fill="#fff" opacity=".95"/><path d="M20.4 7.3L12 12v9.4l8.4-4.7z" fill="#fff" opacity=".7"/><path d="M7.8 4.9l8.4 4.7v3.2" stroke="#FF8A00" stroke-width="1.6" fill="none" stroke-linecap="round" opacity=".7"/></svg>'
rb=f'<svg {W} fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.8 4.8v4.4h4.4"/><path d="M4.2 9.2A8.3 8.3 0 1 1 3.9 13.6"/><path d="M12 8v4.2l2.7 1.7"/></svg>'
sk=f'<svg {W}><path d="M12 13.2l8.6-4.4L12 4.4 3.4 8.8z" fill="#fff"/><path d="M3.4 12.6L12 17l8.6-4.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/><path d="M3.4 16.2L12 20.6l8.6-4.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity=".5"/></svg>'

def tabbar(sel,i):
    items=[('ai',ai,''),('chat',chat(i),'<b>4</b>'),('pub',pub,'<b>1</b>'),('rb',rb,''),('sk',sk,'')]
    h=''.join(f'<span class="tb{" on" if k==sel else ""}"><span class="ap ap-{k}">{svg}</span>{bd}</span>' for k,svg,bd in items)
    return f'<div class="tabbar glass">{h}</div>'

status='''<div class="sbar"><span>9:41</span><span class="sbi"><svg width="18" height="12" viewBox="0 0 18 12" fill="currentColor"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg><svg width="16" height="12" viewBox="0 0 16 12" fill="currentColor"><path d="M8 2.2c2.4 0 4.6.9 6.2 2.5l1.2-1.2A10.4 10.4 0 0 0 8 .5 10.4 10.4 0 0 0 .6 3.5l1.2 1.2A8.7 8.7 0 0 1 8 2.2zm0 3.4c1.5 0 2.8.6 3.8 1.5L13 5.9a7 7 0 0 0-10 0l1.2 1.2c1-.9 2.3-1.5 3.8-1.5zM8 9l2-2a2.9 2.9 0 0 0-4 0z"/></svg><svg width="26" height="12" viewBox="0 0 26 12"><rect x=".5" y=".5" width="22" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="17" height="8" rx="2" fill="currentColor"/><rect x="23.5" y="4" width="1.5" height="4" rx=".75" fill="currentColor" opacity=".4"/></svg></span></div>'''

def av(nm,gr,st,size=40):
    return f'<span class="av2" style="width:{size}px;height:{size}px;background:linear-gradient(150deg,{gr})">{nm}<i style="background:var(--{st})"></i></span>'
def row(nm,gr,st,title,src,sub,right='',subc='',prog=None,on=False):
    pg=f'<span class="pg"><i style="width:{prog}%;background:var(--teal)"></i></span>' if prog else ''
    return f'''<div class="lr{' on' if on else ''}">{av(nm,gr,st)}<div class="grow mn"><div class="row g6"><span class="lt ell grow">{title}</span>{right}</div><div class="row g6" style="margin-top:3px"><span class="sc sc-{src}">{'Tita' if src=='t' else 'Jira'}</span><span class="ls ell" {subc}>{sub}</span></div>{pg}</div></div>'''

# ---------- Phone 1 列表 ----------
p1=f'''<div class="phone"><div class="scr">{status}
<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="nb2 glass" style="margin-right:8px"><i data-i="bell" data-s="17"></i><span style="position:absolute;top:7px;right:7px;width:7px;height:7px;border-radius:50%;background:var(--red);box-shadow:0 0 0 1.5px var(--glass-2)"></span></span><span class="me">林</span></div>
  <div class="row g8" style="margin-top:12px">
    <span class="chip glass"><span class="dt" style="background:var(--green)"></span>3 个 Bot 在线</span>
    <span class="chip glass" style="color:var(--ink-orange)"><span class="dt" style="background:var(--orange)"></span>Tita 采集重试中</span>
  </div>
  <div class="search"><i data-i="search" data-s="16"></i><span class="grow">搜索工单、MR、发布</span><i data-i="filter" data-s="16"></i></div>
  <div class="stats">
    <div class="stat glass on"><b>2</b><span>等你决定</span></div>
    <div class="stat glass"><b style="color:var(--ink-orange)">1</b><span>Bot 在问你</span></div>
    <div class="stat glass"><b style="color:var(--ink-teal)">2</b><span>修复中</span></div>
  </div>
  <div class="gh">等你决定<span>2</span><em>全部 8 ›</em></div>
  <div class="grp glass">
    {row('王芳','#7FB2FF,#4C7DF0','blue','点击分组后界面卡住','t','第 2 轮交付 · 验证 3/4','<span class="tm">8 分钟</span>',on=True)}
    {row('陈晨','#FFC38A,#F08A5D','orange','进度条切换周期不刷新','j','验证受阻：账号进不去页面','<span class="ud"></span>')}
  </div>
  <div class="gh">Bot 在问你<span>1</span></div>
  <div class="grp glass">
    {row('李娜','#F5A3C7,#D96BA0','orange','考勤部门筛选失效','t','复现用哪个角色？','<span class="ud" style="background:var(--orange)"></span>','style="color:var(--ink-orange)"')}
  </div>
  <div class="gh">Bot 修复中<span>2</span></div>
  <div class="grp glass">
    {row('赵磊','#8FD8C9,#3FAE9A','teal','考勤导出部门名乱码','t','浏览器验证中 · 84%',prog=84)}
    {row('周婷','#C3A8FF,#8E6BEA','teal','看板拖拽后回弹','j','复现中 · 还有 1 张',prog=30)}
  </div>
</div>
{tabbar('chat',1)}<div class="home"></div></div></div>'''

# ---------- Phone 2 详情 ----------
p2=f'''<div class="phone"><div class="scr">{status}
<div class="nav"><span class="bk"><i data-i="chevr" data-s="20" style="transform:rotate(180deg)"></i>工单</span><span class="grow" style="text-align:center;font-weight:600;font-size:15px">TK-20871</span><span class="nb2 glass"><i data-i="more" data-s="18"></i></span></div>
<div class="pad" style="padding-top:4px">
  <div class="row g12" style="align-items:flex-start">
    <span class="appic ic-tita" style="width:44px;height:44px;border-radius:12px;font-size:11px;font-weight:800">TITA</span>
    <div class="grow"><div style="font-size:18px;font-weight:700;line-height:1.3">发起审批时点击分组，界面卡住</div>
    <div class="row g6" style="margin-top:6px;flex-wrap:wrap"><span class="tg" style="color:var(--ink-red);background:color-mix(in srgb,var(--red) 12%,transparent)">P1</span><span class="tg" style="color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 12%,transparent)">待我审核 · 第 2 轮</span><span class="f12 t3">Bot-01</span></div></div>
  </div>
  <div class="cc-m-seg" style="margin-top:14px"><span class="on" style="padding:0 4px">对话</span><span style="padding:0 4px">改动 3</span><span style="padding:0 4px">证据 4</span><span style="padding:0 4px">日志</span><span style="padding:0 4px">发布</span></div>
  <div class="dv"><span>第 1 轮 · 昨天 22:40 · 你打回了</span></div>
  <div class="row" style="justify-content:flex-end"><span class="ubub">第二个分组还是会卡，再看看。</span></div>
  <div class="dv"><span>第 2 轮 · 今天 14:10</span></div>
  <div class="steps glass"><span class="botav" style="width:26px;height:26px;border-radius:8px"><i data-i="bot" data-s="14"></i></span><span class="sp2"><b class="ok">✓</b>复现</span><span class="sp2"><b class="ok">✓</b>定位</span><span class="sp2"><b class="ok">✓</b>改代码</span><span class="sp2"><b class="ok">✓</b>验证</span></div>
  <div class="dcard glass">
    <div class="row"><span class="grow" style="font-size:15px;font-weight:700">第 2 轮交付：已修复</span><span class="f11 t3">14:52</span></div>
    <div class="kv"><b>根因</b>切换分组时旧请求晚返回，覆盖新数据导致卡死。</div>
    <div class="kv"><b>回应上轮</b>加了请求取消，复测分组 2、3 <span style="color:var(--ink-green);font-weight:600">✓ 已处理</span></div>
    <div class="row g8" style="margin-top:10px">
      <div class="col g4 grow" style="min-width:0"><div class="shw"><div class="shot" data-s="before" style="width:230px;height:150px"></div></div><span class="f11 t3">修复前 · 已看</span></div>
      <div class="col g4 grow" style="min-width:0"><div class="shw" style="box-shadow:0 0 0 2px var(--green)"><div class="shot" data-s="after" style="width:230px;height:150px"></div></div><span class="f11 t3">修复后 · <span style="color:var(--ink-blue);font-weight:600">未看</span></span></div>
    </div>
    <div class="chk"><span class="ok2">✓</span>进入发起审批<span class="ok2" style="margin-left:10px">✓</span>点击分组 1、2、3</div>
    <div class="chk" style="color:var(--ink-orange)"><span class="ok2" style="background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)">!</span>管理员角色未测 · 缺账号</div>
    <div class="row g6 f12 t2" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hair)"><i data-i="git" data-s="14"></i>3 个文件 <span style="color:var(--ink-green);font-weight:600">+38</span><span style="color:var(--ink-red);font-weight:600">−12</span><span class="grow"></span><span style="color:var(--ink-blue);font-weight:600">看改动 ›</span></div>
  </div>
</div>
<div class="dock2 glass">
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px"><i data-i="undo" data-s="15"></i>打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px"><i data-i="check" data-s="16" data-w="2.6"></i>审核通过</button></div>
  <div class="cmp"><span class="aitag"><span class="aid"><i data-i="spark" data-s="11"></i></span>本单 AI</span><span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd"><i data-i="arrowup" data-s="15" data-w="2.4"></i></span></div>
</div>
<div class="home"></div></div></div>'''

# ---------- Phone 3 AI 同事 · 主对话（首屏） ----------
SP='<i data-i="spark" data-s="12"></i>'
def ailine(t): return f'<div class="row g8"><span class="aid" style="width:22px;height:22px;border-radius:7px">{SP}</span><span class="f12 t3">{t}</span></div>'
def mst(n,l,c='var(--text)'): return f'<div class="col" style="flex:1;padding:8px 10px;border-radius:12px;background:var(--fill)"><b style="font-size:20px;font-weight:800;color:{c};line-height:1.15">{n}</b><span class="f11 t3">{l}</span></div>'
ok='<b class="ok">✓</b>'
run='<b class="ok" style="background:var(--btn-run-bg)"><i data-i="loader" data-s="10" data-w="2.8"></i></b>'
todo='<b class="ok" style="background:var(--fill)"></b>'
sec='style="flex:1;height:40px;justify-content:center;border-radius:12px;background:var(--fill);color:var(--text)"'
p3=f'''<div class="phone"><div class="scr">{status}
<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass"><i data-i="msg" data-s="17"></i></span></div>
  <div class="row g8" style="margin-top:10px"><span class="chip glass" style="color:var(--ink-blue)"><span class="dt" style="background:var(--blue)"></span>等你决定 3</span><span class="chip glass" style="color:var(--ink-teal)"><span class="dt" style="background:var(--teal)"></span>进行中 1</span><span class="chip glass" style="color:var(--ink-orange)"><span class="dt" style="background:var(--orange)"></span>可能卡住 1</span></div>
</div>
<div class="pad" style="position:absolute;left:0;right:0;top:156px;bottom:166px;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 12px,#000 22px);mask-image:linear-gradient(180deg,transparent 12px,#000 22px)">
  <div class="dv" style="margin:0"><span>今天 09:00 · 早报</span></div>
  {ailine("AI 同事 · 早上好，昨天下班到现在：")}
  <div class="dcard" style="margin:0;padding:8px"><div class="row g6">{mst("5","新进 · 已分诊 4")}{mst("2","等你审核","var(--ink-blue)")}{mst("1","昨晚修好","var(--ink-green)")}</div></div>
  <div class="row" style="justify-content:flex-end"><span class="ubub">TK-20855 用普通员工再测一次</span></div>
  <div class="dcard" style="margin:0;padding:12px 14px">
    <div class="row g6"><span class="sc sc-j">Jira</span><span class="grow ell" style="font-size:14.5px;font-weight:700">复测 TK-20855 · 独立电脑</span><span class="tg tg-t">进行中</span></div>
    <div class="row g8" style="margin-top:9px;font-size:12px;color:var(--text-2)"><span class="sp2">{ok}开电脑</span><span class="sp2">{ok}登录</span><span class="sp2" style="color:var(--ink-teal);font-weight:600">{run}复测</span><span class="sp2 t3">{todo}判定</span></div>
    <div class="f12 t3" style="margin-top:9px"><span class="t2" style="font-weight:600">负责人 林某</span> · AI 同事代办</div>
    <div class="row g8" style="margin-top:8px"><span class="f12 t3 grow">最后活动 14:31</span><span class="chip" style="background:var(--fill)"><i data-i="eye" data-s="13"></i>看画面</span><span class="chip" style="background:var(--fill)">插话</span><span class="chip" style="background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red)">停止</span></div>
  </div>
  <div class="row" style="justify-content:flex-end"><span class="ubub">把 TK-20790 打回，撤回没复测</span></div>
  <div class="dcard" style="margin:0;padding:12px 14px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--blue) 35%,transparent)">
    <div class="row g6"><span class="grow" style="font-size:14.5px;font-weight:700">要打回 TK-20790 吗？</span><span class="f11 t3">15 分钟内有效</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.5">意见：<b style="color:var(--text)">撤回场景没复测，请补一次检查</b></div>
    <div class="row g6 f12" style="margin-top:6px;color:var(--ink-purple)">{SP}AI 说明：意见照你说的写</div>
    <div class="row g8" style="margin-top:10px"><button class="abtn" {sec}>取消</button><button class="abtn a-pri" style="flex:1.4;height:40px;justify-content:center;border-radius:12px">确认打回</button></div>
  </div>
</div>
<div class="aicmp glass"><span class="grow t3">跟 AI 同事说：查单、改代码…</span><i data-i="paperclip" data-s="17" style="color:var(--text-3)"></i><span class="snd ai"><i data-i="arrowup" data-s="15" data-w="2.4"></i></span></div>
{tabbar('ai',3)}<div class="home"></div></div></div>'''

html=f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 苹果毛玻璃</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="apple.css"><link rel="stylesheet" href="../v5/m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">
<div class="col3">{p3}<div class="lbl">AI 同事 · 主对话<em>首屏 · 早报、任务卡、确认卡</em></div></div>
<div class="col3">{p1}<div class="lbl">工单列表<em>Tab 第 2 个 · 按「等你做什么」分组</em></div></div>
<div class="col3">{p2}<div class="lbl">工单对话<em>看交付、审核、问本单 AI</em></div></div>
</div>
<script src="../v3/shots.js"></script><script src="../v3/icons.js"></script>
</body></html>'''
open(out,'w',encoding='utf-8').write(html)
