#!/usr/bin/env python3
"""手机上换界面语言（01 §10.14）：账号与空间里的「界面语言」、选择面板、换成英文后、没网时。
外壳复用 shell_m.py，控件用组件库 .cc-m-*。
用法：python3 scripts/gen-mobile-language.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402

ZH = dict(back="设置", title="账号与工作空间", tag="我的账号", ws="工作空间", note="2 个 · 点一下就切换", org="团队", me="个人", mine="alex 的个人空间",
          code="输入邀请口令加入别的团队", pers="个性化", pers_v="已写", lang="界面语言", now="简体中文 (zh-CN)", out="退出登录")
EN = dict(back="Settings", title="Account and workspaces", tag="My account", ws="Workspaces", note="2 · tap to switch", org="Team", me="Personal",
          mine="alex's workspace", code="Enter an invite code to join another team", pers="Personalization", pers_v="Set", lang="Display language", now="English (en-US)", out="Sign out")


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else '') + (f' style="{st}"' if st else '') + '></i>'


def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def ws(ic, bg, name, sub, on=False):
    mark = f'<span style="color:var(--ink-blue)">{I("check",17,2.6)}</span>' if on else ""
    return (f'<div class="ir" style="min-height:58px"><span class="ii" style="width:32px;height:32px;background:{bg};font-size:13px;font-weight:700">{ic}</span>'
            f'<div class="col grow" style="min-width:0;gap:2px"><span class="f14 w6 ell">{name}</span><span class="f12 t3 ell">{sub}</span></div>{mark}</div>')


def ir(ic, bg, name, val=""):
    return f'<div class="ir"><span class="ii" style="background:{bg}">{I(ic,15,2.2)}</span><span class="grow">{name}</span><em>{val}{I("chevr",14)}</em></div>'


def account(t):
    return f'''<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{t["back"]}</span><span style="text-align:center;font-weight:600;font-size:15px;white-space:nowrap">{t["title"]}</span><span aria-hidden="true"></span></div>
<div class="pad" style="padding-top:6px">
  <div class="grp glass" style="padding:12px 14px"><div class="row g12"><span class="me" style="width:52px;height:52px;font-size:19px;flex:none">A</span>
    <div class="col grow" style="min-width:0;gap:2px"><span class="f17 w7">alex</span><span class="f12 t3 ell">alex@company.com</span></div><span class="tag">{t["tag"]}</span></div></div>
  <div class="gh">{t["ws"]}<em style="color:var(--text-3);font-weight:500">{t["note"]}</em></div>
  <div class="grp glass">{ws("星","var(--blue)","星辰研发中心",t["org"],True)}{ws(I("user",15,2.4),"var(--text-3)",t["mine"],t["me"])}</div>
  <div class="grp glass" style="margin-top:14px">{ir("link","var(--purple)",t["code"])}{ir("spark","var(--orange)",t["pers"],t["pers_v"])}{ir("globe","var(--blue)",t["lang"],t["now"])}</div>
  <div class="grp glass" style="margin-top:14px"><div class="ir" style="justify-content:center;color:var(--ink-red);font-weight:600">{t["out"]}</div></div>
</div>'''


def opt(name, on=False):
    mark = f'<span style="color:var(--ink-blue)">{I("check",18,2.6)}</span>' if on else ""
    return f'<div class="row g10" style="min-height:52px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:16px{";font-weight:600" if on else ""}">{name}</span>{mark}</div>'


def sheet(err=""):
    e = f'<div class="f13" style="color:var(--ink-red);margin-top:8px;line-height:1.5">{err}</div>' if err else ""
    return phone(account(ZH), f'''<div class="cc-m-scrim" style="position:absolute;inset:0"></div><div class="sheet"><div class="grab"></div>
<div style="font-size:18px;font-weight:700">界面语言</div><div class="f13 t3" style="margin:3px 0 10px">记在账号上，电脑和手机一起换</div>
{opt("跟随系统")}{opt("简体中文 (zh-CN)",True)}{opt("English (en-US)")}{e}</div>''')


PHONES = [
    (phone(account(ZH)), "账号与工作空间", "「界面语言」写着现在用的语言"),
    (sheet(), "选界面语言", "点一下就换，面板自己收起"),
    (phone(account(EN)), "换成英文以后", "停在原来的页面，不用重新登录"),
    (sheet("连不上服务，请检查网络后重试"), "没网时", "语言不变，面板不收起，可以再点一次"),
]
cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in PHONES)
(OUT / "m-language.html").write_text(f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 界面语言</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1880px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>''', encoding="utf-8")
print("→", OUT / "m-language.html")
