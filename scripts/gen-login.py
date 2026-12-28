#!/usr/bin/env python3
"""生成登录与注册页：
- reference/src/v5/login-pc.html（1440×900）：PC 独立邮箱登录
- reference/src/v5/register-pc.html（1440×900）：PC 独立邮箱注册（带 6 位邮箱验证码）
- reference/src/v5/login-m.html（4 屏，1880×1000）：邮箱登录 / 邮箱注册 / 密码错误 / 登录过期回到原工单
- reference/src/v5/login-invite-only-pc.html（1440×900）、login-invite-only-m.html（1 屏，520×1000）：
  只能凭邀请注册（或不发邮件）时的登录页：没有「登录 | 注册」分段，底部说怎么拿到账号
- reference/src/v5/sso-pc.html（1920×900）、sso-error-pc.html（1440×900）、sso-m.html（1880×1000）：单点登录（M3p）
账号体系（用户 2026-11-24 定）：云匠拥有独立注册与登录（邮箱 + 密码，注册带邮箱验证码；私有部署支持开关开放/仅邀请注册）；
GitLab / GitHub / Jira / Tita 等外部工具登录后通过「连接器 + 触发器」接入。
- reference/src/v5/cli-login-pc.html（1440×900）、cli-login-ends-pc.html（1440×900）：命令行登录的同意页和三种结果（AL2b）
用法：python3 scripts/gen-login.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402

HEAD = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{t}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="{css}">
<script>(function(){{var q=new URLSearchParams(location.search);var h=document.documentElement;if(q.get('mode')==='dark')h.classList.add('dark');h.classList.add('s-'+(q.get('s')||'def'))}})()</script>
<style>{style}</style></head><body>'''
TAIL = '<script src="icons.js"></script></body></html>'

COMMON = '''
.aura{position:absolute;border-radius:50%;background:conic-gradient(from 210deg,#4F8BFF,#9B5CFF,#FF5FA8,#FFB14A,#4FD1FF,#4F8BFF);filter:blur(70px);opacity:.36}
html.dark .aura{opacity:.46}
.ring{position:absolute;border-radius:50%;border:1px solid color-mix(in srgb,var(--text) 7%,transparent)}
.nm{font-family:"Hiragino Sans GB","PingFang SC",sans-serif;font-weight:600;letter-spacing:2.8px;color:var(--text)}
.sub{font-family:"Optima","Avenir Next",sans-serif;letter-spacing:3.2px;text-transform:uppercase;font-weight:700;background:linear-gradient(90deg,#3B6FE8,#7C4DDB);-webkit-background-clip:text;-webkit-text-fill-color:transparent;opacity:.88}
html.dark .sub{background:var(--brand-grad);-webkit-background-clip:text;-webkit-text-fill-color:transparent;opacity:.92}
.pri{background:var(--btn-pri-bg);color:#fff;box-shadow:0 12px 26px -10px color-mix(in srgb,var(--btn-pri-bg) 85%,transparent)}
.sec{background:var(--fill);color:var(--text)}
.ib{border-radius:50%;display:flex;align-items:center;justify-content:center;flex:none}
.ib-b{background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue)}
.hr{height:1px;background:var(--hair)}
.lnk{color:var(--ink-blue);font-weight:600}
.pill{display:inline-flex;align-items:center;gap:7px;height:26px;padding:0 12px;border-radius:var(--r-full);font-size:12px;font-weight:600;color:var(--text-2);box-shadow:none!important}
.lab{font-size:12px;font-weight:600;color:var(--text-2);margin:0 0 6px 2px}
.inp{height:var(--ctl-lg);border-radius:var(--r-lg);background:var(--well);border:1px solid var(--hair);display:flex;align-items:center;gap:10px;padding:0 14px;font-size:14px;color:var(--text)}
.inp>i,.inp>svg{color:var(--text-3);flex:none}
.inp.focus{background:var(--glass-2);border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo)}
.inp.ro{background:transparent;border-color:var(--hair)}
.dots{letter-spacing:3px;font-size:15px}
.bd{width:18px;height:18px;border-radius:5px;color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none}
.bd-in{background:linear-gradient(155deg,#3B8BFF,#1D6FE0)}
.bd-up{background:linear-gradient(155deg,#A86BFF,#6D3DF0)}
.inp.err{background:color-mix(in srgb,var(--red) 7%,var(--glass-2));border-color:var(--red);box-shadow:0 0 0 3px var(--error-halo)}
.errt{display:flex;align-items:center;gap:6px;color:var(--ink-red);font-size:12.5px;font-weight:600;margin:8px 0 0 2px}
.ck{width:18px;height:18px;border-radius:5px;background:var(--btn-pri-bg);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none;position:relative}
.cbtn{height:28px;padding:0 10px;border-radius:var(--r-sm);background:var(--glass-2);border:1px solid var(--border-ctl);font-size:12px;font-weight:600;color:var(--ink-blue);display:inline-flex;align-items:center;white-space:nowrap;position:relative}
.cbtn.sent{color:var(--text-3)}
'''

MAIL = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/></svg>'
SHIELD = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v6c0 5-3.5 8-7 9-3.5-1-7-4-7-9V6l7-3z"/><path d="M9.5 12l1.8 1.8 3.2-3.6"/></svg>'
PLUG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a6 6 0 0 1-12 0V8z"/></svg>'
IN_IC = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/></svg>'
UP_IC = '<svg width="11" height="11" viewBox="0 0 24 24" fill="#fff"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg>'
USER = '<i data-i="user" data-s="17"></i>'
LOCK = '<i data-i="lock" data-s="17"></i>'
EYE = '<i data-i="eye" data-s="17" style="color:var(--text-3)"></i>'
DOTS = '<span class="dots grow">••••••••••</span>'
CHECK = '<i data-i="check" data-s="14" data-w="3"></i>'


def seg(sel):
    a = ' class="on"' if sel == 'in' else ''
    b = ' class="on"' if sel == 'up' else ''
    return f'<div class="cc-seg cc-seg-lg" style="width:100%;display:flex"><span{a} style="flex:1"><b class="bd bd-in">{IN_IC}</b>登录</span><span{b} style="flex:1"><b class="bd bd-up">{UP_IC}</b>注册</span></div>'


# ---------------- PC ----------------
pc_style = COMMON + '''
.root{display:block;background:var(--wall)}
.card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:var(--r-panel);display:flex;flex-direction:column;z-index:2}
.btnL{height:44px;border-radius:var(--r-lg);border:0;font-size:15px;font-weight:600;display:flex;align-items:center;justify-content:center;gap:9px;width:100%}
.ft{position:absolute;left:0;right:0;bottom:34px;display:flex;justify-content:center}
.ver{position:absolute;right:30px;top:26px;font-size:12px;color:var(--text-3)}
'''

pc_login_card = f'''<div class="card glass" style="width:430px;padding:34px 38px 28px;align-items:stretch">
  <div style="display:flex;flex-direction:column;align-items:center">
    <img src="logo.svg" width="96" height="96" alt="" style="margin:-8px 0 -4px">
    <div class="nm" style="font-size:26px">云匠</div>
    <div class="sub" style="font-size:12px;margin-top:6px">CloudCraft</div>
  </div>
  <div style="margin-top:24px">{seg('in')}</div>
  <div style="margin-top:18px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp focus">{LOCK}{DOTS}{EYE}</div></div>
  <div class="row m-act-row" style="margin-top:8px;font-size:13px"><span class="ck">{CHECK}</span><span class="t2" style="margin-left:7px">记住我</span><span class="grow"></span><span class="lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center">忘记密码？</span></div>
  <button class="btnL pri" style="margin-top:20px">登录</button>
  <div class="row" style="margin-top:14px;gap:10px;align-items:center"><span class="hr grow"></span><span class="f12 t3">或</span><span class="hr grow"></span></div>
  <button class="btnL sec" style="margin-top:12px"><i data-i="key" data-s="16"></i>用单点登录</button>
  <div class="f12 t3" style="margin-top:12px;text-align:center">私有部署可在设置中切换「开放注册 / 仅邀请注册」</div>
</div>'''

pc_register_card = f'''<div class="card glass" style="width:440px;padding:28px 36px 24px;align-items:stretch">
  <div style="display:flex;flex-direction:column;align-items:center">
    <img src="logo.svg" width="84" height="84" alt="" style="margin:-6px 0 -4px">
    <div class="nm" style="font-size:24px">云匠</div>
    <div class="sub" style="font-size:11.5px;margin-top:4px">CloudCraft</div>
  </div>
  <div style="margin-top:18px">{seg('up')}</div>
  <div style="margin-top:14px"><div class="lab">工作邮箱</div><div class="inp">{MAIL}<span class="grow">alex@company.com</span></div></div>
  <div style="margin-top:10px"><div class="lab">邮箱验证码 <span class="f11 t3" style="margin-left:auto;font-weight:400">验证后自动查待加入邀请，防孤岛</span></div><div class="inp focus">{SHIELD}<span class="grow mono" style="letter-spacing:2px;font-weight:600">482 910</span><span class="cbtn sent">58s 后重发</span></div></div>
  <div style="display:grid;grid-template-columns:1fr 1.25fr;gap:10px;margin-top:10px">
    <div><div class="lab">昵称</div><div class="inp">{USER}<span class="grow">Alex</span></div></div>
    <div><div class="lab">设置密码</div><div class="inp">{LOCK}<span class="grow t3" style="font-size:13px">8 位以上字母数字</span></div></div>
  </div>
  <div style="margin-top:10px"><div class="lab">工作空间 / 团队名称 <span class="f11 t3" style="margin-left:auto;font-weight:400">个人使用可留空</span></div><div class="inp"><i data-i="layers" data-s="15" style="color:var(--text-3)"></i><span class="grow t3" style="font-size:13px">如：星辰前端团队（个人留空自动建个人空间）</span></div></div>
  <button class="btnL pri" style="margin-top:16px">下一步 · 验证并入驻</button>
  <div class="f12 t3" style="margin-top:10px;text-align:center">注册即同意服务条款与隐私政策 · 绝不前置公开企业列表</div>
</div>'''


def pc_wrap(title, card_html, foot_text):
    return HEAD.format(t=title, css="pc.css", style=pc_style) + f'''<div class="root">
  <div class="ring" style="width:620px;height:620px;left:410px;top:140px"></div>
  <div class="ring" style="width:900px;height:900px;left:270px;top:0"></div>
  <div class="aura" style="width:420px;height:420px;left:510px;top:240px"></div>
  <span class="ver">v1.0 · 一期</span>
  {card_html}
  <div class="ft"><span class="pill glass">{PLUG}{foot_text}</span></div>
</div>''' + TAIL


# 只能凭邀请注册（或不发邮件）、又没带邀请打开：没有注册入口，告诉他找管理员要邀请链接
INVITE_NOTE = '<div class="row" style="gap:8px;align-items:flex-start;padding:10px 12px;border-radius:12px;background:var(--fill);font-size:12.5px;line-height:1.55;color:var(--text-2)"><span style="color:var(--text-3);flex:none;display:inline-flex;margin-top:1px">' + MAIL + '</span><span>还没有账号？这里只能凭邀请加入。请管理员发一条邀请链接给你，打开就能设好密码加入。</span></div>'
pc_invite_only_card = f'''<div class="card glass" style="width:430px;padding:34px 38px 28px;align-items:stretch">
  <div style="display:flex;flex-direction:column;align-items:center">
    <img src="logo.svg" width="96" height="96" alt="" style="margin:-8px 0 -4px">
    <div class="nm" style="font-size:26px">云匠</div>
    <div class="sub" style="font-size:12px;margin-top:6px">CloudCraft</div>
  </div>
  <div style="margin-top:28px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp focus">{LOCK}{DOTS}{EYE}</div></div>
  <div class="row m-act-row" style="margin-top:8px;font-size:13px"><span class="ck">{CHECK}</span><span class="t2" style="margin-left:7px">记住我</span><span class="grow"></span><span class="lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center">忘记密码？</span></div>
  <button class="btnL pri" style="margin-top:20px">登录</button>
  <div style="margin-top:16px">{INVITE_NOTE}</div>
</div>'''

pc_login = pc_wrap("登录 · PC", pc_login_card, "GitLab · GitHub · Jira · Tita 登录后通过「连接器」接入")
pc_register = pc_wrap("注册 · PC", pc_register_card, "注册后即可建项目，通过「连接器 + 触发器」自动开工")
pc_invite_only = pc_wrap("登录 · 仅邀请注册 · PC", pc_invite_only_card, "GitLab · GitHub · Jira · Tita 登录后通过「连接器」接入")

# ---------------- 移动端 ----------------
m_style = COMMON + '''
.board{width:1880px;gap:44px}
.mid{position:absolute;left:0;right:0;display:flex;flex-direction:column;align-items:center}
.pad{position:absolute;left:22px;right:22px}
.ctx{border-radius:20px;padding:14px 16px}
.inp{height:var(--m-input-h);font-size:14.5px}
.cc-seg-lg{height:var(--m-seg-h)}
.ck{width:22px;height:22px;border-radius:6px}.ck::before{content:"";position:absolute;inset:-11px}
.cbtn::before{content:"";position:absolute;inset:-8px -4px;min-height:var(--m-touch)}
.m-act-row{min-height:var(--m-touch)}
'''


def phone(inner):
    return f'<div class="phone"><div class="scr">{status}{inner}<div class="home"></div></div></div>'


head_logo = '''<div class="aura" style="width:130px;height:130px;left:129px;top:88px"></div>
<div class="mid" style="top:84px"><img src="logo.svg" width="108" height="108" style="position:relative" alt="">
<div class="nm" style="font-size:24px">云匠</div><div class="sub" style="font-size:11.5px;margin-top:5px">CloudCraft</div></div>'''

# 1 邮箱登录
p1 = phone(f'''{head_logo}
<div class="pad" style="top:280px">{seg('in')}
  <div style="margin-top:18px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp focus">{LOCK}{DOTS}{EYE}</div></div>
  <div class="row m-act-row" style="margin-top:8px;font-size:13px"><span class="ck">{CHECK}</span><span class="t2" style="margin-left:7px">记住我</span><span class="grow"></span><span class="lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center">忘记密码？</span></div>
</div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">登录</button>
<button class="bigbtn sec" style="margin-top:10px"><i data-i="key" data-s="16"></i>用单点登录</button>
<div class="f12 t3" style="text-align:center;margin-top:11px">GitLab / Jira / Tita 登录后通过连接器接入</div></div>
''')

# 2 邮箱注册
p2 = phone(f'''{head_logo}
<div class="pad" style="top:280px">{seg('up')}
  <div style="margin-top:16px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">alex@studio.dev</span></div></div>
  <div style="margin-top:12px"><div class="lab">邮箱验证码</div><div class="inp focus">{SHIELD}<span class="grow mono" style="letter-spacing:2px;font-weight:600">482 910</span><span class="cbtn sent">58s</span></div></div>
  <div style="margin-top:12px"><div class="lab">设置密码</div><div class="inp">{LOCK}<span class="grow t3" style="font-size:13.5px">8 位以上字母与数字</span>{EYE}</div></div>
</div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">创建云匠账号</button>
<div class="f12 t3" style="text-align:center;margin-top:11px">注册即同意服务条款与隐私政策</div></div>
''')

# 3 登录密码错误
p3 = phone(f'''{head_logo}
<div class="pad" style="top:280px">{seg('in')}
  <div style="margin-top:18px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp err">{LOCK}{DOTS}{EYE}</div>
  <div class="errt"><i data-i="alert" data-s="14"></i>邮箱或密码不对，请检查后重试</div></div>
  <div class="row m-act-row" style="margin-top:8px;font-size:13px"><span class="ck">{CHECK}</span><span class="t2" style="margin-left:7px">记住我</span><span class="grow"></span><span class="lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center">忘记密码？</span></div>
</div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">登录</button>
<div class="f12 t3" style="text-align:center;margin-top:11px">忘记密码可通过注册邮箱重置</div></div>
''')

# 4 登录过期（从通知进入）
p4 = phone(f'''
<div class="aura" style="width:110px;height:110px;left:139px;top:96px"></div>
<div class="mid" style="top:96px"><img src="logo.svg" width="96" height="96" style="position:relative" alt="">
<div style="font-size:22px;font-weight:800;margin-top:4px">登录已过期</div>
<div class="f14 t2" style="margin-top:6px">重新登录后，直接回到刚才的工单</div></div>
<div class="pad ctx glass" style="top:292px">
  <div class="row g12"><span class="ib ib-b" style="width:36px;height:36px"><i data-i="bell" data-s="17"></i></span>
  <div class="grow"><div class="f12 t3">你点开的通知</div><div class="row g6" style="margin-top:3px"><span class="mono f14" style="font-weight:600">TK-20871</span><span class="f13 t2">待你审核</span></div></div>
  <i data-i="lock" data-s="16" style="color:var(--text-3)"></i></div>
  <div class="f12 t3" style="margin-top:9px">登录前不显示工单内容</div>
</div>
<div class="pad" style="top:430px">
  <div class="inp ro">{MAIL}<span class="grow">lin.x@company.com</span><span class="f13 lnk">换账号</span></div>
  <div class="inp focus" style="margin-top:12px">{LOCK}{DOTS}{EYE}</div>
</div>
<div class="pad" style="bottom:88px"><button class="bigbtn pri">登录并打开工单</button>
<div class="f12 t3" style="text-align:center;margin-top:11px">换成无权账号登录时，不显示工单内容</div></div>
<div class="mid" style="bottom:28px"><div class="f13 lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center;padding:0 12px">先去首页</div></div>''')

m = HEAD.format(t="登录与注册 · 移动端", css="m.css", style=m_style) + f'''<div class="board">
<div class="col3">{p1}<div class="lbl">邮箱登录<em>顶部分段切换登录 / 注册</em></div></div>
<div class="col3">{p2}<div class="lbl">邮箱注册<em>邮箱 + 6 位验证码 + 密码</em></div></div>
<div class="col3">{p3}<div class="lbl">密码错误<em>就地红框提示</em></div></div>
<div class="col3">{p4}<div class="lbl">登录过期<em>重新登录后回到原工单</em></div></div>
</div>''' + TAIL

# 只能凭邀请注册时的登录
p5 = phone(f'''{head_logo}
<div class="pad" style="top:288px">
  <div><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp focus">{LOCK}{DOTS}{EYE}</div></div>
  <div class="row m-act-row" style="margin-top:8px;font-size:13px"><span class="ck">{CHECK}</span><span class="t2" style="margin-left:7px">记住我</span><span class="grow"></span><span class="lnk" style="min-height:var(--m-touch);display:inline-flex;align-items:center">忘记密码？</span></div>
</div>
<div class="pad" style="bottom:56px"><div style="margin-bottom:14px">{INVITE_NOTE}</div><button class="bigbtn pri">登录</button></div>
''')
m_invite_only = HEAD.format(t="登录 · 仅邀请注册 · 移动端", css="m.css", style=m_style + ".board{width:520px}") + f'''<div class="board">
<div class="col3">{p5}<div class="lbl">只能凭邀请注册<em>没有注册入口</em></div></div>
</div>''' + TAIL

# ---------------- 单点登录（M3p） ----------------
KEY = '<i data-i="key" data-s="16"></i>'
board_style = pc_style + """
.sboard{display:flex;align-items:center;justify-content:center;gap:28px;height:100%;position:relative;z-index:2}
.scol{display:flex;flex-direction:column;align-items:center;gap:16px}
.scard{border-radius:var(--r-panel);display:flex;flex-direction:column;width:400px;height:560px;padding:30px 32px 26px}
.slbl{font-size:14px;font-weight:600;color:var(--text-2)}.slbl em{font-style:normal;font-weight:400;color:var(--text-3);margin-left:8px;font-size:12.5px}
.hero{display:flex;flex-direction:column;align-items:center;text-align:center}
.ib-o{background:color-mix(in srgb,var(--orange) 16%,transparent);color:var(--ink-orange)}
.ib-g{background:color-mix(in srgb,var(--green) 16%,transparent);color:var(--ink-green)}
.ib-r{background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--ink-red)}
.note{display:flex;gap:8px;padding:10px 12px;border-radius:12px;font-size:12.5px;line-height:1.55;color:var(--text-2)}
.note-o{background:color-mix(in srgb,var(--orange) 9%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 28%,transparent)}
.note-f{background:var(--fill)}
.bwin{border-radius:14px;overflow:hidden;border:1px solid var(--stroke);background:var(--glass-2);display:flex;flex-direction:column;flex:1}
.bbar{height:34px;display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--hair);font-size:11.5px;color:var(--text-2)}
.bbar i.d{width:9px;height:9px;border-radius:50%;display:block}
"""


def mini_logo(t, sub):
    return f"""<div class="hero"><img src="logo.svg" width="64" height="64" alt="" style="margin:-6px 0 -2px">
<div style="font-size:19px;font-weight:700;margin-top:6px">{t}</div><div class="f13 t2" style="margin-top:6px;line-height:1.55">{sub}</div></div>"""


def ic_hero(cls, icon, t, sub):
    return f"""<div class="hero"><span class="ib {cls}" style="width:56px;height:56px;margin-top:6px"><i data-i="{icon}" data-s="26" data-w="2.1"></i></span>
<div style="font-size:19px;font-weight:700;margin-top:14px">{t}</div><div class="f13 t2" style="margin-top:6px;line-height:1.6">{sub}</div></div>"""


def board(title, cols, w):
    return HEAD.format(t=title, css="pc.css", style=board_style) + f"""<div class="root" style="width:{w}px">
  <div class="aura" style="width:520px;height:520px;left:{w//2-260}px;top:200px;opacity:.22"></div>
  <div class="sboard">{cols}</div>
</div>""" + TAIL


def col(card, lbl, em):
    return f'<div class="scol"><div class="scard glass">{card}</div><div class="slbl">{lbl}<em>{em}</em></div></div>'


back = '<div class="f13 lnk" style="text-align:center;margin-top:14px">返回邮箱密码登录</div>'
s1 = f"""{mini_logo("用单点登录", "填公司邮箱，用公司的统一账号登录")}
<div style="margin-top:28px"><div class="lab">公司邮箱</div><div class="inp focus">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
<span class="grow"></span>
<button class="btnL pri">在浏览器里继续</button>{back}"""
s2 = f"""{ic_hero("ib-b", "globe", "请在浏览器里完成登录", "已在浏览器里打开公司的登录页。<br>登录好以后会自动回到这里。")}
<div class="row g8" style="justify-content:center;margin-top:22px"><span class="cc-spinner"></span><span class="f13 t2">正在等浏览器里的登录</span></div>
<span class="grow"></span>
<div class="note note-f" style="margin-bottom:14px"><i data-i="link" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>浏览器没打开？<span class="lnk">复制登录链接</span>，粘贴到浏览器里打开。10 分钟内有效。</span></div>
<button class="btnL sec">重新打开浏览器</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">取消</div>"""
s3 = f"""<div class="bwin">
  <div class="bbar"><i class="d" style="background:#FF5F57"></i><i class="d" style="background:#FEBC2E"></i><i class="d" style="background:#28C840"></i><span class="mono" style="margin-left:6px">craft.company.com/sso/done</span></div>
  <div class="col" style="flex:1;align-items:center;justify-content:center;padding:0 22px 20px">
    {ic_hero("ib-g", "check", "已登录云匠", "可以关掉这个页面，回到云匠客户端。")}
    <button class="btnL pri" style="margin-top:24px;width:auto;padding:0 28px">打开云匠</button>
    <div class="f12 t3" style="margin-top:12px">客户端没有自动打开时点这里</div>
  </div>
</div>"""
s4 = f"""{mini_logo("欢迎回来，林某", "星辰研发中心 · 用公司统一登录进入")}
<div class="row g10" style="margin-top:30px;padding:12px 14px;border-radius:14px;background:var(--fill)">
  <span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(150deg,#FBC38A,#F08A3C)">林</span>
  <div class="col grow"><span class="f13 w6">林某</span><span class="f12 t3">lin.x@company.com</span></div>
  <span class="tag tg-g" style="height:22px;font-size:11px">已登录</span>
</div>
<div class="f12 t3" style="margin-top:12px;line-height:1.6">第一次用单点登录时，如果还没有云匠账号，会按管理员的设置自动建好账号、加入空间。</div>
<span class="grow"></span>
<div class="row g8" style="justify-content:center"><span class="cc-spinner cc-spinner-sm"></span><span class="f13 t2">正在打开工作台</span></div>"""
sso_flow = board("单点登录 · PC", col(s1, "1 填公司邮箱", "按邮箱域名找公司的登录方式")
                 + col(s2, "2 在浏览器里登录", "用系统浏览器，不在客户端里输公司密码")
                 + col(s3, "3 浏览器里登录完成", "自动回到客户端")
                 + col(s4, "4 回到客户端", "进工作台"), 1920)

e1 = f"""{mini_logo("用单点登录", "填公司邮箱，用公司的统一账号登录")}
<div style="margin-top:28px"><div class="lab">公司邮箱</div><div class="inp err">{MAIL}<span class="grow">lin.x@company.org</span></div>
<div class="errt" style="align-items:flex-start;line-height:1.5"><i data-i="alert" data-s="14" style="margin-top:2px"></i><span><span class="mono">company.org</span> 的邮箱还不能用单点登录，请用邮箱密码登录。</span></div></div>
<span class="grow"></span>
<button class="btnL pri">用邮箱密码登录</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">换一个邮箱</div>"""
e2 = f"""{ic_hero("ib-r", "alert", "公司登录没有完成", "公司的登录页没有放行，可能是还没给你开通云匠。找公司管理员确认后再试。")}
<div class="note note-f" style="margin-top:22px"><i data-i="help" data-s="14" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>身份提供方的说明：<span class="mono">access_denied</span>。把这句发给管理员，方便他查。</span></div>
<span class="grow"></span>
<button class="btnL pri">重试</button>
<div class="f13 t2" style="text-align:center;margin-top:14px">返回登录</div>"""
e3 = f"""<div class="hero"><img src="logo.svg" width="64" height="64" alt="" style="margin:-6px 0 -2px"><div style="font-size:19px;font-weight:700;margin-top:6px">登录</div></div>
<div style="margin-top:22px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
<div style="margin-top:12px"><div class="lab">密码</div><div class="inp">{LOCK}{DOTS}{EYE}</div></div>
<div class="note note-o" style="margin-top:14px"><i data-i="key" data-s="14" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span><b class="mono">@company.com</b> 的邮箱要用公司账号单点登录，不能用密码登录。</span></div>
<span class="grow"></span>
<button class="btnL pri">{KEY}用单点登录</button>
<div class="f12 t3" style="text-align:center;margin-top:12px">公司的登录出问题时，找空间拥有者</div>"""
sso_err = board("单点登录 · 异常 · PC", col(e1, "这个邮箱没开单点登录", "就地提示，引导回邮箱密码")
                + col(e2, "公司登录没有完成", "身份提供方拒绝或出错")
                + col(e3, "要求必须用单点登录", "密码登录被拦下"), 1440)

# 移动端
mm = lambda t, sub: f"""<div class="aura" style="width:110px;height:110px;left:139px;top:96px"></div>
<div class="mid" style="top:96px"><img src="logo.svg" width="88" height="88" style="position:relative" alt="">
<div style="font-size:21px;font-weight:800;margin-top:4px">{t}</div><div class="f14 t2" style="margin-top:6px;text-align:center;padding:0 30px;line-height:1.55">{sub}</div></div>"""
mi = lambda cls, icon, t, sub: f"""<div class="mid" style="top:150px"><span class="ib {cls}" style="width:64px;height:64px"><i data-i="{icon}" data-s="30" data-w="2.1"></i></span>
<div style="font-size:21px;font-weight:800;margin-top:16px">{t}</div><div class="f14 t2" style="margin-top:8px;text-align:center;padding:0 34px;line-height:1.6">{sub}</div></div>"""
m_ext = """
.ib-o{background:color-mix(in srgb,var(--orange) 16%,transparent);color:var(--ink-orange)}
.ib-r{background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--ink-red)}
.note{display:flex;gap:8px;padding:12px 14px;border-radius:14px;font-size:13px;line-height:1.55;color:var(--text-2)}
.note-o{background:color-mix(in srgb,var(--orange) 9%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 28%,transparent)}
.note-f{background:var(--fill)}
"""
q1 = phone(f"""{mm("用单点登录", "填公司邮箱，用公司的统一账号登录")}
<div class="pad" style="top:330px"><div class="lab">公司邮箱</div><div class="inp focus">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">继续</button>
<div class="f13 lnk" style="text-align:center;min-height:var(--m-touch);display:flex;align-items:center;justify-content:center;margin-top:4px">返回邮箱密码登录</div></div>""")
q2 = phone(f"""{mi("ib-b", "globe", "正在登录", "公司的登录页在系统浏览器里打开，登录好以后自动回到云匠。")}
<div class="mid" style="top:360px"><div class="row g8"><span class="cc-spinner"></span><span class="f14 t2">正在等公司的登录</span></div></div>
<div class="pad" style="bottom:56px"><button class="bigbtn sec">重新打开</button>
<div class="f13 t2" style="text-align:center;min-height:var(--m-touch);display:flex;align-items:center;justify-content:center;margin-top:4px">取消</div></div>""")
q3 = phone(f"""{head_logo}
<div class="pad" style="top:280px">{seg('in')}
  <div style="margin-top:18px"><div class="lab">邮箱</div><div class="inp">{MAIL}<span class="grow">lin.x@company.com</span></div></div>
  <div style="margin-top:14px"><div class="lab">密码</div><div class="inp">{LOCK}{DOTS}{EYE}</div></div>
  <div class="note note-o" style="margin-top:14px"><i data-i="key" data-s="15" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span><b class="mono">@company.com</b> 的邮箱要用公司账号单点登录，不能用密码登录。</span></div>
</div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">{KEY}用单点登录</button>
<div class="f12 t3" style="text-align:center;margin-top:11px">公司的登录出问题时，找空间拥有者</div></div>""")
q4 = phone(f"""{mi("ib-r", "alert", "公司登录没有完成", "公司的登录页没有放行，可能是还没给你开通云匠。找公司管理员确认后再试。")}
<div class="pad" style="top:400px"><div class="note note-f"><i data-i="help" data-s="15" style="color:var(--text-3);flex:none;margin-top:2px"></i><span>身份提供方的说明：<span class="mono">access_denied</span>。把这句发给管理员，方便他查。</span></div></div>
<div class="pad" style="bottom:56px"><button class="bigbtn pri">重试</button>
<div class="f13 t2" style="text-align:center;min-height:var(--m-touch);display:flex;align-items:center;justify-content:center;margin-top:4px">返回登录</div></div>""")
m_sso = HEAD.format(t="单点登录 · 移动端", css="m.css", style=m_style + m_ext) + f"""<div class="board">
<div class="col3">{q1}<div class="lbl">填公司邮箱<em>登录页点「用单点登录」进来</em></div></div>
<div class="col3">{q2}<div class="lbl">在系统浏览器里登录<em>登好自动回来</em></div></div>
<div class="col3">{q3}<div class="lbl">要求必须用单点登录<em>密码登录被拦下</em></div></div>
<div class="col3">{q4}<div class="lbl">公司登录没有完成<em>身份提供方拒绝或出错</em></div></div>
</div>""" + TAIL
# ---------------- 命令行登录（AL2b，10 §9.5） ----------------
def cli_row(icon, k, v, sub="", right=""):
    s = f'<span class="f12 t3">{sub}</span>' if sub else ""
    return f"""<div class="row" style="gap:11px;padding:11px 14px;border-top:1px solid var(--hair)"><i data-i="{icon}" data-s="16" style="color:var(--text-3);flex:none"></i>
<span class="f13 t2" style="width:64px;flex:none">{k}</span><div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6">{v}</span>{s}</div>{right}</div>"""


def cli_can(icon, t):
    return f'<div class="row f13 t2" style="gap:8px;align-items:flex-start;line-height:1.55"><i data-i="{icon}" data-s="14" style="color:var(--text-3);flex:none;margin-top:4px"></i><span>{t}</span></div>'


cli_card = f"""<div class="card glass" style="width:500px;padding:30px 36px 28px;align-items:stretch">
  {ic_hero("ib-b", "terminal", "让命令行登录云匠？", "有一台电脑在终端里运行了 <span class='mono'>cloudcraft login</span>。<br>同意以后，它就用你的身份和 AI 同事说话。")}
  <div style="margin-top:18px;border-radius:14px;background:var(--glass-2);border:1px solid var(--stroke);overflow:hidden">
    <div class="row" style="gap:11px;padding:12px 14px"><i data-i="key" data-s="16" style="color:var(--text-3);flex:none"></i><span class="f13 t2" style="width:64px;flex:none">核对号码</span><span class="mono grow" style="font-size:19px;font-weight:700;letter-spacing:2px">4FA-92C</span><span class="f12 t3">和终端里的一样才同意</span></div>
    {cli_row("monitor", "电脑", "小林的 MacBook Pro")}
    {cli_row("user", "账号", "林某", "lin.x@company.com", '<span class="f12 lnk">换个账号</span>')}
    {cli_row("layers", "空间", '<span class="cc-select cc-select-sm" style="width:100%"><span class="grow">云匠研发</span><i data-i="chevd" data-s="13"></i></span>')}
  </div>
  <div class="col" style="gap:6px;margin-top:14px">
    {cli_can("check", "你能做的事它都能做；要确认的，在终端里按 y 就算同意。")}
    {cli_can("clock", "90 天后要重新登录。想早点停，在「设置 → 我的账号 → 登录钥匙」里作废。")}
  </div>
  <div class="note note-o" style="margin-top:14px"><i data-i="alert" data-s="14" style="color:var(--ink-orange);flex:none;margin-top:2px"></i><span>不是你自己刚运行的，或者号码不一样，就点「取消」。</span></div>
  <div class="row" style="gap:10px;margin-top:18px"><button class="btnL sec" style="flex:1">取消</button><button class="btnL pri" style="flex:1.4">同意登录</button></div>
</div>"""
(OUT / "cli-login-pc.html").write_text(pc_wrap("命令行登录", cli_card, "").replace(pc_style, pc_style + board_style.replace(pc_style, "")).replace(f'<div class="ft"><span class="pill glass">{PLUG}</span></div>', ""), encoding="utf-8")
c1 = f"""{ic_hero("ib-g", "check", "命令行登录好了", "「云匠研发」· 小林的 MacBook Pro<br>可以关掉这个页面，回到终端。")}"""
c2 = f"""{ic_hero("ib-b", "x", "没有登录", "你点了「取消」，那台电脑什么都没拿到。<br>要登录就在终端里再运行一次。")}"""
c3 = f"""{ic_hero("ib-r", "alert", "这次登录没成", "等得太久，或者这个地址用过了。<br>在终端里再运行一次 <span class='mono'>cloudcraft login</span>。")}"""
(OUT / "cli-login-ends-pc.html").write_text(
    board("命令行登录 · 结果", col(c1, "同意以后", "终端里也写着登录好了") + col(c2, "点了取消", "不给钥匙") + col(c3, "没成", "过期、用过，或者地址不完整"), 1440)
    .replace(".scard{", ".scard{justify-content:center;max-height:300px;"), encoding="utf-8")

(OUT / "sso-pc.html").write_text(sso_flow, encoding="utf-8")
(OUT / "sso-error-pc.html").write_text(sso_err, encoding="utf-8")
(OUT / "sso-m.html").write_text(m_sso, encoding="utf-8")

(OUT / "login-pc.html").write_text(pc_login, encoding="utf-8")
(OUT / "register-pc.html").write_text(pc_register, encoding="utf-8")
(OUT / "login-m.html").write_text(m, encoding="utf-8")
(OUT / "login-invite-only-pc.html").write_text(pc_invite_only, encoding="utf-8")
(OUT / "login-invite-only-m.html").write_text(m_invite_only, encoding="utf-8")
print("ok: login-pc.html, register-pc.html, login-m.html, login-invite-only-pc.html, login-invite-only-m.html")
