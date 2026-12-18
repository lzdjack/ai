#!/usr/bin/env python3
"""AC9 团队同事收单分诊 · 移动端两板（01 §10.17）：
① 工单上的分诊卡：看建议、点「改」选负责人、没分诊成、提单人在手机上补充信息；
② 团队同事设置：开关与「直接生效 / 只出建议」只读（其余到电脑上改）、批准分诊规则、早报里的分诊数。
手机上的 JSON 界面由 App 自己画（apps/mobile），这里的样式和 PC 的 .cc-uis-* 对齐，只是改成上下排。
外壳复用 shell_m.py 的状态栏和 m.css 的 .phone / .nav / .cc-m-seg / .sheet / .dock2 / .grp / .ir。
用法：python3 scripts/gen-mobile-team-triage.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else "") + (f' style="{st}"' if st else "") + "></i>"


def phone(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav(back, title, right=None):
    r = f'<span class="nb2 glass">{I("more",18)}</span>' if right is None else (right or '<span aria-hidden="true"></span>')
    return f'<div class="nav"><span class="bk">{I("chevr",20,st="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{r}</div>'


def seg(items, on):
    return '<div class="cc-m-seg" style="margin-top:12px">' + "".join(f'<span{" class=\"on\"" if i == on else ""} style="padding:0 4px">{t}</span>' for i, t in enumerate(items)) + "</div>"


def head(title, tags, src="J"):
    ic = ('<span class="appic" style="width:40px;height:40px;border-radius:11px;font-size:16px;font-weight:800;background:linear-gradient(160deg,#4FA3FF,#1D6FE0)">J</span>' if src == "J"
          else f'<span class="appic" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",17,2.2)}</span>')
    return f'''<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start">{ic}
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">{title}</div><div class="row g6" style="margin-top:5px">{tags}</div></div></div>
  {seg(["对话", "改动", "证据", "日志", "发布"], 0)}
</div>'''


def flow(top, body, bottom=104):
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 4px,#000 24px);mask-image:linear-gradient(180deg,transparent 4px,#000 24px)">{body}</div>'


def lst(top, body):
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:40px;display:flex;flex-direction:column;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 28px);mask-image:linear-gradient(0deg,transparent 0,#000 28px)">{body}</div>'


def dock(hint="问这张单，或让 Bot 再做点什么…"):
    return f'<div class="dock2 glass"><div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">{hint}</span><span class="snd">{I("arrowup",15,2.4)}</span></div></div>'


TEAM_IC = f'<span style="width:26px;height:26px;border-radius:8px;background:linear-gradient(160deg,#5AD4C8,#1A9C9F);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("users",14,2.2)}</span>'


def tcard(title, note, *blocks, btn=True):
    b = f'<span style="height:28px;padding:0 10px;border-radius:999px;background:var(--glass-2);border:1px solid var(--border-ctl);display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:600;flex:none">{I("refresh",12,2.2)}重新分诊</span>' if btn else ""
    body = "".join(f'<div style="margin-top:10px">{x}</div>' for x in blocks)
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div class="row g8">{TEAM_IC}'
            f'<div class="col grow" style="min-width:0;gap:0"><span class="ell" style="font-size:15px;font-weight:700">{title}</span><span class="f11 t3 ell">{note}</span></div>{b}</div>{body}</div>')


def txt(t, c="var(--text-2)"):
    return f'<div style="font-size:14px;line-height:1.55;color:{c}">{t}</div>'


def pbtn(t, pri=False):
    st = "background:var(--btn-pri-bg);color:#fff;border:0" if pri else "background:var(--glass-2);border:1px solid var(--border-ctl)"
    return f'<span style="height:32px;min-width:52px;padding:0 12px;border-radius:999px;{st};display:inline-flex;align-items:center;justify-content:center;font-size:13px;font-weight:600;flex:none">{t}</span>'


def okt(t, c="var(--ink-green)"):
    return f'<span class="row g4" style="font-size:12.5px;color:{c};flex:none">{I("check",12,2.6)}{t}</span>'


def mfield(k, was, v, why, act):
    w = f'<span class="t3" style="font-weight:500">{was} → </span>' if was else ""
    return (f'<div style="padding:9px 0;border-top:1px solid var(--hair)"><div class="row g8"><span class="f12 t3" style="width:44px;flex:none;font-weight:600">{k}</span>'
            f'<span class="grow ell" style="font-size:14.5px;font-weight:700">{w}{v}</span>{act}</div>'
            f'<div class="f12 t2" style="margin:3px 0 0 52px;line-height:1.5">{why}</div></div>')


def fields(*rows):
    return f'<div style="padding:0 12px;border-radius:12px;background:var(--fill)">{"".join(rows).replace("border-top:1px solid var(--hair)", "", 1)}</div>'


ACT = f'<span class="row g6" style="flex:none">{pbtn("改")}{pbtn("采纳", True)}</span>'
TAGS_J = '<span class="tg tg-o">等负责人</span><span class="tg tg-n">P2 · OKR</span>'


def miss():
    chip = lambda t: f'<span class="tg tg-o">{t}</span>'
    return (f'<div style="padding:10px 12px;border-radius:12px;background:color-mix(in srgb,var(--orange) 9%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 26%,transparent)">'
            f'<div class="f13 w7">还缺 2 项信息</div><div class="row g6" style="margin-top:6px;flex-wrap:wrap">{chip("用的账号或角色")}{chip("出现的环境和版本")}</div>'
            f'<div class="f12 t2" style="margin-top:6px">15:00 已在 Jira 原单留言问王某 · 等回复</div></div>')


def m_card():
    c = tcard("团队同事 · 分诊", "照「收单分诊」v1 · 14:59",
              txt("像是对齐后父目标缓存没刷新，和上月修过的 OKR-3188 很像。"),
              fields(mfield("优先级", "P2", "P1", "原单说「全公司都在用」", ACT),
                     mfield("负责人", "待指定", "周某", "修过相似的 OKR-3188 · 手上 1 张", ACT),
                     mfield("标签", "", "前端 · 数据刷新", "按设置直接写上", okt("已写上", "var(--text-3)"))),
              f'<div class="row g8" style="font-size:13px"><span class="t3 grow">可能重复：<span class="lnk">OKR-3188</span> 子目标移动后父目标进度不变</span></div>',
              miss())
    inner = f'''{nav("工单", "OKR-3320")}{head("目标对齐后父目标不更新", TAGS_J)}
{flow(214, f"""<div class="dv" style="margin:0"><span>14:58 从 Jira 收进来</span></div>{c}""")}
{dock()}'''
    return phone(inner)


def m_pick():
    c = tcard("团队同事 · 分诊", "照「收单分诊」v1 · 14:59",
              fields(mfield("负责人", "待指定", "周某", "上月修过相似的 OKR-3188", ACT)))
    bg = f'''{nav("工单", "OKR-3320")}{head("目标对齐后父目标不更新", TAGS_J)}{flow(214, c)}'''

    def cand(av, gr, n, d, on=False, tip=""):
        t = f'<span class="tg tg-t" style="height:18px;font-size:10.5px;padding:0 6px">{tip}</span>' if tip else ""
        return (f'<div class="ir" style="min-height:58px"><span class="av2" style="width:34px;height:34px;font-size:11px;background:linear-gradient(150deg,{gr})">{av}</span>'
                f'<div class="col grow" style="gap:1px;min-width:0"><span class="row g6"><span class="f14 w6">{n}</span>{t}</span><span class="f12 t3 ell">{d}</span></div>'
                f'<span class="cc-m-radio{" is-checked" if on else ""}"></span></div>')
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">换一个负责人</span><span class="f14 t3">取消</span></div>
  <div class="f12 t3" style="margin-top:2px">候选是系统按以前修过的单和手上的单算的</div>
  <div class="grp glass" style="margin-top:12px">
    {cand("周", "#B5E3A0,#5FB84A", "周某", "修过 OKR-3188 · 手上 1 张", tip="建议")}
    {cand("林", "#7FB2FF,#4C7DF0", "林某", "OKR 负责人 · 手上 3 张", on=True)}
    {cand("陈", "#F7C77F,#E8963C", "陈晨", "前端 · 手上 0 张")}
    <div class="ir">{I("search",15,st="color:var(--text-3)")}<span class="grow t3 f14">搜索其他成员</span></div>
  </div>
  <div class="row g8" style="margin-top:12px;min-height:var(--m-row-h)"><span class="cc-m-checkbox"></span><span class="f14 grow">这类单以后都这样分，提一条分诊规则</span></div>
  <button class="bigbtn" style="margin-top:8px;background:var(--btn-pri-bg);color:#fff">{I("check",16,2.6)}交给林某</button>
  <div class="f11 t3" style="text-align:center;margin-top:8px">只改这张单 · 通知林某，以他的身份开修</div>
</div>'''
    return phone(bg, sheet)


def m_fail():
    c1 = tcard("团队同事 · 没分诊成", "14:59 · 重试了 3 次",
               txt("模型服务连不上。单子照常走收单流程，第 1 轮没有等它。", "var(--ink-red)"),
               f'<div class="row g8">{pbtn(I("refresh",12,2.2) + " 重新分诊", True)}<span class="f12 t3">好了以后可以再分一次</span></div>', btn=False)
    c2 = (f'<div class="card2 row g8" style="padding:11px 14px"><span class="f14 w7">第 1 轮</span><span class="f12 t2 grow ell">没等分诊 · 林某的 AI 同事在修</span><span class="tg tg-t">修复中</span></div>')
    tags = '<span class="tg tg-t">修复中</span><span class="tg tg-n">P2 · OKR</span>'
    inner = f'''{nav("工单", "OKR-3319")}{head("目标导出成 Excel 中文乱码", tags)}
{flow(214, f"""<div class="dv" style="margin:0"><span>14:58 从 Jira 收进来 · 负责人 林某</span></div>{c1}{c2}""")}
{dock()}'''
    return phone(inner)


def m_ask():
    q = lambda n, t, body, hint="": (f'<div style="margin-top:2px"><div class="f14 w6" style="line-height:1.45">{n}. {t}</div>'
                                     + (f'<div class="f12 t3" style="margin-top:2px">{hint}</div>' if hint else "") + f'<div style="margin-top:6px">{body}</div></div>')
    ta = '<div class="cc-m-textarea" style="height:76px;font-size:14px;color:var(--text)">考勤 → 月度报表 → 选 11 月 → 导出，Excel 少了「加班时长」</div>'
    sel = f'<div class="cc-m-select" style="font-size:14px"><span class="grow">考勤管理员（kq_admin01）</span>{I("chevd",14)}</div>'
    c = tcard("团队同事 · 想请你补充 2 项", "15:00 · 发给你",
              txt("为了尽快修好，还需要你补充下面两项。"),
              q(1, "能说一下从哪个页面开始、点了什么、看到了什么吗？", ta),
              q(2, "用的是哪个账号或角色？", sel, "测试环境登记过的账号里选，没有就写上"),
              f'<div class="row g8"><span class="grow f12 t3">不知道可以跳过</span>{pbtn("跳过")}{pbtn(I("send",13,2.2) + " 提交", True)}</div>', btn=False)
    tags = '<span class="tg tg-o">等你补充</span><span class="tg tg-n">P2 · 考勤</span>'
    inner = f'''{nav("工单", "M-206")}{head("导出的考勤表少了一列", tags, src="M")}
{flow(214, c)}
{dock("补充别的情况…")}'''
    return phone(inner)


# ---------- 板二：团队同事设置 ----------
def T(on, lock=False):
    return f'<span class="row g4 f12 t3" style="flex:none">{I("lock",12)}一直开着</span>' if lock else f'<span class="tgl{" on" if on else ""}"></span>'


def m_team():
    def mode(t, v, c="var(--text-3)"):
        return f'<div class="ir"><span class="grow f14">{t}</span><em style="color:{c}">{v}</em></div>'
    inner = f'''{nav("全局 AI", "团队同事", "")}
{lst(100, f"""
  <div class="grp glass">
    <div class="ir" style="min-height:64px"><span style="width:40px;height:40px;border-radius:12px;background:linear-gradient(160deg,#5AD4C8,#1A9C9F);color:#fff;display:flex;align-items:center;justify-content:center;flex:none">{I("users",20,2.2)}</span>
      <div class="col grow" style="min-width:0;gap:1px"><span class="f15 w7">团队同事</span><span class="f12 t3 ell">整个空间一个 · 收单后分诊</span></div>{T(True)}</div>
  </div>
  <div class="grp glass">
    <div class="ir"><span class="ii" style="background:linear-gradient(160deg,#FFB84D,#FF8A00)">{I("flag",15,2)}</span><span class="grow f14">分诊规则</span><span class="tg tg-o" style="height:20px">1 条等批准</span><em>{I("chevr",14)}</em></div>
  </div>
  <div class="gh" style="padding-top:6px">它能做什么</div>
  <div class="grp glass">
    <div class="ir"><span class="grow f14">读工作项</span>{T(True, True)}</div>
    <div class="ir"><span class="grow f14">写分诊卡</span>{T(True, True)}</div>
    <div class="ir"><span class="grow f14">问提单人</span>{T(True)}</div>
  </div>
  <div class="gh" style="padding-top:6px">分诊结果怎么用</div>
  <div class="grp glass">
    {mode("标签", "直接生效", "var(--ink-green)")}{mode("类型", "只出建议")}{mode("优先级", "只出建议")}{mode("项目", "只出建议")}{mode("负责人", "只出建议")}
  </div>
  <div class="f12 t3" style="padding:0 4px;line-height:1.55">问法、限额、模型和 Skill 到电脑上改。</div>
""")}'''
    return phone(inner)


def m_rules():
    def rule(t, who):
        return f'<div class="ir" style="min-height:62px;align-items:center"><div class="col grow" style="min-width:0;gap:2px;padding:8px 0"><span class="f14" style="line-height:1.4">{t}</span><span class="f12 t3 ell">{who}</span></div><span class="f13 lnk" style="flex:none">停用</span></div>'
    inner = f'''{nav("团队同事", "分诊规则", "")}
{lst(100, f"""
  <div class="gh" style="padding-top:2px">等你批准<span>1</span></div>
  <div class="dcard" style="margin:0;padding:13px 14px;border-color:color-mix(in srgb,var(--orange) 40%,var(--stroke))">
    <div class="f14 w6" style="line-height:1.5">原单写了「全公司」「所有人」这类影响面大的，优先级至少 P1</div>
    <div class="f12 t3" style="margin-top:4px;line-height:1.5">陈晨 今天 15:05 提的 · 从 OKR-3324 来（建议 P2，他改成了 P1）</div>
    <div class="row g10" style="margin-top:12px"><button class="cc-m-btn cc-m-btn-sec" style="flex:1">不批</button><button class="cc-m-btn cc-m-btn-pri" style="flex:1.4">{I("check",15,2.6)}批准</button></div>
  </div>
  <div class="gh">在用<span>4</span></div>
  <div class="grp glass">
    {rule("涉及金额、支付、报销的，优先级至少 P1", "林某 批准 · 这周用上 6 次")}
    {rule("登录、权限相关的单，标签加「权限」", "林某 批准 · 这周用上 3 次")}
    {rule("原单只有一句话、没有步骤的，一定问复现步骤", "林某 · 这周用上 9 次")}
  </div>
  <div class="f12 t3" style="padding:0 4px;line-height:1.55">批准后从下一张单开始用；规则只给团队同事分诊用，不进任何人的 AI 记忆。</div>
""")}'''
    return phone(inner)


def m_brief():
    stat = lambda n, l, c="var(--text)": f'<div class="col" style="flex:1;min-width:0;gap:2px;padding:10px 12px;border-radius:12px;background:var(--fill)"><span style="font-size:20px;font-weight:700;color:{c}">{n}</span><span class="f12 t3 ell">{l}</span></div>'
    row = lambda a, b, c="var(--text)": f'<div class="col" style="min-height:44px;justify-content:center;padding:6px 0;gap:1px"><span class="ell" style="font-size:14px;color:{c}">{a}</span><span class="f12 t3 ell">{b}</span></div>'
    card = (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div class="row g8"><span style="width:26px;height:26px;border-radius:8px;background:var(--fill);color:var(--text-2);display:inline-flex;align-items:center;justify-content:center;flex:none">{I("clock",14)}</span>'
            f'<span class="grow ell" style="font-size:15px;font-weight:700">早报 · 收单</span><span class="f12 t3">照 Skill「早报」</span></div>'
            f'<div class="row g8" style="margin-top:10px">{stat(12, "昨天进的单")}{stat(11, "分诊了")}{stat(2, "分诊没把握", "var(--ink-orange)")}</div>'
            f'<div style="margin-top:10px;font-size:14px;line-height:1.55;color:var(--text-2)">没把握的两张都缺复现步骤，已经问提单人了。</div>'
            f'<div style="margin-top:10px;padding:2px 12px;border-radius:12px;background:var(--fill)">{row("KQ-120 考勤月报少一列", "问了提单人 · 等回复", "var(--ink-orange)")}<div style="height:1px;background:var(--hair)"></div>{row("OKR-3319 目标导出乱码", "没分诊成 · 模型连不上", "var(--ink-red)")}</div></div>')
    inner = f'''<div class="pad">
  <div class="row" style="margin-top:6px"><div class="grow"><div class="cap">主对话 · 电脑上也能接着聊</div><div class="lgt">AI 同事</div></div><span class="nb2 glass">{I("msg",17)}</span></div>
</div>
{flow(112, f"""<div class="col" style="align-items:flex-end;gap:4px"><span class="ubub">昨天收单分诊得怎么样？</span><span class="f11 t3">09:02</span></div>{card}""")}
<div class="aicmp glass" style="bottom:34px"><span class="grow t3 ell">跟 AI 同事说：查单、改代码…</span>{I("paperclip",17,st="color:var(--text-3)")}<span class="snd ai">{I("arrowup",15,2.4)}</span></div>'''
    return phone(inner)


BOARDS = {
    "triage": ("移动端 · 工单 · 团队同事分诊卡", [
        (m_card, "分诊卡", "建议一行一条，采纳或改；缺的信息写已经问了谁"),
        (m_pick, "点「改」换负责人", "候选是系统算的；可以顺手提一条规则"),
        (m_fail, "没分诊成", "写清原因；单子照常走，第 1 轮不等它"),
        (m_ask, "提单人补充信息", "问法固定，只问缺的几项；提交后自动重新分诊")]),
    "team-agent": ("移动端 · 设置 · 团队同事", [
        (m_team, "团队同事", "开关、它能做什么；怎么用只能看，到电脑上改"),
        (m_rules, "分诊规则", "手机上可以批准和停用"),
        (m_brief, "问自己的 AI 同事", "早报里多了分诊了几张、没把握的几张")]),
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
