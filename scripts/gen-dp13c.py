#!/usr/bin/env python3
"""DP13c 建单选复现环境、带附件（06 §17.1 第 17 条、01 §10.15）：PC 一板四格，移动端一板三屏。
PC：① 复现环境菜单打开；② 附件上传中和传失败；③ 对话开头的提单内容；④ 证据页的原单材料和右栏的复现环境。
移动端：① 新建工单带附件；② 复现环境选择面板；③ 工单对话开头的提单内容。
移动端另一板四屏：没联网时建单、等联网再创建、恢复联网、存不下。
外壳复用 shell_pc.py 的展示板和 gen-mobile-dp11.py 用的 m.css 零件。
用法：python3 scripts/gen-dp13c.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from shell_m import status  # noqa: E402
from pages_pc import CK  # noqa: E402

CSS = '''.root{height:820px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:20px 24px;position:relative}
.at{display:flex;align-items:center;gap:10px;height:44px;padding:0 10px 0 8px;border-radius:11px;background:var(--fill);min-width:0}
.at .th{width:32px;height:32px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue)}
.at .bar{height:3px;border-radius:2px;background:var(--fill-2,var(--hair));overflow:hidden;margin-top:4px}.at .bar i{display:block;height:100%;background:var(--blue)}
.at.bad{background:color-mix(in srgb,var(--red) 9%,transparent)}.at.bad .th{background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--ink-red)}
.sh{position:relative;border-radius:12px;overflow:hidden;background:linear-gradient(150deg,color-mix(in srgb,var(--blue) 18%,var(--glass-2)),var(--glass-2));border:1px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--text-3)}
.pl{width:30px;height:30px;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;display:flex;align-items:center;justify-content:center}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def opt(name, sub, on=False, dot="green", tag=""):
    ck = I("check", 13, 2.6, style="color:var(--ink-blue)") if on else ""
    bg = "background:var(--fill);" if on else ""
    return (f'<div class="row g8" style="height:38px;padding:0 10px;border-radius:9px;{bg}"><span class="dot" style="width:7px;height:7px;background:var(--{dot});flex:none"></span>'
            f'<span class="f13 w6" style="flex:none">{name}</span><span class="mono f11 t3 grow ell">{sub}</span>{tag}{ck}</div>')


def at(icon, name, sub, state="ok"):
    end = {"ok": f'<span class="cc-close" style="width:24px;height:24px">{I("x",12,2.2)}</span>',
           "up": '<span class="f11 t3" style="flex:none">64%</span>',
           "bad": f'<span class="f12 w6 lnk" style="flex:none">重试</span><span class="cc-close" style="width:24px;height:24px">{I("x",12,2.2)}</span>'}[state]
    bar = '<span class="bar"><i style="width:64%"></i></span>' if state == "up" else ""
    col = "var(--ink-red)" if state == "bad" else "var(--text-3)"
    s = "" if state == "up" else f'<span class="f11 ell" style="color:{col}">{sub}</span>'
    return (f'<div class="at{" bad" if state == "bad" else ""}"><span class="th">{I(icon,15)}</span>'
            f'<div class="col grow" style="min-width:0"><span class="f12 w6 ell">{name}</span>{s}{bar}</div>{end}</div>')


def shot(w, h, video=False, plain=False):
    mid = "" if plain else f'<span class="pl">{I("play",13)}</span>' if video else I("image", 22)
    return f'<div class="sh" style="width:{w};height:{h}px">{mid}</div>'


def pc():
    s1 = f'''<div class="col g6"><span class="f12 w6 t2">复现环境</span>
  <div class="cc-select is-open" style="height:36px;padding:0 12px"><span class="dot" style="width:7px;height:7px;background:var(--green)"></span><span class="cc-sel-val">测试环境</span><span class="mono f11 t3">test.tita.work/approval</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></div>
  <div class="cc-menu" style="position:static;width:auto;padding:6px;margin-top:2px">
    {opt("测试环境", "test.tita.work/approval", True)}
    {opt("预发", "pre.tita.work/approval")}
    {opt("正式环境", "www.tita.com/approval", dot="orange", tag='<span class="tag tg-o" style="flex:none">只看不改</span>')}
    <div style="border-top:1px solid var(--hair);margin:4px 0"></div>
    {opt("不选 · 纯代码问题", "不开浏览器，只用测试复现", dot="text-3")}
  </div>
  <span class="f12 t3" style="margin-top:4px;line-height:1.6">列出这个项目登记的全部环境，默认选第一个测试环境；一个都没登记时就是「不选 · 纯代码问题」。</span></div>'''
    s2 = f'''<div class="col g8"><div class="row"><span class="f12 w6 t2 grow">截图和录屏 <span class="t3" style="font-weight:400">3 / 6</span></span><span class="cc-btn cc-btn-xs cc-btn-glass">{I("plus",12,2.4)}添加截图 / 录屏</span></div>
  {at("image","export-filename-bug.png","428 KB · Bot 能看到")}
  {at("video","批量导出操作过程.mov","", "up")}
  {at("image","下载目录.jpg","没传上去：网断了", "bad")}
  <span class="f12 t3" style="line-height:1.6">最多 6 个。图片 JPEG、PNG，每张不超过 10 MB；录屏 MP4、MOV、WebM，每个不超过 100 MB。也可以直接粘贴截图或拖进来。</span>
  <div class="row g10" style="margin-top:4px;padding-top:12px;border-top:1px solid var(--hair)"><span class="f12 grow" style="color:var(--ink-red)">有 1 个附件没传上去，重试或去掉它再创建</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri" style="padding:0 20px;opacity:.46">{I("bot",14)}创建并派给 Bot</button></div></div>'''
    s3 = f'''<div class="f12 t3" style="text-align:center">第 1 轮 · 14:02 开始</div>
  <div class="col g6" style="align-items:flex-end">
    <div style="max-width:86%;padding:11px 14px;border-radius:18px 18px 6px 18px;background:var(--bubble-me,var(--btn-pri-bg));color:#fff;font-size:13px;line-height:1.65">1. 用普通员工进入「审批中心 → 我发起的」，筛选「研发/前端组」<br>2. 勾选 3 条审批单，点「批量导出 Excel」<br>实际：文件名只剩「前端组.xlsx」；期望：自动转义斜杠。</div>
    <div class="row g8">{shot("132px",84)}{shot("132px",84,True)}</div>
    <span class="f12 t3">林某 建单 · 14:02 · 在测试环境复现</span></div>
  <div class="card" style="padding:12px 14px"><div class="row g8"><span class="ic-box" style="width:26px;height:26px;border-radius:8px;background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue)">{I("bot",14)}</span><span class="f13 w6 grow">Bot 正在修</span><span class="f12 t3">已 3 分钟</span></div></div>'''
    s4 = f'''<div class="row g14" style="align-items:flex-start">
  <div class="col g10 grow" style="min-width:0"><div class="row g8"><span class="f13 w7 grow">第 1 轮</span><div class="cc-seg cc-seg-sm"><span>全部 5</span><span class="on">原单材料 3</span><span>修前 1</span><span>修后 1</span></div></div>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px">
      <div class="col g6" style="min-width:0"><div class="card" style="height:150px;padding:10px 12px;box-sizing:border-box;overflow:hidden"><div class="f12 w7">审批单批量导出时，部门名称包含斜杠导致文件名被截断</div><div class="f12 t2" style="margin-top:6px;line-height:1.55">用普通员工进入「审批中心 → 我发起的」…</div></div><div class="row g6"><span class="tag tg-n">原单材料</span><span class="f12 ell">原单文字</span></div></div>
      <div class="col g6" style="min-width:0">{shot("100%",150)}<div class="row g6"><span class="tag tg-n">原单材料</span><span class="f12 ell">export-filename-bug.png</span></div></div>
      <div class="col g6" style="min-width:0">{shot("100%",150,True)}<div class="row g6"><span class="tag tg-n">原单材料</span><span class="f12 ell">批量导出操作过程.mov</span></div></div>
    </div></div>
  <div class="col g10" style="width:216px;flex:none"><div class="card" style="padding:12px 14px"><div class="mini">本轮采用</div>
    <div class="kv2"><span class="t2">工单材料</span><span class="f12 t3">工单描述</span></div><div class="kv2"><span class="t2">复现环境</span><span class="f12">测试环境</span></div><div class="kv2"><span class="t2">你的补充</span><span class="f12 t3">暂无</span></div></div>
    <div class="card" style="padding:12px 14px"><div class="mini">选的环境后来被删了</div><div class="kv2"><span class="t2">复现环境</span><span class="f12">测试环境</span></div><div class="f12" style="color:var(--ink-orange);line-height:1.55;margin-top:2px">建单时选的「预发」已删除，改用测试环境</div></div></div></div>'''
    return f'''<div class="sg">{tile(1,"选复现环境","点开下拉；正式环境只看不改",s1)}{tile(2,"附件上传中、没传上去","点创建时上传；失败的单独重试，填的内容不丢",s2)}{tile(3,"对话开头就是提单内容","手动建的单，一建好就能看到附件",s3)}{tile(4,"证据页的原单材料、右栏的复现环境","交付后和截图放在一起看",s4)}</div>'''


# ---------- 移动端 ----------
def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav(back, title, right):
    return f'<div class="nav"><span class="bk">{I("chevr",20,style="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{right}</div>'


def thumb(video=False, state="ok"):
    over = ""
    if state == "bad":
        over = f'<span style="position:absolute;inset:0;background:color-mix(in srgb,var(--red) 55%,transparent);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:11px;font-weight:600">{I("refresh",15,2.2)}重试</span>'
    x = f'<span style="position:absolute;top:3px;right:3px;width:20px;height:20px;border-radius:50%;background:rgba(0,0,0,.6);color:#fff;display:flex;align-items:center;justify-content:center">{I("x",10,2.6)}</span>'
    return f'<div style="position:relative;width:64px;height:64px;flex:none">{shot("64px",64,video,state == "bad")}<span style="position:absolute;inset:0;border-radius:12px;overflow:hidden">{over}</span>{x}</div>'


def add(icon, t):
    return f'<div class="col" style="width:64px;height:64px;flex:none;border-radius:12px;background:var(--fill);border:1px solid var(--stroke);align-items:center;justify-content:center;gap:3px;color:var(--text-2)">{I(icon,19)}<span style="font-size:11px">{t}</span></div>'


def lab(t, more=""):
    return f'<div class="row f13 w6 t2" style="margin:14px 4px 7px"><span class="grow">{t}</span>{more}</div>'


def m_new():
    inner = f'''{nav("取消", "新建工单", '<span class="f15 w7 lnk" style="justify-self:end">创建</span>')}
<div class="pad" style="position:absolute;left:0;right:0;top:100px;bottom:34px;overflow:hidden">
  <div class="grp glass">
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">修复人</span><span class="av2" style="width:24px;height:24px;font-size:10px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span><span class="f14 t2">林某（我）</span>{I("chevr",15,style="color:var(--text-3)")}</div>
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">复现环境</span><span class="f14 t2">测试环境</span>{I("chevr",15,style="color:var(--text-3)")}</div>
  </div>
  {lab("问题标题")}<div class="cc-m-input" style="display:flex;align-items:center"><span class="f15">满减优惠券金额计算不对</span></div>
  {lab("复现步骤与期望结果")}<div class="cc-m-input" style="height:96px;padding:10px 12px;font-size:14px;line-height:1.55;color:var(--text-2)">用满 100 减 20 的券，小计正好 100 元时没减；期望减 20。</div>
  {lab("截图和录屏", '<span class="f12 t3" style="font-weight:400">可以不加 · 3 / 6</span>')}
  <div class="row g8" style="flex-wrap:wrap">{thumb()}{thumb(True)}{thumb(state="bad")}</div>
  <div class="f12 t3" style="margin:6px 4px 0">图片 Bot 能看到，录屏在工单里能看到</div>
  <div class="row g8" style="margin-top:8px">{add("camera","拍照")}{add("image","截图")}{add("video","录屏")}</div>
  <div class="f12" style="margin:10px 4px 0;color:var(--ink-red);line-height:1.55">有 1 个附件没传上去，点它重试，或去掉它再创建</div>
  <div class="f12 t3" style="margin:8px 4px 0;line-height:1.55">正文和附件至少填一样。创建后按项目流程和优先级排队，团队同事开着时先分诊。</div>
</div>'''
    return phone(inner)


def m_env():
    def row(name, sub, on=False, tag=""):
        ck = I("check", 17, 2.6, style="color:var(--ink-blue)") if on else ""
        return (f'<div class="ir" style="min-height:58px"><div class="col grow" style="gap:2px;min-width:0"><span class="f15 w6">{name}</span><span class="f12 t3 ell">{sub}</span></div>{tag}{ck}</div>')
    bg = f'''{nav("取消", "新建工单", '<span class="f15 w7 lnk" style="justify-self:end">创建</span>')}
<div class="pad" style="position:absolute;left:0;right:0;top:100px"><div class="grp glass"><div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">修复人</span><span class="f14 t2">林某（我）</span></div><div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">复现环境</span><span class="f14 t2">测试环境</span></div></div></div>'''
    sheet = f'''<div class="scrim"></div><div class="sheet"><div class="grab"></div>
  <div class="row g8"><span class="ttl grow">复现环境</span><span class="f14 t3">关闭</span></div>
  <div class="f12 t3" style="margin-top:2px">Bot 在这里打开页面复现问题</div>
  <div class="grp glass" style="margin-top:12px">{row("测试环境","test.tita.work/approval",True)}{row("预发","pre.tita.work/approval")}{row("正式环境","www.tita.com/approval",tag='<span class="tg tg-o">只看不改</span>')}</div>
  <div class="grp glass" style="margin-top:10px">{row("不选 · 纯代码问题","不开浏览器，只用测试复现")}</div>
</div>'''
    return phone(bg, sheet)


def m_ticket():
    seg = "".join(f'<span{" class=\"on\"" if i == 0 else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(["对话", "改动", "证据", "日志", "发布"]))
    inner = f'''{nav("工单", "M-5", f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="row g12" style="align-items:flex-start"><span class="appic" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",17,2.2)}</span>
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">满减优惠券金额计算不对</div><div class="row g6" style="margin-top:5px"><span class="tg tg-b">修复中 · 第 1 轮</span><span class="tg tg-n">P1 · my-test</span></div></div></div>
  <div class="cc-m-seg" style="margin-top:12px">{seg}</div></div>
<div class="pad" style="position:absolute;left:0;right:0;top:228px;display:flex;flex-direction:column;gap:12px">
  <div class="f12 t3" style="text-align:center">第 1 轮 · 14:02 开始</div>
  <div class="col g6" style="align-items:flex-end"><div style="max-width:86%;padding:11px 14px;border-radius:20px 20px 6px 20px;background:var(--btn-pri-bg);color:#fff;font-size:15px;line-height:1.5">用满 100 减 20 的券，小计正好 100 元时没减；期望减 20。</div>
    <div class="row g6">{shot("72px",72)}{shot("72px",72,True)}</div><span class="f12 t3">林某 建单 · 14:02 · 在测试环境复现</span></div>
  <div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">Bot 正在修</span><span class="f12 t3">已 3 分钟</span></div></div>
</div>'''
    return phone(inner)


PHONES = [(m_new, "新建工单 · 带附件", "点创建时上传；没传上去的点它重试"),
          (m_env, "选复现环境", "列出项目登记的全部环境，也可以不选"),
          (m_ticket, "工单对话开头", "提单人写的内容和附件，点开看大图、放录屏")]


# ---------- 移动端 · 没联网时建单（M3h 补：附件跟着单子排队） ----------
def ptr(text):
    return (f'<div class="row" style="justify-content:center;margin-top:10px"><span class="cc-m-ptr">'
            f'{I("wifioff",14,2.2,"color:var(--ink-orange)")}{text}</span></div>')


def m_q_form(full=False):
    note = (f'<div class="f12" style="margin:10px 4px 0;color:var(--ink-red);line-height:1.55">手机空间不够，没存下。清理一些空间后再试，填的内容还在</div>' if full else "")
    inner = f'''{nav("取消", "新建工单", '<span class="f15 w7 lnk" style="justify-self:end">存下</span>')}
<div class="pad" style="position:absolute;left:0;right:0;top:100px;bottom:34px;overflow:hidden">
  {ptr("没联网 · 先存在手机里，联网后自动创建")}
  <div class="grp glass" style="margin-top:14px">
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">修复人</span><span class="av2" style="width:24px;height:24px;font-size:10px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span><span class="f14 t2">林某（我）</span>{I("chevr",15,style="color:var(--text-3)")}</div>
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">复现环境</span><span class="f14 t2">测试环境</span>{I("chevr",15,style="color:var(--text-3)")}</div>
  </div>
  {lab("问题标题")}<div class="cc-m-input" style="display:flex;align-items:center"><span class="f15">仓库扫码枪扫不出新条码</span></div>
  {lab("复现步骤与期望结果")}<div class="cc-m-input" style="height:96px;padding:10px 12px;font-size:14px;line-height:1.55;color:var(--text-2)">3 号货架的新标签扫了没反应，旧标签正常；期望都能扫。</div>
  {lab("截图和录屏", '<span class="f12 t3" style="font-weight:400">可以不加 · 2 / 6</span>')}
  <div class="row g8" style="flex-wrap:wrap">{thumb()}{thumb()}</div>
  <div class="f12 t3" style="margin:6px 4px 0">图片 Bot 能看到，录屏在工单里能看到</div>
  <div class="row g8" style="margin-top:8px">{add("camera","拍照")}{add("image","截图")}{add("video","录屏")}</div>{note}
</div>'''
    return phone(inner)


def qcard(title, sub, foot, n=0, bad=False):
    pic = shot("44px", 44) if n else f'<div class="sh" style="width:44px;height:44px">{I("edit",18)}</div>'
    return (f'<div style="padding:11px 10px"><div class="row g12">{pic}<div class="col grow" style="gap:3px;min-width:0"><span class="ell" style="font-size:16px;font-weight:600">{title}</span>'
            f'<span class="f12 t3">{sub}</span></div></div><div class="row g12 f12" style="margin-top:7px;align-items:flex-start">{foot}</div></div>')


def m_q_list(online):
    line = '<div style="height:1px;background:var(--hair);margin:0 12px"></div>'
    link = lambda t: f'<span class="lnk w6" style="flex:none">{t}</span>'
    wait = f'<span class="row g6 t3 grow">{I("clock",13,2.2)}等联网再创建</span>{link("删除")}'
    if online:
        top = f'<div class="cc-m-toast" style="margin-top:12px"><span style="color:var(--ink-orange)">{I("alert",15,2.4)}</span><span class="w6 grow">已联网 · 有 1 条没发出去</span></div>'
        send = f'<span class="t3 grow">正在传附件 2 / 2…</span>'
        bad = f'<span class="row g6 grow" style="color:var(--ink-red);line-height:1.5">{I("alert",13,2.2)}没发出去：这个修复人不能修这个项目</span>{link("重发")}{link("删除")}'
        q = qcard("仓库扫码枪扫不出新条码", "2 个附件 · 14:20 写的", send, 2) + line + qcard("盘点页合计对不上", "1 个附件 · 14:26 写的", bad, 1)
        n = 2
    else:
        top = ptr("没联网 · 显示的是 10:32 同步的工单")
        q = qcard("仓库扫码枪扫不出新条码", "2 个附件 · 14:20 写的", wait, 2) + line + qcard("盘点页合计对不上", "没有附件 · 14:26 写的", wait)
        n = 2
    tile_ = lambda who, t, d: f'<div class="row g12" style="padding:10px"><span class="av2" style="width:40px;height:40px;font-size:15px;flex:none;background:linear-gradient(160deg,#FFB27A,#F0794C);color:#fff">{who}</span><div class="col grow" style="gap:3px;min-width:0"><span class="ell" style="font-size:16px;font-weight:600">{t}</span><span class="f13 t2 ell">{d}</span></div></div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="me">林</span></div>
  {top}
  <div class="search glass" style="margin-top:10px">{I("search",17)}<span>{"搜索工单" if online else "搜索已同步的工单"}</span></div>
  <div class="stats"><div class="stat glass"><b>2</b><span>等你决定</span></div><div class="stat glass"><b>1</b><span>Bot 在问你</span></div><div class="stat glass"><b>3</b><span>修复中</span></div></div>
  <div class="gh">还没创建<span>{n}</span></div>
  <div class="grp glass" style="padding:4px">{q}</div>
  <div class="gh">等你决定<span>2</span></div>
  <div class="grp glass" style="padding:4px">{tile_("周", "发起审批时点击分组，界面卡住", "TK-20871 · 待我审核 · 第 2 轮")}{line}{tile_("王", "考勤导出部门名乱码", "TK-20840 · 待我审核 · 第 1 轮")}</div>
</div>'''
    return phone(inner)


OFFLINE = [(m_q_form, "没联网时建单", "项目、修复人、环境用上次存下的；点「存下」"),
           (lambda: m_q_list(False), "等联网再创建", "单子和附件都在手机里，关掉 App 也在"),
           (lambda: m_q_list(True), "恢复联网", "先传附件再建单；没发出去的重发或删除"),
           (lambda: m_q_form(True), "存不下", "空间不够、排队太多时写明原因，填的不丢")]


def board(phones, title, width):
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    css = CSS[CSS.index(".sh{"):]
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css"><style>{css}</style>
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:{width}px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "pc-dp13c.html").write_text(board_page("建单选环境和带附件 · 各种状态", pc(), CSS), encoding="utf-8")
(OUT / "m-dp13c.html").write_text(board(PHONES, "移动端 · 建单选环境和带附件", 1430), encoding="utf-8")
(OUT / "m-offline-new.html").write_text(board(OFFLINE, "移动端 · 没联网时建单", 1890), encoding="utf-8")
print("→ pc-dp13c / m-dp13c / m-offline-new")
