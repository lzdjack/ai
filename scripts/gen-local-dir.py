"""本机代码目录（M3k）：首次开工第 1 步还没加目录时的卡片，和「增减目录」抽屉。

在 gen-plugin-dist 生成的 onboard-pc-1-plugins.html（第 1 步定稿）上改：
- onboard-pc-1-local.html：本机代码目录卡还没加目录（虚线卡、「选择目录 ›」）
- onboard-pc-1-local-dirs.html：点「增减目录 ›」打开的抽屉（目录、找到的仓库、怎么用）
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I  # noqa: E402

base = (OUT / "onboard-pc-1-plugins.html").read_text(encoding="utf-8")

# 定稿里「本机代码目录」那张已授权的卡
m = re.search(r'<div class="ccard">\s*<div class="row g10">\s*<span class="cic" style="background:linear-gradient\(155deg,#5AA0FF,#2B6BFF\)">.*?增减目录 ›</span></div>\s*</div>', base, re.S)
assert m, "onboard-pc-1-plugins.html 里找不到本机代码目录卡"
local_done = m.group(0)

# ---------------- 第 1 步：还没加目录 ----------------
local_empty = f'''<div class="ccard addc" style="justify-content:flex-start;align-items:stretch;gap:8px">
          <div class="row g10">
            <span class="cic" style="background:linear-gradient(155deg,#5AA0FF,#2B6BFF)">{I("folder",17,2)}</span>
            <div class="grow" style="min-width:0">
              <div class="row g6"><b class="f14">本机代码目录</b><span class="tag tg-p" style="height:18px;font-size:10.5px">本机执行器</span></div>
              <div class="f12 t3 ell" style="margin-top:2px">tita 的 MacBook Pro</div>
            </div>
          </div>
          <div class="cmeta">{I("branch",13,None,"color:var(--ink-blue)")}<span class="ell">不用远端令牌 · Bot 在副本里改，你的文件不动</span></div>
          <div class="cfoot"><span>还没选目录</span><span class="act">选择目录 ›</span></div>
        </div>'''
p_empty = base.replace(local_done, local_empty, 1)
p_empty = p_empty.replace("代码源 2 个已连通", "代码源 1 个已连通", 1)
assert "还没选目录" in p_empty and "代码源 1 个已连通" in p_empty
(OUT / "onboard-pc-1-local.html").write_text(p_empty, encoding="utf-8")

# ---------------- 「增减目录」抽屉 ----------------
CSS = '''<style>
.ic3{width:40px;height:40px;border-radius:11px;display:flex;align-items:center;justify-content:center;color:#fff;flex:none}
.flab{font-size:12.5px;font-weight:700;color:var(--text-2);margin-bottom:7px;display:flex;align-items:center;gap:6px}
.flab span{font-weight:400;color:var(--text-3);font-size:11.5px}
.droot{border-radius:15px;background:var(--glass-2);border:1px solid var(--hair);overflow:hidden}
.droot-h{display:flex;align-items:center;gap:9px;padding:10px 13px;min-width:0}
.droot-h .p{font-size:13px;font-weight:600}
.droot-h .n{font-size:12px;color:var(--text-3);white-space:nowrap}
.droot-h .n.warn{color:var(--ink-orange)}
.drm{height:var(--ctl-xs);padding:0 10px;border-radius:var(--r-sm);background:var(--fill);font-size:12px;font-weight:600;color:var(--text-2);display:inline-flex;align-items:center;white-space:nowrap;flex:none}
.drepo{display:flex;align-items:center;gap:9px;padding:8px 13px 8px 40px;border-top:1px solid var(--hair);font-size:12.5px;min-width:0}
.drepo .b{font-size:11.5px;color:var(--text-3);white-space:nowrap}
.dhow{border-radius:15px;padding:12px 14px;background:color-mix(in srgb,var(--blue) 7%,var(--fill));border:1px solid color-mix(in srgb,var(--blue) 22%,transparent);display:flex;flex-direction:column;gap:8px}
.dhow-r{display:flex;align-items:flex-start;gap:9px;font-size:12.5px;line-height:1.55;color:var(--text-2)}
.dhow-r b{color:var(--text);font-weight:600}
</style>'''


def root(path, count, repos, warn=False):
    rows = "".join(
        f'<div class="drepo">{I("git",14,2,"color:var(--text-3)")}<span class="mono ell grow">{name}</span>'
        f'<span class="b">{I("branch",11,2.2)} {branch}</span><span class="b">最近提交 {when}</span></div>'
        for name, branch, when in repos)
    return (f'<div class="droot"><div class="droot-h">{I("folder",16,2,"color:var(--ink-blue)")}'
            f'<span class="p mono ell grow">{path}</span><span class="n{" warn" if warn else ""}">{count}</span>'
            f'<span class="drm">移出</span></div>{rows}</div>')


DRW = CSS + f'''
<div class="cc-scrim"></div>
<div class="cc-drawer">
  <div class="cc-drawer-hd">
    <span class="ic3" style="background:linear-gradient(155deg,#5AA0FF,#2B6BFF)">{I("folder",19,2)}</span>
    <div class="grow" style="min-width:0">
      <div style="font-size:18px;font-weight:800">本机代码目录</div>
      <div class="f12 t3" style="margin-top:2px">这台电脑：tita 的 MacBook Pro · 开着云匠时才能修这些仓库</div>
    </div>
    <span class="cc-close">{I("x",16,2.2)}</span>
  </div>
  <div class="cc-drawer-bd" style="gap:14px">
    <div>
      <div class="flab">目录<span>选放代码的目录，里面的 Git 仓库会自动找出来</span></div>
      <div class="col" style="gap:9px">
        {root("~/workspace", "找到 3 个仓库", [("tita-okr-web", "master", "2 小时前"), ("tita-okr-api", "master", "1 天前"), ("design-tokens", "main", "5 天前")])}
        {root("~/code/payroll-web", "这个目录就是仓库", [])}
        {root("~/Downloads/demo", "没找到 Git 仓库", [], warn=True)}
      </div>
      <div class="row g10" style="margin-top:10px">
        <button class="cc-btn cc-btn-md cc-btn-glass">{I("plus",14,2.4,"color:var(--ink-blue)")}添加目录</button>
        <span class="f12 t3">会打开系统的选择文件夹窗口</span>
      </div>
    </div>
    <div class="dhow">
      <div class="dhow-r">{I("lock",14,2,"color:var(--ink-blue);margin-top:2px;flex:none")}<span><b>代码不上传：</b>修单时在这台电脑上复制一份，Bot 只在副本里改；你目录里的文件不动</span></div>
      <div class="dhow-r">{I("branch",14,2,"color:var(--ink-blue);margin-top:2px;flex:none")}<span><b>修好的分支放回原仓库：</b>审核看的是这个分支的改动，比如 <span class="mono">fix/okr/M-12</span></span></div>
      <div class="dhow-r">{I("check",14,2.4,"color:var(--ink-blue);margin-top:2px;flex:none")}<span><b>合入时：</b>目录里没有没提交的改动就一起更新到合入后的样子；有的话先不合，提示你先提交或收起</span></div>
    </div>
  </div>
  <div class="cc-drawer-ft">
    <button class="cc-btn cc-btn-lg cc-btn-sec">取消</button>
    <span class="grow"></span>
    <span class="f12 t3">保存后在第 2 步挑要修的仓库</span>
    <button class="cc-btn cc-btn-lg cc-btn-pri">保存（4 个仓库）</button>
  </div>
</div>'''

assert base.count('</div><script src="icons.js">') == 1
p_dirs = base.replace('</div><script src="icons.js">', DRW + '</div><script src="icons.js">', 1)
(OUT / "onboard-pc-1-local-dirs.html").write_text(p_dirs, encoding="utf-8")
print("ok: onboard-pc-1-local, onboard-pc-1-local-dirs")
