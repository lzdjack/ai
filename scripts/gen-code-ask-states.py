#!/usr/bin/env python3
"""代码改动 · 选中一行问本单 AI 补图（2026-12-09）：定稿 `PC-代码改动` 只画了问过、已回答的样子。
「问 AI」和「发给 Bot」合成一个输入：问问题就解释，说要怎么改就出让 Bot 改的确认卡。
这里补选中还没问、等回答、解释后接着问、要改时的确认卡、确认后、没回答成功六种。
外壳和组件复用 shell_pc.py、pc.css 的 .cl 代码行。用法：python3 scripts/gen-code-ask-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:1640px;padding:22px 28px;box-sizing:border-box}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr 1fr;gap:16px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;padding:8px 0 0;overflow:hidden;display:flex;flex-direction:column}
.code{font-size:13px;line-height:24px;color:var(--text)}
.th{margin:6px 16px 8px 60px;border-radius:14px;background:var(--glass-2);border:1px solid var(--stroke);box-shadow:0 10px 24px -16px rgba(20,40,100,.5);padding:11px 14px;font-family:var(--font);white-space:normal}
.me{width:22px;height:22px;font-size:10px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414}
.spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--hair);border-top-color:var(--ink-purple);flex:none}
.ask{background:color-mix(in srgb,var(--purple) 14%,transparent);color:var(--ink-purple)}
.inp{height:34px;border-radius:10px;background:var(--fill);padding:0 6px 0 12px;color:var(--text-3)}
.snd{width:26px;height:26px;border-radius:8px;background:var(--btn-pri-bg);color:#fff;display:flex;align-items:center;justify-content:center;flex:none}
.snd.off{background:var(--hair);color:var(--text-3)}
.ccf{margin-top:10px;margin-left:30px;border-radius:12px;border:1px solid var(--stroke);background:var(--glass);padding:10px 12px}
.ccm{margin-top:8px;padding:7px 10px;border-radius:10px;background:var(--fill)}'''

ROWS = [
    ("", 47, "add", "    reqRef.current = req;"),
    ("", 48, "add sel", "    req.promise.then(list => {"),
]
AFTER = [("", 49, "add", "      if (req.aborted) return;")]


def rows(rs):
    out = ""
    for o, n, t, c in rs:
        sg = "+" if "add" in t else ("−" if "del" in t else "")
        out += f'<div class="cl {t}"><span class="n">{o}</span><span class="n" style="width:36px">{n}</span><span class="s">{sg}</span><span class="c">{c}</span></div>'
    return out


RANGE = [
    ("", 45, "add sel", "    reqRef.current?.abort();"),
    ("", 46, "add sel", "    const req = abortable(fetchMembers(id));"),
    ("", 47, "add sel", "    reqRef.current = req;"),
    ("", 48, "add sel", "    req.promise.then(list =&gt; {"),
    ("", 49, "add sel", "      if (req.aborted) return;"),
]
RANGE_AFTER = [("", 50, "", "      setMembers(list);")]


def tile(no, name, when, card, before=ROWS, after=AFTER):
    body = f'<div class="code">{rows(before)}{card}{rows(after)}</div>'
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'


def btn(icon, label, cls="a-sec", style="background:var(--fill)"):
    return f'<span class="btn2 sm {cls}" style="{style}">{I(icon,13)}{label}</span>'


ATTACH = btn("undo", "打回时附上", "a-red", "")


def inp(text, off=False, pad=True):
    return f'<div class="row g8" style="margin-top:10px{";padding-left:30px" if pad else ""}"><span class="row inp f13 grow">{text}<span class="grow"></span><span class="snd{" off" if off else ""}">{I("arrowup",13)}</span></span></div>'


HEAD = '<div class="row g8" style="margin-bottom:12px"><span class="f13 w6">选中第 48 行</span><span class="mono f12 t2 grow ell">req.promise.then(list =&gt; {</span><span class="f12 t3">取消选中</span></div>'
FOOT = f'<div class="row g8" style="margin-top:10px">{btn("copy", "复制引用")}{ATTACH}</div>'


def q(text, at="15:02"):
    return f'<div class="row g8"><span class="av me">林</span><span class="f13 grow" style="min-width:0">{text}</span><span class="f11 t3" style="flex:none">{at}</span></div>'


def ai(body):
    return f'<div class="row g8" style="margin-top:9px;align-items:flex-start"><span class="aid" style="width:22px;height:22px;border-radius:7px">{I("spark",12)}</span><div class="f13 t2 grow" style="line-height:1.6;min-width:0">{body}</div></div>'


def confirm(tag, tag_cls, foot, buttons):
    return f'''<div class="ccf">
  <div class="row g8"><span class="wb-icbox is-red" style="width:22px;height:22px;border-radius:7px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--ink-red)">{I("undo",12)}</span><span class="f13 w7 grow">让 Bot 改做别的</span><span class="tag tg-{tag_cls}">{tag}</span></div>
  <div class="ccm"><div class="f11 t3">会原样交给 Bot</div><div class="f13" style="margin-top:2px">针对 <span class="mono">GroupPicker.tsx:48</span>「req.promise.then(list =&gt; {{」：加载失败时也要收起加载态</div></div>
  <div class="row g8" style="margin-top:8px"><span class="f12 t3 grow">{foot}</span>{buttons}</div>
</div>'''


def p_states():
    picked = f'''<div class="th">
  <div class="row g8"><span class="f13 w6">选中第 45–49 行</span><span class="f12 t3 grow">5 行 · GroupPicker.tsx</span><span class="f12 t3">取消选中</span></div>
  {inp("问这几行，或者说要 Bot 怎么改…", off=True, pad=False)}
  <div class="row g8" style="margin-top:10px">{btn("spark", "这几行为什么这样改？", "ask", "")}{btn("copy", "复制引用")}{ATTACH}</div>
</div>'''
    waiting = f'''<div class="th">
  {HEAD}
  {q("这一行为什么这样改？")}
  {ai('<span class="row g8"><span class="spin"></span><span class="t3">AI 正在看这一行…</span></span>')}
  {inp("本单 AI 正在回答上一个问题…", off=True)}
  {FOOT}
</div>'''
    explained = f'''<div class="th">
  {HEAD}
  {q("这一行为什么这样改？")}
  {ai('旧写法里，先点的分组请求如果晚返回，会把后点分组的成员覆盖掉，就是第 1 轮被打回的现象。这里改成可取消的请求，第 49 行丢弃过期结果。<br>依据：<span class="mono lnk">GroupPicker.tsx:45–49</span> · 修复后录屏 0:12–0:31')}
  {inp("接着问，或者说要 Bot 怎么改…")}
  {FOOT}
</div>'''
    change = f'''<div class="th">
  {HEAD}
  {q("加载失败时也要收起加载态", "15:06")}
  {ai("这一轮已交付，确认后打回，Bot 带着这句话重新做一轮。")}
  {confirm("等你确认", "b", "15:21 前有效", '<button class="cc-btn cc-btn-sm cc-btn-glass">取消</button><button class="cc-btn cc-btn-sm cc-btn-red">确认打回</button>')}
  {FOOT}
</div>'''
    done = f'''<div class="th">
  {HEAD}
  {q("加载失败时也要收起加载态", "15:06")}
  {confirm("已执行", "g", "已打回，Bot 会按这段话重新修", "")}
  {inp("接着问，或者说要 Bot 怎么改…")}
  {FOOT}
</div>'''
    failed = f'''<div class="th">
  {HEAD}
  {q("这一行为什么这样改？")}
  {ai('<span style="color:var(--ink-red)">模型没有给出回答，请稍后再问一次</span>')}
  <div class="row g8" style="margin-top:8px;padding-left:30px">{btn("refresh", "再问一次", "ask", "")}</div>
  {inp("接着问，或者说要 Bot 怎么改…")}
  {FOOT}
</div>'''
    t1 = tile(1, "选中几行", "像编辑器一样拖过几行，或点一行再按住 Shift 点另一行；单击只选一行", picked, RANGE, RANGE_AFTER)
    t2 = tile(2, "等回答", "一次问一个，回答前输入框不能发", waiting)
    t3 = tile(3, "问的是问题 · 解释", "同定稿：回答带依据；下面接着问。复制引用、打回时附上一直都在", explained)
    t4 = tile(4, "说的是要改 · 确认卡", "本单 AI 按单子现在的状态出卡：交付后是打回，修复中是转给 Bot", change)
    t5 = tile(5, "确认之后", "卡片写执行结果；问答同时记在对话里的本单 AI", done)
    t6 = tile(6, "没回答成功", "写出原因，可以再问一次", failed)
    return board_page("代码改动 · 选中几行问本单 AI", f'<div class="eb">{t1}{t2}{t3}{t4}{t5}{t6}</div>', CSS)


(OUT / "pc-code-ask-states.html").write_text(p_states(), encoding="utf-8")
print("ok: pc-code-ask-states")
