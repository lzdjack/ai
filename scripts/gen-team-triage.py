#!/usr/bin/env python3
"""AC9 团队同事收单分诊（06 §16.18、§16.19 suggestion / form 场合；01 §10.17）：PC 六张。
① 工单页上的分诊卡（缺修复人、缺信息的 Jira 单）；② 分诊卡的各种状态；③ 补充信息请求（成员在云匠里填 / 留言到原单）；
④ 设置 → 全局 AI → 团队同事；⑤ 同一页往下：缺信息时怎么问、分诊规则；⑥ 「照哪份 Skill」的选择弹窗和几种状态。
卡上的零件用 tokens/components.css 第 12、12.2、12.3 节的 .cc-uis-*，和产品渲染器同一套类。
外壳复用 shell_pc.py（顶栏、Dock、工单列表、工单头、输入框）和 pages_pc.py 的设置左栏、右栏。
用法：python3 scripts/gen-team-triage.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, ticket_list, ticket_head, composer, page, board_page  # noqa: E402
from pages_pc import aside, _aiset_left  # noqa: E402

XS = 'class="cc-btn cc-btn-xs'
TEAM = f'<span class="cc-avatar-team">{I("users",15,2.2)}</span>'


# ---------- 卡上的零件 ----------
def hd(note="照「收单分诊」v1 · 14:59", btn=True, title="团队同事 · 分诊"):
    b = f'<button {XS} cc-btn-glass" style="flex:none">{I("refresh",12,2.2)}重新分诊</button>' if btn else ""
    return (f'<div class="cc-uis-hd"><span class="cc-uis-ic is-team">{I("users",13,2.2)}</span>'
            f'<span class="cc-uis-title">{title}</span><span class="cc-uis-note">{note}</span>{b}</div>')


def text(t, tone=""):
    return f'<div class="cc-uis-text{" is-" + tone if tone else ""}">{t}</div>'


ADOPT = f'<button {XS} cc-btn-pri">采纳</button><button {XS} cc-btn-glass">改</button>'


def same(t="不用改"):
    return f'<span class="cc-uis-done is-ok">{I("check",12,2.6)}{t}</span>'


def done(t):
    return f'<span class="cc-uis-done">{I("check",12,2.6)}{t}</span>'


def field(k, v, why, act, was=None, low=False):
    w = f'<span class="cc-uis-was">{was}</span><span class="cc-uis-was">→</span>' if was else ""
    lw = '<span class="cc-uis-low">不太确定</span>' if low else ""
    return (f'<div class="cc-uis-field"><span class="cc-uis-fk">{k}</span><span class="cc-uis-fv">{w}<b>{v}</b>{lw}</span>'
            f'<span class="cc-uis-why">{why}</span><span class="cc-uis-fa">{act}</span></div>')


def fields(*rows):
    return f'<div class="cc-uis-fields">{"".join(rows)}</div>'


def dup_list(rows, title="可能重复的单"):
    body = "".join(f'<div class="cc-uis-row"><span class="cc-uis-row-t"><button class="cc-uis-open"><span class="mono">{a}</span> {b}</button><span>{c}</span></span></div>' for a, b, c in rows)
    return f'<div class="col g6"><span class="cc-uis-sub">{title}</span><div class="cc-uis-list">{body}</div></div>'


def chip(t):
    return f'<span class="tag tg-o" style="height:22px;padding:0 8px">{t}</span>'


def missing(keys, line):
    return (f'<div class="cc-uis-miss"><div class="row g8"><span class="f13 w7 grow">还缺 {len(keys)} 项信息</span></div>'
            f'<div class="cc-uis-chips">{"".join(chip(k) for k in keys)}</div><div class="f12 t2">{line}</div></div>')


def foot(t):
    return f'<div class="cc-uis-foot">{I("shield",12)}<span class="grow">{t}</span></div>'


def card(*blocks, w="100%", st=""):
    return f'<div class="cc-card cc-uis" style="width:{w};{st}">{"".join(blocks)}</div>'


def in_chat(c):
    return f'<div class="row g10" style="align-items:flex-start">{TEAM}{c}</div>'


F_PRI = lambda act=ADOPT: field("优先级", "P1", '原单说<q>全公司都在用</q>，影响面大', act, was="P2")
F_OWN = lambda act=ADOPT: field("负责人", "周某", '修过相似的 <span class="lnk">OKR-3188</span> · 手上 1 张', act, was="待指定")
F_PRJ = field("项目", "OKR", "和收单规则一致", same())
F_KND = field("类型", "Bug", "说的是已有功能不对，不是要新功能", same())
F_TAG = field("标签", "前端 · 数据刷新", "按设置直接写上", f'{done("已写上")}<span class="f12 lnk">撤销</span>')
DUPS = [("OKR-3188", "子目标移动后父目标进度不变", "11-30 已修复 · 改的是同一处父目标缓存，可能是同一个问题")]
MISS = ["用的账号或角色", "出现的环境和版本"]
MISS_LINE = f'15:00 已在 Jira 原单留言问提单人 王某 · 等回复 · <span class="lnk">看留言</span>'


def full_card():
    return card(
        hd(),
        text("像是对齐后父目标的缓存没刷新，和上月修过的 OKR-3188 很像。建议提到 P1、交给周某。"),
        fields(F_PRI(), F_OWN(), F_PRJ, F_KND, F_TAG),
        dup_list(DUPS),
        missing(MISS, MISS_LINE),
        foot("建议要有分派工单权限的人采纳才生效 · 采纳负责人以后，第 1 轮以他的身份开修"))


# ---------- ① 工单页 ----------
def p_triage():
    head = ticket_head("对话", title="目标对齐后父目标不更新", tid="OKR-3320", src="JIRA",
                       meta='OKR-3320 · <span style="color:var(--ink-orange)">P2</span> · OKR · 修复人 <span style="color:var(--ink-red);font-weight:700">待指定</span> · 测试人 王某 · 前端、数据刷新',
                       pill=("p-orange", "等负责人 · 团队同事已分诊"))
    main = f'''<main class="glass pn grow" style="min-width:0">
{head}
<div class="col g12 grow" style="padding:12px 26px 6px;min-height:0;justify-content:flex-end;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 56px);mask-image:linear-gradient(180deg,transparent 0,#000 56px)">
  <div class="card flat" style="padding:12px 16px;margin-left:40px">
    <div class="row g8"><span class="sc10 sc-j">Jira</span><span class="f13 w7 grow">原单 · 问题描述</span><span class="f12 t3">提单人 王某 · 今天 14:50</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">把子目标对齐到新的父目标后，父目标的进度和子目标列表都没变，要刷新两次才更新。全公司都在用对齐视图，大家都在问。</div>
  </div>
  <div class="divd">14:58 从 Jira 收进来 · OKR 项目的收单规则</div>
  {in_chat(full_card())}
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span>
    <div class="card row g12 grow" style="padding:11px 14px;min-width:0"><span class="f14 w7">第 1 轮</span><span class="f12 t2 grow ell">还没开修 · 采纳负责人或补上修复人以后，以他的身份开修</span><span class="pill p-orange" style="height:22px">等负责人</span></div></div>
</div>
{composer("OKR-3320")}
</main>'''
    right = aside(
        f'''<div class="card" style="padding:12px 14px"><div class="mini">谁来处理</div>
  <div class="kv2"><span class="t2">修复人</span><span class="f12" style="color:var(--ink-red)">待指定</span></div>
  <div class="kv2"><span class="t2">团队同事建议</span><span class="f12">周某</span></div>
  <div class="kv2"><span class="t2">原单经办人</span><span class="f12">周伟 · <span class="mono">zw01</span> · 没关联</span></div>
  <div class="kv2"><span class="t2">测试人</span><span class="f12">王某（提单人）</span></div></div>''',
        f'''<div class="card" style="padding:12px 14px"><div class="mini">经过</div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--green)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">从 Jira 收单</div><div class="f12 t3">14:58 · OKR「AI修复」</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">团队同事分诊</div><div class="f12 t3">14:59 · 看了 22 秒</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--teal)"></span><i></i></div><div style="padding-bottom:8px"><div class="f13 w6">问提单人</div><div class="f12 t3">15:00 · 留言到 Jira 原单</div></div></div>
  <div class="tlx"><div class="rail"><span class="bul" style="background:var(--orange)"></span></div><div><div class="f13 w6" style="color:var(--ink-orange)">等负责人</div><div class="f12 t3">采纳建议或补上修复人后开修</div></div></div></div>''',
        f'''<div class="card" style="padding:12px 14px"><div class="mini">分得不对时</div>
  <div class="f12 t2" style="line-height:1.65">在卡上点「改」换掉就行。同一类单总分错，可以顺手提一条分诊规则，管理员批准后团队同事照着分。</div></div>''')
    tl = ticket_list("3320").replace("缺修复人 · 经办人没关联", "等负责人 · 建议交给周某")
    return tl + main + right


# ---------- ② 各种状态 ----------
STATES_CSS = '''.root{height:1760px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;grid-auto-rows:minmax(0,1fr);gap:20px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column;justify-content:center;gap:12px;padding:18px 20px;position:relative}
.ep .dlg{position:relative;left:auto;top:auto;transform:none;width:100%;padding:20px 22px;box-sizing:border-box}
.ep .cc-uis-field{grid-template-columns:48px minmax(0,120px) minmax(0,1fr) auto}'''


def tile(no, name, when, body):
    return (f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div>'
            f'<section class="glass ep">{body}</section></div>')


def step(t, st):
    ic = {"done": I("check", 10, 3), "current": "", "todo": ""}[st]
    return f'<span class="cc-uis-step is-{st}"><span class="cc-uis-ck">{ic}</span>{t}</span>'


def steps(*ss):
    out = []
    for i, (t, st) in enumerate(ss):
        if i:
            out.append(f'<span class="cc-uis-bar{" is-ok" if ss[i - 1][1] == "done" else ""}"></span>')
        out.append(step(t, st))
    return f'<div class="cc-uis-steps">{"".join(out)}</div>'


def round_row(t, pill, cls="p-orange"):
    return f'<div class="card row g12" style="padding:10px 14px;min-width:0"><span class="f13 w7">第 1 轮</span><span class="f12 t2 grow ell">{t}</span><span class="pill {cls}" style="height:22px">{pill}</span></div>'


def p_states():
    s1 = card(hd("刚收进来 · 14:58", btn=False),
              steps(("读单", "done"), ("找相似的单", "done"), ("判断", "current"), ("写卡", "todo")),
              text("团队同事在看这张单，一般半分钟内写好。第 1 轮等它看完再开修，最多等 3 分钟。"))
    s2 = card(hd("排队中", btn=False),
              text("这一小时已经分诊了 60 张（设置的上限），这张排在第 3，大约 15:10 开始。"),
              text("收单不受影响；第 1 轮等满 3 分钟就照常往下走，不等分诊。", "orange"))
    s3 = card(hd("照「收单分诊」v1 · 14:59"),
              fields(F_PRI(done("林某采纳 · 15:02")), F_OWN(done("林某采纳 · 15:02 · 已通知周某")), F_PRJ, F_KND, F_TAG),
              foot("采纳的人和时间记进操作记录，可以在那里撤回"))
    s4 = card(hd("照「收单分诊」v1 · 15:20", btn=False),
              fields(field("优先级", "P1", '建议保持 P2：<q>刷新两次能好</q>，有绕过办法', done("陈晨改成 P1 · 15:23"), was="建议 P2"),
                     field("负责人", "林某", '建议周某：修过相似的 <span class="lnk">OKR-3188</span>', done("陈晨改成林某 · 15:23"), was="建议 周某")),
              f'''<div class="row g8" style="padding:9px 12px;border-radius:12px;background:var(--fill)">{I("flag",13,style="color:var(--ink-blue)")}<span class="f12 t2 grow">这类单以后都这样分？</span><span class="f12 lnk w6">提一条分诊规则 ›</span></div>''',
              foot("「改」打开的是这一项的选项：优先级是 P0～P3，负责人是系统算的候选加搜索"))
    s5 = f'''<div class="dlg">
  <div class="row g10"><span class="cc-avatar-team">{I("refresh",15,2.2)}</span><div class="col grow"><span class="f17 w7">重新分诊 OKR-3320</span><span class="f12 t3">用这张单现在的内容再看一遍</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="f12 t2 w6" style="margin:14px 0 6px">补一句给团队同事（可以不写）</div>
  <div class="cc-textarea" style="height:72px;font-size:13px;color:var(--text)">提单人在评论里补了账号，再看看该给谁</div>
  <div class="f12 t3" style="margin-top:8px;line-height:1.6">已经采纳、改过的不会被改回去，只补上新的建议。这一小时还能分诊 52 张。</div>
  <div class="row g10" style="margin-top:14px"><span class="grow"></span><span class="cc-btn cc-btn-sec">取消</span><span class="cc-btn cc-btn-pri">{I("refresh",14,2.4)}重新分诊</span></div></div>'''
    s6 = card(hd("14:59 · 重试了 3 次", title="团队同事 · 没分诊成"),
              text("这次没分诊成：模型服务连不上。单子照常走收单流程，第 1 轮没有等它。", "red"),
              text("连续 3 张没分诊成会通知空间管理员；好了以后可以在这里重新分诊。"),
              f'<div class="row g8"><button {XS} cc-btn-pri">{I("refresh",12,2.2)}重新分诊</button><span class="f12 t3">要有重新分诊的权限</span></div>')
    s7 = card(hd("照「收单分诊」v1 · 10:20"),
              fields(field("负责人", "林某", "来自 Jira 经办人，已经有人了", same("不用改")),
                     field("优先级", "P1", '原单写着<q>付款后订单一直显示未付</q>，涉及金额 · 依据规则「涉及金额的至少 P1」', f'{done("已直接改成 P1")}<span class="f12 lnk">撤销</span>', was="P3"),
                     field("类型", "Bug", "已有功能不对", same()),
                     field("项目", "收银", "和收单规则一致", same())),
              foot("优先级在这个空间设成了「直接生效」· 撤销会回到原来的 P3"))
    s8 = f'''<div class="dlg">
  <div class="row g10"><span class="cc-avatar-team">{I("flag",15,2.2)}</span><div class="col grow"><span class="f17 w7">提一条分诊规则</span><span class="f12 t3">管理员批准以后，从下一张单开始照着分</span></div><span class="cc-close">{I("x",16,2.2)}</span></div>
  <div class="f12 t2 w6" style="margin:14px 0 6px">规则</div>
  <div class="cc-textarea" style="height:64px;font-size:13px;color:var(--text)">原单写了「全公司」「所有人」这类影响面大的，优先级至少 P1</div>
  <div class="row g8 f12 t3" style="margin-top:8px">{I("link",12)}<span class="grow">从 OKR-3324 来：团队同事建议 P2，你改成了 P1</span><span class="f11 t3">最多 200 字</span></div>
  <div class="row g10" style="margin-top:14px"><span class="f12 t3 grow">规则只给团队同事分诊用，不进任何人的 AI 记忆</span><span class="cc-btn cc-btn-sec">取消</span><span class="cc-btn cc-btn-pri">{I("send",14,2.2)}交给管理员</span></div></div>'''
    body = f'''<div class="sg">
{tile(1, "分诊中", "刚收进来，团队同事在看；第 1 轮最多等 3 分钟", s1)}
{tile(2, "排队", "这一小时分诊满了；收单和开修都不等它", s2)}
{tile(3, "采纳以后", "写上谁、几点采纳的；负责人采纳后通知他、开修", s3)}
{tile(4, "改成别的以后", "点「改」从这一项的选项里挑；改完提示可以提一条规则", s4)}
{tile(5, "重新分诊", "卡右上角；可以补一句说明，按点的人的权限", s5)}
{tile(6, "没分诊成", "写清原因；单子照常走，不卡收单", s6)}
{tile(7, "已有负责人 · 有字段直接生效", "空间把优先级设成直接生效；写依据哪条规则，能撤销", s7)}
{tile(8, "提一条分诊规则", "从「改」那里来，带上这张单；管理员批准才生效", s8)}
</div>'''
    return body


# ---------- ③ 补充信息请求 ----------
INFO_CSS = '''.root{height:900px;padding:22px 28px;box-sizing:border-box}
.sg{display:grid;grid-template-columns:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex;flex-direction:column}
.hd2{padding:16px 22px 12px;border-bottom:1px solid var(--hair)}
.flow{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:flex-end;gap:12px;padding:16px 22px}
.cmt{padding:12px 14px;border-radius:14px;background:var(--well);border:1px solid var(--hair);font-size:13px;line-height:1.7;color:var(--text)}'''


def mini_head(src, sc, title, meta, pill):
    ic = (f'<span class="appic" style="width:36px;height:36px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",16,2.2)}</span>' if sc == "man"
          else f'<span class="appic ic-{sc}" style="width:36px;height:36px;font-size:10px">{src}</span>')
    return f'''<div class="hd2"><div class="row g12">{ic}
  <div class="col grow" style="min-width:0"><span class="f16 w7 ell">{title}</span><span class="f12 t3" style="margin-top:2px">{meta}</span></div><span class="pill {pill[0]}" style="flex:none">{pill[1]}</span></div></div>'''


def p_info():
    form = card(
        hd("15:00 · 发给你", btn=False, title="团队同事 · 想请你补充 2 项"),
        text("为了尽快修好，还需要你补充下面两项。填完团队同事会再看一遍这张单。"),
        f'''<div class="cc-uis-form">
  <div class="cc-uis-q1"><span class="cc-uis-ql">1. 能说一下从哪个页面开始、点了什么、看到了什么吗？</span>
    <div class="cc-textarea" style="height:68px;font-size:13px;color:var(--text)">考勤 → 月度报表 → 选 11 月 → 导出，打开 Excel 少了「加班时长」这一列</div></div>
  <div class="cc-uis-q1"><span class="cc-uis-ql">2. 用的是哪个账号或角色？</span><span class="cc-uis-qh">测试环境登记过的账号里选一个，没有就写上</span>
    <span class="cc-select cc-select-sm" style="width:260px"><span class="cc-sel-val">考勤管理员（kq_admin01）</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></span></div>
</div>''',
        f'<div class="row g8"><button class="cc-btn cc-btn-sm cc-btn-pri">{I("send",13,2.2)}提交</button><button class="cc-btn cc-btn-sm cc-btn-ghost">不知道，先跳过</button><span class="grow"></span><span class="f12 t3">提交的内容会记在这张单上</span></div>')
    left = f'''{mini_head("", "man", "导出的考勤表少了一列", "M-206 · P2 · 考勤 · 王某 手动新建 · 你是提单人", ("p-orange", "等你补充"))}
<div class="flow">
  <div class="card flat" style="padding:12px 16px;margin-left:40px"><div class="row g8"><span class="f13 w7 grow">王某 · 问题描述</span><span class="f12 t3">今天 14:56</span></div>
    <div class="f13 t2" style="margin-top:6px;line-height:1.6">月度报表导出以后少了一列。</div></div>
  {in_chat(form)}
</div>
{composer("M-206")}'''
    cmt = '''你好，为了尽快修好这个问题，还需要你补充 2 项：<br>1. 用的是哪个账号或角色？<br>2. 在哪个环境（测试 / 正式）、哪个版本出现的？<br>直接回复这条评论就行。<br><span class="t3">—— 云匠 · 团队同事</span>'''
    jira = card(
        hd("15:00 留言 · 15:24 有回复", btn=False, title="团队同事 · 问提单人"),
        f'''<div class="row g8"><span class="sc10 sc-j">Jira</span><span class="f12 t2 grow">留在原单 OKR-3320 的评论里，用的是收单连接器的账号</span><span class="f12 lnk">打开原单 ↗</span></div>''',
        f'<div class="cmt">{cmt}</div>',
        f'''<div class="row g8" style="padding:9px 12px;border-radius:12px;background:color-mix(in srgb,var(--green) 10%,transparent)">{I("msg",13,style="color:var(--ink-green)")}<span class="f12 t2 grow">王某 15:24 回复了 · 团队同事已重新分诊</span><span class="f12 lnk">看新的分诊 ›</span></div>''',
        foot("问法是固定的，只换问哪几项；在「设置 → 全局 AI → 团队同事」里改问法"))
    right = f'''{mini_head("JIRA", "jira", "目标对齐后父目标不更新", "OKR-3320 · P1 · OKR · 修复人 周某 · 提单人 王某", ("p-teal", "修复中"))}
<div class="flow">
  {in_chat(jira)}
  <div class="row g10" style="align-items:flex-start"><span class="botav">{I("bot",16)}</span>{round_row("周某的 AI 同事在修 · 复现中", "修复中", "p-teal").replace('class="card row', 'class="card row grow')}</div>
</div>
{composer("OKR-3320")}'''
    return f'''<div class="sg">
{tile(1, "提单人是成员 · 在云匠里填", "通知他本人；填的东西记在单上，填完自动重新分诊", left).replace('class="glass ep"', 'class="glass ep" style="padding:0;justify-content:flex-start;gap:0"')}
{tile(2, "提单人在原平台 · 留言到原单", "原平台能回评论时；回复了下一次采集看到，自动重新分诊", right).replace('class="glass ep"', 'class="glass ep" style="padding:0;justify-content:flex-start;gap:0"')}
</div>'''


# ---------- ④⑤ 设置 → 全局 AI → 团队同事 ----------
def _sw(on):
    return f'<span class="cc-switch{" on" if on else ""}" style="flex:none"></span>'


def _seg(on_first, a="直接生效", b="只出建议"):
    return (f'<div class="cc-seg cc-seg-sm" style="flex:none"><span{" class=\"on\"" if on_first else ""} style="height:100%">{a}</span>'
            f'<span{"" if on_first else " class=\"on\""} style="height:100%">{b}</span></div>')


def _sel(v, w=180):
    return f'<span class="cc-select cc-select-sm" style="width:{w}px;flex:none"><span class="cc-sel-val">{v}</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",13)}</span></span>'


def _num(v, unit, pre=""):
    return f'<span class="row g6 f13" style="flex:none;white-space:nowrap">{pre}<span class="cc-input cc-input-sm" style="flex:none;width:52px;justify-content:center">{v}</span>{unit}</span>'


def _row(t, d, right):
    return f'<div class="row g12" style="padding:8px 0;border-top:1px solid var(--hair);min-width:0"><div class="col grow" style="min-width:0;gap:2px"><span class="f13 w6">{t}</span><span class="f12 t3 ell">{d}</span></div>{right}</div>'


def _lock(t="一直开着"):
    return f'<span class="row g6 f12 t3" style="flex:none">{I("lock",12)}{t}</span>'


def _set_head():
    return f'''<header class="thead"><div class="row g10"><div class="col grow"><h1>全局 AI</h1><div class="f12 t3" style="margin-top:2px">所有项目共用 · 只有管理员能改 · 改了从下一张单开始生效</div></div>
  <span class="chip2">{I("spark",13,style="color:var(--ink-purple)")}也可以问 AI「这周团队同事分诊得准不准？」</span></div></header>'''


def _team_right(rules_pending=True):
    def rec(no, t, r, c="var(--text-3)"):
        return f'<div class="col" style="padding:7px 0;border-top:1px solid var(--hair);gap:2px"><span class="row g8"><span class="mono f12 t2">{no}</span><span class="f13 grow ell">{t}</span></span><span class="f12" style="color:{c}">{r}</span></div>'
    pend = (f'''<div class="card" style="padding:12px 14px"><div class="mini row"><span class="grow">分诊规则</span><span class="lnk" style="font-weight:500">去看 ›</span></div>
  <div class="row g8 f13"><span class="cc-count" style="background:var(--btn-warn-bg);color:#fff">1</span><span class="grow">条等你批准</span></div>
  <div class="f12 t3" style="margin-top:4px">4 条在用 · 陈晨 今天 15:05 提了一条</div></div>''') if rules_pending else ""
    return aside(
        f'''<div class="card" style="padding:12px 14px"><div class="mini">这周</div>
  <div class="kv2"><span class="t2">分诊了</span><span class="f13 w6">86 张</span></div>
  <div class="kv2"><span class="t2">建议被采纳</span><span class="f13 w6">61 条</span></div>
  <div class="kv2"><span class="t2">被改掉</span><span class="f13 w6">9 条</span></div>
  <div class="kv2"><span class="t2">问了提单人</span><span class="f13 w6">14 张 · 回了 11</span></div>
  <div class="kv2"><span class="t2">没分诊成</span><span class="f13 w6" style="color:var(--ink-red)">2 张</span></div></div>''',
        pend,
        f'''<div class="card" style="padding:12px 14px 6px"><div class="mini row"><span class="grow">最近分诊的</span><span class="lnk" style="font-weight:500">全部 ›</span></div>
  {rec("OKR-3320", "目标对齐后父目标不更新", "建议 P1、交给周某 · 已采纳")}
  {rec("KQ-120", "考勤月报少一列", "问了提单人 · 等回复", "var(--ink-orange)")}
  {rec("SY-88", "付款后订单显示未付", "优先级直接改成 P1")}
  {rec("OKR-3319", "目标导出乱码", "没分诊成 · 模型连不上", "var(--ink-red)")}</div>''')


def p_team():
    main = f'''<main class="glass pn grow" style="min-width:0">
{_set_head()}
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 90%,transparent);mask-image:linear-gradient(180deg,#000 90%,transparent)">
  <div class="card" style="padding:14px 16px">
    <div class="row g12"><span class="cc-avatar-team is-lg">{I("users",22,2.2)}</span>
      <div class="col grow" style="min-width:0;gap:3px"><span class="row g8"><span class="f16 w7">团队同事</span><span class="f12 lnk">改名字和头像</span></span>
      <span class="f12 t3">整个空间一个，盯着收进来的单做分诊：读单、找相似的单、建议优先级和负责人、问提单人缺的信息</span></div>{_sw(True)}</div>
    <div class="row g6 f12 t3" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--hair)">{I("shield",12)}不改代码、不开电脑、不当修复人；不读任何人的对话，也不用任何人的账号。成员想问收单情况，问自己的 AI 同事。</div></div>
  <div class="card" style="padding:12px 16px 4px"><div class="row g8" style="margin-bottom:2px"><span class="sec grow">它能做什么</span><span class="f12 t3">插件的权限默认不给它</span></div>
    {_row("读工作项", "读单、附件和以前的单，用来分诊", _lock())}
    {_row("写分诊卡", "在单上写建议；下面设成「直接生效」的才会改单子", _lock())}
    {_row("问提单人", "缺信息时按下面的问法问，团队同事自己不写话", _sw(True))}</div>
  <div class="card" style="padding:12px 16px 4px"><div class="row g8" style="margin-bottom:2px"><span class="sec grow">分诊结果怎么用</span><span class="f12 t3">只出建议的，由有「分派工单」权限的人在卡上采纳</span></div>
    {_row("标签", "从这几个里挑：前端 · 后端 · 数据刷新 · 权限 · 性能 · 体验　<span class=\"lnk\">改</span>", _seg(True))}
    {_row("类型", "Bug 还是需求，只用来标记和筛选", _seg(False))}
    {_row("优先级", "P0～P3；原单带来的优先级会被改掉", _seg(False))}
    {_row("项目", "直接生效时，第 1 轮还没开修才改得了", _seg(False))}
    {_row("负责人", "只在单子还没有修复人时建议；直接生效时直接指定并通知他", _seg(False))}
    {_row("开修前等分诊", "项目或负责人设成直接生效时有用；等不到就照常往下走", _num(3, "分钟", "最多等"))}</div>
  <div class="card" style="padding:12px 16px 4px"><div class="row g8" style="margin-bottom:2px"><span class="sec grow">额度与做法</span><span class="f12 t3">用量算在空间上</span></div>
    {_row("每小时最多分诊", "超出的排队，收单和开修不等它", _num(60, "张"))}
    {_row("分诊用的模型", "跟「连接」里的主力模型一样，也可以单独选一个便宜的", _sel("跟主力模型一样"))}
    {_row("照哪份 Skill 分诊", "怎么判断、卡上怎么写都在 Skill 里；卡上会写照哪一版", f'<span class="row g8" style="flex:none"><span class="f13 w6">收单分诊 · v1</span><span class="f12 lnk">改</span><span class="f12 lnk">去 Skills ›</span></span>')}</div>
</div>
</main>'''
    return _aiset_left() + main + _team_right()


def p_team_rules():
    def q(k, t, on=True):
        return f'<div class="row g12" style="padding:7px 0;border-top:1px solid var(--hair);min-width:0"><span class="f13 w6" style="width:120px;flex:none">{k}</span><span class="f12 t2 grow ell" style="min-width:0">{t}</span><span class="f12 lnk" style="flex:none">改问法</span>{_sw(on)}</div>'

    def rule(t, who, act, tone=""):
        st = "background:color-mix(in srgb,var(--orange) 9%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--orange) 26%,transparent);border-radius:12px;padding:10px 12px;margin:4px 0" if tone else "padding:9px 0;border-top:1px solid var(--hair)"
        return f'<div class="row g12" style="{st};min-width:0"><div class="col grow" style="min-width:0;gap:2px"><span class="f13 w6">{t}</span><span class="f12 t3 ell">{who}</span></div>{act}</div>'
    main = f'''<main class="glass pn grow" style="min-width:0">
{_set_head()}
<div class="col g12 grow" style="padding:14px 22px;min-height:0;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 0,#000 40px,#000 90%,transparent);mask-image:linear-gradient(180deg,transparent 0,#000 40px,#000 90%,transparent)">
  <div class="card" style="padding:12px 16px 4px"><div class="row g8" style="margin-bottom:2px"><span class="sec grow">缺信息时</span><span class="f12 t3">团队同事只选缺哪几项，问的话是下面固定的</span></div>
    {_row("怎么问提单人", "提单人是成员就发站内通知，在原平台就留言到原单；原平台不能回评论时只在卡上标出来", _sel("直接问", 150))}
    {_row("每张单最多问", "两次之间至少隔 24 小时；问过没回的不再追", _num(2, "次"))}
    <div class="f12 t3 w6" style="padding:10px 0 2px">能问的几项</div>
    {q("复现步骤", "能说一下从哪个页面开始、点了什么、看到了什么吗？")}
    {q("用的账号或角色", "用的是哪个账号或角色？")}
    {q("出现的环境和版本", "在哪个环境（测试 / 正式）、哪个版本出现的？")}
    {q("期望的结果", "正常应该是什么样？")}
    {q("出现的频率", "一直这样，还是偶尔出现？大概从什么时候开始的？")}
    {q("截图或录屏", "方便的话附一张截图或一段录屏。")}
    {q("报错原文", "页面上有报错的话，把原文复制过来。", False)}</div>
  <div class="card" style="padding:12px 16px 6px"><div class="row g8" style="margin-bottom:4px"><span class="sec grow">分诊规则</span><span class="f12 t3">成员提、管理员批准才生效，不写进 AI 的记忆</span><span class="cc-btn cc-btn-sm cc-btn-sec" style="flex:none">{I("plus",13,2.4)}提一条</span></div>
    <div class="f12 t3 w6" style="padding:4px 0 2px">等你批准 · 1</div>
    {rule("原单写了「全公司」「所有人」这类影响面大的，优先级至少 P1", "陈晨 今天 15:05 提的 · 从 OKR-3324 来（团队同事建议 P2，他改成了 P1）",
          f'<span class="row g8" style="flex:none"><button class="cc-btn cc-btn-sm cc-btn-ghost">不批</button><button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",13,2.6)}批准</button></span>', tone="o")}
    <div class="f12 t3 w6" style="padding:10px 0 2px">在用 · 4</div>
    {rule("涉及金额、支付、报销的，优先级至少 P1", "林某 批准 · 12-02 · 这周用上 6 次", '<span class="f12 lnk" style="flex:none">停用</span>')}
    {rule("登录、权限相关的单，标签加「权限」", "周某 提 · 林某 批准 · 11-28 · 这周用上 3 次", '<span class="f12 lnk" style="flex:none">停用</span>')}
    {rule("原单只有一句话、没有步骤的，一定问复现步骤", "林某 · 11-26 · 这周用上 9 次", '<span class="f12 lnk" style="flex:none">停用</span>')}</div>
</div>
</main>'''
    return _aiset_left() + main + _team_right(rules_pending=False).replace(
        '<div class="card" style="padding:12px 14px 6px"><div class="mini row"><span class="grow">最近分诊的',
        f'''<div class="card" style="padding:12px 14px"><div class="mini">规则怎么用</div>
  <div class="f12 t2" style="line-height:1.65">批准以后从下一张单开始用，已经分过的不重来。卡上照规则分的会写「依据规则」。规则只给团队同事分诊用，不进任何人的 AI 记忆。</div></div>
<div class="card" style="padding:12px 14px 6px"><div class="mini row"><span class="grow">最近分诊的''', 1)


# ---------- ⑥ 照哪份 Skill：选择弹窗和几种状态 ----------
def _opt(on, name, sub, right=""):
    return (f'<div class="card flat row g10" style="padding:10px 12px;min-width:0"><span class="cc-radio{" is-checked" if on else ""}"></span>'
            f'<div class="col grow" style="min-width:0;gap:2px"><span class="f13 w6 ell">{name}</span><span class="f12 t3 ell">{sub}</span></div>{right}</div>')


def _skill_dlg(opts, note):
    return f'''<div class="dlg">
  <span class="f18 w7">照哪份 Skill</span>
  <div class="f12 t3" style="margin:10px 0;line-height:1.6">团队同事照它判断和写卡。改了从下一次分诊开始用，已经分过的不重来。</div>
  <div class="col g8">{opts}</div>
  <div class="f12 t3" style="margin-top:10px;line-height:1.6">{note}</div>
  <div class="row g10" style="margin-top:14px"><span class="grow"></span><span class="cc-btn cc-btn-sec">取消</span><span class="cc-btn cc-btn-pri">保存</span></div></div>'''


def _skill_row(val, edit=True, warn=""):
    links = ('<span class="f12 lnk">改</span>' if edit else "") + '<span class="f12 lnk">去 Skills ›</span>'
    w = f'<div class="f12" style="color:var(--ink-orange);padding:0 0 8px">{warn}</div>' if warn else ""
    return f'''<div class="card" style="padding:12px 16px 4px"><div class="sec" style="margin-bottom:2px">额度与做法</div>
  {_row("照哪份 Skill", "怎么判断、卡上怎么写都在 Skill 里；卡上会写照哪一版", f'<span class="row g8" style="flex:none"><span class="f13 w6">{val}</span>{links}</span>')}{w}</div>'''


def p_team_skill():
    default = "平台内置，有新版自动跟着用"
    fixed = "选定的版本不会自动换。这份 Skill 发布了新版本，要回到这里再选一次。"
    s1 = _skill_dlg(_opt(False, "收单分诊", default)
                    + _opt(True, "收银组分诊", "先看是不是支付渠道的问题，再定优先级", _sel("v3（最新）", 116))
                    + _opt(False, "海外站分诊", "按站点和语言分给对应的人"), fixed)
    s2 = _skill_dlg(_opt(True, "收单分诊", default),
                    "还没有别的可以选。到 Skills 新建一份「分诊」类的，发布以后会出现在这里。")
    s3 = _skill_row("收银组分诊 · v3")
    s4 = _skill_row("收单分诊 · v2", warn="原来选的那份用不了了，现在照平台内置的分诊。点「改」重新选。")
    s5 = _skill_row("收银组分诊 · v3", edit=False)
    return f'''<div class="sg">
{tile(1, "选一份", "点「改」打开；选中自己写的，右边挑版本，默认最新", s1)}
{tile(2, "还没有自己写的", "只有内置这一份", s2)}
{tile(3, "选好以后", "写着现在照哪份、哪一版", s3)}
{tile(4, "原来选的用不了", "改成了别的类型等；分诊不停", s4)}
{tile(5, "没有管理权限的人", "只能看，没有「改」", s5)}
</div>'''


SKILL_CSS = STATES_CSS.replace("height:1760px", "height:900px").replace("grid-auto-rows:minmax(0,1fr)", "grid-template-columns:repeat(6,minmax(0,1fr));grid-template-rows:minmax(0,1fr) 210px").replace("grid-template-columns:1fr 1fr;", "", 1) + '''
.sg>.et{grid-column:span 2}.sg>.et:nth-child(-n+2){grid-column:span 3}'''


PAGES = {
    "triage": ("工单 · 团队同事分诊卡", "chat", p_triage()),
    "aiset-team": ("设置 · 全局 AI · 团队同事", "set", p_team()),
    "aiset-team-rules": ("设置 · 全局 AI · 团队同事 · 缺信息与分诊规则", "set", p_team_rules()),
}
for name, (title, sel, body) in PAGES.items():
    (OUT / f"pc-{name}.html").write_text(page(title, sel, body), encoding="utf-8")
    print("→", OUT / f"pc-{name}.html")
(OUT / "pc-triage-states.html").write_text(board_page("工单 · 分诊卡的各种状态", p_states(), STATES_CSS), encoding="utf-8")
(OUT / "pc-info-request.html").write_text(board_page("工单 · 补充信息请求", p_info(), INFO_CSS), encoding="utf-8")
print("→ pc-triage-states / pc-info-request")
(OUT / "pc-aiset-team-skill.html").write_text(board_page("设置 · 全局 AI · 团队同事 · 照哪份 Skill", p_team_skill(), SKILL_CSS), encoding="utf-8")
print("→ pc-aiset-team-skill")
