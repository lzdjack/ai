"""AC10 工作台区块编辑页，沿用 PC 外壳和结果卡零件（06 §16.19）。"""
from pathlib import Path

from pages_pc import u_list, u_stats
from shell_pc import I, page

OUT = Path(__file__).resolve().parents[1] / "reference/src/v5"

# 零件缩略图。图形对应可放入的内容，尺寸和颜色由工作台主题决定。
LAYOUTS = {
    "分栏": [(1, 1, 21, 26), (26, 1, 21, 26)],
    "标签页": [(1, 1, 14, 6), (18, 1, 14, 6), (35, 1, 12, 6), (1, 10, 46, 17)],
    "分组": [(1, 1, 22, 4), (1, 8, 46, 8), (1, 19, 46, 8)],
    "区块": [(1, 1, 46, 26), (6, 6, 13, 16), (22, 6, 20, 6), (22, 15, 20, 7)],
}
SHAPES = {
    "数字": "M5 19v-6 M12 19V4 M19 19V9",
    "文字": "M4 7V4h16v3 M12 4v16 M8 20h8",
    "表格": "M3 4h18v16H3z M3 10h18 M3 15h18 M10 10v10",
    "进度": "M4 9a3 3 0 0 0 0 6h16a3 3 0 0 0 0-6z M5 12h7",
    "按钮": "M12 17H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5 M14 12l3 9 2-4 4-2z",
}

CSS = """<style>
.layout-editor {display:flex; flex:1; flex-direction:column; gap:14px; min-width:0}
.layout-editor .le-body {display:grid; grid-template-columns:240px 1fr 312px; gap:14px; flex:1; min-height:0}
.layout-editor .le-hd {display:flex; align-items:center; gap:var(--sp-2); padding:0 var(--sp-5);
  height:calc(var(--ctl-lg) + var(--sp-5)); border-bottom:1px solid var(--hair); font-size:var(--fs-lg)}
.layout-editor .le-group {display:flex; flex-direction:column; gap:var(--sp-4); padding:var(--sp-5)}
.layout-editor .le-group + .le-group {border-top:1px solid var(--hair)}
.layout-editor .le-grid {display:grid; grid-template-columns:1fr 1fr; gap:var(--sp-3)}
.layout-editor .le-grid button {flex-direction:column; height:calc(var(--ctl-lg) + var(--ctl-sm))}
.layout-editor .le-canvas {display:flex; flex-direction:column; justify-content:center; margin:var(--sp-3); padding:var(--sp-5);
  border:1px solid var(--hair); border-radius:var(--r-xl);
  background:radial-gradient(var(--border-ctl) 1px, transparent 1px) center / var(--sp-5) var(--sp-5), var(--hover-tint)}
.layout-editor .le-selection {position:relative; margin-top:var(--sp-4); outline:2px solid var(--blue);
  box-shadow:0 0 0 var(--sp-1) var(--focus-halo); border-radius:var(--r-lg); padding:var(--sp-5) var(--sp-4) var(--sp-4)}
.layout-editor .le-tools {position:absolute; right:var(--sp-3); top:calc(-1 * var(--sp-4));
  background:var(--glass-elev); box-shadow:var(--shadow-pop); border-radius:var(--r-md); padding:0 var(--sp-1)}
.layout-editor .le-drop {height:calc(var(--ctl-lg) + var(--sp-4)); border:1px dashed var(--border-ctl-hover);
  border-radius:var(--r-lg); justify-content:center; color:var(--text-3)}
</style>"""


def layout_tile(name, rects):
    shapes = "".join(
        f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="2" fill="currentColor" '
        f'fill-opacity="{0.16 if i else 0.36}" stroke="currentColor" stroke-opacity=".62"/>'
        for i, (x, y, w, h) in enumerate(rects))
    return (f'<button class="cc-btn cc-btn-glass"><svg width="48" height="28" viewBox="0 0 48 28" '
            f'style="color:var(--ink-blue)">{shapes}</svg>{name}</button>')


GRIP = ('<svg width="12" height="16" viewBox="0 0 12 16" fill="currentColor">'
        + "".join(f'<circle cx="{x}" cy="{y}" r="1.2"/>' for x in (3, 9) for y in (2, 8, 14)) + '</svg>')


def part(label, tone):
    icon = {"链接": "link", "列表": "list"}.get(label)
    glyph = I(icon, 17) if icon else (
        f'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" '
        f'stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="{SHAPES[label]}"/></svg>')
    return (f'<button class="cc-menu-item"><span class="cc-uis-ic" style="color:var(--ink-{tone})">'
            f'{glyph}</span><span class="grow w6">{label}</span><span class="row t3">{GRIP}</span></button>')


def parts():
    layouts = "".join(layout_tile(name, rects) for name, rects in LAYOUTS.items())
    blocks = "".join(part(k, tone) for k, tone in (
        ("数字", "teal"), ("文字", "text-3"), ("列表", "blue"), ("表格", "teal"),
        ("进度", "orange"), ("链接", "purple"), ("按钮", "purple")))
    return f'''<aside class="glass pn">
      <div class="le-hd">{I("layers",17)}<b>零件</b><span class="grow"></span><span class="t3 f12">拖到预览区添加</span></div>
      <div class="le-group"><b class="f13 t2">布局</b><div class="le-grid">{layouts}</div></div>
      <div class="le-group"><b class="f13 t2">内容与操作</b><div class="col g6">{blocks}</div></div>
    </aside>'''


def metric(count, label, tone, icon):
    value = f'<span class="row"><span class="grow">{count}</span>{I(icon,18)}</span>'
    return value, label, tone


def preview():
    # find_tickets：每个数字取对应条件的 total，列表取同一查看人的待审核结果。
    stats = u_stats(metric(3, "待我审核", "blue", "review"),
                    metric(1, "等我答复", "orange", "msg"),
                    metric(5, "修复中", "green", "bot"))
    tickets = u_list([
        ("发起审批时点击分组，界面卡住", "M-20871 · 审批中心 · 第 2 轮"),
        ("切换考核周期后，进度条没有刷新", "M-20855 · 绩效管理 · 第 1 轮"),
        ("导出周报时，跨月的任务重复出现", "M-20836 · 工作周报 · 第 1 轮"),
    ], btn="查交付记录")
    return f'''<main class="glass pn">
      <div class="le-hd">{I("eye",17)}<b>预览</b><span class="grow"></span>
        <span class="row g6 f12 t2">按你的权限显示</span>
        <button class="cc-icon-btn">{I("refresh",15)}</button></div>
      <div class="le-canvas grow">
        <section class="cc-card cc-uis" style="width:100%;padding:var(--sp-6);gap:var(--sp-6);box-shadow:var(--shadow);backdrop-filter:var(--blur-panel)">
          <div class="cc-uis-hd"><span class="cc-uis-ic" style="color:var(--ink-blue)">{I("inbox",17)}</span>
            <b class="grow" style="font-size:var(--fs-xl)">我的工单</b><span class="cc-uis-note row g6">{I("folder",14)}全部项目</span></div>
          {stats}
          <div class="le-selection col g12">
            <div class="le-tools row">
              <button class="cc-btn cc-btn-ghost cc-btn-xs" style="color:var(--ink-blue)">{GRIP}列表</button>
              <button class="cc-btn cc-btn-xs cc-btn-ghost">{I("copy",15)}</button>
              <button class="cc-btn cc-btn-xs cc-btn-ghost">{I("more",16)}</button>
            </div>
            <div class="row g8">{I("list",17,style="color:var(--ink-blue)")}<b style="font-size:var(--fs-base)">待我审核</b><span class="cc-count">3</span></div>
            {tickets}
          </div>
          <div class="le-drop row g6 f13">{I("plus",16)}拖到这里添加零件</div>
        </section>
      </div>
    </main>'''


def select(label, value, icon):
    return f'''<div class="col g6"><span class="f12 t2 w6">{label}</span><span class="cc-select">
      {I(icon,15,style="color:var(--text-3)")}<span class="cc-sel-val">{value}</span><span class="cc-sel-caret">{I("chevd",13)}</span></span></div>'''


def properties():
    fields = "".join(f'<span class="row g8 f13"><span class="cc-checkbox is-checked">{I("check",12,2.5)}</span>{k}</span>'
                     for k in ("工单号", "项目", "修复轮次"))
    return f'''<aside class="glass pn">
      <div class="le-hd">{I("settings",17)}<b>属性</b><span class="cc-tag cc-tag-b">{I("list",13)}列表</span></div>
      <div class="le-group">
        <div class="col g6"><span class="f12 t2 w6">标题</span><span class="cc-input"><input value="待我审核"></span></div>
      </div>
      <div class="le-group">
        <div class="row g8"><b class="grow f13">数据来源</b><span class="cc-tag cc-tag-t">{I("lock",11)}只读</span></div>
        {select("查询", "查找工单", "search")}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-2)">
          {select("项目", "全部项目", "folder")}
          {select("筛选条件", "待我审核", "filter")}
        </div>
      </div>
      <div class="le-group">
        <b class="f13">标题下方显示</b>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:var(--sp-4)">
          {fields}<span class="row g8 f13"><span class="cc-checkbox"></span>优先级</span>
        </div>
      </div>
      <div class="le-group">
        <div class="col g6">
          <div class="row g8 f13"><b class="grow">显示「查交付记录」按钮</b><span class="cc-switch on"></span></div>
          <span class="t3 f12">点击后，AI 同事会查询这张工单的交付记录。</span>
        </div>
      </div>
      <div class="grow"></div>
      <div style="padding:var(--sp-5)"><div class="cc-banner cc-banner-info">{I("shield",17,style="flex:none")}
        <div><b>按查看人的权限查询</b><br>只保存布局和查询条件。同事打开时，看到的是等自己审核的工单。</div></div></div>
    </aside>'''


def editor():
    return f'''{CSS}<div class="layout-editor">
      <div class="glass pn row g12" style="flex-direction:row;padding:var(--sp-4) var(--sp-5)">
        <div class="col g4">
          <span class="row g4 f12 t3"><span class="row g4 w6" style="color:var(--ink-blue)">{I("chevl",12)}工作台</span> / 编辑区块</span>
          <span class="row g8"><b style="font-size:var(--fs-xl)">我的工单</b><span class="cc-tag cc-tag-o">未保存</span></span>
        </div>
        <span class="grow"></span>
        <span class="f12 t2">需要「搭界面」权限，保存后对整个空间生效</span>
        <button class="cc-btn cc-btn-glass">{I("history",16)}历史版本</button>
        <button class="cc-btn cc-btn-glass">取消</button><button class="cc-btn cc-btn-pri">{I("check",15,2.4)}保存并生效</button>
      </div>
      <div class="le-body">{parts()}{preview()}{properties()}</div>
    </div>'''


(OUT / "pc-layout-editor.html").write_text(page("工作台 · 编辑区块", "chat", editor()), encoding="utf-8")
