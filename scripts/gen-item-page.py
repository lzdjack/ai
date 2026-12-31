#!/usr/bin/env python3
"""AL5b 编辑页面（10 §8.1～8.3、§4.2）· PC 四张：
① 编辑页面：左边是名单（标签、按钮、列表、右栏），右边就是这张单真的页面；
② 自己搭的标签：填字段、图片、长文字、同一个客户的单；
③ 搭这个标签：现在搭看板的编辑页，多三种零件、按字段筛；
④ 各种状态：改按钮 / 右栏 / 列表、两个人同时改、没权限、说一句话、草稿、没保存成、空的、指着问 AI。
手机两板在 gen-mobile-item-page.py。
用法：python3 scripts/gen-item-page.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from shell_pc import I, page, board_page, ticket_head, ticket_list  # noqa: E402
from pages_pc import aside, u_cols, u_link, u_list, u_sec, _part, _dfld, _dinp, _dsel, _FADE_B, p_working, CK  # noqa: E402
import se_parts as S  # noqa: E402

OUT = pathlib.Path(__file__).resolve().parent.parent / "reference" / "src" / "v5"
GRIP = '<span class="cc-ip-grip">⋮⋮</span>'


def row(name, src="", on=False, keep=False, renamed=""):
    """名单里的一行：拖着排、点名字改、× 去掉；keep 是去不掉的，写明一直在"""
    x = '<span class="f11 t3" style="flex:none">一直在</span>' if keep else f'<span class="cc-ip-x">{I("x",12,2.2)}</span>'
    was = f'<span class="f11 t3" style="flex:none">原来叫「{renamed}」</span>' if renamed else (f'<span class="f11 t3" style="flex:none">{src}</span>' if src else "")
    return f'<div class="cc-ip-row{" is-on" if on else ""}">{GRIP}<span class="grow ell">{name}</span>{was}{x}</div>'


def more(name, src):
    return f'<div class="cc-ip-more"><span class="grow ell">{name}</span><span class="f11 t3">{src}</span><span class="lnk row g4 f12">{I("plus",12,2.4)}放上去</span></div>'


def sec(t):
    return f'<div class="g10h" style="padding:8px 2px 2px">{t}</div>'


def where(on):
    return '<div class="cc-seg cc-seg-sm" style="width:100%">' + "".join(f'<span class="{"on" if t == on else ""}" style="flex:1;text-align:center">{t}</span>' for t in ("标签", "按钮", "列表", "右栏")) + "</div>"


def panel(on, body, stale="", foot=None, w="320px"):
    foot = foot or f'<span class="t3 f12 grow">草稿，别人还看不到</span><button class="cc-btn cc-btn-sm cc-btn-sec">不改了</button><button class="cc-btn cc-btn-sm cc-btn-pri">保存</button>'
    return (f'<section class="glass pn" style="width:{w};flex:none;padding:0;min-height:0">'
            f'<div class="row g8" style="padding:13px 14px 9px"><span class="f16 w7 grow">编辑页面</span><span class="cc-btn cc-btn-xs cc-btn-sec" title="历史版本">{I("history",13)}</span><button class="cc-btn cc-btn-xs cc-btn-sec">{I("spark",13)}说一句话改</button></div>'
            f'<div style="padding:0 14px 8px">{where(on)}</div>{stale}'
            f'<div class="col g4 grow" style="padding:0 14px 10px;min-height:0;overflow:hidden">{body}</div>'
            f'<div class="row g8" style="padding:10px 14px;border-top:1px solid var(--hair)">{foot}</div></section>')


TAB_ROWS = (row("证据", on=True) + row("对话", keep=True) + row("代码", renamed="代码改动") + row("客户情况", "自己搭的") + row("回访日历", "客户回访")
            + row("执行日志") + row("发布"))
TAB_BODY = (TAB_ROWS + f'<div class="row g6 f13 lnk" style="padding:7px 4px">{I("plus",13,2.4)}加一个自己搭的标签</div>'
            + sec("还能放") + more("变更影响", "发布检查插件"))
NEW_TABS = [("证据", "4", 1), ("对话", "", 0), ("代码", "3", 0), ("客户情况", "", 0), ("回访日历", "", 0), ("执行日志", "", 0), ("发布", "", 0)]


def head(on="证据", ask=True, tabs=NEW_TABS):
    h = ticket_head(extra_right=f'<span class="f12 lnk row g4" style="margin-right:10px;white-space:nowrap;flex:none">{I("spark",12)}问 AI</span>' if ask else "")
    a, b = h.index('<div class="tab2">'), h.index("</div>", h.index('<div class="tab2">'))
    t = "".join(f'<span class="{"on" if n == on else ""}">{n}{" <b>" + c + "</b>" if c else ""}</span>' for n, c, _ in tabs)
    return (h[:a] + '<div class="tab2">' + t + h[b:]).replace('<span class="f12 lnk">打开', '<span class="f12 lnk" style="white-space:nowrap">打开')


def shot(t, h=104, tone="blue"):
    return (f'<div class="col g4" style="min-width:0;flex:1"><span style="display:flex;height:{h}px;border-radius:10px;align-items:center;justify-content:center;color:var(--text-3);border:1px solid var(--hair);background:linear-gradient(150deg,color-mix(in srgb,var(--{tone}) 16%,var(--glass-2)),var(--glass-2))">{I("image",24)}</span>'
            f'<span class="f11 t3 ell">{t}</span></div>')


def fld(name, control, note="", bad=False):
    n = f'<span class="f11" style="grid-column:2;color:var(--ink-{"red" if bad else "orange"})">{note}</span>' if note else ""
    return f'<div class="cc-ip-field"><span class="cc-uis-fk">{name}</span>{control}{n}</div>'


def fields(bad=False, ro=False, pick=False):
    if ro:
        t = lambda v: f'<span class="f13">{v}</span>'
        b = fld("严重程度", t("P1")) + fld("类型", t("Bug")) + fld("修复人", t("林某")) + '<div class="f12 t3" style="padding-top:4px">你在这个项目里没有「分配工单」的权限，只能看。</div>'
    else:
        b = (fld("严重程度", _dsel("P0", tone="blue"), "已经有人改成 P2，先看看再决定" if bad else "", bad) + fld("类型", _dsel("Bug")) + fld("修复人", _dsel("林某"))
             + fld("标签", '<span class="row g6"><span class="tag tg-n">审批 ×</span><span class="tag tg-n">大客户 ×</span><span class="f12 lnk">+ 加</span></span>')
             + f'<div class="row g8" style="padding-top:6px"><span class="f12 t3 grow">改了 1 项，还没保存</span><button class="cc-btn cc-btn-xs cc-btn-sec">不改了</button><button class="cc-btn cc-btn-xs cc-btn-pri">保存</button></div>')
    return u_sec("要填的", f'<div class="col">{b}</div>', pick=pick)


PICS = u_sec("原单带的图片", f'<div class="row g10">{shot("分组点了没反应.png")}{shot("控制台报错.png",tone="orange")}</div>', note="2 张")
SAME = u_sec("同一个客户的单", u_list([("TK-20861 审批单打印少一页", "审批中心 · 修复中"), ("TK-20790 撤回后状态错乱", "审批中心 · 已完成")]), u_link("看全部 5 张"), note="客户 · 华东制造")
LONG = u_sec("大客户怎么跟", '<div class="cc-uis-text">1. 先回客户「收到了」，当天给一个大概时间。\n2. 改完先在客户的测试账号上走一遍，再叫客户看。\n3. 上线后一周内回访一次，问还有没有别的地方卡。\n客户电话只在 Tita 原单里看，不要抄到这里。</div>', u_link("展开全部"))


def own_tab(**k):
    return f'<div class="cc-uis-page">{u_cols(fields(**k), PICS)}{u_cols(SAME, LONG)}</div>'


def evidence():
    r = lambda t, s, c, tone: (f'<div class="card" style="padding:12px 14px;flex:1;min-width:0"><div class="row g8" style="margin-bottom:8px"><span class="f13 w7 grow">{t}</span><span class="tag tg-{c}">{s}</span></div>{shot("第 2 轮 · 自动拍的", 150, tone)}</div>')
    return (f'<div class="col g12"><div class="row g12" style="align-items:stretch">{r("修之前", "复现到了", "o", "orange")}{r("修之后", "好了", "g", "green")}</div>'
            f'<div class="row g12" style="align-items:stretch">{r("分组展开", "通过", "g", "blue")}{r("手机宽度", "通过", "g", "blue")}</div></div>')


def main(inner, on, ask=False):
    return f'<main class="glass pn grow" style="min-width:0">{head(on, ask)}<div class="col g14 grow" style="padding:16px 22px;min-height:0;overflow:hidden;{_FADE_B}">{inner}</div></main>'


def rail():
    h = p_working()
    return h[h.rindex("<aside"):].replace("TK-20840", "TK-20871")


def p_edit():
    see = f'<div class="row g8 f12 t2" style="padding:8px 12px;border-radius:12px;background:var(--fill)">{I("eye",13)}<span class="grow">右边就是改完的样子，用的是你正开着的这张单。这里点按钮不会真的执行。</span></div>'
    return panel("标签", TAB_BODY) + main(see + evidence(), "证据") + rail()


def p_tab():
    return ticket_list() + main(own_tab(), "客户情况", True) + rail()


def p_build():
    gh = sec
    q = lambda n, s: f'<div class="col" style="gap:0;padding:4px 2px"><span class="f12 w6">{n}</span><span class="f11 t3">{s}</span></div>'
    new = lambda i, n: _part(i, n).replace("cc-uis-part", "cc-uis-part", 1)
    left = (f'<section class="glass pn" style="width:232px;flex:none;padding:14px 12px;gap:6px"><div class="row"><span class="f16 w7 grow">零件</span><span class="f12 t3">拖到中间</span></div>'
            f'{gh("排版")}{_part("layers","分栏")}{_part("list","分组")}{_part("file","卡片")}{gh("内容")}{_part("zap","数字格")}{_part("msg","一段话")}{_part("list","列表")}{_part("file","表格")}{_part("link","链接")}{_part("play","按钮")}'
            f'{new("edit","填字段")}{new("image","图片")}{new("book","长文字")}{gh("能查的数据")}{q("查工单","能按字段筛")}{q("查发布记录","自带 · 只读")}</section>')
    bar = (f'<div class="row g10" style="padding:12px 18px;border-bottom:1px solid var(--hair)"><span class="row g4 f13 t2">{I("chevl",15)}编辑页面</span><span style="width:1px;height:18px;background:var(--hair)"></span>'
           f'<span class="f15 w7">搭「客户情况」</span><span class="tag tg-o">草稿 · 没保存</span><span class="grow"></span><button class="cc-btn cc-btn-sm cc-btn-pri">搭好了</button></div>')
    canvas = f'<div class="cc-uis-page">{u_cols(fields(), PICS)}{u_cols(SAME.replace("is-fill", "is-fill cc-uis-pick", 1), LONG)}<div class="cc-uis-drop">{I("plus",13,2.4)}放到这里</div></div>'
    mid = (f'<main class="glass pn grow" style="min-width:0">{bar}<div class="col g14 grow" style="padding:16px 22px;min-height:0;overflow:hidden;{_FADE_B}">'
           f'<div class="row g10"><span class="f12 t3 grow">按 TK-20871 现查，和真的打开一样</span><span class="f12 t3">按谁看</span>{_dsel("自己", w=110)}<span class="cc-seg cc-seg-sm"><span class="on">电脑</span><span>手机</span></span></div>{canvas}</div>'
           f'<div class="row g8 f12" style="padding:10px 18px;border-top:1px solid var(--hair)"><span class="row g6" style="color:var(--ink-green)">{CK()}检查通过</span><span class="t3">· 4 张卡 · 1.6 KB</span></div></main>')
    right = aside(
        f'<div class="card" style="padding:12px 14px"><div class="mini">列表</div><div class="col g10">{_dfld("名字", _dinp("同一个客户的单", False), 60)}{_dfld("数从哪来", _dsel("查工单"), 60)}'
        f'{_dfld("按字段筛", _dsel("客户"), 60)}{_dfld("是", _dsel("和这张单一样"), 60)}{_dfld("状态", _dsel("不限"), 60)}{_dfld("显示几条", _dsel("5 条"), 60)}</div></div>',
        f'<div class="card" style="padding:12px 14px"><div class="mini">谁看都一样吗</div><div class="f12 t2" style="line-height:1.65">不一样。打开时按看的人能看到的单现查，这里不存内容。</div></div>',
        f'<div class="row g6 f12" style="padding:2px 4px;color:var(--ink-red)">{I("x",12,2.4)}删掉这一块</div>', w=300)
    return left + mid + right


def frag(on, body, stale=""):
    """状态板里的一块：只画名单，不画外壳"""
    return f'<div class="col g8" style="min-width:0">{where(on)}{stale}<div class="col g4">{body}</div></div>'


def warn(t, *b, tone="orange"):
    return S.note(t, tone) + (f'<div class="row g8">{"".join(b)}</div>' if b else "")


def undone(t, btn="撤回"):
    return f'<div class="row g8 f13" style="padding:9px 12px;border-radius:12px;background:var(--fill)"><span style="display:flex;color:var(--ink-green)">{I("check",14,2.8)}</span><span class="grow">{t}</span><span class="lnk f12">{btn}</span></div>'


def chip(t, ic="eye"):
    return f'<span class="tag tg-b" style="height:26px;gap:5px">{I(ic,12)}{t} ×</span>'


def pick(no, t, on=True):
    return f'<div class="row g8" style="padding:7px 9px;border-radius:10px;{"background:color-mix(in srgb,var(--blue) 12%,transparent)" if on else ""}">{S.ck(on)}<div class="col grow" style="min-width:0"><span class="f13 w6 ell">{t}</span><span class="f11 t3">{no}</span></div></div>'


def states():
    draft = S.card(S.head("页面草稿 · 简单一点", "还没换上", "layers"), f'<div class="col g4 f13"><span>去掉标签：执行日志、发布</span><span>去掉右栏：历史、环境</span><span class="t3">对话、等你做的事照样在</span></div>',
                   S.foot(S.btn("打开看看"), S.btn("就用这个", "pri")), tone="blue")
    return S.board(
        ("改按钮", "去掉只是不显示，权限和确认照旧", frag("按钮", row("记一次回访", "客户回访") + row("看原单", renamed="打开原单") + sec("还能放") + more("催一下客户", "客户回访")),
         '<div class="f12 t3">去掉以后，有权限的人照样能叫 AI 做，该确认的照样确认。</div>'),
        ("改右栏", "手机上是「工单信息」，顺序一样", frag("右栏", row("结果", keep=True) + row("和它一样的单") + row("用了什么") + row("值班电话", "团队区块") + sec("还能放") + more("历史", "自带"))),
        ("改列表", "每行最多多显示两样", frag("列表", sec("每行多显示") + row("来源") + row("备注") + f'<div class="col g8" style="padding-top:8px">{_dfld("怎么分组", _dsel("按等谁做"), 64)}{_dfld("默认看", _dsel("我的"), 64)}</div>')),
        ("两个人同时改", "后存的先看到提醒，不会盖掉", warn("王芳 3 分钟前存了第 5 版，你是在第 4 版上改的。", S.btn("看第 5 版"), S.btn("用我的，存成第 6 版")),
         '<div class="f12 t3">点「看第 5 版」，右边先换成她改的样子，你的草稿还在。</div>'),
        ("没存上", "写的还在", warn("网络断了，没存上。改的都还在，联网后再点一次保存。", S.btn("再试一次"), tone="red")),
        ("没权限", "「编辑页面」不出现；叫 AI 改也不行", S.me("把证据放到第一个"), S.ai("改不了：你没有「搭团队界面」的权限。可以请管理员王敏改，或者请她给你这个权限。")),
        ("说清楚的，直接改", "改好能撤回", S.me("把证据放到第一个，代码改动改叫代码"), undone("改好了，大家打开就是新的 · 第 5 版")),
        ("没说清的，先看草稿", "点了才换", S.me("帮我把这页弄简单点"), draft),
        ("卡片空的、出错、只能看", "一张出错，别的照常", u_cols(u_sec("原单带的图片", '<div class="cc-uis-empty">这张单没有带图片</div>'), u_sec("同一个客户的单", f'<div class="cc-uis-fail">{I("alert",15,2.2)}<span class="grow">没查出来</span><button class="cc-btn cc-btn-xs cc-btn-sec">重试</button></div>')), fields(ro=True)),
        ("填字段没存上", "哪一项不行，写在哪一项下面", fields(bad=True)),
        ("插件停用了", "位置留着，启用后还在原处", frag("标签", row("对话", keep=True) + row("证据") + f'<div class="cc-ip-row" style="opacity:.6">{GRIP}<span class="grow ell">回访日历</span><span class="f11" style="color:var(--ink-orange)">插件停用了，现在不显示</span><span class="cc-ip-x">{I("x",12,2.2)}</span></div>')),
        ("指着问 AI", "只带编号，内容按你的权限现查", pick("TK-20871 · 待审核", "审批中心：点分组卡住") + pick("TK-20861 · 修复中", "审批单打印少一页"),
         f'<div class="row g8"><span class="f12 t3 grow">选中 2 张</span><button class="cc-btn cc-btn-xs cc-btn-sec">取消</button><button class="cc-btn cc-btn-xs cc-btn-pri">{I("spark",12)}问 AI</button></div>',
         f'<div class="col g8" style="padding:10px 12px;border-radius:16px;border:1px solid var(--stroke)"><div class="row g6">{chip("选中的 2 张单","list")}{chip("TK-20871 · 证据")}</div><span class="f13">这两张是同一个原因吗？</span></div>'))


CSS = S.board_css(1150).replace("repeat(3,", "repeat(4,").replace("grid-auto-rows:minmax(0,1fr)", "grid-template-rows:310fr 305fr 405fr").replace("justify-content:center;gap:11px", "justify-content:flex-start;gap:11px") + ".cc-uis-fail{flex-wrap:wrap}.cc-uis-fail .grow{white-space:nowrap;min-width:max-content}"
for name, title, body in [("pc-ip-edit", "编辑页面", p_edit()), ("pc-ip-tab", "自己搭的标签", p_tab()), ("pc-ip-build", "搭一个标签", p_build())]:
    (OUT / f"{name}.html").write_text(page(title, "chat", body), encoding="utf-8")
(OUT / "pc-ip-states.html").write_text(board_page("编辑页面 · 各种状态", states(), CSS), encoding="utf-8")
print("→ pc-ip-edit / tab / build / states")
