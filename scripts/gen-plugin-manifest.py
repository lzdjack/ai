#!/usr/bin/env python3
"""插件清单设计图（M2w-2，`06` §12.7 第 2、7、8 条；第 4～6 张 M2v-4 补，§12.6 第 4、5 条），六张：
1. 登记表单改成清单编辑器：没为云匠写清单的普通 MCP 服务生成草稿清单，工具一律当会改东西，市场里标「未声明清单」。
2. 安装时逐项同意密钥：每个密钥写明用途，勾了才发给开发者的服务；密钥只发给存入时的服务地址。
3. 刷新出新版本要复核：新要的数据、事件、密钥、能力，和改标只读的，管理员同意才生效；其余随新版本生效。
4. 接入表单里写「别的团队怎么用」：能不能用我们的服务，能不能照部署说明自己部署。
5. 跑在执行器上的插件，新版本启动要多填几项：升级窗口里先填，填好才能升。
6. 已装插件的调用上限：右栏一张卡，点「改」弹小窗口。
复用 gen-plugin-dist.py 的按来源市场、抽屉和样式，shell_pc.py 的外壳。
用法：python3 scripts/gen-plugin-manifest.py
"""
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import page, I  # noqa: E402


def load(fn):
    spec = importlib.util.spec_from_file_location(fn.replace("-", "_"), ROOT / "scripts" / f"{fn}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


PD = load("gen-plugin-dist")
GR = PD.GR

MCSS = '''<style>
.mf-tool{display:flex;align-items:flex-start;gap:10px;padding:9px 0}
.mf-tool+.mf-tool{border-top:1px solid var(--hair)}
.mf-tool .tag{margin-top:1px}
.cc-drawer-bd>.flab{margin:6px 0 -4px}
.mf-none{display:flex;gap:10px;align-items:flex-start;padding:11px 14px;border-radius:14px;border:1.5px dashed color-mix(in srgb,var(--text) 16%,transparent);color:var(--text-2)}
.pick{display:flex;align-items:center;gap:10px;padding:9px 12px;border-radius:12px;border:1px solid var(--hair)}
.pick.on{border-color:color-mix(in srgb,var(--blue) 45%,transparent);background:color-mix(in srgb,var(--blue) 7%,transparent)}
.sec-row{display:flex;gap:10px;align-items:flex-start;padding:10px 0}
.sec-row+.sec-row{border-top:1px solid var(--hair)}
.sec-row .cc-checkbox{margin-top:2px;flex:none}
.chg{display:flex;gap:12px;align-items:flex-start;padding:10px 0}
.chg+.chg{border-top:1px solid var(--hair)}
.chg>.tag{width:78px;justify-content:center;flex:none;margin-top:1px}
.pw{display:flex;align-items:center;height:var(--ctl-sm);padding:0 10px;border-radius:var(--r-sm);background:var(--glass-2);border:1px solid var(--border-ctl);font-size:13px;letter-spacing:2px;color:var(--text-2);margin-top:7px;width:260px}
</style>'''

# 左栏：「本空间」里多一个登记过、没有清单的插件，标「未声明清单」
UNDECLARED = '<span class="tag tg-o">未声明清单</span>'
left = PD.left.replace(
    f'{PD.head("本空间", 2)}',
    f'{PD.head("本空间", 3)}'
    + PD.row("工时系统", "王敏接入 · 本工作区可见", PD.ic("clock"), GR["orange"]).replace(
        '<span class="f13 w6 ell grow">工时系统</span>', f'<span class="f13 w6 ell grow">工时系统</span>{UNDECLARED}', 1),
    1)


def field(label, value, mono=False):
    v = f'<span class="mono grow">{value}</span>' if mono else value
    return f'<div class="grow" style="min-width:0"><div class="flab" style="margin:0 0 7px">{label}</div><div class="inbox">{v}</div></div>'


def tool(name, desc, said_read=False):
    said = '<span class="t3"> · 服务标了只读</span>' if said_read else ""
    return (f'<div class="mf-tool"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{name}</span>'
            f'<span class="f12 t3 ell">{desc}{said}</span></div><span class="tag tg-o">会改东西 · 每次要人确认</span></div>')


def p_draft():
    icon = f'<span class="mk-ic" style="width:20px;height:20px;border-radius:6px;background:{GR["purple"]}">{I("list",12,2.2,"color:#fff")}</span><span style="margin-left:8px">审批</span>'
    body = f'''<div class="row g10"><div class="cc-seg cc-seg-sm" style="width:200px;display:flex"><span class="on" style="flex:1">填表</span><span style="flex:1">清单原文</span></div>
    <span class="f12 t3 grow" style="text-align:right">表单只帮你写清单，两边改的是同一份</span></div>
  <div class="row">{field("服务地址","https://mcp.company.com/approval",True)}</div>
  <div class="cc-banner cc-banner-warn" style="align-items:flex-start">{I("alert",15,2.3,"margin-top:1px;flex:none")}<div class="col grow" style="gap:3px"><b>连上了，但服务没有提供云匠插件清单</b><span class="f12" style="line-height:1.6">按它的 4 项能力生成了草稿清单，确认后存下。作者以后补上清单，重新连接就按清单来。</span></div><span class="lnk w6 f12" style="flex:none;margin-top:1px">重新连</span></div>
  <div class="row g12">{field("名称","研发审批系统")}{field("图标与颜色",icon)}</div>
  <div class="row g12">{field("谁登录","每人用自己的账号")}{field("怎么登录","访问令牌")}{field("放在哪","流程节点和工单按钮")}</div>
  <div class="flab">它能做的事<span>没有清单时一律当会改东西，服务标的「只读」不采信</span></div>
  <div>{tool("查审批单","按单号查状态和审批人",True)}{tool("列出待我审批","只返回当前操作人的",True)}{tool("提交审批","从工单里发起一张审批单")}{tool("删除审批单","删掉一张还没审批的单")}</div>
  <div class="flab">能用云匠的哪些数据</div>
  <div class="mf-none">{I("lock",15,2.2,"flex:none;margin-top:2px;color:var(--text-3)")}<span class="f12" style="line-height:1.6">没有清单的插件读不了云匠的数据，也收不到工单的动静；要用请作者写进清单。</span></div>'''
    foot = f'<span class="f12 t3 grow">接入后在「本空间」里，标「未声明清单」</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}接入</button>'
    dr = PD.drawer("link", GR["purple"], "接入 MCP 服务", "把公司已有的系统接进来，按钮和流程都能用", body, foot, UNDECLARED, w=640)
    return page("插件市场 · 接入 MCP · 草稿清单 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + left + PD.main + PD.right + dr)


def secret(name, who, whotag, use, on=True, value=False, note=""):
    pw = '<div class="pw">••••••••••••••••</div>' if value else ""
    nt = f'<span class="f12 t3" style="line-height:1.55">{note}</span>' if note else ""
    return (f'<div class="sec-row"><span class="cc-checkbox{" is-checked" if on else ""}">{I("check",12,3) if on else ""}</span><div class="col grow" style="min-width:0;gap:3px">'
            f'<div class="row g6"><span class="f13 w6">{name}</span><span class="tag tg-n">{I("lock",11,2.4)}密文</span><span class="tag {whotag}">{who}</span></div>'
            f'<span class="f12 t2" style="line-height:1.55">用途：{use}</span>{nt}{pw}</div></div>')


def p_secrets():
    pick = lambda t, d, on: (f'<div class="pick{" on" if on else ""}"><span class="cc-radio{" is-checked" if on else ""}"></span>'
                             f'<span class="f13 w6" style="flex:none">{t}</span><span class="f12 t3 grow ell">{d}</span></div>')
    body = f'''<div class="flab">用谁的服务</div>
  {pick("用开发者的服务", "sentry-mcp.devtools.io · dev-tools 团队", True)}
  {pick("用我们自己部署的", "照作者的部署说明部署一份，填你们的地址", False)}
  {pick("跑在我们的执行器上", "执行器照部署说明把服务起在那台机器上", False)}
  <div class="flab">要发给服务的密钥<span>勾了才发，没勾的开发者拿不到</span></div>
  <div>{secret("Sentry 访问令牌", "本人填", "tg-p", "读报错的调用栈和出现次数，把修好的报错标成已解决", note="装好后每人在插件设置里填自己的")}
  {secret("收单签名密钥", "本空间填", "tg-b", "核对推过来的新报错确实来自你们的 Sentry", value=True)}
  {secret("群机器人地址", "本空间填", "tg-b", "新报错建单后发一条到群里", on=False, note="不勾也能装，只是不发群消息")}</div>
  <div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("key",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6">密钥只发给 sentry-mcp.devtools.io。插件换了地址（升级换了托管地址，或改用你们自己部署的），存下的密钥就作废，要重填。</span></div>
  <div class="flab">本空间填</div>
  <div class="cc-field"><div class="cc-field-hd">Sentry 地址<span class="cc-field-req">*</span></div><div class="inbox mono">https://sentry.tita.cloud</div></div>'''
    foot = f'<span class="f12 t3 grow">同意了哪些密钥记进操作记录，之后在插件设置里改</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("download",14,2.4)}安装</button>'
    dr = PD.drawer("alert", GR["violet"], "安装「Sentry 报错收单」", "社区插件 · dev-tools 团队 · 清单 0.4.2", body, foot, '<span class="tag tg-n">社区</span>', w=640)
    return page("插件市场 · 安装 · 逐项同意密钥 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + PD.left + PD.main + PD.right + dr)


# ---------- 3. 刷新出新版本要复核 ----------
left_review = left.replace('mk-item on', 'mk-item').replace(
    f'{PD.head("本空间", 3)}',
    f'{PD.head("本空间", 4)}'
    + PD.row("研发审批系统", "王敏接入 · 本工作区可见", PD.ic("list"), GR["purple"], "待复核", "tg-b", on=True),
    1)


def rtool(name, desc, read):
    tag = '<span class="tag tg-g">只读</span>' if read else '<span class="tag tg-o">会改东西 · 每次要人确认</span>'
    return f'<div class="tool"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">{name}</span><span class="f12 t3 ell">{desc}</span></div>{tag}</div>'


main_review = f'''<main class="glass pn grow" style="min-width:0;padding:18px 22px;gap:12px">
  <div class="row g14" style="align-items:flex-start;padding-bottom:13px;border-bottom:1px solid var(--hair)">
    <span class="mk-ic" style="width:52px;height:52px;border-radius:14px;background:{GR["purple"]}">{I("list",26,2.1,"color:#fff")}</span>
    <div class="col grow" style="min-width:0;gap:5px">
      <div class="row g8"><h1 class="f18 w7" style="font-size:19px;white-space:nowrap">研发审批系统</h1><span class="tag tg-n">本空间</span><span class="tag tg-n mono">v1.2.0</span></div>
      <div class="f12 t2" style="line-height:1.5">王敏接入 · 本工作区可见 · 清单来自服务 · 今天 10:20 刷新</div>
    </div>
    <div class="row g8" style="flex:none"><button class="cc-btn cc-btn-md cc-btn-pri">复核新版本</button></div>
  </div>
  <div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("refresh",15,2.3,"margin-top:1px;flex:none")}<div class="col" style="gap:3px"><b>服务的清单有新版本 1.3.0</b><span class="f12" style="line-height:1.6">多要了云匠的数据和一个密钥，还有一项改成了只读。你复核之前，照旧按 1.2.0 跑。</span></div></div>
  <div class="card" style="padding:12px 16px">
    <div class="row"><span class="sec">能做的事</span><span class="grow"></span><span class="f12 t3">1.2.0 · 4 项</span></div>
    {rtool("查审批单","按单号查状态和审批人",True)}{rtool("列出待我审批","只返回当前操作人的",False)}{rtool("提交审批","从工单里发起一张审批单",False)}{rtool("删除审批单","删掉一张还没审批的单",False)}
  </div>
</main>'''

right_review = f'''<aside class="glass pn" style="width:288px;flex:none;padding:16px 14px;gap:12px">
  <div class="card" style="padding:13px 14px">
    <div class="mini">来源</div>
    <div class="kv2"><span class="t2">接入人</span><span class="f12 w6">王敏</span></div>
    <div class="kv2"><span class="t2">运行在</span><span class="f12 w6">你们自己的服务器</span></div>
    <div class="kv2"><span class="t2">现在用的</span><span class="f12 w6 mono">1.2.0</span></div>
    <div class="kv2"><span class="t2">服务上的</span><span class="f12 w6 mono" style="color:var(--ink-blue)">1.3.0</span></div>
    <div class="f12 t3" style="margin-top:8px;line-height:1.55">每个版本存下就不再改。服务报的能力和清单对不上时，那一项不调。</div>
  </div>
</aside>'''


def chg(kind, tone, title, desc, warn=False):
    bg = "background:color-mix(in srgb,var(--orange) 7%,transparent);border-radius:12px;padding:10px 10px;margin:0 -10px" if warn else ""
    return (f'<div class="chg" style="{bg}"><span class="tag {tone}">{kind}</span><div class="col grow" style="min-width:0;gap:3px">'
            f'<span class="f13 w6">{title}</span><span class="f12 t2" style="line-height:1.55">{desc}</span></div></div>')


def p_review():
    said = lambda k, was, now: (f'<div style="display:grid;grid-template-columns:auto 1fr;gap:2px 10px;margin-top:6px"><span class="f12 w7" style="grid-column:1/-1">{k}</span>'
                                f'<span class="f12 t3">改前</span><span class="f12 t2">{was}</span><span class="f12 t3">改后</span><span class="f12 w6">{now}</span></div>')
    told = said("什么时候用", "人要发起审批。", "人要发起审批，或者说这个改动要领导同意。") + said("要填的内容", "审批人、理由", "审批人、理由、抄送人（可以不填）")
    body = f'''<div class="flab">要你同意才生效<span>6 项</span></div>
  <div>{chg("新要的数据", "tg-b", "读工单", "从工单带出标题和改动的仓库，填进审批单")}
  {chg("新收的动静", "tg-t", "工单发布之后", "发布后自动关掉对应的审批单")}
  {chg("新要的密钥", "tg-p", "回调签名密钥 · 本空间填", "用途：核对审批结果确实来自审批系统。同意了才发给服务")}
  {chg("新能力", "tg-n", "催办 · 会改东西", "给审批人发催办提醒；角色里勾上才能用")}
  {chg("改成只读", "tg-o", "列出待我审批", "原来算会改东西。改成只读后不再出确认卡，中断了也会自动重跑。确认它真的只是查", True)}
  {chg("说明改了", "tg-g", "提交审批", "AI 照这些话判断该用哪个功能。看看改前改后，同意了才换" + told)}</div>
  <div class="flab">随新版本直接生效<span>不用逐项看</span></div>
  <div class="f12 t2" style="line-height:1.7">图标和更新说明换了。</div>
  <div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("history",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6">先不升级就一直按 1.2.0 跑；服务上和 1.2.0 对不上的能力先停用，等你复核。</span></div>'''
    foot = f'<span class="f12 t3 grow">同意后记一条操作记录</span><button class="cc-btn cc-btn-md cc-btn-sec">先不升级</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}同意并升级</button>'
    dr = PD.drawer("list", GR["purple"], "复核「研发审批系统」新版本", "服务的清单变了，下面几项要你同意才生效", body, foot, '<span class="tag tg-n mono">1.2.0 → 1.3.0</span>', w=640)
    return page("插件市场 · 新版本复核 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + left_review + main_review + right_review + dr)


# ---------- 4. 别的团队怎么用：作者填由谁运行和部署说明 ----------
HCSS = '''<style>
.hs-row{display:flex;align-items:center;gap:12px;padding:10px 0}
.hs-row+.hs-row,.hs-box+.hs-row{border-top:1px solid var(--hair)}
.hs-box{display:flex;flex-direction:column;gap:12px;padding:14px;border-radius:14px;background:var(--fill);margin-bottom:4px}
.hs-box .flab{margin:0 0 7px}
.hs-env{display:flex;align-items:center;gap:8px}
.hs-env+.hs-env{margin-top:8px}
.hs-env .cc-iconbtn{flex:none}
.hs-x{display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:8px;color:var(--text-3);flex:none}
</style>'''


def way(title, desc, on):
    return (f'<div class="hs-row"><div class="col grow" style="min-width:0;gap:2px"><span class="f13 w6">{title}</span>'
            f'<span class="f12 t3" style="line-height:1.5">{desc}</span></div><span class="cc-switch{" on" if on else ""}" style="flex:none"></span></div>')


def env(name, desc, secret):
    return (f'<div class="hs-env"><div class="inbox mono" style="width:176px;flex:none">{name}</div><div class="inbox grow" style="min-width:0"><span class="ell">{desc}</span></div>'
            f'<span class="row g6 f12" style="flex:none"><span class="cc-checkbox{" is-checked" if secret else ""}">{I("check",12,3) if secret else ""}</span>密文</span>'
            f'<span class="hs-x">{I("x",13,2.2)}</span></div>')


def p_others():
    icon = f'<span class="mk-ic" style="width:20px;height:20px;border-radius:6px;background:{GR["purple"]}">{I("list",12,2.2,"color:#fff")}</span><span style="margin-left:8px">审批</span>'
    body = f'''<div class="row g10"><div class="cc-seg cc-seg-sm" style="width:200px;display:flex"><span class="on" style="flex:1">填表</span><span style="flex:1">清单原文</span></div>
    <span class="f12 t3 grow" style="text-align:right">表单只帮你写清单，两边改的是同一份</span></div>
  <div class="row">{field("服务地址","https://mcp.company.com/approval",True)}</div>
  <div class="cc-banner cc-banner-ok">{I("check",15,2.6,"flex:none")}<span class="grow">连上了 · 清单「研发审批系统」1.2.0 · 2 项能力</span><span class="lnk w6 f12" style="flex:none">重新连</span></div>
  <div class="row g12">{field("名称","研发审批系统")}{field("图标与颜色",icon)}</div>
  <div class="flab">它能做的事<span>共 2 项，随插件一起生效</span></div>
  <div><div class="mf-tool"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">查审批单</span><span class="f12 t3 ell">按单号查状态和审批人</span></div><span class="tag tg-g">只读</span></div>
  <div class="mf-tool"><div class="col grow" style="min-width:0;gap:1px"><span class="f13 w6 ell">提交审批</span><span class="f12 t3 ell">从工单里发起一张审批单</span></div><span class="tag tg-o">会改东西 · 每次要人确认</span></div></div>
  <div class="flab">别的团队怎么用<span>发布到公共目录后，对方安装时从开着的里面选</span></div>
  <div>{way("用我们的服务", "装上就能用。调用时的内容会经过你们的服务器，对方安装前会看到提示", True)}
  {way("自己部署一份", "照下面的部署说明，在对方自己的服务器或执行器上跑，数据不经过你们", True)}
  <div class="hs-box">
    <div class="row g12" style="align-items:flex-start"><div class="grow" style="min-width:0"><div class="flab">用什么启动<span>镜像名、npm: 开头的包名，或 https 下载地址</span></div><div class="inbox"><span class="mono grow ell">ghcr.io/company/approval-mcp:1.2.0</span><span class="tag tg-n">镜像</span></div></div>
    <div style="width:104px;flex:none"><div class="flab">端口</div><div class="inbox mono">8080</div></div></div>
    <div class="f12 t3" style="line-height:1.5;margin-top:-5px">写了端口，对方才能选「跑在我们的执行器上」。以后改了启动方式，装了的空间升级后才换成新的。</div>
    <div><div class="flab">启动要填的<span>对方部署时自己填，这里只写名字和用途</span></div>
      {env("APPROVAL_URL", "你们审批系统的地址", False)}{env("APPROVAL_TOKEN", "能查单和发起审批的令牌", True)}
      <div class="row" style="margin-top:9px"><span class="cc-chip">{I("plus",12,2.4)}加一项</span></div></div>
    <div><div class="flab">服务要连外面的<span>跑在执行器上时只放这些地址，别处都拦下</span></div>
      <div class="row g6" style="flex-wrap:wrap"><span class="cc-chip mono">open.feishu.cn{I("x",11,2.4,"margin-left:4px;color:var(--text-3)")}</span><span class="cc-chip">{I("plus",12,2.4)}加一个地址</span></div></div>
    <div><div class="flab">还要说明的<span>可以不填，装的人都看得到，别写密码</span></div><div class="tarea" style="min-height:58px">审批系统要 3.2 以上版本；第一次启动会建表，约 1 分钟。</div></div>
  </div></div>
  <div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("shield",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6">每次调用都带一张签名的临时凭据，用完作废。AI 只能用清单里标了只读的能力，会改东西的先出确认卡。</span></div>'''
    foot = f'<span class="f12 t3 grow">接入后在「本空间」里，可放进流程节点和工单按钮</span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}接入</button>'
    dr = PD.drawer("link", GR["purple"], "接入 MCP 服务", "把公司已有的系统接进来，按钮、流程和 AI 都能用", body, foot, w=640)
    return page("插件市场 · 接入 MCP · 别的团队怎么用 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + HCSS + '<style>.root{height:1300px}</style>' + PD.left + PD.main + PD.right + dr)


# ---------- 5. 新版本启动要多填几项 ----------
left_env = PD.left_run.replace("启动失败", "可升级", 1).replace('tag tg-r', 'tag tg-o', 1)
main_env = PD.main_run.replace(PD.run_err, f'''<div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("refresh",15,2.3,"margin-top:1px;flex:none")}<div class="col" style="gap:3px"><b>有新版本 0.5.0</b><span class="f12" style="line-height:1.6">有 1 项要你同意，启动还要多填 2 项。升级之前，照旧按 0.4.2 跑。</span></div></div>''', 1)
main_env = main_env.replace('<button class="cc-btn cc-btn-md cc-btn-sec">插件设置</button>', '<button class="cc-btn cc-btn-md cc-btn-sec">插件设置</button><button class="cc-btn cc-btn-md cc-btn-pri">复核新版本</button>', 1)
right_ok = PD.right_run.replace('style="color:var(--ink-red)"><span class="cc-dot" style="background:var(--red)"></span>启动失败', '><span class="cc-dot" style="background:var(--green)"></span>运行中', 1)
assert "有新版本 0.5.0" in main_env and "复核新版本" in main_env and "运行中" in right_ok


def p_env():
    body = f'''<div class="flab">要你同意才生效<span>1 项</span></div>
  <div>{chg("新能力", "tg-n", "合并重复的报错 · 会改东西", "给角色勾上才能用；每次调用要人确认")}</div>
  <div class="flab">新版本启动要填的<span>原来填过的接着用，这里只填多出来的</span></div>
  <div class="col g12">{PD.envf("Sentry 组织的短名", "SENTRY_ORG", "tita")}
  {PD.envf("合并报错用的令牌", "SENTRY_WRITE_TOKEN", "••••••••••••", True)}</div>
  <div class="row g6 f12 t3" style="align-items:flex-start;line-height:1.55">{I("lock",12,2.2,"margin-top:3px;flex:none")}<span>加密后只发给测试组构建机，别处看不到。</span></div>
  <div class="cc-banner cc-banner-info" style="align-items:flex-start">{I("history",14,2.3,"margin-top:2px;flex:none")}<span class="f12" style="line-height:1.6">先不升级就一直按 0.4.2 跑。升级后执行器重新起服务，一般不到一分钟。</span></div>'''
    foot = f'<span class="f12 t3 grow">同意后记一条操作记录</span><button class="cc-btn cc-btn-md cc-btn-sec">先不升级</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}同意并升级</button>'
    dr = PD.drawer("alert", GR["violet"], "复核「Sentry 报错收单」新版本", "新版本有几项要你看过、填好才能升", body, foot, '<span class="tag tg-n mono">0.4.2 → 0.5.0</span>', w=640)
    return page("插件市场 · 新版本要填启动变量 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + left_env + main_env + right_ok + dr)


# ---------- 6. 调用上限 ----------
def limit_kv(k, v):
    return f'<div class="kv2"><span class="t2">{k}</span><span class="f12 w6">{v}</span></div>'


def num(label, hint, v, unit):
    return (f'<div class="row g12" style="padding:10px 0"><div class="col grow" style="min-width:0;gap:2px"><span class="f13 w6">{label}</span><span class="f12 t3">{hint}</span></div>'
            f'<div class="inbox" style="width:132px;flex:none"><span class="grow">{v}</span><span class="f12 t3">{unit}</span></div></div>')


left_ok = PD.left_run.replace("启动失败", "启用中", 1).replace('tag tg-r', 'tag tg-g', 1)
main_ok = PD.main_run.replace(PD.run_err, "", 1)
right_lim = right_ok.replace("</aside>", f'''<div class="card" style="padding:13px 14px">
    <div class="row"><div class="mini grow">调用上限</div><span class="lnk w6 f12">改</span></div>
    {limit_kv("每次最多等", "60 秒")}{limit_kv("同时最多", "4 个")}{limit_kv("每分钟最多", "120 次")}
    <div class="f12 t3" style="margin-top:8px;line-height:1.55">到了上限就不再调，过一会儿再试；别的插件不受影响。</div>
  </div></aside>''', 1)


def p_limits():
    dlg = f'''<div class="cc-scrim" style="z-index:var(--z-dialog)"></div><div class="cc-dialog" style="width:460px">
  <div class="row g10" style="padding:18px 22px 8px"><div class="col grow" style="min-width:0;gap:2px"><span class="f17 w7">「Sentry 报错收单」的调用上限</span><span class="f12 t3">只管本空间，保存后下一次调用就按新的算</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="col" style="padding:0 22px 10px">{num("每次最多等", "超过就算没成功", "60", "秒")}{num("同时最多", "按钮、流程和 AI 一起算", "4", "个")}{num("每分钟最多", "只算这个插件的", "120", "次")}</div>
  <div class="cc-drawer-ft"><span class="lnk w6 f12">恢复推荐值</span><span class="grow"></span><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">保存</button></div></div>'''
    return page("插件市场 · 调用上限 · PC", "mkt", PD.CSS + PD.DCSS + MCSS + left_ok + main_ok + right_lim + dlg)


for name, fn in (("pc-manifest-draft", p_draft), ("pc-manifest-secrets", p_secrets), ("pc-manifest-review", p_review), ("pc-manifest-others", p_others),
                 ("pc-manifest-env", p_env), ("pc-market-limits", p_limits)):
    (OUT / f"{name}.html").write_text(fn(), encoding="utf-8")
    print("ok:", name)
