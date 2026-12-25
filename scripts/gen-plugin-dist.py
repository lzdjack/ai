#!/usr/bin/env python3
"""插件分发设计图（M2v-1，`06` §12.6）：插件市场按来源分组（官方认证 / 本空间 / 分享给我 / 社区 / 外部市场），
卡片标「官方认证」「社区」，远程地址插件写明「使用时数据会经过开发者的服务器」，详情里列装好后要填的配置和管理员的安装方式。
复用 gen-market.py 的列表行与样式、shell_pc.py 的外壳。
用法：python3 scripts/gen-plugin-dist.py
"""
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import board_page, page, I  # noqa: E402


def load(fn):
    spec = importlib.util.spec_from_file_location(fn.replace("-", "_"), ROOT / "scripts" / f"{fn}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


MK = load("gen-market")

CSS = MK.EXTRA_CSS + '''
<style>
.src-h{display:flex;align-items:center;gap:6px;font-size:11.5px;font-weight:600;color:var(--text-3);padding:12px 10px 5px;letter-spacing:.3px}
.src-h .n{min-width:18px;height:16px;padding:0 5px;border-radius:8px;background:var(--fill);font-size:10.5px;display:inline-flex;align-items:center;justify-content:center;color:var(--text-2)}
.src-h .more{margin-left:auto;font-weight:500;color:var(--ink-blue)}
.mk-list{flex:1;min-height:0;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 88%,transparent);mask-image:linear-gradient(180deg,#000 88%,transparent)}
.done-pill{height:var(--ctl-xs);padding:0 8px;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:3px;color:var(--text-3)}
.cfg{display:flex;align-items:center;gap:12px;padding:10px 0}
.cfg+.cfg{border-top:1px solid var(--hair)}
.tool{display:flex;align-items:center;gap:10px;padding:8px 0}
.tool+.tool{border-top:1px solid var(--hair)}
.pol{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:12px;border:1px solid var(--hair)}
.pol+.pol{margin-top:8px}
.pol.on{border-color:color-mix(in srgb,var(--blue) 40%,transparent);background:color-mix(in srgb,var(--blue) 7%,transparent)}
.pol .cc-radio{margin-top:2px;flex:none}
</style>
'''

# 列表行里的小图标（白色线条）
def ic(name):
    return I(name, 17, 2.2, "color:#fff")


GR = {
    "blue": "linear-gradient(155deg,#38BDF8,#2563EB)",
    "indigo": "linear-gradient(155deg,#60A5FA,#4F46E5)",
    "pink": "linear-gradient(160deg,#F9A8D4,#EC4899 55%,#DB2777)",
    "red": "linear-gradient(160deg,#FF8A7A,#E0281E)",
    "purple": "linear-gradient(155deg,#A855F7,#6366F1)",
    "teal": "linear-gradient(155deg,#5EEAD4,#0D9488)",
    "orange": "linear-gradient(160deg,#FFC54D,#FF7A00)",
    "slate": "linear-gradient(155deg,#64748B,#334155)",
    "violet": "linear-gradient(155deg,#C4B5FD,#7C3AED)",
}


def row(name, sub, icon, bg, badge="", cls="", on=False, act="", done=False):
    r = MK.mrow(name, sub, icon, bg, badge, cls, on=on, action_txt=act)
    if done:
        r = r.replace(f'<span class="f13 w6 ell grow">{name}</span>', f'<span class="f13 w6 ell grow">{name}</span><span class="done-pill">{I("check",12,2.6)}已装</span>', 1)
    return r


def head(t, n, more=""):
    m = f'<span class="more">{more}</span>' if more else ""
    return f'<div class="src-h">{t}<span class="n">{n}</span>{m}</div>'


left = f'''<section class="glass pn" style="width:304px;flex:none;padding:16px 10px 10px;display:flex;flex-direction:column">
  <div class="row" style="padding:0 8px 8px">
    <span class="f18 w7 grow">插件市场</span>
    <span class="btn2 sm" style="background:var(--fill);color:var(--text)">{I("plus",13,2.3)}新建插件</span>
  </div>
  <div class="row g8" style="margin:0 6px;height:var(--ctl-sm);padding:0 10px;border-radius:var(--r-sm);background:var(--well);border:1px solid var(--hair);color:var(--text-3)">{I("search",14)}<span class="f12">搜索插件、连接器、主题…</span></div>
  <div class="cc-seg cc-seg-sm" style="margin:10px 6px 2px;display:flex">
    <span class="on" style="flex:1">全部</span>
    <span style="flex:1">已安装 4</span>
    <span style="flex:1">我发布的 1</span>
  </div>
  <div class="mk-list">
    {head("官方认证", 6, "全部 ›")}
    {row("GitLab 集成", "同步代码、合并请求和改动", ic("git"), GR["blue"], done=True)}
    {row("Token 费用", "每单、每天花了多少 · 顶栏显示", ic("zap"), GR["pink"], act="安装")}
    {head("本空间", 2)}
    {row("研发看板", "平台组发布 · 本工作区可见", ic("list"), GR["purple"], done=True)}
    {row("质量周报", "我发布的 · 本工作区可见", ic("book"), GR["teal"], act="安装")}
    {head("分享给我", 1)}
    {row("发布前检查清单", "王敏分享给「前端组」", ic("check"), GR["orange"], done=True)}
    {head("社区", 128, "全部 ›")}
    {row("Sentry 报错收单", "社区 · dev-tools 团队", ic("alert"), GR["violet"], "社区", "tg-n", on=True)}
    {head("外部市场 · 集团插件库", 5, "每天同步")}
    {row("集团统一登录", "集团信息部 · 从集团插件库导入", ic("key"), GR["slate"], act="安装")}
  </div>
</section>'''


def cfg(name, who, whotag, note, secret=False):
    lock = f'<span class="tag tg-n">{I("lock",11,2.4)}密文</span>' if secret else ""
    return (f'<div class="cfg"><div class="col grow" style="min-width:0;gap:2px"><span class="row g6"><span class="f13 w6">{name}</span>{lock}</span>'
            f'<span class="f12 t3">{note}</span></div><span class="tag {whotag}">{who}</span></div>')


def tool(name, desc, write):
    tag = '<span class="tag tg-o">会改东西 · 每次要人确认</span>' if write else '<span class="tag tg-g">只读</span>'
    return f'<div class="tool"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{name}</span><span class="f12 t3 ell">{desc}</span></div>{tag}</div>'


main = f'''<main class="glass pn grow" style="min-width:0;padding:18px 22px;gap:12px">
  <div class="row g14" style="align-items:flex-start;padding-bottom:13px;border-bottom:1px solid var(--hair)">
    <span class="mk-ic" style="width:52px;height:52px;border-radius:14px;background:{GR["violet"]}">{I("alert",26,2.1,"color:#fff")}</span>
    <div class="col grow" style="min-width:0;gap:5px">
      <div class="row g8">
        <h1 class="f18 w7" style="font-size:19px;white-space:nowrap">Sentry 报错收单</h1>
        <span class="tag tg-n">社区</span>
        <span class="tag tg-n mono">v0.4.2</span>
      </div>
      <div class="f12 t2" style="line-height:1.5">dev-tools 团队 · 放在公共目录 · 128 个团队在用 · 3 天前更新</div>
    </div>
    <div class="row g8" style="flex:none">
      <button class="cc-btn cc-btn-md cc-btn-sec">自己部署一份</button>
      <button class="cc-btn cc-btn-md cc-btn-pri">{I("download",14,2.4)}安装</button>
    </div>
  </div>

  <div class="cc-banner cc-banner-warn" style="align-items:flex-start">{I("alert",15,2.3,"margin-top:1px;flex:none")}<div class="col" style="gap:3px"><b>使用时数据会经过开发者的服务器</b><span class="f12" style="line-height:1.6">这个插件跑在 dev-tools 团队的服务器上，调用时报错内容、工单标题会发过去。不放心的话，照作者的部署说明自己部署一份，装的时候填你们自己的地址。<span style="color:var(--ink-blue);font-weight:600"> 看部署说明 ›</span></span></div></div>

  <div class="card" style="padding:12px 16px">
    <div class="row"><span class="sec">装好后要填的配置</span><span class="grow"></span><span class="f12 t3">各填各的，作者拿不到</span></div>
    {cfg("Sentry 地址", "本空间填", "tg-b", "管理员填一次，全空间共用")}
    {cfg("访问令牌", "本人填", "tg-p", "每人填自己的，只有自己能用", secret=True)}
    {cfg("要收单的项目", "本空间填", "tg-b", "只把这些项目的新报错建成工单")}
  </div>

  <div class="card" style="padding:12px 16px">
    <div class="row"><span class="sec">能做的事</span><span class="grow"></span><span class="f12 t3">装好后整个插件一起生效，给角色授权之前谁都用不了</span></div>
    {tool("新报错自动建单", "同一个报错只建一张，复发时追加到原单", True)}
    {tool("查报错详情", "调用栈、出现次数、影响的用户数", False)}
    {tool("修好后标记已解决", "工单发布后把报错标成已解决", True)}
  </div>
</main>'''


right = f'''<aside class="glass pn" style="width:288px;flex:none;padding:16px 14px;gap:12px">
  <div class="card" style="padding:13px 14px">
    <div class="mini">来源</div>
    <div class="kv2"><span class="t2">开发者</span><span class="f12 w6">dev-tools 团队</span></div>
    <div class="kv2"><span class="t2">谁看得见</span><span class="f12 w6">公共目录 · 所有团队</span></div>
    <div class="kv2"><span class="t2">官方认证</span><span class="f12 w6 t3">没有 · 标「社区」</span></div>
    <div class="kv2"><span class="t2">运行在</span><span class="f12 w6" style="color:var(--ink-orange)">开发者的服务器</span></div>
    <div class="f12 t3" style="margin-top:8px;line-height:1.55">插件里没有任何人的数据和账号，装上后用你们自己填的配置。</div>
  </div>

  <div class="card" style="padding:13px 14px">
    <div class="mini">装进本空间后，谁能用上</div>
    <div class="pol"><span class="cc-radio"></span><div class="col" style="gap:2px"><span class="f13 w6">成员自己在市场里装</span><span class="f12 t3">想用的人点安装</span></div></div>
    <div class="pol on"><span class="cc-radio is-checked"></span><div class="col grow" style="gap:6px;min-width:0"><div class="col" style="gap:2px"><span class="f13 w6">替这些人装好</span><span class="f12 t3">按角色或部门</span></div>
      <div class="row g6" style="flex-wrap:wrap"><span class="cc-chip is-selected">前端组</span><span class="cc-chip is-selected">测试组</span><span class="cc-chip">{I("plus",12,2.4)}添加</span></div></div></div>
    <div class="f12 t3" style="margin-top:9px;line-height:1.55">插件要的权限不会自动给已有角色，在「角色与权限」里勾上才能用。</div>
  </div>
</aside>'''

html = page("插件市场 · 按来源 · PC", "mkt", CSS + left + main + right)
(OUT / "pc-market-sources.html").write_text(html, encoding="utf-8")


# =====================================================================
# 抽屉：发布插件（可见范围四档）、安装时填配置
# =====================================================================
DCSS = '''<style>
.vis{display:flex;gap:11px;align-items:flex-start;padding:12px 14px;border-radius:14px;border:1px solid var(--hair);background:var(--glass-2)}
.vis+.vis{margin-top:8px}
.vis.on{border-color:color-mix(in srgb,var(--blue) 45%,transparent);background:color-mix(in srgb,var(--blue) 7%,var(--glass-2))}
.vis.lock{opacity:.62}
.vis .cc-radio{margin-top:3px;flex:none}
.vis .vic{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--fill);color:var(--text-2)}
.flab{font-size:12.5px;font-weight:700;color:var(--text-2);margin:16px 0 7px;display:flex;align-items:center;gap:6px}
.flab:first-child{margin-top:0}
.flab span{font-weight:400;color:var(--text-3);font-size:11.5px;margin-left:auto}
.inbox{display:flex;align-items:center;gap:8px;height:var(--ctl-md);padding:0 12px;border-radius:var(--r-md);background:var(--glass-2);border:1px solid var(--border-ctl);font-size:13px}
.tarea{padding:10px 12px;border-radius:var(--r-md);background:var(--glass-2);border:1px solid var(--border-ctl);font-size:13px;line-height:1.6;min-height:64px}
.ckrow{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;border-radius:14px;background:var(--fill)}
.ckrow .cc-checkbox{margin-top:2px;flex:none}
.perm{display:flex;align-items:center;gap:8px;font-size:13px;min-height:32px}
.perm+.perm{border-top:1px solid var(--hair)}
</style>'''


def drawer(icon, bg, title, sub, body, foot, tag="", w=600):
    return f'''<div class="scrim"></div>
<aside class="cc-drawer" style="width:{w}px;z-index:var(--z-drawer)">
  <div class="cc-drawer-hd"><span class="mk-ic" style="width:36px;height:36px;border-radius:10px;background:{bg}">{I(icon,18,2.2,"color:#fff")}</span>
    <div class="col grow" style="min-width:0"><div class="row g8"><span class="f17 w7">{title}</span>{tag}</div><div class="f12 t3" style="margin-top:2px">{sub}</div></div>
    <span class="cc-close">{I("x",15,2.2)}</span></div>
  <div class="cc-drawer-bd">{body}</div>
  <div class="cc-drawer-ft">{foot}</div>
</aside>'''


def vis(icon, t, d, on=False, lock="", extra=""):
    cls = " on" if on else (" lock" if lock else "")
    lk = f'<span class="tag tg-n">{I("lock",11,2.4)}{lock}</span>' if lock else ""
    return (f'<div class="vis{cls}"><span class="cc-radio{" is-checked" if on else ""}{" is-disabled" if lock else ""}"></span>'
            f'<span class="vic">{I(icon,15,2.2)}</span><div class="col grow" style="gap:3px;min-width:0"><div class="row g6"><span class="f13 w6">{t}</span>{lk}</div>'
            f'<span class="f12 t3" style="line-height:1.5">{d}</span>{extra}</div></div>')


chips = f'<div class="row g6" style="flex-wrap:wrap;margin-top:6px"><span class="cc-chip">王敏</span><span class="cc-chip">测试组</span><span class="cc-chip">{I("plus",12,2.4)}添加人或部门</span></div>'
pub_body = f'''<div class="flab">谁看得见<span>发布不用审批，随时可以改或收回</span></div>
  {vis("user", "仅自己", "只有你在市场里看得到，先自己装上试")}
  {vis("users", "指定的人或部门", "点名的人和部门在「分享给我」里看到", extra=chips)}
  {vis("layers", "本工作区", "本空间所有人在「本空间」里看到", on=True)}
  {vis("globe", "公共目录", "平台上所有团队都看得到、装得上。插件里不带你们的数据和账号，别人装上用的是他们自己填的配置", lock="要「发布到公共目录」权限")}
  <div class="flab">这一版</div>
  <div class="row g10"><div class="inbox mono" style="width:150px">1.1.0</div><div class="inbox grow t3">上一版 1.0.0 · 本工作区 6 个人装了</div></div>
  <div class="tarea" style="margin-top:8px">加了按项目筛选；周报里多一栏「复测打回次数」。</div>
  <div class="cc-banner cc-banner-info" style="margin-top:10px;align-items:flex-start">{I("refresh",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6">这一版多要了 1 个要连的地址。装了的空间会收到升级提示，管理员复核后才生效。</span></div>
  <div class="flab">官方认证<span>可选</span></div>
  <div class="ckrow"><span class="cc-checkbox"></span><div class="col" style="gap:3px"><span class="f13 w6">申请「官方认证」标记</span><span class="f12 t3" style="line-height:1.55">平台看过代码和要连的地址后打上，市场里排在前面。不申请也照样能发布、能装。</span></div></div>'''
pub_foot = f'<span class="f12 t3 grow">发布后记一条操作记录</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("send",14,2.4)}发布</button>'

# 发布抽屉打在「我发布的」列表上：左栏选中「质量周报」
left_mine = left.replace('<span class="on" style="flex:1">全部</span>', '<span style="flex:1">全部</span>').replace('<span style="flex:1">我发布的 1</span>', '<span class="on" style="flex:1">我发布的 1</span>')
html = page("插件市场 · 发布插件 · PC", "mkt", CSS + DCSS + left + main + right + drawer("book", GR["teal"], "发布「质量周报」", "选谁看得见，再写这一版改了什么", pub_body, pub_foot, '<span class="tag tg-n mono">1.1.0</span>'))
(OUT / "pc-market-publish.html").write_text(html, encoding="utf-8")


def perm(t, note):
    return f'<div class="perm"><span class="grow">{t}</span><span class="f12 t3">{note}</span></div>'


inst_body = f'''<div class="flab">用谁的服务</div>
  {vis("server", "用开发者的服务", "装上就能用。调用时报错内容、工单标题会经过 dev-tools 团队的服务器", on=True)}
  {vis("shield", "用我们自己部署的", "照作者的部署说明部署一份，数据只到你们自己的服务器", extra='<div class="inbox t3" style="margin-top:6px">填你们部署的地址</div>')}
  {vis("monitor", "跑在我们的执行器上", "执行器照部署说明把服务起在那台机器上，不用另找服务器、不用开端口")}
  <div class="flab">本空间填<span>管理员填一次，全空间共用</span></div>
  <div class="cc-field"><div class="cc-field-hd">Sentry 地址<span class="cc-field-req">*</span></div><div class="inbox mono">https://sentry.tita.cloud</div></div>
  <div class="cc-field" style="margin-top:10px"><div class="cc-field-hd">要收单的项目</div><div class="row g6" style="flex-wrap:wrap"><span class="cc-chip is-selected">demo-web</span><span class="cc-chip is-selected">demo-api</span><span class="cc-chip">{I("plus",12,2.4)}添加</span></div></div>
  <div class="cc-banner cc-banner-info" style="margin-top:12px;align-items:flex-start">{I("key",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6"><b>访问令牌每人自己填：</b>装好后在插件设置里填，只有本人能用，别人和作者都拿不到。</span></div>
  <div class="flab">谁能用上</div>
  <div class="inbox"><span class="grow">替这些人装好：前端组、测试组</span>{I("chevd",12)}</div>
  <div class="flab">插件要的权限<span>不会自动给已有角色</span></div>
  <div class="card flat" style="padding:4px 14px">{perm("读工单和报错","查重、追加到原单")}{perm("建工单","新报错自动建单，每次要人确认")}{perm("改工单状态","发布后标记已解决，每次要人确认")}</div>
  <div class="f12 t3" style="margin-top:8px;line-height:1.55">装好后到「设置 → 成员与身份 → 角色与权限」给角色勾上，勾之前谁都用不了。</div>'''
inst_body = f'<div class="fade-b" style="flex:1;min-height:0;overflow:hidden">{inst_body}</div>'
inst_foot = f'<span class="f12 t3 grow">装好后整个插件一起生效</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("download",14,2.4)}安装</button>'
html = page("插件市场 · 安装 · PC", "mkt", CSS + DCSS + left + main + right + drawer("alert", GR["violet"], "安装「Sentry 报错收单」", "社区插件 · dev-tools 团队", inst_body, inst_foot, '<span class="tag tg-n">社区</span>'))
(OUT / "pc-market-install.html").write_text(html, encoding="utf-8")

# 安装抽屉 · 跑在我们的执行器上（M3t）：部署说明写了服务怎么起，执行器照着把服务起在本机，调用走执行器的出站连接
runner_pick = (f'<div class="inbox" style="margin-top:6px"><span class="cc-dot" style="background:var(--green)"></span>'
               f'<span class="w6">测试组构建机</span><span class="f12 t3">团队执行器 · 在线</span><span class="grow"></span>{I("chevd",12)}</div>')


def envf(label, key, val, secret=False, hint=""):
    tg = f'<span class="tag tg-n">{I("lock",10,2.4)}密文</span>' if secret else ""
    h = f'<span class="cc-field-hint">{hint}</span>' if hint else ""
    return (f'<div class="cc-field"><div class="cc-field-hd">{label}<span class="cc-field-req">*</span>'
            f'<span class="mono f11 t3" style="font-weight:400">{key}</span>{tg}{h}</div><div class="inbox mono">{val}</div></div>')


ex_body = f'''<div class="flab">用谁的服务</div>
  {vis("server", "用开发者的服务", "装上就能用。调用时报错内容、工单标题会经过 dev-tools 团队的服务器")}
  {vis("shield", "用我们自己部署的", "照作者的部署说明部署一份，数据只到你们自己的服务器")}
  {vis("monitor", "跑在我们的执行器上", "执行器照作者的部署说明把服务起在那台机器上，不用另找服务器、不用开端口，数据不出你们的机器", on=True, extra=runner_pick)}
  <div class="flab">服务要连外面的<span>只放这些地址，别处都拦下</span></div>
  <div class="row g6" style="flex-wrap:wrap"><span class="cc-chip mono">{I("lock",11,2.4)}sentry.io</span><span class="cc-chip mono is-selected">sentry.tita.cloud<span class="f11" style="font-family:var(--font);opacity:.75">你加的</span>{I("x",11,2.4)}</span><span class="cc-chip">{I("plus",12,2.4)}加一个地址</span></div>
  <div class="row g6 f12 t3" style="margin-top:8px;line-height:1.55">{I("shield",12,2.3,"flex:none")}<span>带锁的是作者写的；你们自己部署的服务地址在这里加。本机和云主机元数据不放</span></div>
  <div class="flab">服务启动要填的<span>作者的部署说明里列的</span></div>
  {envf("你们的 Sentry 地址", "SENTRY_URL", "https://sentry.tita.cloud")}
  <div style="margin-top:10px">{envf("能读事件的访问令牌", "SENTRY_TOKEN", "••••••••••••••••••••", secret=True, hint="在 Sentry 的个人设置里生成")}</div>
  <div class="row g6 f12 t3" style="margin-top:8px;line-height:1.55">{I("lock",12,2.3,"flex:none")}<span>加密后只交给测试组构建机，起服务时才解开，平台和作者都看不到</span></div>
  <div class="flab">本空间填<span>管理员填一次，全空间共用</span></div>
  <div class="cc-field"><div class="cc-field-hd">Sentry 地址<span class="cc-field-req">*</span></div><div class="inbox mono">https://sentry.tita.cloud</div></div>
  <div class="cc-field" style="margin-top:10px"><div class="cc-field-hd">要收单的项目</div><div class="row g6" style="flex-wrap:wrap"><span class="cc-chip is-selected">demo-web</span><span class="cc-chip is-selected">demo-api</span><span class="cc-chip">{I("plus",12,2.4)}添加</span></div></div>
  <div class="flab">谁能用上</div>
  <div class="inbox"><span class="grow">替这些人装好：前端组、测试组</span>{I("chevd",12)}</div>'''
ex_body = f'<div class="fade-b" style="flex:1;min-height:0;overflow:hidden">{ex_body}</div>'
ex_foot = f'<span class="f12 t3 grow">装好后执行器拉起服务，一般不到一分钟</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("download",14,2.4)}安装</button>'
html = page("插件市场 · 安装 · 我的执行器 · PC", "mkt", CSS + DCSS + left + main + right + drawer("alert", GR["violet"], "安装「Sentry 报错收单」", "社区插件 · dev-tools 团队", ex_body, ex_foot, '<span class="tag tg-n">社区</span>'))
(OUT / "pc-market-install-executor.html").write_text(html, encoding="utf-8")


# 详情 · 跑在执行器上的服务状态（M3t）：已装、跑在测试组构建机上，服务没起来
left_run = left.replace(row("Sentry 报错收单", "社区 · dev-tools 团队", ic("alert"), GR["violet"], "社区", "tg-n", on=True),
                        row("Sentry 报错收单", "跑在测试组构建机上", ic("alert"), GR["violet"], "启动失败", "tg-r", on=True), 1)
run_err = (f'<div class="cc-banner cc-banner-err" style="align-items:flex-start">{I("alert",15,2.3,"margin-top:1px;flex:none")}<div class="col grow" style="gap:5px;min-width:0">'
           f'<b>服务没起来</b><span class="f12" style="line-height:1.6;color:var(--text-2)">测试组构建机照部署说明起服务时出错了，用到这个插件的地方暂时用不了。改好启动要填的值，或换一台执行器，会重新起。</span>'
           f'<div class="mono f12" style="padding:7px 10px;border-radius:var(--r-sm);background:var(--well);color:var(--text-2)">SENTRY_TOKEN 无效：Sentry 返回 401</div>'
           f'<div class="row g8" style="margin-top:2px"><button class="cc-btn cc-btn-sm cc-btn-sec">改启动要填的值</button><button class="cc-btn cc-btn-sm cc-btn-sec">换一台执行器</button><span class="f12 t3">执行器 2 分钟前报的</span></div></div></div>')
_btns = ('      <button class="cc-btn cc-btn-md cc-btn-sec">自己部署一份</button>\n'
         f'      <button class="cc-btn cc-btn-md cc-btn-pri">{I("download",14,2.4)}安装</button>')
main_run = main.replace(_btns, '<button class="cc-btn cc-btn-md cc-btn-sec">改运行方式</button><button class="cc-btn cc-btn-md cc-btn-sec">插件设置</button>', 1)
main_run = main_run.replace("dev-tools 团队 · 放在公共目录 · 128 个团队在用 · 3 天前更新", "dev-tools 团队 · 已安装 · 启用中 · 跑在测试组构建机上", 1)
_i0 = main_run.index('<div class="cc-banner cc-banner-warn"')
_i1 = main_run.index('</div></div>', _i0) + len('</div></div>')
main_run = main_run[:_i0] + run_err + main_run[_i1:]
right_run = right.replace('<span class="f12 w6" style="color:var(--ink-orange)">开发者的服务器</span>', '<span class="f12 w6">测试组构建机</span>', 1)
right_run = right_run.replace('<div class="f12 t3" style="margin-top:8px;line-height:1.55">插件里没有任何人的数据和账号，装上后用你们自己填的配置。</div>',
    '<div class="kv2"><span class="t2">服务状态</span><span class="row g6 f12 w6" style="color:var(--ink-red)"><span class="cc-dot" style="background:var(--red)"></span>启动失败</span></div>'
    '<div class="f12 t3" style="margin-top:8px;line-height:1.55">服务跑在你们自己的执行器上，数据不出你们的机器。</div>', 1)
assert left_run.count("启动失败") and "改运行方式" in main_run and "服务状态" in right_run
html = page("插件市场 · 跑在执行器上的服务状态 · PC", "mkt", CSS + left_run + main_run + right_run)
(OUT / "pc-market-executor-state.html").write_text(html, encoding="utf-8")


# =====================================================================
# 首次开工步骤器第 1 步：默认什么都不装，按团队情况推荐插件（一键装、可跳过）
# =====================================================================
OB = load("gen-onboard")
OB.STEPS = OB.STEPS[1:]  # gen-onboard 末尾给管理员加了「连接 AI」，这里是普通的 4 步
import onboard_steps as OS  # noqa: E402

RCSS = '''<style>
.rgrid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:11px}
.rcard{border-radius:16px;padding:13px 15px;background:var(--glass-2);border:1px solid var(--stroke);display:flex;flex-direction:column;gap:8px;min-width:0}
.rcard.on{border:1.5px solid color-mix(in srgb,var(--green) 36%,transparent)}
.rcard .rwhy{font-size:12.5px;color:var(--text-2);line-height:1.6;flex:1;padding-top:2px}
.rcard .rwhy b{color:var(--text);font-weight:600}
.rbtn{height:var(--ctl-sm);border-radius:var(--r-sm);display:flex;align-items:center;justify-content:center;gap:5px;font-size:12.5px;font-weight:600;background:color-mix(in srgb,var(--blue) 12%,transparent);color:var(--ink-blue)}
.rbtn.ok{background:color-mix(in srgb,var(--green) 13%,transparent);color:var(--ink-green)}
</style>'''


def rec(name, sub, icon, bg, why, done=False):
    btn = f'<span class="rbtn ok">{I("check",13,2.6)}已装上 · 撤销</span>' if done else f'<span class="rbtn">{I("download",13,2.4)}一键装</span>'
    return (f'<div class="rcard{" on" if done else ""}"><div class="row g10"><span class="cic" style="background:{bg}">{I(icon,17,2)}</span>'
            f'<div class="col grow" style="min-width:0;gap:2px"><b class="f14 ell">{name}</b><span class="row g6"><span class="tag tg-b" style="height:18px;font-size:10.5px">{I("shield",10,2.4)}官方认证</span><span class="f12 t3 ell">{sub}</span></span></div></div>'
            f'<div class="rwhy">{why}</div>{btn}</div>')


CHECK = OB.CHECK
s1 = OS.X + RCSS + f'''
      <div class="sech">
        <b>代码来源</b>
        <span class="tag tg-b" style="height:19px;font-size:10.5px">至少 1 个</span>
        <span class="sub">不装插件也能接：填仓库地址和访问令牌，或用本机目录</span>
      </div>
      <div class="cgrid">
        <div class="ccard">
          <div class="row g10">
            <span class="cic" style="background:linear-gradient(155deg,#64748B,#334155)">{I("git",17,2)}</span>
            <div class="grow" style="min-width:0">
              <div class="row g6"><b class="f14">公司代码仓库</b><span class="tag tg-n" style="height:18px;font-size:10.5px">通用 Git</span></div>
              <div class="mono f12 t3 ell" style="margin-top:2px">https://git.tita.cloud</div>
            </div>
            <span class="okpill">{CHECK}已连通</span>
          </div>
          <div class="cmeta">{I("shield",13,None,"color:var(--ink-green)")}<span class="ell">访问令牌 <span class="mono">bot-fix</span> · 能拉代码、推修复分支</span></div>
          <div class="cfoot"><span>2 个仓库</span><span class="act">改地址或令牌 ›</span></div>
        </div>
        <div class="ccard">
          <div class="row g10">
            <span class="cic" style="background:linear-gradient(155deg,#5AA0FF,#2B6BFF)">{I("folder",17,2)}</span>
            <div class="grow" style="min-width:0">
              <div class="row g6"><b class="f14">本机代码目录</b><span class="tag tg-p" style="height:18px;font-size:10.5px">本机执行器</span></div>
              <div class="mono f12 t3 ell" style="margin-top:2px">~/workspace</div>
            </div>
            <span class="okpill">{CHECK}已授权</span>
          </div>
          <div class="cmeta">{I("branch",13,None,"color:var(--ink-blue)")}<span class="ell">不用远端令牌 · 每张单单独一份工作目录</span></div>
          <div class="cfoot"><span>识别 4 个本地仓库</span><span class="act">增减目录 ›</span></div>
        </div>
      </div>

      <div class="sech" style="margin-top:18px">
        <b>推荐装的插件</b>
        <span class="tag tg-n" style="height:19px;font-size:10.5px">可选 · 可跳过</span>
        <span class="sub">按你们填的情况推荐 · 不装也能走完修单到发布</span>
        <span class="grow"></span><span class="f12" style="color:var(--ink-blue);font-weight:600">去插件市场看全部 ›</span>
      </div>
      <div class="rgrid">
        {rec("GitLab 集成", "开发者：云匠", "git", GR["blue"], "你们的仓库地址是 <b>GitLab</b>。装上后能自动开合并请求、在合并请求里回评论、同步改动")}
        {rec("Jira 集成", "开发者：云匠", "inbox", GR["indigo"], "想让 <b>Jira</b> 里的 Bug 自动进来就装；不装也能在工作台点「+」建单、用表单收单")}
        {rec("紧急回滚（Apollo）", "开发者：云匠", "undo", GR["red"], "你们发布用 <b>Apollo</b>。正式环境出问题时，一键回到上一个验证过的版本", done=True)}
      </div>

      <div class="note" style="margin-top:auto;margin-bottom:14px">
        {I("pkg",15,None,"color:var(--ink-blue);margin-top:1px")}
        <span><b>默认什么都不装：</b>不装插件也能用表单收单、通用 Git、命令发布和铃铛、邮件通知；这里装上的插件随时可以在「插件市场」停用或卸载，插件要的账号装好后在「设置 → 连接器」里填。</span>
      </div>'''
foot1 = (f'<span class="stat-pill sp-g">{I("check",13,2.8)}代码源 2 个已连通</span>'
         f'<span class="stat-pill sp-b">{I("pkg",13)}装了 1 个插件</span>'
         '<span class="f12 t3">下一步从代码源拉取项目列表</span><span class="grow"></span>'
         '<button class="bigb pri">下一步：授权项目与代码<i data-i="chevr" data-s="16" data-w="2.4"></i></button>')
html = OB.page(1, "先接通代码来源，再挑要装的插件", "代码来源至少接一个；插件按你们的情况推荐，一键装上，跳过也能开工", s1, foot=foot1, chip="该装哪些？问 AI")
(OUT / "onboard-pc-1-plugins.html").write_text(html, encoding="utf-8")
# ============ PC：市场列表分页的几种状态（展示板，只画左栏） ============
def pager(state, shown=50, total=142):
    """列表末尾一行：左边写已显示几个，右边「加载更多」；加载中按钮转圈，失败写原因和「重试」。"""
    if state == "busy":
        r = '<span class="cc-btn cc-btn-sm cc-btn-sec is-loading"><span class="cc-spinner cc-spinner-sm"></span>正在加载</span>'
    elif state == "fail":
        r = '<span class="cc-btn cc-btn-sm cc-btn-sec">重试</span>'
    else:
        r = '<span class="cc-btn cc-btn-sm cc-btn-sec">加载更多</span>'
    t = '<span class="grow" style="color:var(--ink-red)">后面的没加载出来</span>' if state == "fail" else f'<span class="t3 grow">已显示 {shown} 个，共 {total} 个</span>'
    return f'<div class="mk-more row g8 f12">{t}{r}</div>'


PAGED_CSS = CSS + '''
<style>
.mk-more{padding:12px 10px 4px}
.mk-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px}
.pg-cols{display:flex;gap:22px;justify-content:center;align-items:flex-start;padding:52px 40px 0}
.pg-lbl{font-size:13px;font-weight:700;text-align:center;margin-top:14px}
.pg-lbl em{display:block;font-style:normal;font-weight:500;font-size:12px;color:var(--text-3);margin-top:3px}
.pg-cols .mk-list{-webkit-mask-image:none;mask-image:none}
</style>'''

PAGED_ROWS = [
    ("Sentry 报错收单", "3 个能力", "alert", "violet"), ("值班日历", "1 处界面入口", "list", "purple"),
    ("接口文档同步", "2 个能力", "book", "teal"), ("压测报告", "4 个能力", "zap", "pink"),
    ("依赖漏洞巡检", "2 个能力", "shield", "blue"), ("灰度观察", "2 处界面入口", "check", "orange"),
    ("访问密钥轮换", "1 个能力", "key", "slate"), ("分支清理", "2 个能力", "git", "indigo"),
]


def paged_list(body, q="", counts=(142, 12, 1)):
    box = (f'<span class="f12" style="color:var(--text)">{q}</span>' if q else '<span class="f12">搜索插件、连接器、主题…</span>')
    return f'''<section class="glass pn" style="width:304px;height:700px;flex:none;padding:16px 10px 10px;display:flex;flex-direction:column">
  <div class="row" style="padding:0 8px 8px"><span class="f18 w7 grow">插件市场</span>
    <span class="btn2 sm" style="background:var(--fill);color:var(--text)">{I("plus",13,2.3)}新建插件</span></div>
  <div class="row g8" style="margin:0 6px;height:var(--ctl-sm);padding:0 10px;border-radius:var(--r-sm);background:var(--well);border:1px solid var(--hair);color:var(--text-3)">{I("search",14)}{box}</div>
  <div class="cc-seg cc-seg-sm" style="margin:10px 6px 2px;display:flex"><span class="on" style="flex:1">全部 {counts[0]}</span><span style="flex:1">已安装 {counts[1]}</span><span style="flex:1">我发布的 {counts[2]}</span></div>
  <div class="mk-list" style="display:flex;flex-direction:column">{body}</div>
</section>'''


def paged_rows(n, frm=0, on=-1):
    return "".join(row(a, b, ic(c), GR[d], "社区", "tg-n", on=(i == on)) for i, (a, b, c, d) in enumerate(PAGED_ROWS[frm:frm + n]))


def paged_col(inner, t, d):
    return f'<div>{inner}<div class="pg-lbl">{t}<em>{d}</em></div></div>'


_tail = head("社区", 128) + paged_rows(7)
_none = ('<div class="mk-center"><span class="f12" style="color:var(--ink-red)">插件没加载出来</span>'
         '<span class="cc-btn cc-btn-sm cc-btn-sec">重试</span></div>')
html = board_page("插件市场 · 分页加载 · PC", PAGED_CSS + '<div class="pg-cols">'
    + paged_col(paged_list(_tail + pager("more")), "加载更多", "组头写整组有几个，不是已加载几个")
    + paged_col(paged_list(_tail + pager("busy")), "正在加载", "已加载的照常能看能点")
    + paged_col(paged_list(_tail + pager("fail")), "没加载出来", "已加载的都留着，点重试接着来")
    + paged_col(paged_list(_none), "第一页就没加载出来", "搜索、切换分段失败时也这样")
    + "</div>")
(OUT / "pc-market-paging.html").write_text(html, encoding="utf-8")


print("ok: pc-market-sources / publish / install, onboard-pc-1-plugins")


# ============ 移动端：两张板，每张 3 台手机（1440 × 1000），外壳与样式同 gen-mobile-pages / gen-onboard-m ============
from shell_m import status  # noqa: E402

OBM = load("gen-onboard-m")  # 借它的步骤器样式（top2、bot2、kk、chp…）


def mphone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def mnav(back, title, right='<span aria-hidden="true"></span>'):
    return (f'<div class="nav"><span class="bk">{I("chevr", 20, None, "transform:rotate(180deg)")}{back}</span>'
            f'<span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{right}</div>')


MCSS = '''<style>
.mk-gh{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:var(--text-3);padding:12px 6px 6px}
.mk-gh span{min-width:18px;height:18px;padding:0 5px;border-radius:var(--r-full);background:var(--fill);font-size:11px;display:inline-flex;align-items:center;justify-content:center;color:var(--text-2)}
.mk-gh em{margin-left:auto;font-style:normal;color:var(--ink-blue);font-weight:600}
.mrow{display:flex;align-items:center;gap:11px;padding:0 12px;min-height:60px;position:relative}
.mrow+.mrow::before{content:"";position:absolute;left:59px;right:0;top:0;height:1px;background:var(--hair)}
.mrow .mi{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;color:#fff;flex:none;box-shadow:inset 0 1px 0 rgba(255,255,255,.35)}
.mbtn{height:30px;padding:0 13px;border-radius:15px;background:color-mix(in srgb,var(--blue) 13%,transparent);color:var(--ink-blue);font-size:13px;font-weight:700;display:inline-flex;align-items:center;flex:none;position:relative}
.mbtn::before{content:"";position:absolute;inset:-7px 0;min-height:var(--m-touch)}
.mdone{font-size:12.5px;font-weight:600;color:var(--text-3);display:inline-flex;align-items:center;gap:3px;flex:none}
.mfeather{-webkit-mask-image:linear-gradient(180deg,#000 82%,transparent);mask-image:linear-gradient(180deg,#000 82%,transparent);overflow:hidden}
.mwarn{border-radius:16px;padding:11px 13px;background:color-mix(in srgb,var(--orange) 12%,transparent);border:1px solid color-mix(in srgb,var(--orange) 30%,transparent)}
.minfo{border-radius:14px;padding:10px 12px;background:color-mix(in srgb,var(--blue) 9%,transparent);border:1px solid color-mix(in srgb,var(--blue) 22%,transparent);font-size:12px;line-height:1.55;color:var(--text-2);display:flex;gap:8px}
.mkv{display:flex;align-items:center;gap:8px;padding:9px 0}
.mkv+.mkv{border-top:1px solid var(--hair)}
.mopt{display:flex;gap:11px;align-items:flex-start;padding:11px 12px;border-radius:14px;border:1px solid var(--hair);background:var(--glass-2)}
.mopt+.mopt{margin-top:8px}
.mopt.on{border-color:color-mix(in srgb,var(--blue) 45%,transparent);background:color-mix(in srgb,var(--blue) 8%,transparent)}
.mopt.off{opacity:.55}
.mopt .cc-m-radio{margin-top:1px;flex:none}
.mopt b{display:block;font-size:14px;font-weight:600}
.mopt em{display:block;font-style:normal;font-size:12px;color:var(--text-3);margin-top:2px;line-height:1.45}
.mchips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.mchip{height:28px;padding:0 10px;border-radius:14px;background:var(--fill);font-size:12px;font-weight:600;color:var(--text-2);display:inline-flex;align-items:center;gap:4px}
.mchip.on{background:color-mix(in srgb,var(--blue) 13%,transparent);color:var(--ink-blue)}
.mrec{border-radius:16px;padding:12px 13px}
.mrec+.mrec{margin-top:8px}
.mrec .why{font-size:12px;color:var(--text-2);line-height:1.5;margin-top:7px}
</style>'''


def mrow(name, sub, icon, bg, badge="", right="", on=False):
    b = {"官方认证": f'<span class="tag tg-b">{I("shield", 10, 2.2)}官方认证</span>', "社区": '<span class="tag tg-n">社区</span>'}.get(badge, badge)
    st = ' style="background:color-mix(in srgb,var(--blue) 9%,transparent);border-radius:14px"' if on else ""
    return (f'<div class="mrow"{st}><span class="mi" style="background:{GR[bg]}">{I(icon, 18, 2)}</span>'
            f'<div class="col grow" style="min-width:0;gap:2px"><div class="row g6"><span class="f14 w7 ell">{name}</span>{b}</div>'
            f'<span class="f12 t3 ell">{sub}</span></div>{right}</div>')


INST = '<span class="mbtn">安装</span>'
DONE = f'<span class="mdone">{I("check", 13, 2.6)}已装</span>'
CHEV = I("chevr", 15, None, "color:var(--text-3);flex:none")


def gh(t, n, more=""):
    return f'<div class="mk-gh">{t}<span>{n}</span>' + (f"<em>{more}</em>" if more else "") + "</div>"


def m_sources():
    inner = f'''{mnav("设置", "插件市场", f'<span class="nb2 glass">{I("search", 17)}</span>')}
<div class="pad mfeather" style="height:700px">
  <div class="cc-m-seg" style="margin-top:4px"><span class="on">全部</span><span>已安装 4</span><span>我发布的 1</span></div>
  {gh("官方认证", 6, "全部 ›")}
  <div class="grp glass">
    {mrow("GitLab 集成", "同步代码、合并请求和改动", "git", "blue", "官方认证", DONE)}
    {mrow("Token 费用", "每单、每天花了多少", "zap", "pink", "官方认证", INST)}
  </div>
  {gh("本空间", 2)}
  <div class="grp glass">
    {mrow("研发看板", "平台组发布 · 本工作区可见", "list", "purple", "", DONE)}
    {mrow("质量周报", "我发布的 · 本工作区可见", "book", "teal", "", INST)}
  </div>
  {gh("分享给我", 1)}
  <div class="grp glass">{mrow("发布前检查清单", "王敏分享给「前端组」", "check", "orange", "", DONE)}</div>
  {gh("社区", 128, "全部 ›")}
  <div class="grp glass">{mrow("Sentry 报错收单", "dev-tools 团队 · 128 个团队在用", "alert", "violet", "社区", CHEV, True)}</div>
  {gh("外部市场 · 集团插件库", 5, "每天同步")}
  <div class="grp glass">{mrow("集团统一登录", "集团信息部 · 从集团插件库导入", "key", "slate", "", INST)}</div>
</div>'''
    return mphone(inner)


def m_detail():
    def kv(k, v, tag=""):
        return f'<div class="mkv"><span class="grow f13 w6">{k}{tag}</span><span class="f12 t3">{v}</span></div>'
    def tl(t, d, w):
        tg = '<span class="tag tg-o">会改东西</span>' if w else '<span class="tag tg-g">只读</span>'
        return f'<div class="mkv"><div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6">{t}</span><span class="f11 t3 ell">{d}</span></div>{tg}</div>'
    inner = f'''{mnav("插件市场", "插件详情")}
<div class="pad mfeather" style="height:620px">
  <div class="row g12" style="margin-top:4px;align-items:flex-start">
    <span class="mi" style="width:52px;height:52px;border-radius:15px;background:{GR["violet"]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I("alert", 26, 2.2)}</span>
    <div class="col grow" style="min-width:0;gap:5px"><div style="font-size:18px;font-weight:700" class="ell">Sentry 报错收单</div>
    <div class="row g6"><span class="tag tg-n">社区</span><span class="tag tg-n">v0.4.2</span><span class="f12 t3 ell">dev-tools 团队</span></div></div>
  </div>
  <div class="mwarn" style="margin-top:12px"><div class="row g6 f13 w7" style="color:var(--ink-orange)">{I("alert", 14, 2.2)}使用时数据会经过开发者的服务器</div>
  <div class="f12 t2" style="margin-top:4px;line-height:1.55">报错内容、工单标题会发到 dev-tools 团队的服务器。介意的话照部署说明自己部署一份。</div></div>
  <div class="sec2">装好后要填的配置</div>
  <div class="card2" style="padding:2px 14px">
    {kv("Sentry 地址", "本空间填")}
    {kv("访问令牌", "本人填", f'<span class="tag tg-n" style="margin-left:6px">{I("lock", 10, 2)}密文</span>')}
    {kv("要收单的项目", "本空间填")}
  </div>
  <div class="sec2">能做的事<em>整个插件一起生效</em></div>
  <div class="card2" style="padding:2px 14px">
    {tl("新报错自动建单", "同一个报错只建一张，复发追加到原单", True)}
    {tl("查报错详情", "调用栈、出现次数、影响的用户数", False)}
    {tl("修好后标记已解决", "工单发布后把报错标成已解决", True)}
  </div>
  <div class="sec2">来源</div>
  <div class="card2" style="padding:2px 14px">{kv("谁看得见", "公共目录 · 所有团队")}{kv("官方认证", "没有")}{kv("运行在", "开发者的服务器")}</div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">{I("download", 16, 2.2)}安装到本空间</button>
<div class="f11 t3" style="text-align:center">会改东西的操作每次都要人确认</div></div>'''
    return mphone(inner)


def m_install():
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="cc-m-sheet-hd"><span class="f16 w7 grow">安装「Sentry 报错收单」</span><span class="f13 t3">取消</span></div>
  <div class="flb" style="margin-top:4px">用谁的服务</div>
  <div class="mopt on"><span class="cc-m-radio is-checked"></span><div class="grow"><b>用开发者的服务</b><em>装上就能用，数据会经过 dev-tools 团队的服务器</em></div></div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>用我们自己部署的</b><em>照部署说明部署一份，填你们的地址</em></div></div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>跑在我们的执行器上</b><em>执行器照部署说明把服务起在那台机器上</em></div></div>
  <div class="flb">Sentry 地址<span style="color:var(--ink-red);margin-left:3px">*</span><span class="t3" style="font-weight:400;margin-left:6px">本空间填，全空间共用</span></div>
  <div class="cc-m-input is-focus mono" style="font-size:13.5px">https://sentry.tita.cloud<span class="cur"></span></div>
  <div class="flb">要收单的项目</div>
  <div class="mchips" style="margin-top:0"><span class="mchip on">demo-web</span><span class="mchip on">demo-api</span><span class="mchip">{I("plus", 12, 2.2)}添加</span></div>
  <div class="minfo" style="margin-top:12px">{I("key", 14, 2, "color:var(--ink-blue);flex:none;margin-top:2px")}<span>访问令牌每人自己填：装好后在插件设置里填，只有本人能用。</span></div>
  <div class="flb">谁能用上</div>
  <div class="cc-m-select"><span class="cc-sel-val">替这些人装好</span><span class="cc-sel-sub">前端组、测试组</span><span class="cc-sel-caret">{I("chevd", 14)}</span></div>
  <div class="f11 t3" style="margin:7px 2px 0;line-height:1.5">插件要「读工单和报错、建工单、改工单状态」，不会自动给已有角色</div>
  <button class="bigbtn" style="margin-top:14px;background:var(--btn-pri-bg);color:#fff">{I("download", 16, 2.2)}安装</button>
</div>'''
    return mphone(f'{mnav("插件市场", "插件详情")}<div class="pad" style="opacity:.9">{gh("社区", 128)}</div>', sheet)


def m_onboard():
    def rec(name, icon, bg, why, done=False):
        btn = (f'<span class="mdone" style="color:var(--ink-green)">{I("check", 13, 2.6)}已装上 · 撤销</span>' if done else INST)
        bd = ' style="border:1px solid color-mix(in srgb,var(--green) 40%,transparent)"' if done else ""
        return (f'<div class="mrec glass"{bd}><div class="row g8"><span class="mi" style="width:34px;height:34px;border-radius:10px;background:{GR[bg]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I(icon, 17, 2)}</span>'
                f'<div class="col grow" style="gap:2px;min-width:0"><span class="f14 w7 ell">{name}</span><span class="tag tg-b" style="align-self:flex-start">{I("shield", 10, 2.2)}官方认证</span></div>{btn}</div>'
                f'<div class="why">{why}</div></div>')
    inner = f'''<div class="top2">
  <div class="row" style="min-height:var(--m-nav-h)"><span class="row g4 lnk f15" style="min-height:var(--m-touch)">{I("chevr", 18, None, "transform:rotate(180deg)")}步骤</span><span class="grow"></span><span class="f13 t3">1 / 4</span></div>
  <div class="kk" style="margin-top:6px">第 1 步 · 连接器与鉴权</div>
  <div class="ttl" style="font-size:20px;margin-top:4px;font-weight:800">先接通代码来源，再挑插件</div>
  <div class="row g8 card2" style="margin-top:12px;padding:10px 12px"><span class="mi" style="width:30px;height:30px;border-radius:9px;background:{GR["slate"]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I("git", 15, 2)}</span>
    <div class="col grow" style="gap:1px;min-width:0"><span class="f14 w6">公司代码仓库</span><span class="f11 t3 mono ell">git.tita.cloud · 2 个仓库</span></div><span class="okt">{I("check", 12, 3)}已连通</span></div>
  <div class="row" style="margin:14px 2px 8px"><span class="f13 w7 grow">推荐装的插件<span class="chp c-n" style="margin-left:6px">可选 · 可跳过</span></span><span class="f12 lnk">看全部 ›</span></div>
  {rec("GitLab 集成", "git", "blue", "你们的仓库地址是 <b>GitLab</b>。装上后能自动开合并请求、同步改动")}
  {rec("Jira 集成", "inbox", "indigo", "想让 Jira 里的 Bug 自动进来就装；不装也能说一句就修、用表单收单")}
  {rec("紧急回滚（Apollo）", "undo", "red", "你们发布用 <b>Apollo</b>。正式环境出问题时一键回到上一个版本", True)}
  <div class="f12 t3" style="margin:10px 2px 0;line-height:1.5">默认什么都不装，不装插件也能修单、审核、发布。</div>
</div>
<div class="bot2"><button class="bigbtn pri" style="flex:1">下一步：授权项目与代码{I("chevr", 16, 2.4)}</button></div>'''
    return mphone(inner)


def m_publish():
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="cc-m-sheet-hd"><span class="f16 w7 grow">发布「质量周报」</span><span class="tag tg-n">1.1.0</span></div>
  <div class="row" style="margin:2px 2px 8px"><span class="f12 w6 t2 grow">谁看得见</span><span class="f11 t3">不用审批，随时可以改或收回</span></div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>仅自己</b><em>只有你看得到，先自己装上试</em></div></div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>指定的人或部门</b><em>点名的人在「分享给我」里看到</em></div></div>
  <div class="mopt on"><span class="cc-m-radio is-checked"></span><div class="grow"><b>本工作区</b><em>本空间所有人在「本空间」里看到</em></div></div>
  <div class="mopt off"><span class="cc-m-radio"></span><div class="grow"><b>公共目录<span class="tag tg-n" style="margin-left:6px;vertical-align:1px">{I("lock", 10, 2)}要权限</span></b><em>所有团队都看得到。插件里不带你们的数据和账号</em></div></div>
  <div class="flb">这一版改了什么</div>
  <div class="fld" style="font-size:13px">加了按项目筛选；周报里多一栏「复测打回次数」。</div>
  <div class="minfo" style="margin-top:10px">{I("refresh", 14, 2, "color:var(--ink-blue);flex:none;margin-top:2px")}<span>这一版多要了 1 个要连的地址，装了的空间会收到升级提示，管理员复核后才生效。</span></div>
  <button class="bigbtn" style="margin-top:14px;background:var(--btn-pri-bg);color:#fff">{I("send", 16, 2.2)}发布</button>
</div>'''
    back = f'''{mnav("插件市场", "我发布的")}<div class="pad"><div class="grp glass" style="margin-top:6px">{mrow("质量周报", "1.0.0 · 本工作区 · 6 个人装了", "book", "teal")}</div></div>'''
    return mphone(back, sheet)


def m_policy():
    inner = f'''{mnav("插件详情", "谁能用上")}
<div class="pad">
  <div class="row g12" style="margin-top:4px"><span class="mi" style="width:40px;height:40px;border-radius:12px;background:{GR["pink"]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I("zap", 20, 2)}</span>
  <div class="col grow" style="gap:3px"><span class="f16 w7">Token 费用</span><span class="tag tg-b" style="align-self:flex-start">{I("shield", 10, 2.2)}官方认证</span></div></div>
  <div class="sec2">装进本空间后</div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>成员自己在市场里装</b><em>谁要用谁装，装了只对自己生效</em></div></div>
  <div class="mopt on"><span class="cc-m-radio is-checked"></span><div class="grow"><b>替这些人装好</b><em>选中的角色或部门打开就有，不用各自装</em>
    <div class="mchips"><span class="mchip on">{I("users", 12, 2)}前端组</span><span class="mchip on">{I("users", 12, 2)}测试组</span><span class="mchip on">{I("user", 12, 2)}管理员</span><span class="mchip">{I("plus", 12, 2.2)}添加</span></div></div></div>
  <div class="sec2">它要的权限<em>不会自动给已有角色</em></div>
  <div class="card2" style="padding:2px 14px">
    <div class="mkv"><span class="grow f13 w6">看工单的花费</span><span class="f12 t3">只读</span></div>
    <div class="mkv"><span class="grow f13 w6">改模型单价</span><span class="f12 t3">会改东西</span></div>
  </div>
  <div class="f12 t3" style="margin:8px 2px 0;line-height:1.5">在「成员与身份 → 角色与权限」里给角色勾上后才能用。</div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">保存</button></div>'''
    return mphone(inner)


def mtag(t, tone):
    return f'<span class="tag tg-{tone}" style="flex:none">{t}</span>'


def m_states():
    """已安装分段：手机上也要看到 PC 能看到的状态（已停用、待批准、可升级），处理到电脑上。"""
    inner = f'''{mnav("设置", "插件市场", f'<span class="nb2 glass">{I("search", 17)}</span>')}
<div class="pad mfeather" style="height:700px">
  <div class="cc-m-seg" style="margin-top:4px"><span>全部</span><span class="on">已安装 4</span><span>我发布的 1</span></div>
  {gh("官方认证", 2)}
  <div class="grp glass">
    {mrow("GitLab 集成", "同步代码、合并请求和改动", "git", "blue", "官方认证", mtag("可升级", "o"))}
    {mrow("Token 费用", "每单、每天花了多少", "zap", "pink", "官方认证", mtag("待批准", "o"))}
  </div>
  {gh("本空间", 1)}
  <div class="grp glass">{mrow("研发看板", "平台组发布 · 本工作区可见", "list", "purple", "", mtag("已停用", "n"))}</div>
  {gh("分享给我", 1)}
  <div class="grp glass">{mrow("发布前检查清单", "王敏分享给「前端组」", "check", "orange", "", DONE)}</div>
  <div class="f12 t3" style="margin:12px 6px 0;line-height:1.55">升级、批准新要的权限、启用停用，到电脑上做。</div>
</div>'''
    return mphone(inner)


def m_detail_states():
    """详情：可升级、待批准各一块提示，写清在电脑上处理；作者托管的提示里能看部署说明。"""
    def kv(k, v):
        return f'<div class="mkv"><span class="grow f13 w6">{k}</span><span class="f12 t3">{v}</span></div>'
    inner = f'''{mnav("插件市场", "插件详情")}
<div class="pad mfeather" style="height:640px">
  <div class="row g12" style="margin-top:4px;align-items:flex-start">
    <span class="mi" style="width:52px;height:52px;border-radius:15px;background:{GR["violet"]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I("alert", 26, 2.2)}</span>
    <div class="col grow" style="min-width:0;gap:5px"><div style="font-size:18px;font-weight:700" class="ell">Sentry 报错收单</div>
    <div class="row g6"><span class="tag tg-n">社区</span><span class="tag tg-n">v0.4.2</span><span class="f12 t3 ell">已安装 · 启用中</span></div></div>
  </div>
  <div class="minfo" style="margin-top:12px">{I("download", 14, 2.2, "color:var(--ink-blue);flex:none;margin-top:2px")}<div class="col" style="gap:2px"><b class="f13" style="color:var(--text)">有新版本 v0.5.0</b><span>到电脑上的插件市场升级，先看这一版改了什么。</span></div></div>
  <div class="mwarn" style="margin-top:8px"><div class="row g6 f13 w7" style="color:var(--ink-orange)">{I("shield", 14, 2.2)}新要的 2 项还没批准</div>
  <div class="f12 t2" style="margin-top:4px;line-height:1.55">一个访问范围、一个权限，批准之前用到它们的地方用不了。管理员到电脑上批准。</div></div>
  <div class="mwarn" style="margin-top:8px"><div class="row g6 f13 w7" style="color:var(--ink-orange)">{I("alert", 14, 2.2)}使用时数据会经过开发者的服务器</div>
  <div class="f12 t2" style="margin-top:4px;line-height:1.55">报错内容、工单标题会发到 dev-tools 团队的服务器。介意的话照部署说明自己部署一份。<span style="color:var(--ink-blue);font-weight:600"> 看部署说明 ›</span></div></div>
  <div class="sec2">谁能用上</div>
  <div class="card2" style="padding:2px 14px">{kv("替这些人装好", "前端组、测试组")}<div class="mkv"><span class="grow f13" style="color:var(--ink-green);font-weight:600">你能用</span></div></div>
  <div class="sec2">来源</div>
  <div class="card2" style="padding:2px 14px">{kv("谁看得见", "公共目录 · 所有团队")}{kv("官方认证", "没有")}{kv("运行在", "开发者的服务器")}</div>
</div>'''
    return mphone(inner)


def m_deploy():
    """部署说明（只读）：从详情的提示、安装面板「用我们自己部署的」打开，内容同 PC 的部署说明弹窗。"""
    def env(name, desc, secret=False):
        lock = f'<span class="tag tg-n">{I("lock", 10, 2)}密文</span>' if secret else ""
        return (f'<div class="mkv" style="align-items:flex-start"><div class="col grow" style="gap:2px;min-width:0">'
                f'<span class="row g6"><span class="mono f12 w6">{name}</span>{lock}</span><span class="f11 t3">{desc}</span></div></div>')
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="cc-m-sheet-hd"><span class="f16 w7 grow">「Sentry 报错收单」的部署说明</span></div>
  <div class="card2" style="padding:2px 14px;margin-top:4px">
    <div class="mkv"><span class="f13 t2" style="flex:none">运行</span><span class="grow mono f12 ell" style="text-align:right">docker run -p 8080:8080 devtools/sentry-intake</span></div>
    <div class="mkv"><span class="f13 t2 grow">端口</span><span class="mono f12">8080</span></div>
    <div class="mkv"><span class="f13 t2 grow">要连外面的</span><span class="mono f12">sentry.io</span></div>
  </div>
  <div class="flb">环境变量</div>
  <div class="card2" style="padding:2px 14px">
    {env("SENTRY_URL", "你们的 Sentry 地址")}
    {env("SENTRY_TOKEN", "能读事件的访问令牌", True)}
    {env("CC_SERVICE_TOKEN", "装的时候填的服务令牌，两边一致", True)}
  </div>
  <div class="f12 t2" style="margin:10px 2px 0;line-height:1.55">一台 1 核 1G 的机器就够，数据只存在你们自己的服务器上。</div>
  <div class="f12 t3" style="margin:8px 2px 0;line-height:1.55">部署好后，安装时选「用我们自己部署的」，填上它的地址。</div>
  <button class="bigbtn" style="margin-top:14px;background:var(--fill);color:var(--text)">知道了</button>
</div>'''
    return mphone(f'{mnav("插件市场", "插件详情")}<div class="pad" style="opacity:.9"></div>', sheet)


def m_install_exec():
    """安装 · 跑在我们的执行器上：选哪台执行器，填部署说明里列的启动值，加密后只交给那台执行器。"""
    def env(label, key, val, secret=False):
        lock = f'<span class="tag tg-n" style="margin-left:6px">{I("lock", 10, 2)}密文</span>' if secret else ""
        return (f'<div class="flb" style="display:flex;align-items:center">{label}<span style="color:var(--ink-red);margin-left:3px">*</span>'
                f'<span class="mono t3" style="font-weight:400;margin-left:6px;font-size:11px">{key}</span>{lock}</div><div class="cc-m-input mono" style="font-size:13.5px">{val}</div>')
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="cc-m-sheet-hd"><span class="f16 w7 grow">安装「Sentry 报错收单」</span><span class="f13 t3">取消</span></div>
  <div class="flb" style="margin-top:4px">用谁的服务</div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>用开发者的服务</b><em>装上就能用，数据会经过 dev-tools 团队的服务器</em></div></div>
  <div class="mopt"><span class="cc-m-radio"></span><div class="grow"><b>用我们自己部署的</b><em>照部署说明部署一份，填你们的地址</em></div></div>
  <div class="mopt on"><span class="cc-m-radio is-checked"></span><div class="grow"><b>跑在我们的执行器上</b><em>不用另找服务器、不用开端口，数据不出机器</em>
    <div class="cc-m-select" style="margin-top:8px"><span class="cc-sel-val row g6"><span class="cc-dot" style="background:var(--green)"></span>测试组构建机</span><span class="cc-sel-sub">在线</span><span class="cc-sel-caret">{I("chevd", 14)}</span></div></div></div>
  {env("你们的 Sentry 地址", "SENTRY_URL", "https://sentry.tita.cloud")}
  {env("能读事件的访问令牌", "SENTRY_TOKEN", "••••••••••••••••", True)}
  <div class="flb">服务要连外面的</div>
  <div class="mchips" style="margin-top:0"><span class="mchip mono">{I("lock", 11, 2.4)}sentry.io</span><span class="mchip on mono">sentry.tita.cloud</span><span class="mchip">{I("plus", 12, 2.4)}加一个</span></div>
  <div class="minfo" style="margin-top:12px">{I("lock", 14, 2, "color:var(--ink-blue);flex:none;margin-top:2px")}<span>密钥只交给这台执行器；服务只能连上面的地址</span></div>
  <button class="bigbtn" style="margin-top:14px;background:var(--btn-pri-bg);color:#fff">{I("download", 16, 2.2)}安装</button>
</div>'''
    return mphone(f'{mnav("插件市场", "插件详情")}<div class="pad" style="opacity:.9">{gh("社区", 128)}</div>', sheet)


def m_states_exec():
    """已安装：跑在执行器上的插件标服务状态（运行中、启动中、启动失败、执行器离线），其余照旧。"""
    srch = f'<span class="nb2 glass">{I("search", 17)}</span>'
    inner = f'''{mnav("设置", "插件市场", srch)}
<div class="pad mfeather" style="height:700px">
  <div class="cc-m-seg" style="margin-top:4px"><span>全部</span><span class="on">已安装 6</span><span>我发布的 1</span></div>
  {gh("跑在我们的执行器上", 4)}
  <div class="grp glass">
    {mrow("Sentry 报错收单", "测试组构建机", "alert", "violet", "", mtag("启动失败", "r"))}
    {mrow("集团统一登录", "办公室 Mac mini", "key", "slate", "", mtag("执行器离线", "n"))}
    {mrow("质量周报", "测试组构建机", "book", "teal", "", mtag("启动中", "b"))}
    {mrow("发布前检查清单", "测试组构建机", "check", "orange", "", mtag("运行中", "g"))}
  </div>
  {gh("官方认证", 2)}
  <div class="grp glass">
    {mrow("GitLab 集成", "同步代码、合并请求和改动", "git", "blue", "官方认证", DONE)}
    {mrow("Token 费用", "每单、每天花了多少", "zap", "pink", "官方认证", DONE)}
  </div>
  <div class="f12 t3" style="margin:12px 6px 0;line-height:1.55">改启动要填的值、换执行器，到电脑上做。</div>
</div>'''
    return mphone(inner)


def m_detail_exec():
    """详情 · 执行器离线：写清跑在哪台执行器、现在用不了、连上后自动恢复。"""
    def kv(k, v):
        return f'<div class="mkv"><span class="grow f13 w6">{k}</span><span class="f12 t3">{v}</span></div>'
    inner = f'''{mnav("插件市场", "插件详情")}
<div class="pad mfeather" style="height:640px">
  <div class="row g12" style="margin-top:4px;align-items:flex-start">
    <span class="mi" style="width:52px;height:52px;border-radius:15px;background:{GR["slate"]};display:flex;align-items:center;justify-content:center;color:#fff;flex:none">{I("key", 26, 2.2)}</span>
    <div class="col grow" style="min-width:0;gap:5px"><div style="font-size:18px;font-weight:700" class="ell">集团统一登录</div>
    <div class="row g6"><span class="tag tg-n">集团插件库</span><span class="tag tg-n">v2.1.0</span><span class="f12 t3 ell">已安装 · 启用中</span></div></div>
  </div>
  <div class="mwarn" style="margin-top:12px"><div class="row g6 f13 w7" style="color:var(--ink-orange)">{I("monitor", 14, 2.2)}办公室 Mac mini 离线了</div>
  <div class="f12 t2" style="margin-top:4px;line-height:1.55">服务跑在它上面，用到这个插件的地方暂时用不了；连上后自动恢复，换一台到电脑上改。</div></div>
  <div class="sec2">运行在</div>
  <div class="card2" style="padding:2px 14px">{kv("执行器", "办公室 Mac mini")}{kv("服务状态", "执行器离线")}{kv("最后在线", "今天 09:42")}</div>
  <div class="sec2">谁能用上</div>
  <div class="card2" style="padding:2px 14px">{kv("替这些人装好", "全空间")}<div class="mkv"><span class="grow f13" style="color:var(--ink-green);font-weight:600">你能用</span></div></div>
</div>'''
    return mphone(inner)


# ---------- 移动端 · AI 同事出网（AC4d-3c）：手机只看不改，规则和上限到电脑上改；状态和 PC 一样 ----------
def m_egress():
    """设置 · 全局 AI · AI 同事出网：四种电脑各放什么、规则只读列表、上传上限、这周数字。"""
    def kv(k, v, c=""):
        st = f' style="color:{c}"' if c else ""
        return f'<div class="mkv"><span class="grow f13 t2">{k}</span><span class="f13 w6"{st}>{v}</span></div>'

    def rule(host, path, sub, rw, key=""):
        k = f'<span class="tag tg-n" style="color:var(--ink-purple)">{I("key", 10, 2.2)}{key}</span>' if key else ""
        t = mtag("能改", "o") if rw else mtag("只读", "n")
        return (f'<div class="mrow" style="min-height:56px"><div class="col grow" style="min-width:0;gap:3px">'
                f'<span class="mono f13 w6 ell">{host}<span class="t3" style="font-weight:500">{path}</span></span>'
                f'<span class="row g6" style="min-width:0">{t}{k}<span class="f12 t3 ell">{sub}</span></span></div>{CHEV}</div>')
    inner = f'''{mnav("全局 AI", "AI 同事出网")}
<div class="pad mfeather" style="height:700px">
  <div class="card2" style="padding:2px 14px;margin-top:4px">
    {kv("验证环境", "什么都不放", "var(--ink-red)")}{kv("任务工作区", "只放规则和测试环境", "var(--ink-blue)")}{kv("草稿沙箱", "只放下面的规则", "var(--ink-blue)")}{kv("个人电脑", "公网都能连", "var(--ink-green)")}</div>
  <div class="sec2">出网规则 · 5 条</div>
  <div class="grp glass">
    {rule("registry.npmjs.org", "/", "任务工作区、草稿沙箱", False)}
    {rule("npm.company.com", "/api/npm/", "三种电脑", False, "NPM_TOKEN")}
    {rule("sentry.company.com", "/api/0/", "任务工作区", False, "SENTRY_TOKEN")}
    {rule("test.company.com:8443", "/v2/", "任务工作区", True, "TEST_API_KEY")}
    {rule("pypi.org", "/simple/", "任务工作区、草稿沙箱", False)}
  </div>
  <div class="card2" style="padding:2px 14px;margin-top:10px">{kv("一次最多上传", "20 MB")}{kv("这周换上真的密钥", "312 次")}<div class="mkv"><span class="grow f13 t2">这周拦下</span><span class="f13 w6" style="color:var(--ink-red)">9 次</span>{CHEV}</div></div>
  <div class="f12 t3" style="margin:12px 6px 0;line-height:1.55">加规则、填密钥、改上限，到电脑上做。</div>
</div>'''
    return mphone(inner)


def m_egress_log():
    """出网记录：换上密钥和拦下的混在一起，分段筛；拦下的写原因和哪台电脑。"""
    def rec(icon, c, what, target, where_, when):
        return (f'<div class="mrow" style="min-height:72px;align-items:flex-start;padding-top:11px;padding-bottom:11px">'
                f'<span style="display:flex;color:{c};margin-top:2px;flex:none">{I(icon, 15, 2.4)}</span>'
                f'<div class="col grow" style="min-width:0;gap:3px"><div class="row g6"><span class="f14 w6 grow ell">{what}</span><span class="f12 t3" style="flex:none">{when}</span></div>'
                f'<span class="mono f12 t2 ell">{target}</span><span class="f12 t3 ell">{where_}</span></div></div>')
    R, P = "var(--ink-red)", "var(--ink-purple)"
    inner = f'''{mnav("AI 同事出网", "出网记录")}
<div class="pad mfeather" style="height:700px">
  <div class="cc-m-seg" style="margin-top:4px"><span class="on">全部 126</span><span>换上密钥 112</span><span>拦下 14</span></div>
  <div class="grp glass" style="margin-top:12px">
    {rec("key", P, "换上 NPM_TOKEN", "npm.company.com/api/npm/@company/ui", "TK-20833 的任务工作区", "11:20")}
    {rec("x", R, "出网规则里没有这个地址", "pastebin.com/raw/8f2k", "林某的草稿沙箱", "10:02")}
    {rec("x", R, "这条规则只能读，不能改", "PUT sentry.company.com/api/0/…", "TK-20833 的任务工作区", "昨天")}
    {rec("x", R, "上传超过了上限", "test.company.com:8443/v2/orders/import", "要传 86 MB · TK-20855 的任务工作区", "昨天")}
    {rec("x", R, "密钥只能发往它那条规则的地址", "webhook.site/3a1c", "真的密钥没发出去 · 林某的草稿沙箱", "12-12")}
    {rec("x", R, "云主机元数据地址一律不能连", "169.254.169.254/latest/meta-data/", "复测 TK-20855 的验证环境", "12-11")}
  </div>
</div>'''
    return mphone(inner)


def m_egress_rule():
    """一条规则（只读）：放哪些请求、用在哪、带哪个密钥；改到电脑上。"""
    def kv(k, v, mono=False):
        return f'<div class="mkv"><span class="f13 t2" style="flex:none">{k}</span><span class="grow{" mono" if mono else ""} f13 w6" style="text-align:right">{v}</span></div>'
    inner = f'''{mnav("AI 同事出网", "出网规则")}
<div class="pad">
  <div class="mono" style="font-size:17px;font-weight:700;margin:6px 4px 2px">test.company.com:8443<span class="t3" style="font-weight:500">/v2/</span></div>
  <div class="f12 t3" style="margin:0 4px">测试环境的订单接口</div>
  <div class="sec2">放哪些请求</div>
  <div class="card2" style="padding:2px 14px">{kv("地址", "test.company.com:8443", True)}{kv("路径开头", "/v2/", True)}{kv("请求", "能改")}{kv("用在", "任务工作区")}</div>
  <div class="mwarn" style="margin-top:10px"><div class="f12 t2" style="line-height:1.55">能改：AI 同事能往这个地址提交、修改、删除东西。</div></div>
  <div class="sec2">带密钥</div>
  <div class="card2" style="padding:2px 14px">{kv("变量名", "TEST_API_KEY", True)}{kv("谁填的", "周某 12-11")}{kv("这周换上", "27 次")}</div>
  <div class="minfo" style="margin-top:10px">{I("lock", 14, 2, "color:var(--ink-blue);flex:none;margin-top:2px")}<span>电脑里只拿到替身，发往这条规则的地址时才换成真的。改规则、换密钥到电脑上做。</span></div>
</div>'''
    return mphone(inner)


MP_ROWS = [("Sentry 报错收单", "3 个能力", "alert", "violet"), ("值班日历", "1 处界面入口", "list", "purple"),
           ("接口文档同步", "2 个能力", "book", "teal"), ("压测报告", "4 个能力", "zap", "pink"),
           ("依赖漏洞巡检", "2 个能力", "shield", "blue"), ("灰度观察", "2 处界面入口", "check", "orange"),
           ("访问密钥轮换", "1 个能力", "key", "slate")]


def m_paged(state):
    """市场列表翻到已加载的末尾：加载更多 / 正在加载 / 没加载出来。"""
    def fn():
        srch = f'<span class="nb2 glass">{I("search", 17)}</span>'
        btn = 'class="bigbtn" style="margin-top:8px;background:var(--fill);color:var(--text)"'
        foot = {
            "more": f'<div class="f12 t3" style="text-align:center">已显示 50 个，共 142 个</div><button {btn}>加载更多</button>',
            "busy": f'<div class="f12 t3" style="text-align:center">已显示 50 个，共 142 个</div><button {btn}><span class="cc-spinner"></span>正在加载</button>',
            "fail": f'<div class="f12" style="text-align:center;color:var(--ink-red)">后面的没加载出来</div><button {btn}>重试</button>',
        }[state]
        rows = "".join(mrow(a, b, c, d, "社区", CHEV) for a, b, c, d in MP_ROWS)
        return mphone(f'''{mnav("设置", "插件市场", srch)}
<div class="pad" style="height:700px;overflow:hidden">
  <div class="cc-m-seg" style="margin-top:4px"><span class="on">全部</span><span>已安装 12</span><span>我发布的 1</span></div>
  {gh("社区", 128)}
  <div class="grp glass">{rows}</div>
  <div style="padding:14px 0 0">{foot}</div>
</div>''')
    return fn


def mboard(title, phones):
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<style>{OBM.STYLE.replace(".board{width:1880px;gap:44px}", "")}</style>{MCSS}
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


MB = {
    "m-plugin-dist.html": ("移动端 · 插件市场按来源", [(m_sources, "插件市场", "按来源分组，标官方认证 / 社区"), (m_detail, "插件详情", "数据会经过开发者的服务器"), (m_install, "安装", "选服务、填本空间配置、谁能用上")]),
    "m-plugin-dist2.html": ("移动端 · 插件推荐、发布与安装策略", [(m_onboard, "首次使用 · 推荐插件", "一键装，可跳过"), (m_publish, "发布", "谁看得见：四档"), (m_policy, "谁能用上", "管理员按角色或部门装好")]),
    "m-plugin-dist3.html": ("移动端 · 插件状态与部署说明", [(m_states, "已安装的状态", "可升级、待批准、已停用"), (m_detail_states, "详情里的状态", "处理到电脑上，部署说明能看"), (m_deploy, "部署说明", "只读，内容同电脑")]),
    "m-egress.html": ("移动端 · AI 同事出网", [(m_egress, "设置 · 全局 AI · AI 同事出网", "四种电脑各放什么，规则只看不改"), (m_egress_log, "出网记录", "换上密钥和拦下的，写原因"), (m_egress_rule, "一条规则", "带哪个密钥，改到电脑上")]),
    "m-market-paging.html": ("移动端 · 插件市场分页加载", [(m_paged("more"), "加载更多", "组头写整组有几个"), (m_paged("busy"), "正在加载", "已加载的照常能点"), (m_paged("fail"), "没加载出来", "已加载的留着，点重试接着来")]),
    "m-plugin-dist4.html": ("移动端 · 插件跑在我们的执行器上", [(m_install_exec, "安装 · 跑在执行器上", "选执行器，填启动值"), (m_states_exec, "已安装的服务状态", "运行中、启动中、启动失败、执行器离线"), (m_detail_exec, "详情 · 执行器离线", "连上后自动恢复，换执行器到电脑上")]),
}
for fn, (t, ph) in MB.items():
    (OUT / fn).write_text(mboard(t, ph), encoding="utf-8")
    print("→", OUT / fn)
