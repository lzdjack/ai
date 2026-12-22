#!/usr/bin/env python3
"""DP11 真实环境走查缺陷修复 · 移动端一板（06 §17、01 §10.15 / §10.20）：
① 工单对话里的「验收检查」卡：还没人确认时审核通过按钮灰掉，点「确认」就地确认；
② 点「看内容」打开的验收检查（期望、谁写的、系统跑过的三次结果、测试文件），底部确认；
③ 手动新建工单（工单列表右上 +）：项目、类型、优先级、修复人、标题、复现步骤、附件；
④ 单主干的「发布」页：合回主分支就是最后一步，修复完成能点；
⑤ 一张单改了两个仓（DP13d）：逐仓写审核人和进度。
外壳复用 shell_m.py 的状态栏和 m.css 的 .phone / .nav / .cc-m-seg / .sheet / .dock2 / .grp / .ir。
用法：python3 scripts/gen-mobile-dp11.py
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


TITLE = "满减优惠券金额计算不对"


def head(tags, tab=0, title=TITLE):
    ic = f'<span class="appic" style="width:40px;height:40px;border-radius:11px;background:linear-gradient(160deg,#9AA3B2,#5E6778)">{I("edit",17,2.2)}</span>'
    return f'''<div class="pad" style="padding-top:2px">
  <div class="row g12" style="align-items:flex-start">{ic}
  <div class="grow" style="min-width:0"><div style="font-size:17px;font-weight:700;line-height:1.3" class="ell">{title}</div><div class="row g6" style="margin-top:5px">{tags}</div></div></div>
  {seg(["对话", "改动", "证据", "日志", "发布"], tab)}
</div>'''


def flow(top, body, bottom=150):
    return f'<div class="pad" style="position:absolute;left:0;right:0;top:{top}px;bottom:{bottom}px;display:flex;flex-direction:column;justify-content:flex-end;gap:10px;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,transparent 4px,#000 24px);mask-image:linear-gradient(180deg,transparent 4px,#000 24px)">{body}</div>'


def review_dock(locked):
    st = ";opacity:.46" if locked else ""
    tip = (f'<div class="row g6 f12" style="color:var(--ink-orange);justify-content:center">{I("lock",12)}先确认上面的验收检查，才能审核通过</div>' if locked else "")
    return f'''<div class="dock2 glass">{tip}
  <div class="row g12"><button class="abtn a-red" style="flex:1;height:44px;justify-content:center;border-radius:14px">{I("undo",15)}打回</button><button class="abtn a-pri" style="flex:1.6;height:44px;justify-content:center;border-radius:14px{st}">{I("check",16,2.6)}审核通过 14e5f19</button></div>
  <div class="cmp"><span class="aitag"><span class="aid">{I("spark",11)}</span>本单 AI</span><span class="grow t3 ell">问这张单，或让 AI 同事再做点什么…</span><span class="snd">{I("arrowup",15,2.4)}</span></div>
</div>'''


def ck(c="green", g="✓"):
    bg = {"green": "var(--btn-ok-bg)", "orange": "var(--btn-warn-bg)"}[c]
    return f'<span style="width:18px;height:18px;border-radius:50%;background:{bg};color:#fff;font-size:11px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;flex:none">{g}</span>'


TAGS = '<span class="tg tg-b">待我审核 · 第 1 轮</span><span class="tg tg-n">P1 · my-test</span>'


def deliver():
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">第 1 轮交付：已修复</span><span class="f11 t3">20:38</span></div>'
            f'<div style="margin-top:8px;font-size:14px;line-height:1.55;color:var(--text-2)">门槛改为大于等于，扣减后金额最低为 0，补上了等于门槛的测试。</div>'
            f'<div class="row g6 f12 t3" style="margin-top:8px">{ck()}<span>系统检查 8 项全过 · L1 · 2 个文件</span></div></div>')


def accept(confirmed=False):
    bd = "" if confirmed else ";border-color:color-mix(in srgb,var(--orange) 45%,var(--stroke))"
    tg = '<span class="tg tg-g">已确认</span>' if confirmed else '<span class="tg tg-o">等你确认</span>'
    act = (f'<div class="f12 t3" style="margin-top:8px">林某 20:41 确认 · 改动碰到它就作废</div>' if confirmed else
           f'<div class="row g10" style="margin-top:12px"><button class="cc-m-btn cc-m-btn-sec" style="flex:1">{I("eye",15)}看内容</button><button class="cc-m-btn cc-m-btn-pri" style="flex:1.3">{I("check",15,2.6)}确认</button></div>')
    return (f'<div class="dcard" style="margin:0;padding:14px;border-radius:18px{bd}"><div class="row g8"><span class="grow" style="font-size:15px;font-weight:700">验收检查</span>{tg}</div>'
            f'<div style="margin-top:6px;font-size:14px;line-height:1.55">期望：满 100 减 20，小计正好 100 也要减；减完不能是负数。</div>'
            f'<div class="f12 t3" style="margin-top:6px">另一个看不到改动的 AI 写的 · 改前失败、改后通过、撤掉又失败</div>{act}</div>')


def m_review():
    inner = f'''{nav("工单", "M-1")}{head(TAGS)}
{flow(214, f"""<div class="dv" style="margin:0"><span>20:38 第 1 轮修好了</span></div>{deliver()}{accept()}""", 196)}
{review_dock(True)}'''
    return phone(inner)


def m_sheet():
    bg = f'''{nav("工单", "M-1")}{head(TAGS)}{flow(214, deliver() + accept(), 196)}'''
    row = lambda k, v: f'<div class="ir" style="min-height:52px"><span class="f14 t2" style="width:72px;flex:none">{k}</span><span class="f14 grow" style="min-width:0;line-height:1.45">{v}</span></div>'
    sheet = f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">验收检查</span><span class="f14 t3">关闭</span></div>
  <div class="f12 t3" style="margin-top:2px">确认的是「这份检查测的就是这个问题」，不是确认改动对不对</div>
  <div class="grp glass" style="margin-top:12px">
    {row("期望", "满 100 减 20 的券，小计正好 100 时也要减；减完不能是负数")}
    {row("谁写的", "另一个看不到改动的 AI")}
    {row("测试文件", '<span class="mono f13">test/fixed-coupon-acceptance.test.js</span>')}
  </div>
  <div class="grp glass" style="margin-top:10px">
    <div class="ir" style="min-height:46px">{ck("orange", "!")}<span class="f14 grow">改之前</span><span class="f13 t3">失败 · 对得上问题</span></div>
    <div class="ir" style="min-height:46px">{ck()}<span class="f14 grow">改之后</span><span class="f13 t3">通过</span></div>
    <div class="ir" style="min-height:46px">{ck()}<span class="f14 grow">撤掉改动再跑</span><span class="f13 t3">又失败了</span></div>
  </div>
  <button class="bigbtn" style="margin-top:12px;background:var(--btn-pri-bg);color:#fff">{I("check",16,2.6)}确认验收检查</button>
  <div class="f11 t3" style="text-align:center;margin-top:8px">确认后就能审核通过；别人先确认了这里会显示他的名字</div>
</div>'''
    return phone(bg, sheet)


def m_new():
    def pill(t, on=False, dim=False):
        st = ("background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue);border:1px solid color-mix(in srgb,var(--blue) 45%,transparent)" if on
              else "background:var(--fill);color:var(--text-2);border:1px solid transparent") + (";opacity:.45" if dim else "")
        return f'<span style="height:36px;padding:0 13px;border-radius:999px;font-size:14px;font-weight:600;display:inline-flex;align-items:center;white-space:nowrap;{st}">{t}</span>'
    lab = lambda t: f'<div class="f13 w6 t2" style="margin:12px 4px 6px">{t}</div>'
    inner = f'''{nav("取消", "新建工单", '<span class="f15 w7 lnk" style="justify-self:end">创建</span>')}
<div class="pad" style="position:absolute;left:0;right:0;top:100px;bottom:34px;overflow:hidden;-webkit-mask-image:linear-gradient(0deg,transparent 0,#000 28px);mask-image:linear-gradient(0deg,transparent 0,#000 28px)">
  <div class="f12 t3" style="padding:0 4px">不用外部工单系统，直接交给 AI 同事修 · 编号自动给</div>
  {lab("所属项目")}<div class="row g8" style="flex-wrap:wrap">{pill("my-test · 已开工", True)}{pill("审批 · 已开工")}{pill("网关 · 不能改", dim=True)}</div>
  {lab("类型")}<div class="row g8">{pill("Bug", True)}{pill("需求")}</div>
  {lab("优先级")}<div class="row g8">{pill("P1 紧急", True)}{pill("P2 高")}{pill("P3 普通")}</div>
  <div class="grp glass" style="margin-top:14px">
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">修复人</span><span class="av2" style="width:24px;height:24px;font-size:10px;background:linear-gradient(160deg,#FFC9A8,#F08F7A);color:#5A2414">林</span><span class="f14 t2">林某（我）</span>{I("chevr",15,st="color:var(--text-3)")}</div>
    <div class="ir" style="min-height:var(--m-row-h)"><span class="f14 grow">复现环境</span><span class="f14 t3">不选 · 纯代码问题</span>{I("chevr",15,st="color:var(--text-3)")}</div>
  </div>
  {lab("问题标题")}<div class="cc-m-input" style="display:flex;align-items:center;border-color:var(--focus-ring);box-shadow:0 0 0 3px var(--focus-halo)"><span class="f15">满减优惠券金额计算不对</span></div>
  {lab("复现步骤与期望结果")}<div class="cc-m-input" style="height:96px;padding:10px 12px;font-size:14px;line-height:1.55;color:var(--text-2)">用满 100 减 20 的券，小计正好 100 元时没减；期望减 20。</div>
  <div class="row g10" style="margin-top:12px;padding:10px 12px;border-radius:14px;background:var(--fill)">{I("camera",17,st="color:var(--ink-blue)")}<span class="f14 grow">加截图或录屏</span><span class="f12 t3">可以不加</span></div>
  <div class="f12 t3" style="margin:10px 4px 0;line-height:1.55">正文和附件至少填一样。创建后按项目流程和优先级排队，团队同事开着时先分诊。</div>
</div>'''
    return phone(inner)


def m_release():
    def st(n, what, tg):
        return f'<div class="ir" style="min-height:58px">{ck()}<div class="col grow" style="gap:1px;min-width:0"><span class="f14 w6">{n}</span><span class="f12 t3 ell">{what}</span></div>{tg}</div>'
    ok = lambda t: f'<span class="tg tg-g">{t}</span>'
    tags = '<span class="tg tg-g">审核通过 · 已合回</span><span class="tg tg-n">P2 · my-test</span>'
    inner = f'''{nav("工单", "M-2")}{head(tags, 4, "下单页加优惠券说明")}
<div class="pad" style="position:absolute;left:0;right:0;top:214px;bottom:34px;display:flex;flex-direction:column;gap:10px;overflow:hidden">
  <div class="row g8"><span class="grow" style="font-size:16px;font-weight:700">第 1 轮 → 合回主分支 main</span>{ok("已合入")}</div>
  <div class="f12 t3" style="margin-top:-4px">这个项目的流程只合回主分支，不发测试，也不发正式</div>
  <div class="grp glass">
    {st("试合并", "没有冲突 · 3.9 秒", ok("成功"))}
    {st("开合并请求", "fix/my-test/M-2 → main", ok("成功"))}
    {st("审核合并请求", "林某通过 · 21:04", ok("通过"))}
    {st("合入 main", "合入后 4265bd8 · 21:10", ok("成功"))}
  </div>
  <div class="dcard" style="margin:0;padding:14px;border-radius:18px"><div style="font-size:15px;font-weight:700">交付完成</div>
    <div class="f13 t2" style="margin-top:4px;line-height:1.5">合回主分支就是这个流程的最后一步。确认没问题就把单子结了。</div>
    <button class="bigbtn" style="margin-top:12px;background:var(--btn-pri-bg);color:#fff">{I("check",16,2.6)}修复完成</button></div>
</div>'''
    return phone(inner)



def m_repos():
    """一张单改了两个仓（DP13d）：四步跟着正在合的仓，下面逐仓写审核人和进度。"""
    dots = {"ok": ck(), "you": ck("orange", "!"),
            "wait": '<span style="width:18px;height:18px;border-radius:50%;background:var(--fill);flex:none"></span>'}
    def st(d, n, what, tg=""):
        return f'<div class="ir" style="min-height:58px">{dots[d]}<div class="col grow" style="gap:1px;min-width:0"><span class="f14 w6">{n}</span><span class="f12 t3 ell">{what}</span></div>{tg}</div>'
    def repo(name, sub, tg):
        return f'<div class="ir" style="min-height:62px"><div class="col grow" style="gap:2px;min-width:0"><span class="f14 w6 mono ell">{name}</span><span class="f12 t3 ell">{sub}</span></div>{tg}</div>'
    ok = lambda t: f'<span class="tg tg-g">{t}</span>'
    wait = '<span class="tg tg-o">等审核</span>'
    tags = '<span class="tg tg-b">合回主分支中</span><span class="tg tg-n">P2 · OKR</span>'
    inner = f'''{nav("工单", "M-6")}{head(tags, 4, "对齐视图里子目标重复显示")}
<div class="pad" style="position:absolute;left:0;right:0;top:214px;bottom:34px;display:flex;flex-direction:column;gap:10px;overflow:hidden">
  <div class="row g8"><span class="grow" style="font-size:16px;font-weight:700">第 1 轮 → 合回主分支 main</span><span class="tg tg-b">合入中</span></div>
  <div class="f12 t3" style="margin-top:-4px">这个项目的流程只合回主分支，不发测试，也不发正式</div>
  <div class="grp glass">
    {st("ok", "试合并", "没有冲突 · 2.6 秒", ok("成功"))}
    {st("ok", "开合并请求", "fix/okr/M-6 → main", ok("成功"))}
    {st("you", "审核合并请求", "等 赵某 审核", wait)}
    {st("wait", "合入 main", "由发布执行器合入")}
  </div>
  <div class="grp glass">
    {repo("tita-ui-kit", "林某通过", ok("已合入"))}
    {repo("tita-okr-web", "审核人：赵某", wait)}
  </div>
</div>'''
    return phone(inner)


PHONES = [
    (m_review, "工单 · 验收检查等你确认", "审核通过灰掉，写清先做什么"),
    (m_sheet, "看验收检查的内容", "三次结果、测试文件；底部确认"),
    (m_new, "手动新建工单", "工单列表右上「+」进来；修复人默认自己"),
    (m_release, "单主干 · 交付完成", "合回主分支后修复完成能点"),
    (m_repos, "一张单改了两个仓 · 正在合", "逐仓写审核人和进度"),
]


def board(title, phones):
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board" style="width:2314px;gap:44px">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


(OUT / "m-dp11.html").write_text(board("移动端 · 确认验收检查与手动建单", PHONES), encoding="utf-8")
print("→", OUT / "m-dp11.html")
