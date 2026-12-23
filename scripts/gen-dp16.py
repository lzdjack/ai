#!/usr/bin/env python3
"""DP16 审核通过、还没开始交付的单重新开一轮（06 §5.1a、01 §10.5）：PC 一板六格，移动端一板三屏。
PC：① 工单右栏的入口；② 对话里新一轮的说明；③ 弹窗选「沿用这次改动」；④ 弹窗选「让 Bot 再改」；⑤ 不能沿用时；⑥ 发布页没设置测试环境和分支时的写法。
移动端：① 发布页底部的入口；② 选「沿用这次改动」；③ 选「让 Bot 再改」。
外壳复用 shell_pc.py 的展示板和 shell_m.py 的状态栏，移动端样式用 m.css。
用法：python3 scripts/gen-dp16.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402
from shell_m import status  # noqa: E402
from pages_pc import CK  # noqa: E402

CSS = '''.root{height:1390px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:330px 540px 1fr;gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:18px 22px;position:relative}
.ep .dlg{position:relative;left:auto;top:auto;transform:none;width:100%;padding:20px 22px;box-sizing:border-box}
.op{display:flex;gap:11px;padding:12px 14px;border-radius:14px;border:1px solid var(--hair);background:var(--glass-2)}
.op.on{border-color:color-mix(in srgb,var(--blue) 60%,transparent);background:color-mix(in srgb,var(--blue) 9%,transparent)}
.op.off>*{opacity:.5}
.rd{width:18px;height:18px;border-radius:50%;border:1.5px solid var(--text-3);flex:none;margin-top:1px;box-sizing:border-box}
.op.on .rd{border:5.5px solid var(--blue)}
.stg{display:flex;align-items:center;gap:10px;padding:8px 0;border-top:1px solid var(--hair);min-width:0}.stg:first-child{border-top:0}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


KEEP = ("沿用这次改动，只换成新流程", "Bot 不再改代码。从「修后检查」开始重跑，你再审核一次，之后按项目现在的流程交付。")
REDO = ("让 Bot 再改一次", "把原因告诉 Bot，它在这次改动的基础上接着改。")


def op(texts, state="", more=""):
    cls = {"on": " on", "off": " off"}.get(state, "")
    return (f'<div class="op{cls}"><span class="rd"></span><div class="col grow" style="gap:3px;min-width:0"><span class="f13 w6">{texts[0]}</span>'
            f'<span class="f12 t2" style="line-height:1.55">{texts[1]}</span>{more}</div></div>')


def dlg(body, foot, btn, off=False):
    return f'''<div class="dlg"><div class="row g10"><span class="ic-box" style="background:var(--btn-pri-bg)">{I("refresh",16,2.2)}</span><div class="col grow"><span class="f17 w7">重新开一轮</span><span class="f12 t3">M-1 · 第 1 轮已经审核通过，还没开始交付</span></div><span class="cc-close">{I("x",15,2.2)}</span></div>
  <div class="col g8" style="margin-top:14px">{body}</div>
  <div class="row g10" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--hair)"><span class="f12 t3 grow">{foot}</span><span class="cc-btn cc-btn-sec">取消</span><span class="cc-btn cc-btn-pri" style="padding:0 18px{';opacity:.46' if off else ''}">{btn}</span></div></div>'''


REASON = ('<div class="field focus" style="min-height:58px;margin-top:8px">空列表的时候说明文字还是会闪一下。</div>'
          '<div class="row g6 wrap" style="margin-top:7px"><span class="f12 t3">常用：</span><span class="chip2">问题仍存在</span><span class="chip2">改出了新问题</span><span class="chip2">验证不充分</span><span class="chip2">改法不认可</span></div>'
          f'<div class="row g10" style="margin-top:9px"><span class="f12 w6 t2" style="flex:none">从哪一步开始</span><div class="cc-select cc-select-sm grow"><span class="cc-sel-val">2 · AI 修复</span><span class="cc-tag cc-tag-b">默认</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span></div></div>')


def pc():
    note = f'''<div class="cc-banner cc-banner-info" style="align-items:flex-start;padding:10px 12px">{I("alert",14)}<span class="f12 grow" style="line-height:1.55">项目的流程改过了，这一轮还按改之前的流程交付。</span></div>'''
    s1 = f'''<div class="row g14" style="align-items:center"><div class="card" style="width:290px;flex:none;padding:14px">
  <div class="mini">接下来</div>
  <div class="f13" style="line-height:1.6;margin:6px 0 10px">代码已经审核通过，可以去「发布」开始交付。</div>{note}
  <button class="cc-btn cc-btn-sec" style="width:100%;margin-top:10px">{I("refresh",14,2.2)}重新开一轮</button>
  <div class="f12 t3" style="margin-top:8px;line-height:1.55">新的一轮用项目现在的流程，要重新审核。</div></div>
  <div class="col g8 grow f12 t2" style="line-height:1.65;min-width:0"><span>· 只在「审核通过、这一轮还没开始交付」时出现，点了「发布」或「合回主分支」以后就没有了</span><span>· 流程没改过时没有蓝色提示，点开只有「让 Bot 再改一次」</span><span>· 只有这张单的修复人能点，别人看不到按钮</span><span>· 发布页右栏的同一张卡也有这个按钮</span></div></div>'''
    s2 = dlg(op(KEEP, "on") + op(REDO), "第 1 轮的审核结果和改动都留着", f'{I("refresh",14,2.2)}开始第 2 轮')
    s3 = dlg(op(KEEP) + op(REDO, "on", REASON), "第 1 轮会记成打回，原因原样交给 Bot", f'{I("undo",14)}打回并开始第 2 轮')
    s4 = dlg(op(("沿用这次改动，只换成新流程", "现在的流程多了 AI 步骤「写回归测试」，这次改动里没有它的结果，不能直接沿用。"), "off") + op(REDO, "on"),
             "写了原因才能开始", f'{I("undo",14)}打回并开始第 2 轮', True)
    def sep(t):
        return f'<div class="row g10" style="padding:4px 0"><span style="flex:1;height:1px;background:var(--hair)"></span><span class="f12 t3">{t}</span><span style="flex:1;height:1px;background:var(--hair)"></span></div>'
    s5 = f'''<div class="col g10">{sep("14:02 · 第 1 轮 · 审核通过")}
  {sep("16:20 · 第 2 轮 · 按项目现在的流程重新开始，沿用第 1 轮的改动")}
  <div class="card" style="padding:12px 14px"><div class="stg">{CK()}<span class="f13 w6" style="width:96px;flex:none">AI 修复</span><span class="f12 t2 grow">沿用第 1 轮的结果</span></div><div class="stg"><span class="ck" style="background:var(--btn-pri-bg)">{I("loader",11,2.6)}</span><span class="f13 w6" style="width:96px;flex:none">修后检查</span><span class="f12 t2 grow">重跑测试和构建</span></div></div>
  <span class="f12 t3" style="padding:0 4px;line-height:1.6">选「让 Bot 再改」时，第 1 轮改成「你打回了第 1 轮」，下面是你写的原因，和审核时打回一样。</span></div>'''
    dot = '<span class="ck" style="background:var(--fill)"></span>'
    s6 = f'''<div class="row g14"><div class="card grow" style="padding:13px 15px"><div class="row g8"><span class="f13 w7 grow">测试环境</span><span class="tag tg-o">还没设置</span></div><div class="f12 t3" style="margin-top:6px;line-height:1.55">在「设置 · 项目」里选好测试环境才能发布</div></div>
  <div class="card grow" style="padding:13px 15px;opacity:.6"><div class="row g8"><span class="f13 w7 grow">正式环境</span><span class="tag tg-n">未发布</span></div><div class="f12 t3" style="margin-top:6px;line-height:1.55">测试通过 → 合回主分支 → 重新打包</div></div></div>
  <div class="card" style="padding:12px 14px"><div class="stg">{dot}<span class="f13 w6" style="width:112px;flex:none">合到测试分支</span><span class="f12 t2 grow ell">MR 14e5f19 → 测试分支（还没设置）</span></div><div class="stg">{dot}<span class="f13 w6" style="width:112px;flex:none">打包并上传</span><span class="f12 t2 grow ell">在测试分支（还没设置）上打包并上传</span></div></div>
  <span class="f12 t3" style="padding:0 4px;line-height:1.6">流程要发测试、项目还没设置测试环境时这样写；以前左边的卡会写成「正式环境 · 等你发起」，分支名和审核人是空白。</span>'''
    return '<div class="sg">' + "".join([
        tile(1, "入口在右栏「接下来」", "审核通过、还没开始交付时出现", s1),
        tile(2, "新一轮在对话里怎么写", "分隔线写清楚为什么又开一轮", s5),
        tile(3, "沿用这次改动", "默认选项，不调用模型", s2),
        tile(4, "让 Bot 再改一次", "必须写原因，和审核时打回一样", s3),
        tile(5, "不能沿用时", "新流程多了 AI 步骤，或改动是人工接手做的", s4),
        tile(6, "发布页两处文字", "测试环境和分支没设置时照实写", s6)]) + '</div>'


def Im(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


def phone(inner):
    return f'<div class="phone"><div class="scr">{status}{inner}<div class="home"></div></div></div>'


def m_page():
    ic = f'<span class="appic" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{Im("edit",17,2.2)}</span>'
    seg = "".join(f'<span{" class=\"on\"" if i == 4 else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(["对话", "改动", "证据", "日志", "发布"]))
    st = lambda n, w: f'<div class="ir" style="min-height:58px"><span style="width:18px;height:18px;border-radius:50%;background:var(--fill);flex:none"></span><div class="col grow" style="gap:1px;min-width:0"><span class="f14 w6">{n}</span><span class="f12 t3 ell">{w}</span></div></div>'
    return f'''<div class="nav"><span class="bk">{Im("chevr",20,st="transform:rotate(180deg)")}工单</span><span style="text-align:center;font-weight:600;font-size:15px">M-1</span><span class="nb2 glass">{Im("more",18)}</span></div>
<div class="pad" style="padding-top:2px"><div class="row g12" style="align-items:flex-start">{ic}<div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">下单页加优惠券说明</div><div class="row g6" style="margin-top:5px"><span class="tg tg-b">审核通过</span><span class="tg tg-n">P2 · my-test</span></div></div></div>
<div class="cc-m-seg" style="margin-top:12px">{seg}</div></div>
<div class="pad" style="position:absolute;left:0;right:0;top:214px;bottom:150px;display:flex;flex-direction:column;gap:10px;overflow:hidden">
  <div class="row g8"><span class="grow" style="font-size:16px;font-weight:700">第 1 轮 → 测试环境</span><span class="tg tg-n">等你发起</span></div>
  <div class="row g8" style="align-items:flex-start;padding:11px 13px;border-radius:14px;background:color-mix(in srgb,var(--blue) 11%,transparent)">{Im("alert",15,st="color:var(--ink-blue);margin-top:2px")}<span class="f13 grow" style="line-height:1.5">项目的流程改过了，这一轮还按改之前的流程交付。</span></div>
  <div class="grp glass">{st("合到测试分支", "MR 14e5f19 → 测试分支（还没设置）")}{st("构建并上传", "从测试分支（还没设置）构建")}{st("发布到测试环境", "由发布执行器发布")}</div></div>
<div class="dock2 glass"><div class="row g12"><button class="abtn a-glass" style="flex:1;height:44px;justify-content:center;border-radius:14px;background:var(--fill)">{Im("refresh",15)}重新开一轮</button><button class="abtn a-pri" style="flex:1.3;height:44px;justify-content:center;border-radius:14px">{Im("rocket",15)}发布到测试环境</button></div></div>'''


def m_sheet(redo):
    more = ('<div class="cc-m-input" style="height:78px;padding:10px 12px;font-size:14px;line-height:1.5;margin-top:10px">空列表的时候说明文字还是会闪一下。</div>'
            f'<div class="row g8" style="margin-top:10px"><span class="f13 grow">从哪一步开始</span><span class="f13 t2">AI 修复 · 默认</span>{Im("chevr",14,st="color:var(--text-3)")}</div>') if redo else ""
    def o(t, on, m=""):
        dot = "border:6px solid var(--blue)" if on else "border:1.5px solid var(--text-3)"
        bg = "background:color-mix(in srgb,var(--blue) 9%,transparent);border:1px solid color-mix(in srgb,var(--blue) 55%,transparent)" if on else "border:1px solid var(--hair)"
        return f'<div class="row g12" style="align-items:flex-start;padding:14px;border-radius:16px;{bg}"><span style="width:20px;height:20px;border-radius:50%;box-sizing:border-box;flex:none;{dot}"></span><div class="col grow" style="gap:4px;min-width:0"><span class="f15 w6">{t[0]}</span><span class="f13 t2" style="line-height:1.5">{t[1]}</span>{m}</div></div>'
    btn = "打回并开始第 2 轮" if redo else "开始第 2 轮"
    foot = "第 1 轮会记成打回，原因原样交给 Bot" if redo else "第 1 轮的审核结果和改动都留着"
    return f'''{m_page()}<div style="position:absolute;inset:0;background:rgba(0,0,0,.36);z-index:20"></div>
<div class="glass" style="position:absolute;left:0;right:0;bottom:0;z-index:21;border-radius:28px 28px 0 0;padding:10px 18px 40px;background:var(--glass-solid,var(--bg))"><div style="width:36px;height:5px;border-radius:3px;background:var(--text-3);opacity:.45;margin:0 auto 12px"></div>
<div style="font-size:19px;font-weight:700">重新开一轮</div><div class="f13 t3" style="margin:3px 0 14px">第 1 轮已经审核通过，还没开始交付</div>
<div class="col g10">{o(KEEP, not redo)}{o(REDO, redo, more)}</div>
<div class="f12 t3" style="text-align:center;margin:14px 0 10px">{foot}</div><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">{btn}</button></div>'''


PHONES = [(m_page(), "发布页底部的入口", "还没开始交付时在主按钮旁边"),
          (m_sheet(False), "沿用这次改动", "默认选项，不调用模型"),
          (m_sheet(True), "让 Bot 再改一次", "写原因，可以改从哪一步开始")]


def board():
    cols = "".join(f'<div class="col3">{phone(p)}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in PHONES)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 审核通过后重新开一轮</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1430px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "pc-dp16.html").write_text(board_page("审核通过后重新开一轮 · 各种状态", pc(), CSS), encoding="utf-8")
(OUT / "m-dp16.html").write_text(board(), encoding="utf-8")
print("→ pc-dp16 / m-dp16")
