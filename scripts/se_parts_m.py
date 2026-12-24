"""SE「说一句就行，AI 记得住」手机图共用的零件：外壳、导航、确认卡、对话气泡、一行一项、底部面板、展示板。
gen-mobile-learning.py（教它一次、AI 记住的）和 gen-mobile-one-line.py（说一句就行）用。"""
import pathlib

from shell_m import status

OUT = pathlib.Path(__file__).resolve().parent.parent / "reference" / "src" / "v5"
BG = "linear-gradient(160deg,#C58BFF,#6A3DF0)"
SEC, PRI = "background:var(--fill)", "background:var(--btn-pri-bg);color:#fff"


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def link(t, st=""):
    return f'<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;white-space:nowrap;padding-right:6px;min-height:var(--m-touch);display:inline-flex;align-items:center;{st}">{t}</span>'


def nav(back, title, right='<span aria-hidden="true"></span>'):
    return f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px;white-space:nowrap">{title}</span>{right}</div>'


def feed(body, top=108, bottom=104, end=True):
    m = "180deg,transparent 4px,#000 24px" if end else "0deg,transparent 0,#000 28px"
    return (f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;{"justify-content:flex-end;" if end else ""}gap:10px;padding-bottom:4px;overflow:hidden;'
            f'-webkit-mask-image:linear-gradient({m});mask-image:linear-gradient({m})">{body}</div>')


HOME = f'''<div class="pad"><div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div></div>'''
CMP = f'<div class="aicmp glass" style="bottom:34px"><span class="grow t3 ell">说一句，或贴张截图</span>{I("camera",17,st="color:var(--text-3)")}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'


def ck(on=True):
    return f'<span class="cc-m-checkbox{" is-checked" if on else ""}" style="flex:none">{I("check",14,3,"color:#fff") if on else ""}</span>'


def btns(*bs, top=12):
    return f'<div class="row g8" style="margin-top:{top}px">' + "".join(f'<span class="chip" style="flex:1;height:44px;justify-content:center;font-size:14.5px;{st}">{t}</span>' for t, st in bs) + '</div>'


def card(title, body, meta="", ring="purple", ic="book"):
    m = f'<div class="f12 t3" style="margin-top:2px">{meta}</div>' if meta else ""
    return (f'<div class="dcard" style="margin:0;padding:14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--{ring}) 40%,transparent)"><div class="row g8" style="align-items:flex-start"><span style="width:24px;height:24px;border-radius:7px;background:{BG};color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I(ic,13)}</span>'
            f'<div class="grow" style="min-width:0"><div style="font-size:15.5px;font-weight:700;line-height:1.45">{title}</div>{m}</div></div>{body}</div>')


def me(t):
    return f'<div class="row" style="justify-content:flex-end"><div style="max-width:82%;padding:10px 14px;border-radius:18px 18px 5px 18px;background:var(--btn-pri-bg);color:#fff;font-size:15px;line-height:1.5">{t}</div></div>'


def ai(t):
    return f'<div style="font-size:15px;line-height:1.6">{t}</div>'


def ail(at="14:32"):
    return f'<div class="row g8"><span class="aid" style="width:22px;height:22px;border-radius:7px">{I("spark",12)}</span><span class="f12 t3">AI 同事 · {at}</span></div>'


def fld(t, focus=False, h=44):
    ring = ";border-color:var(--focus-ring);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 22%,transparent)" if focus else ""
    return f'<div class="fld" style="height:auto;min-height:{h}px;margin-top:10px;padding:10px 12px;font-size:14.5px;line-height:1.55;white-space:normal;display:block{ring}">{t}</div>'


def one(ic, c, t, s="", right=""):
    sub = f'<span class="f12 t3" style="line-height:1.5">{s}</span>' if s else ""
    return (f'<div class="row g8" style="padding:11px 13px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair);align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:3px">{I(ic,15,2.6)}</span>'
            f'<div class="col grow" style="gap:2px;min-width:0"><span style="font-size:14.5px;font-weight:600;line-height:1.45">{t}</span>{sub}</div>{right}</div>')


def mono(t):
    return f'<span class="mono" style="font-size:.93em">{t}</span>'


def sheet(title, body, right=""):
    return f'''<div class="cc-m-scrim" style="position:absolute;inset:0"></div><div class="sheet"><div class="grab"></div>
<div class="row g8"><span class="grow" style="font-size:18px;font-weight:700;line-height:1.4">{title}</span>{right}</div>{body}</div>'''


def board(name, title, phones, width=0):
    """展示板：phones = [(手机 HTML, 标题, 一句说明)]"""
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in phones)
    st = f' style="width:{width}px;gap:44px"' if width else ""
    (OUT / f"{name}.html").write_text(f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board"{st}>{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>''', encoding="utf-8")
    print("→", OUT / f"{name}.html")
