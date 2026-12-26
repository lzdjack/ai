#!/usr/bin/env python3
"""手机「设置」里只看的四页（01 §10.14）：来源采集、连接器、项目、全局 AI。能点的只有「立即采集」，要改的到电脑上改。
外壳复用 shell_m.py，控件用组件库 .cc-m-*。
用法：python3 scripts/gen-mobile-settings-pages.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402

GREEN, RED, ORANGE, MUTED, TEXT = "var(--ink-green)", "var(--ink-red)", "var(--ink-orange)", "var(--text-3)", "var(--text)"


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else '') + (f' style="{st}"' if st else '') + '></i>'


def phone(back, title, body, dock=""):
    nav = (f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{back}</span>'
           f'<span style="text-align:center;font-weight:600;font-size:15px;white-space:nowrap">{title}</span><span aria-hidden="true"></span></div>')
    return f'<div class="phone"><div class="scr">{status}{nav}<div class="pad" style="position:absolute;left:0;right:0;top:100px;bottom:26px;padding-top:4px;overflow:hidden;-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 36px);mask-image:linear-gradient(0deg,transparent 0,#000 36px)">{body}</div>{dock}<div class="home"></div></div></div>'


def kv(k, v, c=TEXT, mono=False, more=False):
    f = ";font-family:ui-monospace,Menlo,monospace;font-weight:500" if mono else ""
    return (f'<div class="row g12" style="min-height:var(--m-row-h)"><span class="f13 t2" style="flex:none">{k}</span>'
            f'<span class="f13 w6 ell grow" style="text-align:right;color:{c}{f}">{v}</span>{I("chevr",14,st="color:var(--text-3)") if more else ""}</div>')


def two(a, b, right="", dot=None, more=False, mono=False):
    """一行两行字：上面是名字，下面是说明。"""
    d = f'<span style="width:8px;height:8px;border-radius:50%;background:{dot};flex:none"></span>' if dot else ""
    s = f'<span class="f12 t3" style="line-height:1.5{";font-family:ui-monospace,Menlo,monospace" if mono else ""}">{b}</span>' if b else ""
    return (f'<div class="row g10" style="min-height:52px;padding:8px 0">{d}<div class="col grow" style="min-width:0;gap:2px"><span class="f14 w6 ell">{a}</span>{s}</div>'
            f'{right}{I("chevr",14,st="color:var(--text-3)") if more else ""}</div>')


def card(*rows):
    line = '<div style="height:1px;background:var(--hair)"></div>'
    return f'<div class="card2" style="margin:0;padding:2px 14px">{line.join(rows)}</div>'


def gh(t, note=""):
    return f'<div class="gh">{t}{f"<em style=&quot;color:var(--text-3);font-weight:500&quot;>{note}</em>".replace("&quot;", chr(34)) if note else ""}</div>'


def foot(t):
    return f'<div class="f12 t3" style="padding:12px 6px 0;line-height:1.55">{t}</div>'


def tag(t, tone):
    return f'<span class="tag tg-{tone}">{t}</span>'


def val(t, c):
    return f'<span class="f13 w6" style="color:{c};flex:none">{t}</span>'


def button(t, ic="refresh"):
    return f'<div class="dock2 glass"><div class="cc-m-btn cc-m-btn-pri" style="width:100%">{I(ic,16,2.2)}{t}</div></div>'


RULES = gh("各项目收哪些单") + card(two("考勤", "KQ · 进入「待修复」"), two("目标管理", "OKR · 进入「待修复」 · 产品线是目标"))
SRC_FOOT = foot("更新令牌、改收单规则，到电脑上做。")

source_ok = phone("设置", "公司 Jira", card(
    kv("状态", "正常", GREEN), kv("最近成功", "2 分钟前 · 收到 3 张"), kv("多久采一次", "每 5 分钟"),
    kv("地址", "jira.company.com", mono=True), kv("接入令牌", "••••7f2c", mono=True)) + RULES + SRC_FOOT, button("立即采集"))
source_bad = phone("设置", "公司 Jira", card(
    kv("状态", "采集失败", RED), kv("最近成功", "已断 42 分钟", RED), kv("自动重试", "3 次都失败 · 下次 14:32"),
    kv("多久采一次", "每 5 分钟"), kv("地址", "jira.company.com", mono=True), kv("接入令牌", "••••7f2c", mono=True))
    + f'<div style="margin-top:10px;padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--red) 7%,transparent)"><div class="f13 w6" style="color:{RED}">接入令牌失效了</div><div class="f12 t2" style="margin-top:4px;font-family:ui-monospace,Menlo,monospace;line-height:1.5">14:27 HTTP 401 Unauthorized</div></div>'
    + RULES + SRC_FOOT, button("立即重试"))


def conn(name, addr, t, tone, detail, ft, bad=False, more=False):
    return (f'<div style="padding:12px 0"><div class="row g8"><span class="f14 w6 ell grow">{name}</span>{tag(t, tone)}{I("chevr",14,st="color:var(--text-3)") if more else ""}</div>'
            f'<div class="f12 t3 ell" style="margin-top:2px;font-family:ui-monospace,Menlo,monospace">{addr}</div>'
            f'<div class="f12 {"" if bad else "t2"}" style="margin-top:6px;line-height:1.5{";color:" + RED if bad else ""}">{detail}</div><div class="f12 t3" style="margin-top:2px">{ft}</div></div>')


connectors = phone("设置", "连接器",
    gh("代码存储") + card(conn("公司 GitLab", "gitlab.company.com", "鉴权通过", "g", "令牌 ••••a91d · 读写分支、不合入主干 · 6 个仓库", "已关联 3 个项目"))
    + gh("工单平台") + card(conn("公司 Jira", "jira.company.com", "令牌已过期", "r", "已断 42 分钟（恢复后补收）", "更新令牌后自动恢复", bad=True, more=True),
                         conn("公司 Tita", "tita.company.com", "鉴权通过", "g", "只读采集 · 每 5 分钟同步 · 2 条收单规则", "2 分钟前正常同步", more=True))
    + gh("发布与通知") + card(conn("测试环境发布", "deploy.company.com", "已停用", "n", "停用后不再采集，也不能用来发布", "还没有项目使用"))
    + foot("加连接器、更新令牌，到电脑上做。"))

projects = phone("设置", "项目", card(
    two("考勤", "", val("已就绪", GREEN), "var(--green)", more=True),
    two("目标管理", "", val("差 1 项", ORANGE), "var(--orange)", more=True),
    two("绩效", "", val("未开始", MUTED), "var(--text-3)", more=True)) + foot("新建项目，到电脑上做。"))
ok = f'<span style="color:{GREEN};flex:none">{I("check",16,2.6)}</span>'
project = phone("项目", "目标管理",
    '<div class="card2" style="margin:0;padding:14px"><div class="f15 w7" style="line-height:1.4">还差 1 项必需条件，Bot 还修不了 目标管理 的单</div><div class="f13 t2" style="margin-top:4px;line-height:1.5">要在页面上验证，但还没登记测试环境</div></div>'
    + gh("开工条件") + card(two("代码来源与读写权限", "已接入可写仓库", ok), two("安装依赖与构建", "构建命令已就绪", ok),
                       two("环境", "要在页面上验证，但还没登记测试环境", val("缺", ORANGE)), two("发布执行器", "当前流程没有发布段，可不登记发布执行器", val("可选", MUTED)))
    + gh("仓库", "2 个") + card(two("web/okr", "main · pnpm build", tag("可修改", "b"), mono=True), two("web/shared-ui", "main", tag("仅查看", "n"), mono=True))
    + foot("加仓库、环境和账号，改流程和发布配置，到电脑上做。"))

ai = phone("设置", "全局 AI",
    gh("连接") + card(kv("状态", "已连通 · 10:20 试过，1.2 秒", GREEN), kv("主力模型", "gpt-6.2-mini", mono=True), kv("看截图", "已打开"),
                    kv("连接方式", "OpenAI 兼容网关"), kv("访问令牌", "••••c03e", mono=True))
    + gh("Bot 可以自己做的事") + card(kv("复现问题", "已打开", GREEN), kv("改代码、提交到修复分支", "一直开着"), kv("提 MR 到测试分支", "一直开着"),
                              kv("发到测试环境", "要人点", MUTED), kv("发到正式环境", "要人点", MUTED))
    + gh("一次修复的上限") + card(kv("最长时间（分钟）", "60"), kv("最多请求模型（次）", "200"), kv("执行失败自动重跑（次）", "1"))
    + gh("运行情况") + card(kv("在线的 Bot", "2 个"), kv("今天调用", "318 次")))

BOARDS = {
    "m-set-sources": ("移动端 · 设置 · 来源采集和连接器", [
        (source_ok, "来源采集 · 正常", "从「设置 → 收单」点进来"),
        (source_bad, "来源采集 · 采集失败", "断了多久、几点再试、原因"),
        (connectors, "连接器", "工单平台点开是来源采集")]),
    "m-set-projects-ai": ("移动端 · 设置 · 项目和全局 AI", [
        (projects, "项目", "每个项目差几项才能开工"),
        (project, "项目 · 差一项", "四项开工条件和仓库"),
        (ai, "全局 AI", "往下还有上限和运行情况")]),
}
for key, (title, phones) in BOARDS.items():
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in phones)
    (OUT / f"{key}.html").write_text(f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:1430px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>''', encoding="utf-8")
    print("→", OUT / f"{key}.html")
