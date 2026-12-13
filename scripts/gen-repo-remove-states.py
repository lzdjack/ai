#!/usr/bin/env python3
"""第 2 步 · 移出仓库补图（2026-12-10）：定稿 `PC-步骤器-2-授权项目与代码` 每行右侧有「×」（移出授权列表），
没画点了以后的样子。这里补两张，叠加在 onboard-pc-2.html 上：
1. 移出后可撤销：那一行直接消失，计数跟着变，列表下方出撤销条（和删除连接器同一个撤销条，回收站天数照设置）；
2. 还在用不能移出：有没结束的工单在改这个仓库时不移出，那一行变红框，写明是哪几张单、等结束再移出。
用法：python3 scripts/gen-repo-remove-states.py（依赖 gen-onboard.py 先出 onboard-pc-2.html）
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))

base = (OUT / "onboard-pc-2.html").read_text(encoding="utf-8")

CSS = '''<style>
.prow.rw.busy{border-color:color-mix(in srgb,var(--red) 46%,transparent);box-shadow:0 6px 18px -12px color-mix(in srgb,var(--red) 50%,transparent)}
.prow.rw.busy .rmb{background:var(--fill);color:var(--text-2)}
.pwarn{display:flex;align-items:center;gap:5px;margin-top:5px;font-size:12px;font-weight:600;color:var(--ink-red);white-space:nowrap}
.pwarn .tkn{font-family:var(--mono, "JetBrains Mono", monospace);font-weight:600;color:var(--ink-blue)}
.rundo{display:flex;align-items:center;gap:10px;margin:0 0 10px;padding:9px 14px;border-radius:12px;background:var(--glass-elev);border:1px solid var(--stroke)}
.rundo .udot{width:7px;height:7px;border-radius:50%;background:var(--orange);flex:none}
.rundo .ugo{color:var(--ink-blue);font-weight:600;font-size:12px;white-space:nowrap}
</style>'''


def I(n, s=16, w=None, st=""):
    return f'<i data-i="{n}" data-s="{s}"' + (f' data-w="{w}"' if w else '') + (f' style="{st}"' if st else '') + '></i>'


def sub(html, old, new, count=1):
    assert old in html, old
    return html.replace(old, new, count)


def with_css(html, title):
    html = sub(html, "<title>第一次使用 · 授权项目与代码</title>", f"<title>第一次使用 · {title}</title>")
    return sub(html, "</head>", CSS + "</head>")


API_START = '          <div class="prow ro">\n            <span class="pic" style="background:linear-gradient(155deg,#4FD6E6,#0E8FB3)">API</span>'
NOTE = '      <div class="note" style="margin-bottom:10px;padding:8px 13px">'

# ---------- 1. 移出后可撤销 ----------
i = base.index(API_START)
j = base.index('        </div>\n\n        <!-- 分组 2', i)
removed = base[:i] + base[j:]
for old, new in [
    ("在已选的 4 个仓库中筛选…", "在已选的 3 个仓库中筛选…"),
    ('<span class="fchip on">已选<em>4</em></span>', '<span class="fchip on">已选<em>3</em></span>'),
    ('<span class="fchip">仅查看<em>2</em></span>', '<span class="fchip">仅查看<em>1</em></span>'),
    ('<span class="scnt">已选 2 / 28</span>', '<span class="scnt">已选 1 / 28</span>'),
    ("主动选入的这 4 个仓库", "主动选入的这 3 个仓库"),
    ("仅查看 2 个</span>", "仅查看 1 个</span>"),
]:
    removed = sub(removed, old, new)
removed = sub(removed, NOTE,
              '      <div class="rundo" role="status"><span class="udot"></span>'
              '<span class="f12 t2 grow">刚才移出了仓库 <span class="w6 mono">be/tita-okr-api</span>，30 天内可以恢复</span>'
              '<span class="ugo">撤销 ›</span></div>\n' + NOTE)
removed = with_css(removed, "移出仓库后可撤销")

# ---------- 2. 还在用不能移出 ----------
busy = sub(base, '          <div class="prow rw">\n            <span class="pic" style="background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">OKR</span>',
           '          <div class="prow rw busy">\n            <span class="pic" style="background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">OKR</span>')
busy = sub(busy, '''                <span class="tune">微调 ›</span>
              </div>
            </div>''', f'''                <span class="tune">微调 ›</span>
              </div>
              <div class="pwarn">{I("alert",13,2.4)}还有 2 张没结束的工单在改这个仓库（<span class="tkn">#128</span>、<span class="tkn">#131</span>），等它们结束再移出</div>
            </div>''')
busy = with_css(busy, "仓库还在用不能移出")

(OUT / "onboard-pc-2-removed.html").write_text(removed, encoding="utf-8")
(OUT / "onboard-pc-2-in-use.html").write_text(busy, encoding="utf-8")
print("ok: onboard-pc-2-removed, onboard-pc-2-in-use")
