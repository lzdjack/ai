"""SE「说一句就行，AI 记得住」PC 图共用的零件：确认卡、对话气泡、做完一行一项、状态画板。
gen-learning.py（AI 记住的、教它一次）和 gen-one-line.py（说一句就行）用。"""
from shell_pc import I
from pages_pc import SK_BG

FADE = "-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 36px);mask-image:linear-gradient(0deg,transparent 0,#000 36px)"


def btn(t, kind="sec", off=False):
    return f'<button class="cc-btn cc-btn-sm cc-btn-{kind}"{" disabled style=\"opacity:.45\"" if off else ""}>{t}</button>'


def ck(on=True, off=False, top=0):
    return f'<span class="cbx{" on" if on else ""}" style="flex:none;margin-top:{top}px{";opacity:.4" if off else ""}">{I("check",12,3) if on else ""}</span>'


def note(t, tone="orange", ic="alert"):
    return (f'<div class="row g6 f12" style="padding:8px 11px;border-radius:10px;line-height:1.5;align-items:flex-start;color:var(--ink-{tone});'
            f'background:color-mix(in srgb,var(--{tone}) 11%,transparent)">{I(ic,13,2.2,style="flex:none;margin-top:2px")}<span class="grow">{t}</span></div>')


def head(title, meta="24 小时内有效", ic="book"):
    m = f'<span class="f12 t3" style="flex:none">{meta}</span>' if meta else ""
    return (f'<div class="row g8"><span class="ic-box" style="width:26px;height:26px;border-radius:8px;background:{SK_BG}">{I(ic,13)}</span>'
            f'<span class="f14 w7 grow" style="line-height:1.45">{title}</span>{m}</div>')


def field(text, focus=False):
    ring = "border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo);" if focus else ""
    return f'<div class="cc-textarea" style="height:auto;min-height:0;padding:9px 12px;font-size:13.5px;line-height:1.55;{ring}">{text}</div>'


def foot(*b, left=""):
    return f'<div class="row g8" style="padding-top:11px;border-top:1px solid var(--hair)"><span class="grow f12 t3">{left}</span>{"".join(b)}</div>'


def card(*body, tone="purple"):
    return (f'<div class="card" style="padding:14px 16px;border-color:color-mix(in srgb,var(--{tone}) 38%,var(--stroke))">'
            f'<div class="col g10">{"".join(body)}</div></div>')


def me(t, extra=""):
    return f'<div class="col g6" style="align-items:flex-end"><div class="me" style="font-size:14px;padding:10px 15px;max-width:80%">{t}</div>{extra}</div>'


def ai(t):
    return f'<div class="f14" style="line-height:1.65">{t}</div>'


def one(ic, c, t, s, right=""):
    """一行一项：图标 + 一句话 + 小字"""
    sub = f'<span class="f12 t3" style="line-height:1.5">{s}</span>' if s else ""
    return (f'<div class="row g8" style="padding:9px 12px;border-radius:12px;background:var(--fill);align-items:flex-start"><span style="display:flex;color:var(--ink-{c});margin-top:2px">{I(ic,14,2.6)}</span>'
            f'<div class="col grow" style="gap:1px;min-width:0"><span class="f13 w6" style="line-height:1.45">{t}</span>{sub}</div>{right}</div>')


def shot(w, h, video=False):
    mid = (f'<span style="width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;display:flex;align-items:center;justify-content:center">{I("play",12)}</span>' if video else I("image", 20))
    return (f'<div style="width:{w};height:{h}px;border-radius:12px;background:linear-gradient(150deg,color-mix(in srgb,var(--blue) 18%,var(--glass-2)),var(--glass-2));'
            f'border:1px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--text-3);flex:none">{mid}</div>')


def mono(t):
    return f'<span class="mono" style="font-size:.94em">{t}</span>'


COMPOSER = f'''<div style="padding:6px 40px 18px"><div class="gbord row g10" style="height:54px;padding:0 7px 0 18px"><span class="f14 t3 grow">说一句，或贴张截图</span>{I("mic",17,style="color:var(--text-3)")}{I("paperclip",17,style="color:var(--text-3)")}<span class="snd ai" style="width:40px;height:40px;border-radius:13px">{I("arrowup",17,2.4)}</span></div></div>'''


def chat(sub, body):
    return f'''<main class="glass pn grow" style="min-width:0">
  <div class="row g10" style="padding:14px 22px 12px;border-bottom:1px solid var(--hair)"><span class="orb" style="width:32px;height:32px">{I("spark",15,style="color:#fff")}</span>
    <div class="col grow" style="gap:1px"><span class="f16 w7">主对话</span><span class="f12 t3">{sub}</span></div></div>
  <div class="col g12 grow" style="padding:10px 40px 8px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 28px);mask-image:linear-gradient(180deg,transparent 0,#000 28px)">
    {body}
  </div>
  {COMPOSER}
</main>'''


def board_css(h):
    return f'''.root{{height:{h}px;padding:22px 28px;box-sizing:border-box}}
.sg{{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);gap:18px 18px;width:100%;height:100%}}
.et{{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}}.el{{display:flex;align-items:baseline;gap:8px;padding:0 4px;min-width:0}}
.el .no{{width:20px;height:20px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}}
.el b{{font-size:14.5px;flex:none}}.el em{{font-style:normal;font-size:12px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}}
.ep{{flex:1;min-height:0;border-radius:20px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:11px;padding:14px 16px}}'''


def tile(no, name, when, *body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{"".join(body)}</section></div>'


def board(*tiles):
    return '<div class="sg">' + "".join(tile(i + 1, *t) for i, t in enumerate(tiles)) + '</div>'
