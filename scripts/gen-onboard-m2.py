#!/usr/bin/env python3
"""第一次使用的步骤器 · 移动端第 2、3 步：两张板，每张 5 台手机（2320×1000）。
onboard-m-repos.html  第 2 步授权项目与代码：已选列表 / 挑选仓库 / 微调 / 移出可撤销 / 还没接代码来源
onboard-m-envs.html   第 3 步其余状态：还没有环境 / 添加环境 / 试登录没通过 / 没有可修改仓库 / 连不上服务
有环境和账号时的样子、添加账号弹层见 gen-onboard-m.py（外壳与样式也从那里取）。
用法：python3 scripts/gen-onboard-m2.py
"""
import importlib.util
import pathlib
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
_s = importlib.util.spec_from_file_location("obm", ROOT / "scripts" / "gen-onboard-m.py")
OBM = importlib.util.module_from_spec(_s)
_s.loader.exec_module(OBM)
I, CHECK, phone = OBM.I, OBM.CHECK, OBM.phone

STYLE = OBM.STYLE + '''
.board{width:2320px}
.rp{border-radius:16px;padding:12px 14px 6px}
.rp .cc-m-seg{width:178px;flex:none}
.act{min-height:var(--m-touch);min-width:var(--m-touch);display:inline-flex;align-items:center;justify-content:center;font-size:14px;color:var(--ink-blue)}
.act.rm{color:var(--text-3)}
.pick{height:var(--m-btn-h);border-radius:15px;border:1.5px dashed var(--border-ctl-hover);display:flex;align-items:center;justify-content:center;gap:6px;font-size:15px;font-weight:600;color:var(--ink-blue)}
.gh2{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:var(--text-3);margin:14px 4px 7px}
.pr{display:flex;align-items:center;gap:12px;min-height:58px;padding:6px 2px;border-top:1px solid var(--hair)}
.pr:first-child{border-top:0}
.pr.off{opacity:.55}
.hin{font-size:12px;line-height:1.5;color:var(--text-3);margin:7px 2px 0}
.emp{border-radius:18px;padding:26px 20px;text-align:center}
.emp .ei{width:52px;height:52px;border-radius:16px;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--blue) 12%,transparent);color:var(--ink-blue)}
.emp b{display:block;font-size:16px}
.emp p{font-size:13px;line-height:1.6;color:var(--text-2);margin:6px 0 0}
.bad{display:inline-flex;align-items:center;gap:4px;color:var(--ink-red);font-size:12px;font-weight:600;white-space:nowrap}
.wrn{display:inline-flex;align-items:center;gap:4px;color:var(--ink-orange);font-size:12px;font-weight:600;white-space:nowrap}
.tip{border-radius:14px;padding:10px 12px;font-size:12.5px;line-height:1.55;color:var(--text-2);background:color-mix(in srgb,var(--blue) 9%,transparent);border:1px solid color-mix(in srgb,var(--blue) 22%,transparent)}
.err{border-radius:14px;padding:10px 12px;font-size:12.5px;line-height:1.55;color:var(--ink-red);background:color-mix(in srgb,var(--red) 9%,transparent);border:1px solid color-mix(in srgb,var(--red) 24%,transparent)}
.undo{position:absolute;left:16px;right:16px;bottom:96px;z-index:var(--z-toast);height:48px;border-radius:15px;padding:0 6px 0 16px;display:flex;align-items:center;font-size:14px;overflow:hidden}
.undo::after{content:"";position:absolute;left:0;bottom:0;height:3px;width:62%;background:var(--blue)}
.off2{opacity:.45}
.sh2{display:flex;gap:10px;margin-top:16px}
.sh2 .bigbtn{margin:0;width:auto}
'''


def head(n, eyebrow, title):
    return f'''<div class="row" style="min-height:var(--m-nav-h)"><span class="row g4 lnk f15" style="min-height:var(--m-touch)">{I("chevr",18,st="transform:rotate(180deg)")}步骤</span><span class="grow"></span><span class="f13 t3">{n} / 4</span></div>
  <div class="kk" style="margin-top:10px">{eyebrow}</div><div class="ttl" style="font-size:20px;margin-top:4px">{title}</div>'''


H2 = head(2, "第 2 步 · 授权项目与代码", "挑选 Bot 能用的仓库")
H3 = head(3, "第 3 步 · 环境与账号", "Bot 在哪儿复现、用谁登录")


def dock(nxt, off=False, back=True):
    b = '<button class="bigbtn mbtn-sec" style="width:96px">上一步</button>' if back else ''
    return f'<div class="bot2">{b}<button class="bigbtn pri{" off2" if off else ""}" style="flex:1">{nxt}</button></div>'


def seg(on, a="仅查看", b="可修改", icons=True):
    ia, ib = (I("eye", 13), I("edit", 13)) if icons else ("", "")
    return f'<div class="cc-m-seg"><span{" class=on" if on == 0 else ""}>{ia}{a}</span><span{" class=on" if on == 1 else ""}>{ib}{b}</span></div>'


def repo(name, path, mode, st, chips=""):
    ch = f'<div class="row g6" style="margin-top:8px">{chips}</div>' if chips else ""
    tune = '<span class="act">微调</span>' if mode else ""
    return f'''<div class="rp glass"><div class="row g8"><b class="f15 ell grow">{name}</b>{st}</div>
<div class="f12 t3 mono ell" style="margin-top:3px">{path}</div>{ch}
<div class="row" style="margin-top:8px">{seg(mode)}<span class="grow"></span>{tune}<span class="act rm">移出</span></div></div>'''


PROBED = f'<span class="okt">{CHECK}已探测</span>'
RO = '<span class="chp c-n">只读隔离</span>'
guess = lambda s: f'<span class="chp c-n mono">{s}</span>'
AI = '<span class="chp c-p">AI 推测</span>'
PICK = f'<div class="pick" style="margin-top:14px">{I("plus",16,2.2)}从已连来源挑选仓库</div>'


def filters(a, rw, ro):
    return f'<div class="ech" style="margin-top:12px"><span class="ec on">已选 {a}</span><span class="ec">可修改 {rw}</span><span class="ec">仅查看 {ro}</span></div>'


# ---- 第 2 步 ----
r1 = phone(f'''<div class="top2">{H2}{PICK}{filters(3, 2, 1)}
  <div class="gh2">公司代码平台<span class="chp c-n">已选 3</span></div>
  <div class="col g8">
  {repo("okr-web", "frontend/okr-web", 1, PROBED, guess("main") + guess("pnpm build") + AI)}
  {repo("okr-api", "backend/okr-api", 1, '<span class="wrn">待补配置</span>', '<span class="f12 t2">没推测出构建命令，点「微调」补上</span>')}
  {repo("ui-kit", "frontend/ui-kit", 0, RO)}
  </div></div>{dock("下一步：环境与账号")}''')


def prow(name, sub, state):
    box = {"on": f'<span class="cc-m-checkbox is-checked" style="color:#fff;display:inline-flex;align-items:center;justify-content:center">{CHECK}</span>',
           "off": '<span class="cc-m-checkbox"></span>',
           "in": f'<span class="cc-m-checkbox is-checked" style="color:#fff;display:inline-flex;align-items:center;justify-content:center">{CHECK}</span>'}[state]
    side = '<span class="f12 t3">已加入</span>' if state == "in" else ""
    return f'<div class="pr{" off" if state == "in" else ""}">{box}<div class="grow mn"><div class="f15 w6 ell">{name}</div><div class="f12 t3 ell" style="margin-top:2px">{sub}</div></div>{side}</div>'


r2 = phone(f'<div class="top2">{H2}{PICK}</div>', f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">挑选仓库</span><span class="f13 t3">取消</span></div>
  <div class="ech" style="margin-top:12px"><span class="ec on">公司代码平台</span><span class="ec">开源仓库</span></div>
  <div class="cc-m-search" style="margin-top:10px">{I("search",16)}<span class="grow">okr</span><span class="f12 t3">命中 4 个</span></div>
  <div class="gh2">frontend</div>
  <div class="glass" style="border-radius:16px;padding:0 12px">{prow("okr-web", "OKR 前端 · 默认分支 main", "in")}{prow("okr-mobile", "OKR 手机页 · 默认分支 main", "on")}</div>
  <div class="gh2">backend</div>
  <div class="glass" style="border-radius:16px;padding:0 12px">{prow("okr-api", "OKR 服务 · 默认分支 master", "on")}{prow("okr-report", "报表导出 · 默认分支 main", "off")}</div>
  <div class="hin">新加入的仓库默认「仅查看」，回到列表再切「可修改」。<br>电脑里的新目录要在电脑端选，手机读不到它们。</div>
  <button class="bigbtn pri" style="margin-top:14px">加入 2 个仓库</button></div>''')


def sel(v, sub=""):
    return f'<div class="cc-m-select"><span class="cc-sel-val">{v}</span><span class="cc-sel-sub">{sub}</span><span class="cc-sel-caret">{I("chevd",14)}</span></div>'


r3 = phone(f'<div class="top2">{H2}{PICK}</div>', f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">微调 · okr-api</span><span class="f13 t3">取消</span></div>
  <div class="flb">主干分支</div>{sel("master", "默认分支")}
  <div class="flb">包管理器</div>
  <div class="cc-m-seg"><span class="on">pnpm</span><span>npm</span><span>yarn</span></div>
  <div class="flb">构建命令</div>
  <div class="cc-m-input is-focus"><span class="mono grow">pnpm -F api build</span></div>
  <div class="hin">执行器断网试构建，不上传产物</div>
  <div class="flb">测试命令</div>
  <div class="cc-m-input"><span class="mono grow">pnpm test</span></div>
  <div class="row" style="min-height:var(--m-touch);margin-top:4px"><span class="f14 lnk">恢复全部 AI 推测</span></div>
  <div class="hin" style="margin-top:0">把几个仓库并进同一个项目，在电脑端的「微调」里做。</div>
  <button class="bigbtn pri" style="margin-top:14px">保存</button></div>''')

r4 = phone(f'''<div class="top2">{H2}{PICK}
  <div class="emp glass" style="margin-top:14px"><span class="ei">{I("code",24)}</span><b>还没有挑选仓库</b><p>至少加入一个仓库才能走下一步。<br>要让 Bot 改代码，把它切成「可修改」。</p></div></div>{dock("下一步：环境与账号", True)}''',
           '<div class="undo glass"><span class="grow">已移出 okr-web</span><span class="act">撤销</span></div>')

r5 = phone(f'''<div class="top2">{H2}
  <div class="emp glass" style="margin-top:16px"><span class="ei">{I("monitor",24)}</span><b>先在电脑上接代码来源</b><p>要填访问令牌，或选电脑里的代码目录，这一步只能在云匠桌面版里做。接好后回到这里接着挑仓库，进度是同一份。</p>
  <div class="cc-m-btn cc-m-btn-sec" style="margin:16px auto 0;width:max-content;padding:0 20px">接好了，刷新</div></div></div>{dock("回到步骤", back=False)}''')

# ---- 第 3 步 ----
SKIP = '<span class="grow"></span><span class="f13 t3" style="min-height:var(--m-touch);display:inline-flex;align-items:center">纯代码单可先跳过 ›</span>'
e1 = phone(f'''<div class="top2">{H3}
  <div class="ech" style="margin-top:14px"><span class="ec on">okr-web</span><span class="ec">okr-api</span></div>
  <div class="emp glass" style="margin-top:14px"><span class="ei">{I("globe",24)}</span><b>还没有环境</b><p>加上测试、联调或正式环境的入口，工单在哪儿发现的，Bot 就去哪儿复现。</p>
  <div class="cc-m-btn cc-m-btn-pri" style="margin:16px auto 0;width:max-content;padding:0 20px">{I("plus",15,2.4)}添加环境</div></div>
  <div class="row" style="margin-top:4px">{SKIP}</div></div>{dock("下一步：AI 体检")}''')

e2 = phone(f'<div class="top2">{H3}</div>', f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">添加环境</span><span class="f13 t3">取消</span></div>
  <div class="flb">环境类型</div>
  <div class="cc-m-seg"><span class="on">测试</span><span>联调</span><span>线上</span></div>
  <div class="flb">环境名称</div>
  <div class="cc-m-input"><span class="grow">测试环境</span></div>
  <div class="flb">入口地址</div>
  <div class="cc-m-input is-error"><span class="mono grow">test.example.com/okr</span></div>
  <div class="hin" style="color:var(--ink-red)">地址要以 http:// 或 https:// 开头</div>
  <button class="bigbtn pri off2" style="margin-top:16px">添加</button></div>''')


def acc(role, name, cred, perm, st, note=""):
    n = f'<div class="f12" style="margin-top:8px;line-height:1.5;color:var(--ink-red)">{note}</div>' if note else ""
    return f'''<div class="ac glass"><div class="row g8"><b class="f14">{role}</b><span class="grow"></span>{st}</div>
<div class="f13 t2 ell" style="margin-top:5px">{name}</div><div class="row g6" style="margin-top:8px">{cred}{perm}</div>{n}</div>'''


EDIT = f'<span class="chp c-e">{I("edit",11)}可以修改</span>'
VIEW = f'<span class="chp c-v">{I("eye",11)}只能查看</span>'
PW = '<span class="chp c-n">密码</span>'
e3 = phone(f'<div class="top2">{H3}</div>', f'''<div class="scrim"></div><div class="sheet">
  <div class="grab"></div>
  <div class="row g8"><span class="ttl grow">编辑账号 · 测试环境</span><span class="f13 t3">取消</span></div>
  <div class="flb">角色</div>
  <div class="cc-m-input"><span class="grow">普通员工</span></div>
  <div class="flb">登录方式</div>
  <div class="cc-m-seg"><span class="on">密码</span><span>Cookie</span></div>
  <div class="flb">账号</div>
  <div class="cc-m-input"><span class="grow">emp_test01</span></div>
  <div class="flb">密码</div>
  <div class="cc-m-input"><span class="grow t3">留空沿用原来的</span></div>
  <div class="err" style="margin-top:10px">登录失败：账号或密码没通过</div>
  <div class="flb">数据权限</div>
  {seg(1, "只能查看", "可以修改")}
  <div class="row" style="min-height:var(--m-touch);margin-top:4px"><span class="f14 lnk">保存前试登录</span><span class="grow"></span><span class="f14" style="color:var(--ink-red)">删除账号</span></div>
  <button class="bigbtn pri" style="margin-top:6px">保存并让 Bot 试登录</button></div>''')

e4 = phone(f'''<div class="top2">{H3}
  <div class="emp glass" style="margin-top:16px"><span class="ei">{I("edit",24)}</span><b>还没有可修改的仓库</b><p>环境登记在项目下面。先回第 2 步把至少一个仓库切成「可修改」，再给它的项目登记环境；也可以先跳过。</p>
  <div class="cc-m-btn cc-m-btn-sec" style="margin:16px auto 0;width:max-content;padding:0 20px">回第 2 步</div></div></div>{dock("下一步：AI 体检")}''')

e5 = phone(f'''<div class="top2">{H3}
  <div class="ech" style="margin-top:14px"><span class="ec on">测试环境 · 2</span><span class="ec">正式 · 1</span><span class="ec">{I("plus",14)}</span></div>
  <div class="row g6 f12 t3" style="margin-top:9px"><span class="mono">https://test.example.com/okr</span></div>
  <div class="err" style="margin-top:12px">连不上服务，请检查网络后重试</div>
  <div class="col g8" style="margin-top:12px">
  {acc("普通员工", "emp_test01", PW, EDIT, f'<span class="bad">{I("alert",13)}登录失败</span>', "账号或密码没通过，点开改")}
  {acc("OKR 管理员", "登录后由 Bot 识别", '<span class="chp c-o">Cookie · 至 11-20</span>', VIEW, f'<span class="wrn">{I("clock",13)}Cookie 已过期</span>')}
  </div>
  <div class="row"><span class="f14 lnk">+ 添加账号</span>{SKIP}</div></div>{dock("下一步：AI 体检")}''')


def board(title, items):
    cols = "".join(f'<div class="col3">{p}<div class="lbl">{t}<em>{d}</em></div></div>' for p, t, d in items)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{STYLE}</style></head><body><div class="board">{cols}</div><script src="icons.js"></script></body></html>'''


(OUT / "onboard-m-repos.html").write_text(board("第一次使用 · 第 2 步 · 移动端", [
    (r1, "授权项目与代码", "每个仓库单独定权限"),
    (r2, "挑选仓库", "按来源搜索，可多选"),
    (r3, "微调", "推测不对才改"),
    (r4, "移出后", "5 秒内可撤销"),
    (r5, "还没接代码来源", "说清为什么要去电脑"),
]), encoding="utf-8")
(OUT / "onboard-m-envs.html").write_text(board("第一次使用 · 第 3 步补充状态 · 移动端", [
    (e1, "还没有环境", "多个项目时先选项目"),
    (e2, "添加环境", "地址不对当场提示"),
    (e3, "编辑账号", "密码留空就不改"),
    (e4, "没有可修改仓库", "能回去改，也能跳过"),
    (e5, "登录没通过与断网", "说清原因，内容留着"),
]), encoding="utf-8")
print("ok: onboard-m-repos / onboard-m-envs generated")
