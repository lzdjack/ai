#!/usr/bin/env python3
"""AL7a-2 团队自己加的字段、每种事项一份页面（10 §8.1、§8.5、§8.9）。
PC 四张：改一种事项里的「字段」；工单右栏填、列表按字段筛；编辑页面时选哪一种；各种状态。
手机一板八屏：改一种里的字段、改一个字段、工单信息里的字段、填一个、填得不对、没有资格改、按字段筛、按范围筛。
外壳和弹窗用 gen-item-kinds.py、gen-item-page.py 里现成的，所以排在它们后面。
用法：python3 scripts/gen-item-fields.py
"""
import importlib
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page, page  # noqa: E402

K = importlib.import_module("gen-item-kinds")
P = importlib.import_module("gen-item-page")
field, inp, sel, warn, btn, two, dlg, ask, tile = K.field, K.inp, K.sel, K.warn, K.btn, K.two, K.dlg, K.ask, K.tile

CSS = K.CSS + '''
.fbox{border-radius:12px;background:var(--glass-2);border:1px solid var(--hair);overflow:hidden}
.frw{display:flex;align-items:center;gap:10px;min-height:42px;padding:0 12px;font-size:13px}.fbox>*+*{border-top:1px solid var(--hair)}
.fbox>.fopen{padding:12px 14px 14px;display:flex;flex-direction:column;gap:12px;background:color-mix(in srgb,var(--blue) 6%,transparent)}
.fgrip{color:var(--text-3);font-size:11px;letter-spacing:-2px;flex:none;width:10px}
.opt{height:26px;padding:0 9px;border-radius:8px;background:var(--well);border:1px solid var(--hair);font-size:12px;display:inline-flex;align-items:center;gap:6px;flex:none}
.fv{display:flex;align-items:center;gap:10px;min-height:36px;font-size:13px}.fv+.fv{border-top:1px solid var(--hair)}
.fv>.v{margin-left:auto;text-align:right;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fed{padding:9px 0 11px;display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--hair)}
'''

GRIP = '<span class="fgrip">⋮⋮</span>'
MUST = '<span class="cc-tag cc-tag-b">必填</span>'


def frow(name, kind, must=False, tail=None):
    return (f'<div class="frw">{GRIP}<span class="w6 ell">{name}</span>{MUST if must else ""}<span class="grow"></span>'
            f'<span class="f12 t3">{kind}</span>{tail or I("chevr",12,2.2,"color:var(--text-3)")}</div>')


def opts(*names, off=()):
    return ('<div class="row g6" style="flex-wrap:wrap">' + "".join(f'<span class="opt">{n}{I("x",11,2.4,"color:var(--text-3)")}</span>' for n in names)
            + "".join(f'<span class="opt" style="opacity:.6">{n}<span class="lnk">加回来</span></span>' for n in off)
            + f'<span class="opt" style="color:var(--ink-blue);background:none;border-style:dashed">{I("plus",11,2.4)}加一个</span></div>')


def must(on):
    return f'<div class="row g10 f13"><span class="cc-switch{" on" if on else ""}"></span><span>必填</span><span class="f12 t3">没填的会标出来，不挡提单</span></div>'


def seg(on, n="4"):
    return f'<div class="cc-seg cc-seg-sm" style="align-self:flex-start">{"".join(f"""<span class="{"on" if t == on else ""}">{t}{f" {n}" if t == "字段" and n else ""}</span>""" for t in ("基本", "字段"))}</div>'


def opened(name, kind, body, foot=""):
    return (f'<div class="fopen">{two(field("名字", inp(name), st="flex:1"), field("类型", kind, st="width:190px;flex:none"))}{body}'
            f'<div class="row g10">{foot}<span class="grow"></span><span class="f12 lnk w6">收起</span></div></div>')


FIXED = lambda t: f'<div class="cc-select is-disabled"><span class="cc-sel-val">{t}</span><span class="cc-sel-sp"></span>{I("lock",13)}</div>'
DROP = '<span class="f12 w6" style="color:var(--ink-red)">去掉这个字段</span>'
ADD = f'<div class="row g6 f13 lnk w6" style="padding:0 2px">{I("plus",13,2.4)}加一个字段</div>'
FOOT = '<button class="cc-btn cc-btn-ghost" style="padding:0 8px">停用</button><button class="cc-btn cc-btn-ghost" style="color:var(--ink-red);padding:0 8px">删除</button><span class="grow"></span><button class="cc-btn cc-btn-sec">取消</button><button class="cc-btn cc-btn-pri">保存</button>'


# ---------- ① 改一种里的「字段」 ----------
def kind_fields():
    page_ = opened("影响页面", FIXED("选一个"), field("能选哪些", opts("列表", "详情", "结算", "报表")) + must(True), DROP)
    body = (seg("字段")
            + f'<div class="fbox">{page_}{frow("现在几秒","数字",True)}{frow("目标上线日期","日期")}{frow("谁反馈的","人")}</div>'
            + ADD
            + f'<div class="col" style="gap:7px"><div class="f12 t3">去掉的字段，以前填的还留着</div><div class="fbox"><div class="frw"><span class="t2">监控链接</span><span class="grow"></span><span class="f12 t3">链接 · 9 张单填过</span><span class="lnk w6 f12">加回来</span></div></div></div>')
    return K.back() + '<div class="cc-scrim" style="z-index:var(--z-dialog)"></div>' + dlg("改「性能优化」", "保存以后整个工作空间都用新的，可以撤回", body, FOOT)


# ---------- ② 右栏填、列表筛 ----------
def fv(a, b, tone="", m=False, pen=False):
    return f'<div class="fv"><span class="t2" style="flex:none">{a}</span>{MUST if m else ""}<span class="v" style="{tone}">{b}</span>{I("edit",12,2,"color:var(--text-3);flex:none") if pen else ""}</div>'


def fed(name, ctl, err="", note=""):
    return (f'<div class="fed"><span class="f12 t2">{name}</span>{ctl}{f"""<div class="cc-field-err">{I("alert",12)}{err}</div>""" if err else ""}'
            f'<div class="row g6"><span class="f11 t3 grow">{note}</span><span class="cc-btn cc-btn-xs cc-btn-sec">取消</span><span class="cc-btn cc-btn-xs cc-btn-pri">保存</span></div></div>')


NONE = "color:var(--text-3)"
LATE = "color:var(--ink-orange)"


def filled(*rows, note=""):
    return f'<div class="card" style="padding:12px 14px"><div class="mini">填的内容</div>{"".join(rows)}{note}</div>'


def menu():
    it = lambda n, c, on=False: f'<div class="cc-menu-item"><span class="cc-checkbox{" is-checked" if on else ""}">{I("check",11,3) if on else ""}</span><span class="cc-mi-main">{n}</span><span class="f12 t3">{c}</span></div>'
    more = lambda n, v="全部": f'<div class="cc-menu-item"><span class="cc-mi-main">{n}</span><span class="f12 t3">{v}</span>{I("chevr",12)}</div>'
    return f'''<div class="cc-menu" style="position:absolute;left:312px;top:88px;width:262px;z-index:30">
  <div class="row g8" style="padding:6px 10px 8px"><span class="f13 w7 grow">筛选</span><span class="f12 lnk">清除</span></div>
  {more("类型","性能优化")}{more("状态")}{more("标签")}
  <div class="cc-menu-divider"></div>
  <div class="row g8 f12 t3" style="padding:6px 10px 4px"><span class="grow">影响页面</span><span>性能优化</span></div>
  {it("列表",1,True)}{it("报表",1,True)}{it("详情",4)}{it("结算",2)}{it("没填",3)}
  <div class="cc-menu-divider"></div>
  {more("现在几秒","3 到 10")}{more("目标上线日期")}{more("谁反馈的")}</div>'''


def ticket():
    b = K.back()
    b = b.replace("筛选 1 项", "筛选 3 项").replace('<span class="cc-tag cc-tag-b">类型：性能优化 ×</span>', '<span class="cc-tag cc-tag-b">类型：性能优化 ×</span><span class="f12 t3">还有 2 项</span>')
    b = b.replace("P-129 · 修好了，等你看", "P-129 · 列表 · 6 秒").replace("P-126 · Bot 修复中 · 第 1 轮", "P-126 · 报表 · 9 秒")
    right = ('<aside class="glass pn" style="width:276px;flex:none;padding:16px;gap:12px">'
             + filled(fv("影响页面", "列表", pen=True), fed("现在几秒", inp("6"), note="数字"),
                      fv("目标上线日期", "2027-01-12", pen=True), fv("谁反馈的", "还没填", LATE, True, True), fv("监控链接", "apm.shop.test", "color:var(--ink-blue)", pen=True))
             + '<div class="card" style="padding:12px 14px"><div class="mini">谁来处理</div>' + fv("修复人", "林某") + fv("测试人", "王某") + "</div>"
             + '<div class="card" style="padding:12px 14px"><div class="mini">经过</div><div class="tlx"><div class="rail"><span class="bul" style="background:var(--green)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">王芳 提单</div><div class="f12 t3">14:50</div></div></div>'
               '<div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span></div><div><div class="f13 w6">林某 改了「影响页面」</div><div class="f12 t3">15:20 · 详情改成列表</div></div></div></div></aside>')
    return b + right + menu()


# ---------- ③ 编辑页面时选哪一种 ----------
def edit_page():
    which = f'<div class="col" style="padding:0 14px 8px;gap:6px"><div class="row g8 f13"><span class="t2" style="flex:none">改哪一种</span><div class="grow">{sel("性能优化").replace("cc-select","cc-select cc-select-sm",1)}</div></div></div>'
    rows = (P.sec("每行多显示，最多两样") + P.row("影响页面", "性能优化") + P.row("现在几秒", "性能优化") + P.sec("还能放")
            + P.more("来源", "") + P.more("备注", "") + P.more("目标上线日期", "") + P.more("谁反馈的", "")
            + f'<div class="f12 t3" style="padding:12px 2px;line-height:1.65">「性能优化」单独改过，别的种类不受影响。分组和默认看什么是整个列表的，选「所有种类」来改。</div>'
            + '<div class="f12 lnk w6" style="padding:0 2px">不单独改了，和别的种类一样</div>')
    panel = P.panel("列表", rows).replace('<div style="padding:0 14px 8px"><div class="cc-seg', which + '<div style="padding:0 14px 8px"><div class="cc-seg', 1)
    b = K.back()
    main = b[b.index('<main class="glass'):]
    see = f'<div class="row g8 f12 t2" style="padding:8px 12px;border-radius:12px;background:var(--fill)">{I("eye",13)}<span class="grow">右边就是改完的样子，用的是你正开着的这张单。这里点按钮不会真的执行。</span></div>'
    main = main.replace("justify-content:flex-end;overflow:hidden\">", f'overflow:hidden">{see}', 1)
    main = main[:main.index('<div class="row g10" style="align-items:flex-start"><span class="botav">')] + P.sec("列表里的样子") + LIST + "</div></main>"
    right = '<aside class="glass pn" style="width:276px;flex:none;padding:16px;gap:12px">' + filled(fv("影响页面", "列表"), fv("现在几秒", "6"), fv("目标上线日期", "2027-01-12"), fv("谁反馈的", "还没填", LATE, True)) + "</aside>"
    return panel + main + right


def _list():
    from shell_pc import trow
    a = trow(("129", "王芳", "#7FB2FF,#4C7DF0", "blue", "订单列表打开要 6 秒", "t", "P-129 · 列表 · 6 秒", "8 分钟", "", None), True)
    b = trow(("20871", "赵磊", "#7FD6C2,#3BAE97", "teal", "付款后订单一直显示未付", "t", "M-88 · Bot 修复中 · 第 1 轮", "", "", 62), False)
    return f'<div class="card" style="padding:10px;width:340px">{(a + b).replace("""<span class="sc10 sc-t">Tita</span>""", "")}</div>'


LIST = _list()


# ---------- ④ 各种状态 ----------
BCSS = CSS + K.BCSS.replace(K.CSS, "").replace("height:1700px", "height:1900px").replace("548px repeat(4,minmax(0,1fr))", "505px 250px 340px repeat(3,minmax(0,1fr))") + ".ep .fbox{flex:none}"


def states():
    add = dlg("改「性能优化」", "保存以后整个工作空间都用新的，可以撤回",
              seg("字段", "") + f'<div class="fbox">{opened("例如：影响页面", sel("选一个"), field("能选哪些", opts("列表", "详情")) + must(False))}</div>'.replace("<span class=\"grow\">例如：影响页面", "<span class=\"grow cc-placeholder\">例如：影响页面")
              + '<div class="f12 t3">类型定了就不能改；要换类型，加一个新的。</div>',
              f'<span class="grow"></span>{btn("取消")}{btn("保存","pri","opacity:.48")}')
    kinds = f'<div class="cc-menu" style="position:relative">{"".join(f"""<div class="cc-menu-item{" is-selected" if i == 3 else ""}"><span class="cc-mi-ck">{I("check",12,3) if i == 3 else ""}</span><span class="cc-mi-main">{n}</span><span class="f12 t3">{d}</span></div>""" for i, (n, d) in enumerate([("文字", "客户原话"), ("数字", "现在几秒"), ("日期", "目标上线日期"), ("选一个", "影响页面"), ("选几个", "影响的端"), ("人", "谁反馈的"), ("链接", "监控链接")]))}</div>'
    drop = ('<div class="f12 t3">去掉的字段，以前填的还留着</div><div class="fbox"><div class="frw"><span class="t2">监控链接</span><span class="grow"></span><span class="f12 t3">链接 · 9 张单填过</span><span class="lnk w6 f12">加回来</span></div></div>'
            '<div class="f12 t3" style="line-height:1.6">保存以后，工单上不再显示它，也不能再填、不能按它筛。加回来，9 张单填过的就又有了。</div>')
    same = (field("名字", inp("监控链接", "is-error"), err="以前有过同名的字段，已经去掉了") + f'<div class="row g10"><span class="f12 t3 grow">加回来，以前填的 9 张也会有</span>{btn("换个名字")}{btn("加回原来的","pri")}</div>')
    bad = (f'<div class="card" style="padding:2px 14px 6px">{fed("现在几秒", inp("很慢", "is-error"), "这里要填数字", "数字").replace("border-top:1px solid var(--hair)", "")}'
           f'{fed("监控链接", inp("apm.shop", "is-error"), "链接要以 http:// 或 https:// 开头", "链接")}</div>')
    ro = filled(fv("影响页面", "列表"), fv("现在几秒", "6"), note='<div class="f12 t3" style="padding-top:8px;line-height:1.6">「性能优化」只有项目经理、测试能改。</div>')
    both = warn("王芳 刚把「现在几秒」改成了 4。") + f'<div class="row g10"><span class="grow"></span>{btn("用对方的")}{btn("还是用我的","pri")}</div>'
    full = (f'<div class="row g6 f13 t3 w6">{I("plus",13,2.4)}加一个字段</div>' + warn("一种事项最多 30 个字段，现在已经满了。先去掉不用的，或者让管理员调高上限。"))
    rng = f'''<div class="cc-menu" style="position:relative"><div class="row g8 f12 t3" style="padding:6px 10px 4px"><span class="grow">现在几秒</span><span>性能优化</span></div>
      <div class="row g8" style="padding:2px 10px 10px"><div class="grow">{inp("3")}</div><span class="f12 t3">到</span><div class="grow">{inp("10")}</div></div>
      <div class="cc-menu-item"><span class="cc-checkbox"></span><span class="cc-mi-main">没填</span><span class="f12 t3">3</span></div></div>'''
    merged = ('<div class="kinfo">' + "".join(f'<div><span class="t2" style="width:112px">{a}</span><span class="grow">{b}</span></div>' for a, b in [("留下的 P-129", "影响页面：列表 · 现在几秒：6"), ("合进来的 P-126", "影响页面：报表 · 谁反馈的：赵磊")])
              + "</div><div class=\"f12 t3\" style=\"line-height:1.6\">留下的那张填了什么就是什么，不自动补。合进来的那张填的写在对话里，拆开就回到它自己那里。</div>")
    tabs = ('<div class="tab2" style="align-self:flex-start">' + "".join(f'<span class="{"on" if i == 0 else ""}">{t}</span>' for i, t in enumerate(["对话", "代码改动", "证据", "压测结果", "更多"])) + "</div>"
            + f'<div class="cc-menu" style="position:relative;width:200px;margin-left:232px"><div class="cc-menu-item"><span class="cc-mi-main">执行日志</span></div><div class="cc-menu-item"><span class="cc-mi-main">发布</span></div></div>')
    t = [("加一个字段", "新的一行展开着，填完名字才能存", add), ("选类型", "一共 7 种，后面是例子", kinds),
         ("去掉以后", "写清几张单填过，都留着", drop), ("和去掉的同名", "不自己猜，让人选", same),
         ("填得不对", "写在那一项下面，别的不受影响", bad), ("没有资格改", "看得到，不能点，写清为什么", ro),
         ("两个人同时填", "不悄悄盖掉", both), ("满了", "上限可以调", full),
         ("数字、日期按范围筛", "两头可以只填一头", rng), ("两张单合成一张", "填过的都不丢", merged),
         ("标签放不下", "一种最多 8 个，多的收进「更多」", tabs),
         ("换了种类", "两种的字段各是各的", '<div class="f13" style="line-height:1.7">「性能优化」改成「Bug」以后，右栏只显示 Bug 的字段。改回来，原来填的都在。</div>')]
    return '<div class="sg">' + "".join(tile(i + 1, *x) for i, x in enumerate(t)) + "</div>"


# ---------- ⑤ 手机 ----------
phone, sheet, mrow, nav, mgrp = K.phone, K.sheet, K.mrow, K.nav, K.mgrp
BIG = lambda t, c="pri": f'<button class="cc-m-btn cc-m-btn-lg cc-m-btn-{c}" style="width:100%;margin-top:12px">{t}</button>'
MADD = lambda t: f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair);color:var(--ink-blue);font-size:15px;font-weight:600">{I("plus",16,2.4)}{t}</div>'
BLUE, OR, T3 = "var(--ink-blue)", "var(--ink-orange)", "var(--text-3)"


def m_kind():
    return phone(nav("改「性能优化」", "保存") + '<div class="pad">' + mgrp("名字和编号", mrow("名字", "性能优化", "var(--text)") + mrow("编号开头的字母", "P", "var(--text)"))
                 + mgrp("字段", mrow("影响页面", "选一个 · 必填 ›") + mrow("现在几秒", "数字 · 必填 ›") + mrow("目标上线日期", "日期 ›") + mrow("谁反馈的", "人 ›") + MADD("加一个字段"))
                 + mgrp("去掉的字段", mrow("监控链接", "加回来", BLUE), "9 张单填过，都还留着") + "</div>")


def m_field():
    o = "".join(mrow(x, I("x", 15, 2.2), T3) for x in ("列表", "详情", "结算", "报表"))
    return phone(nav("改字段", "好了").replace("筛选</span>", "返回</span>") + '<div class="pad">' + mgrp("字段", mrow("名字", "影响页面", "var(--text)") + mrow("类型", "选一个", T3), "类型定了就不能改；要换类型，加一个新的")
                 + mgrp("能选哪些", o + MADD("加一个")) + mgrp("填的时候", mrow("必填", '<span class="cc-switch on"></span>'), "没填的会标出来，不挡提单")
                 + mgrp("", mrow('<span style="color:var(--ink-red)">去掉这个字段</span>', "")) + "</div>")


def m_range():
    box = lambda v, ph=False: f'<div class="cc-m-input grow" style="display:flex;align-items:center;{"color:var(--text-3)" if ph else ""}">{v}</div>'
    return sheet(f'''<div class="row"><span class="grow" style="font-size:18px;font-weight:700">现在几秒</span><span class="f14 lnk">清除</span></div>
<div class="row g10" style="margin:14px 0 10px">{box("3")}<span class="f13 t3">到</span>{box("不限", True)}</div>
<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">没填</span><span class="f13 t3">3</span><span class="cc-m-checkbox"></span></div>{BIG("好了")}''')


def m_info(ro=False):
    who = mgrp("谁来处理", mrow("修复人", "林某") + mrow("测试人", "王某"))
    a = "" if ro else " ›"
    rows = mrow("影响页面", "列表" + a) + mrow("现在几秒", "6" + a) + mrow("目标上线日期", "2027-01-12" + a) + mrow("谁反馈的", "还没填" + a, OR) + mrow("监控链接", "apm.shop.test", BLUE)
    return phone(nav("工单信息", "").replace("筛选</span>", "P-129</span>") + f'<div class="pad">{mgrp("填的内容", rows, "「性能优化」只有项目经理、测试能改。" if ro else "")}{who}</div>')


def m_fill():
    it = lambda n, on=False: f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span style="width:16px;color:var(--ink-blue)">{I("check",14,3) if on else ""}</span><span class="grow" style="font-size:15px;{"font-weight:600;color:var(--ink-blue)" if on else ""}">{n}</span></div>'
    return sheet(f'<div style="font-size:18px;font-weight:700;margin-bottom:10px">影响页面</div>{it("列表",True)}{it("详情")}{it("结算")}{it("报表")}{BIG("保存")}')


def m_bad():
    return sheet(f'''<div style="font-size:18px;font-weight:700;margin-bottom:12px">现在几秒</div><div class="cc-m-input is-error" style="display:flex;align-items:center">很慢</div>
<div class="f13" style="color:var(--ink-red);margin:8px 2px 4px">这里要填数字</div>{BIG("保存")}''')


def m_filter():
    it = lambda n, c, on=False: f'<div class="row g10" style="min-height:46px;border-top:1px solid var(--hair)"><span class="grow" style="font-size:15px">{n}</span><span class="f13 t3">{c}</span><span class="cc-m-checkbox{" is-checked" if on else ""}">{I("check",13,3) if on else ""}</span></div>'
    return sheet(f'''<div class="row"><span class="grow" style="font-size:18px;font-weight:700">筛选</span><span class="f14 lnk">清除</span></div>{mrow("类型","性能优化 ›")}{mrow("状态","全部 ›")}{mrow("标签","全部 ›")}
<div class="f13 t3" style="margin:14px 0 6px">影响页面</div>{it("列表",1,True)}{it("报表",1,True)}{it("详情",4)}{it("没填",3)}{mrow("现在几秒","3 到 10 ›")}{mrow("目标上线日期","全部 ›")}{BIG("看 2 张单")}''')


def m_board():
    ph = [(m_kind, "改一种里的字段", "和电脑上是同一份"), (m_field, "改一个字段", "类型不能改"), (m_info, "工单信息里的字段", "点一行就能填"),
          (m_fill, "填一个", "选一个、选几个、人都这样选"), (m_bad, "填得不对", "写在输入框下面"), (lambda: m_info(True), "没有资格改", "看得到，写清为什么"), (m_filter, "按字段筛", "先选种类，才有它的字段"), (m_range, "按范围筛", "数字和日期，两头可以只填一头")]
    cols = "".join(f'<div class="col3">{f()}<div class="lbl">{t}<em>{d}</em></div></div>' for f, t, d in ph)
    html = K.m_board()
    a, b = html.index('<div class="board"'), html.index('<script src="../v3/shots.js">')
    return html[:a] + f'<div class="board" style="width:1880px;height:1900px;flex-wrap:wrap;align-content:center;row-gap:36px">{cols}</div>\n' + html[b:].replace("事项的种类", "事项的字段")


styled = lambda t, b: page(t, "chat", b).replace("</head>", f"<style>{CSS}</style></head>", 1)
FILES = {
    "pc-fields-kind.html": styled("工单 · 一种事项的字段", kind_fields()),
    "pc-fields-ticket.html": styled("工单 · 填字段和按字段筛", ticket()),
    "pc-fields-page.html": styled("编辑页面 · 选哪一种", edit_page()),
    "pc-fields-states.html": board_page("事项的字段 · 各种状态", states(), BCSS),
    "m-fields.html": m_board().replace("移动端 · 事项的种类", "移动端 · 事项的字段"),
}
for name, html in FILES.items():
    (OUT / name).write_text(html, encoding="utf-8")
print("→ " + " / ".join(FILES))
