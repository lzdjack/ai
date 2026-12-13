#!/usr/bin/env python3
"""生成桌面客户端出错页：reference/src/v5/desktop-error-{net,server,page}.html（各 1440×900）。
窗口里的工作台打不开时（连不上服务器、服务器出错、页面崩溃或一直没画出来）不留白屏，换成这一页。
样式沿用 PC 闪屏（gen-splash.py）：同一套光环和图标，进度条的位置换成原因和按钮。
用法：python3 scripts/gen-desktop-error.py
"""
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"

STYLE = '''
.root{display:block;background:var(--wall)}
.aura{position:absolute;border-radius:50%;background:conic-gradient(from 210deg,#4F8BFF,#9B5CFF,#FF5FA8,#FFB14A,#4FD1FF,#4F8BFF);filter:blur(70px);opacity:.26}
html.dark .aura{opacity:.32}
.ring{position:absolute;border-radius:50%;border:1px solid color-mix(in srgb,var(--text) 6%,transparent)}
.stage{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center}
.ic{width:112px;height:112px;position:relative;filter:grayscale(.35);opacity:.92}
.badge{position:absolute;right:-6px;bottom:-4px;width:34px;height:34px;border-radius:50%;background:var(--btn-danger-bg);color:#fff;
  display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:800;border:3px solid var(--bg, #fff)}
html.dark .badge{border-color:#1B1D2A}
.h{font-size:26px;font-weight:700;color:var(--text);margin-top:26px;letter-spacing:.5px}
.p{font-size:14.5px;line-height:1.7;color:var(--text-2);margin-top:10px;text-align:center;max-width:520px}
.card{width:520px;margin-top:26px;padding:6px 18px}
.kv{display:flex;align-items:baseline;gap:16px;padding:11px 0;font-size:13.5px}
.kv+.kv{border-top:1px solid var(--hair)}
.kv b{width:64px;flex:none;color:var(--text-3);font-weight:500}
.kv span{color:var(--text);min-width:0}
.mono{font-family:var(--mono, "SF Mono", Menlo, monospace);font-size:13px}
.acts{display:flex;gap:12px;margin-top:26px;align-items:center}
.auto{display:inline-flex;align-items:center;gap:8px;margin-top:16px;font-size:12.5px;color:var(--text-3)}
.spin{width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--text) 15%,transparent);border-top-color:var(--blue);flex:none}
.ver{position:absolute;right:30px;top:26px;font-size:12px;color:var(--text-3)}
'''

CASES = {
    # 文件名后缀: (标题, 说明, [(左, 右, 等宽)], 主按钮, 自动重试)
    "net": ("连不上服务器", "云匠的服务器没有响应。确认服务器已经启动、这台电脑能访问它；<br>地址不对时，向管理员要新的安装包。",
            [("地址", "http://127.0.0.1:4120/", True), ("原因", "连接被拒绝：这个地址上没有服务在运行", False), ("时间", "11:42:08 · 已试 3 次", False)],
            "重试", True),
    "server": ("服务器出错了", "服务器返回了错误，可能正在重启或更新，稍后会自动重试；<br>一直这样，把出错信息发给管理员。",
               [("地址", "https://cloudcraft.example.com/", True), ("原因", "服务器返回 502：网关出错", False), ("时间", "11:42:08 · 已试 2 次", False)],
               "重试", True),
    "page": ("页面没能打开", "工作台页面出错了。重新加载通常就能恢复；<br>还不行，把出错信息发给管理员。",
             [("地址", "https://cloudcraft.example.com/", True), ("原因", "页面加载完了，但 15 秒内没有显示内容", False), ("时间", "11:42:08", False)],
             "重新加载", False),
}


def page(title, desc, rows, primary, auto):
    kv = "".join(f'<div class="kv"><b>{k}</b><span{" class=\"mono\"" if m else ""}>{v}</span></div>' for k, v, m in rows)
    retry = '<div class="auto"><span class="spin"></span>8 秒后自动重试</div>' if auto else ''
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>桌面客户端 · 出错页 · {title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{STYLE}</style></head><body><div class="root">
  <div class="ring" style="width:620px;height:620px;left:410px;top:-10px"></div>
  <div class="ring" style="width:900px;height:900px;left:270px;top:-150px"></div>
  <div class="aura" style="width:300px;height:300px;left:570px;top:90px"></div>
  <span class="ver">v1.0</span>
  <div class="stage">
    <div style="position:relative"><img class="ic" src="logo.svg" alt=""><span class="badge">!</span></div>
    <div class="h">{title}</div>
    <div class="p">{desc}</div>
    <div class="card glass cc-card">{kv}</div>
    <div class="acts">
      <button class="cc-btn cc-btn-lg cc-btn-pri" style="min-width:120px">{primary}</button>
      <button class="cc-btn cc-btn-lg cc-btn-glass">复制出错信息</button>
    </div>
    {retry}
  </div>
</div></body></html>'''


old = OUT / "desktop-error.html"
if old.exists():
    old.unlink()
for key, c in CASES.items():
    (OUT / f"desktop-error-{key}.html").write_text(page(*c), encoding="utf-8")
print("ok")
