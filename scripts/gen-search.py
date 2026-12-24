#!/usr/bin/env python3
"""TS1 顶栏搜索（06 §18，01 §10.23）：PC 两张。
① 工作台上搜「导出」，结果面板挂在搜索框下面；② 各种状态（4 格）：刚点开 / 搜编号 / 没搜到 / 没搜出来。
外壳复用 shell_pc.py，面板用 tokens/components.css 的 .cc-find*。
用法：python3 scripts/gen-search.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, page, board_page  # noqa: E402
from pages_pc import p_evidence  # noqa: E402

FOCUS = "border-color:var(--focus-ring)!important;box-shadow:0 0 0 3px var(--focus-halo)!important;background:var(--glass-elev)!important"


def box(text, w="440px", style=""):
    val = f'<span class="f13 grow" style="color:var(--text)">{text}<span style="border-left:1.5px solid var(--blue);margin-left:1px"></span></span>' if text else \
        '<span class="f13 grow"><span style="border-left:1.5px solid var(--blue);margin-right:2px"></span>搜索工单、MR、发布记录</span>'
    end = f'<span style="display:flex">{I("x",13,2.2)}</span>' if text else '<span class="kbd" style="border-color:var(--hair)">⌘F</span>'
    return f'<div class="tsearch" style="width:{w};flex:none;{FOCUS};{style}">{I("search",15)}{val}{end}</div>'


KIND = {"tk": ("inbox", ""), "mr": ("branch", " is-mr"), "rel": ("rocket", " is-release")}


def row(kind, title, sub, at, on=False, quote=""):
    ic, cls = KIND[kind]
    q = f'<span class="cc-find-s is-quote">{quote}</span>' if quote else ""
    return (f'<div class="cc-menu-item cc-find-row{" is-selected" if on else ""}"><span class="cc-find-ic{cls}">{I(ic,15)}</span>'
            f'<span class="grow" style="min-width:0"><span class="cc-find-t">{title}</span>{q}<span class="cc-find-s">{sub}</span></span><span class="cc-find-at">{at}</span></div>')


def group(name, more, *rows):
    m = "<span>只列出前 6 条，多输几个字再找</span>" if more else ""
    return f'<div class="cc-find-h"><span>{name}</span>{m}</div>' + "".join(rows)


FOOT = '<div class="cc-find-f"><span>↑ ↓ 选择</span><span>回车 打开</span><span>Esc 关闭</span></div>'


def panel(body, style="", foot=True):
    return f'<div class="cc-menu cc-find" style="{style}">{body}{FOOT if foot else ""}</div>'


def lst(*groups):
    return f'<div class="cc-find-list">{"".join(groups)}</div>'


def note(title, sub, more=""):
    return f'<div class="cc-find-note"><b>{title}</b><span>{sub}</span>{more}</div>'


HIT = "<mark>导出</mark>"
RESULTS = lst(
    group("工单", False,
          row("tk", f"考勤{HIT}部门名乱码", "M-96 · OKR-412 · 修复中 · 第 1 轮 · 考勤", "12 分钟前", True),
          row("tk", f"审批列表{HIT}后少了两列", "M-71 · 修复完成 · 审批中心", "1 天前"),
          row("tk", "报表页加载很慢", "M-88 · 待审核 · 第 2 轮 · 数据报表", "2 小时前",
              quote=f"原单里写着：…点了{HIT}以后要等半分钟，页面也不能动…")),
    group("合并请求", False,
          row("mr", f"!42 · 审批列表{HIT}后少了两列", "M-71 · 已合并 · fix/M-71 → master · fe/approval-web", "1 天前")),
    group("发布记录", False,
          row("rel", f"R-18 · 审批列表{HIT}后少了两列", "M-71 · 正式环境 · 已发布 · 2.18.0 · fe/approval-web", "1 天前"),
          row("rel", f"R-17 · 审批列表{HIT}后少了两列", "M-71 · 测试环境 · 已发布 · 2.18.0-test.3 · fe/approval-web", "2 天前")),
)


def main():
    # 搜索框的位置和顶栏里那个一样：品牌区 330 + 间隔 16，右边 560 + 26 + 间隔 16，中间居中
    left = "calc((100% + 330px + 16px - 560px - 26px - 16px)/2)"
    ov = f'''<!--OVERLAY--><div style="position:absolute;left:{left};top:14px;transform:translateX(-50%);z-index:60">{box("导出")}
  {panel(RESULTS, "position:absolute;top:44px;left:50%;transform:translateX(-50%)")}</div>'''
    return p_evidence() + ov


CSS = '''.root{height:900px;padding:26px 34px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:478px 1fr;gap:22px 26px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:10px;min-width:0;min-height:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;padding:22px;display:flex;flex-direction:column;align-items:center;gap:8px}'''


def tile(no, name, when, q, body, foot=True):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{box(q)}{panel(body, foot=foot)}</section></div>')


def states():
    by_no = lst(
        group("工单", False, row("tk", "审批列表导出后少了两列", "<mark>M-71</mark> · 修复完成 · 审批中心", "1 天前", True)),
        group("合并请求", False, row("mr", "!42 · 审批列表导出后少了两列", "<mark>M-71</mark> · 已合并 · fix/<mark>M-71</mark> → master · fe/approval-web", "1 天前")),
        group("发布记录", False, row("rel", "R-18 · 审批列表导出后少了两列", "<mark>M-71</mark> · 正式环境 · 已发布 · 2.18.0 · fe/approval-web", "1 天前")))
    retry = '<button class="cc-btn cc-btn-sm cc-btn-sec" style="margin-top:6px">重试</button>'
    return '<div class="sg">' + "".join([
        tile(1, "刚点开", "还没输入", "", note("想找什么？", "工单号、标题、原单里的字<br>合并请求编号、分支名<br>发布编号、版本号、环境名"), False),
        tile(2, "搜编号", "编号完全一样的排第一", "M-71", by_no),
        tile(3, "没搜到", "没有这样的单，或者看不到，说法一样", "补卡失败", note("没有找到「补卡失败」", "工单、合并请求、发布记录里都没有。换个词，或者少输几个字再试。"), False),
        tile(4, "没搜出来", "网络断了或服务器出错", "导出", note("没搜出来", "网络不通，或者服务器暂时没有回应。", retry), False),
    ]) + "</div>"


# 点开以后顶栏里原来那个框让位给输入框，不留着透出旧字
TOP = '<div class="glass tsearch">'
html = page("顶栏搜索", "chat", main())
assert TOP in html
(OUT / "pc-search.html").write_text(html.replace(TOP, '<div class="glass tsearch" style="visibility:hidden">', 1), encoding="utf-8")
(OUT / "pc-search-states.html").write_text(board_page("顶栏搜索 · 各种状态", states(), CSS), encoding="utf-8")
print("→ pc-search / pc-search-states")
