#!/usr/bin/env python3
"""生成移动端其余页面：reference/src/v5/m-*.html（每张 3 台手机，画布 1440 × 1000）。
用法：python3 scripts/gen-mobile-pages.py
外壳（状态栏、Tab 栏、头像行）来自 shell_m.py，与定稿 v4/mobile.html 一致。
"""
import pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
import shell_m  # noqa: E402
from shell_m import status, tabbar, row  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav(back, title, right=None):
    if right is None:
        r = f'<span class="nb2 glass">{I("more",18)}</span>'
    elif right == "":
        r = '<span aria-hidden="true"></span>'
    else:
        r = right
    return f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{r}</div>'


def seg(items, on):
    return '<div class="cc-m-seg" style="margin-top:12px">' + "".join(f'<span{" class=\"on\"" if i == on else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(items)) + "</div>"


def review_dock():
    return f'''<div class="dock2 glass">
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px">{I("check",16,2.6)}审核通过 a3f9c21</button></div>
  <div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
</div>'''


def thead(title, tags, tab):
    return f'''<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start"><span class="appic ic-tita" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800">TITA</span>
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">{title}</div><div class="row g6" style="margin-top:5px">{tags}</div></div></div>
  {seg(["对话", "改动 3", "证据 4", "日志", "发布"], tab)}
</div>'''


TAGS = '<span class="tg" style="color:var(--ink-red);background:color-mix(in srgb,var(--red) 12%,transparent)">P1</span><span class="tg" style="color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 12%,transparent)">待我审核 · 第 2 轮</span>'
K = lambda s: f'<span class="kw">{s}</span>'
F = lambda s: f'<span class="fn">{s}</span>'


def cl(n, t, c):
    sg = "+" if "add" in t else ("−" if "del" in t else "")
    return f'<div class="l {t}"><span class="n">{n}</span><span class="s">{sg}</span><span class="c">{c}</span></div>'


# ============ 板 1：代码与审核 ============
def _diff(sel, short=False, trim=False):
    """GroupPicker 的单列差异；sel 是选中的新行号，short 只留 47–50 行、trim 去掉开头两行不变的，给下面的卡片腾地方"""
    rows = [
        (43, "", f" {K('const')} {F('onSelectGroup')} = (id) =&gt; {{"),
        (44, "", f"   {F('setActive')}(id);"),
        ("44d", "del", f"   {F('fetchMembers')}(id).{F('then')}(l =&gt; {{"),
        (45, "add", f"   reqRef.current?.{F('abort')}();"),
        (46, "add", f"   {K('const')} req = {F('abortable')}(…);"),
        (47, "add", "   reqRef.current = req;"),
        (48, "add", f"   req.promise.{F('then')}(l =&gt; {{"),
        (49, "add", f"     {K('if')} (req.aborted) {K('return')};"),
        (50, "", f"     {F('setMembers')}(l);"),
        (51, "", "   });"),
    ]
    if short:
        rows = [r for r in rows if r[0] in (47, 48, 49, 50)]
    elif trim:
        rows = rows[2:]
    out = [] if short else ['<div class="hk">@@ −42,6 +43,10 @@ GroupPicker</div>']
    for n, t, c in rows:
        num = 44 if n == "44d" else n
        out.append(cl(num, t + (" sel" if n in sel else ""), c))
    return "".join(out)


ME = '<span style="width:20px;height:20px;border-radius:50%;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414;font-size:10px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex:none">林</span>'
AID = f'<span class="aid" style="width:20px;height:20px;border-radius:6px;flex:none">{I("spark",11)}</span>'
CHIP = "height:30px;font-size:12px"
PURPLE = f"background:color-mix(in srgb,var(--purple) 12%,transparent);color:var(--ink-purple);{CHIP}"
RED = f"background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red);{CHIP}"


def _q(text, at):
    return f'<div class="row g8" style="margin-top:9px">{ME}<span class="f13 grow" style="line-height:1.5">{text}</span><span class="f11 t3">{at}</span></div>'


def _a(body):
    return f'<div class="row g8" style="margin-top:8px;align-items:flex-start">{AID}<div class="grow f13 t2" style="line-height:1.55">{body}</div></div>'


def _ask_in(text, busy=False):
    dim = "opacity:.4" if busy else ""
    snd = f'<span class="snd" style="width:30px;height:30px;border-radius:9px;{dim}">{I("arrowup",14,2.4)}</span>'
    return f'<div class="cmp" style="margin-top:10px;height:40px;border-radius:12px"><span class="grow t3 ell" style="padding-left:6px;font-size:13px">{text}</span>{snd}</div>'


ATTACH = f'<span class="chip" style="{RED}">{I("undo",12)}附到打回</span>'


def _line_card(head, body, chips=ATTACH):
    return (f'<div class="card2" style="margin-top:10px;padding:11px 12px">'
            f'<div class="row g6">{head}<span class="grow"></span><span class="f12 lnk">查看完整文件</span></div>'
            f'{body}<div class="row g8" style="margin-top:10px">{chips}</div></div>')


H48 = '<span class="f12 t3">选中第 48 行</span>'
ASKED = _q("这一行为什么这样改？", "15:02")
EXPLAINED = _a('旧写法里，先点的分组请求晚返回会覆盖后点分组的成员，就是第 1 轮被打回的现象。这里改成可取消的请求，第 49 行丢掉过期结果。依据 <span class="mono lnk">:45–49</span>')


def _confirm(tag, foot):
    return (f'<div style="margin-top:10px;border-radius:14px;background:var(--fill);padding:10px 11px">'
            f'<div class="row g8"><span style="width:22px;height:22px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--red) 14%,transparent);color:var(--ink-red);flex:none">{I("undo",12)}</span><span class="f13 w7 grow">让 Bot 改做别的</span>{tag}</div>'
            f'<div class="f11 t3" style="margin-top:8px">会原样交给 Bot</div>'
            f'<div class="f12" style="margin-top:3px;line-height:1.55">针对 <span class="mono">GroupPicker.tsx:48</span>「req.promise.then(l =&gt; {{」：加载失败时也要收起加载态</div>'
            f'{foot}</div>')


def _code_page(sel, card, short=True, trim=False):
    inner = f'''{nav("工单", "代码改动")}
<div class="pad" style="padding-top:2px">
  <div class="row g8"><div class="cc-m-select grow"><span class="tag tg-o">M</span><span class="cc-sel-val mono">GroupPicker.tsx</span><span class="cc-sel-sp"></span><span class="f13 t3">1 / 3</span><span class="cc-sel-caret">{I("chevd",14)}</span></div></div>
  <div class="row g8" style="margin-top:8px"><div class="cc-m-seg" style="flex:1"><span>相对基线</span><span class="on">相对上轮</span></div><span class="f12 t3 mono">a3f9c21</span></div>
  <div class="cd" style="margin-top:10px">{_diff(sel, short, trim)}</div>
  {card}
</div>{review_dock()}'''
    return phone(inner)


def m_code():
    brief = _a('改成可取消的请求，第 49 行丢掉晚返回的旧结果，避免覆盖新分组。依据 <span class="mono lnk">:45–49</span>')
    return _code_page({48}, _line_card(H48, ASKED + brief + _ask_in("接着问，或者说要 Bot 怎么改…")), short=False, trim=True)


# ============ 板：选中几行问 AI（和 PC 同一个输入框，本单 AI 判断是问题还是要改） ============
def m_ask_pick():
    head = '<span class="f12 t3">选中第 45–49 行 · 5 行</span>'
    chips = f'<span class="chip" style="{PURPLE}">{I("spark",12)}这几行为什么这样改？</span>{ATTACH}'
    return _code_page({45, 46, 47, 48, 49}, _line_card(head, _ask_in("问这几行，或者说要 Bot 怎么改…"), chips), short=False)


def m_ask_explain():
    return _code_page({48}, _line_card(H48, ASKED + EXPLAINED + _ask_in("接着问，或者说要 Bot 怎么改…")))


def m_ask_confirm():
    foot = f'<div class="row g8" style="margin-top:10px"><span class="f11 t3 grow">15:21 前有效</span><span class="chip" style="background:var(--glass-2);{CHIP}">取消</span><span class="chip" style="{RED}">确认打回</span></div>'
    body = _q("加载失败时也要收起加载态", "15:06") + _a("这一轮已交付，确认后打回，Bot 带着这句话重新做一轮。") + _confirm('<span class="tg tg-b">等你确认</span>', foot)
    return _code_page({48}, _line_card(H48, body))


def m_ask_wait():
    spin = '<span style="width:13px;height:13px;border-radius:50%;border:2px solid var(--hair);border-top-color:var(--text-3);flex:none"></span>'
    body = ASKED + f'<div class="row g8" style="margin-top:8px">{AID}{spin}<span class="f13 t3">AI 正在看这一行…</span></div>' + _ask_in("本单 AI 正在回答上一个问题…", busy=True)
    return _code_page({48}, _line_card(H48, body))


def m_ask_done():
    body = _q("加载失败时也要收起加载态", "15:06") + _confirm('<span class="tg tg-g">已执行</span>', '<div class="f12 t3" style="margin-top:9px">已打回，Bot 会按这段话重新修</div>') + _ask_in("接着问，或者说要 Bot 怎么改…")
    return _code_page({48}, _line_card(H48, body))


def m_ask_fail():
    again = f'<div style="margin-top:8px;padding-left:28px"><span class="chip" style="{PURPLE}">{I("refresh",12)}再问一次</span></div>'
    body = ASKED + _a('<span style="color:var(--ink-red)">模型没有给出回答，请稍后再问一次</span>') + again + _ask_in("接着问，或者说要 Bot 怎么改…")
    return _code_page({48}, _line_card(H48, body))


def m_reject():
    bg = f'''{nav("工单", "TK-20871")}{thead("发起审批时点击分组，界面卡住", TAGS, 0)}
<div class="pad"><div class="dv"><span>第 2 轮 · 今天 14:10</span></div><div class="dcard glass" style="height:300px"><div class="row"><span class="grow" style="font-size:15px;font-weight:700">第 2 轮交付：已修复</span></div><div class="kv"><b>根因</b>切换分组时旧请求晚返回。</div></div></div>'''
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">打回第 2 轮</span><span class="f13 t3">取消</span></div>
  <div class="f12 t3" style="margin-top:2px">审核对象 <span class="mono">a3f9c21</span> · 原样交给 Bot-01</div>
  <div class="flb">打回原因</div>
  <div class="fld focus" style="min-height:96px">管理员切到「销售部」还是会卡一下。第 49 行直接 return，加载态没收起来。<span class="cur"></span></div>
  <div class="row g8" style="margin-top:8px;flex-wrap:wrap"><span class="chip" style="background:var(--fill);height:26px;font-size:12px">问题仍存在</span><span class="chip" style="background:var(--fill);height:26px;font-size:12px">验证不充分</span><span class="chip" style="background:var(--fill);height:26px;font-size:12px">改法不认可</span></div>
  <div class="flb">附上</div>
  <div class="row g8 flat2" style="padding:9px 11px"><span class="tag tg-o">M</span><span class="mono f12 w6">GroupPicker.tsx:49</span><span class="grow"></span><span class="t3">{I("x",14)}</span></div>
  <div class="row g8" style="margin-top:8px"><div class="shw" style="width:92px;height:60px;flex:none"><div class="shot" data-s="before" data-cap="none" style="width:230px;height:150px;transform:scale(.4)"></div></div><div class="col" style="width:60px;height:60px;border-radius:12px;border:1.5px dashed var(--border-ctl-hover);align-items:center;justify-content:center;color:var(--text-3)">{I("plus",18)}</div>
    <div class="col g4 grow" style="padding-left:4px"><span class="row g8 f12" style="min-height:28px"><span class="cbx on">{I("check",12,3)}</span>下一轮用管理员复测</span><span class="row g8 f12" style="min-height:28px"><span class="cbx on">{I("check",12,3)}</span>展示相对本轮改动</span></div></div>
  <button class="bigbtn" style="margin-top:16px;background:var(--btn-danger-bg);color:#fff;box-shadow:0 10px 22px -10px color-mix(in srgb,var(--btn-danger-bg) 80%,transparent)">{I("undo",16)}打回并通知 Bot</button>
  <div class="f11 t3" style="text-align:center;margin-top:8px">PC 端会同步显示这条意见和代码位置</div>
</div>'''
    return phone(bg, sheet)


def m_ask():
    inner = f'''{nav("工单", "TK-20862")}
{thead("考勤：按部门筛选后列表没变化", '<span class="tg" style="color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 14%,transparent)">需要协助 · Bot 在问你</span>', 0)}
<div class="pad">
  <div class="dv"><span>第 1 轮 · 13:20 · 已暂停等你回复</span></div>
  <div class="dcard glass" style="margin-top:0;box-shadow:0 0 0 2px color-mix(in srgb,var(--orange) 55%,transparent)">
    <div class="row g8"><span class="ck2" style="width:24px;height:24px;border-radius:7px;background:var(--btn-warn-bg)">{I("msgq",14,2.2)}</span><span class="grow" style="font-size:15.5px;font-weight:700">复现要用哪个角色？</span><span class="f11 t3">Bot-03</span></div>
    <div class="f13 t2" style="margin-top:8px;line-height:1.6">原单没写角色。我用<b style="color:var(--text)">管理员</b>筛选「研发中心」，列表正常变化，<b style="color:var(--text)">没有复现</b>。问题可能只在部门负责人或普通员工下出现。</div>
    <div class="row g8" style="margin-top:12px;flex-wrap:wrap"><span class="qr">用普通员工</span><span class="qr">用部门负责人</span><span class="qr">两个都测</span><span class="qr" style="color:var(--text-2);border-color:var(--border-ctl)">我来复现</span></div>
  </div>
  <div class="row" style="justify-content:flex-end;margin-top:12px"><span class="ubub">用普通员工，账号 kq-staff-03</span></div>
  <div class="row g6 f12" style="justify-content:flex-end;margin-top:6px;color:var(--ink-green)"><span class="ck2" style="width:16px;height:16px;background:var(--btn-ok-bg)">{I("check",10,3)}</span>Bot-03 已采纳 · 正在复现</div>
  <div class="row g8 flat2" style="margin-top:10px;min-height:var(--m-row-h);padding:9px 11px"><span class="cbx"></span><span class="f12 t2 grow">保存为「考勤」项目规则</span><span class="f11 t3">只对本单生效</span></div>
</div>
<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">补充资料，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'''
    return phone(inner)


# ============ 板 2：证据 · 报错 · 发布 ============
def m_evidence():
    def md(kind, cap, tag, tc, seen, ring=""):
        return f'''<div class="col g4" style="min-width:0"><div class="shw" style="height:92px{ring}"><div class="shot" data-s="{kind}" data-cap="{cap}" style="width:230px;height:150px;transform:scale(.71)"></div></div><div class="row g4"><span class="tag tg-{tc}" style="height:18px;font-size:11px">{tag}</span><span class="grow"></span><span class="f11 {"t3" if seen else "lnk w6"}">{"已查阅" if seen else "未查阅"}</span></div></div>'''
    chk = [("orange", "!", "管理员角色未执行 · 缺账号", "补充"), ("green", "✓", "进入发起审批", "录屏 0:00"), ("green", "✓", "点击分组 1 → 2 → 3", "录屏 0:12"), ("green", "✓", "仍可选择审批人", "截图 2")]
    _bg = {"green": "background:var(--btn-ok-bg);color:#fff", "orange": "background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)"}
    ck = "".join(f'<div class="ir" style="font-size:13.5px"><span class="ck2" style="{_bg[c]}">{g}</span><span class="grow{" w6" if c=="orange" else ""}"{" style=\"color:var(--ink-orange)\"" if c=="orange" else ""}>{t}</span><em class="lnk" style="color:var(--ink-blue)">{e}</em></div>' for c, g, t, e in chk)
    inner = f'''{nav("工单", "TK-20871")}{thead("发起审批时点击分组，界面卡住", TAGS, 2)}
<div class="pad">
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px">
    {md("before","原单截图","原单材料","n",True)}{md("before","修前 · 0:18","修前复现","o",True)}
    {md("after","修后 · 0:41","修后复测","g",False,";box-shadow:0 0 0 2px var(--green)")}
    <div class="col g4"><div class="col" style="height:92px;border-radius:10px;border:1.5px dashed color-mix(in srgb,var(--orange) 55%,transparent);align-items:center;justify-content:center;gap:4px;color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 6%,transparent)">{I("alert",18)}<span class="f12 w6">管理员未测</span></div><div class="row g4"><span class="tag tg-o" style="height:18px;font-size:11px">待确认</span></div></div>
  </div>
  <div class="sec2">验证记录<em>测试环境 2.18.0-fix.2 · 普通员工</em></div>
  <div class="grp glass">{ck}</div>
</div>{review_dock()}'''
    return phone(inner)


def m_error():
    err = '''<span class="d">14:32:07 goto /okr/progress?period=2026Q4</span>
<span class="e">Error: Navigation blocked — 403</span>
  at checkAccess (guard.ts:88:11)
  response: {"code":40301,"msg":"当前账号无 OKR 进度查看权限"}
  cookie: tita_sid=<span class="w">••••（已脱敏）</span>
<span class="e">exited with code 1</span> <span class="d">after 00:41</span>'''
    st = [("ok", "✓", "收单 · 复现 · 定位 · 改代码", "13:40 – 14:18", ""), ("err", "!", "浏览器验证 · 受阻", "第 2 次尝试 14:32 · 退出码 1", "red"), ("wait", "6", "交付", "等待", "")]
    vs = ""
    for i, (c, g, t, d, col) in enumerate(st):
        line = f'<i class="{"ok" if c=="ok" else ""}"></i>' if i < 2 else ""
        vs += f'<div class="vs"><div class="rl"><span class="vd {c}">{g}</span>{line}</div><div class="bd" style="padding-bottom:{12 if i<2 else 0}px"><div class="f14 w6"{" style=\"color:var(--ink-red)\"" if col else ""}>{t}</div><div class="f12 t3">{d}</div></div></div>'
    inner = f'''{nav("工单", "OKR-2231")}
<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start"><span class="appic ic-jira" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800">JIRA</span><div class="grow"><div style="font-size:17px;font-weight:700;line-height:1.3">切换周期后进度条不刷新</div><div class="row g6" style="margin-top:5px"><span class="tg" style="color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 14%,transparent)">需要协助 · 验证受阻</span></div></div></div>
  {seg(["对话", "改动 2", "证据 3", "日志", "发布"], 3)}
  <div class="card2" style="margin-top:12px">{vs}</div>
  <div class="row g8" style="margin:12px 2px 6px"><span class="f13 w7" style="color:var(--ink-red)">报错原文</span><span class="grow"></span><span class="chip" style="background:var(--fill);height:26px;font-size:12px">{I("copy",12)}复制</span><span class="chip" style="background:var(--fill);height:26px;font-size:12px">{I("terminal",12)}上下文</span></div>
  <div class="errm">{err}</div>
  <div class="ains" style="margin-top:10px"><b style="color:var(--ink-purple)">AI 解读 · 待核实</b>　能确认复测受阻（账号无权限）；不能确认代码是否生效。换一个有 OKR 查看权限的账号再试。<span class="t3">依据：日志 204–211 行</span></div>
</div>
<div class="dock2 glass"><div class=\"row g12\"><button class="abtn a-sec" style="flex:1;height:44px;justify-content:center;border-radius:14px">人工接手</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px">{I("refresh",15)}补充账号后重试</button></div></div>'''
    return phone(inner)


def m_release():
    """和 PC 发布详情同一套骨架：工单条 → 环境 → 5 步 → 这次发出去的包 → 测试人。"""
    st = [("ok", "✓", "合入测试分支", "陈某审核通过 · MR !318"), ("ok", "✓", "打包上传", "tita build · 1 分 12 秒"), ("ok", "✓", "发布到测试", "tita release · 6 秒"),
          ("run", I("loader", 12, 2.6), "核对生效", "读 Apollo 提交号…"), ("wait", "5", "通知测试人", "对上后发送")]
    vs = ""
    for i, (c, g, t, d) in enumerate(st):
        line = f'<i class="{"ok" if c=="ok" else ""}"></i>' if i < 4 else ""
        vs += f'<div class="vs"><div class="rl"><span class="vd {c}">{g}</span>{line}</div><div class="bd row g8" style="padding-bottom:{8 if i<4 else 0}px;align-items:flex-start"><span class="f14 w6" style="flex:none">{t}</span><span class="f12 t3 grow ell" style="text-align:right;margin-top:2px">{d}</span></div></div>'
    ck = lambda c, g: f'<span class="vd" style="width:20px;height:20px;font-size:11px;{"background:var(--btn-ok-bg);color:#fff" if c=="green" else "background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)"}">{g}</span>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">TK-20871 第 2 轮 · 关掉 App 不影响</div><div class="lgt" style="font-size:28px">发布到测试</div></div><span class="tag tg-t" style="height:24px;font-size:12px">发布中 4/5</span></div>
  <div class="row g8 flat2" style="margin-top:10px;padding:8px 10px"><span class="appic ic-tita" style="width:26px;height:26px;border-radius:7px;font-size:12px;font-weight:800">T</span><span class="f13 w6 grow ell">发起审批时点击分组，界面卡住</span><span class="lnk f13 w6" style="flex:none">进入工单 ›</span></div>
  <div class="card2" style="margin-top:10px">
    <div class="row g8"><span class="f12 w6 grow">测试环境 <span class="tag tg-t" style="margin-left:4px">核对中</span></span><span class="mono f15 w6">2.17.4</span><span class="t3">{I("arrowr",14)}</span><span class="mono f15 w7" style="color:var(--ink-blue)">2.18.0-fix.2</span></div>
    <div class="row g8" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--hair)"><span class="f12 t2" style="flex:none">正式环境 2.17.4</span><span class="f12 t3 grow ell" style="text-align:right">测试通过 → 合回主分支 → 重新打包</span></div>
  </div>
  <div class="card2" style="margin-top:10px">{vs}</div>
  <div class="sec2">这次发出去的包<em>dev-approval</em></div>
  <div class="grp glass">
    <div class="ir" style="font-size:13.5px">{ck("green","✓")}<span class="grow ell"><b class="w6">本单改动已在包里</b> <span class="t3 f12">MR !318 · 3 个文件</span></span></div>
    <div class="ir" style="font-size:13.5px">{ck("orange","!")}<span class="grow ell"><b class="w6">还会带上别人的 4 个提交</b></span><span class="lnk f13">查看</span></div>
  </div>
  <div class="row g10 flat2" style="margin-top:10px"><span class="av2" style="width:30px;height:30px;font-size:11px;background:linear-gradient(150deg,#7FB2FF,#4C7DF0)">王某</span><div class="col grow"><span class="f13 w6">测试人 王某</span><span class="f11 t3">提交号对上后通知</span></div><span class="lnk f13">更换</span></div>
</div>{tabbar("pub", 21)}'''
    return phone(inner)


# ============ 板 3：大包 · 紧急回滚 ============
def m_bundle():
    st = [("ok", "✓", "组件 C · tita-ui-kit", "1.4.2 → 1.4.3 · 已发布", "", ""),
          ("ok", "✓", "子项目 A · approval-web", "依赖 C 1.4.3 · 3.8.2 已生效", "", ""),
          ("err", "!", "子项目 B · workflow-web", "依赖已升级 · 构建失败 退出码 2", "red", "err"),
          ("wait", "4", "主站 · tita-main", "不需发布 · 等待 B 后从入口验证", "", "")]
    vs = ""
    for i, (c, g, t, d, col, ex) in enumerate(st):
        line = f'<i class="{"ok" if c=="ok" else ""}"></i>' if i < 3 else ""
        more = ""
        if ex:
            more = '<div class="errm" style="margin-top:8px;font-size:11px;line-height:17px"><span class="e">NodeEditor.tsx(126,18): TS2339</span>\nProperty \'onGroupChange\' does not exist on type \'GroupPickerProps\'.</div>'
        vs += f'<div class="vs"><div class="rl"><span class="vd {c}">{g}</span>{line}</div><div class="bd" style="padding-bottom:{12 if i<3 else 0}px"><div class="f14 w6"{" style=\"color:var(--ink-red)\"" if col else ""}>{t}</div><div class="f12 t3">{d}</div>{more}</div></div>'
    inner = f'''{nav("发布", "大包明细")}
<div class="pad" style="padding-top:2px">
  <div class="ttl" style="font-size:20px">审批分组修复</div>
  <div class="row g6" style="margin-top:6px"><span class="tag tg-r">部分完成 · B 构建失败</span><span class="f12 t3">测试环境 · 15:20</span></div>
  <div class="card2" style="margin-top:12px">{vs}</div>
  <div class="ains" style="margin-top:10px"><b style="color:var(--ink-purple)">AI 建议 · 待核实</b>　C 1.4.3 把 onGroupChange 改名为 onChange，B 仍用旧名。</div>
  <div class="row g8 flat2" style="margin-top:10px"><span class="tag tg-n">整包提测通知</span><span class="f12 t2">等 B 生效、主站核实后发送</span></div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;height:48px">{I("refresh",16)}从 B 构建重试</button><div class="f11 t3" style="text-align:center">先核对 C、A 产物，不重发 C</div></div>'''
    return phone(inner)


def m_rb_preview():
    dif = [("approval.web.version", "3.8.2", "3.8.1", "b"), ("approval.web.cdn", "…/3.8.2/", "…/3.8.1/", "b"), ("feature.kanban.v2", "true", "false", "o")]
    dr = "".join(f'<div class="ir" style="min-height:48px;font-size:12.5px;{"background:color-mix(in srgb,var(--orange) 9%,transparent)" if c=="o" else ""}"><div class="col grow" style="min-width:0"><span class="mono f12 w6 ell">{k}</span><span class="mono f12"><span style="color:var(--ink-red);text-decoration:line-through">{a}</span> → <b style="color:var(--ink-green)">{b}</b></span></div><span class="tag tg-{c}">{"回退" if c=="b" else "连带恢复"}</span></div>' for k, a, b, c in dif)
    inner = f'''{nav("回滚", "Tita_Static · Apollo")}
<div class="pad">
  <div class="row" style="margin-top:2px"><div class="grow"><div class="lgt" style="font-size:24px">紧急回滚</div></div><span class="tag tg-r" style="height:24px;font-size:12px">PRO 正式</span></div>
  <div class="card2" style="margin-top:8px;padding:10px 12px">
    <div class="row g10"><div class="col grow"><span class="f11 t3">当前生效</span><span class="mono f16 w6">3.8.2</span><span class="f11 t3">11-20 14:05</span></div><span class="t3">{I("arrowr",16)}</span><div class="col grow" style="align-items:flex-end"><span class="f11 t3">回到</span><span class="mono f16 w7" style="color:var(--ink-green)">3.8.1</span><span class="f11" style="color:var(--ink-green)">验证通过 · 7 天</span></div></div>
  </div>
  <div class="sec2" style="margin-top:10px">配置差异<em>整个 Namespace 回退</em></div>
  <div class="grp glass">{dr}</div>
  <div class="f12" style="color:var(--ink-orange);margin:6px 4px 0;line-height:1.45">会连带关掉看板新版开关（11-19 单独打开的）。</div>
  <div class="flb" style="margin-top:8px">回滚理由</div>
  <div class="fld" style="font-size:13px;padding:8px 11px">审批发起页白屏，先回退再查根因</div>
  <div class="flb" style="margin-top:8px">输入 PRO 确认</div>
  <div class="fld focus mono" style="font-size:14px;padding:8px 11px">PRO<span class="cur"></span></div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-danger-bg);color:#fff;height:48px;box-shadow:0 10px 22px -10px color-mix(in srgb,var(--btn-danger-bg) 80%,transparent)">{I("history",16)}确认回滚到 3.8.1</button><div class="f11 t3" style="text-align:center">AI 只准备预览，回滚需要你本人确认</div></div>'''
    return phone(inner)


def m_rb_result():
    st = [("ok", "✓", "请求结果", "Apollo 已接受回滚 · 15:42:08"), ("ok", "✓", "配置回读", "approval.web.version = 3.8.1"), ("run", I("loader", 12, 2.6), "业务入口验证", "/approval 仍有 32% 请求加载 3.8.2 资源")]
    vs = ""
    for i, (c, g, t, d) in enumerate(st):
        line = f'<i class="{"ok" if c=="ok" else ""}"></i>' if i < 2 else ""
        vs += f'<div class="vs"><div class="rl"><span class="vd {c}">{g}</span>{line}</div><div class="bd" style="padding-bottom:{12 if i<2 else 0}px"><div class="f14 w6">{t}</div><div class="f12 t3">{d}</div></div></div>'
    inner = f'''<div class="notif glass" style="margin-top:4px"><span class="ap ap-rb" style="width:34px;height:34px;border-radius:9px;transform:none;flex:none"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3.8 4.8v4.4h4.4"/><path d="M4.2 9.2A8.3 8.3 0 1 1 3.9 13.6"/><path d="M12 8v4.2l2.7 1.7"/></svg></span><div class="col grow" style="min-width:0"><div class="row"><span class="f13 w7 grow">云匠</span><span class="f11 t3">现在</span></div><span class="f13" style="line-height:1.4">PRO 配置已回退到 3.8.1，业务恢复待验证</span></div></div>
<div class="pad">
  <div class="row" style="margin-top:12px"><div class="grow"><div class="cap">PRO · 林某 · 15:42</div><div class="lgt" style="font-size:26px">回滚结果</div></div></div>
  <div class="row g8" style="margin-top:10px;padding:12px 14px;border-radius:16px;background:color-mix(in srgb,var(--orange) 13%,transparent)"><span style="color:var(--ink-orange)">{I("alert",18)}</span><div class="col"><span class="f14 w7">配置已回退，业务恢复待验证</span><span class="f12 t2">不宣告故障已恢复</span></div></div>
  <div class="card2" style="margin-top:10px">{vs}</div>
  <div class="sec2">记录</div>
  <div class="grp glass">
    <div class="ir" style="font-size:13.5px"><span class="t2">前后版本</span><em class="mono">3.8.2 → 3.8.1</em></div>
    <div class="ir" style="font-size:13.5px"><span class="t2">理由</span><em>发起页白屏</em></div>
    <div class="ir" style="font-size:13.5px"><span class="t2">证据</span><em class="lnk" style="color:var(--ink-blue)">回读截图 · 入口录屏</em></div>
  </div>
  <button class="bigbtn" style="margin-top:12px;background:var(--glass-2);border:1px solid var(--border-ctl);color:var(--text)">{I("link",15)}关联到工单，让 Bot 查根因</button>
</div>{tabbar("rb", 22)}'''
    return phone(inner)


# ============ 板 4：Skills · 设置 ============
SK_BG = "linear-gradient(160deg,#C58BFF,#6A3DF0)"


def m_skills():
    def sk(n, d, extra=""):
        return f'<div class="lr"><span class="av2" style="width:38px;height:38px;border-radius:11px;background:{SK_BG}">{I("layers",18,2)}</span><div class="grow mn"><div class="row g6"><span class="lt ell grow">{n}</span>{extra}</div><div class="ls ell" style="margin-top:2px">{d}</div></div></div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">AI 照着做的方法</div><div class="lgt">Skills</div></div><span class="nb2 glass">{I("download",17)}</span><span class="nb2" style="margin-left:8px;background:var(--btn-pri-bg);color:#fff">{I("plus",18,2.4)}</span></div>
  <div class="cc-m-seg" style="margin-top:12px"><span class="on">Skills</span><span>学到的 3</span></div>
  <div class="gh">我的<span>4</span></div>
  <div class="grp glass">
    {sk("页面交互回归 · 我的版本","修单：审批 · PC 15:02 保存",'<span class="tag tg-o">草稿</span>')}
    {sk("复用表单组件","修单：审批、考勤")}
    {sk("收银组分诊","分诊")}
    {sk("旧版弹窗规范","没有地方在用",'<span class="tag tg-n">60 天没用过</span>')}
  </div>
  <div class="gh">平台内置<span>3</span></div>
  <div class="grp glass">
    {sk("页面交互回归","修单：OKR、审批",'<span class="tag tg-n">内置</span>')}
  </div>
</div>{tabbar("sk", 23)}'''
    return phone(inner)


def m_skill_edit():
    body = [("## 复现", "h"), ("1. 用工单指定角色登录；没写就先问。", ""), ("2. 按复现路径操作，录屏保留最后一次交互。", ""),
            ("## 复测", "h"), ("1. 在包含改动的版本上重走复现路径。", "")]
    bl = "".join(f'<div class="l{" add" if t=="add" else ""}" style="line-height:24px;white-space:normal"><span class="c" style="padding:0 10px;{"color:var(--ink-purple);font-weight:600" if t=="h" else ""}">{c}</span></div>' for c, t in body)
    inner = f'''{nav("Skills", "编辑草稿", '<span class="lnk" style="font-size:15px;font-weight:600;justify-self:end;min-height:var(--m-touch);display:inline-flex;align-items:center">保存</span>')}
<div class="pad" style="padding-top:2px">
  <div class="row g8 flat2" style="background:color-mix(in srgb,var(--blue) 10%,transparent)">{I("monitor",15,st="color:var(--ink-blue)")}<span class="f12 t2 grow">接着 PC 上 15:02 保存的草稿继续写</span></div>
  <div class="flb">名称</div><div class="fld">页面交互回归 · 我的版本</div>
  <div class="flb">用途</div><div class="fld" style="font-size:13px">表单页面的交互类 Bug，复现和复测都留页面操作证据。</div>
  <div class="flb" style="display:flex">规则正文<span style="margin-left:auto;font-weight:400" class="t3">Markdown</span></div>
  <div class="cd" style="font-size:12px;padding:6px 0">{bl}</div>
  <div class="gbm" style="margin-top:10px;border-radius:14px;padding:10px 12px;background:var(--glass-2)"><div class="row g8"><span class="aid" style="width:22px;height:22px;border-radius:7px;flex:none">{I("spark",12)}</span><span class="f12 w7 grow">建议稿 · 加第 3 条</span><span class="f12 t3">点「用这一版」才写进正文</span></div>
    <div class="f12 t2" style="margin-top:6px;padding:6px 10px;border-radius:10px;background:color-mix(in srgb,var(--green) 13%,transparent);line-height:1.5">+ 3. 每次切换分组、筛选后，等列表加载完再点。</div>
    <div class="row g8" style="margin-top:8px"><span class="chip" style="flex:1;justify-content:center;height:32px;background:var(--fill)">不用</span><span class="chip" style="flex:1.4;justify-content:center;height:32px;background:var(--btn-pri-bg);color:#fff">用这一版</span></div></div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;height:48px">启用到项目…</button><div class="f11 t3" style="text-align:center">下一轮任务生效，进行中的任务沿用 v1</div></div>'''
    return phone(inner)


MKT_SVG_SM = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none"><rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2.2" fill="#fff"/><rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2.2" fill="#fff" opacity=".82"/><rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2.2" fill="#fff" opacity=".82"/><path d="M16.9 13.2l1.1 2.7 2.7 1.1-2.7 1.1-1.1 2.7-1.1-2.7-2.7-1.1 2.7-1.1z" fill="#fff"/></svg>'


def m_settings():
    def ir(ic, bg, t, e="", badge="", raw=None):
        b = f'<span class="tag tg-r" style="min-width:20px;justify-content:center;border-radius:10px">{badge}</span>' if badge else ""
        icon = raw if raw is not None else I(ic, 15, 2)
        return f'<div class="ir"><span class="ii" style="background:{bg}">{icon}</span><span class="grow">{t}</span>{b}<em>{e}{I("chevr",14)}</em></div>'
    inner = f'''{nav("工单", "设置", "")}
<div class="pad" style="height:714px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 92%,transparent);mask-image:linear-gradient(180deg,#000 92%,transparent)">
  <div class="grp glass" style="margin-top:2px;padding:8px 12px;display:flex;align-items:center;gap:12px"><span class="me" style="width:40px;height:40px;font-size:15px">林</span><div class="col grow"><span class="f15 w7">林某</span><span class="f12 t3">云匠账号 · 审批项目管理员</span></div>{I("chevr",15,st="color:var(--text-3)")}</div>
  <div class="gh" style="padding:10px 6px 4px">收单（按已接入工单连接器）</div>
  <div class="grp glass">
    <div class="ir"><span class="sc sc-j">Jira</span><span class="grow">状态「AI修复」</span><em style="color:var(--ink-green);font-weight:600">2 分钟前</em></div>
    <div class="ir"><span class="sc sc-t">Tita</span><span class="grow">节点「AI干活」</span><em style="color:var(--ink-orange);font-weight:600">失败 · 重试中</em></div>
  </div>
  <div class="gh" style="padding:10px 6px 4px">AI 与插件</div>
  <div class="grp glass">
    {ir("spark","linear-gradient(160deg,#C58BFF,#6A3DF0)","全局 AI","Pi · 多模型")}
    {ir("","linear-gradient(155deg,#34D399,#0284C7)","插件市场","已装 4",raw=MKT_SVG_SM)}
    {ir("link","linear-gradient(160deg,#38BDF8,#2563EB)","连接器","5 个 · 1 过期")}
    {ir("layers","linear-gradient(160deg,#5AA0FF,#1F6FFF)","项目","OKR 差 1 项")}
    {ir("users","linear-gradient(160deg,#5EDB7A,#28B04F)","组织、角色与身份","",'1')}
  </div>
  <div class="gh" style="padding:10px 6px 4px">我自己</div>
  <div class="grp glass">
    {ir("key","linear-gradient(160deg,#FFC15A,#F08A00)","我的账号与外观","动态凭据与语言")}
    {ir("bell","linear-gradient(160deg,#FF8A7A,#E0281E)","通知","免打扰 22:00")}
    <div class="ir"><span class="ii" style="background:linear-gradient(160deg,#A9AEB8,#6E737D)">{I("monitor",15,2)}</span><span class="grow">执行器状态</span><em style="color:var(--ink-green);font-weight:600">本机在线</em></div>
  </div>
</div>'''
    return phone(inner)


# ============ 板：发布的三种状态（同一套骨架） ============
def _mck(c, g):
    st = "background:var(--btn-ok-bg);color:#fff" if c == "green" else "background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)"
    return f'<span class="vd" style="width:20px;height:20px;font-size:11px;{st}">{g}</span>'


def _msteps(st):
    vs = ""
    n = len(st)
    for i, (c, g, t, d) in enumerate(st):
        line = f'<i class="{"ok" if c=="ok" else ""}"></i>' if i < n - 1 else ""
        vs += f'<div class="vs"><div class="rl"><span class="vd {c}">{g}</span>{line}</div><div class="bd row g8" style="padding-bottom:{8 if i<n-1 else 0}px;align-items:flex-start"><span class="f14 w6" style="flex:none">{t}</span><span class="f12 t3 grow ell" style="text-align:right;margin-top:2px">{d}</span></div></div>'
    return f'<div class="card2" style="margin-top:10px">{vs}</div>'


def _mtk(title):
    return f'<div class="row g8 flat2" style="margin-top:10px;padding:8px 10px"><span class="appic ic-tita" style="width:26px;height:26px;border-radius:7px;font-size:12px;font-weight:800">T</span><span class="f13 w6 grow ell">{title}</span><span class="lnk f13 w6" style="flex:none">进入工单 ›</span></div>'


def m_waittest():
    st = [("ok", "✓", "合入测试分支", "陈某审核通过"), ("ok", "✓", "打包上传", "tita build · 1 分 12 秒"), ("ok", "✓", "发布到测试", "tita release · 6 秒"),
          ("ok", "✓", "核对生效", "提交号一致"), ("ok", "✓", "通知测试人", "已通知王某 · 15:01")]
    inner = f'''{nav("发布", "TK-20871")}
<div class="pad">
  <div class="row" style="margin-top:2px"><div class="grow"><div class="cap">第 2 轮 · 关掉 App 不影响</div><div class="lgt" style="font-size:24px">发布到测试</div></div><span class="tag tg-g" style="height:24px;font-size:12px">已生效 · 等复测</span></div>
  {_mtk("发起审批时点击分组，界面卡住")}
  <div class="card2" style="margin-top:8px">
    <div class="row g8"><span class="f12 w6 grow">测试环境 <span class="tag tg-g" style="margin-left:4px">已生效</span></span><span class="mono f15 w6">2.17.4</span><span class="t3">{I("arrowr",14)}</span><span class="mono f15 w7" style="color:var(--ink-blue)">2.18.0-fix.2</span></div>
    <div class="row g8" style="margin-top:6px;padding-top:6px;border-top:1px solid var(--hair)"><span class="f12 t2" style="flex:none">入口</span><span class="mono f12 lnk grow ell" style="text-align:right">test.tita.work/approval ↗</span></div>
    <div class="row g8" style="margin-top:5px"><span class="f12 t2" style="flex:none">账号</span><span class="f12 grow" style="text-align:right">普通员工 <span class="mono">kq-staff-03</span></span></div>
  </div>
  {_msteps(st)}
  <div class="sec2" style="margin-top:10px">这次发出去的包<em>dev-approval</em></div>
  <div class="grp glass">
    <div class="ir" style="font-size:13.5px">{_mck("green","✓")}<span class="grow ell"><b class="w6">本单改动已在包里</b> <span class="t3 f12">MR !318 · 3 个文件</span></span></div>
    <div class="ir" style="font-size:13.5px">{_mck("orange","!")}<span class="grow ell"><b class="w6">还会带上别人的 4 个提交</b></span><span class="lnk f13">查看</span></div>
  </div>
</div>
<div class="dock2 glass">
  <div class="row g8 f12 t3" style="padding:0 4px"><span class="grow">结果记在 <span class="mono">2.18.0-fix.2 · e52c7a0</span></span><span>你是测试人</span></div>
  <div class=\"row g12\"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn" style="flex:1.6;height:44px;justify-content:center;border-radius:14px;background:var(--btn-ok-bg);color:#fff">{I("check",15,2.6)}复测通过</button></div>
</div>'''
    return phone(inner)


def m_prod():
    st = [("ok", "✓", "合回主分支", "林某审核 · MR !322"), ("wait", "2", "打包上传", "tita build"), ("wait", "3", "发布到正式", "tita release · PROD"),
          ("wait", "4", "核对生效", "读 Apollo 提交号"), ("wait", "5", "通知", "林某、王某")]
    inner = f'''{nav("发布", "TK-20790")}
<div class="pad">
  <div class="row" style="margin-top:2px"><div class="grow"><div class="cap">第 1 轮 · 王某 11:20 复测通过</div><div class="lgt" style="font-size:24px">发布到正式</div></div><span class="tag tg-o" style="height:24px;font-size:12px">等你发布</span></div>
  {_mtk("审批单撤回后状态错乱")}
  <div class="card2" style="margin-top:8px">
    <div class="row g8"><span class="f12 w6 grow">正式环境 <span class="tag tg-o" style="margin-left:4px">等你发布</span></span><span class="mono f15 w6">2.17.4</span><span class="t3">{I("arrowr",14)}</span><span class="f13 w6" style="color:var(--ink-blue)">打包后读出</span></div>
    <div class="row g8" style="margin-top:6px;padding-top:6px;border-top:1px solid var(--hair)"><span class="f12 t2" style="flex:none">测试环境 2.18.0-fix.1</span><span class="f12 grow ell" style="text-align:right;color:var(--ink-green)">✓ 复测通过</span></div>
  </div>
  {_msteps(st)}
  <div class="sec2" style="margin-top:10px">和测试时比<em>master@9b1d3f2</em></div>
  <div class="grp glass">
    <div class="ir" style="font-size:13.5px">{_mck("green","✓")}<span class="grow ell"><b class="w6">本单改动和测试时一样</b> <span class="t3 f12">2 个文件</span></span></div>
    <div class="ir" style="font-size:13.5px">{_mck("orange","!")}<span class="grow ell"><b class="w6">还会带上别人的 1 个提交</b></span><span class="lnk f13">查看</span></div>
  </div>
</div>
<div class="dock2 glass">
  <div class="row g8 f12 t3" style="padding:0 4px"><span class="grow">三项前置都齐了 · 正式发布人：任何人</span><span>可回滚</span></div>
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;height:var(--m-btn-h);border-radius:15px">{I("rocket",15)}发布到正式环境</button>
</div>'''
    return phone(inner)


def m_tkrelease():
    st = [("ok", "✓", "合入测试分支", "陈某审核通过"), ("ok", "✓", "打包上传", "tita build · 1 分 12 秒"), ("ok", "✓", "发布到测试", "tita release · 6 秒"),
          ("run", I("loader", 12, 2.6), "核对生效", "读 Apollo 提交号…"), ("wait", "5", "通知测试人", "对上后发送")]
    tags = '<span class="tg" style="color:var(--ink-green);background:color-mix(in srgb,var(--green) 14%,transparent)">审核通过 · 第 2 轮</span>'
    inner = f'''{nav("工单", "TK-20871")}
<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start"><span class="appic ic-tita" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800">TITA</span>
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">发起审批时点击分组，界面卡住</div><div class="row g6" style="margin-top:5px">{tags}</div></div></div>
  {seg(["对话", "改动 3", "证据 4", "日志", "发布"], 4)}
  <div class="row g8" style="margin-top:12px"><span class="f15 w7 grow">第 2 轮 → 测试环境</span><span class="tag tg-t" style="height:22px">发布中 4/5</span></div>
  <div class="card2" style="margin-top:10px">
    <div class="row g8"><span class="f12 w6 grow">测试环境 <span class="tag tg-t" style="margin-left:4px">核对中</span></span><span class="mono f15 w6">2.17.4</span><span class="t3">{I("arrowr",14)}</span><span class="mono f15 w7" style="color:var(--ink-blue)">2.18.0-fix.2</span></div>
    <div class="row g8" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--hair)"><span class="f12 t2" style="flex:none">正式环境 2.17.4</span><span class="f12 t3 grow ell" style="text-align:right">测试通过 → 合回主分支 → 重新打包</span></div>
  </div>
  {_msteps(st)}
  <div class="row g10 flat2" style="margin-top:10px"><span class="av2" style="width:30px;height:30px;font-size:11px;background:linear-gradient(150deg,#7FB2FF,#4C7DF0)">王某</span><div class="col grow"><span class="f13 w6">测试人 王某</span><span class="f11 t3">提交号对上后通知</span></div><span class="lnk f13">历次发布 2 ›</span></div>
</div>
<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这次发布，或让 Bot 重试…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'''
    return phone(inner)


# ============ 板：通知（锁屏推送 · 通知设置 · 免打扰与设备） ============
def _ntf(title, body, when, go):
    return f'''<div class="glass" style="border-radius:22px;padding:11px 13px 10px;margin-top:8px;box-shadow:0 10px 26px -14px rgba(10,20,60,.45)">
  <div class="row g10" style="align-items:flex-start"><img src="logo.svg" width="38" height="38" alt="" style="border-radius:10px;flex:none">
    <div class="grow" style="min-width:0"><div class="row g6"><span class="f14 w7 grow ell">{title}</span><span class="f12 t3" style="flex:none">{when}</span></div>
      <div class="f13 t2" style="margin-top:2px;line-height:1.45">{body}</div>
      <div class="f11 t3" style="margin-top:4px">{go}</div></div></div></div>'''


def _lock(ntfs):
    inner = f'''<div class="pad" style="padding-top:10px">
  <div style="text-align:center;margin-top:6px">{I("lock",18,st="color:var(--text-2)")}</div>
  <div style="text-align:center;font-size:17px;font-weight:600;color:var(--text-2);margin-top:6px">11月20日 星期四</div>
  <div style="text-align:center;font-size:84px;font-weight:700;letter-spacing:1px;line-height:1;margin-top:2px">9:41</div>
  <div style="margin-top:36px">
  {ntfs}
  <div class="glass" style="border-radius:18px;height:16px;margin:-6px 14px 0;opacity:.6"></div>
  <div class="glass" style="border-radius:16px;height:12px;margin:-6px 28px 0;opacity:.4"></div>
  </div>
</div>
<div style="position:absolute;left:0;right:0;bottom:40px;display:flex;justify-content:space-between;padding:0 46px">
  <span class="glass" style="width:50px;height:50px;border-radius:50%;display:flex;align-items:center;justify-content:center">{I("flash",20)}</span>
  <span class="glass" style="width:50px;height:50px;border-radius:50%;display:flex;align-items:center;justify-content:center">{I("camera",20)}</span></div>'''
    return phone(inner)


def m_lock():
    return _lock(_ntf("发布失败 · OKR-412 测试环境", "打包上传失败，退出码 1。测试环境没变，没通知测试人。", "1 分钟前", "点开 → 发布详情里失败的那一步")
                 + _ntf("待你审核 · TK-20871 第 2 轮", "点击分组后界面卡住 · 已修复，验证 4/4", "8 分钟前", "点开 → 这张单的对话和代码改动")
                 + _ntf("Bot 在问你 · TK-20862", "复现要用哪个角色？管理员没复现出来。", "34 分钟前", "点开 → 这张单，直接回答"))


# ============ 板：通知列表（铃铛浮层 · 待我处理 · 空状态 · 确认卡推送） ============
_NT_AI = ("ai", shell_m.ai)
_NT_CHAT = ("chat", shell_m.chat(91))
_NT_PUB = ("pub", shell_m.pub)


def _nrow(src, title, body, when, unread=True, tags="", foot="", crit=False):
    k, svg = src
    dot = '<span style="width:8px;height:8px;border-radius:50%;background:var(--blue);flex:none"></span>' if unread else ""
    ttl = "" if unread else "color:var(--text-2);"
    bg = "background:color-mix(in srgb,var(--red) 8%,transparent);" if crit else ""
    return f'''<div class="row g10" style="align-items:flex-start;padding:11px 12px;border-top:1px solid var(--hair);{bg}">
  <span style="width:32px;height:32px;flex:none;display:flex;align-items:center;justify-content:center"><span class="ap ap-{k}" style="transform:scale(.76);flex:none">{svg}</span></span>
  <div class="grow" style="min-width:0"><div class="row g6"><span class="f14 w7 grow ell" style="{ttl}">{title}</span><span class="f12 t3" style="flex:none">{when}</span>{dot}</div>
    <div class="f13 t2" style="margin-top:2px;line-height:1.45">{body}</div>{tags}{foot}</div></div>'''


def _ntag(t, c="orange"):
    return f'<div class="row" style="margin-top:5px"><span class="tg" style="color:var(--ink-{c});background:color-mix(in srgb,var(--{c}) 14%,transparent)">{t}</span></div>'


def _nsheet(on, n1, n2, body, read=True):
    seg = "".join(f'<span class="{"on" if on == i else ""}" style="flex:1">{x}{f" {n}" if n else ""}</span>' for i, (x, n) in enumerate((("全部", n1), ("待我处理", n2))))
    rd = '<span class="f14 lnk w6" style="padding:10px 0">全部已读</span>' if read else ""
    return f'''<div class="scrim"></div><div class="sheet"><div class="grab"></div>
  <div class="row" style="height:44px"><span class="grow" style="font-size:20px;font-weight:700">通知</span>{rd}</div>
  <div class="cc-m-seg" style="display:flex;margin:4px 0 12px">{seg}</div>
  {body}</div>'''


def _nlist(*rows):
    return '<div class="grp glass" style="overflow:hidden;padding:0">' + "".join(rows).replace("border-top:1px solid var(--hair);", "", 1) + "</div>"


def m_ntc_all():
    done = f'<div class="row g6 f12" style="margin-top:6px;color:var(--ink-green);font-weight:600">{I("check",12,2.4)}林可 已经同意，这条自动移除</div>'
    return phone(_home_bg(), _nsheet(0, 3, 2, _nlist(
        _nrow(_NT_PUB, "发布失败 · OKR-412 测试环境", "打包上传失败，退出码 1。测试环境没变。", "1 分钟前", tags=_ntag("免打扰也提醒", "red"), crit=True),
        _nrow(_NT_AI, "AI 同事等你确认", "有一个往外发内容的动作，24 小时内有效。", "3 分钟前"),
        _nrow(_NT_CHAT, "待你审核 · TK-20871 第 2 轮", "点击分组后界面卡住 · 已修复，验证 4/4", "8 分钟前"),
        _nrow(_NT_CHAT, "Bot 在问你 · TK-20862", "复现要用哪个角色？管理员没复现出来。", "34 分钟前", False, _ntag("合并了 3 条", "blue")),
        _nrow(_NT_AI, "定时跑完了 · 早报", "3 张单等你决定，1 张卡住。", "09:00", False),
        _nrow(("rb", shell_m.rb), "<s>确认回滚 · 测试环境</s>", "退回上一版配置，影响 1 个应用。", "昨天", False, foot=done))))


def m_ntc_todo():
    gb = lambda t, st: f'<span class="cc-m-btn" style="flex:1;height:44px;border-radius:14px;{st}">{t}</span>'
    btns = f'<div class="row g8" style="margin-top:10px">{gb("不同意", "background:var(--fill)")}{gb("确认", "background:var(--btn-pri-bg);color:#fff")}</div>'
    return phone(_home_bg(), _nsheet(1, 4, 3, _nlist(
        _nrow(_NT_AI, "AI 同事等你确认", "有一个往外发内容的动作，24 小时内有效。", "3 分钟前"),
        _nrow(_NT_CHAT, "待你审核 · TK-20871 第 2 轮", "点击分组后界面卡住 · 已修复，验证 4/4", "8 分钟前"),
        _nrow(("rb", shell_m.rb), "确认回滚 · 正式环境", "退回上一版配置，影响 1 个应用。", "12 分钟前", foot=btns))))


def m_ntc_empty():
    body = f'''<div class="col" style="align-items:center;text-align:center;padding:54px 20px 64px;gap:6px">
  <span style="width:56px;height:56px;border-radius:18px;background:var(--fill);display:flex;align-items:center;justify-content:center;color:var(--text-3)">{I("bell",26)}</span>
  <div style="font-size:16px;font-weight:700;margin-top:8px">没有等你处理的事</div>
  <div class="f13 t2" style="line-height:1.55">要你审核、回答或确认的事会出现在这里。</div></div>'''
    return phone(_home_bg(False), _nsheet(1, 0, 0, body, False))


def m_ntc_lock():
    return _lock(_ntf("AI 同事等你确认", "有一个往外发内容的动作，24 小时内有效。", "现在", "点开 → 那个话题里的确认卡")
                 + _ntf("AI 同事等你确认", "有一个不能撤回的动作，要到电脑上批。", "12 分钟前", "点开 → 那个话题里的确认卡"))


def _home_bg(dot=True):
    d = '<span style="position:absolute;top:7px;right:7px;width:7px;height:7px;border-radius:50%;background:var(--red)"></span>' if dot else ""
    return f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="nb2 glass" style="margin-right:8px">{I("bell",17)}{d}</span><span class="me">林</span></div>
  <div class="search glass" style="margin-top:10px">{I("search",17)}<span>搜索工单</span></div>
</div>{tabbar("chat", 92)}'''


def m_notify():
    L = '<span class="tgl on" style="opacity:.45;pointer-events:none"></span>'
    T = lambda on: f'<span class="tgl{" on" if on else ""}"></span>'
    ev = [("接到新单", "我是修复人", T(True)), ("Bot 在问我 / 需要协助", "说清缺哪项", T(True)), ("待我审核", "每轮修好后", T(True)),
          ("可以复测", "我是测试人，提交号对上后", T(True)), ("测试结果", "我的单被通过或打回", T(False)),
          ("发布失败", "核心告警 · 关不掉", L), ("紧急回滚结果", "已启回滚插件 · 锁定", L), ("待原平台确认", "按个人时区可配时刻汇总", T(True))]
    rows = "".join(f'<div class="ir" style="min-height:50px"><div class="col grow" style="min-width:0;gap:1px"><span class="f14 w6 row g6">{a}{I("lock",12,st="color:var(--text-3)") if ("关不掉" in b or "锁定" in b) else ""}</span><span class="f12 t3 ell">{b}</span></div>{c}</div>' for a, b, c in ev)
    inner = f'''{nav("设置", "通知", "")}
<div class="pad">
  <div class="grp glass" style="padding:12px;display:flex;align-items:center;gap:12px;margin-top:4px"><span class="ii" style="width:36px;height:36px;border-radius:10px;background:linear-gradient(160deg,#5EDB7A,#28B04F);display:flex;align-items:center;justify-content:center;color:#fff">{I("bell",18,2)}</span>
    <div class="col grow"><span class="f15 w7">这台手机推送已开启</span><span class="f12 t3">iPhone 15 · 只影响你自己</span></div><span class="f13 lnk">试一条</span></div>
  <div class="gh">什么事推送到这台手机</div>
  <div class="grp glass">{rows}</div>
  <div class="f12 t3" style="padding:10px 6px 0;line-height:1.55">电脑的桌面提醒在 PC 上单独开关。错过的通知，点工单列表右上角的铃铛都能看到。</div>
  <div class="grp glass" style="margin-top:12px"><div class="ir"><span class="ii" style="background:linear-gradient(160deg,#8E8CF5,#5856D6)">{I("moon",15,2)}</span><span class="grow">免打扰</span><em>22:00 – 08:00{I("chevr",14)}</em></div></div>
</div>'''
    return phone(inner)


def m_dnd():
    def dv(ic, n, d, st, c):
        return f'<div class="ir" style="min-height:54px"><span class="ii" style="background:linear-gradient(160deg,#A9AEB8,#6E737D)">{I(ic,15,2)}</span><div class="col grow" style="gap:1px"><span class="f14 w6">{n}</span><span class="f12 t3">{d}</span></div><em style="color:var(--ink-{c});font-weight:600">{st}</em></div>'
    def go(a, b):
        return f'<div class="row g8" style="padding:7px 0;border-top:1px solid var(--hair)"><span class="f13 w6" style="width:86px;flex:none">{a}</span><span class="f12 t2 grow">{b}</span></div>'
    inner = f'''{nav("通知", "免打扰与设备", "")}
<div class="pad">
  <div class="grp glass" style="margin-top:4px">
    <div class="ir"><span class="ii" style="background:linear-gradient(160deg,#8E8CF5,#5856D6)">{I("moon",15,2)}</span><span class="grow">免打扰</span><span class="tgl on"></span></div>
    <div class="ir"><span class="grow" style="padding-left:39px">时间</span><span class="mono f13" style="padding:6px 12px;border-radius:var(--r-sm);background:var(--well);border:1px solid var(--hair)">22:00</span><span class="t3 f13">到</span><span class="mono f13" style="padding:6px 12px;border-radius:var(--r-sm);background:var(--well);border:1px solid var(--hair)">08:00</span></div>
  </div>
  <div class="f12 t2" style="padding:8px 6px 0;line-height:1.6">只推 <b>P1 单</b>和<b>发布失败</b>，其余早上 8 点汇总成一条。</div>
  <div class="gh">已登录的设备</div>
  <div class="grp glass">
    {dv("phone","iPhone 15 · 这台","今天 15:01 · 家里 Wi-Fi","推送已开","green")}
    {dv("monitor","MacBook Pro","在线 · 公司网络","桌面提醒已允许","green")}
    {dv("phone","iPad","3 天前","没开推送 ›","orange")}
  </div>
  <div class="gh">点开通知去哪</div>
  <div class="card2" style="padding:4px 14px 6px">
    {go("待我审核", "这张单的对话，代码改动一点就到")}
    {go("Bot 在问你", "这张单，在底部直接回答")}
    {go("可以复测", "发布详情，带入口、账号和复测步骤")}
    {go("发布失败", "发布详情里失败的那一步和报错原文")}
    {go("登录过期", "先登录，再回到原来那一页")}
  </div>
</div>'''
    return phone(inner)


# ---------- 空状态（对应 PC-空状态 / PC-空状态-2） ----------
def _tb0(sel, i):
    """真的什么都没有时（还没收到单、还没发布、第一次用 AI），Tab 栏不带角标。"""
    return tabbar(sel, i).replace("<b>4</b>", "").replace("<b>1</b>", "")


def _eic(bg, ic, orb=False):
    if orb:
        return f'<span class="orb" style="width:60px;height:60px">{I("spark",26,st="color:#fff")}</span>'
    return f'<span class="ii" style="width:60px;height:60px;border-radius:18px;background:{bg};display:flex;align-items:center;justify-content:center;color:#fff">{I(ic,28,2)}</span>'


def _ebox(icon, title, sub):
    return f'''<div class="col" style="align-items:center;text-align:center;margin-top:34px">{icon}
  <div style="font-size:21px;font-weight:800;margin-top:14px">{title}</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">{sub}</div></div>'''


def m_empty_tk():
    JB = '<span class="sc sc-j">Jira</span>'
    TB = '<span class="sc sc-t">Tita</span>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="me">林</span></div>
  <div class="row g8" style="margin-top:12px"><span class="chip glass"><span class="dt" style="background:var(--green)"></span>3 个 Bot 在线</span><span class="chip glass"><span class="dt" style="background:var(--green)"></span>采集正常</span></div>
  {_ebox(_eic("linear-gradient(160deg,#5FE0D0,#13A8A0)","inbox"), "Bot 在等单", "开工准备已就绪<br>符合条件的单一进来就开始修，并通知你")}
  <div class="gh" style="margin-top:12px">收单条件</div>
  <div class="grp glass">
    <div class="ir" style="min-height:50px">{JB}<span class="grow f13 t2">项目 SP · 标签 ai-fix · 指派给你</span></div>
    <div class="ir" style="min-height:50px">{TB}<span class="grow f13 t2">流转到「AI干活」节点</span></div>
    <div class="ir" style="min-height:50px"><span class="ii" style="background:linear-gradient(160deg,#5EDB7A,#28B04F)">{I("refresh",14,2)}</span><span class="grow">上次采集</span><em>2 分钟前 · 正常</em></div>
  </div>
  <div class="row" style="justify-content:center;margin-top:14px"><span class="f13 lnk">去来源采集看看 ›</span></div>
</div>{_tb0("chat", 31)}'''
    return phone(inner)


def m_empty_pub():
    chips = '<span class="arr t3 f12">→</span>'.join(f'<span class="chip" style="background:var(--fill);height:26px;padding:0 9px">{t}</span>' for t in ["审核通过", "发测试", "复测通过", "发正式"])
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">测试 · 正式环境</div><div class="lgt">发布</div></div><span class="me">林</span></div>
  {seg(["我的", "全部"], 0)}
  {_ebox(_eic("linear-gradient(160deg,#6CC4FF,#1673FF)","rocket"), "还没有发布记录", "单审核通过后，发布记录会出现在这里")}
  <div class="row g6" style="justify-content:center;margin-top:16px">{chips}</div>
  <div class="card2" style="margin-top:22px;display:flex;align-items:center;gap:12px;background:color-mix(in srgb,var(--orange) 12%,transparent);border-color:transparent">
    {I("alert",18,st="color:var(--ink-orange);flex:none")}
    <div class="col grow" style="min-width:0;gap:2px"><span class="f14 w7">本项目发布参数还没填</span><span class="f12 t2" style="line-height:1.5">不影响修单 · 发起发测试前配好即可</span></div>
    <span class="chip glass" style="color:var(--text);border:1px solid var(--border-ctl)">去配置</span></div>
</div>{_tb0("pub", 32)}'''
    return phone(inner)


def m_empty_ai():
    def ask(k, c, t):
        return f'<div class="ir" style="min-height:50px"><span class="tg" style="color:var(--ink-{c});background:color-mix(in srgb,var(--{c}) 13%,transparent);height:20px;padding:0 6px;font-size:11px">{k}</span><span class="grow f14">{t}</span>{I("chevr",14,st="color:var(--text-3)")}</div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
  {_ebox(_eic("", "", True), "我是你的 AI 同事", "查单、改代码、发测试都可以直接说<br>要动东西会先问你")}
  <div class="gh" style="margin-top:14px">可以这样问</div>
  <div class="grp glass">
    {ask("查", "blue", "今天进了哪些单？")}
    {ask("办", "purple", "用普通员工复测 TK-20871")}
    {ask("定时", "teal", "每天 9 点给我发早报")}
    {ask("问", "blue", "R-112 做到哪了？")}
  </div>
  <div class="f12 t3" style="text-align:center;margin-top:10px">按你的权限办事；说不清是哪张单时会先问你</div>
</div>
<div class="cmp" style="position:absolute;left:14px;right:14px;bottom:108px;height:var(--m-input-h);padding:0 6px 0 14px;border-radius:16px;z-index:var(--z-dock)"><span class="grow t3">跟 AI 同事说…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
{_tb0("ai", 33)}'''
    return phone(inner)


def m_empty_search():
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="me">林</span></div>
  <div class="cc-m-search is-focus" style="margin-top:12px">{I("search",16,st="color:var(--ink-blue)")}<span class="grow" style="color:var(--text)">导出</span><span class="cc-search-clear">{I("x",12,2.4)}</span></div>
  <div class="row g6" style="margin-top:10px"><span class="tg" style="color:var(--ink-teal);background:color-mix(in srgb,var(--teal) 14%,transparent)">我的 · 修复中</span><span class="f12 t3">筛选 1 项</span><span class="grow"></span><span class="f13 lnk">清除</span></div>
  {_ebox(_eic("linear-gradient(160deg,#B7BDC8,#8A92A0)","search"), "「我的 · 修复中」里<br>没有「导出」", "搜的是标题、工单号和原单内容")}
  <button class="bigbtn" style="margin-top:20px;height:48px;background:var(--btn-pri-bg);color:#fff">在全部里找 · 2 张</button>
  <div class="grp glass" style="margin-top:14px"><div class="ir" style="min-height:50px"><span class="ii" style="background:linear-gradient(135deg,#4F8BFF,#9B5CFF 55%,#FF5FA8)">{I("spark",14,2)}</span><span class="grow f13 t2">问 AI 同事：「上周和导出有关的单」</span>{I("chevr",14,st="color:var(--text-3)")}</div></div>
  <div class="f12 t3" style="text-align:center;margin-top:10px">已完成的单也能搜到；没有权限的单不显示</div>
</div>{tabbar("chat", 34)}'''
    return phone(inner)


def m_empty_sk():
    def sk(n):
        return f'<div class="ir" style="min-height:48px"><span class="ii" style="background:{SK_BG}">{I("layers",14,2)}</span><span class="grow">{n}</span><span class="tag tg-n">内置</span></div>'
    def opt(ic, bg, t, d, pri=False):
        st = "background:color-mix(in srgb,var(--blue) 10%,transparent);box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--blue) 45%,transparent)" if pri else "background:var(--fill)"
        return f'<div class="col" style="flex:1;min-width:0;padding:11px 10px;border-radius:14px;gap:5px;{st}"><span class="ii" style="width:28px;height:28px;border-radius:8px;background:{bg};display:flex;align-items:center;justify-content:center;color:#fff">{I(ic,14,2)}</span><span class="f13 w7">{t}</span><span class="f11 t2" style="line-height:1.45">{d}</span></div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">AI 照着做的方法</div><div class="lgt">Skills</div></div><span class="nb2 glass">{I("download",17)}</span><span class="nb2" style="margin-left:8px;background:var(--btn-pri-bg);color:#fff">{I("plus",18,2.4)}</span></div>
  <div class="col" style="align-items:center;text-align:center;margin-top:22px">{_eic("linear-gradient(160deg,#C08BFF,#8A4DFF)","layers")}
    <div style="font-size:21px;font-weight:800;margin-top:12px">还没有自己的 Skill</div>
    <div class="f13 t2" style="margin-top:6px">Bot 现在只用平台内置的 4 条规则</div></div>
  <div class="row g8" style="margin-top:16px;align-items:stretch">
    {opt("plus","linear-gradient(160deg,#5AA0FF,#1F6FFF)","在线新建","从空白写<br>AI 帮你起草",True)}
    {opt("download","linear-gradient(160deg,#B7BDC8,#8A92A0)","导入",".md · 粘贴<br>代码仓链接")}
    {opt("copy","linear-gradient(160deg,#5EDB7A,#28B04F)","复制内置","改成自己<br>的版本")}
  </div>
  <div class="gh">平台内置<span>4</span></div>
  <div class="grp glass">{sk("最小改动修复")}{sk("组件包升级")}{sk("页面交互回归")}{sk("接口回归")}</div>
</div>{tabbar("sk", 35)}'''
    return phone(inner)


def m_empty_rb():
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">Tita_Static · Apollo</div><div class="lgt" style="font-size:28px">紧急回滚</div></div><span class="tag tg-r" style="height:24px;font-size:12px">PRO 正式</span></div>
  <div class="grp glass" style="margin-top:12px"><div class="ir"><span class="ii" style="background:linear-gradient(160deg,#5AA0FF,#1F6FFF)">{I("globe",14,2)}</span><span class="grow">应用</span><em>okr-web{I("chevr",14)}</em></div></div>
  <div class="gh">发布历史<span>1</span></div>
  <div class="grp glass"><div class="ir" style="min-height:54px"><div class="col grow" style="gap:1px"><span class="f14 w6">okr-web 2.1.0 上线</span><span class="f12 t3">11-19 20:30</span></div><span class="tag tg-r">当前生效</span></div></div>
  {_ebox(_eic("linear-gradient(160deg,#B7BDC8,#8A92A0)","history"), "没有可以回到的上一次", "okr-web 正式环境在 Apollo 里只有当前这一次发布<br>回滚只回到之前的某次发布，不重新打包")}
  <div class=\"row g12\" style="margin-top:18px"><button class="bigbtn" style="flex:1;height:44px;background:var(--fill);color:var(--text)">换个应用</button><button class="bigbtn" style="flex:1;height:44px;background:var(--fill);color:var(--text)">看测试环境</button></div>
  <div class="f12 t3" style="text-align:center;margin-top:12px">历史从 Apollo 读，不是从工作台发的也会列出来</div>
</div>{tabbar("rb", 36)}'''
    return phone(inner)


# ============ 板：2026-11-21 定的规则（审核通过有未测项 · 排队中 · 换测试人） ============
def _mhead(title, tags, tab, src="TITA", segs=None):
    ic = '<span class="appic ic-tita" style="width:40px;height:40px;border-radius:11px;font-size:11px;font-weight:800">TITA</span>' if src == "TITA" else '<span class="appic" style="width:40px;height:40px;border-radius:11px;font-size:16px;font-weight:800;background:linear-gradient(160deg,#4FA3FF,#1D6FE0)">J</span>'
    return f'''<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start">{ic}
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">{title}</div><div class="row g6" style="margin-top:5px">{tags}</div></div></div>
  {seg(segs or ["对话", "改动 3", "证据 4", "日志", "发布"], tab)}
</div>'''


def m_approve():
    bg = f'''{nav("工单", "TK-20871")}{thead("发起审批时点击分组，界面卡住", TAGS, 0)}
<div class="pad"><div class="dv"><span>第 2 轮 · 今天 14:10</span></div><div class="dcard glass" style="height:300px"><div class="row"><span class="grow" style="font-size:15px;font-weight:700">第 2 轮交付：已修复</span></div><div class="kv"><b>根因</b>切换分组时旧请求晚返回。</div></div></div>'''
    ok = lambda t: f'<div class="row g8 f13" style="padding:3px 0"><span class="ok2" style="background:var(--btn-ok-bg)">✓</span><span class="t2">{t}</span></div>'
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">审核通过第 2 轮</span><span class="f13 t3">取消</span></div>
  <div class="f12 t3" style="margin-top:2px">审核对象 <span class="mono">a3f9c21</span> · 改了 2 个文件</div>
  <div class="flb">Bot 已验证 3 项</div>
  <div class="flat2" style="padding:7px 11px">{ok("普通员工切换分组不再卡住")}{ok("分组 2、3 切换后列表正确")}{ok("刷新后停在原来的分组")}</div>
  <div class="flb" style="color:var(--ink-orange)">还有 1 项没测 · 待人工复测</div>
  <div style="padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--orange) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 35%,transparent)">
    <div class="row g8"><span class="ok2" style="background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)">!</span><span class="f14 w6 grow">「管理员」切到「销售部」不卡</span></div>
    <div class="f12 t2" style="margin:4px 0 0 26px;line-height:1.5">项目里没有登记管理员账号，Bot 没能登录</div>
    <div class="f12 lnk" style="margin:6px 0 0 26px">先登记账号，让 Bot 补测 ›</div>
  </div>
  <div class="row g8 f12 t2" style="margin-top:10px;padding:0 2px"><span class="tag tg-o">重点测</span><span class="grow">通过后，发测试时交给测试人</span></div>
  <div class="row g8" style="margin-top:10px;min-height:var(--m-row-h)"><span class="cbx"></span><span class="f14 w6 grow">我知道有 1 项没测</span><span class="f11 t3">不勾不能通过</span></div>
  <button class="bigbtn cc-m-btn-locked" style="margin-top:10px">{I("lock",15)}请先勾选上方确认框</button>
  <div class="f11 t3" style="text-align:center;margin-top:8px">通过后可以发测试，同时生成「待原平台确认」</div>
</div>'''
    return phone(bg, sheet)


def m_queue():
    tags = '<span class="tg" style="color:var(--text-2);background:var(--fill)">排队中 · 第 2</span><span class="tg" style="color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 12%,transparent)">打回重修</span>'
    inner = f'''{nav("工单", "TK-20880")}{_mhead("审批中心：流程图节点不显示", tags, 0, segs=["对话", "改动 2", "证据 3", "日志", "发布"])}
<div class="pad">
  <div class="dv" style="margin-top:12px"><span>第 1 轮 · 你 10:40 打回</span></div>
  <div class="row" style="justify-content:flex-end;margin-top:8px"><span style="padding:9px 13px;border-radius:18px 18px 6px 18px;background:var(--btn-pri-bg);color:#fff;font-size:14px">连线还是会错位</span></div>
  <div class="card2" style="margin-top:14px">
    <div class="row g8"><span class="tg" style="color:var(--text-2);background:var(--fill)">排队中</span><span class="f14 w7 grow">第 2 轮还没开始</span></div>
    <div class="f13 t2" style="margin-top:8px;line-height:1.6">3 个 Bot 都在忙。前面还有 1 张：</div>
    <div class="row g8" style="margin-top:8px;padding:8px 10px;border-radius:12px;background:var(--fill)"><span class="tag tg-r">P1</span><span class="mono f12 t2">TK-20891</span><span class="f13 grow ell">报表导出 500</span></div>
    <div class="f13 t2" style="margin-top:8px;line-height:1.6">打回重修排在同级新单前面，预计 <b style="color:var(--text)">15:40</b> 开始。</div>
    <div class="row g8 f12 t2" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hair)">{I("bell",14,st="color:var(--text-3)")}<span class="grow">轮到时自动开始，并通知你</span></div>
  </div>
  <div class="f12 t3" style="text-align:center;margin-top:12px">现在补充的资料，开始修时一起用</div>
</div>
<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">补充资料，或问为什么还没开始…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'''
    return phone(inner)


def m_tester():
    tags = '<span class="tg" style="color:var(--ink-green);background:color-mix(in srgb,var(--green) 14%,transparent)">审核通过 · 第 1 轮</span>'
    def cand(av, gr, n, d, on=False):
        return f'<div class="ir" style="min-height:56px"><span class="av2" style="width:32px;height:32px;font-size:11px;background:linear-gradient(150deg,{gr})">{av}</span><div class="col grow" style="gap:1px"><span class="f14 w6">{n}</span><span class="f12 t3">{d}</span></div><span class="cc-m-radio{" is-checked" if on else ""}"></span></div>'
    inner = f'''{nav("工单", "KQ-118")}{_mhead("排班导入后日期错一天", tags, 4, src="J", segs=["对话", "改动 1", "证据 2", "日志", "发布"])}
<div class="pad">
  <div class="row g8" style="margin-top:12px"><span class="f15 w7 grow">第 1 轮 → 测试环境</span><span class="tag tg-n" style="height:22px">发布前</span></div>
  <div style="margin-top:10px;padding:12px 14px;border-radius:16px;background:color-mix(in srgb,var(--orange) 11%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 40%,transparent)">
    <div class="row g8"><span class="ok2" style="background:color-mix(in srgb,var(--orange) 18%,transparent);color:var(--ink-orange)">!</span><span class="f14 w7 grow">选一个测试人才能发</span></div>
    <div class="f12 t2" style="margin:5px 0 0 26px;line-height:1.5">Jira 提单人 赵磊 已停用，没法通知他复测</div>
  </div>
  <div class="gh">测试人</div>
  <div class="grp glass">
    {cand("李娜", "#F7A8D0,#E0609E", "李娜", "考勤 · 上次复测过 KQ-1180", True)}
    {cand("周某", "#B5E3A0,#5FB84A", "周某", "考勤 · 成员")}
    <div class="ir">{I("search",15,st="color:var(--text-3)")}<span class="grow t3 f14">搜索其他成员</span></div>
  </div>
  <div class="f12 t3" style="padding:8px 6px 0;line-height:1.55">Jira 单默认是提单人，发测试前都能换；通知里会带入口、账号和复测步骤。</div>
</div>
<div class="dock2 glass"><button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;height:48px">{I("rocket",16)}发布到测试环境</button><div class="f11 t3" style="text-align:center">测试人：李娜 · 发测试的人：修复人</div></div>'''
    return phone(inner)


# ============ 板：插件市场与执行器（移动端轻量对齐） ============
def m_market_list():
    def mrow(bg, ic, title, sub, badge="", right="", on=False):
        b = f'<span class="tag tg-g" style="height:18px;font-size:11px;padding:0 5px">{badge}</span>' if badge else ""
        sel = ' style="min-height:60px;background:color-mix(in srgb,var(--blue) 9%,transparent);border-radius:14px"' if on else ' style="min-height:60px"'
        return (f'<div class="ir"{sel}>'
                f'<span class="ii" style="width:36px;height:36px;border-radius:10px;background:{bg}">{I(ic,18,2)}</span>'
                f'<div class="col grow" style="min-width:0;gap:2px">'
                f'<div class="row g6"><span class="f14 w7 ell">{title}</span>{b}</div>'
                f'<span class="f12 t3 ell">{sub}</span></div>{right}</div>')
    inner = f'''{nav("设置", "插件市场", "")}
<div class="pad">
  <div class="row g8" style="margin-top:4px">
    <span class="chip" style="background:var(--btn-pri-bg);color:#fff">全部 7</span>
    <span class="chip glass">已安装 4</span>
    <span class="chip glass">官方 5</span>
  </div>
  <div class="gh" style="padding:10px 6px 4px">已安装<span>5</span><em>可随时启停</em></div>
  <div class="grp glass">
    {mrow("linear-gradient(160deg,#FF8A7A,#E0281E)","history","紧急回滚（Apollo）","可选扩展 · 停用仅藏回滚入口","默认安装",'<span class="tgl on"></span>',True)}
    {mrow("linear-gradient(160deg,#FFC54D,#FF7A00)","pkg","Tita / Apollo 部署连接器","发布到测试 / 正式环境","官方预装",'<span class="tgl on" style="opacity:.45;pointer-events:none"></span>')}
    {mrow("linear-gradient(160deg,#5AA0FF,#1F6FFF)","branch","GitLab 代码源连接器","同步代码、MR 和改动","官方预装",'<span class="tgl on" style="opacity:.45;pointer-events:none"></span>')}
    {mrow("linear-gradient(160deg,#60A5FA,#4F46E5)","link","Jira 工单源连接器","按条件收单 · 账号在「设置 → 连接器」配置","官方预装",'<span class="tgl on" style="opacity:.45;pointer-events:none"></span>')}
    {mrow("linear-gradient(155deg,#5E8BFF,#8B5CF6)","spark","Pi 修复引擎","AI 引擎 · 默认 · 多模型","核心默认",'<span class="tgl on" style="opacity:.45;pointer-events:none"></span>')}
  </div>
  <div class="gh" style="padding:10px 6px 4px">可安装<span>3</span><em>PC 端安装</em></div>
  <div class="grp glass">
    {mrow("linear-gradient(160deg,#34D399,#059669)","zap","Token 费用检测","顶栏预算微胶囊 · 插件设置阈值","","<em>PC 安装" + I("chevr",13) + "</em>")}
    {mrow("linear-gradient(160deg,#C58BFF,#6A3DF0)","moon","高对比暗夜主题","主题 · 在「我的账号」切换","","<em>PC 安装" + I("chevr",13) + "</em>")}
    {mrow("linear-gradient(160deg,#64748B,#334155)","terminal","自定义 CLI / MCP 适配器","接入企业自研工具与连接器","","<em>PC 安装" + I("chevr",13) + "</em>")}
  </div>
  <div class="f12 t3" style="padding:10px 6px 0;line-height:1.55">手机端支持查看与启停，安装和详细配置请在 PC 端「插件市场」或「设置 → 连接器」完成。关闭「紧急回滚」后底部回滚入口自动隐藏。</div>
</div>'''
    return phone(inner)


def m_market_detail():
    def kvrow(k, v):
        return f'<div class="row g8" style="padding:7px 0;border-top:1px solid var(--hair)"><span class="f12 t3" style="width:78px;flex:none">{k}</span><span class="f12 w6 grow ell">{v}</span></div>'
    inner = f'''{nav("插件市场", "插件详情", "")}
<div class="pad">
  <div class="card2" style="margin-top:4px;padding:14px">
    <div class="row g12" style="align-items:flex-start">
      <span class="ii" style="width:50px;height:50px;border-radius:14px;background:linear-gradient(160deg,#FF8A7A,#FF453A 55%,#E0281E);display:flex;align-items:center;justify-content:center;color:#fff;flex:none;box-shadow:0 8px 18px -6px rgba(224,40,30,.55)">{I("history",24,2.2)}</span>
      <div class="col grow" style="min-width:0;gap:5px">
        <div class="f16 w7 ell">紧急回滚（Apollo）</div>
        <div class="row g6"><span class="tag tg-b">官方</span><span class="tag tg-g">默认安装</span><span class="tag tg-n">v1.2.0</span></div>
      </div>
    </div>
    <div class="f12 t2" style="margin-top:10px;line-height:1.55">对接 Apollo 配置中心，预览配置差异、执行一键回退并触发业务回读校验；鉴权实例归口「设置 → 连接器」。</div>
  </div>
  <div class="grp glass" style="margin-top:10px">
    <div class="ir"><span class="grow w6">在当前团队启用</span><span class="tgl on"></span></div>
    <div class="ir"><span class="grow">生效项目</span><em>审批、考勤（2）{I("chevr",14)}</em></div>
  </div>
  <div class="sec2">插件会出现在这些位置</div>
  <div class="card2" style="padding:4px 14px 6px">
    <div class="row g8" style="padding:7px 0"><span class="f12 t3" style="width:78px;flex:none">入口</span><span class="f12 w6 grow">PC Dock + 手机底部「回滚」</span></div>
    {kvrow("账号", "用你自己的 Apollo 账号")}
    {kvrow("能力", "craft rollback / craft verify / MCP")}
    {kvrow("插件设置", "在插件详情里设置，不单独占菜单")}
  </div>
  <div class="sec2">最小权限边界<em>不可越权</em></div>
  <div class="card2" style="padding:10px 14px">
    <div class="row g6" style="flex-wrap:wrap">
      <span class="tag tg-g">{I("check",11,2.4)}读工单快照</span>
      <span class="tag tg-g">{I("check",11,2.4)}写回滚时间线</span>
      <span class="tag tg-b">{I("shield",11,2)}只读配置差异</span>
    </div>
    <div class="f11 t3" style="margin-top:8px;line-height:1.5">插件拿不到登录态和 Apollo 私钥，所有回滚请求由云匠宿主校验本人二次确认后代理签发。</div>
  </div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red);height:var(--m-btn-h);font-size:14.5px">停用插件并隐藏回滚入口</button>
  <div class="f11 t3" style="text-align:center">停用后保留历史回滚记录，随时可重新开启</div>
</div>'''
    return phone(inner)


def m_no_runner():
    tags = '<span class="tg" style="color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 14%,transparent)">等待执行器上线</span>'
    inner = f'''{nav("工单", "TK-20871")}{_mhead("点击分组后界面卡住", tags, 0)}
<div class="pad">
  <div class="card2" style="margin-top:12px;padding:18px 16px;text-align:center">
    <div style="width:54px;height:54px;border-radius:16px;margin:0 auto;background:linear-gradient(155deg,#34D399,#0284C7);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 24px -8px rgba(2,132,199,.5)">{I("monitor",26,2)}</div>
    <div class="f16 w7" style="margin-top:12px">当前没有在线执行器</div>
    <div class="f12 t2" style="margin-top:6px;line-height:1.55">工单已接单并排队，但你的本机执行器未在线，且团队尚未接入远程 Runner。</div>
  </div>
  <div class="gh" style="padding:12px 6px 6px">执行器状态</div>
  <div class="grp glass">
    <div class="ir" style="min-height:48px"><span class="ii" style="background:linear-gradient(160deg,#5AA0FF,#1F6FFF)">{I("monitor",15,2)}</span><div class="col grow" style="gap:1px"><span class="f14 w6">MacBook Pro · 本机</span><span class="f11 t3">个人默认模式 · 18 分钟前离线</span></div><em style="color:var(--ink-orange)">离线</em></div>
    <div class="ir" style="min-height:48px"><span class="ii" style="background:linear-gradient(160deg,#A9AEB8,#6E737D)">{I("server",15,2)}</span><div class="col grow" style="gap:1px"><span class="f14 w6">团队远程 Runner</span><span class="f11 t3">私有部署 / 团队内网算力池</span></div><em>未接入</em></div>
  </div>
  <div class="gh" style="padding:12px 6px 6px">怎么让 Bot 开始修</div>
  <div class="card2" style="padding:10px 14px;display:flex;flex-direction:column;gap:8px">
    <div class="row g8" style="align-items:flex-start"><span class="ok2" style="background:var(--btn-pri-bg);margin-top:1px">1</span><span class="f12 t2" style="line-height:1.5">回到电脑打开云匠 PC 端，连上后自动接着修这张单</span></div>
    <div class="row g8" style="align-items:flex-start"><span class="ok2" style="background:var(--btn-run-bg);margin-top:1px">2</span><span class="f12 t2" style="line-height:1.5">或在 PC 端切到「团队 Runner / 云端托管」</span></div>
  </div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;height:var(--m-btn-h);font-size:15px">{I("bell",16,2)}执行器上线后提醒我</button>
  <div class="f11 t3" style="text-align:center">现在也能先补充复现说明，上线后自动带入</div>
</div>'''
    return phone(inner)


# ============ 插件自带界面（M3s）：底栏扩展位放一个插件页，点标题切换，标题上方写「来自插件」 ============
TC_BG = "linear-gradient(160deg,#FF7AB6,#F0418C 55%,#D61F69)"
BD_BG = "linear-gradient(160deg,#5FE0D0,#13A8A0)"
WK_BG = "linear-gradient(160deg,#5EDB7A,#28B04F)"
RB_BG = "linear-gradient(160deg,#FF8A7A,#FF453A 55%,#E0281E)"


def _pl_tab(bg, ic):
    """底栏第 4 位是可配的扩展位：放当前选中的插件页，图标用插件自己的。"""
    t = tabbar("rb", 41)
    a = t.index('<span class="ap ap-rb">')
    b = t.index("</span>", t.index("</svg>", a)) + len("</span>")
    return t[:a] + f'<span class="ap" style="background:{bg};display:flex;align-items:center;justify-content:center;color:#fff">{I(ic, 22, 2.3)}</span>' + t[b:]


def _pl_head(name, plugin, src, switch=True):
    chev = I("chevd", 18, 2.4, "color:var(--text-3);margin-left:4px") if switch else ""
    return (f'<div class="pad"><div class="row" style="margin-top:6px"><div class="grow"><div class="cap">来自插件「{plugin}」· {src}</div>'
            f'<div class="lgt row" style="align-items:center">{name}{chev}</div></div><span class="me">林</span></div></div>')


def _pl_card(body, st=""):
    return f'<div class="card2" style="padding:12px 14px;{st}">{body}</div>'


def _tc_body():
    bars = [38, 52, 30, 70, 48, 18, 12, 58, 77, 50, 44, 92, 62, 60]
    last = len(bars) - 1
    bh = "".join(
        f'<i style="flex:1;height:{h}%;border-radius:4px 4px 2px 2px;background:'
        + ("var(--btn-pri-bg)" if j == last else "color-mix(in srgb,var(--blue) 40%,transparent)")
        + '"></i>'
        for j, h in enumerate(bars))

    def stat(k, v, d):
        return (f'<div class="card2" style="padding:10px 12px"><div class="f12 t3">{k}</div>'
                f'<div style="font-size:21px;font-weight:800;margin-top:2px">{v}</div><div class="f11 t3" style="margin-top:2px">{d}</div></div>')

    def price(n, r, w):
        return f'<div class="row" style="padding:7px 0;border-top:1px solid var(--hair)"><span class="grow f13 w6">{n}</span><span class="f12 t2">读 {r} · 写 {w}</span></div>'

    def tk(no, t, v):
        return (f'<div class="row g8" style="padding:8px 0;border-top:1px solid var(--hair)"><span class="f12 lnk" style="font-family:var(--font-mono)">{no}</span>'
                f'<span class="grow ell f13">{t}</span><span class="f13 w7">{v}</span></div>')

    stats = stat("今天", "¥36.4", "5 张单 · 9 轮") + stat("这 14 天", "¥421.4", "平均每天 ¥30.1") + stat("平均一张单", "¥8.5", "48 张单") + stat("全局 AI 和起草", "¥12.6", "不算在单子里")
    chart = _pl_card(f'<div class="row"><span class="grow f14 w7">每天花费</span><span class="f11 t3">最高 11-28 ¥52.0</span></div><div class="row" style="gap:5px;height:86px;align-items:flex-end;margin-top:10px">{bh}</div>', "margin-top:8px")
    prices = _pl_card('<div class="row" style="padding-bottom:6px"><span class="grow f13 t3 w6">模型单价 · 每百万 Token</span><span class="f13 lnk w6">改单价</span></div>'
                      + price("修单模型", "¥10.8", "¥43.2") + price("复核模型", "¥5.4", "¥21.6") + price("向量与起草", "¥0.7", "¥2.2"), "margin-top:8px")
    top = _pl_card('<div class="row" style="padding-bottom:6px"><span class="grow f14 w7">花得最多的单</span><span class="f11 t3">近 14 天</span></div>'
                   + tk("TK-20871", "点击分组后界面卡住", "¥18.2") + tk("TK-20840", "考勤导出部门名乱码", "¥12.4") + tk("TK-20833", "看板拖拽后回弹", "¥9.1"), "margin-top:8px")
    tools = (f'<div class="row g8"><span class="chip glass" style="height:34px;border-radius:11px;padding:0 12px;color:var(--text)">OKR{I("chevd", 14, 2, "color:var(--text-3)")}</span>'
             '<div class="seg row grow" style="height:34px"><span class="row grow">7 天</span><span class="row grow on">14 天</span><span class="row grow">30 天</span></div>'
             f'<span class="nb2 glass" style="width:34px;height:34px">{I("settings", 16, 2)}</span></div>')
    mask = "-webkit-mask-image:linear-gradient(180deg,#000 80%,transparent);mask-image:linear-gradient(180deg,#000 80%,transparent)"
    return (f'<div class="pad" style="margin-top:10px;height:640px;overflow:hidden;{mask}">{tools}'
            f'<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">{stats}</div>{chart}{prices}{top}</div>')


def m_plugin_page():
    return phone(_pl_head("Token 费用", "Token 费用", "官方") + _tc_body() + _pl_tab(TC_BG, "zap"))


def m_plugin_switch():
    def it(bg, ic, t, sub, on=False, tag=""):
        ck = I("check", 16, 2.6, "color:var(--ink-blue)") if on else '<span style="width:16px;flex:none"></span>'
        return (f'<div class="ir" style="min-height:52px">{ck}<span class="ii" style="background:{bg}">{I(ic, 15, 2)}</span>'
                f'<div class="col grow" style="gap:1px"><span class="f14 w6">{t}</span><span class="f11 t3">{sub}</span></div>{tag}</div>')
    menu = ('<div style="position:absolute;inset:0;background:rgba(0,0,0,.18);z-index:var(--z-scrim)"></div>'
            '<div class="grp glass" style="position:absolute;left:12px;right:56px;top:126px;z-index:var(--z-popover);padding:6px 2px;border-radius:20px;box-shadow:var(--shadow-pop)">'
            '<div class="f12 t3 w6" style="padding:4px 14px 6px">插件页面 · 4</div>'
            + it(RB_BG, "history", "紧急回滚", "官方")
            + it(TC_BG, "zap", "Token 费用", "官方", True)
            + it(BD_BG, "list", "看板", "企业自定义 · 研发看板服务")
            + it(WK_BG, "book", "质量周报", "企业自定义", tag='<span class="tg tg-n">电脑上看</span>')
            + '<div class="f11 t3" style="padding:8px 14px 4px;line-height:1.5;border-top:1px solid var(--hair);margin-top:4px">选中的放在底栏；顺序和电脑上的 Dock 一致</div></div>')
    return phone(_pl_head("Token 费用", "Token 费用", "官方") + _tc_body() + _pl_tab(TC_BG, "zap") + menu)


def m_plugin_desktop():
    box = ('<div class="pad"><div class="card2" style="margin-top:14px;padding:22px 16px;text-align:center">'
           '<div style="width:54px;height:54px;border-radius:16px;margin:0 auto;background:linear-gradient(155deg,#34D399,#0284C7);color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 24px -8px rgba(2,132,199,.5)">'
           + I("monitor", 26, 2) + '</div>'
           '<div class="f16 w7" style="margin-top:12px">请在电脑上打开</div>'
           '<div class="f12 t2" style="margin-top:6px;line-height:1.55">「质量周报」的页面只做了电脑版。<br>在电脑上打开云匠，从左侧 Dock 进入。</div></div></div>')
    return phone(_pl_head("质量周报", "质量周报", "企业自定义") + box + _pl_tab(WK_BG, "book"))


# ---------- 离线（M3h）：没网时看上次同步的单，回复等联网再发 ----------
def _offbar(text):
    return (f'<div class="row" style="justify-content:center;margin-top:10px"><span class="cc-m-ptr">'
            f'{I("wifioff",14,2.2,"color:var(--ink-orange)")}{text}</span></div>')


def m_off_home():
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="me">林</span></div>
  {_offbar("没联网 · 显示的是 10:32 同步的工单")}
  <div class="search glass" style="margin-top:10px">{I("search",17)}<span>搜索已同步的工单</span></div>
  <div class="stats"><div class="stat glass on"><b>2</b><span>等你决定</span></div><div class="stat glass"><b>1</b><span>Bot 在问你</span></div><div class="stat glass"><b>3</b><span>修复中</span></div></div>
  <div class="gh">等你决定<span>2</span></div>
  <div class="grp glass">{row("周","#FFB27A,#F0794C","blue","发起审批时点击分组，界面卡住","t","TK-20871 · 待我审核 · 第 2 轮")}{row("王","#7FB2FF,#4C7DF0","blue","考勤导出部门名乱码","t","TK-20840 · 待我审核 · 第 1 轮")}</div>
  <div class="gh">Bot 在问你<span>1</span></div>
  <div class="grp glass">{row("李","#9BE3B0,#3DBE6E","orange","考勤：按部门筛选后列表没变化","t","TK-20862 · 复现要用哪个角色？")}</div>
</div>{tabbar("chat", 41)}'''
    return phone(inner)


def m_off_reply():
    inner = f'''{nav("工单", "TK-20871")}{thead("发起审批时点击分组，界面卡住", TAGS, 0)}
<div class="pad">
  {_offbar("没联网 · 审核和打回要联网后再点")}
  <div class="dv"><span>第 2 轮 · 今天 14:10</span></div>
  <div class="dcard glass" style="margin-top:0"><div class="row"><span class="grow" style="font-size:15px;font-weight:700">第 2 轮交付：已修复</span></div><div class="kv"><b>根因</b>切换分组时旧请求晚返回，覆盖了新分组的列表。</div><div class="kv"><b>改法</b>切换时取消旧请求，加载态在请求结束时收起。</div></div>
  <div class="row" style="justify-content:flex-end;margin-top:12px"><span class="ubub" style="opacity:.6">第 49 行为什么直接 return？</span></div>
  <div class="row g6 f12 t3" style="justify-content:flex-end;margin-top:6px">{I("clock",13,2.2)}等联网再发 · <span class="lnk w6">撤回</span></div>
</div>
<div class="dock2 glass">
  <div class="row g12"><span class="cc-m-btn cc-m-btn-locked" style="flex:1;height:44px;border-radius:14px">{I("undo",15)}打回</span><span class="cc-m-btn cc-m-btn-locked" style="flex:1.6;height:44px;border-radius:14px">{I("wifioff",15,2.2)}联网后才能审核</span></div>
  <div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，写好的联网后发出…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
</div>'''
    return phone(inner)


def m_off_review():
    inner = f'''{nav("工单", "TK-20862")}
{thead("考勤：按部门筛选后列表没变化", '<span class="tg" style="color:var(--ink-teal);background:color-mix(in srgb,var(--teal) 14%,transparent)">Bot 修复中 · 第 1 轮</span>', 0)}
<div class="pad">
  <div class="cc-m-toast" style="margin-top:10px"><span style="color:var(--ink-orange)">{I("alert",15,2.4)}</span><span class="w6 grow">已联网 · 有 1 条没发出去</span></div>
  <div class="dcard glass" style="margin-top:10px">
    <div class="row g8"><span class="ck2" style="width:24px;height:24px;border-radius:7px;background:var(--btn-ok-bg)">{I("check",14,2.6)}</span><span class="grow" style="font-size:15.5px;font-weight:700">复现要用哪个角色？</span><span class="f11 t3">Bot-03</span></div>
    <div class="f13 t2" style="margin-top:8px;line-height:1.6">王某 回答：用部门负责人</div>
  </div>
  <div class="row" style="justify-content:flex-end;margin-top:12px"><span class="ubub" style="opacity:.6">用普通员工，账号 kq-staff-03</span></div>
  <div class="row g6 f12" style="justify-content:flex-end;margin-top:6px;color:var(--ink-red)">{I("alert",13,2.2)}没发出去：这个问题已经有人回答了</div>
  <div class="row g12 f12" style="justify-content:flex-end;margin-top:4px"><span class="lnk w6">重发</span><span class="lnk w6">删除</span></div>
</div>
<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">补充资料，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'''
    return phone(inner)


# ============ 板：负责人审批（PC-发布-负责人审批 的同一步） ============
_AV_ZHANG = "linear-gradient(150deg,#8FD9C0,#3FAE8C)"


def m_ap_list():
    tm = lambda t: f'<span class="f12 t3" style="flex:none">{t}</span>'
    inner = f'''<div class="pad">
  <div class="lgt" style="margin-top:8px">发布</div>
  <div class="gh">等你确认<span>1</span></div>
  <div class="grp glass">{row("王某", "#7FB2FF,#4C7DF0", "orange", "TK-20790 → 正式环境", "t", "复测通过 · 等你审批", tm("11:20"), 'style="color:var(--ink-orange)"')}</div>
  <div class="gh">进行中<span>1</span></div>
  <div class="grp glass">{row("林某", "#FFC59B,#F08A6B", "teal", "TK-20871 → 测试环境", "t", "核对生效中 · 审批 2.18.0-fix.2", tm("2 分钟"), prog=72)}</div>
  <div class="gh">已完成<span>2</span></div>
  <div class="grp glass">{row("张某", "#8FD9C0,#3FAE8C", "green", "TK-20811 → 正式环境", "j", "已生效 3.8.1", tm("昨天"))}{row("林某", "#FFC59B,#F08A6B", "green", "TK-20790 → 测试环境", "t", "已生效 · 王某复测通过", tm("11:20"))}</div>
</div>{tabbar("pub", 32)}'''
    return phone(inner)


def _ap_head(no, tag, rnd="第 1 轮 · 王某 11:20 复测通过"):
    return f'''{nav("发布", "TK-20790")}
<div class="pad">
  <div class="row" style="margin-top:2px"><div class="grow"><div class="cap">{rnd}</div><div class="lgt" style="font-size:24px">发布到正式</div></div><span class="tag tg-o" style="height:24px;font-size:12px">{tag}</span></div>
  {_mtk("审批单撤回后状态错乱")}
  <div class="card2" style="margin-top:8px">
    <div class="row g8"><span class="f12 w6 grow">正式环境 <span class="tag" style="margin-left:4px;background:var(--fill);color:var(--text-2)">未发布</span></span><span class="mono f15 w6">2.17.4</span><span class="t3">{I("arrowr",14)}</span><span class="f13 w6" style="color:var(--ink-blue)">合入后重新打包</span></div>
    <div class="row g8" style="margin-top:6px;padding-top:6px;border-top:1px solid var(--hair)"><span class="f12 t2" style="flex:none">测试环境 {no}</span><span class="f12 grow ell" style="text-align:right;color:var(--ink-green)">✓ 复测通过</span></div>
  </div>'''


def _ap_card(av, bg, name, who, tag):
    """负责人审批：标题和说明取流程模板里这一步的名字和说明，橙色描边和 PC 一致。"""
    return f'''<div class="card2" style="margin-top:10px;border:1.5px solid color-mix(in srgb,var(--orange) 60%,transparent)">
    <div class="row g8"><span class="f15 w7 grow">负责人审批</span><span class="tag tg-o">{tag}</span></div>
    <div class="f12 t2" style="margin-top:2px">发正式前由负责人确认</div>
    <div class="row g10" style="margin-top:8px;padding-top:8px;border-top:1px solid var(--hair)"><span class="av2" style="width:30px;height:30px;font-size:11px;background:{bg}">{av}</span><div class="col grow" style="min-width:0"><span class="f13 w6">{name}</span><span class="f11 t3">{who}</span></div></div>
  </div>'''


def _ap_pkg(no, files, quote):
    return f'''<div class="sec2" style="margin-top:10px">要发到正式的内容<em>测过的版本 {no}</em></div>
  <div class="grp glass">
    <div class="ir" style="font-size:13.5px">{_mck("green","✓")}<div class="col grow" style="min-width:0"><b class="w6">测试环境复测通过</b><span class="t3 f12 ell">{quote}</span></div></div>
    <div class="ir" style="font-size:13.5px">{_mck("green","✓")}<div class="col grow" style="min-width:0"><b class="w6">本单改动</b><span class="t3 f12 ell">{files} 个文件 · 陈某代码审核通过</span></div><span class="lnk f13" style="flex:none">看改动 ›</span></div>
  </div>'''


_AP_STEPS = [("wait", "1", "合回主分支", "审批通过后提 MR"), ("wait", "2", "打包上传", "tita build"), ("wait", "3", "发布到正式", "tita release · PROD"),
             ("wait", "4", "核对生效", "读 Apollo 提交号"), ("wait", "5", "通知", "对上后发送")]


def m_ap_mine():
    inner = f'''{_ap_head("2.18.0-fix.1", "等你审批")}
  {_ap_card("张某", _AV_ZHANG, "你 · 张某", "有发布权限的人都能审批", "等你")}
  {_ap_pkg("2.18.0-fix.1", 2, "王某 · 11:20 ·「撤回后状态正常」")}
  {_msteps(_AP_STEPS)}
</div>
<div class="dock2 glass">
  <div class="f12 t3" style="padding:0 4px;line-height:1.5">通过后林某可以合回主分支；打回要写原因</div>
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px">{I("check",16,2.6)}通过</button></div>
</div>'''
    return phone(inner)


def m_ap_other():
    inner = f'''{_ap_head("2.18.0-fix.2", "等审批", "第 2 轮 · 王某 16:05 复测通过")}
  {_ap_card("张某", _AV_ZHANG, "张某", "流程里点名的审批人", "等审批")}
  <div class="sec2" style="margin-top:10px">审批记录<em>1</em></div>
  <div class="card2"><div class="row g8"><span class="tag tg-r">打回</span><span class="mono f13 w6 grow">2.18.0-fix.1</span><span class="f12 t3">张某 · 11:42</span></div><div class="f13 t2" style="margin-top:6px;line-height:1.5">“撤回之后审批人还收到一条待办，先一起改掉”</div></div>
  {_ap_pkg("2.18.0-fix.2", 3, "王某 · 16:05 ·「待办也撤回了」")}
  {_msteps(_AP_STEPS)}
</div>'''
    inner = f'<div style="position:absolute;inset:0;padding-top:50px;-webkit-mask-image:linear-gradient(#000 88%,transparent 97%)">{inner}</div>'
    return phone(inner)


# ============ 板：AI 同事 · 话题与任务（AC3） ============
_OK = '<b class="ok">✓</b>'
_RUN = f'<b class="ok" style="background:var(--btn-run-bg)">{I("loader",10,2.8)}</b>'
_ASK = f'<b class="ok" style="background:var(--btn-warn-bg)">{I("help",10,2.6)}</b>'
_TODO = '<b class="ok" style="background:var(--fill)"></b>'


def _ailine(t):
    return f'<div class="row g8"><span class="aid" style="width:22px;height:22px;border-radius:7px">{I("spark",12)}</span><span class="f12 t3">{t}</span></div>'


def _feed(top, bottom, body):
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 4px,#000 24px);mask-image:linear-gradient(180deg,transparent 4px,#000 24px)">{body}</div>'


def _aicmp(hint, stop=False):
    btn = ('<span class="snd" style="background:var(--btn-danger-bg)"><span style="width:11px;height:11px;border-radius:3px;background:#fff"></span></span>' if stop
           else f'<span class="snd ai">{I("arrowup",15,2.4)}</span>')
    return f'<div class="aicmp glass" style="bottom:34px"><span class="grow t3 ell">{hint}</span>{I("paperclip",17,st="color:var(--text-3)")}{btn}</div>'


def m_ai_list():
    dot = lambda c: f'<span style="width:28px;display:flex;justify-content:center"><span style="width:9px;height:9px;border-radius:50%;background:var(--{c});box-shadow:0 0 0 3px color-mix(in srgb,var(--{c}) 18%,transparent)"></span></span>'
    box = lambda ic: f'<span style="width:28px;height:28px;border-radius:8px;background:var(--fill);color:var(--text-2);display:flex;align-items:center;justify-content:center;flex:none">{I(ic,14)}</span>'

    def lr(lead, t, s, tm="", sc=""):
        return f'<div class="lr" style="min-height:50px;padding:8px 10px">{lead}<div class="col grow" style="min-width:0;gap:1px"><span class="lt ell" style="font-size:14.5px">{t}</span><span class="ls ell"{sc}>{s}</span></div><span class="tm">{tm}</span></div>'
    o = ' style="color:var(--ink-orange);font-weight:600"'
    badge = '<span class="row g6" style="flex:none"><span style="min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--btn-pri-bg);color:#fff;font-size:11.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center">3</span>' + I("chevr", 14) + '</span>'
    inner = f'''{nav("主对话", "话题和任务", f'<span class="nb2 glass">{I("plus",18)}</span>')}
<div class="pad" style="height:740px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 92%,transparent);mask-image:linear-gradient(180deg,#000 92%,transparent)">
  <div class="row g8" style="height:40px;padding:0 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair);color:var(--text-3)">{I("search",15)}<span class="f14">搜索话题和任务</span></div>
  <div class="grp glass" style="margin-top:10px">
    {lr(box("bell"), "动态", "3 条未读 · 10 分钟前检查", badge)}
  </div>
  <div class="gh" style="padding-top:10px">任务<span>3</span></div>
  <div class="grp glass">
    {lr(dot("orange"), "R-112 审批单加导出", "在问你 · 停在第 3 / 6 步", "14:26", o)}
    {lr(dot("orange"), "修 TK-20833", "可能卡住 · 12 分钟没动静", "14:20", o)}
    {lr(dot("teal"), "复测 TK-20855", "浏览器复测中 · 4 分钟", "14:31")}
  </div>
  <div class="gh" style="padding-top:10px">话题<span>2</span></div>
  <div class="grp glass">
    {lr(box("msg"), "点击分组后界面卡住", "TK-20871 · 工作项话题", "14:22")}
    {lr(box("msg"), "下周发布节奏", "3 条", "昨天")}
  </div>
  <div class="gh" style="padding-top:10px">定时</div>
  <div class="grp glass">
    {lr(box("clock"), "每天 09:00 早报", "工作日 · 下次明天 09:00")}
  </div>
  <div class="grp glass" style="margin-top:10px">
    {lr(box("book"), "记忆与规则", "记住的要求 3 · 待你确认 1", f'{I("chevr",14)}', o)}
  </div>
</div>'''
    return phone(inner)


def m_ai_task():
    inner = f'''{nav("话题和任务", "任务")}
<div class="pad" style="padding-top:2px">
  <div class="row g8"><span class="grow ell" style="font-size:18px;font-weight:700">R-112 审批单加导出</span><span class="tg tg-o">在问你</span></div>
  <div class="f12 t3" style="margin-top:4px"><span class="t2" style="font-weight:600">负责人 林某</span> · AI 同事代办 · 已跑 18 分钟</div>
  <div class="row g8" style="margin-top:10px;font-size:12px;color:var(--text-2)"><span class="sp2">{_OK}看需求</span><span class="sp2">{_OK}定改法</span><span class="sp2" style="color:var(--ink-orange);font-weight:600">{_ASK}改代码</span><span class="sp2 t3">{_TODO}测</span><span class="sp2 t3">{_TODO}交付</span></div>
  <div class="row g8" style="margin-top:10px"><span class="chip glass">{I("eye",13)}看画面</span><span class="chip" style="background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red)">停止</span></div>
</div>
{_feed(214, 104, f"""
  {_ailine("AI 同事 · 14:11")}
  <div style="font-size:14.5px;line-height:1.6">服务端加一个导出接口，列表页加按钮，沿用现有的查看权限。</div>
  <div class="flat2" style="padding:6px 12px;font-size:13px"><div class="row g8" style="height:30px">{I("file",14,st="color:var(--text-3)")}<b style="font-weight:600">看了 9 个文件</b><span class="grow"></span>{I("chevr",13,st="color:var(--text-3)")}</div><div class="row g8" style="height:30px">{I("code",14,st="color:var(--text-3)")}<b style="font-weight:600">改了 4 个文件</b><span class="t3 f12">+98 −7</span><span class="grow"></span>{I("chevr",13,st="color:var(--text-3)")}</div></div>
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">导出的列跟列表显示的一致就行</span><span class="f11 t3">插话 · AI 已读</span></div>
  <div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--orange) 55%,transparent)">
    <div class="row g8"><b class="ok" style="width:20px;height:20px;background:var(--btn-warn-bg)">{I("help",12,2.4)}</b><span class="grow" style="font-size:15px;font-weight:700">导出要不要带附件？</span><span class="f11 t3">14:26</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.5">需求没提附件。带附件要打成压缩包，单子多时要等几分钟。</div>
    <div class="col g6" style="margin-top:10px"><span class="chip" style="height:40px;justify-content:center;background:var(--btn-pri-bg);color:#fff">只导出表格</span><span class="chip glass" style="height:40px;justify-content:center">表格加附件</span><span class="chip" style="height:40px;justify-content:center;background:var(--fill)">先问提需求的人</span></div>
  </div>""")}
{_aicmp("回答上面的问题，或补充要求…")}'''
    return phone(inner)


def m_ai_topic():
    inner = f'''{nav("话题和任务", "话题")}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:18px;font-weight:700">点击分组后界面卡住</div><div class="row g6 f12 t3" style="margin-top:4px">{I("msg",13)}工作项话题 · TK-20871 · 和主对话共用记忆</div></div>
{_feed(150, 104, f"""
  <div class="col" style="align-items:flex-end;gap:6px">
    <div style="max-width:84%;border-radius:14px;background:var(--fill);border:1px solid var(--hair);overflow:hidden"><div class="row g6 f12 t2" style="padding:6px 10px">{I("code",12)}引用 · group-list.tsx 42–46 行</div>
      <div class="cd" style="border:0;border-radius:0;border-top:1px solid var(--hair);padding:2px 0"><div class="l"><span class="n">42</span><span class="c">if (loading) return;</span></div><div class="l"><span class="n">43</span><span class="c">await waitForList(id);</span></div><div class="l"><span class="n">44</span><span class="c">if (loading) return;</span></div></div></div>
    <span class="ubub">这里为什么要判断两次？</span></div>
  {_ailine("AI 同事 · 第 2 版")}
  <div style="font-size:14.5px;line-height:1.6">第 42 行挡住重复点击；第 44 行挡住等列表时又切了分组，不然旧列表会把新分组覆盖掉。</div>
  <div class="row g12 f12 t3" style="padding-left:2px"><span class="row g4">{I("chevr",12,st="transform:rotate(180deg)")}2 / 2{I("chevr",12)}</span><span class="row g4">{I("refresh",12)}重答</span><span class="row g4">{I("branch",12)}从这里分叉</span></div>
  <div class="row" style="justify-content:flex-end"><span class="ubub">撤回那里会不会也有同样的问题？</span></div>
  {_ailine("AI 同事")}
  <div style="font-size:14.5px;line-height:1.6;color:var(--text-3)">撤回走的是另一条路：先改本地状态再发请求，所以…</div>
  <div class="row g6 f12" style="color:var(--ink-orange);font-weight:600">{I("loader",12,2.4)}回答中断，正在重试</div>
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub" style="opacity:.7">顺便看下考勤那边</span><span class="f11 t3">排队中 · AI 读到前可以 <span class="lnk" style="font-weight:600">撤回</span></span></div>""")}
{_aicmp("插话，AI 会在下一步读到…", stop=True)}'''
    return phone(inner)


def _mcard(icon, bg, title, meta, body, foot, ring="var(--blue)"):
    """手机端确认卡：和 PC 同一套内容，只是竖排；按钮 40 高。"""
    return f'''<div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,{ring} 45%,transparent)">
    <div class="row g8"><span style="width:22px;height:22px;border-radius:7px;background:{bg};color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I(icon,12)}</span><span class="grow ell" style="font-size:15px;font-weight:700">{title}</span><span class="f11 t3">{meta}</span></div>
    {body}{foot}</div>'''


def _mtaint(src):
    return f'''<div style="margin-top:9px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--orange) 11%,transparent)"><div class="row g6 f12" style="color:var(--ink-orange);font-weight:700">{I("alert",12,2.4)}这一轮读过外部内容，必须你来点</div><div class="f12 t2" style="margin-top:3px;line-height:1.5">读过：{src}</div></div>'''


def _mkv(k, v):
    return f'<div class="row g8 f13" style="margin-top:6px;align-items:flex-start;line-height:1.5"><span class="t3" style="width:30px;flex:none">{k}</span><span class="grow">{v}</span></div>'


def _mbtns(*bs):
    return '<div class="row g8" style="margin-top:12px">' + "".join(f'<span class="chip" style="flex:1;height:40px;justify-content:center;{st}">{t}</span>' for t, st in bs) + '</div>'


_SEC = "background:var(--fill)"
_PRI = "background:var(--btn-pri-bg);color:#fff"
_TOPIC = f'''{nav("话题和任务", "话题")}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:18px;font-weight:700">审批单撤回后状态错乱</div><div class="row g6 f12 t3" style="margin-top:4px">{I("msg",13)}工作项话题 · TK-20790 · 等你确认 2 张卡</div></div>'''


def _mdone(icon, c, state, what, note):
    return f'<div class="row g8" style="padding:9px 12px;border-radius:12px;background:var(--fill)"><span class="row g4 f12" style="color:{c};font-weight:700;flex:none">{I(icon,12,2.4)}{state}</span><span class="f13 ell grow" style="font-weight:600">{what}</span><span class="f11 t3" style="flex:none">{note}</span></div>'


def m_card_taint():
    card = _mcard("msg", "var(--btn-pri-bg)", "在 Jira 给 TK-20790 发评论", "24 小时内有效",
                  _mtaint("TK-20790 原单正文（提单人 赵某，外部）· 提单人 14:02 的附言")
                  + _mkv("发到", "TK-20790 评论区 · 提单人和关注人能看到")
                  + _mkv("用谁", "你的个人 Jira 账号 · 只有你能批")
                  + _mkv("内容", "已在测试环境复现：先撤回再重新提交，状态停在「已撤回」。")
                  + f'<div class="row g6 f12 t3" style="margin-top:8px">{I("history",12)}卡出来以后 Bot 交付了第 2 轮</div>',
                  _mbtns(("取消", _SEC), ("确认发送", _PRI)), ring="var(--orange)")
    inner = _TOPIC + _feed(150, 104, f'''
  {_mdone("check", "var(--ink-green)", "已确认", "打回 TK-20790 第 1 轮", "14:18 · 已执行")}
  {_ailine("AI 同事 · 两个动作要你确认")}
  {card}''') + _aicmp("跟 AI 同事说…")
    return phone(inner)


def m_card_desk():
    c1 = _mcard("settings", "linear-gradient(160deg,#8E9AAF,#5B6478)", "把「撤回」加进团队检查规则", "14:40",
                '<div class="f13 t2" style="margin-top:8px;line-height:1.55">以后每张审批单的修复都要跑撤回再提交的检查。</div>'
                + f'<div class="row g6 f12" style="margin-top:9px;padding:8px 10px;border-radius:10px;background:var(--fill);color:var(--text-2)">{I("monitor",13)}改团队规则要在电脑上批，手机上只能看</div>',
                _mbtns(("取消", _SEC), ("在电脑上提醒我", "background:var(--fill);color:var(--ink-blue)")), ring="var(--stroke)")
    c2 = _mcard("terminal", "var(--btn-danger-bg)", "清空测试库里的审批单数据", "30 分钟内有效",
                '<div class="mono f12" style="margin-top:9px;padding:7px 10px;border-radius:9px;background:var(--fill)">pnpm db:reset approval --env test</div>'
                + f'<div class="row g6 f12" style="margin-top:8px;color:var(--ink-red);font-weight:600">{I("lock",12,2.4)}删了不能恢复，要验证本人</div>',
                _mbtns(("取消", _SEC), (f'{I("user",14)}用面容 ID 确认', "background:var(--btn-danger-bg);color:#fff")), ring="var(--red)")
    inner = _TOPIC + _feed(150, 104, f'''
  {_ailine("AI 同事 · 两个动作要你确认")}
  {c1}
  {c2}''') + _aicmp("跟 AI 同事说…")
    return phone(inner)


def m_card_void():
    bg = _TOPIC + _feed(150, 104, f'''
  {_ailine("AI 同事 · 14:24")}
  <div style="font-size:14.5px;line-height:1.6">评论写好了，发之前请你看一眼。</div>
  {_mcard("msg", "var(--btn-pri-bg)", "在 Jira 给 TK-20790 发评论", "已作废",
          '<div class="f13 t3" style="margin-top:8px;line-height:1.55">已在测试环境复现：撤回后刷新，状态停在「已撤回」。</div>',
          "", ring="var(--stroke)")}''')
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="col" style="align-items:center;text-align:center;padding:10px 6px 4px">
    <span style="width:52px;height:52px;border-radius:16px;background:var(--fill);color:var(--text-2);display:flex;align-items:center;justify-content:center">{I("x",24,2.4)}</span>
    <div class="ttl" style="margin-top:12px">这张卡已作废</div>
    <div class="f14 t2" style="margin-top:6px;line-height:1.6">你 14:26 在电脑上发了新消息：「先别发，把原单的复现步骤再核对一遍」。这个动作没做。</div>
    <div class="f12 t3" style="margin-top:8px;line-height:1.55">AI 同事核对完会重新出一张卡</div>
  </div>
  <button class="bigbtn" style="margin-top:16px;background:var(--fill);color:var(--text)">知道了</button>
</div>'''
    return phone(bg, sheet)

# ============ 板：AI 同事 · 电脑与看画面（AC5-4） ============
def _mhome(pill, card, sheet=""):
    """AI 同事主对话首屏，只留胶囊、一句话和任务卡；pill：第三个胶囊（电脑状态）。"""
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
  <div class="row g8" style="margin-top:10px"><span class="chip glass" style="color:var(--ink-blue)"><span class="dt" style="background:var(--blue)"></span>等你决定 3</span><span class="chip glass" style="color:var(--ink-teal)"><span class="dt" style="background:var(--teal)"></span>进行中 1</span>{pill}</div>
</div>
{_feed(156, 104, f"""
  <div class="row" style="justify-content:flex-end"><span class="ubub">TK-20855 用普通员工再测一次</span></div>
  {card}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner, sheet)


def _mtask(steps, foot):
    return f'''<div class="dcard" style="margin:0;padding:12px 14px">
    <div class="row g6"><span class="sc sc-j">Jira</span><span class="grow ell" style="font-size:14.5px;font-weight:700">复测 TK-20855 · 独立电脑</span><span class="tg tg-t">进行中</span></div>
    <div class="row g8" style="margin-top:9px;font-size:12px;color:var(--text-2)">{steps}</div>
    <div class="f12 t3" style="margin-top:9px"><span class="t2" style="font-weight:600">负责人 林某</span> · AI 同事代办</div>
    {foot}</div>'''


def _pcrow(icon_bg, title, sub, right=""):
    return f'<div class="ir" style="min-height:58px"><span class="ii" style="background:linear-gradient(160deg,{icon_bg})">{I("monitor",15)}</span><div class="col grow" style="gap:2px;min-width:0"><span style="font-weight:600">{title}</span><span class="f12 t3 ell">{sub}</span></div>{right}</div>'


def _pckv(k, v):
    """电脑浮层里的一行说明：和上面标题文字、分隔线同一起点。"""
    return f'<div class="ir" style="padding-left:51px;min-height:44px"><span class="t2">{k}</span><em>{v}</em></div>'


def m_pc_sheet():
    card = _mtask(f'<span class="sp2">{_OK}开电脑</span><span class="sp2">{_OK}登录</span><span class="sp2" style="color:var(--ink-teal);font-weight:600">{_RUN}复测</span><span class="sp2 t3">{_TODO}判定</span>', "")
    pill = f'<span class="chip glass" style="color:var(--text-2);box-shadow:0 0 0 2px color-mix(in srgb,var(--blue) 45%,transparent)">{I("monitor",13)}电脑休眠中</span>'
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="ttl" style="padding:6px 4px 10px">电脑</div>
  <div class="gh">我的电脑</div>
  <div class="grp glass">
    {_pcrow("#8E9AAF,#5B6478", "休眠中", "要开浏览器、跑命令时自动唤醒")}
    {_pckv("上次用", "昨天 18:20 · 打开测试环境")}
    {_pckv("登录状态", "保留 Tita、Jira")}
  </div>
  <div class="gh" style="margin-top:14px">任务用的电脑</div>
  <div class="grp glass">
    {_pcrow("#5AC8FA,#1F8FE0", "复测 TK-20855", "开着 · AI 在操作 · 6 分钟", f'<span class="chip" style="background:var(--fill)">{I("eye",13)}看画面</span>')}
  </div>
  <div class="f12 t3" style="text-align:center;margin-top:12px;line-height:1.55">手机上可以看画面；要接手操作，请到电脑上</div>
</div>'''
    return _mhome(pill, card, sheet)


def m_pc_view():
    site_row = lambda n, o, p: f'<div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-top:1px solid #EEF0F3"><span style="width:18px;height:18px;border-radius:50%;background:#E8EEF9;color:#3B5BA9;font-size:9px;display:flex;align-items:center;justify-content:center;flex:none">{o}</span><span style="flex:1;font-size:10px;color:#1F2329;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{n}</span><span style="width:60px;height:4px;border-radius:2px;background:#EEF0F3;overflow:hidden;flex:none"><i style="display:block;height:100%;width:{p}%;background:#3B82F6"></i></span><span style="width:26px;text-align:right;font-size:10px;color:#1F2329">{p}%</span></div>'
    site = f'''<div style="position:relative;background:#F5F6F8;font-family:-apple-system,'PingFang SC',sans-serif;height:100%">
    <div style="display:flex;align-items:center;gap:6px;height:30px;padding:0 10px;background:#fff;border-bottom:1px solid #EEF0F3"><span style="width:14px;height:14px;border-radius:4px;background:#3B82F6"></span><span style="font-size:11px;font-weight:600;color:#1F2329">审批 · 测试环境</span></div>
    <div style="padding:10px">
      <div style="display:flex;align-items:center"><span style="font-size:13px;font-weight:600;color:#1F2329;flex:1">目标进度</span><span style="display:inline-flex;padding:2px;border-radius:6px;background:#E9EBEF"><span style="padding:2px 7px;font-size:9.5px;color:#646A73">第一周期</span><span style="padding:2px 7px;font-size:9.5px;color:#1F2329;background:#fff;border-radius:4px">第二周期</span></span></div>
      <div style="margin-top:8px;border-radius:8px;background:#fff;border:1px solid #EEF0F3;overflow:hidden">
        <div style="padding:6px 10px;font-size:9.5px;color:#8F959E">目标</div>
        {site_row("第二周期 · 审批平均时长降到 1 天", "周", 40)}{site_row("第二周期 · 撤回后重新提交不丢附件", "林", 85)}{site_row("第二周期 · 审批单导出带附件", "张", 10)}{site_row("第二周期 · 移动端审批占比到 60%", "王", 25)}
      </div>
    </div>
    <span style="position:absolute;right:18px;top:44px;width:22px;height:22px;border-radius:50%;border:2px solid var(--teal);background:color-mix(in srgb,var(--teal) 22%,transparent)"></span></div>'''
    inner = f'''{nav("主对话", "看画面", "")}
<div class="pad" style="padding-top:2px">
  <div class="row g8"><span class="grow ell" style="font-size:18px;font-weight:700">复测 TK-20855</span><span class="tg tg-t">AI 在操作</span></div>
  <div class="f12 t3" style="margin-top:4px">这个任务的电脑 · 独立的电脑，不是你的电脑</div>
  <div style="margin-top:12px;border-radius:16px;overflow:hidden;border:1px solid var(--stroke);background:var(--glass-2)">
    <div class="row g6" style="height:30px;padding:0 10px;border-bottom:1px solid var(--hair)">{I("globe",12,st="color:var(--text-3)")}<span class="f11 t3 ell mono">test.demo-web.local/okr/progress?cycle=2</span></div>
    <div style="height:236px">{site}</div>
  </div>
  <div class="row g6 f12 t3" style="margin-top:8px"><span class="dt" style="background:var(--green)"></span>实时画面<span class="grow"></span>{I("expand",12)}横过来看</div>
  <div class="gh" style="margin-top:14px">AI 正在</div>
  <div class="grp glass">
    <div class="ir" style="min-height:50px">{_RUN}<div class="col grow" style="gap:2px"><span class="f14" style="font-weight:600">等进度条刷新</span><span class="f12 t3">第二个目标还是 85%，再等 10 秒</span></div><span class="f12 t3">第 3 / 4 步</span></div>
  </div>
  <div class="row g8" style="margin-top:12px;padding:10px 12px;border-radius:12px;background:var(--fill);font-size:13px;color:var(--text-2)">{I("monitor",14)}<span class="grow">要自己动手，请到电脑上接手</span><span style="color:var(--ink-blue);font-weight:600">在电脑上提醒我</span></div>
</div>'''
    return phone(inner)


def m_pc_queue():
    card = _mtask(f'<span class="sp2" style="color:var(--text-2);font-weight:600">{_TODO}等电脑 · 排第 1</span><span class="sp2 t3">{_TODO}登录</span><span class="sp2 t3">{_TODO}复测</span>',
                  f'<div class="row g6 f12 t2" style="margin-top:9px;padding:8px 10px;border-radius:10px;background:var(--fill)">{I("clock",13)}<span class="grow">同时开着的电脑满了，空出来自动开始</span></div>')
    pill = f'<span class="chip glass" style="color:var(--text-2)"><span class="dt" style="background:var(--text-3)"></span>电脑排队中 · 第 1</span>'
    return _mhome(pill, card)


# ============ 板：AI 同事 · 任务页（AC6-7，对应 PC 任务详情、任务已停止） ============
_STOPX = f'<b class="ok" style="background:var(--btn-danger-bg)">{I("x",10,3)}</b>'


def _taskhead(title, tag, sub, steps, btns, info=True):
    """任务页头：标题 + 状态标签、负责人一行、步骤、按钮；info：下面一条「来源 · 改动 · 验收检查」点开看任务信息。"""
    strip = (f'<div class="row g8 f12 t2" style="margin-top:10px;height:36px;padding:0 12px;border-radius:12px;background:var(--fill)">{I("list",13)}<span class="ell grow">R-112 · 改了 3 个文件 · 验收检查 3 项</span><span class="t3 row g4">任务信息{I("chevr",12)}</span></div>' if info else "")
    return f'''{nav("话题和任务", "任务")}
<div class="pad" style="padding-top:2px">
  <div class="row g8"><span class="grow ell" style="font-size:18px;font-weight:700">{title}</span>{tag}</div>
  <div class="f12 t3" style="margin-top:4px"><span class="t2" style="font-weight:600">负责人 林某</span> · AI 同事代办 · {sub}</div>
  <div class="row g8" style="margin-top:10px;font-size:12px;color:var(--text-2)">{steps}</div>
  <div class="row g8" style="margin-top:10px">{btns}</div>
  {strip}
</div>'''


_BRIEF = '<div class="flat2" style="padding:10px 12px"><div class="row g8"><b style="font-size:13px">任务单</b><span class="grow"></span><span class="f11 t3">按需求 R-112 · 14:08</span></div><div class="f13 t2" style="margin-top:4px;line-height:1.5">审批单列表加「导出全部」，按当前筛选导出成表格。在审批中心前端和服务端改。</div></div>'


def _did(*rows):
    return '<div class="flat2" style="padding:4px 12px;font-size:13px">' + "".join(
        f'<div class="row g8" style="height:32px">{I(ic,14,st="color:var(--text-3)")}<b style="font-weight:600">{t}</b><span class="t3 f12 ell grow">{s}</span>{I("chevr",13,st="color:var(--text-3)")}</div>' for ic, t, s in rows) + '</div>'


_EYE = f'<span class="chip glass">{I("eye",13)}看画面</span>'
_STOPC = '<span class="chip" style="background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red)">停止</span>'


def _task_run(info_on=False):
    head = _taskhead("R-112 审批单加导出", '<span class="tg tg-t">进行中</span>', "最后活动 14:20 · 已跑 12 分钟",
                     f'<span class="sp2">{_OK}看需求</span><span class="sp2">{_OK}定改法</span><span class="sp2" style="color:var(--ink-teal);font-weight:600">{_RUN}改代码</span><span class="sp2 t3">{_TODO}测</span><span class="sp2 t3">{_TODO}交付</span>',
                     _EYE + _STOPC)
    if info_on:
        head = head.replace('border-radius:12px;background:var(--fill)">', 'border-radius:12px;background:var(--fill);box-shadow:0 0 0 2px color-mix(in srgb,var(--blue) 45%,transparent)">', 1)
    return head + _feed(262, 104, f"""
  {_BRIEF}
  {_ailine("AI 同事 · 14:11")}
  <div style="font-size:14.5px;line-height:1.6">服务端加一个导出接口，列表页加按钮，沿用现有的查看权限。</div>
  {_did(("file", "看了 9 个文件", "列表、导出、权限"), ("code", "改了 3 个文件", "+86 −4 · 还没提交"))}
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">导出的列跟列表显示的一致就行</span><span class="f11 t3">插话 · AI 已读，从下一步开始照做</span></div>
  {_ailine("AI 同事 · 正在做")}
  <div class="row g6 f13 t2">{I("loader",13,2.4,st="color:var(--ink-teal)")}正在跑类型检查 · 40 秒</div>""") + _aicmp("插话，AI 会在下一步读到…")


def m_task_run():
    return phone(_task_run())


def m_task_info():
    def chk(t):
        return f'<div class="ir" style="min-height:42px">{_TODO}<span class="f14">{t}</span></div>'
    sheet = f'''<div class="scrim"></div><div class="sheet" style="max-height:640px">
  <div class="grab"></div>
  <div class="ttl" style="padding:2px 4px 2px">任务信息</div>
  <div class="gh">来源<em>看需求 ›</em></div>
  <div class="grp glass"><div class="ir" style="min-height:56px"><span class="ii" style="background:var(--btn-pri-bg)">{I("list",15)}</span><div class="col grow" style="gap:2px;min-width:0"><span style="font-weight:600">R-112 审批单加导出</span><span class="f12 t3 ell">需求 · 陈晨 提 · 审批中心</span></div></div></div>
  <div class="gh">代码改动<em>看改动 ›</em></div>
  <div class="grp glass">
    <div class="ir" style="min-height:44px"><span class="ii" style="background:var(--fill);color:var(--text-2)">{I("code",14)}</span><span class="grow">审批中心 · 前端</span><em>2 个文件 · +41 −4</em></div>
    <div class="ir" style="min-height:44px"><span class="ii" style="background:var(--fill);color:var(--text-2)">{I("code",14)}</span><span class="grow">审批中心 · 服务端</span><em>1 个文件 · +45 −0</em></div>
  </div>
  <div class="gh">验收检查<em style="color:var(--text-3)">还没开始</em></div>
  <div class="grp glass">{chk("能导出当前筛选出的全部审批单")}{chk("导出的列和列表显示的一致")}{chk("没权限看的单不会出现在表格里")}</div>
  <div class="f12 t3" style="padding:6px 6px 0">由系统来跑，不由 AI 自己说通过。</div>
  <div class="gh">这个任务的电脑</div>
  <div class="grp glass"><div class="ir" style="min-height:56px"><span class="ii" style="background:linear-gradient(160deg,#5AC8FA,#1F8FE0)">{I("monitor",15)}</span><div class="col grow" style="gap:2px"><span style="font-weight:600">开着 · AI 在用</span><span class="f12 t3">任务结束前改动都在</span></div><span class="chip" style="background:var(--fill)">{I("eye",13)}看画面</span></div></div>
</div>'''
    return phone(_task_run(True), sheet)


def m_task_stopask():
    def li(ic, c, t):
        return f'<div class="row g10" style="padding:8px 4px;align-items:flex-start"><span style="display:flex;color:{c};margin-top:1px">{I(ic,16,2.2)}</span><span class="f14 t2" style="line-height:1.5">{t}</span></div>'
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="col" style="align-items:center;text-align:center;padding:6px 6px 4px">
    <span style="width:52px;height:52px;border-radius:16px;background:color-mix(in srgb,var(--red) 13%,transparent);display:flex;align-items:center;justify-content:center"><span style="width:16px;height:16px;border-radius:4px;background:var(--btn-danger-bg)"></span></span>
    <div class="ttl" style="margin-top:12px">停止这个任务？</div>
    <div class="f13 t3" style="margin-top:4px">AI 正在跑类型检查，会马上停下</div>
  </div>
  <div class="grp glass" style="margin-top:12px;padding:4px 10px">
    {li("check", "var(--ink-green)", "已经做了的不撤销，改动留在这个任务的电脑上")}
    {li("alert", "var(--ink-orange)", "正在跑的命令会被打断，停之前做到哪会列出来")}
    {li("history", "var(--text-3)", "停了以后可以「接着做」，也可以换个做法")}
  </div>
  <button class="bigbtn" style="margin-top:14px;background:var(--btn-danger-bg);color:#fff">停止任务</button>
  <button class="bigbtn" style="margin-top:8px;background:var(--fill);color:var(--text)">继续跑</button>
</div>'''
    return phone(_task_run(), sheet)


def m_task_stopped():
    grp = lambda title, c, bg, rows: f'<div style="padding:8px 12px;border-radius:12px;background:{bg}"><div class="f12" style="color:{c};font-weight:700">{title}</div>' + "".join(f'<div class="row g8 f13" style="margin-top:5px;line-height:1.45">{I(ic,13,st="color:var(--text-3);flex:none")}<span class="grow">{t}</span><span class="f12 t3">{s}</span></div>' for ic, t, s in rows) + '</div>'
    inner = _taskhead("R-112 审批单加导出", '<span class="tg tg-r">已停止</span>', "你在 14:29 停的 · 跑了 21 分钟",
                      f'<span class="sp2">{_OK}看需求</span><span class="sp2">{_OK}定改法</span><span class="sp2" style="color:var(--ink-red);font-weight:600">{_STOPX}停在改代码</span><span class="sp2 t3">{_TODO}测</span><span class="sp2 t3">{_TODO}交付</span>',
                      _EYE + f'<span class="chip" style="background:var(--btn-pri-bg);color:#fff">{I("play",12)}接着做</span>', info=False) + _feed(236, 104, f"""
  {_did(("file", "看了 9 个文件", ""), ("code", "改了 4 个文件", "+98 −7 · 还没提交"))}
  <div class="dcard" style="margin:0;padding:10px 14px;opacity:.6"><div class="row g8"><span class="grow" style="font-size:14px;font-weight:600;text-decoration:line-through">导出要不要带附件？</span><span class="tg tg-n">已作废</span></div><div class="f12 t3" style="margin-top:4px;line-height:1.5">你停止了任务，这个问题不用再回答。接着做时需要的话，AI 会重新问。</div></div>
  <div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 1.5px color-mix(in srgb,var(--red) 40%,transparent)">
    <div class="row g8"><span style="width:20px;height:20px;border-radius:6px;background:var(--btn-danger-bg);display:flex;align-items:center;justify-content:center;flex:none"><span style="width:8px;height:8px;border-radius:2px;background:#fff"></span></span><span class="grow" style="font-size:15px;font-weight:700">停之前做到哪了</span><span class="f11 t3">14:29</span></div>
    <div class="col g6" style="margin-top:10px">
      {grp("已完成", "var(--ink-green)", "var(--fill)", [("code", "改了 4 个文件", "还没提交"), ("terminal", "类型检查", "通过")])}
      {grp("没做", "var(--text-2)", "var(--fill)", [("terminal", "构建", "排在后面"), ("shield", "自己测、系统检查", "")])}
      {grp("不确定", "var(--ink-orange)", "color-mix(in srgb,var(--orange) 11%,transparent)", [("terminal", "装依赖", "停时正在跑")])}
    </div>
    <div class="f12 t3" style="margin-top:8px;line-height:1.5">装依赖可能只装了一部分，接着做时先检查一遍。已经做了的不会撤销。</div>
  </div>""") + _aicmp("说一句就接着做，或者换个做法…")
    return phone(inner)


# ============ 板：AI 同事 · 改代码结果卡（AC6-6 手机版） ============
def _mev(n):
    return f'<span class="f11" style="flex:none;padding:1px 6px;border-radius:6px;background:var(--fill);border:1px solid var(--hair);color:var(--text-2);font-weight:600">证据 {n}</span>'


def _munver(t):
    return f'<span class="row g4 f11" style="flex:none;padding:1px 6px;border-radius:6px;color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 13%,transparent);font-weight:700">{I("alert",10,2.6)}未核实 · {t}</span>'


_VD = {"pass": ("g", "check", "通过"), "human": ("o", "help", "需人判断"), "fail": ("r", "x", "不通过")}


def _mverdict(k):
    c, ic, t = _VD[k]
    return f'<span class="tg tg-{c} row g4">{I(ic,11,2.8)}系统判定 · {t}</span>'


def _mchk(state, name, res, n, hl=False):
    g = {"ok": _OK, "warn": '<b class="ok" style="background:var(--btn-warn-bg)">!</b>', "bad": f'<b class="ok" style="background:var(--btn-danger-bg)">{I("x",9,3)}</b>'}[state]
    rs = {"warn": "color:var(--ink-orange);font-weight:600", "bad": "color:var(--ink-red);font-weight:600"}.get(state, "color:var(--text-3)")
    ring = ";margin:0 -8px;padding:0 8px;border-radius:10px;background:color-mix(in srgb,var(--blue) 10%,transparent)" if hl else ""
    return f'<div class="row g8" style="height:34px{ring}">{g}<span class="f13" style="font-weight:600;flex:none">{name}</span><span class="f12 ell grow" style="{rs}">{res}</span>{_mev(n)}</div>'


def _msys(t):
    return f'<div class="row g8"><span style="width:22px;height:22px;border-radius:7px;background:linear-gradient(160deg,#8E9AAF,#5B6478);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("shield",12)}</span><span class="f12 t3">{t}</span></div>'


_RHEAD = _taskhead("TK-20871 第 2 轮", '<span class="tg tg-o">等你判断</span>', "这一轮做完了 · 31 分钟",
                   f'<span class="sp2">{_OK}看问题</span><span class="sp2">{_OK}定改法</span><span class="sp2">{_OK}改代码</span><span class="sp2">{_OK}测</span><span class="sp2" style="color:var(--ink-orange);font-weight:600">{_ASK}交给你判断</span>',
                   _EYE, info=False)

_RDOCK = f'''<div class="dock2 glass">
  <div class="row g6 f12" style="padding:0 4px;color:var(--ink-orange);font-weight:600">{I("lock",12,2.4)}L2 · 改了受保护的文件，要在电脑上逐个文件审</div>
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn" style="flex:1.3;height:44px;justify-content:center;border-radius:14px;background:var(--fill);color:var(--ink-blue)">{I("monitor",15)}在电脑上提醒我</button></div>
</div>'''


def _rtop(hl=False):
    """结果卡上半：判定、L 等级、受保护提示、检查和证据。"""
    return f'''<div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--orange) 50%,transparent)">
    <div class="row g8"><span style="width:22px;height:22px;border-radius:7px;background:linear-gradient(160deg,#8E9AAF,#5B6478);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("shield",12)}</span><span class="grow" style="font-size:15px;font-weight:700">第 2 轮的结果</span><span class="f11 t3">14:52</span></div>
    <div class="row g6" style="margin-top:8px">{_mverdict("human")}<span class="tg tg-r">L2</span><span class="grow"></span><span class="f11 t3 mono">a3f9c21</span></div>
    <div style="margin-top:9px;padding:8px 10px;border-radius:10px;background:color-mix(in srgb,var(--orange) 11%,transparent)"><div class="row g6 f12" style="color:var(--ink-orange);font-weight:700">{I("lock",12,2.4)}改了受保护的文件</div><div class="f12 t2" style="margin-top:3px;line-height:1.5">group-list.test.tsx 是原有测试，被改过，系统没法替你判通过</div></div>
    <div class="f12 t3" style="margin-top:10px;font-weight:600">检查 · 7 项 · 在新开的验证环境里跑</div>
    {_mchk("ok", "复现检查 · 改之前", "失败，原因对得上", 1)}
    {_mchk("ok", "复现检查 · 改之后", "通过", 2)}
    {_mchk("ok", "撤掉改动再跑", "又失败了", 3, hl)}
    {_mchk("warn", "原有测试", "1 项被这次改过", 4)}
    {_mchk("ok", "构建", "通过", 5)}
    {_mchk("ok", "代码规范", "通过", 6)}
    {_mchk("ok", "团队加的检查", "2 项通过", 7)}
  </div>'''


def _top_feed(top, bottom, body):
    """从上往下排的内容区（结果卡要先看到判定），底部羽化表示可以往下滑。"""
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 88%,transparent);mask-image:linear-gradient(180deg,#000 88%,transparent)">{body}</div>'


def m_result_top():
    return phone(_RHEAD + _top_feed(236, 150, f'{_msys("系统 · 结果由系统给出，不由 AI 自己说")}{_rtop()}'), _RDOCK)


def m_result_more():
    say = lambda t, *c, w=False: f'<div style="line-height:1.55;font-size:13.5px"><span style="{"text-decoration:underline dotted color-mix(in srgb,var(--orange) 70%,transparent);text-underline-offset:4px" if w else ""}">{t}</span> {" ".join(c)}</div>'
    fl = lambda n, d, p=False: f'<div class="row g8" style="height:30px">{I("lock" if p else "file",13,2.2 if p else None,st="color:var(--ink-orange)" if p else "color:var(--text-3)")}<span class="mono f12 ell grow" style="{"color:var(--ink-orange);font-weight:600" if p else ""}">{n}</span><span class="mono f12 t3">{d}</span></div>'
    body = f'''<div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--orange) 50%,transparent)">
    <div class="row g8 f12 t3" style="font-weight:600"><span class="grow">改了哪些文件 · 审批中心前端</span><span style="color:var(--ink-blue)">看改动 ›</span></div>
    {fl("group-list.tsx", "+18 −6")}{fl("use-group-list.ts", "+9 −2")}{fl("group-list.test.tsx", "+2 −2", True)}
    <div class="col g8" style="margin-top:10px;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--purple) 8%,transparent)">
      <div class="row g6 f13" style="color:var(--ink-purple);font-weight:700">{I("spark",12)}AI 的说明</div>
      <div class="f11 t3" style="margin-top:-4px">系统核对过每句话引用的证据，对不上的标「未核实」</div>
      {say("根因：切换分组时，上一个分组的列表晚回来，把新分组的盖掉了。", _mev(1))}
      {say("改法：请求带上分组编号，回来时不是当前分组就丢掉。", _mev(2), _mev(3))}
      {say("原有测试固定等 500 毫秒，偶尔失败，顺手改成等列表出现。", _munver("没有引用证据"), w=True)}
      {say("撤回、考勤的分组列表没有同样的问题。", _munver("证据不是这次提交的"), w=True)}
    </div>
    <div class="row g6 f12 t3" style="margin-top:10px;line-height:1.5;align-items:flex-start">{I("eye",12,st="flex:none;margin-top:2px")}二次审查提醒：测试换了等待方式，可能把偶发的卡顿藏起来 · 只提醒，不改判定</div>
  </div>
  <div class="flat2" style="padding:10px 12px"><div class="f12 t3" style="font-weight:600">接下来</div><div class="row g6 f13" style="margin-top:6px;flex-wrap:wrap"><b style="color:var(--ink-orange)">你来审核</b><span class="t3">›</span>合入<span class="t3">›</span>发测试<span class="t3">›</span>复测通过才算修好</div></div>'''
    inner = f'''{nav("话题和任务", "任务")}
<div class="pad" style="position:absolute;left:0;right:0;top:100px;bottom:150px;display:flex;flex-direction:column;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 26px,#000 92%,transparent);mask-image:linear-gradient(180deg,transparent 0,#000 26px,#000 92%,transparent)">
  <div style="height:4px"></div>{body}</div>'''
    return phone(inner, _RDOCK)


def m_result_ev():
    kv = lambda k, v: f'<div class="ir" style="min-height:44px;align-items:flex-start;padding-top:11px;padding-bottom:11px"><span class="t3" style="width:64px;flex:none;font-size:13.5px">{k}</span><span class="grow" style="font-size:13.5px;line-height:1.5">{v}</span></div>'
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8" style="padding:2px 4px 4px">{_mev(3)}<span class="ttl grow">撤掉改动再跑</span>{_OK}</div>
  <div class="f13 t2" style="padding:0 4px;line-height:1.55">把这次改的代码撤掉（测试文件不撤），复现检查应该重新失败。它失败了，说明是这次改动修好的。</div>
  <div class="grp glass" style="margin-top:12px">
    {kv("结果", '<b style="color:var(--ink-green)">又失败了 · 符合预期</b>')}
    {kv("撤掉了", "group-list.tsx、use-group-list.ts")}
    {kv("在哪跑", "新开的验证环境，没有任何账号，跑完就删")}
    {kv("哪次提交", '<span class="mono">a3f9c21</span> · 14:49 · 用时 48 秒')}
  </div>
  <div class="mono" style="margin-top:12px;padding:10px 12px;border-radius:12px;background:var(--fill);font-size:11.5px;line-height:1.7;color:var(--text-2)">✗ 切到第二个分组后列表应更新<br>&nbsp;&nbsp;期望：第二个分组的 12 人<br>&nbsp;&nbsp;实际：还是第一个分组的 8 人<br>1 失败 · 0 通过</div>
  <button class="bigbtn" style="margin-top:12px;background:var(--fill);color:var(--text)">{I("terminal",15)}看完整输出</button>
</div>'''
    return phone(_RHEAD + _top_feed(236, 150, f'{_msys("系统 · 结果由系统给出，不由 AI 自己说")}{_rtop(True)}'), _RDOCK + sheet)


def m_result_home():
    def card(src, title, k, lv, checks, why, foot, ring):
        return f'''<div class="dcard" style="margin:0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,{ring} 45%,transparent)">
    <div class="row g6"><span class="sc sc-{src[0].lower()}">{src}</span><span class="grow ell" style="font-size:14.5px;font-weight:700">{title}</span></div>
    <div class="row g6" style="margin-top:7px">{_mverdict(k)}<span class="tg tg-{"b" if lv == "L1" else "r"}">{lv}</span></div>
    <div class="row g10 f12" style="margin-top:8px;flex-wrap:wrap;row-gap:5px">{checks}</div>
    <div style="margin-top:8px;padding:7px 10px;border-radius:10px;background:color-mix(in srgb,var(--purple) 8%,transparent);line-height:1.7">{why}</div>
    {foot}</div>'''
    ck = lambda s, t: f'<span class="sp2" style="{"color:var(--ink-red);font-weight:600" if s == "bad" else "color:var(--text-2)"}">{_OK if s == "ok" else "<b class=ok style=background:var(--btn-danger-bg)>" + I("x",9,3) + "</b>"}{t}</span>'
    spark = f'<span style="color:var(--ink-purple);display:inline-flex;vertical-align:-1px;margin-right:4px">{I("spark",12)}</span>'
    c1 = card("Tita", "修 TK-20855 · 进度条切换周期不刷新", "pass", "L1",
              ck("ok", "复现检查：改前失败，改后通过") + ck("ok", "撤掉改动又失败") + ck("ok", "其余 3 项"),
              f'{spark}<span class="f13">切换周期后没重新取进度，改成切换时重新取。</span> {_mev(1)} {_mev(2)}',
              f'<div class="row g8" style="margin-top:10px"><span class="chip" style="flex:1;height:40px;justify-content:center;background:var(--fill)">看结果</span><span class="chip" style="flex:1.4;height:40px;justify-content:center;background:var(--btn-pri-bg);color:#fff">去审核</span></div>', "var(--green)")
    c2 = card("Jira", "修 TK-20833 · 导出按钮点了没反应", "fail", "L1",
              ck("ok", "改前失败") + ck("bad", "改后还是失败") + ck("bad", "原有测试 2 项没过"),
              f'{spark}<span class="f13" style="text-decoration:line-through;text-decoration-color:color-mix(in srgb,var(--red) 60%,transparent);color:var(--text-2)">改好了，检查都通过了。</span> <span class="f11" style="display:inline-flex;align-items:center;gap:3px;padding:1px 6px;border-radius:6px;color:var(--ink-red);background:color-mix(in srgb,var(--red) 12%,transparent);font-weight:700">{I("x",10,2.8)}和检查结果对不上</span>',
              f'<div class="row g6 f12" style="margin-top:9px;color:var(--ink-teal);font-weight:600">{I("loader",12,2.4)}照没过的检查自动再改 · 第 1 / 2 次</div><div class="row g8" style="margin-top:8px"><span class="chip" style="flex:1;height:40px;justify-content:center;background:var(--fill)">看没过的检查</span><span class="chip" style="flex:1;height:40px;justify-content:center;background:var(--fill)">停下交给我</span></div>', "var(--red)")
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
  <div class="row g8" style="margin-top:10px"><span class="chip glass" style="color:var(--ink-blue)"><span class="dt" style="background:var(--blue)"></span>等你决定 3</span><span class="chip glass" style="color:var(--ink-teal)"><span class="dt" style="background:var(--teal)"></span>进行中 1</span><span class="chip glass" style="color:var(--text-2)">{I("monitor",13)}电脑休眠中</span></div>
</div>
{_feed(156, 104, f"""
  {_msys("系统 · 13:58 · 修 TK-20855 做完了一轮")}
  {c1}
  {_msys("系统 · 15:07 · 修 TK-20833 做完了一轮")}
  {c2}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)



# ---------- AI 同事 · 定时（AC7a）：建定时的确认卡、定时详情 ----------
_RT_TOOLS = ("查单", "查轮次和审核", "查发布", "查收单情况")


def _rt_chips():
    return '<div class="row g6" style="flex-wrap:wrap;row-gap:6px">' + "".join(f'<span class="tg tg-n">{t}</span>' for t in _RT_TOOLS) + '</div>'


def _rt_kv(k, v):
    return f'<div class="row g8 f13" style="margin-top:7px;align-items:flex-start;line-height:1.5"><span class="t3" style="width:58px;flex:none">{k}</span><div class="grow">{v}</div></div>'


# 结果卡（AC7b，06 §16.19）：定时照 Skill 交的 JSON 界面，手机端的零件照 apps/mobile/lib/ui_spec/ui_card.dart
_TONE = {"blue": "var(--ink-blue)", "green": "var(--ink-green)", "orange": "var(--ink-orange)", "red": "var(--ink-red)"}


def muis(title, *blocks, note=""):
    nt = f'<span class="f12 t3" style="flex:none">{note}</span>' if note else ""
    body = "".join(f'<div style="margin-top:10px">{b}</div>' for b in blocks)
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div class="row g8">'
            f'<span style="width:26px;height:26px;border-radius:8px;background:var(--fill);color:var(--text-2);display:inline-flex;align-items:center;justify-content:center;flex:none">{I("clock",14)}</span>'
            f'<span class="grow ell" style="font-size:15px;font-weight:700">{title}</span>{nt}</div>{body}</div>')


def mu_stats(*items):
    cell = lambda x: (f'<div class="col grow" style="gap:2px;padding:9px 10px;border-radius:12px;background:var(--fill);min-width:0">'
                      f'<span style="font-size:20px;font-weight:700;color:{_TONE.get(x[2] if len(x) > 2 else "", "var(--text)")}">{x[0]}</span><span class="f12 t3 ell">{x[1]}</span></div>')
    return '<div class="row g8">' + "".join(cell(x) for x in items) + '</div>'


def mu_text(t, tone=""):
    return f'<div style="font-size:14px;line-height:1.55;color:{_TONE.get(tone, "var(--text-2)")}">{t}</div>'


def _mu_btn(t):
    return f'<span style="height:28px;padding:0 12px;border-radius:999px;background:var(--glass-2);border:1px solid var(--border-ctl);display:inline-flex;align-items:center;font-size:13px;font-weight:600;flex:none">{t}</span>'


def _mu_sub(t):
    return f'<span class="f12 t3 ell">{t}</span>' if t else ""


def mu_list(rows, title="", btn="", flat=False):
    head = f'<div class="f12 t3" style="font-weight:600;margin-bottom:6px">{title}</div>' if title else ""
    row = lambda i, r: (f'<div class="row g8" style="min-height:44px;padding:6px 0;{"border-top:1px solid var(--hair)" if i else ""}">'
                        f'<div class="col grow" style="min-width:0;gap:1px"><span class="ell" style="font-size:14px;color:{_TONE.get(r[2] if len(r) > 2 else "", "var(--text)")}">{r[0]}</span>'
                        f'{_mu_sub(r[1])}</div>{_mu_btn(btn) if btn else ""}</div>')
    box = "" if flat else "padding:2px 12px;border-radius:12px;background:var(--fill)"
    return f'{head}<div style="{box}">{"".join(row(i, r) for i, r in enumerate(rows))}</div>'


def mu_table(cols, rows, flat=False):
    cell = lambda v, head=False: f'<span class="grow ell" style="flex:1;{"font-size:12px;font-weight:600;color:var(--text-3)" if head else "font-size:14px"}">{v}</span>'
    head = '<div class="row" style="padding:6px 0">' + "".join(cell(c, True) for c in cols) + '</div>'
    body = "".join('<div class="row" style="padding:8px 0;border-top:1px solid var(--hair)">' + "".join(cell(v) for v in r) + '</div>' for r in rows)
    box = "" if flat else "padding:4px 12px;border-radius:12px;background:var(--fill)"
    return f'<div style="{box}">{head}{body}</div>'


def mu_steps(*steps):
    """手机上每步平分一行、名字写在圆点下面；圆点和任务卡的步骤条同一个样子：做完打勾、走到这一步、没过打叉、没到空着"""
    bg = {"done": "var(--btn-ok-bg)", "current": "var(--btn-run-bg)", "failed": "var(--btn-danger-bg)", "todo": "var(--fill)"}
    ink = {"done": "var(--ink-green)", "current": "var(--ink-teal)", "failed": "var(--ink-red)", "todo": "var(--text-3)"}
    glyph = {"done": I("check", 11, 2.8), "current": I("loader", 11, 2.8), "failed": I("x", 10, 2.8), "todo": ""}
    ring = lambda st: ";box-shadow:0 0 0 3px color-mix(in srgb,var(--teal) 22%,transparent)" if st == "current" else ""
    line = lambda on: f'<span style="flex:1;height:2px;background:{"var(--green)" if on else "var(--hair)"}"></span>'
    gap = '<span style="flex:1"></span>'
    out = []
    for i, (t, st) in enumerate(steps):
        left = gap if i == 0 else line(st != "todo")
        right = gap if i == len(steps) - 1 else line(steps[i + 1][1] != "todo")
        dot = (f'<span style="width:18px;height:18px;margin:0 4px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;color:#fff;background:{bg[st]}{ring(st)}">{glyph[st]}</span>')
        out.append(f'<div class="col" style="flex:1;min-width:0;align-items:stretch"><div class="row">{left}{dot}{right}</div>'
                   f'<span style="margin-top:5px;text-align:center;font-size:12px;font-weight:600;color:{ink[st]}">{t}</span></div>')
    return '<div class="row" style="align-items:flex-start">' + "".join(out) + '</div>'


def mu_link(t):
    return f'<span class="row" style="gap:3px;font-size:14px;font-weight:500;color:var(--ink-blue)">{t}{I("chevr",12)}</span>'


def mu_btn(t):
    return _mu_btn(t)


def mu_old():
    return '<div class="f12 t3">这一块要更新 App 才能看</div>'


def m_brief(new, review, fixed, *rest):
    return muis("早报", mu_stats((new, "新进的单"), (review, "等你审核", "blue"), (fixed, "昨晚修好", "green")), *rest, note="照 Skill「早报」出的")


def m_routine_card():
    card = _mcard("clock", "var(--btn-pri-bg)", "建定时：每天 09:00 早报", "24 小时内有效",
                  _rt_kv("什么时候", "工作日 09:00 · 第一次明天 09:00")
                  + _rt_kv("做什么", "汇总新进的单、等我审核的、昨晚修好的；卡住的单单独说")
                  + _rt_kv("能用工具", _rt_chips())
                  + _rt_kv("按谁权限", "你的 · 每次跑前重新核对")
                  + _rt_kv("结果放哪", "这里一份，主对话里也出卡")
                  + _rt_kv("照 Skill", "早报 · 第 1 版")
                  + f'<div class="row g6 f12 t3" style="margin-top:9px;padding:8px 10px;border-radius:10px;background:var(--fill);line-height:1.5">{I("lock",12)}建好以后只用这 4 样，要换得重新建</div>',
                  _mbtns(("取消", _SEC), ("建定时", _PRI)))
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
</div>
{_feed(112, 104, f"""
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">每天 9 点给我发早报</span><span class="f11 t3">14:01</span></div>
  {_ailine("AI 同事 · 14:02")}
  <div style="font-size:14.5px;line-height:1.6">早报只需要查东西，我只用下面 4 样工具，周末不发。</div>
  {card}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


def m_routine():
    sep = lambda t: f'<div class="row g8 f12 t3"><span style="flex:1;height:1px;background:var(--hair)"></span>{t}<span style="flex:1;height:1px;background:var(--hair)"></span></div>'
    inner = f'''{nav("话题和任务", "定时", "")}
<div class="pad" style="padding-top:2px">
  <div class="row g8"><span class="grow ell" style="font-size:18px;font-weight:700">每天 09:00 早报</span><span class="tg tg-g">开着</span></div>
  <div class="f12 t3" style="margin-top:4px">工作日 09:00 · 下次明天 09:00</div>
  <div class="f12 t3" style="margin-top:2px">卡照 Skill「早报」第 1 版出</div>
  <div class="row g8" style="margin-top:10px"><span class="chip glass">暂停</span><span class="chip" style="background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--ink-red)">删除</span><span class="grow"></span><span class="chip" style="background:var(--fill)">{I("lock",13)}能用 4 样工具</span></div>
</div>
{_feed(232, 120, f"""
  {sep("昨天 09:00")}
  {m_brief(5, 2, 1, mu_text("TK-20833 两轮没过检查，停在需要协助。"))}
  {sep("今天 09:00")}
  {m_brief(3, 1, 2, mu_list([("TK-20833 导出按钮点了没反应", "需要协助", "orange"), ("TK-20869 分组切换后列表空白", "在收单里等人认领")], title="要你看的"))}""")}
<div class="pad" style="position:absolute;left:0;right:0;bottom:40px"><div class="row g6 f12 t3" style="padding:10px 12px;border-radius:12px;background:var(--fill);line-height:1.5">{I("bell",13)}跑完通知你，免打扰时段不推；连续 5 次没看自动暂停。要改回主对话说</div></div>'''
    return phone(inner)


def m_uis_home():
    """主对话里的早报卡：数字格、一段话、列表（每条带按钮）、链接；点按钮发进主对话，按点的人走。"""
    c = m_brief(5, 2, 1,
                mu_text("TK-20833 两轮没过检查，停在需要协助。"),
                mu_list([("TK-20871 点击分组后卡住", "第 2 轮 · 等你审核"), ("TK-20855 进度条不刷新", "第 1 轮 · 等你审核")], title="等你审核", btn="打回"),
                mu_link("看今天进的单"))
    sep = lambda t: f'<div class="row g8 f11 t3"><span style="flex:1;height:1px;background:var(--hair)"></span>{t}<span style="flex:1;height:1px;background:var(--hair)"></span></div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
</div>
{_feed(112, 104, f"""
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">好的，今天先看 TK-20871</span><span class="f11 t3">昨天 18:20</span></div>
  {sep("今天 09:00 · 早报")}
  {c}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


def m_uis_more():
    """其他零件：进度、表格、标颜色的一段话、按钮；App 认不得的零件写「要更新 App 才能看」。"""
    c2 = muis("发布回顾",
              mu_steps(("发测试", "done"), ("复测", "done"), ("合回主分支", "current"), ("发正式", "todo")),
              mu_table(["项目", "发了", "复测没过", "回滚"], [["审批中心", 3, 1, 0], ["考勤", 2, 0, 0], ["绩效", 1, 0, 1]]),
              mu_text("绩效周三的正式版回滚过一次。", "orange"),
              mu_btn("开一个话题聊回滚"),
              note="照 Skill「发布回顾」出的")
    c3 = muis("收单情况", mu_stats((12, "今天进的单"), (2, "没认领", "orange")), mu_old())
    sep = lambda t: f'<div class="row g8 f11 t3"><span style="flex:1;height:1px;background:var(--hair)"></span>{t}<span style="flex:1;height:1px;background:var(--hair)"></span></div>'
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
</div>
{_feed(112, 104, f"""
  {sep("昨天 18:00 · 收单情况")}
  {c3}
  {sep("今天 16:00 · 发布回顾")}
  {c2}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


# ---------- AI 同事 · 记忆与规则（AC7c）：从「话题和任务」最下面一行进来 ----------
def _mem_row(text, meta, right=None):
    r = right or f'<span class="f12 t3" style="flex:none">{I("more",16)}</span>'
    return (f'<div class="row g10" style="padding:11px 0;border-top:1px solid var(--hair);align-items:flex-start">'
            f'<div class="col grow" style="gap:3px;min-width:0"><span style="font-size:14.5px;line-height:1.5">{text}</span><span class="f12 t3">{meta}</span></div>{r}</div>')


def _mem_sec(title, sub, body, n):
    return (f'<div class="dcard" style="margin:0;padding:13px 14px"><div class="row g8"><span style="font-size:15px;font-weight:700">{title}</span><span class="tg tg-n">{n}</span></div>'
            f'<div class="f12 t3" style="margin:3px 0 4px;line-height:1.5">{sub}</div>{body}</div>')


def _mem_add(t):
    return f'<div class="row g8 f13 t3" style="margin-top:8px;height:44px;padding:0 12px;border-radius:12px;background:var(--fill)">{I("plus",15)}{t}</div>'


def _mem_list(top, body):
    """从上往下排的列表（不是对话流），底部羽化表示还能往下滚"""
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:40px;display:flex;flex-direction:column;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 28px);mask-image:linear-gradient(0deg,transparent 0,#000 28px)">{body}</div>'


def _mem_grp(t, n):
    return f'<div class="row g8" style="padding:10px 0 7px;border-top:1px solid var(--hair)"><span class="f13 w7">{t}</span><span class="tg tg-n">{n}</span></div>'


def m_memory():
    pend = (f'<div class="dcard" style="margin:0;padding:13px 14px;border-color:color-mix(in srgb,var(--orange) 40%,var(--stroke))">'
            f'<div class="row g8"><span style="font-size:15px;font-weight:700">待你确认</span><span class="tg tg-o">1</span></div>'
            f'<div style="font-size:14.5px;line-height:1.5;margin-top:6px">老接口 /v1/flow 下个月下线，新代码用 /v2/flow</div>'
            f'<div class="f12 t3" style="margin-top:3px">李娜提的 · 批准后修审批的每一单都带</div>'
            f'{_mbtns(("不批", _SEC), ("批准", _PRI))}</div>')
    team = _mem_sec("共用经验", "全队的 AI 都会带上，你教过一次，同事不用再教",
                    _mem_grp("审批中心", 14)
                    + _mem_row("撤回后要清掉草稿缓存，不然再提交状态会错", "你教的 · 近 60 天带进 7 张单")
                    + _mem_row("审批单的打印样式在 print.less，不在组件里", "周宁教的（已离开）· 近 60 天没用过")
                    + _mem_grp("全团队", 9)
                    + _mem_row("正式环境发布窗口是工作日 10:00–17:00", "王敏写的 · 近 60 天带进 31 张单"), 23)
    inner = f'''{nav("话题和任务", "记忆与规则", "")}
{_mem_list(100, f"""
  <div class="f12 t3" style="line-height:1.5;padding:0 2px">你教一次，全队都会 · 只有个人习惯留在你自己这里</div>
  {pend}
  {team}""")}'''
    return phone(inner)


def m_memory_more():
    share = (f'<div style="margin:6px 0 8px;padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--blue) 8%,transparent)"><div class="f13" style="line-height:1.5">有 6 条说的是项目的事，同事现在还用不上</div>'
             f'<button class="bigbtn" style="margin-top:8px;height:44px;background:var(--btn-pri-bg);color:#fff">挑一挑，给全队用</button></div>')
    mem = _mem_sec("只有我", "你的个人习惯，别人看不到，管理员也看不到",
                   share + _mem_row("先给我看结论，再讲过程", "你写的 · 12 月 3 日")
                   + _mem_row("补卡失败先查班次缓存", "AI 在主对话里记下 · 可以给全队用")
                   + _mem_add("写一条，默认给全队用"), 8)
    rules = _mem_sec("记住的要求", "你亲口说过、点过「记住」的话，每次回答都带上",
                     _mem_row("「改动超过 3 个文件先问我」", "所有对话 · 一直有效")
                     + _mem_row("「这周先别动支付模块」", "所有对话 · 12 月 20 日前")
                     + _mem_row("「回答用中文，代码注释用英文」", "只在「下周发布节奏」· 一直有效"), 3)
    inner = f'''{nav("话题和任务", "记忆与规则", "")}
{_mem_list(100, f"""
  {mem}
  {rules}
  <div class="row g6 f12 t3" style="padding:10px 12px;border-radius:12px;background:var(--fill);line-height:1.5">{I("lock",13)}你自己的习惯不进修单，换个人修结果也一样</div>""")}'''
    return phone(inner)


# ---------- AI 同事 · 动态与主动检查（AC7d） ----------
def m_feed():
    udot = '<span style="width:7px;height:7px;border-radius:50%;background:var(--blue);flex:none"></span>'
    c1 = (f'<div class="dcard" style="margin:0;padding:13px 14px;border:1px solid color-mix(in srgb,var(--blue) 36%,var(--stroke))">'
          f'<div class="row g6" style="margin-bottom:9px">{udot}<span class="tg tg-b">主动检查</span><span class="f13 w7 grow ell">超时待审核</span><span class="f11 t3" style="flex:none">10 分钟前</span></div>'
          f'<div class="col g8">'
          f'{mu_stats((2, "超 24h 未审", "orange"), (1, "P1 优先", "red"))}'
          f'{mu_text("2 张工单交付超 24 小时，建议优先审核。")}'
          f'{mu_list([("TK-20871 点击分组后卡住", "P1 · 已等 26 小时", "orange"), ("TK-20855 进度条不刷新", "P2 · 已等 25 小时")], btn="审核")}'
          f'</div>'
          f'<div class="row g12" style="margin-top:10px;padding-top:9px;border-top:1px solid var(--hair)">'
          f'<span class="f12 t3">暂时忽略（24h）</span><span class="grow"></span><span class="f12 lnk w6">标为已读</span></div></div>')
    c2 = (f'<div class="dcard" style="margin:0;padding:13px 14px">'
          f'<div class="row g6" style="margin-bottom:9px">{udot}<span class="tg tg-n">定时</span><span class="f13 w7 grow ell">每天 09:00 早报</span><span class="f11 t3" style="flex:none">今天 09:00</span></div>'
          f'<div class="col g8">'
          f'{mu_stats((3, "新进"), (1, "待审核", "blue"), (2, "已修好", "green"))}'
          f'{mu_text("TK-20871 第 2 轮已交付；审批中心昨晚发了测试待复测。")}'
          f'</div>'
          f'<div class="row g8" style="margin-top:9px;padding-top:8px;border-top:1px solid var(--hair)">'
          f'<span class="f11 t3 grow">标已读同步清零定时未看次数</span><span class="f12 lnk w6">去定时 ›</span></div></div>')
    inner = f'''{nav("话题和任务", "动态", f'<span class="nb2 glass">{I("settings",17,2)}</span>')}
<div class="pad" style="padding-top:2px">
  {seg(["全部", "未读 3", "主动检查", "定时"], 0)}
  <div class="row g8" style="margin-top:10px;padding:0 2px">
    <span class="f12 t3 grow">最近 30 天 · 一切正常不打扰</span>
    <span class="f12 lnk w6">全部已读</span>
  </div>
</div>
{_mem_list(184, f"{c1}{c2}")}'''
    return phone(inner)


def m_feed_settings():
    T = lambda on: f'<span class="tgl{" on" if on else ""}"></span>'
    def item(t, d, on=True, badge=""):
        bd = f'<span class="tg tg-n" style="height:18px;font-size:10.5px;padding:0 6px">{badge}</span>' if badge else ''
        return (f'<div class="ir" style="min-height:52px"><div class="col grow" style="min-width:0;gap:1px">'
                f'<span class="row g6"><span class="f14 w6 ell">{t}</span>{bd}</span>'
                f'<span class="f12 t3 ell">{d}</span></div>{T(on)}</div>')
    inner = f'''{nav("动态", "主动检查", "")}
{_mem_list(100, f"""
  <div class="grp glass">
    <div class="ir" style="min-height:56px"><div class="col grow" style="min-width:0;gap:1px"><span class="f14 w7">主动检查</span><span class="f12 t3">默认关闭 · 只看不改，一切正常不发动态</span></div>{T(True)}</div>
    <div class="ir"><span class="grow f14">多久查一次</span><em>每 2 小时{I("chevr",14)}</em></div>
    <div class="ir"><span class="grow f14">超时判定</span><em>24 小时{I("chevr",14)}</em></div>
  </div>
  <div class="gh" style="padding-top:8px">检查哪几项</div>
  <div class="grp glass">
    {item("超时待审核", "交付超阈值未审的工单", True)}
    {item("修复卡住或需要协助", "需要协助，或任务在问你 / 超 2h 无进展", True)}
    {item("发布待复测或停滞", "超阈值未复测、待审批或失败的发布", True)}
    {item("采集与执行器异常", "采集连续失败，或排队中且执行器全离线", True, "管理员")}
  </div>
  <div class="grp glass" style="margin-top:4px">
    <div class="ir"><span class="ii" style="background:linear-gradient(160deg,#8E8CF5,#5856D6)">{I("moon",15,2)}</span><span class="grow f14">免打扰</span><em>22:00 – 08:00{I("chevr",14)}</em></div>
  </div>
  <div class="f12 t3" style="padding:0 4px;line-height:1.5">免打扰时段内只进「动态」不推送，08:00 结束时汇总推一条。连续 5 条未查看自动暂停。</div>
  <div class="glass row g8" style="height:44px;border-radius:14px;justify-content:center;font-size:14px;font-weight:600;color:var(--ink-blue)">{I("refresh",15,2.2)}立即检查一次</div>
  <div class="f11 t3" style="text-align:center">上次检查：10 分钟前 · 发现 1 项</div>""")}'''
    return phone(inner)



# ============ 可搭界面（AC10，06 §16.19）：手机上看搭好的区块、AI 起草、历史版本；手机上不做编辑页 ============
_LY_IC = "background:linear-gradient(160deg,#5AC8FA,#007AFF)"


def msec(title, *blocks, note=""):
    """卡片：排版里的一张卡（不带定时的钟表图标）；手机上分栏改成从上往下排；没标题的卡不画头部。"""
    nt = f'<span class="f12 t3" style="flex:none">{note}</span>' if note else ""
    hd = (f'<div class="row g8" style="margin-bottom:10px"><span class="grow ell" style="font-size:15px;font-weight:700">{title}</span>{nt}</div>' if title else "")
    body = "".join(f'<div style="{"margin-top:10px" if i else ""}">{b}</div>' for i, b in enumerate(blocks))
    return f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px">{hd}{body}</div>'


def _mly_tabs():
    return '<div class="cc-m-seg" style="margin-top:10px"><span class="on">本周</span><span>发布</span><span>我的单</span></div>'


def _top_list(top, bottom, body):
    return (f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;gap:10px;overflow:hidden;'
            f'-webkit-mask-image:linear-gradient(180deg,#000 calc(100% - 36px),transparent);mask-image:linear-gradient(180deg,#000 calc(100% - 36px),transparent)">{body}</div>')


def m_ly_board():
    inner = f'''{nav("工单", "团队看板")}
<div class="pad" style="padding-top:2px">
  <div class="f12 t3">团队搭的 · 第 4 版 · 按你能看的单现查</div>
  {_mly_tabs()}
</div>
{_top_list(184, 34, f"""
  {msec("", mu_stats((12, "本周进的"), (4, "等审核", "blue"), (3, "要协助", "red"), (8, "修好", "green")))}
  {msec("需要协助的单", mu_list([("TK-20833 导出按钮点了没反应", "审批中心 · 两轮没过检查"), ("TK-20873 导出文件名乱码", "考勤 · 复现不出来"), ("TK-20874 目标进度不更新", "绩效 · 缺测试账号")], btn="看卡在哪", flat=True))}
  {msec("按项目", mu_table(["项目", "进的", "修好", "打回"], [["审批中心", 4, 3, 1], ["考勤", 5, 2, 0], ["绩效", 3, 1, 0]], flat=True))}""")}'''
    return phone(inner)


def m_ly_ticket():
    blk = msec("同一项目最近 30 天", mu_stats((9, "进的单"), (6, "修好", "green"), (1, "打回", "orange")),
               mu_list([("TK-20869 分组切换后列表空白", "修复中 · 第 2 轮"), ("TK-20855 进度条切换周期不刷新", "第 1 轮 · 等你审核")], flat=True),
               note=f'<span class="row" style="gap:2px">团队区块{I("chevd",12)}</span>')
    inner = f'''{nav("工单", "TK-20840")}
{thead("考勤：导出月报后部门名显示乱码", '<span class="tg" style="color:var(--ink-teal);background:color-mix(in srgb,var(--teal) 14%,transparent)">AI 修复中 · 第 1 轮</span>', 0)}
{_top_list(214, 120, f"""
  {blk}
  <div class="dv" style="margin:2px 0 0"><span>第 1 轮 · 14:05 开始 · Bot-02</span></div>
  <div class="dcard glass" style="margin:0;padding:12px 14px"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">正在做：修后浏览器验证</span><span class="f12 t3">3 / 4</span></div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.55">导出「全公司」考勤月报，核对「部门」列</div></div>""")}
<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，或让 Bot 再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'''
    return phone(inner)


def m_ly_empty():
    inner = f'''{nav("工单", "团队看板", "")}
<div class="pad">
  {_ebox(f'<span class="ii" style="width:60px;height:60px;border-radius:18px;{_LY_IC};display:flex;align-items:center;justify-content:center;color:#fff">{I("layers",28,2)}</span>', "团队看板还没搭", "放团队都要看的数和单，比如需要协助的单、<br>各项目这周修了多少")}
  <div class="row g8" style="margin-top:22px"><span class="chip" style="flex:1;height:44px;justify-content:center;{_PRI}">{I("spark",14)}跟 AI 同事说要放什么</span></div>
  <div class="f12 t3" style="text-align:center;margin-top:12px;line-height:1.6">要自己拖零件搭，请到电脑上<br>只有能搭团队界面的人看得到这一页</div>
</div>'''
    return phone(inner)


def _mly_preview(save=True):
    inner = msec("同一项目最近 30 天", mu_stats((9, "进的单"), (6, "修好", "green"), (1, "打回", "orange")),
                 mu_list([("TK-20869 分组切换后列表空白", "修复中 · 第 2 轮")], flat=True))
    foot = (f'<div class="f12 t3" style="margin-top:10px;line-height:1.5">数从「查工单」来，每个人只看得到自己能看的单 · 检查通过</div>'
            + (_mbtns(("在电脑上改", _SEC), ("保存", _PRI)) if save else ""))
    return (f'<div class="dcard" style="margin:0;padding:12px 14px">'
            f'<div class="row g8"><span style="width:22px;height:22px;border-radius:7px;{_LY_IC};color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("layers",12)}</span>'
            f'<span class="grow ell" style="font-size:15px;font-weight:700">预览 · 工单详情的团队区块</span><span class="tg" style="color:var(--ink-orange);background:color-mix(in srgb,var(--orange) 14%,transparent)">草稿</span></div>'
            f'<div style="margin-top:10px;padding:8px;border-radius:16px;background:var(--fill)">{inner}</div>{foot}</div>')


_MLY_HEAD = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
</div>'''


def m_ly_draft():
    inner = f'''{_MLY_HEAD}
{_feed(112, 104, f"""
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">工单详情里加一块：同一项目最近 30 天的单</span><span class="f11 t3">14:34</span></div>
  {_ailine("AI 同事 · 起草好了，还没生效")}
  {_mly_preview()}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


def m_ly_confirm():
    card = _mcard("layers", "var(--btn-pri-bg)", "保存到工单详情的团队区块", "15 分钟内有效",
                  '<div class="f13 t2" style="margin-top:8px;line-height:1.6">存成<b style="color:var(--text)">第 1 版</b>，所有人打开工单都会看到这一块。不满意可以在历史版本里退回。</div>',
                  _mbtns(("取消", _SEC), ("确认保存", _PRI)))
    inner = f'''{_MLY_HEAD}
{_feed(112, 104, f"""
  {_mly_preview(save=False)}
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">保存</span><span class="f11 t3">14:36</span></div>
  {_ailine("AI 同事 · 保存要你确认")}
  {card}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


def m_ly_history():
    vers = [("第 4 版", "现在用的", "林某 · 12-17", "加了「发布」标签页 · AI 同事起草", False),
            ("第 3 版", "", "王芳 · 12-12", "需要协助的单加了「看卡在哪」按钮", True),
            ("第 2 版", "", "林某 · 12-10", "加了「按项目」表格", False),
            ("第 1 版", "", "林某 · 12-08", "第一次搭 · AI 同事起草", False)]
    tag = lambda t: f'<span class="tg" style="color:var(--ink-green);background:color-mix(in srgb,var(--green) 14%,transparent)">{t}</span>' if t else ""
    rows = "".join(
        f'<div class="ir" style="min-height:62px;align-items:center"><div class="col grow" style="gap:3px;min-width:0"><div class="row g6"><span style="font-weight:700">{v}</span>{tag(st)}<span class="grow"></span><span class="f12 t3">{who}</span></div><span class="f13 t2 ell">{n}</span></div>'
        f'<span style="width:22px;height:22px;border-radius:50%;flex:none;margin-left:8px;{"background:var(--btn-pri-bg);color:#fff;display:inline-flex;align-items:center;justify-content:center" if on else "border:1.5px solid var(--border-ctl)"}">{I("check",12,2.8) if on else ""}</span></div>'
        for v, st, who, n, on in vers)
    inner = f'''{nav("团队看板", "历史版本", "")}
<div class="pad" style="padding-top:2px">
  <div class="f12 t3">每次保存记一版，旧版本不删</div>
  <div class="grp glass" style="margin-top:10px">{rows}</div>
  <div class="dcard" style="margin:12px 0 0;padding:12px 14px;box-shadow:0 0 0 2px color-mix(in srgb,var(--blue) 45%,transparent)">
    <div style="font-size:15px;font-weight:700">第 3 版和现在比</div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">少了「发布」标签页，其他一样。退回会存成第 5 版，第 4 版留着。</div>
    {_mbtns(("看当时的样子", _SEC), ("退回到第 3 版", _PRI))}
  </div>
  <div class="gh" style="margin-top:14px">删掉的区块</div>
  <div class="grp glass"><div class="ir" style="min-height:56px"><div class="col grow" style="gap:2px;min-width:0"><span style="font-weight:600">首页小部件 · 值班表</span><span class="f12 t3">王芳 12-15 删的</span></div><span class="chip" style="background:var(--fill)">恢复</span></div></div>
</div>'''
    return phone(inner)



def m_ly_states():
    fail = msec("需要协助的单", f'<div class="row g8 f13 t2" style="min-height:48px"><span style="color:var(--ink-orange);display:inline-flex;flex:none">{I("alert",16,2.2)}</span><span class="grow">这张卡的数没查出来</span><span class="chip" style="background:var(--fill)">重试</span></div>')
    old = msec("值班表", '<div class="f13 t3" style="min-height:40px;display:flex;align-items:center">这一块要更新 App 才能看</div>')
    load = msec("按项目", '<div class="col g8"><span class="cc-skeleton" style="height:14px;width:100%"></span><span class="cc-skeleton" style="height:14px;width:80%"></span></div>')
    empty = msec("这周打回的单", '<div class="f13 t3" style="min-height:40px;display:flex;align-items:center;justify-content:center">这周没有打回的单</div>')
    inner = f'''{nav("工单", "团队看板")}
<div class="pad" style="padding-top:2px">
  <div class="f12 t3">团队搭的 · 第 4 版 · 按你能看的单现查</div>
  {_mly_tabs()}
</div>
{_top_list(184, 34, f"""
  {msec("", mu_stats((12, "本周进的"), (4, "等审核", "blue"), (3, "要协助", "red"), (8, "修好", "green")))}
  {fail}
  {old}
  {empty}
  {load}""")}'''
    return phone(inner)


def m_ly_noperm():
    card = _mly_preview(save=False)
    tail = (f'<div class="row g8" style="margin-top:-2px;padding:0 4px"><span class="f12 t3 grow">要有「搭团队界面」权限才能保存</span>'
            f'<span class="chip" style="{_PRI};opacity:.4">保存</span></div>')
    inner = f'''{_MLY_HEAD}
{_feed(112, 104, f"""
  <div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">工单详情里加一块：同一项目最近 30 天的单</span><span class="f11 t3">14:34</span></div>
  {_ailine("AI 同事 · 起草好了，你可以先看看")}
  {card}
  {tail}""")}
{_aicmp("跟 AI 同事说：查单、改代码…")}'''
    return phone(inner)


BOARDS = {
    "notices": ("移动端 · 通知列表", [(m_ntc_all, "点工单列表右上角的铃铛", "点一条就到那张单、那个话题；合并的写清几条"), (m_ntc_todo, "待我处理", "只留要你动手的；插件的确认直接在这里点"), (m_ntc_empty, "没有要处理的", "铃铛上的红点也一起消失"), (m_ntc_lock, "锁屏 · AI 同事的确认卡", "只说是哪一类动作，具体内容解锁后在卡上看")]),
    "ai-task": ("移动端 · AI 同事 · 任务页", [(m_task_run, "任务 · 进行中", "看进度，点上面一条看任务信息"), (m_task_info, "任务信息", "来源、代码改动、验收检查、电脑"), (m_task_stopask, "点「停止」", "手机上先确认一次，防误触"), (m_task_stopped, "已停止", "停之前做到哪了，可以接着做")]),
    "ai-result": ("移动端 · AI 同事 · 改代码结果卡", [(m_result_top, "结果卡 · 需人判断", "先看系统判定和各项检查；L2 要到电脑上审"), (m_result_more, "往下看", "改了哪些文件、AI 的说明，对不上的标未核实"), (m_result_ev, "点一个证据", "这项检查怎么跑的、输出是什么"), (m_result_home, "主对话里", "通过可以直接去审核；AI 说通过但没过，照系统的写")]),
    "ai-topics": ("移动端 · AI 同事 · 话题与任务", [(m_ai_list, "话题和任务", "主对话右上角进来 · 最上面进动态，要你管的任务排前，最下面进记忆与规则"), (m_ai_task, "任务 · 在问你", "点一个回答，从这一步接着做"), (m_ai_topic, "工作项话题", "带引用问、重答换版本、断线后接着回答")]),
    "ai-cards": ("移动端 · AI 同事 · 确认卡", [(m_card_taint, "读过外部内容", "只能本人点，内容和发到哪写清楚"), (m_card_desk, "要在电脑上批 · 验证本人", "改团队规则只在电脑上；删数据要面容 ID"), (m_card_void, "点晚了", "你发了新消息，卡已作废，动作没做")]),
    "ai-routine": ("移动端 · AI 同事 · 定时", [(m_routine_card, "建定时 · 确认卡", "几点跑、做什么、能用哪几样工具，确认后不再变"), (m_routine, "定时详情", "每次跑的结果按时间排，要改回主对话说")]),
    "ai-uis": ("移动端 · AI 同事 · 结果卡的零件", [(m_uis_home, "主对话里的早报卡", "定时照 Skill 交的卡按时间插进来；点按钮发进主对话，按你的权限做"), (m_uis_more, "其他零件", "进度、表格、按钮；App 认不得的那一块提示更新")]),
    "ai-memory": ("移动端 · AI 同事 · 记忆与规则", [(m_memory, "记忆与规则", "「话题和任务」最下面一行进来；待你确认的排最前"), (m_memory_more, "往下看", "说的是项目的那几条，一次给全队用")]),
    "ai-feed": ("移动端 · AI 同事 · 动态", [(m_feed, "动态", "「话题和任务」最上面进来；主动检查发现和定时结果都在这里"), (m_feed_settings, "主动检查设置", "默认关闭 · 查什么、多久一次、免打扰时段不推送结束后汇总一条")]),
    "ly-blocks": ("移动端 · 可搭界面 · 区块", [(m_ly_board, "团队看板", "工单列表最上面一行进来；电脑上两栏，手机上从上往下排"), (m_ly_ticket, "工单里的团队区块", "放在对话最上面，点标题能收起"), (m_ly_empty, "还没搭的时候", "只有能搭团队界面的人看得到；手机上让 AI 同事起草，拖零件到电脑上")]),
    "ly-states": ("移动端 · 可搭界面 · 卡片的几种样子", [(m_ly_states, "卡片没出数的时候", "一张卡出错、认不得、没数据或正在查，别的卡照常"), (m_ly_noperm, "没权限的人请 AI 起草", "能看预览，保存是灰的")]),
    "ly-draft": ("移动端 · 可搭界面 · AI 起草与历史版本", [(m_ly_draft, "AI 同事起草", "说要放什么，对话里出预览；还没生效"), (m_ly_confirm, "点「保存」", "要有「搭团队界面」权限，确认后所有人看到"), (m_ly_history, "历史版本", "选一版退回，退回也存成新的一版；删掉的区块能恢复")]),
    "ai-computer": ("移动端 · AI 同事 · 电脑与看画面", [(m_pc_sheet, "点「电脑休眠中」", "我的电脑和任务用的电脑都在这里"), (m_pc_view, "看画面 · 只能看", "接手要到电脑上，可以让电脑上提醒你"), (m_pc_queue, "电脑排队中", "同时开着的电脑满了，空出来自动开始")]),
    "code": ("移动端 · 代码与审核", [(m_code, "代码改动", "单列差异 · 选中几行问 AI"), (m_reject, "打回", "原因 + 代码位置 + 截图"), (m_ask, "Bot 在问你", "一键回答，回复后接着跑")]),
    "code-ask": ("移动端 · 代码改动 · 选中几行问 AI", [(m_ask_pick, "选中几行", "点一行选中，长按另一行扩成几行"), (m_ask_explain, "问的是问题 · 解释", "回答带依据，下面接着问"), (m_ask_confirm, "说的是要改 · 确认卡", "按单子现在的状态出卡：交付后是打回")]),
    "code-ask2": ("移动端 · 代码改动 · 问 AI 的其他状态", [(m_ask_wait, "等回答", "一次问一个，回答前输入框不能发"), (m_ask_done, "确认之后", "卡片写执行结果，问答也记在本单 AI 对话里"), (m_ask_fail, "没回答成功", "写出原因，可以再问一次")]),
    "evidence": ("移动端 · 证据与发布", [(m_evidence, "证据", "用途、查阅状态、验证记录"), (m_error, "报错", "失败步骤 + 原文 + AI 解读"), (m_release, "发布到测试", "关掉 App 也能接着看进度")]),
    "release": ("移动端 · 发布", [(m_tkrelease, "工单 · 发布", "工单里的第 5 个标签，同一份发布详情"), (m_waittest, "等复测", "测试人本人看到通过 / 打回"), (m_prod, "发布到正式", "三项前置齐了才能点")]),
    "approval": ("移动端 · 发布 · 负责人审批", [(m_ap_list, "发布列表", "这张单在「等你确认」里，写着等你审批"), (m_ap_mine, "等你审批", "打回和通过在底栏，不用往下翻"), (m_ap_other, "等别人审批", "没有审批权限的人只能看，看得到之前打回的原因")]),
    "rollback": ("移动端 · 大包与紧急回滚", [(m_bundle, "大包明细", "部分完成，从失败处重试"), (m_rb_preview, "紧急回滚", "看差异，本人确认"), (m_rb_result, "回滚结果", "请求、回读、业务验证分开")]),
    "notify": ("移动端 · 通知", [(m_lock, "锁屏推送", "说清哪张单、什么事，点开直达"), (m_notify, "通知设置", "核心发布失败锁定，插件告警随装随锁"), (m_dnd, "免打扰与设备", "免打扰、设备、点开去哪")]),
    "empty": ("移动端 · 空状态", [(m_empty_tk, "工单 · 还没收到单", "Bot 在等单，收单条件和采集状态"), (m_empty_pub, "发布 · 还没有发布", "审核通过后才有；配置没填先提醒"), (m_empty_ai, "AI 同事 · 第一次打开", "首屏 · 点一句就能开始")]),
    "empty2": ("移动端 · 空状态二", [(m_empty_search, "搜索没有结果", "说清在哪没找到，去全部里找"), (m_empty_sk, "Skills · 我的还没有", "新建、导入、复制内置"), (m_empty_rb, "紧急回滚 · 没有上一次", "只发布过一次，没得回")]),
    "rules": ("移动端 · 审核与排队", [(m_approve, "审核通过 · 有未测项", "勾「我知道有未测项」才能通过"), (m_queue, "工单 · 排队中", "前面是谁、预计几点开始"), (m_tester, "发测试 · 换测试人", "提单人找不到时必须选一个")]),
    "skills": ("移动端 · Skills 与设置", [(m_skills, "Skills", "我的 + 平台内置"), (m_skill_edit, "编辑 Skill", "接着 PC 的草稿写"), (m_settings, "设置", "从头像进入 · 含插件市场与连接器")]),
    "plugin": ("移动端 · 插件自带界面", [(m_plugin_page, "插件页", "底栏扩展位放一个插件页，标题上写来自哪个插件"), (m_plugin_switch, "切换插件页", "点标题换一个，底栏跟着换"), (m_plugin_desktop, "只做了电脑版", "插件声明不支持手机时")]),
    "offline": ("移动端 · 离线", [(m_off_home, "工单 · 没联网", "显示上次同步的单，搜索只在已同步的里找"), (m_off_reply, "审核 · 没联网", "审核、打回要联网；写的话先存着，联网后发出"), (m_off_review, "恢复联网", "补发存着的话；服务端不收的留在原处，重发或删除")]),
    "market": ("移动端 · 插件市场与执行器", [(m_market_list, "插件市场", "查看与启停，安装与鉴权在 PC 端"), (m_market_detail, "紧急回滚 · 详情", "官方默认安装 · 出现位置与权限"), (m_no_runner, "暂无在线执行器", "个人电脑离线时的轻量引导")]),
}


def board(title, phones):
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board"{' style="width:1880px;gap:44px"' if len(phones) == 4 else ''}>{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


for k, (t, ph) in BOARDS.items():
    (OUT / f"m-{k}.html").write_text(board(t, ph), encoding="utf-8")
    print("→", OUT / f"m-{k}.html")
