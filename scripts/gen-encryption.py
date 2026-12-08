#!/usr/bin/env python3
"""生成端到端加密（M3r）的设计图：
- reference/src/v5/e2e-setup-pc.html（1920×900）：打开端到端加密（先确认、保存恢复码、核对恢复码、第二位托管人）
- reference/src/v5/e2e-recover-pc.html（1440×900）：新设备上用恢复码找回、找回以后、被请去当托管人
- reference/src/v5/e2e-verify-pc.html（1440×900）：托管人核对执行器指纹、执行器那边看指纹、指纹对不上
- reference/src/v5/e2e-secrets-pc.html（1440×900）：端到端加密时填连接器令牌、个人执行账号、装作者托管的插件
- reference/src/v5/e2e-m.html（1880×1000）：手机上填令牌、个人执行账号核对发布执行器、新执行器等核对、作者托管的插件暂停
后台「数据加密」页在 gen-org-suite.py（web-admin-encryption.html）。
用法：python3 scripts/gen-encryption.py
"""
import importlib.util
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402
from shell_pc import I  # noqa: E402


def load(fn):
    spec = importlib.util.spec_from_file_location(fn.replace("-", "_"), ROOT / "scripts" / f"{fn}.py")
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


LG = load("gen-login")  # 借登录页的看板（board / col）、卡片标题和提示条样式
board, col, mini_logo, ic_hero, HEAD, TAIL = LG.board, LG.col, LG.mini_logo, LG.ic_hero, LG.HEAD, LG.TAIL

CODE = ["K7QM", "2XRA", "9PDF", "W4HN", "B3TC", "E8YV"]

EXTRA = """
.code{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;padding:14px;border-radius:14px;background:var(--well);border:1px solid var(--hair)}
.code span{font-family:var(--mono,ui-monospace,monospace);font-size:17px;font-weight:700;letter-spacing:2px;text-align:center;padding:6px 0;border-radius:8px;background:var(--glass-2)}
.code span em{font-style:normal;font-size:10px;font-weight:600;color:var(--text-3);letter-spacing:0;margin-right:5px}
.fp{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.fp span{font-family:var(--mono,ui-monospace,monospace);font-size:20px;font-weight:700;letter-spacing:2px;text-align:center;padding:9px 0;border-radius:10px;background:var(--well);border:1px solid var(--hair)}
.chk{display:flex;gap:10px;align-items:flex-start;padding:8px 0;font-size:13px;line-height:1.5}
.chk i{flex:none;margin-top:2px}
.row2{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:12px;border:1px solid var(--hair)}
.row2.on{border-color:color-mix(in srgb,var(--blue) 45%,transparent);background:color-mix(in srgb,var(--blue) 7%,transparent)}
.av2{width:30px;height:30px;border-radius:50%;color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex:none}
.ic2{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--fill);color:var(--text-2)}
.stp{font-size:11.5px;font-weight:700;color:var(--ink-blue);letter-spacing:.5px}
.radio{width:18px;height:18px;border-radius:50%;border:1.5px solid var(--border-ctl);flex:none}
.radio.on{border:5px solid var(--btn-pri-bg)}
.lockn{display:flex;gap:7px;align-items:flex-start;font-size:12px;color:var(--ink-green);line-height:1.5;font-weight:600}
"""
STYLE_KEY = "</style>"


def with_extra(html):
    return html.replace(STYLE_KEY, EXTRA + STYLE_KEY, 1)


def code_block(hide=(), code=CODE):
    cells = "".join(
        f'<span><em>{n + 1}</em>{"••••" if n in hide else c}</span>' for n, c in enumerate(code))
    return f'<div class="code">{cells}</div>'


def head(step, t, sub):
    return f'''<div class="stp">{step}</div><div style="font-size:19px;font-weight:700;margin-top:6px">{t}</div>
<div class="f13 t2" style="margin-top:6px;line-height:1.6">{sub}</div>'''


ck = lambda: I("check", 15, 2.6, "color:var(--ink-green)")
warn = lambda: I("alert", 15, 2.2, "color:var(--ink-orange)")

# ---------------- 1 打开端到端加密（后台「数据加密」点打开） ----------------
a1 = f"""{head("打开端到端加密 · 1 / 4", "先看看会有什么变化", "打开后，平台不再保存空间里账号和令牌的原文，只有本空间的执行器解得开。")}
<div style="margin-top:16px">
  <div class="chk">{ck()}<span>团队执行器 2 台在线，可以接收空间密钥</span></div>
  <div class="chk">{ck()}<span>发布执行器在线</span></div>
  <div class="chk">{ck()}<span>现有 14 个账号和令牌当场加密，平台删掉原文</span></div>
  <div class="chk">{warn()}<span>插件「需求看板」由作者托管，打开后拿不到密钥，会暂停使用</span></div>
</div>
<span class="grow"></span>
<div class="note note-f" style="margin-bottom:14px"><i data-i="lock" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>模型令牌和单点登录的客户端密钥仍由平台托管。</span></div>
<button class="btnL pri">下一步</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">取消</div>"""

a2 = f"""{head("2 / 4", "保存你的恢复码", "你是第一位托管人。换了电脑或这台电脑丢了，要凭这串码找回空间密钥。")}
<div style="margin-top:16px">{code_block()}</div>
<div class="row g8" style="margin-top:10px"><span class="cc-btn cc-btn-sm cc-btn-sec grow" style="justify-content:center">{I("copy",13,2.2)}复制</span><span class="cc-btn cc-btn-sm cc-btn-sec grow" style="justify-content:center">{I("download",13,2.2)}存成文件</span></div>
<div class="note note-o" style="margin-top:14px"><i data-i="alert" data-s="14" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span>只显示这一次。平台没有这串码，丢了谁都找不回。存进密码管理器，或打印出来锁好。</span></div>
<span class="grow"></span>
<div class="row g8" style="margin-bottom:14px;font-size:13px"><span class="ck">{LG.CHECK}</span><span>我已经把恢复码存好了</span></div>
<button class="btnL pri">下一步</button>"""

a3 = f"""{head("3 / 4", "核对一下恢复码", "按你存好的那份，填第 2 组和第 5 组。")}
<div style="margin-top:16px">{code_block(hide=(1, 4))}</div>
<div class="row g10" style="margin-top:14px">
  <div class="grow"><div class="lab">第 2 组</div><div class="inp"><span class="mono grow" style="letter-spacing:2px;font-weight:700">2XRA</span></div></div>
  <div class="grow"><div class="lab">第 5 组</div><div class="inp focus"><span class="mono grow" style="letter-spacing:2px;font-weight:700">B3T</span></div></div>
</div>
<span class="grow"></span>
<button class="btnL pri" style="opacity:.5">下一步</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">返回再看一眼</div>"""

a4 = f"""{head("4 / 4", "再请一位托管人", "只有一位托管人时，他的设备和恢复码都丢了，账号和令牌就只能重新填。")}
<div class="col" style="gap:8px;margin-top:16px">
  <div class="row2 on"><span class="radio on"></span><span class="av2" style="background:linear-gradient(155deg,#F59E0B,#EF4444)">周</span><div class="col grow"><span class="f13 w6">周某</span><span class="f11 t3">管理员 · 技术部</span></div></div>
  <div class="row2"><span class="radio"></span><span class="av2" style="background:linear-gradient(155deg,#34D399,#059669)">王</span><div class="col grow"><span class="f13 w6">王芳</span><span class="f11 t3">管理员 · 测试组</span></div></div>
  <div class="row2"><span class="radio"></span><span class="ic2">{I("x",14,2.2)}</span><div class="col grow"><span class="f13 w6">以后再请</span><span class="f11 t3">后台会一直提醒</span></div></div>
</div>
<div class="f12 t3" style="margin-top:12px;line-height:1.6">周某会收到通知，在他自己的电脑上设恢复码；设好后由你在这台电脑上确认，空间密钥才交给他。</div>
<span class="grow"></span>
<button class="btnL pri">{I("vault",16,2)}打开端到端加密</button>"""

setup = with_extra(board("打开端到端加密 · PC",
                         col(a1, "1 先看会有什么变化", "后台「数据加密」点「端到端加密」")
                         + col(a2, "2 保存恢复码", "在这台电脑上生成，只显示一次")
                         + col(a3, "3 核对恢复码", "确认真的存好了")
                         + col(a4, "4 第二位托管人", "可以以后再请"), 1920))

# ---------------- 2 新设备上找回、当托管人 ----------------
r1 = f"""{ic_hero("ib-o", "vault", "这台电脑还没有你的密钥", "你是本空间数据加密的托管人。输入恢复码，在这台电脑上找回。")}
<div style="margin-top:20px"><div class="lab">恢复码</div>
<div class="inp focus"><span class="mono grow" style="letter-spacing:1.5px;font-weight:700;font-size:13.5px">K7QM-2XRA-9PDF-W4HN-B3TC-E8YV</span></div>
<div class="f11 t3" style="margin:6px 2px 0">6 组，每组 4 位，不分大小写</div></div>
<span class="grow"></span>
<button class="btnL pri">找回</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">恢复码也丢了？请另一位托管人帮你</div>"""

r2 = f"""{ic_hero("ib-g", "check", "已在这台电脑上找回", "核对执行器、请托管人都可以在这台电脑上做了。")}
<div class="note note-o" style="margin-top:20px"><i data-i="alert" data-s="14" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span>旧电脑是丢了还是被拿走了？上面还存着你的密钥。建议换一把空间密钥，同时换你的恢复码。</span></div>
<div class="col" style="gap:6px;margin-top:12px">
  <div class="chk" style="padding:4px 0">{ck()}<span>在这台电脑上把账号和令牌重新加密，旧密钥作废</span></div>
  <div class="chk" style="padding:4px 0">{ck()}<span>其他托管人下次打开时自动拿到新密钥</span></div>
</div>
<span class="grow"></span>
<button class="btnL pri">换一把空间密钥</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">旧电脑还在我手上，不用换</div>"""

r3 = f"""{mini_logo("林某请你当托管人", "星辰研发中心打开了端到端加密。托管人能在丢了设备后找回空间密钥，也能核对新执行器。")}
<div style="margin-top:18px">{code_block(code=["R2NV", "8HQE", "T5KW", "C9MZ", "J4XF", "6BPG"])}</div>
<div class="f12 t3" style="margin-top:10px;line-height:1.6">这是你自己的恢复码，只显示这一次，存好以后再继续。</div>
<span class="grow"></span>
<div class="note note-f" style="margin-bottom:14px"><i data-i="clock" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>设好后要林某在他的电脑上确认一下，空间密钥才交给你。</span></div>
<button class="btnL pri">我存好了</button>"""

recover = with_extra(board("端到端加密 · 找回 · PC",
                           col(r1, "新电脑上找回", "托管人登录后在工作台顶部看到")
                           + col(r2, "找回以后", "旧设备丢了建议换密钥")
                           + col(r3, "被请去当托管人", "通知点进来，在自己的电脑上设"), 1440))

# ---------------- 3 核对执行器指纹 ----------------
fp = lambda groups: '<div class="fp">' + "".join(f"<span>{g}</span>" for g in groups) + "</div>"
v1 = f"""{head("核对执行器", "团队执行器 · 上海机房 2", "今天 10:12 由周某登记。和那台机器上显示的指纹一致，才把空间密钥交给它。")}
<div class="lab" style="margin-top:18px">平台收到的指纹</div>
{fp(["31C8", "A0F4", "6B2D", "97E1", "0C5A", "D4F8"])}
<div class="f12 t3" style="margin-top:12px;line-height:1.6">指纹在执行器那台机器上看：运行 <span class="mono">cloudcraft-runner fingerprint</span>，或者桌面客户端「设置 → 执行器」。</div>
<span class="grow"></span>
<button class="btnL pri">{I("check",16,2.4)}一致，交给它</button>
<div class="f13 t2" style="text-align:center;margin-top:14px;color:var(--ink-red)">不一致，解绑这台执行器</div>"""

term = f"""<div class="bwin">
  <div class="bbar"><i class="d" style="background:#FF5F57"></i><i class="d" style="background:#FEBC2E"></i><i class="d" style="background:#28C840"></i><span class="mono" style="margin-left:6px">sh-runner-02 — 终端</span></div>
  <div class="mono f12" style="padding:16px 16px;line-height:1.9;color:var(--text-2)">
    <div><span style="color:var(--ink-green)">$</span> cloudcraft-runner fingerprint</div>
    <div style="margin-top:6px">执行器 团队执行器 · 上海机房 2</div>
    <div>空间   星辰研发中心</div>
    <div style="margin-top:10px">指纹</div>
    <div style="font-size:19px;font-weight:700;letter-spacing:2px;color:var(--text)">31C8 A0F4 6B2D</div>
    <div style="font-size:19px;font-weight:700;letter-spacing:2px;color:var(--text)">97E1 0C5A D4F8</div>
    <div style="margin-top:10px">空间密钥 等托管人核对</div>
  </div>
</div>
<div class="f12 t3" style="margin-top:14px;line-height:1.6">执行器自己生成密钥，私钥不离开这台机器；指纹由公开的那一半算出来。</div>"""

v3 = f"""{ic_hero("ib-r", "alert", "指纹对不上", "平台收到的和那台机器上显示的不一样，可能有人冒名登记了执行器。")}
<div class="col" style="gap:6px;margin-top:20px">
  <div class="chk" style="padding:4px 0">{ck()}<span>已解绑，它拿不到空间密钥</span></div>
  <div class="chk" style="padding:4px 0">{ck()}<span>已记进安全审计，空间拥有者会收到通知</span></div>
</div>
<span class="grow"></span>
<div class="note note-f" style="margin-bottom:14px"><i data-i="help" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>确实是你们自己的机器：在那台机器上用新的登记令牌重新登记，再核对一次。</span></div>
<button class="btnL sec">查看安全审计</button>"""

verify = with_extra(board("端到端加密 · 核对执行器 · PC",
                          col(v1, "托管人核对", "后台「数据加密」点「核对」")
                          + col(term, "执行器那台机器上", "命令行或桌面客户端看指纹")
                          + col(v3, "指纹对不上", "当场解绑并记审计"), 1440))

# ---------------- 4 端到端加密时填账号和令牌 ----------------
lock_note = f'<div class="lockn">{I("lock",13,2.4)}<span>在这台电脑上加密后才发出，平台看不到原文</span></div>'
s1 = f"""{head("连接器", "GitLab · 公司代码库", "端到端加密已打开：令牌只有本空间的执行器解得开。")}
<div style="margin-top:16px"><div class="lab">地址</div><div class="inp"><span class="mono grow f13">https://git.company.com</span></div></div>
<div style="margin-top:12px"><div class="lab">访问令牌</div><div class="inp focus"><span class="dots grow">••••••••••••••</span></div></div>
<div style="margin-top:8px">{lock_note}</div>
<div class="note note-f" style="margin-top:14px"><i data-i="server" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>试连接、列仓库、开合并请求都交给在线的执行器做。没有执行器在线时，这些操作会等它上线。</span></div>
<span class="grow"></span>
<div class="row g8"><button class="btnL sec grow">让执行器试连接</button><button class="btnL pri grow">保存</button></div>"""

s2 = f"""{head("我的账号 · 个人执行账号", "发布时用我的 GitLab 令牌", "只加密给你核对过的发布执行器，托管人也解不开。")}
<div style="margin-top:16px"><div class="lab">交给哪台发布执行器</div>
<div class="row2 on"><span class="ic2">{I("server",15,2)}</span><div class="col grow"><span class="f13 w6">发布执行器</span><span class="f11 t3">指纹 <span class="mono">B812 · 0D5C · E7A9</span></span></div><span class="tag tg-g" style="height:22px;font-size:11px">我核对过</span></div></div>
<div style="margin-top:12px"><div class="lab">访问令牌</div><div class="inp focus"><span class="dots grow">••••••••••••••</span></div></div>
<div style="margin-top:8px">{lock_note}</div>
<span class="grow"></span>
<div class="f12 t3" style="margin-bottom:14px;line-height:1.6">换了发布执行器，核对新的那台后再填一次。</div>
<button class="btnL pri">保存</button>"""

s3 = f"""{head("安装插件", "需求看板", "这个插件的设置里要填访问令牌。")}
<div class="lab" style="margin-top:16px">用谁的服务</div>
<div class="col" style="gap:8px">
  <div class="row2" style="opacity:.55"><span class="radio"></span><div class="col grow"><span class="f13 w6">用作者的服务</span><span class="f11 t3">端到端加密下拿不到密钥，不能选</span></div></div>
  <div class="row2" style="opacity:.55"><span class="radio"></span><div class="col grow"><span class="f13 w6">用我们自己部署的</span><span class="f11 t3">端到端加密下拿不到密钥，不能选</span></div></div>
  <div class="row2 on"><span class="radio on"></span><div class="col grow"><span class="f13 w6">跑在我们的执行器上</span><span class="f11 t3">执行器解开密钥，交给本机起的插件服务</span></div></div>
</div>
<div class="note note-o" style="margin-top:14px"><i data-i="vault" data-s="14" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span>端到端加密时，带密钥的插件只能跑在本空间的执行器上。</span></div>
<span class="grow"></span>
<button class="btnL pri">安装</button>"""

secrets = with_extra(board("端到端加密 · 填账号和令牌 · PC",
                           col(s1, "连接器令牌", "调用交给执行器")
                           + col(s2, "个人执行账号", "只给本人核对过的发布执行器")
                           + col(s3, "装带密钥的插件", "只能跑在我们的执行器上"), 1440))

# ---------------- 5 手机 ----------------
M_EXTRA = """
.lockn{display:flex;gap:7px;align-items:flex-start;font-size:12.5px;color:var(--ink-green);line-height:1.5;font-weight:600;margin:8px 2px 0}
.minfo{border-radius:14px;padding:11px 13px;font-size:12.5px;line-height:1.55;color:var(--text-2);display:flex;gap:8px;background:var(--fill)}
.mwarn{border-radius:14px;padding:11px 13px;font-size:12.5px;line-height:1.55;color:var(--text-2);display:flex;gap:8px;background:color-mix(in srgb,var(--orange) 10%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 28%,transparent)}
.mrow{display:flex;align-items:center;gap:11px;padding:0 12px;min-height:60px;position:relative}
.mrow+.mrow::before{content:"";position:absolute;left:59px;right:0;top:0;height:1px;background:var(--hair)}
.mi{width:36px;height:36px;border-radius:10px;display:flex;align-items:center;justify-content:center;flex:none;background:var(--fill);color:var(--text-2)}
.fpm{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.fpm span{font-family:ui-monospace,monospace;font-size:18px;font-weight:700;letter-spacing:1.5px;text-align:center;padding:10px 0;border-radius:12px;background:var(--well);border:1px solid var(--hair)}
.mnote{position:absolute;left:16px;right:16px}
"""


def mphone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def mnav(back, title, right='<span aria-hidden="true"></span>'):
    return (f'<div class="nav"><span class="bk">{I("chevr", 20, None, "transform:rotate(180deg)")}{back}</span>'
            f'<span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{right}</div>')


mlock = f'<div class="lockn">{I("lock",13,2.4)}<span>在这台手机上加密后才发出，平台看不到原文</span></div>'
p1 = mphone(f"""{mnav("连接器", "GitLab")}
<div class="pad" style="margin-top:6px">
  <div class="sec2">公司代码库</div>
  <div class="flb">地址</div><div class="cc-m-input mono" style="font-size:13.5px">https://git.company.com</div>
  <div class="flb">访问令牌</div><div class="cc-m-input is-focus"><span style="letter-spacing:3px">••••••••••••</span></div>
  {mlock}
  <div class="minfo" style="margin-top:14px">{I("server",15,2,"color:var(--text-3);flex:none;margin-top:2px")}<span>试连接交给在线的执行器做，结果会通知你。</span></div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">保存</button></div>""")

p2 = mphone(f"""{mnav("我的账号", "个人执行账号")}
<div class="pad" style="margin-top:6px">
  <div class="sec2">先核对发布执行器</div>
  <div class="card2" style="padding:14px">
    <div class="f14 w7">发布执行器</div><div class="f12 t3" style="margin-top:3px;line-height:1.5">和那台机器上显示的一致，再把令牌交给它</div>
    <div class="fpm" style="margin-top:12px"><span>B812</span><span>0D5C</span><span>E7A9</span><span>41F0</span><span>2C6B</span><span>9DA3</span></div>
  </div>
  <div class="minfo" style="margin-top:12px">{I("lock",15,2,"color:var(--text-3);flex:none;margin-top:2px")}<span>你的令牌只加密给这台执行器，托管人和管理员都解不开。</span></div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">一致，继续填令牌</button>
<div class="f13 t2" style="text-align:center;min-height:var(--m-touch);display:flex;align-items:center;justify-content:center">不一致</div></div>""")

p3 = mphone(f"""{mnav("组织", "数据加密")}
<div class="pad" style="margin-top:6px">
  <div class="card2" style="padding:14px"><div class="row g8"><span class="f15 w7 grow">端到端加密</span><span class="tag tg-g">已打开</span></div>
  <div class="f12 t3" style="margin-top:4px;line-height:1.55">账号和令牌只有本空间的执行器解得开</div></div>
  <div class="sec2">等核对的执行器<em>1</em></div>
  <div class="card2" style="padding:2px 0">
    <div class="mrow"><span class="mi">{I("server",17,2)}</span><div class="col grow" style="min-width:0"><span class="f14 w6 ell">团队执行器 · 上海机房 2</span><span class="f12 t3">今天 10:12 周某登记</span></div><span class="tag tg-o">等核对</span></div>
  </div>
  <div class="minfo" style="margin-top:12px">{I("monitor",15,2,"color:var(--text-3);flex:none;margin-top:2px")}<span>手机上不存空间密钥。核对执行器、请托管人、找回密钥要在电脑上做。</span></div>
  <div class="sec2">托管人</div>
  <div class="card2" style="padding:2px 0">
    <div class="mrow"><span class="av2" style="width:36px;height:36px;border-radius:50%;background:linear-gradient(155deg,#3478F6,#5B21B6);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px">林</span><div class="col grow"><span class="f14 w6">林某（你）</span><span class="f12 t3">恢复码已保存</span></div></div>
    <div class="mrow"><span class="av2" style="width:36px;height:36px;border-radius:50%;background:linear-gradient(155deg,#F59E0B,#EF4444);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px">周</span><div class="col grow"><span class="f14 w6">周某</span><span class="f12 t3">换了新电脑，还没找回</span></div></div>
  </div>
</div>""")

p4 = mphone(f"""{mnav("插件", "需求看板")}
<div class="pad" style="margin-top:6px">
  <div class="mwarn">{I("alert",15,2.2,"color:var(--ink-orange);flex:none;margin-top:2px")}<span><b>已暂停使用。</b>这个插件由作者托管，端到端加密下拿不到它的访问令牌。改成跑在我们的执行器上就能恢复。</span></div>
  <div class="sec2">运行在</div>
  <div class="card2" style="padding:2px 0">
    <div class="mrow"><span class="mi">{I("globe",17,2)}</span><div class="col grow"><span class="f14 w6">作者的服务器</span><span class="f12 t3">dev-tools 团队托管</span></div><span class="tag tg-n">已暂停</span></div>
  </div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">改成跑在我们的执行器上</button></div>""")

m_style = LG.m_style + M_EXTRA + ".av2{flex:none}"
mobile = HEAD.format(t="端到端加密 · 移动端", css="m.css", style=m_style) + f"""<div class="board" style="width:1880px;gap:44px">
<div class="col3">{p1}<div class="lbl">填连接器令牌<em>在手机上就加密</em></div></div>
<div class="col3">{p2}<div class="lbl">个人执行账号<em>先核对发布执行器</em></div></div>
<div class="col3">{p3}<div class="lbl">组织 · 数据加密<em>手机上只能看，不存密钥</em></div></div>
<div class="col3">{p4}<div class="lbl">作者托管的插件<em>端到端加密时暂停</em></div></div>
</div>""" + TAIL

for name, html in {
    "e2e-setup-pc.html": setup,
    "e2e-recover-pc.html": recover,
    "e2e-verify-pc.html": verify,
    "e2e-secrets-pc.html": secrets,
    "e2e-m.html": mobile,
}.items():
    (OUT / name).write_text(html, encoding="utf-8")
    print("→", OUT / name)
