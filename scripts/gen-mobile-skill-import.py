#!/usr/bin/env python3
"""手机上导入 Skill（01 §13.2b）：选文件、文件链接、粘贴文字，加没读出来和没有权限两种状态。
外壳复用 shell_m.py，控件用组件库 .cc-m-* 和 m.css。
用法：python3 scripts/gen-mobile-skill-import.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else '') + (f' style="{st}"' if st else '') + '></i>'


NAV = f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}Skills</span><span style="text-align:center;font-weight:600;font-size:15px;white-space:nowrap">导入 Skill</span><span aria-hidden="true"></span></div>'


def dock(on=True, err=""):
    e = f'<div class="row g6 f13" style="color:var(--ink-red);padding:2px 6px;line-height:1.45;align-items:flex-start">{I("alert",15,2.2,"flex:none;margin-top:2px")}<span class="grow">{err}</span></div>' if err else ""
    st = "background:var(--btn-pri-bg);color:#fff" + ("" if on else ";opacity:.45")
    return f'<div class="dock2 glass">{e}<button class="bigbtn" style="{st};height:48px">导入为草稿，打开编辑</button><div class="f11 t3" style="text-align:center">导入不会启用到任何项目</div></div>'


def phone(body, bottom):
    return f'<div class="phone"><div class="scr">{status}{NAV}<div class="pad" style="padding-top:2px">{body}</div>{bottom}<div class="home"></div></div></div>'


def seg(items, on, st=""):
    return f'<div class="cc-m-seg" style="{st}">' + "".join(f'<span{" class=\"on\"" if i == on else ""} style="padding:0 4px;white-space:nowrap">{t}</span>' for i, t in enumerate(items)) + "</div>"


def via(on):
    return seg(["文件", "GitLab 链接", "粘贴文字"], on)


def picked(ic, name, meta, read=True):
    tag = '<span class="tag tg-g">已读出</span>' if read else I("chevr", 15, st="color:var(--text-3)")
    m = f'<span class="f12 t3 ell">{meta}</span>' if meta else ""
    return f'<div class="flat2 row g10" style="margin-top:10px;min-height:56px;background:color-mix(in srgb,var(--blue) 8%,transparent);border:1.5px dashed color-mix(in srgb,var(--blue) 45%,transparent)">{I(ic,18,st="color:var(--ink-blue);flex:none")}<div class="col grow" style="min-width:0;gap:2px"><span class="f14 w6 ell">{name}</span>{m}</div>{tag}</div>'


def label(t, right=""):
    return f'<div class="flb" style="display:flex">{t}<span style="margin-left:auto;font-weight:400" class="t3">{right}</span></div>'


def fields(name, desc, kind=0, bad=False):
    ring = ";border-color:var(--red);box-shadow:0 0 0 3px var(--error-halo)" if bad else ""
    return (label("名称", "取自第一个标题") + f'<div class="fld" style="{ring}">{name}</div>'
            + label("类型") + seg(["编码", "验证", "出卡"], kind) + purpose(desc))


def purpose(desc):
    return label("用途", "Bot 判断什么时候用，可改") + f'<div class="fld" style="font-size:13px">{desc}</div>'


def preview(lines, right):
    rows = "".join(
        f'<div class="l" style="{"background:color-mix(in srgb,var(--orange) 16%,transparent)" if k == "mask" else ""}"><span class="n">{i+1}</span><span class="c" style="padding:0 8px;{"color:var(--ink-purple);font-weight:600" if k == "h" else ""}">{t}</span></div>'
        for i, (t, k) in enumerate(lines))
    return label("正文预览", right) + f'<div class="cd" style="padding:6px 0">{rows}</div>'


LINES = [("# 表单开发规范", "h"), ("审批、考勤这类表单页面都按这份来。", ""), ("&nbsp;", ""), ("## 规则", "h"),
         ("1. 表单统一用 TitaForm，不手写 input。", ""), ("2. 测试账号 test01 / ********", "mask")]
MORE = '前 6 行 · <b style="color:var(--ink-blue);font-weight:600">看全文</b>'
MASK = f'<div class="row g8 f12" style="margin-top:8px;padding:9px 12px;border-radius:12px;color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 14%,transparent);align-items:flex-start;line-height:1.5">{I("alert",14,2.2,"flex:none;margin-top:2px")}<span>第 6 行像是账号密码，已换成 ********，不会存进 Skill</span></div>'


def option(on, title, sub):
    dot = ('<span style="width:22px;height:22px;border-radius:50%;flex:none;background:var(--btn-pri-bg);display:flex;align-items:center;justify-content:center"><span style="width:7px;height:7px;border-radius:50%;background:#fff"></span></span>'
           if on else '<span style="width:22px;height:22px;border-radius:50%;flex:none;border:1.5px solid var(--border-ctl-hover);background:var(--glass-2)"></span>')
    c = ("border-color:color-mix(in srgb,var(--blue) 45%,transparent);background:color-mix(in srgb,var(--blue) 8%,transparent)" if on else "background:var(--glass-2)")
    return f'<div class="flat2 row g10" style="margin-top:8px;align-items:flex-start;{c}">{dot}<div class="col grow" style="gap:2px"><span class="f14 w6">{title}</span><span class="f12 t3" style="line-height:1.45">{sub}</span></div></div>'


file = phone(via(0) + picked("file", "团队前端规范.md", "6 KB · 42 行 · 点这里换一个")
             + fields("表单开发规范", "审批、考勤这类表单页面都按这份来。") + preview(LINES, MORE) + MASK, dock())

link = phone(via(1)
             + f'<div class="row g8" style="margin-top:10px"><div class="fld grow ell" style="min-width:0;white-space:nowrap;font-size:13px">https://gitlab.company.com/web/docs/-/blob/main/form.md</div><span class="chip" style="height:44px;padding:0 14px;border-radius:12px;background:var(--fill);flex:none">读取</span></div>'
             + picked("link", "form.md", "docs/form.md · 4 行")
             + '<div class="flb">和「复用表单组件」内容很像</div>'
             + option(False, "新建一个 Skill", "两份都留着，名称和类型自己定")
             + option(True, "作为它的 v4", "名称和类型沿用它的；它现在没启用的草稿会被这份换掉")
             + purpose("审批、考勤这类表单页面都按这份来。") + preview([*LINES[:3], ("1. 表单统一用 TitaForm，不手写 input。", "")], "共 4 行"), dock())

paste = phone(via(2)
              + '<div class="fld" style="margin-top:10px;font-size:13px;height:118px;overflow:hidden"># 复用表单组件<br>表单优先用现成组件。<br>1. 先在组件库里找，没有再新写。<br>2. 新写的要补用法说明。</div>'
              + fields("复用表单组件", "表单优先用现成组件。", bad=True)
              + preview([("# 复用表单组件", "h"), ("表单优先用现成组件。", ""), ("1. 先在组件库里找，没有再新写。", ""), ("2. 新写的要补用法说明。", "")], "共 4 行"),
              dock(err="已经有同名的 Skill 了，换个名字或改原来那条"))

bad = phone(via(0) + picked("file", "点这里选文件", ".md 或 .txt，最多 20000 个字", read=False)
            + f'<div class="f13" style="color:var(--ink-red);margin:8px 4px 0;line-height:1.5">只能导入 .md 或 .txt 文件</div>', dock(False))

noperm = phone(f'<div class="flat2" style="margin-top:4px;background:color-mix(in srgb,var(--orange) 12%,transparent);border-color:color-mix(in srgb,var(--orange) 30%,transparent)"><div class="row g6 f13 w7" style="color:var(--ink-orange)">{I("lock",14,2.2)}你没有导入 Skill 的权限</div><div class="f12 t2" style="margin-top:4px;line-height:1.55">导入和编辑 Skill 要有项目设置权限，可以请管理员在「成员与身份」里给你加上。</div></div>', "")

PHONES = [
    (file, "从文件导入", "名称、用途自动读出来，能改；账号密码换成 ********"),
    (link, "从文件链接导入", "和已有的很像时，选新建还是作为它的下一版"),
    (paste, "粘贴文字 · 同名", "没导成时写清原因，填的都还在"),
    (bad, "没读出来", "选错文件、太长、空文件、连不上，都写在来源下面"),
    (noperm, "没有权限", "进来就说清楚，不让白填一遍"),
]
cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in PHONES)
(OUT / "m-skill-import.html").write_text(f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 导入 Skill</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:2320px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>''', encoding="utf-8")
print("→", OUT / "m-skill-import.html")
