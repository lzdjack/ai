#!/usr/bin/env python3
"""代码改动 · 已看文件补图（2026-12-09）：定稿 `PC-代码改动` 左栏底部「已看文件 1 / 3」只是进度，
标已看只能在代码右上角勾。这里画用户提的做法：点开文件就算已看（右上角「已看」同时勾上，离开后这一行变淡），
底部加「全部已读」一次标完；想待会儿再看就在右上角取消。外壳复用 shell_pc.py、pc.css 的 .ftree / .frow / .cl。
用法：python3 scripts/gen-code-seen-states.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_pc import I, board_page  # noqa: E402

CSS = '''.root{height:1060px;padding:22px 28px;box-sizing:border-box}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:16px 18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0;min-width:0}.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px;flex:none}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;overflow:hidden;display:flex}
.ftree{height:100%;box-sizing:border-box}
.frow.seen:not(.on) .nm,.frow.seen:not(.on) .dir,.frow.seen:not(.on) .num{opacity:.5}
.ft{padding:10px 8px 4px;border-top:1px solid var(--hair);border-radius:0 0 10px 10px}
.rd{margin-left:10px;height:24px;padding:0 9px;border-radius:7px;display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:var(--ink-blue);background:color-mix(in srgb,var(--blue) 12%,transparent)}
.ft .row{min-height:24px}
.ft .pg10{margin:0}
.ft .pg10.done i{background:var(--btn-ok-bg)}
.code{font-size:13px;line-height:24px;color:var(--text)}'''

FILES = [("m", "GroupPicker.tsx", "src/approval/", "+18", "−8"),
         ("m", "useMembers.ts", "src/approval/hooks/", "+14", "−4"),
         ("a", "abortable.ts", "src/utils/", "+6", "")]

CODE = {
    "GroupPicker.tsx": [(47, "    reqRef.current = req;"), (48, "    req.promise.then(list =&gt; {"),
                        (49, "      if (req.aborted) return;"), (50, "      setMembers(list);")],
    "useMembers.ts": [(12, "  const [list, setList] = useState([]);"), (13, "  const reqRef = useRef(null);"),
                      (14, "  useEffect(() =&gt; () =&gt; reqRef.current?.abort(), []);"), (15, "  return { list, reqRef };")],
    "abortable.ts": [(1, "export function abortable(p) {"), (2, "  let aborted = false;"),
                     (3, "  return { promise: p, abort: () =&gt; (aborted = true),"), (4, "    get aborted() { return aborted; } };")],
}


def frow(st, nm, dirn, a, d, on, seen):
    cls = "frow" + (" on" if on else "") + (" seen" if seen else "")
    return (f'<div class="{cls}"><span class="st st-{st}">{st.upper()}</span>'
            f'<div class="col grow" style="min-width:0;line-height:1.2"><span class="w6 ell nm">{nm}</span><span class="f11 t3 ell dir">{dirn}</span></div>'
            f'<span class="f11 num" style="color:var(--ink-green)">{a}</span><span class="f11 num" style="color:var(--ink-red)">{d}</span></div>')


def foot(n, total):
    if n == total:
        right = f'<span class="row g4 f12 w6" style="color:var(--ink-green)">{I("check",12,3)}全部看完 · {n} / {total}</span>'
        label = '<span class="f12 t2 grow">已看文件</span>'
    else:
        right = f'<span class="f12 w6 num">{n} / {total}</span><span class="rd">{I("check",12,3)}全部已读</span>'
        label = '<span class="f12 t2 grow">已看文件</span>'
    pct = n * 100 // total
    return (f'<div class="col g6 ft"><div class="row">{label}{right}</div>'
            f'<span class="pg10{" done" if n == total else ""}"><i style="width:{pct}%;background:var(--blue)"></i></span></div>'
            if n != total else
            f'<div class="col g6 ft"><div class="row">{label}{right}</div><span class="pg10 done"><i style="width:100%"></i></span></div>')


def pane(cur, seen_set):
    ft = ['<div class="ftree">',
          f'<div class="row g6" style="padding:2px 8px 8px">{I("folder",14,style="color:var(--text-3)")}<span class="f12 w6 grow">tita-approval-web</span><span class="f11 t3">3 个文件</span></div>']
    for st, nm, dirn, a, d in FILES:
        ft.append(frow(st, nm, dirn, a, d, nm == cur, nm in seen_set))
    ft.append('<span class="grow"></span>')
    ft.append(foot(len(seen_set), len(FILES)))
    ft.append('</div>')
    st, _, dirn, a, d = next(f for f in FILES if f[1] == cur)
    on = cur in seen_set
    cbx = f'<span class="cbx{" on" if on else ""}">{I("check",12,3) if on else ""}</span>'
    code = "".join(f'<div class="cl add"><span class="n"></span><span class="n" style="width:36px">{n}</span><span class="s">+</span><span class="c">{c}</span></div>' for n, c in CODE[cur])
    diff = f'''<div class="grow col" style="min-width:0">
  <div class="row g8" style="height:42px;padding:0 14px;border-bottom:1px solid var(--hair)"><span class="st st-{st}" style="width:16px;height:16px;border-radius:4px;font-size:10px;font-weight:800;color:#fff;display:flex;align-items:center;justify-content:center">{st.upper()}</span><span class="mono f12 w6 ell">{dirn}{cur}</span><span class="f12 num" style="color:var(--ink-green)">{a}</span><span class="grow"></span>{cbx}<span class="f12 t2">已看</span></div>
  <div class="code" style="padding-top:4px">{code}</div>
</div>'''
    return "".join(ft) + diff


def tile(no, name, when, body):
    return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'


def p_states():
    t1 = tile(1, "点开就算已看", "点哪个文件，那个文件就算已看，右上角「已看」同时勾上",
              pane("GroupPicker.tsx", {"GroupPicker.tsx"}))
    t2 = tile(2, "看过的变淡", "离开看过的文件，那一行的名字和数字变淡；没看的照常",
              pane("useMembers.ts", {"GroupPicker.tsx", "useMembers.ts"}))
    t3 = tile(3, "全部已读 · 全部看完", "底部「全部已读」一次标完；全部看过后进度条变绿，按钮不再显示",
              pane("abortable.ts", {"GroupPicker.tsx", "useMembers.ts", "abortable.ts"}))
    t4 = tile(4, "留着待会儿再看", "还没细看就在右上角取消「已看」：数字退回，「全部已读」回来",
              pane("abortable.ts", {"GroupPicker.tsx", "useMembers.ts"}))
    return board_page("代码改动 · 已看文件", f'<div class="eb">{t1}{t2}{t3}{t4}</div>', CSS)


(OUT / "pc-code-seen-states.html").write_text(p_states(), encoding="utf-8")
print("ok: pc-code-seen-states")
