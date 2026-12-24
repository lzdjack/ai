#!/usr/bin/env python3
"""SE2 说一句就行 · 移动端两板（06 §16.20 第 29～44 条；01 §10.21）：
① 新建工单：说一句、在找代码、找到了在修、问你一句、没找到、要不要加进来（6 屏）；
② 没联网时：先存在手机里、等联网、恢复联网、存不下（4 屏，M3h 的离线建单换成一个输入框）。
零件在 se_parts_m.py。
用法：python3 scripts/gen-mobile-one-line.py
"""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from se_parts_m import I, phone, link, nav, feed, ck, btns, card, me, fld, one, mono, board, SEC, PRI  # noqa: E402

SAY = "补卡提交后一直转圈，没有提示。早上好几个人都这样。"


def shot(s, video=False, bad=False):
    mid = (f'<span style="width:28px;height:28px;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;display:flex;align-items:center;justify-content:center">{I("play",12)}</span>' if video else I("image", int(s * .3)))
    over = f'<span style="position:absolute;inset:0;border-radius:12px;background:color-mix(in srgb,var(--red) 62%,transparent);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:12px;font-weight:600">{I("refresh",15,2.2)}重试</span>' if bad else ""
    return (f'<span style="position:relative;width:{s}px;height:{s}px;border-radius:12px;flex:none;background:linear-gradient(150deg,color-mix(in srgb,var(--blue) 18%,var(--glass-2)),var(--glass-2));'
            f'border:1px solid var(--hair);display:flex;align-items:center;justify-content:center;color:var(--text-3)">{mid}{over}</span>')


def tool(ic, t):
    return f'<span class="col" style="flex:1;height:64px;border-radius:14px;background:var(--fill);align-items:center;justify-content:center;gap:4px;color:var(--text-2)">{I(ic,20)}<span class="f12">{t}</span></span>'


TOOLS = f'<div class="row g8" style="margin-top:12px">{tool("mic","说话")}{tool("camera","拍照")}{tool("image","截图")}{tool("video","录屏")}</div>'
CARET = '<span style="display:inline-block;width:2px;height:19px;background:var(--blue);vertical-align:-4px;margin-left:1px"></span>'


def form(text, pics, go="交给 AI", top="", foot=""):
    return phone(nav("取消", "哪里不对？", link(go)) + f'''<div class="pad" style="padding-top:2px">{top}
  <div class="fld" style="height:auto;min-height:196px;padding:14px;font-size:16px;line-height:1.6;white-space:normal;display:block;border-color:var(--focus-ring);box-shadow:0 0 0 3px color-mix(in srgb,var(--blue) 22%,transparent)">{text}{CARET}
    <div class="row g8" style="margin-top:14px">{pics}</div></div>
  {TOOLS}{foot}
</div>''')


MORE = f'<div class="row g4 f14 t3" style="min-height:44px;margin-top:6px;padding:0 4px">自己填更多{I("chevd",14)}</div>'
n1 = form(SAY, shot(72), foot=MORE)


def head(tag, tone, no="M-105"):
    return f'''{nav("工单", no, f'<span class="nb2 glass">{I("more",18)}</span>')}
<div class="pad" style="padding-top:2px"><div class="ell" style="font-size:19px;font-weight:700">补卡提交后一直转圈</div><div class="row g6" style="margin-top:6px"><span class="tg tg-{tone}">{tag}</span></div></div>'''


def spin(t, s):
    return (f'<div class="row g10" style="padding:12px 14px;border-radius:14px;background:var(--glass-2);border:1px solid var(--hair)"><span class="cc-spinner" style="flex:none"></span>'
            f'<div class="col grow" style="gap:2px;min-width:0"><span style="font-size:14.5px;font-weight:600">{t}</span><span class="f12 t3">{s}</span></div></div>')


def code(path, text):
    return f'<div class="col" style="gap:3px;margin-top:10px;padding:10px 12px;border-radius:12px;background:var(--fill);min-width:0"><span class="mono f12 t3 ell">{path}</span><span class="mono f12 ell">{text}</span></div>'


ORIG = me(SAY) + f'<div class="row g8" style="justify-content:flex-end">{shot(72)}</div>'
n2 = phone(head("在找代码", "b") + feed(ORIG + spin("在找代码", "看了 3 张相似的单，正在搜「补卡失败」"), 176, 40, False))
n3 = phone(head("正在修", "t") + feed(ORIG + f'<div class="dcard" style="margin:0;padding:14px"><div class="row g8"><span style="display:flex;color:var(--ink-green)">{I("check",16,2.8)}</span><span class="grow" style="font-size:15px;font-weight:700">找到了，在考勤</span></div>'
                                     f'<div class="f13 t2" style="margin-top:4px;line-height:1.55">截图上的「补卡失败，请稍后重试」就写在这里</div>{code("src/attendance/patch.ts:88", "message.error(&#39;补卡失败，请稍后重试&#39;)")}'
                                     f'<div class="row" style="min-height:44px;margin-bottom:-8px"><span class="f14 lnk w6">不是这里</span></div></div>' + spin("正在修", "已经 3 分钟 · 修好了通知你"), 176, 40, False))


def pick(n, why):
    return f'<div class="row g10" style="min-height:58px;padding:8px 13px;border-radius:14px;border:1px solid var(--stroke);background:var(--glass-2)"><div class="col grow" style="gap:1px;min-width:0"><span style="font-size:15px;font-weight:700">{n}</span><span class="f12 t3 ell">{why}</span></div>{I("chevr",15,st="color:var(--text-3)")}</div>'


n4 = phone(head("问你一句", "o") + feed(ORIG + f'<div class="dcard" style="margin:0;padding:14px;border-color:color-mix(in srgb,var(--orange) 40%,var(--stroke))"><div style="font-size:15.5px;font-weight:700;line-height:1.45">这句报错两个地方都有，是哪一个？</div>'
                                     f'<div class="col g8" style="margin-top:12px">{pick("考勤", "相似的单 TK-20877 在这里")}{pick("审批", "你是从审批页面点进来的")}</div>'
                                     f'<div class="row g8" style="min-height:44px;margin-top:6px"><span class="f14 lnk w6 grow">都不是，我来说</span>{ck()}<span class="f14 t2">以后都这样</span></div></div>', 176, 40, False))
n5 = phone(head("没找到代码", "o") + feed(ORIG + f'<div class="dcard" style="margin:0;padding:14px"><div style="font-size:15.5px;font-weight:700;line-height:1.45">考勤、审批都查了，没找到</div>'
                                      f'<div class="f13 t2" style="margin-top:4px;line-height:1.55">可能名字不一样，也可能是你没有权限。</div>{fld("<span class=t3>说一句在哪，或搜代码的名字</span>")}'
                                      f'{btns(("考勤", SEC), ("审批", SEC), ("OKR", SEC))}{btns(("请王敏看看", PRI), top=8)}</div>', 176, 40, False))
n6 = phone(head("等你点头", "o") + feed(ORIG + card(f'代码在 {mono("attendance-web")}，要加进来吗？', code("src/patch/index.tsx:41", "补卡失败，请稍后重试")
                                     + '<div class="f13 t2" style="margin-top:10px;line-height:1.6">加进来以后，AI 能在上面开分支、提合并请求。合并还是要人点。</div>' + btns(("不是这个", SEC), ("加进来，开始修", PRI)), ic="branch"), 176, 40, False))


# ---------- 没联网时 ----------
def ptr(t):
    return f'<div class="row" style="justify-content:center;margin:0 0 12px"><span class="cc-m-ptr">{I("wifioff",14,2.2,"color:var(--ink-orange)")}{t}</span></div>'


OFF = "仓库扫码枪扫不出新条码，3 号货架的新标签都没反应。"
o1 = form(OFF, shot(72) + shot(72), "存下", ptr("没联网 · 先存在手机里"), '<div class="f13 t3" style="margin-top:12px;padding:0 4px;line-height:1.55">联网后自动交给 AI，不用再点。</div>')
o4 = form(OFF, shot(72) + shot(72), "存下", ptr("没联网 · 先存在手机里"), '<div class="f13" style="margin-top:12px;padding:0 4px;color:var(--ink-red);line-height:1.55">手机空间不够，没存下。清理一些空间再试，写的内容还在。</div>')


def queued(title, sub, foot, pic=True):
    p = shot(44) if pic else f'<span style="width:44px;height:44px;border-radius:12px;background:var(--fill);display:flex;align-items:center;justify-content:center;color:var(--text-3);flex:none">{I("edit",18)}</span>'
    return (f'<div style="padding:11px 10px"><div class="row g12">{p}<div class="col grow" style="gap:3px;min-width:0"><span class="ell" style="font-size:16px;font-weight:600">{title}</span><span class="f12 t3">{sub}</span></div></div>'
            f'<div class="row g12 f13" style="margin-top:7px;align-items:center;min-height:32px">{foot}</div></div>')


def lst(online):
    lk = lambda t: f'<span class="lnk w6" style="flex:none">{t}</span>'
    line = '<div style="height:1px;background:var(--hair);margin:0 12px"></div>'
    if online:
        top = f'<div class="cc-m-toast" style="margin-top:12px"><span style="color:var(--ink-orange)">{I("alert",15,2.4)}</span><span class="w6 grow">已联网 · 有 1 条没发出去</span></div>'
        q = (queued("仓库扫码枪扫不出新条码", "2 个附件 · 14:20 写的", '<span class="t3 grow">正在传附件 2 / 2…</span>') + line
             + queued("盘点页合计对不上", "1 个附件 · 14:26 写的", f'<span class="grow" style="color:var(--ink-red)">没发出去：录屏超过 100 MB</span>{lk("去改")}{lk("删除")}'))
    else:
        w = f'<span class="row g6 t3 grow">{I("clock",13,2.2)}等联网</span>{lk("删除")}'
        top = ptr("没联网 · 显示的是 10:32 的工单").replace("margin:0 0 12px", "margin:12px 0 0")
        q = queued("仓库扫码枪扫不出新条码", "2 个附件 · 14:20 写的", w) + line + queued("盘点页合计对不上", "没有附件 · 14:26 写的", w, False)
    t = lambda who, a, b: f'<div class="row g12" style="padding:10px"><span class="av2" style="width:40px;height:40px;font-size:15px;flex:none;background:linear-gradient(160deg,#FFB27A,#F0794C);color:#fff">{who}</span><div class="col grow" style="gap:3px;min-width:0"><span class="ell" style="font-size:16px;font-weight:600">{a}</span><span class="f13 t2 ell">{b}</span></div></div>'
    return phone(f'''<div class="pad"><div class="row" style="margin-top:6px"><div class="grow"><div class="cap">11月20日 周四</div><div class="lgt">工单</div></div><span class="me">林</span></div>
  {top}
  <div class="search glass" style="margin-top:10px">{I("search",17)}<span>{"搜索工单" if online else "搜索已同步的工单"}</span></div>
  <div class="gh">还没交给 AI<span>2</span></div><div class="grp glass" style="padding:4px">{q}</div>
  <div class="gh">等你决定<span>2</span></div><div class="grp glass" style="padding:4px">{t("周", "发起审批时点击分组，界面卡住", "TK-20871 · 待我审核 · 第 2 轮")}{line}{t("王", "考勤导出部门名乱码", "TK-20840 · 待我审核 · 第 1 轮")}</div></div>''')


board("m-one-line", "移动端 · 新建工单 · 说一句", [(n1, "说一句", "工单列表右上「+」进来；别的都不用填"), (n2, "在找代码", "一般几十秒，不用等着"), (n3, "找到了，在修", "写清凭什么；不对就点「不是这里」"),
                                       (n4, "拿不准，问一句", "每张单最多问一次"), (n5, "没找到", "没权限和没有，说同一句话"), (n6, "要不要加进来", "只问能管的人")], 2756)
board("m-offline-new", "移动端 · 没联网时新建", [(o1, "没联网时", "照样说一句，点「存下」"), (lst(False), "等联网", "关掉 App 也在"), (lst(True), "恢复联网", "先传附件再交给 AI；没发出去的写明原因"), (o4, "存不下", "写明原因，写的不丢")], 1890)
