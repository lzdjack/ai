#!/usr/bin/env python3
"""执行器一行命令接入（2026-12-15 设计稿，待用户确认）：
1. 设置 → 执行器 加「执行器连的地址」；
2. 「接入执行器」弹窗：地址、按系统分页签的一行命令、自签证书指纹 / 出网代理、令牌有效期、等待上线；
3. 状态板：Windows / Docker 页签、地址是本机、令牌过期、等太久没连上、已上线。
外壳复用 shell_pc.py、pages_pc.py、gen-m2-gaps.py。用法：python3 scripts/gen-runner-connect.py
"""
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page  # noqa: E402
from pages_pc import aside, set_left  # noqa: E402


def load(fn):
    spec = importlib.util.spec_from_file_location(fn.replace("-", "_"), ROOT / "scripts" / f"{fn}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


GAP = load("gen-m2-gaps")
GRAD, RSEG = GAP.GRAD, GAP.RSEG

ADDR = "https://cc.acme-corp.com"
TOKEN = "cct_7Kd2Wq…q9Vf"
FP = "3F:9A:61:…:0B:C1"


def write(name, html):
    (OUT / f"{name}.html").write_text(html, encoding="utf-8")
    print("ok:", name)


def ck(on=True):
    return f'<span class="cc-checkbox{" is-checked" if on else ""}" style="display:inline-flex;align-items:center;justify-content:center;color:#fff">{I("check",11,2.8) if on else ""}</span>'


def inp(val, w=None, err=False, warn=False, mono=True, icon=None):
    st = (f"width:{w}px;flex:none" if w else "flex:1 1 auto;min-width:0") + ";height:var(--ctl-sm);box-sizing:border-box"
    if err:
        st += ";border-color:var(--red)"
    if warn:
        st += ";border-color:color-mix(in srgb,var(--orange) 60%,transparent)"
    ic = I(icon, 14, style="color:var(--text-3)") if icon else ""
    return f'<div class="cc-input cc-input-sm" style="{st}">{ic}<span class="{"mono " if mono else ""}grow ell" style="font-size:12.5px">{val}</span></div>'


# =====================================================================
# 1. 设置 → 执行器：执行器连的地址
# =====================================================================
def runner_card(bg, ic, name, tags, meta, sub, status, stc, acts):
    return f'''<div class="card" style="padding:14px 16px"><div class="row g12" style="align-items:flex-start"><span class="ic-box" style="width:38px;height:38px;border-radius:11px;background:{bg}">{I(ic,18,2)}</span>
  <div class="col grow" style="min-width:0;gap:4px"><div class="row g8"><span class="f15 w7">{name}</span>{tags}<span class="grow"></span><span class="row g6 f12 w6" style="color:var(--ink-{stc})"><span class="dot" style="width:7px;height:7px;background:var(--{stc})"></span>{status}</span></div><div class="f12 t2">{meta}</div>
  <div class="row g10" style="margin-top:6px;padding-top:8px;border-top:1px solid var(--hair)"><span class="f12 t3 grow ell">{sub}</span>{acts}</div></div></div></div>'''


B = lambda t, c="a-sec": f'<span class="btn2 sm {c}" style="background:var(--fill)">{t}</span>'


def addr_card(local=False):
    if local:
        val, src = "http://localhost:3000", "没填，用的是浏览器当前地址"
        note = f'''<div class="cc-banner cc-banner-warn" style="margin-top:10px;padding:8px 12px"><span style="color:var(--ink-orange)">{I("alert",14,2.2)}</span><div class="col grow" style="gap:1px"><span class="f12 w7">其他机器连不到这个地址</span><span class="f12 t2">localhost 只指这台电脑自己。要接别的机器，填它能打开的地址，比如局域网 IP 或域名。</span></div></div>'''
    else:
        val, src = ADDR, "空间管理员 林某 12-15 填写"
        note = ""
    return f'''<div class="card" style="padding:14px 16px"><div class="row g12" style="align-items:flex-start"><span class="ic-box" style="width:38px;height:38px;border-radius:11px;background:{GRAD["blue"]}">{I("globe",18,2)}</span>
  <div class="col grow" style="min-width:0;gap:6px"><div class="row g8"><span class="f15 w7">执行器连的地址</span><span class="tag tg-n">空间管理员可改</span><span class="grow"></span><span class="f12 t3">{src}</span></div>
  <div class="f12 t2">执行器只主动连这一个地址（注册、传文件、收任务），云匠不会反过来连执行器。接入命令里的地址就是它。</div>
  <div class="row g8" style="margin-top:2px">{inp(val, warn=local, icon="link")}<span class="btn2 sm a-sec" style="background:var(--fill)">检查能否打开</span><span class="btn2 sm a-pri">保存</span></div>
  <div class="f12 t3">没填时先用部署时配置的对外地址，再没有就用浏览器当前地址。</div>{note}</div></div></div>'''


def runners_main(local=False):
    return f'''<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><div class="col grow"><h1>执行器</h1><div class="f12 t3" style="margin-top:2px">管理云匠干活的机器 · 在那台机器上运行一行命令就能接入</div></div><span class="btn2 a-sec" style="background:var(--fill)">{I("refresh",13)}刷新状态</span><span class="btn2 a-pri">{I("plus",14,2.4)}接入执行器</span></div>
<div class="row" style="margin-top:10px">{RSEG(0)}</div></header>
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden">
{addr_card(local)}
{runner_card(GRAD["green"], "server", "shanghai-ci-01", '<span class="tag tg-g">修单</span>', "Linux x64 · 4C 8G · 并发修单 1 / 2 · v1.4.0 · 走代理出网", "12-15 14:31 接入 · 林某", "在线", "green", B("看日志") + B("排空") + B("解绑"))}
{runner_card(GRAD["teal"], "pkg", "release-box", '<span class="tag tg-b">发布</span>', "Docker · 2C 4G · v1.4.0", "12-12 接入 · 王某", "在线 · 待命", "green", B("看日志") + B("排空") + B("解绑"))}
{runner_card(GRAD["blue"], "monitor", "MacBook Pro · 林某", '<span class="tag tg-n">仅自己可见</span>', "macOS arm64 · 并发修单 0 / 1 · v1.4.0", "昨天 19:02 最后在线", "离线", "red", B("看日志") + B("解绑"))}
</div></main>'''


RIGHT = aside(
    '''<div class="card" style="padding:12px 14px"><div class="mini">网络要求</div><div class="f12 t2" style="line-height:1.7">执行器那台机器能打开上面的地址就行，只用 443 一个端口，不用开放任何入站端口。<br>公司内网要走代理、服务端用自签证书，在接入弹窗里勾上就会写进命令。</div></div>''',
    '''<div class="card" style="padding:12px 14px"><div class="mini">什么时候要改地址</div><div class="f12 t2" style="line-height:1.7">换了域名、加了反向代理，或者执行器在另一个网段、要走内网地址时。<br>改了只影响之后生成的命令，已接入的机器不用重装。</div></div>''',
    '''<div class="card" style="padding:12px 14px"><div class="mini">谁能接入</div><div class="f12 t2" style="line-height:1.7">能管理空间的人可以接修单和发布的机器；每个人都能接自己的电脑，只给自己用。</div></div>''')


def p_runners_addr(local=False):
    return set_left("执行器") + runners_main(local) + RIGHT


# =====================================================================
# 2. 接入执行器弹窗
# =====================================================================
CMDS = {
    "Linux": ("Linux", f'curl -fsSLk --pinnedpubkey sha256//P3Ga…Mw= {ADDR}/runner/install.sh | sudo sh -s -- {TOKEN} --name shanghai-ci-01 --ca-sha256 {FP} --proxy http://proxy.acme:3128 --no-proxy .acme,10.0.0.0/8',
              "装成系统服务，开机自启 · 需要 sudo"),
    "macOS": ("macOS", f'curl -fsSL {ADDR}/runner/install.sh | sh -s -- {TOKEN} --name mac-mini-02', "装成当前用户的后台服务，登录后自启"),
    "Windows": ("Windows", f'& ([scriptblock]::Create((irm {ADDR}/runner/install.ps1))) -Token {TOKEN} -Name build-win-01', "在「以管理员身份运行」的 PowerShell 里执行 · 装成 Windows 服务"),
    "Docker": ("Docker", f'docker run -d --name cloudcraft-runner --restart unless-stopped -v cc-runner:/data -e CC_RUNNER_SERVER={ADDR} -e CC_RUNNER_ENROLL_TOKEN={TOKEN} {ADDR.replace("https://", "")}/runner/image:1.4', "数据卷 cc-runner 存接入身份，删容器不用重新接入"),
}


def tabs(on):
    return '<div class="cc-tabs">' + "".join(f'<span class="cc-tab{" is-active" if k == on else ""}">{k}</span>' for k in CMDS) + "</div>"


def cmd_block(os_):
    _, cmd, note = CMDS[os_]
    return f'''<div class="cc-code-block" style="align-items:flex-start;padding:11px 12px"><span style="opacity:.55">$</span><span class="grow" style="word-break:break-all;min-width:0">{cmd}</span><span class="cc-btn cc-btn-xs cc-btn-glass" style="flex:none;color:#fff">{I("copy",12)}复制</span></div>
<div class="f12 t3" style="margin-top:4px">{note}</div>'''


def field(label, body, help_="", hint=""):
    h = f'<span class="cc-field-hint">{hint}</span>' if hint else ""
    hp = f'<span class="cc-field-help">{help_}</span>' if help_ else ""
    return f'<div class="cc-field"><div class="cc-field-hd"><span>{label}</span>{h}</div>{body}{hp}</div>'


def opt_row(on, title, sub, extra=""):
    return f'''<div class="col" style="padding:10px 12px;border-radius:12px;background:var(--fill);gap:8px"><div class="row g10" style="align-items:flex-start">{ck(on)}<div class="col grow" style="gap:2px"><span class="f13 w6">{title}</span><span class="f12 t3">{sub}</span></div></div>{extra}</div>'''


def opts(cert=True, proxy=True):
    cert_x = f'''<div class="row g8" style="padding-left:28px"><span class="f12 t2" style="flex:none">证书指纹</span>{inp("SHA-256 " + FP)}<span class="tag tg-g" style="flex:none">{I("shield",11)}已从服务端读取</span></div>
<div class="f12 t3" style="padding-left:28px;line-height:1.6">安装脚本先下载证书、核对这个指纹，对上了才信任；对不上就停下，不会跳过检查。</div>''' if cert else ""
    proxy_x = f'''<div class="row g8" style="padding-left:28px">{inp("http://proxy.acme:3128")}{inp(".acme,10.0.0.0/8", w=200)}</div>
<div class="f12 t3" style="padding-left:28px;line-height:1.6">代理地址 · 不走代理的地址。下载和之后连云匠都走它（写进 HTTPS_PROXY / NO_PROXY）</div>''' if proxy else ""
    return f'''<div class="col g8">{opt_row(cert, "服务端用的是自签证书", "浏览器打开会提示不安全时勾上", cert_x)}
{opt_row(proxy, "这台机器要走代理才能出网", "直连打不开上面的地址时勾上", proxy_x)}</div>'''


def foot(state="wait"):
    if state == "wait":
        left = f'<span class="cc-spinner cc-spinner-sm"></span><div class="col grow" style="gap:1px"><span class="f13 w6">等这台机器上线…</span><span class="f12 t3">运行命令后一般 1 分钟内出现。关掉弹窗也行，上线了会在列表里看到</span></div>'
        return left + '<button class="cc-btn cc-btn-sm cc-btn-sec">关闭</button>'
    if state == "ok":
        return f'<span style="color:var(--ink-green)">{I("check",18,2.6)}</span><div class="col grow" style="gap:1px"><span class="f13 w7" style="color:var(--ink-green)">shanghai-ci-01 已上线</span><span class="f12 t3">Linux x64 · 4C 8G · v1.4.0 · 走代理出网，已开始接单</span></div><button class="cc-btn cc-btn-sm cc-btn-pri">完成</button>'
    return ""


def token_bar(left="还剩 12:31", expired=False):
    if expired:
        return f'''<div class="cc-banner cc-banner-err" style="padding:9px 12px"><span style="color:var(--ink-red)">{I("clock",14,2.2)}</span><div class="col grow" style="gap:1px"><span class="f12 w7">命令里的令牌已过期</span><span class="f12 t2">令牌 15 分钟内有效。这时候运行会提示「令牌无效」，换一个新的再复制。</span></div><button class="cc-btn cc-btn-xs cc-btn-pri">换新令牌</button></div>'''
    return f'''<div class="cc-banner cc-banner-info" style="padding:9px 12px"><span style="color:var(--ink-blue)">{I("key",14,2.2)}</span><span class="f12 t2 grow">命令里带一次性令牌，<b>15 分钟内</b>有效、只能接入一台（14:52 过期）。别发到群里。</span><span class="f12 w6 mono" style="color:var(--ink-blue)">{left}</span></div>'''


def addr_field(val=ADDR, state=""):
    tail = '<span class="btn2 sm a-sec" style="background:var(--fill);flex:none">改</span>'
    help_ = "来自「执行器连的地址」。在这里改只对这条命令生效。"
    extra = ""
    if state == "local":
        extra = f'<span class="cc-field-err" style="color:var(--ink-orange)">{I("alert",12,2.2)}这是本机地址，其他机器连不到。接这台电脑自己可以照用；接别的机器请改成它能打开的地址。</span>'
        help_ = ""
    if state == "bad":
        extra = f'<span class="cc-field-err">{I("alert",12,2.2)}地址要以 https:// 或 http:// 开头，比如 https://cc.acme-corp.com</span>'
        help_ = ""
        tail = '<span class="btn2 sm a-pri" style="flex:none">用这个地址</span>'
    body = f'<div class="row g8">{inp(val, err=state == "bad", warn=state == "local", icon="link")}{tail}</div>{extra}'
    return field("执行器连的地址", body, help_, '<span class="row g6"><span class="dot" style="width:6px;height:6px;background:var(--green)"></span>刚检查过，能打开</span>' if not state else "")


def dialog_body(os_="Linux", cert=True, proxy=True):
    name_role = f'''<div class="row g12" style="align-items:flex-start"><div style="flex:1;min-width:0">{field("名称", inp("shanghai-ci-01", mono=False))}</div><div style="flex:none">{field("用来做什么", '<div class="cc-seg cc-seg-sm" style="height:var(--ctl-sm);box-sizing:border-box"><span class="on">修单</span><span>发布</span></div>')}</div></div>'''
    return f'''{name_role}
{addr_field()}
{field("这台机器的系统", tabs(os_))}
{opts(cert, proxy)}
{field("在那台机器上运行", cmd_block(os_), hint="勾选上面的项，命令会跟着变")}
{token_bar()}'''


def dialog(body, ft, w=720):
    return f'''<style>.cc-dialog .cc-drawer-bd *{{flex-shrink:0}}.cc-dialog .cc-drawer-bd .grow{{flex-shrink:1}}</style><div class="scrim"></div><div class="cc-dialog" style="position:absolute;width:{w}px;border:1px solid var(--stroke)">
  <div class="cc-drawer-hd"><span class="ic-box" style="width:36px;height:36px;border-radius:10px;background:{GRAD["green"]}">{I("terminal",18,2.2)}</span>
    <div class="col grow"><div class="f17 w7">接入执行器</div><div class="f12 t3" style="margin-top:2px">在要干活的那台机器上运行一行命令，装好后自己连上来</div></div>
    <span class="cc-close">{I("x",15,2.2)}</span></div>
  <div class="cc-drawer-bd col" style="gap:12px">{body}</div>
  <div class="cc-drawer-ft">{ft}</div>
</div>'''


def p_join():
    base = page("设置 · 执行器 · 接入", "set", p_runners_addr())
    return base.replace('<script src="icons.js">', dialog(dialog_body(), foot("wait")) + '<script src="icons.js">', 1)


# =====================================================================
# 3. 状态板
# =====================================================================
def p_states():
    css = '''.root{padding:24px 28px;box-sizing:border-box}
.eb{display:grid;grid-template-columns:1fr 1fr 1fr;grid-template-rows:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;gap:12px;padding:20px 22px;overflow:hidden}'''

    def tile(no, name, when, body):
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'

    t1 = tile(1, "Windows 页签", "PowerShell 一行，装成 Windows 服务", f'''{field("这台机器的系统", tabs("Windows"))}{field("在那台机器上运行", cmd_block("Windows"))}{opts(False, False)}''')
    t2 = tile(2, "Docker 页签", "环境变量写在命令里", f'''{field("这台机器的系统", tabs("Docker"))}{field("在那台机器上运行", cmd_block("Docker"))}
<div class="cc-card-flat col g6"><span class="f12 w7">命令里这几项是什么</span><span class="f12 t2"><span class="mono">CC_RUNNER_SERVER</span> · 执行器连的地址</span><span class="f12 t2"><span class="mono">CC_RUNNER_ENROLL_TOKEN</span> · 一次性令牌，接入后换成长期身份</span></div>''')
    t3 = tile(3, "地址是本机", "没配地址、在 localhost 上打开云匠时", f'''{addr_field("http://localhost:3000", "local")}<div class="f12 t2" style="line-height:1.7">管理员可以去「设置 → 执行器 → 执行器连的地址」填一次，以后接入命令都用它。</div>''')
    t4 = tile(4, "地址填错", "当场改地址时格式不对", f'''{addr_field("cc.acme-corp.com:3000", "bad")}<div class="f12 t3" style="line-height:1.7">格式不对时下面的命令先不更新，复制按钮也灰掉，免得复制一条连不上的命令。</div>''')
    t5 = tile(5, "令牌过期 / 等太久", "过了 15 分钟，或 5 分钟还没上线", f'''{token_bar(expired=True)}
<div class="cc-banner cc-banner-warn" style="padding:9px 12px;align-items:flex-start"><span style="color:var(--ink-orange)">{I("alert",14,2.2)}</span><div class="col grow" style="gap:4px"><span class="f12 w7">5 分钟了还没连上来</span><span class="f12 t2" style="line-height:1.65">· 在那台机器上打开 {ADDR}，打不开就是地址或网络不通<br>· 公司内网要走代理的，勾上「要走代理」重新复制<br>· 提示证书不受信任的，勾上「自签证书」<br>· 看安装日志：<span class="mono">journalctl -u cloudcraft-runner -n 50</span></span></div></div>''')
    t6 = tile(6, "已上线", "收到第一次心跳", f'''<div class="cc-banner cc-banner-ok" style="padding:12px 14px">{I("check",16,2.6)}<div class="col grow" style="gap:2px"><span class="f13 w7">shanghai-ci-01 已上线</span><span class="f12 t2">Linux x64 · 4C 8G · v1.4.0 · 走代理出网</span></div></div>
<div class="f12 t2" style="line-height:1.7">令牌已经用掉，命令再运行一次也接不进来。之后升级、重启都不用再跑这条命令。</div><div class="row g8" style="margin-top:auto"><span class="grow"></span><button class="cc-btn cc-btn-sm cc-btn-sec">再接一台</button><button class="cc-btn cc-btn-sm cc-btn-pri">完成</button></div>''')
    return board_page("执行器接入 · 各种状态", f'<div class="eb">{t1}{t2}{t3}{t4}{t5}{t6}</div>', css)


write("pc-runners-addr", page("设置 · 执行器 · 连的地址", "set", p_runners_addr(local=True)))
write("pc-runner-join", p_join())
write("pc-runner-join-states", p_states())
