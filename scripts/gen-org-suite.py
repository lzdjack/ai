#!/usr/bin/env python3
"""生成组织架构与权限体系配套 UI 设计图（亮色 + 暗色）：
1. reference/src/v5/pc-org-defaults.html     (1440×900)  → PC-组织-部门默认设置
2. reference/src/v5/pc-member-edit.html      (1440×900)  → PC-组织-添加编辑成员
3. reference/src/v5/pc-member-handoff.html   (1440×900)  → PC-组织-停用交接
4. reference/src/v5/pc-roles.html            (1440×900)  → PC-设置-角色与权限（M1 桌面端内置 + 克隆角色矩阵）
5. reference/src/v5/join-existing-pc.html    (1440×900)  → PC-已注册成员确认加入
6. reference/src/v5/m-org-members.html       (1440×1000) → 移动端-组织与成员
7. reference/src/v5/web-admin-blueprint.html (1440×900)  → PC-企业管理后台-蓝图（M2/M3 Web /admin 组织树）
8. reference/src/v5/web-admin-roles.html     (1440×900)  → PC-企业管理后台-角色策略（M2/M3 Allow/Deny 规则）
9. reference/src/v5/web-admin-org.html       (1440×900)  → PC-企业管理后台-组织架构（M2 上线的外壳与导航）
10. reference/src/v5/web-admin-entry.html    (1440×900)  → PC-企业管理后台-进入与失效（头像菜单入口、交接失效、未进入、无权限）
11. reference/src/v5/web-admin-policies.html (1440×900)  → PC-企业管理后台-允许与拒绝规则（M2p-2 上线的规则列表与权限模拟）
12. reference/src/v5/web-admin-policy-edit.html (1440×900) → PC-企业管理后台-新建规则（M2p-2 的新建 / 编辑弹窗）
13. reference/src/v5/web-admin-scoped.html   (1440×900)  → PC-企业管理后台-配置下发与锁定（M2p-3 空间默认值与锁定）
14. reference/src/v5/web-admin-domains.html  (1440×900)  → PC-企业管理后台-域名验证（M2p-4 添加域名与 DNS 验证）
15. reference/src/v5/web-admin-audit.html    (1440×900)  → PC-企业管理后台-安全审计（M2p-5 按时间 / 类型筛选与导出）
16. reference/src/v5/web-admin-domain-join.html (1440×900) → PC-企业管理后台-域名自动加入（M3o 同域注册自动进空间、每天复查）
17. reference/src/v5/web-admin-group.html    (1440×900)  → PC-企业管理后台-集团汇总（M3q 集团下各空间的汇总，看不到单）
21. reference/src/v5/web-admin-group-none.html 等 (1440×900) → PC-企业管理后台-所属集团-未加入 / -已加入、邀请空间加入、添加集团管理员、集团入口与确认、改集团名称、集团改名冲突与没有权限（M3q）

用法：python3 scripts/gen-org-suite.py
"""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "reference" / "src" / "v5"
sys.path.insert(0, str(ROOT / "scripts"))
from shell_m import status  # noqa: E402
from shell_pc import I, page  # noqa: E402
from pages_pc import p_members, set_left, aside  # noqa: E402


# ---------- 共用包装 ----------
def dialog_pc(title, dialog_html):
    """组织与成员页上的居中弹窗（.cc-dialog-lg 650px，高度随内容，.scrim 轻遮罩）。"""
    base = page(title, "set", p_members())
    return base.replace('<script src="icons.js">', f'<div class="scrim"></div>{dialog_html}<script src="icons.js">', 1)


def ck_box(on=True, bg="var(--btn-pri-bg)"):
    if on:
        return (f'<span style="width:18px;height:18px;border-radius:6px;background:{bg};color:#fff;'
                f'display:inline-flex;align-items:center;justify-content:center;flex:none">{I("check",12,2.6)}</span>')
    return '<span style="width:18px;height:18px;border-radius:6px;border:1.5px solid var(--border-ctl-hover);background:var(--glass-2);flex:none"></span>'


# =====================================================================
# 1. PC-组织-部门默认设置（居中弹窗 .cc-dialog-lg）
# =====================================================================
def build_org_defaults():
    def proj_row(name, perm, tone, note):
        return f'''<div class="row g10" style="padding:8px 10px;border-radius:10px;background:var(--fill)">
  <span class="ic-box" style="width:24px;height:24px;border-radius:7px;background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">{I("layers",12)}</span>
  <span class="f13 w6" style="width:62px;flex:none">{name}</span>
  <span class="f11 t3 grow ell">{note}</span>
  <span class="cc-select cc-select-sm {tone}" style="width:130px;flex:none">
    <span class="cc-sel-val">{perm}</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span>
  </span>
</div>'''

    drawer = f'''<div class="cc-dialog cc-dialog-lg" data-pin="drawer-defaults" style="position:absolute;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog)">
  <div class="cc-drawer-hd">
    <span class="ic-box" style="width:36px;height:36px;border-radius:10px;background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">{I("layers",18,2.2)}</span>
    <div class="col grow">
      <div class="f17 w7">OKR 产研 · 部门默认配置</div>
      <div class="f12 t3" style="margin-top:2px">新成员加入后自动套用 · 个人账号不会被继承</div>
    </div>
    <span class="cc-close">{I("x",15,2.2)}</span>
  </div>
  <div class="cc-drawer-bd">
    <div class="col g6">
      <div class="row"><span class="f12 w7 t2">1. 默认授权项目与操作权限</span><span class="tag tg-b" style="height:18px;font-size:10.5px;margin-left:auto">属于多个部门时取合集</span></div>
      <div class="col g6">
        {proj_row("OKR", "可修改代码", "is-green", "本部门负责的项目 · 默认可改工单和代码")}
        {proj_row("审批", "仅查看", "is-blue", "跨组联调对照 · 禁止修改审批仓代码")}
        {proj_row("考勤", "禁止访问", "", "非关联部门默认不可见工单与仓库")}
      </div>
    </div>

    <div class="col g6">
      <div class="row"><span class="f12 w7 t2">2. 已接入的共享连接器与测试账号</span><span class="f11 t3" style="margin-left:auto">列出空间里共用的连接器</span></div>
      <div class="card" style="padding:8px 12px;gap:6px">
        <div class="row g8">{ck_box()}<span class="f12 w6 grow">代码源连接器（只读拉取与隔离试构建）</span><span class="tag tg-g" style="height:18px;font-size:10px">已继承</span></div>
        <div class="row g8" style="padding-top:6px;border-top:1px solid var(--hair)">{ck_box()}<span class="f12 w6 grow">外部工单采集（按所选项目动态收单）</span><span class="tag tg-g" style="height:18px;font-size:10px">已继承</span></div>
        <div class="row g8" style="padding-top:6px;border-top:1px solid var(--hair)">{ck_box()}<span class="f12 w6 grow">OKR 测试环境（<span class="mono">普通员工 / 观察员</span> 2 个共享账号）</span><span class="tag tg-b" style="height:18px;font-size:10px">加密保存</span></div>
      </div>
    </div>

    <div class="col g6">
      <div class="row"><span class="f12 w7 t2">3. 部门默认 Skills 规范</span><span class="f11 t3" style="margin-left:auto">随入驻自动挂载（3 项）</span></div>
      <div class="row g6" style="flex-wrap:wrap">
        <span class="tag tg-p" style="height:24px;padding:0 10px">页面交互回归 v1 · 常驻</span>
        <span class="tag tg-b" style="height:24px;padding:0 10px">OKR 权限边界校验 · 按需</span>
        <span class="tag tg-n" style="height:24px;padding:0 10px">React 表单防抖 v2 · 按需</span>
        <span class="lnk f12 w6" style="margin-left:4px">+ 挂载 Skill</span>
      </div>
    </div>

    <div class="col g6" style="padding:10px 12px;border-radius:14px;background:color-mix(in srgb,var(--red) 6%,var(--glass-2));border:1px solid color-mix(in srgb,var(--red) 28%,transparent)">
      <div class="row g6">
        {I("shield",14,2.2,"color:var(--ink-red)")}
        <span class="f12 w7" style="color:var(--ink-red)">安全红线（下级只能收紧，不能放宽）</span>
      </div>
      <div class="f11 t2" style="line-height:1.5">
        <b style="color:var(--text)">个人账号不会继承</b>：个人代码令牌、发布和回滚账号只能本人填写和使用，部门默认设置和管理员都不能代填。
      </div>
      <div class="row g10" style="padding-top:4px;border-top:1px solid var(--hair)">
        <span class="f12 grow">低权限协作成员只能用本部门的共享测试账号</span>
        <span class="cc-switch on is-disabled"></span>
      </div>
    </div>
  </div>
  <div class="cc-drawer-ft">
    <span class="f11 t3 grow">保存后记入安全审计，从下一轮修复开始生效</span>
    <button class="cc-btn cc-btn-sm cc-btn-glass">取消</button>
    <button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",13,2.6)}保存部门默认配置</button>
  </div>
</div>'''
    return dialog_pc("部门默认配置 · 组织与成员", drawer)


# =====================================================================
# 2. PC-组织-添加编辑成员（居中弹窗 .cc-dialog-lg）
# =====================================================================
def build_member_edit():
    drawer = f'''<div class="cc-dialog cc-dialog-lg" data-pin="drawer-member-edit" style="position:absolute;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog)">
  <div class="cc-drawer-hd">
    <span class="av" style="width:36px;height:36px;font-size:13px;background:linear-gradient(150deg,#A5B4FC,#6366F1)">宋工</span>
    <div class="col grow">
      <div class="f17 w7">编辑成员 · 宋工</div>
      <div class="f12 t3" style="margin-top:2px"><span class="mono">song@vendor.io</span> · 外部协作者 · 能做什么只看角色和授权范围</div>
    </div>
    <span class="cc-close">{I("x",15,2.2)}</span>
  </div>
  <div class="cc-drawer-bd" style="gap:10px">
    <div style="display:grid;grid-template-columns:1fr 1.35fr;gap:10px">
      <div class="cc-field">
        <div class="cc-field-hd">预设权限模板</div>
        <div class="cc-seg cc-seg-sm">
          <span>标准成员</span>
          <span class="on" style="color:var(--ink-orange)">外部低权协作者</span>
        </div>
      </div>
      <div class="cc-field">
        <div class="cc-field-hd">主部门（AI 费用记在这个部门）</div>
        <div class="cc-select cc-select-sm">
          <span class="cc-sel-val">OKR 产研</span>
          <span class="cc-sel-sub">云匠研发中心</span>
          <span class="cc-sel-caret">{I("chevd",12)}</span>
        </div>
      </div>
    </div>

    <div class="row g8" style="padding:8px 11px;border-radius:11px;background:color-mix(in srgb,var(--orange) 9%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 35%,transparent)">
      {I("shield",15,2.1,"color:var(--ink-orange);flex:none")}
      <div class="f11 t2" style="line-height:1.5">
        <b style="color:var(--ink-orange)">这个角色默认只能看授权的项目：</b>看不到全体成员目录、共享参考仓库，AI 也不会跨项目检索。需要更多权限时<b>在角色或授权范围里打开</b>。
      </div>
    </div>

    <div style="display:grid;grid-template-columns:1.2fr .9fr;gap:10px">
      <div class="cc-field">
        <div class="cc-field-hd">虚线借调部门（可选）</div>
        <div class="cc-input cc-input-sm">
          <span class="tag tg-b" style="height:20px;font-size:10.5px">审批产研 ×</span>
          <span class="f12 t3">+ 添加借调部门</span>
        </div>
      </div>
      <div class="cc-field">
        <div class="cc-field-hd">借调 / 账号到期日</div>
        <div class="cc-input cc-input-sm">
          {I("clock",13,style="color:var(--text-3)")}
          <span class="mono f12 grow">2026-12-31</span>
          <span class="f11 t3">到期自动收权</span>
        </div>
      </div>
    </div>

    <div class="cc-field">
      <div class="cc-field-hd">角色与授权（拒绝优先于允许）</div>
      <div class="card" style="padding:8px 10px;gap:6px">
        <div class="row g8">
          <span class="tag tg-g" style="height:20px;font-size:10.5px">允许</span>
          <span class="f12 w6 grow">项目级角色：OKR · 研发成员（仅修本单 & 提交审查）</span>
          <span class="f11 t3">作用域：OKR</span>
        </div>
        <div class="row g8" style="padding-top:6px;border-top:1px solid var(--hair)">
          <span class="tag tg-r" style="height:20px;font-size:10.5px">拒绝</span>
          <span class="f12 w6 grow">明确拒绝：考勤跨部门仓库 · 管理全局 AI · 扩展插件的写操作</span>
          <span class="lnk f11">改策略</span>
        </div>
      </div>
    </div>

    <div class="cc-field">
      <div class="cc-field-hd"><span>外部平台账号（按已接入的工单平台显示）</span><span class="cc-field-hint">没接工单平台时不显示</span></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <div class="cc-input cc-input-sm"><span class="sc10 sc-j">工单源 1</span><span class="mono f12 grow">song_ext</span><span class="f11" style="color:var(--ink-green)">已关联</span></div>
        <div class="cc-input cc-input-sm"><span class="sc10 sc-t">工单源 2</span><span class="f12 grow" style="color:var(--ink-orange)">未关联</span><span class="lnk f11">去匹配</span></div>
      </div>
    </div>

    <div class="row g10" style="padding:8px 11px;border-radius:11px;background:var(--well);border:1px solid var(--hair)">
      <div class="col grow">
        <span class="f12 w6">私有部署 · 一次性重置密码链接</span>
        <span class="f11 t3">仅私有部署且没有邮件服务时显示；云端版管理员不能代改密码</span>
      </div>
      <button class="cc-btn cc-btn-xs cc-btn-glass">{I("key",12)}生成链接（30 分钟有效）</button>
    </div>
  </div>
  <div class="cc-drawer-ft">
    <button class="cc-btn cc-btn-sm cc-btn-red" style="margin-right:auto">停用并交接</button>
    <button class="cc-btn cc-btn-sm cc-btn-glass">取消</button>
    <button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",13,2.6)}保存成员配置</button>
  </div>
</div>'''
    return dialog_pc("添加/编辑成员 · 组织与成员", drawer)


# =====================================================================
# 3. PC-组织-停用交接（居中弹窗 .cc-dialog-lg）
# =====================================================================
def build_member_handoff():
    def chk_row(title, sub):
        return f'''<div class="row g10" style="padding:8px 10px;border-radius:10px;background:var(--well)">
  {ck_box(True, "var(--btn-pri-bg)")}
  <div class="col grow"><span class="f12 w6">{title}</span><span class="f11 t3">{sub}</span></div>
</div>'''

    drawer = f'''<div class="cc-dialog cc-dialog-lg" data-pin="drawer-handoff" style="position:absolute;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog)">
  <div class="cc-drawer-hd">
    <span class="av" style="width:36px;height:36px;font-size:13px;background:linear-gradient(150deg,#C8CCD4,#8A909B)">赵磊</span>
    <div class="col grow">
      <div class="f17 w7">停用成员与待办交接 · 赵磊</div>
      <div class="f12 t3" style="margin-top:2px"><span class="mono">zhao@company.com</span> · OKR 产研 · 停用后立即退出他的所有登录</div>
    </div>
    <span class="cc-close">{I("x",15,2.2)}</span>
  </div>
  <div class="cc-drawer-bd">
    <div class="col g8" style="padding:12px 14px;border-radius:14px;background:color-mix(in srgb,var(--orange) 10%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 36%,transparent)">
      <div class="row g8">
        <span class="ck" style="background:var(--btn-warn-bg);width:18px;height:18px;font-size:11px;font-weight:800">!</span>
        <span class="f13 w7">检测到 3 项未完结在途资产，必须先指定接替人</span>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:2px">
        <div class="card" style="padding:8px 10px"><div class="f11 t3">待审核代码</div><div class="f15 w7" style="color:var(--ink-orange);margin-top:2px">1 张</div><div class="f11 t3">TK-20852 · 第 2 轮</div></div>
        <div class="card" style="padding:8px 10px"><div class="f11 t3">待原平台确认</div><div class="f15 w7" style="margin-top:2px">1 条</div><div class="f11 t3">Tita #4419</div></div>
        <div class="card" style="padding:8px 10px"><div class="f11 t3">本机 Runner</div><div class="f15 w7" style="color:var(--ink-red);margin-top:2px">1 台在线</div><div class="f11 t3">macbook-zhao</div></div>
      </div>
    </div>

    <div class="cc-field">
      <div class="cc-field-hd"><span>接替负责人</span><span class="cc-field-req">*</span><span class="cc-field-hint">优先推荐同部门 OKR 负责人</span></div>
      <div class="cc-select">
        <span class="av" style="width:22px;height:22px;font-size:10px;background:linear-gradient(150deg,#8FD8C9,#3FAE9A)">张某</span>
        <span class="cc-sel-val">张某</span>
        <span class="cc-sel-sub">负责人 · OKR 产研 · 当前负载 2 张单</span>
        <span class="cc-sel-caret">{I("chevd",13)}</span>
      </div>
    </div>

    <div class="col g8">
      <div class="f12 w7 t2">确认后一次完成以下动作（任何一步失败都会全部撤销）</div>
      {chk_row("将 1 张待审单与 1 条原平台待办移交至 张某", "按手动指定记录，之后原平台同步过来也不会改回去")}
      {chk_row("立即让赵磊在所有设备上退出登录，并停用他的个人执行器", "断开 macbook-zhao，清理他电脑上的执行任务")}
      {chk_row("永久保留赵磊的历史审核意见、发布签署及不可篡改审计署名", "只停用他的成员身份和权限，历史记录一条都不删改")}
    </div>
  </div>
  <div class="cc-drawer-ft">
    <span class="f11 t3 grow">操作不可撤销，若日后复职可由管理员重新启用</span>
    <button class="cc-btn cc-btn-sm cc-btn-glass">取消</button>
    <button class="cc-btn cc-btn-sm cc-btn-red">{I("shield",13,2.2)}确认停用并移交给 张某</button>
  </div>
</div>'''
    return dialog_pc("停用交接 · 组织与成员", drawer)


# =====================================================================
# 4. PC-设置-角色与权限（Core 固定权限 + 已启用连接器/插件动态注册权限）
# =====================================================================
def build_pc_roles():
    def ritem(name, cnt, sub=None, on=False, tag=None):
        tg = f'<span class="tag {tag[1]}" style="height:17px;font-size:9.5px;margin-left:auto">{tag[0]}</span>' if tag else f'<span class="ot-cnt">{cnt}</span>'
        sub_h = f'<div class="f10 t3" style="margin-top:1px;padding-left:19px">{sub}</div>' if sub else ""
        return f'''<div class="col" style="gap:1px">
  <div class="ot-item{" on" if on else ""}" style="height:30px">{I("shield" if not sub else "layers",12)}<span class="ell">{name}</span>{tg}</div>{sub_h}
</div>'''

    def perm_row(label, desc, state):
        if state == "on":
            ctl = '<span class="cc-switch on"></span>'
        elif state == "off":
            ctl = '<span class="cc-switch"></span>'
        elif state == "disabled_off":
            ctl = '<span class="cc-switch is-disabled"></span>'
        elif state == "locked_off":
            ctl = '<span class="tag tg-r" style="height:20px;font-size:10px;white-space:nowrap">' + I("lock", 10) + ' 安全锁</span>'
        else:
            ctl = '<span class="cc-switch on is-disabled"></span>'
        return f'''<div class="row g8" style="padding:6px 0;border-top:1px solid var(--hair);min-width:0">
  <div class="col grow" style="min-width:0"><span class="f12 w6 ell">{label}</span><span class="f11 t3 ell">{desc}</span></div>
  {ctl}
</div>'''

    def mcard(name, grad, dept, scope):
        return f'''<div class="row g8" style="padding:6px 10px;border-radius:10px;background:var(--well);border:1px solid var(--hair)">
  <span class="av" style="width:22px;height:22px;font-size:9.5px;background:linear-gradient(150deg,{grad})">{name}</span>
  <span class="f12 w6">{name}</span>
  <span class="f11 t3 grow ell">{dept} · {scope}</span>
  <span class="f11 lnk">移出</span>
</div>'''

    css = '''<style>
.role-wrap{display:flex;flex:1;min-height:0}
.role-side{width:214px;flex:none;border-right:1px solid var(--hair);padding:12px 9px;display:flex;flex-direction:column;gap:4px;background:color-mix(in srgb,var(--text) 1.8%,transparent)}
.ot-h{display:flex;align-items:center;padding:4px 6px;font-size:11px;font-weight:700;color:var(--text-3)}
.ot-item{display:flex;align-items:center;gap:6px;padding:0 8px;border-radius:9px;font-size:12px;color:var(--text-2);white-space:nowrap}
.ot-item.on{background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue);font-weight:700}
.ot-cnt{margin-left:auto;font-size:11px;color:var(--text-3);font-weight:600}
.ot-item.on .ot-cnt{color:var(--ink-blue)}
.role-main{flex:1;min-width:0;padding:11px 16px;display:flex;flex-direction:column;gap:8px;overflow:hidden}
.grp-lbl{font-size:11px;font-weight:700;color:var(--text-3);display:flex;align-items:center;gap:6px;margin-top:2px}
.pgrid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
.pcard{min-width:0;border-radius:14px;padding:9px 12px 4px;background:var(--glass-2);border:1px solid var(--stroke);overflow:hidden}
.pcard.dim{opacity:.68;background:var(--well)}
.pcard .ph0{font-size:12px;font-weight:700;color:var(--text);margin-bottom:4px;display:flex;align-items:center;gap:6px}
.admin-portal{padding:9px 10px;border-radius:12px;background:var(--well);border:1px solid var(--hair);display:flex;flex-direction:column;gap:3px}
</style>'''

    main = f'''{css}<main class="glass pn grow" style="min-width:0">
<header class="thead"><div class="row g10"><div class="col grow"><div class="row g10"><h1>成员与身份</h1><span class="cc-seg cc-seg-xs" data-pin="mem-role-seg"><span>成员与部门</span><span class="on">角色与权限 7</span></span></div><div class="f12 t3" style="margin-top:3px">内置权限始终显示 · 装了连接器或插件后，它们的权限会自动出现在下面（没装不显示）</div></div>
  <button class="cc-btn cc-btn-sm cc-btn-pri" data-pin="clone-role-btn">{I("plus",14,2.4)}从模板克隆角色</button></div></header>
<div class="role-wrap">
  <div class="role-side">
    <div class="ot-h"><span class="grow">内置角色（5 · 安全锁定）</span></div>
    {ritem("空间所有者", "1")}
    {ritem("空间管理员", "2", tag=("禁代审", "tg-r"))}
    {ritem("项目负责人", "3")}
    {ritem("研发成员", "12")}
    {ritem("外部低权协作者", "2", tag=("作用域", "tg-o"))}
    <div class="ot-h" style="margin-top:6px"><span class="grow">轻量自定义（2 · 模板克隆）</span></div>
    {ritem("代码合入协同专员", "2", sub="克隆自 研发成员 · 仅补合入权限", on=True)}
    {ritem("QA 验收员", "2", sub="克隆自 研发成员 · 仅复测与退回")}
    <span class="grow"></span>
    <div class="admin-portal" data-pin="admin-roles-portal">
      <div class="row g6"><span class="f12 w7" style="color:var(--ink-blue)">拒绝优先于允许</span><span class="grow"></span>{I("shield",12,style="color:var(--ink-blue)")}</div>
      <div class="t3" style="font-size:10.5px;line-height:1.4">新装的插件默认不给任何角色授权</div>
    </div>
  </div>
  <div class="role-main">
    <div class="row g10" style="padding:9px 13px;border-radius:14px;background:color-mix(in srgb,var(--blue) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--blue) 22%,transparent)">
      <span class="ic-box" style="width:28px;height:28px;border-radius:8px;background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">{I("layers",14)}</span>
      <div class="col grow" style="min-width:0">
        <div class="row g8" style="flex-wrap:wrap;row-gap:4px"><span class="f13 w7" style="white-space:nowrap">代码合入协同专员</span><span class="tag tg-p" style="height:18px;font-size:10px">基于「成员」复制</span><span class="tag tg-g" style="height:18px;font-size:10px">新插件默认不授权</span></div>
        <div class="f11 t3" style="margin-top:2px">只记录你改动过的权限；安全红线（不能代审、个人账号不能共用）任何角色都不能打开</div>
      </div>
      <button class="cc-btn cc-btn-xs cc-btn-glass">重命名</button>
      <button class="cc-btn cc-btn-xs cc-btn-pri">{I("check",12,2.5)}保存权限</button>
    </div>

    <div class="grp-lbl"><span>一、内置权限（工单、MR 与发布，始终存在）</span></div>
    <div class="pgrid">
      <div class="pcard">
        <div class="ph0">{I("code",13,style="color:var(--ink-blue)")}<span>工单、MR 与内置发布红线</span></div>
        {perm_row("查看项目与 Bug 单", "只能看所属部门和授权项目里的", "on")}
        {perm_row("响应 Bot / 发起内置发布任务", "授权项目内提修、发测试与正式流水线", "on")}
        {perm_row("审核别人负责的代码", "只有本单修复人可以，不能修改", "locked_off")}
        {perm_row("搭团队界面", "团队看板和各处的团队区块", "off")}
      </div>
      <div class="pcard">
        <div class="ph0">{I("shield",13,style="color:var(--ink-red)")}<span>组织、全局 AI 与凭据安全锁</span></div>
        {perm_row("查看部门树与同事目录", "低权限角色默认关闭", "on")}
        {perm_row("管理全局 AI / 部门架构 / 成员", "仅限具备管理权限的角色", "off")}
        {perm_row("共用或代用别人的个人账号", "任何角色都不行，不能修改", "locked_off")}
      </div>
    </div>

    <div class="grp-lbl"><span>二、已安装的连接器和插件带来的权限（没装不显示，停用后置灰保留）</span></div>
    <div class="pgrid">
      <div class="pcard">
        <div class="ph0">{I("branch",13,style="color:var(--ink-green)")}<span class="grow ell">代码源连接器 · GitLab</span><span class="tag tg-g" style="height:17px;font-size:9.5px">已启用</span></div>
        {perm_row("合入测试 / 主分支 MR", "还需要操作人自己的代码平台账号有效", "on")}
        {perm_row("读取 MR 流水线状态", "只读同步检查结果", "on")}
      </div>
      <div class="pcard dim">
        <div class="ph0">{I("history",13,style="color:var(--text-3)")}<span class="grow ell">市场插件 · 紧急回滚</span><span class="tag tg-o" style="height:17px;font-size:9.5px">已停用 · 保留快照</span></div>
        {perm_row("执行紧急回滚", "插件已停用，暂不可用", "disabled_off")}
        <div class="row f11" style="padding:4px 0 6px;border-top:1px solid var(--hair)"><span class="t3 grow">去插件市场启用后恢复可配</span><span class="lnk w6">去启用 ›</span></div>
      </div>
    </div>

    <div class="card" style="padding:8px 12px;flex:1;min-height:0;gap:6px">
      <div class="row g8">
        <span class="sec grow">已绑定「代码合入协同专员」的成员（2）</span>
        <button class="cc-btn cc-btn-xs cc-btn-glass" data-pin="bind-member-btn">{I("plus",12,2.4)}按角色批量添加成员</button>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        {mcard("张某","#8FD8C9,#3FAE9A","OKR 产研","作用域：OKR 项目")}
        {mcard("王某","#7FB2FF,#4C7DF0","审批产研","作用域：审批 + OKR 项目")}
      </div>
    </div>
  </div>
</div>
</main>'''

    right = aside(
        '''<div class="card" style="padding:12px 14px"><div class="row"><div class="mini grow" style="margin:0">插件带来的权限</div><span class="tag tg-b">说明</span></div>
  <div class="f12 t2" style="margin-top:6px;line-height:1.6">装了插件后，它的权限出现在第二组。<b>没装的插件不显示</b>；停用后置灰，设置保留；新装的插件默认不给现有角色授权，需要你手动打开。</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">一个操作要同时满足 4 条</div>
  <div class="f12 t2" style="margin-top:6px;line-height:1.6">
    <b style="color:var(--text)">1. 插件可用</b>：已安装且本项目已启用<br>
    <b style="color:var(--ink-red)">2. 安全红线</b>：不能代审、个人账号不共用<br>
    <b style="color:var(--text)">3. 角色权限</b>：有拒绝规则时以拒绝为准<br>
    <b style="color:var(--text)">4. 本人账号</b>：要用到的个人账号当前有效</div></div>''',
        '''<div class="card" style="padding:12px 14px"><div class="mini">为什么用「模板克隆」</div>
  <div class="f12 t2" style="margin-top:6px;line-height:1.6">从内置角色复制一份再改，既能按需放开协作权限，又不会碰到安全红线；以后新装的插件也不会自动给它授权。</div></div>''',
        w=246,
    )
    return page("角色与权限 · 成员与身份", "set", set_left("成员与身份") + main + right)


# =====================================================================
# 6 & 7. PC-企业管理后台（M2/M3 Web /admin 共用浏览器壳）
# =====================================================================
WEB_ADMIN_NAV_BLUEPRINT = [
    ("users", "多级组织架构树与同步", "48", "org"),
    ("shield", "企业域名验证与 SSO", "2", "sso"),
    ("lock", "角色策略", "7", "roles"),
    ("layers", "配置下发与安全锁定", "4", "scoped"),
    ("zap", "配额账单与安全审计", "", "audit"),
]
# M2 实际上线的导航（02「/admin 口径」）：飞书同步、SSO、集团视图留 M3，计费配额不做；每项随对应任务上线
WEB_ADMIN_NAV_M2 = [
    ("users", "组织架构", "24", "org"),
    ("lock", "角色策略", "", "roles"),
    ("layers", "配置下发与锁定", "", "scoped"),
    ("globe", "域名验证", "", "domains"),
    ("key", "单点登录", "", "sso"),
    ("vault", "数据加密", "", "encryption"),
    ("shield", "安全审计", "", "audit"),
]
WEB_ADMIN_SIDE_BLUEPRINT = '''<div class="card" style="padding:10px 11px;gap:4px">
          <div class="f11 w7">从工作台进入</div>
          <div class="f11 t2" style="line-height:1.5">管理员在桌面端「设置」底部点「管理后台」，不用重新登录。</div>
        </div>'''
WEB_ADMIN_PILL_BLUEPRINT = "企业管理后台 · 网页版（二期蓝图，不在桌面端设置里）"


def web_admin_wrap(title, url_path, active_nav, body_html, nav_items=None, side_bottom=None,
                   pill=WEB_ADMIN_PILL_BLUEPRINT, back_link=True,
                   brand=("星辰研发中心", "网页管理后台", "#3478F6,#5B21B6", "shield"), brand_edit=False):
    css = '''
.root{background:var(--wall);padding:18px;display:flex;flex-direction:column;gap:12px}
.bwin{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;overflow:hidden;border:1px solid var(--stroke)}
.bbar{height:48px;padding:0 16px;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--hair);background:color-mix(in srgb,var(--glass-2) 78%,transparent)}
.dots{display:flex;gap:7px}.dots i{width:11px;height:11px;border-radius:50%;display:block}
.urlbox{height:30px;padding:0 12px;border-radius:9px;background:var(--well);border:1px solid var(--hair);display:flex;align-items:center;gap:8px;min-width:340px;font-size:12px;color:var(--text-2)}
.wbody{flex:1;min-height:0;display:flex}
.wside{width:254px;flex:none;border-right:1px solid var(--hair);padding:16px 12px;display:flex;flex-direction:column;gap:4px;background:color-mix(in srgb,var(--text) 2%,transparent)}
.wnav{height:38px;padding:0 10px;border-radius:10px;display:flex;align-items:center;gap:9px;font-size:13px;color:var(--text-2);font-weight:500}
.wnav.on{background:color-mix(in srgb,var(--blue) 14%,transparent);color:var(--ink-blue);font-weight:700}
.wmain{flex:1;min-width:0;padding:18px 22px;display:flex;flex-direction:column;gap:14px;overflow:hidden}
.wgrid{flex:1;min-height:0;display:grid;grid-template-columns:1.02fr 1.18fr;gap:14px}
.wcard{border-radius:16px;padding:14px 16px;background:var(--glass-2);border:1px solid var(--stroke);display:flex;flex-direction:column;gap:10px;min-height:0}
.tnode{display:flex;align-items:center;gap:7px;height:30px;padding:0 9px;border-radius:8px;font-size:12.5px}
.tnode.on{background:color-mix(in srgb,var(--blue) 13%,transparent);color:var(--ink-blue);font-weight:700}
'''
    nav_items = nav_items or WEB_ADMIN_NAV_BLUEPRINT
    side_bottom = WEB_ADMIN_SIDE_BLUEPRINT if side_bottom is None else side_bottom
    pill_html = (f'<span class="pill" style="height:26px;padding:0 12px;border-radius:13px;background:color-mix(in srgb,var(--purple) 14%,transparent);color:var(--ink-purple);font-size:11.5px;font-weight:700">{I("layers",12)}{pill}</span>' if pill else "")
    back_html = '<span class="f12 lnk w6" style="white-space:nowrap">返回桌面工作台 ↗</span>' if back_link else ""
    edit_html = f'<span class="cc-btn cc-btn-xs cc-btn-ghost" style="width:28px;padding:0">{I("edit",13,2.2)}</span>' if brand_edit else ""
    side_html = "".join(
        f'<div class="wnav{" on" if key == active_nav else ""}">{I(ic,15)}<span class="grow ell">{t}</span>'
        f'<span class="f11 t3 mono">{cnt}</span></div>' for ic, t, cnt, key in nav_items
    )
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body><div class="root">
  <div class="bwin glass">
    <div class="bbar">
      <div class="dots"><i style="background:#FF5F57"></i><i style="background:#FEBC2E"></i><i style="background:#28C840"></i></div>
      <div class="urlbox"><span class="dot" style="width:7px;height:7px;background:var(--green)"></span><span class="mono">https://craft.company.com{url_path}</span><span class="tag tg-g" style="height:18px;font-size:10px;margin-left:auto">已登录</span></div>
      {pill_html}
      <span class="grow"></span>
      {back_html}
    </div>
    <div class="wbody">
      <aside class="wside">
        <div class="row g10" style="padding:4px 6px 12px;border-bottom:1px solid var(--hair);margin-bottom:6px">
          <span class="ic-box" style="width:32px;height:32px;border-radius:9px;background:linear-gradient(155deg,{brand[2]})">{I(brand[3],16,2)}</span>
          <div class="col{" grow" if brand_edit else ""}"><span class="f13 w7">{brand[0]}</span><span class="f11 t3">{brand[1]}</span></div>{edit_html}
        </div>
        {side_html}
        <span class="grow"></span>
        {side_bottom}
      </aside>
      <main class="wmain">{body_html}</main>
    </div>
  </div>
</div>
<script src="icons.js"></script></body></html>'''


def build_web_admin():
    body = f'''<div class="row g10">
      <div class="col grow">
        <div class="row g8"><span class="f20 w7">组织治理与多级安全中心</span><span class="tag tg-p">企业蓝图 M2 / M3</span></div>
        <div class="f12 t3" style="margin-top:2px">集团多事业部 · 飞书组织架构同步 · 企业域名验证 · 配置下发 · 安全审计导出</div>
      </div>
      <button class="cc-btn cc-btn-sm cc-btn-glass">{I("refresh",13)}立即同步飞书通讯录</button>
      <button class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}新建子节点</button>
    </div>
    <div class="wgrid">
      <div class="wcard">
        <div class="row g8">
          <span class="f14 w7 grow">多级组织架构</span>
          <span class="tag tg-g">飞书已同步 · 12 分钟前</span>
        </div>
        <div class="col g4" style="padding:8px;border-radius:12px;background:var(--well);border:1px solid var(--hair);flex:1">
          <div class="tnode w7">{I("chevd",12)}<span>云匠集团</span><span class="mono f11 t3" style="margin-left:auto">48 人</span></div>
          <div class="tnode" style="padding-left:22px;font-weight:600">{I("chevd",12)}<span>星辰研发中心</span><span class="tag tg-n" style="height:17px;font-size:10px;margin-left:auto">飞书同步</span></div>
          <div class="tnode" style="padding-left:40px">{I("layers",12)}<span>基础架构与安全部</span><span class="f11 t3" style="margin-left:auto">10 人</span></div>
          <div class="tnode on" style="padding-left:40px">{I("layers",12)}<span>业务产研 · OKR 与审批</span><span class="f11" style="margin-left:auto;color:var(--ink-blue)">22 人</span></div>
          <div class="tnode" style="padding-left:60px">{I("users",12)}<span>OKR 前端一组（主部门）</span><span class="f11 t3" style="margin-left:auto">6 人</span></div>
          <div class="tnode" style="padding-left:60px">{I("users",12)}<span>审批重构虚线借调组</span><span class="tag tg-b" style="height:17px;font-size:10px;margin-left:auto">12/31 到期</span></div>
          <div class="tnode" style="padding-left:40px">{I("layers",12)}<span>外部协作专项池</span><span class="tag tg-o" style="height:17px;font-size:10px;margin-left:auto">受限范围</span></div>
          <div class="tnode" style="padding-left:22px">{I("chevd",12)}<span>商业化事业部（独立工作空间）</span><span class="f11 t3" style="margin-left:auto">16 人</span></div>
        </div>
        <div class="f11 t3" style="line-height:1.5">多人同时调整组织架构时会自动防冲突；飞书同步来的部门和手工建的部门都标明来源。</div>
      </div>

      <div class="col g12" style="min-height:0">
        <div class="wcard" style="padding:12px 14px;gap:8px">
          <div class="row g8">
            <span class="f14 w7 grow">企业域名验证与单点登录（同事注册后自动加入）</span>
            <span class="tag tg-g">DNS TXT 已验证</span>
          </div>
          <div class="row g10" style="padding:8px 10px;border-radius:10px;background:var(--well)">
            <span class="mono f12 w7">company.com</span>
            <span class="tag tg-b">SAML 2.0 + 飞书 OIDC</span>
            <span class="f11 t2 grow ell">新注册同事验证后直接提示加入星辰研发中心，告别孤岛</span>
            <span class="cc-switch on"></span>
          </div>
        </div>

        <div class="wcard" style="padding:12px 14px;gap:8px">
          <div class="row g8">
            <span class="f14 w7 grow">下发到部门和项目的配置</span>
            <span class="tag tg-r">4 项已锁定</span>
          </div>
          <div class="row g10" style="padding:7px 10px;border-radius:10px;background:var(--fill)">
            <span class="f12 w6 grow">1. 安全策略（高风险单不能在手机上快速通过 / 管理员不能代审）</span>
            <span class="tag tg-r" style="height:18px;font-size:10px">下级只能收紧</span>
          </div>
          <div class="row g10" style="padding:7px 10px;border-radius:10px;background:var(--fill)">
            <span class="f12 w6 grow">2. AI 网关令牌、个人代码令牌和发布账号</span>
            <span class="tag tg-n" style="height:18px;font-size:10px">单独保存 · 不向下继承</span>
          </div>
        </div>

        <div class="wcard" style="padding:12px 14px;gap:8px;flex:1">
          <div class="row g8">
            <span class="f14 w7 grow">按部门统计费用 &amp; 安全审计</span>
            <span class="lnk f11 w6">导出合规 CSV ›</span>
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
            <div class="card" style="padding:8px 10px"><div class="f11 t3">OKR 产研</div><div class="f14 w7" style="margin-top:2px">$142.8 · 38 单</div></div>
            <div class="card" style="padding:8px 10px"><div class="f11 t3">基础架构部</div><div class="f14 w7" style="margin-top:2px">$68.4 · 19 单</div></div>
            <div class="card" style="padding:8px 10px"><div class="f11 t3">安全审计事件</div><div class="f14 w7" style="color:var(--ink-green);margin-top:2px">防篡改保护已开启</div></div>
          </div>
          <div class="row g8 f11 t2" style="padding:6px 8px;border-radius:8px;background:var(--well)">
            <span class="tag tg-r" style="height:17px;font-size:10px">安全审计</span>
            <span class="mono">15:02</span>
            <span class="grow ell">林某 将 宋工 设为「外部低权协作者」，并把赵磊的待审单移交出去 · 从工作台进入管理后台</span>
            <span class="tag tg-n" style="height:17px;font-size:10px">仅管理员</span>
          </div>
        </div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台（Web /admin 蓝图）", "/admin/org-tree", "org", body)


def build_web_admin_roles():
    def stack_item(idx, title, desc, tone):
        return f'''<div class="row g10" style="padding:9px 11px;border-radius:11px;background:var(--well);border:1px solid var(--hair)">
  <span class="ck" style="background:var(--{tone});width:20px;height:20px;font-size:11px;font-weight:800">{idx}</span>
  <div class="col grow" style="min-width:0"><span class="f12 w7">{title}</span><span class="f11 t3">{desc}</span></div>
</div>'''

    def rule_row(rid, subject, eff, scope, detail, frozen=False):
        st_pill = '<span class="tag tg-n" style="height:18px;font-size:9.5px">插件停用·冻结</span>' if frozen else '<span class="lnk f11">编辑</span>'
        return f'''<div class="row g8" style="padding:7px 10px;border-radius:10px;background:var(--fill){";opacity:.68" if frozen else ""}">
  <span class="mono f11 t3" style="width:52px;flex:none">{rid}</span>
  <span class="tag tg-{"r" if eff=="DENY" else "g"}" style="height:18px;font-size:10px">{"拒绝" if eff=="DENY" else "允许"}</span>
  <div class="col grow" style="min-width:0"><span class="f12 w6 ell">{subject} · {scope}</span><span class="f11 t3 ell">{detail}</span></div>
  {st_pill}
</div>'''

    def sim_row(act, res, tone, note):
        return f'''<div class="row g8" style="padding:6px 0;border-top:1px solid var(--hair)">
  <span class="mono f11 w6" style="width:184px;flex:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{act}</span>
  <span class="tag tg-{tone}" style="height:18px;font-size:10px">{res}</span>
  <span class="f11 t2 grow ell">{note}</span>
</div>'''

    body = f'''<div class="row g10">
      <div class="col grow">
        <div class="row g8"><span class="f20 w7">角色策略中心（允许 / 拒绝规则）</span><span class="tag tg-p">企业蓝图 M2 / M3</span></div>
        <div class="f12 t3" style="margin-top:2px">在一期权限基础上增加拒绝规则，并可以模拟某个人在某个项目里能不能做某件事</div>
      </div>
      <button class="cc-btn cc-btn-sm cc-btn-glass">{I("shield",13)}模拟权限</button>
      <button class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}新建自定义角色 / 策略</button>
    </div>
    <div class="wgrid">
      <div class="wcard">
        <div class="row g8">
          <span class="f14 w7 grow">一个操作要依次通过这 4 层检查</span>
          <span class="tag tg-r">任何一层不过都不放行</span>
        </div>
        <div class="col g6">
          {stack_item(0, "插件是否可用", "插件没装或已停用时，它的操作一律不可用", "ink-purple")}
          {stack_item(1, "安全红线（不能修改）", "只有本单修复人能审代码；个人账号只能本人使用", "btn-danger-bg")}
          {stack_item(2, "角色权限（拒绝优先）", "命中任何一条拒绝规则就不放行，不看角色名", "orange")}
          {stack_item(3, "本人账号是否有效", "权限通过后，还要你在「我的账号」里的个人账号有效", "btn-pri-bg")}
        </div>
        <div class="card" style="padding:9px 11px;gap:3px;margin-top:auto">
          <div class="f11 w7">插件权限的命名</div>
          <div class="f11 t2" style="line-height:1.45">插件权限统一写成 <span class="mono">ext:插件名:操作</span>；插件停用后拒绝规则照样保留，重新启用时自动恢复。</div>
        </div>
      </div>

      <div class="col g12" style="min-height:0">
        <div class="wcard" style="padding:12px 14px;gap:7px">
          <div class="row g8">
            <span class="f14 w7 grow">生效中的规则</span>
            <span class="cc-seg cc-seg-xs"><span class="on">全部 4</span><span>仅拒绝 2</span><span>停用冻结 1</span></span>
          </div>
          {rule_row("POL-01", "外部协作者（低权）", "DENY", "全空间", "不能查看共享参考仓库、全体成员目录和空间级插件")}
          {rule_row("POL-02", "借调组（审批重构）", "DENY", "项目·审批", "不能向正式环境发布或变更 · 12/31 到期")}
          {rule_row("POL-03", "紧急回滚插件（Apollo）", "ALLOW", "全空间", "可以执行紧急回滚 · 插件已停用，规则暂不生效", frozen=True)}
        </div>

        <div class="wcard" style="padding:12px 14px;gap:6px;flex:1">
          <div class="row g8">
            <span class="f14 w7 grow">权限模拟（选一个人，看他能不能做某件事）</span>
            <span class="cc-select cc-select-sm" style="width:186px"><span class="cc-sel-val">宋工（外部协作者）</span><span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span></span>
          </div>
          <div class="col" style="margin-top:2px">
            {sim_row("core:ticket:read", "允许", "g", "OKR 项目已授权")}
            {sim_row("ext:connector-gitlab:merge", "待补账号", "o", "权限允许，但本人还没填 GitLab 个人令牌，会引导补填")}
            {sim_row("ext:rollback-apollo:exec", "插件停用", "n", "插件已停用，不放行（POL-03 规则保留）")}
            {sim_row("core:repo:shared_ref", "拒绝", "r", "被 POL-01 拒绝（不在授权项目内）")}
            {sim_row("core:ticket:review_code", "锁定", "r", "安全红线：只有本单修复人可以审代码")}
          </div>
        </div>
      </div>
    </div>'''
    return web_admin_wrap("角色策略中心（Web /admin 蓝图）", "/admin/role-policies", "roles", body)


# =====================================================================
# 5. PC-已注册成员确认加入（防孤岛二层拦截）
# =====================================================================
def build_join_existing():
    css = '''
.root{display:block;background:var(--wall)}
.aura{position:absolute;border-radius:50%;background:conic-gradient(from 210deg,#4F8BFF,#9B5CFF,#FF5FA8,#FFB14A,#4FD1FF,#4F8BFF);filter:blur(70px);opacity:.36}
html.dark .aura{opacity:.46}
.ring{position:absolute;border-radius:50%;border:1px solid color-mix(in srgb,var(--text) 7%,transparent)}
.card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:var(--r-panel);display:flex;flex-direction:column;z-index:2}
.ft{position:absolute;left:0;right:0;bottom:28px;display:flex;justify-content:center}
.ver{position:absolute;right:30px;top:26px;font-size:12px;color:var(--text-3)}
'''
    card = f'''<div class="card glass" style="width:490px;padding:28px 34px 26px;gap:14px" data-pin="join-card">
  <div class="row g8">
    <span class="tag tg-g" style="height:22px">{I("check",12,2.6)}邮箱验证已通过 · alex@company.com</span>
    <span class="grow"></span>
    <span class="tag tg-b" style="height:22px">防孤岛邀请拦截</span>
  </div>
  <div class="col" style="align-items:center;text-align:center;margin-top:2px">
    <img src="logo.svg" width="68" height="68" alt="" style="margin:-4px 0 2px">
    <div class="f20 w7">检测到团队邀请，直接加入而非另起孤岛</div>
    <div class="f12 t2" style="margin-top:5px;line-height:1.55">同事 <b>林某</b> 已为 <span class="mono">alex@company.com</span> 预留团队席位并配齐项目默认环境，点下方确认即可免配置直接修单。</div>
  </div>
  <div style="border-radius:16px;padding:14px 16px;background:color-mix(in srgb,var(--blue) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--blue) 26%,transparent)">
    <div class="row g10">
      <span class="ic-box" style="width:36px;height:36px;border-radius:10px;background:linear-gradient(155deg,#5AA0FF,#1F6FFF)">{I("users",18,2.2)}</span>
      <div class="col grow">
        <div class="row g6"><span class="f15 w7">星辰研发中心</span><span class="tag tg-b" style="height:18px;font-size:10.5px">企业空间</span></div>
        <div class="f11 t3" style="margin-top:2px">Slug：<span class="mono">starcraft-dev</span> · 邀请有效期剩余 21 小时</div>
      </div>
    </div>
    <div class="col g6" style="margin-top:11px;padding-top:10px;border-top:1px solid var(--hair)">
      <div class="row f12"><span class="t3" style="width:92px;flex:none">预设主部门</span><span class="w6">OKR 产研</span></div>
      <div class="row f12"><span class="t3" style="width:92px;flex:none">预设角色</span><span class="w6">研发成员（可审核分配给我的工单）</span></div>
      <div class="row f12"><span class="t3" style="width:92px;flex:none">自动继承配置</span><span class="w6" style="color:var(--ink-green)">OKR(可改) · 审批(只读) · 共享连接器 · 3 项 Skills</span></div>
    </div>
  </div>
  <div class="row g8 f11 t2" style="padding:8px 11px;border-radius:11px;background:var(--well);border:1px solid var(--hair);line-height:1.5">
    {I("layers",14,style="color:var(--ink-blue);flex:none")}
    <span>加入后你会同时有「星辰研发中心」和个人空间，点右上角头像就能切换；只有一个空间时不显示切换。</span>
  </div>
  <div class="col g8" style="margin-top:2px">
    <button class="cc-btn cc-btn-lg cc-btn-pri" data-pin="confirm-join-btn" style="width:100%">{I("check",15,2.6)}确认加入「星辰研发中心 · OKR 产研」</button>
    <button class="cc-btn cc-btn-md cc-btn-glass" data-pin="keep-personal-btn" style="width:100%">暂不加入，先进入我的个人空间（之后可在头像菜单里接受）</button>
  </div>
</div>'''
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>确认加入工作空间 · PC</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body>
<div class="root">
  <div class="ring" style="width:620px;height:620px;left:410px;top:140px"></div>
  <div class="ring" style="width:900px;height:900px;left:270px;top:0"></div>
  <div class="aura" style="width:420px;height:420px;left:510px;top:240px"></div>
  <span class="ver">v1.0 · 反孤岛拦截</span>
  {card}
  <div class="ft"><span class="pill glass" style="padding:0 14px;height:28px;font-size:12px">{I("shield",13)}未通过验证码前绝不泄露任何企业名或成员信息</span></div>
</div>
<script src="icons.js"></script></body></html>'''


# =====================================================================
# 6. 移动端-组织与成员（3 屏 1440×1000）
# =====================================================================
def phone_m(inner, extra=""):
    return f'<div class="phone"><div class="scr">{status}{inner}{extra}<div class="home"></div></div></div>'


def nav_m(back, title, right=""):
    r = f'<span style="text-align:right">{right}</span>' if right else '<span aria-hidden="true"></span>'
    return f'<div class="nav"><span class="bk">{I("chevr",20,style="transform:rotate(180deg)")}{back}</span><span style="text-align:center;font-weight:600;font-size:15px">{title}</span>{r}</div>'


def m_p1_dir():
    def mrow(name, grad, badge, sub, right):
        return f'''<div class="ir" style="min-height:54px;padding:6px 12px">
  <span class="av2" style="width:36px;height:36px;font-size:11px;background:linear-gradient(150deg,{grad})">{name}</span>
  <div class="col grow" style="min-width:0;gap:2px">
    <div class="row g6"><span class="f14 w6">{name}</span>{badge}</div>
    <span class="f12 t3 ell">{sub}</span>
  </div>
  <em>{right}</em>
</div>'''

    inner = f'''{nav_m("设置", "组织与成员", '<span class="lnk f13 w6">待确认 1</span>')}
<div class="pad">
  <div class="row g6" style="overflow:hidden;margin-top:4px">
    <span class="chip glass">全部 24</span>
    <span class="chip" style="background:var(--btn-pri-bg);color:#fff">OKR 产研 6</span>
    <span class="chip glass">审批 8</span>
  </div>
  <div class="card2" style="margin-top:10px;padding:11px 13px;background:color-mix(in srgb,var(--blue) 7%,var(--glass-2));border-color:color-mix(in srgb,var(--blue) 24%,transparent)">
    <div class="row g6"><span class="f13 w7 grow">OKR 产研 · 部门默认继承</span><span class="tag tg-b">只读概览</span></div>
    <div class="f12 t2" style="margin-top:4px;line-height:1.45">默认项目 OKR(可改) · 审批(只读) · 共享连接器 + 3 Skills（个人账号不继承）</div>
  </div>
  <div class="gh" style="padding:12px 4px 6px">部门成员<span>6</span><em>点成员可交接</em></div>
  <div class="grp glass">
    {mrow("林某","#FFC9A8,#F08F7A",'<span class="tag tg-b">管理员</span>',"lin@company.com · 外部身份 2/2","正常")}
    {mrow("张某","#8FD8C9,#3FAE9A",'<span class="tag tg-p">负责人 · OKR</span>',"zhang@company.com · 手上 2 单","正常")}
    {mrow("陈晨","#FFD27F,#F0A23C",'<span class="tag tg-g">免配置</span>',"chen@company.com · 外部身份已绑","正常")}
    {mrow("宋工","#A5B4FC,#6366F1",'<span class="tag tg-o">外部协作者</span>',"song@vendor.io · 仅授权单（作用域）","正常")}
    {mrow("赵磊","#C8CCD4,#8A909B",'<span class="tag tg-n">已停用</span>',"1 张待审单待交接",f'<span style="color:var(--ink-orange);font-weight:600">交接</span>{I("chevr",14)}')}
  </div>
  <div class="card2" style="margin-top:12px;padding:10px 12px">
    <div class="row g8"><span class="f12 t3" style="line-height:1.5">手机上不能改组织架构；完整组织架构和飞书 / 企微同步请到电脑端「成员与身份」或网页管理后台。</span></div>
  </div>
</div>'''
    return phone_m(inner)


def m_p2_resolve():
    def cand(name, dept, acct, tickets, picked):
        rad = (f'<span style="width:20px;height:20px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("check",12,2.6)}</span>'
               if picked else '<span style="width:20px;height:20px;border-radius:50%;border:1.5px solid var(--border-ctl-hover);background:var(--glass-2);flex:none"></span>')
        bg = "background:color-mix(in srgb,var(--blue) 9%,transparent)" if picked else ""
        return f'''<div class="ir" style="min-height:58px;padding:8px 12px;{bg}">
  <span class="av2" style="width:36px;height:36px;font-size:11px;background:linear-gradient(150deg,#9FD7FF,#3A8EE6)">{name}</span>
  <div class="col grow" style="min-width:0;gap:2px">
    <span class="f14 w6">{name} · {dept}</span>
    <span class="f12 t3 ell"><span class="mono">{acct}</span> · 手上 {tickets} 张单</span>
  </div>{rad}
</div>'''

    inner = f'''{nav_m("组织", "待确认归属")}
<div class="pad">
  <div class="card2" style="margin-top:6px;padding:13px 14px;border-color:color-mix(in srgb,var(--orange) 42%,transparent);background:color-mix(in srgb,var(--orange) 9%,var(--glass-2))">
    <div class="row g8"><span class="ck2" style="background:var(--btn-warn-bg)">!</span><span class="f14 w7">OKR-3320 无法自动认人</span><span class="tag tg-o" style="margin-left:auto">工单已保留</span></div>
    <div class="f12 t2" style="margin-top:6px;line-height:1.55">Jira 经办人显示「张伟（账号 <span class="mono">zw01</span>）」，工作台匹配到两位同名研发。</div>
  </div>
  <div class="gh" style="padding:14px 4px 6px">选择一位成员接收并绑定</div>
  <div class="grp glass">
    {cand("张伟", "人事产研", "zhangwei", 2, True)}
    {cand("张伟", "销售产研", "zhangwei2", 1, False)}
  </div>
  <div class="card2" style="margin-top:12px;padding:11px 13px">
    <div class="f12 t2" style="line-height:1.55"><b style="color:var(--text)">防错规则：</b>确认后记住这个对应关系，以后 <span class="mono">zw01</span> 提的单直接通知他，不会因为重名认错人。</div>
  </div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff;font-size:15px">{I("check",16,2.6)}确定指派给 张伟（人事产研）</button>
  <div class="f11 t3" style="text-align:center">同时补发新单提醒 · 保留本轮完整原单记录</div>
</div>'''
    return phone_m(inner)


def m_p3_handoff():
    bg_inner = m_p1_dir().replace('<div class="phone"><div class="scr">', '').replace('<div class="home"></div></div></div>', '')
    # Clean status prefix that phone_m already adds
    if bg_inner.startswith(status):
        bg_inner = bg_inner[len(status):]

    def succ(name, dept, load, picked):
        rad = (f'<span style="width:20px;height:20px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;display:inline-flex;align-items:center;justify-content:center;flex:none">{I("check",12,2.6)}</span>'
               if picked else '<span style="width:20px;height:20px;border-radius:50%;border:1.5px solid var(--border-ctl-hover);background:var(--glass-2);flex:none"></span>')
        return f'''<div class="ir" style="min-height:52px;padding:4px 12px">
  <span class="av2" style="width:32px;height:32px;font-size:10px;background:linear-gradient(150deg,#8FD8C9,#3FAE9A)">{name}</span>
  <div class="col grow"><span class="f14 w6">{name} · {dept}</span><span class="f11 t3">当前 {load} 张进行中</span></div>{rad}
</div>'''

    sheet = f'''<div class="scrim"></div>
<div class="sheet">
  <div class="grab"></div>
  <div class="row g10" style="margin-bottom:8px">
    <div class="col grow"><span class="f17 w7">停用并交接 · 赵磊</span><span class="f12 t3">OKR 产研 · 退出他的登录并停用本机执行器</span></div>
    <span class="tag tg-o">2 项待交接</span>
  </div>
  <div class="flat2" style="padding:9px 12px;margin-bottom:10px">
    <div class="f12 t2" style="line-height:1.5">待审 <b style="color:var(--text)">TK-20852</b>（第 2 轮）与原平台待确认 <b style="color:var(--text)">Tita #4419</b> 将一并移交（历史署名保留）。</div>
  </div>
  <div class="flb" style="margin-top:6px">选定接替负责人</div>
  <div class="grp glass" style="margin-bottom:12px">
    {succ("张某", "负责人 · OKR 产研", 2, True)}
    {succ("林某", "空间管理员", 3, False)}
  </div>
  <button class="bigbtn" style="background:var(--btn-danger-bg);color:#fff;font-size:15px">{I("shield",16,2.2)}确认停用并移交给 张某</button>
</div>'''
    return phone_m(bg_inner, sheet)


def build_m_org():
    phones = [
        (m_p1_dir, "只读部门与成员目录", "按部门筛选 · 只看有权限的人 · 手机上不能改组织架构"),
        (m_p2_resolve, "同名待确认选人", "OKR-3320 对不上人，手动选一次，以后自动认"),
        (m_p3_handoff, "停用待办一键交接", "先选接替人，再退出他的登录、停用个人执行器"),
    ]
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 组织与成员</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


# ---------- M2 /admin：真实上线的外壳（M2p-1） ----------
def admin_user_card(name="林", full="林某", mail="lin@company.com"):
    return f'''<div class="card row g8" style="padding:9px 10px">
          <span class="av" style="width:30px;height:30px;font-size:12px;background:linear-gradient(150deg,#FFB27A,#F0584A)">{name}</span>
          <div class="col grow" style="min-width:0"><span class="f12 w7">{full}</span><span class="f11 t3 mono ell">{mail}</span></div>
          <button class="cc-btn cc-btn-xs cc-btn-sec">退出</button>
        </div>'''


def build_web_admin_org():
    def node(depth, icon, name, cnt, on=False):
        pad = 10 + depth * 18
        st = f"padding-left:{pad}px;height:34px;border-radius:10px"
        num = f'<span class="f11 mono" style="margin-left:auto;{"color:var(--ink-blue)" if on else "color:var(--text-3)"}">{cnt}</span>'
        return f'<div class="tnode{" on" if on else ""}" style="{st}">{I(icon,13)}<span class="ell">{name}</span>{num}</div>'

    tag = lambda cls, t: f'<span class="tag {cls}" style="height:20px;font-size:11px">{t}</span>'
    COLS = "grid-template-columns:minmax(0,1.5fr) minmax(0,1.3fr) 150px 92px"

    def mrow(av, grad, name, mail, roles, dept, joined, off=False):
        op = "opacity:.5;" if off else ""
        flag = tag("tg-n", "已停用") if off else ""
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:52px;padding:0 6px;border-bottom:1px solid var(--hair);{op}">
  <div class="row g10" style="min-width:0"><span class="av" style="width:30px;height:30px;font-size:12px;flex:none;background:linear-gradient(150deg,{grad})">{av}</span>
    <div class="col" style="min-width:0"><span class="row g6 f13 w6">{name}{flag}</span><span class="f11 t3 mono ell">{mail}</span></div></div>
  <div class="row g6" style="min-width:0">{roles}</div>
  <div>{dept}</div>
  <span class="f11 t3 mono">{joined}</span>
</div>'''

    tree = "".join([
        node(0, "chevd", "星辰研发中心", 24),
        node(1, "layers", "基础架构与安全部", 10),
        node(1, "chevd", "业务产研 · OKR 与审批", 9, on=True),
        node(2, "users", "OKR 前端一组", 2),
        node(2, "users", "审批重构组", 2),
        node(1, "layers", "外部协作专项池", 3),
        node(1, "user", "没有分到部门", 2),
    ])
    main_dept = '<span class="f12 t2">主部门</span>'
    members = "".join([
        mrow("林", "#FFB27A,#F0584A", "林某", "lin@company.com", tag("tg-p", "空间管理员"), main_dept, "2026-03-02"),
        mrow("赵", "#7CC6FF,#3478F6", "赵磊", "zhao@company.com", tag("tg-b", "项目负责人"), main_dept, "2026-03-05"),
        mrow("王", "#8FE3B0,#22A55A", "王芳", "wang@company.com", tag("tg-n", "成员"), '<span class="f12 t2">OKR 前端一组</span>', "2026-04-18"),
        mrow("陈", "#FFD27A,#F59E0B", "陈晨", "chen@company.com", tag("tg-n", "成员") + tag("tg-n", "QA 验收员"), tag("tg-b", "借调 · 12/31 到期"), "2026-05-09"),
        mrow("周", "#C4A5FF,#8B5CF6", "周婷", "zhou@company.com", tag("tg-n", "代码合入协同专员"), '<span class="f12 t2">审批重构组</span>', "2026-06-21"),
        mrow("孙", "#7FE0D6,#14A3A3", "孙浩", "sun@company.com", tag("tg-n", "成员"), '<span class="f12 t2">OKR 前端一组</span>', "2026-07-02"),
        mrow("吴", "#A9C4FF,#4F6DF5", "吴桐", "wu@company.com", tag("tg-n", "成员"), '<span class="f12 t2">审批重构组</span>', "2026-08-15"),
        mrow("郑", "#FFC2A8,#F26B3A", "郑一", "zheng@partner.com", tag("tg-n", "QA 验收员"), tag("tg-b", "借调 · 01/15 到期"), "2026-09-03"),
        mrow("李", "#FF9EC4,#E0457B", "李娜", "li@company.com", tag("tg-n", "成员"), main_dept, "2026-04-01", off=True),
    ])
    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 6px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>成员</span><span>角色</span><span>所在部门</span><span>加入时间</span></div>')
    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">组织架构</span>
        <div class="f12 t3" style="margin-top:2px">按部门查看成员和角色。部门、成员在桌面端「设置 → 成员与身份」里调整。</div>
      </div>
      <button class="cc-btn cc-btn-sm cc-btn-glass">{I("ext",13)}返回桌面工作台</button>
    </div>
    <div class="wgrid" style="grid-template-columns:300px minmax(0,1fr)">
      <div class="wcard" style="gap:6px">
        <div class="row g8" style="padding:0 2px 6px"><span class="f14 w7 grow">部门</span><span class="f11 t3">6 个</span></div>
        <div class="col g2">{tree}</div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="row g10">
          <div class="col grow">
            <div class="row g8"><span class="f16 w7">业务产研 · OKR 与审批</span>{tag("tg-b", "9 人")}</div>
            <span class="f11 t3" style="margin-top:3px">负责人 林某 · 含下级部门 2 个 · 借调进来 2 人</span>
          </div>
        </div>
        <div class="col" style="flex:1;min-height:0;overflow:hidden;-webkit-mask-image:linear-gradient(180deg,#000 86%,transparent)">{head}{members}</div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台 · 组织架构", "/admin/org", "org", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)


def build_web_admin_entry():
    css = '''
.root{background:var(--wall);padding:18px}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0}
.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 36px;text-align:center}
.mi{height:36px;padding:0 10px;border-radius:9px;display:flex;align-items:center;gap:10px;font-size:13px}
'''
    def tile(no, name, when, body, cls="ep"):
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass {cls}">{body}</section></div>'

    menu = f'''<div class="card col" style="width:340px;padding:12px;gap:4px;text-align:left;border-radius:18px">
    <div class="row g10" style="padding:4px 6px 10px;border-bottom:1px solid var(--hair)">
      <span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(150deg,#FFB27A,#F0584A)">林</span>
      <div class="col"><span class="f13 w7">林某</span><span class="f11 t3 mono">lin@company.com</span></div>
    </div>
    <div class="f11 t3" style="padding:8px 8px 2px">工作空间</div>
    <div class="row g10" style="padding:8px 10px;border-radius:11px;background:color-mix(in srgb,var(--blue) 12%,transparent)">
      <span class="ic-box" style="width:28px;height:28px;border-radius:8px;background:linear-gradient(155deg,#3478F6,#1E5FD8);font-size:12px;font-weight:800">星</span>
      <div class="col grow"><span class="f12 w7">星辰研发中心</span><span class="f11 t3">团队 · 24 人 · 你是空间管理员</span></div>
      <span style="color:var(--ink-blue)">{I("check",14,2.6)}</span>
    </div>
    <div style="height:1px;background:var(--hair);margin:6px 4px"></div>
    <div class="mi">{I("user",15)}<span>我的账号</span></div>
    <div class="mi" style="background:var(--fill);font-weight:600">{I("shield",15)}<span class="grow">企业管理后台</span><span style="color:var(--ink-blue)">{I("ext",13)}</span></div>
    <div class="mi">{I("ext",15)}<span>退出登录</span></div>
  </div>
  <div class="f12 t3" style="margin-top:12px;line-height:1.6">点了以后在浏览器里打开管理后台，确认一下就进入，不用再登录。</div>'''

    t1 = tile(1, "头像菜单里的入口", "当前是团队空间、你有「管理工作空间」权限时才出现", menu)
    t2 = tile(2, "跳转链接已失效", "超过 60 秒、已经用过，或在别的浏览器里打开", f'''
  <span class="ic-box" style="width:52px;height:52px;border-radius:16px;background:linear-gradient(160deg,#FF8A7A,#E0281E)">{I("alert",24,2.2)}</span>
  <div class="f18 w7" style="margin-top:12px">这个跳转链接已经失效</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">跳转链接只能用一次，60 秒内有效。<br>请回到桌面端，从头像菜单重新进入企业管理后台。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-pri">{I("ext",14)}打开桌面工作台</button></div>''')
    t3 = tile(3, "还没有进入管理后台", "直接打开网址、退出了，或登录已过期", f'''
  <span class="ic-box" style="width:52px;height:52px;border-radius:16px;background:linear-gradient(155deg,#3478F6,#5B21B6)">{I("lock",24,2.2)}</span>
  <div class="f18 w7" style="margin-top:12px">请从桌面端进入企业管理后台</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">管理后台不单独登录。在桌面端点右上角头像，<br>选「企业管理后台 ↗」，会自动带上你的登录。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-pri">{I("ext",14)}打开桌面工作台</button></div>''')
    t4 = tile(4, "没有管理权限", "确认进入时按当前权限核对；进入后权限被收回也会到这里", f'''
  <span class="ic-box" style="width:52px;height:52px;border-radius:16px;background:linear-gradient(160deg,#FFC54D,#FF7A00)">{I("shield",24,2.2)}</span>
  <div class="f18 w7" style="margin-top:12px">你没有「星辰研发中心」的管理权限</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">进入企业管理后台要有「管理工作空间」权限。<br>请找空间管理员给你加上。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-pri">{I("ext",14)}打开桌面工作台</button></div>''')
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>企业管理后台 · 进入与失效</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body><div class="root"><div class="eb">{t1}{t2}{t3}{t4}</div></div>
<script src="icons.js"></script></body></html>'''


# ---------- M2p-2：角色策略（允许 / 拒绝规则） ----------
def build_web_admin_policies(with_dialog=False):
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:20px;font-size:11px;flex:none">{t}</span>'
    COLS = "grid-template-columns:minmax(0,.8fr) minmax(0,2fr) 96px 64px 40px"

    def av(ch, grad, size=28):
        return f'<span class="av" style="width:{size}px;height:{size}px;font-size:{int(size*0.42)}px;flex:none;background:linear-gradient(150deg,{grad})">{ch}</span>'

    def rule(ch, grad, name, effect, perm, sub, scope, until, off=None):
        eff = tag("tg-r", "拒绝") if effect == "deny" else tag("tg-g", "允许")
        op = "opacity:.55;" if off else ""
        sub_html = f'<span class="f11" style="color:var(--ink-orange)">{off}</span>' if off else f'<span class="f11 t3 ell">{sub}</span>'
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:56px;padding:0 6px;border-bottom:1px solid var(--hair)">
  <div class="row g8" style="min-width:0;{op}">{av(ch, grad)}<span class="f13 w6 ell">{name}</span></div>
  <div class="row g8" style="min-width:0;{op}">{eff}<div class="col" style="min-width:0"><span class="f13 w6 ell">{perm}</span>{sub_html}</div></div>
  <span class="f12 t2" style="{op}">{scope}</span>
  <span class="f11 t3 mono" style="{op}">{until}</span>
  <span class="lnk f12 w6" style="text-align:right">编辑</span>
</div>'''

    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 6px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>成员</span><span>规则</span><span>范围</span><span>到期</span><span></span></div>')
    rules = "".join([
        rule("郑", "#FFC2A8,#F26B3A", "郑一", "deny", "发起内置发布任务", "发测试、合回主分支与发正式", "项目 · 审批", "12/31"),
        rule("宋", "#A5B4FC,#6366F1", "宋工", "deny", "查看部门树与同事目录", "外部协作者只看自己项目里的人", "全空间", "不到期"),
        rule("孙", "#7FE0D6,#14A3A3", "孙浩", "deny", "管理项目设置", "环境、发布配置、流程模板", "项目 · OKR", "不到期"),
        rule("周", "#C4A5FF,#8B5CF6", "周婷", "allow", "审核修复结果", "代班审核两周", "项目 · OKR", "01/15"),
        rule("吴", "#A9C4FF,#4F6DF5", "吴桐", "allow", "紧急回滚 · 执行回滚", "", "全空间", "不到期",
             off="插件已停用，暂不生效；重新启用后恢复"),
    ])

    def step(no, color, title, sub):
        return f'''<div class="row g8" style="flex:1;min-width:0;padding:9px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)">
  <span style="width:20px;height:20px;border-radius:50%;background:{color};color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none">{no}</span>
  <div class="col" style="min-width:0"><span class="f12 w7 ell">{title}</span><span class="f11 t3 ell">{sub}</span></div>
</div>'''
    arrow = f'<span style="color:var(--text-3);flex:none">{I("chevr",13)}</span>'
    steps = arrow.join([
        step(1, "var(--btn-purple-bg)", "插件可用", "插件停用时它的操作都不可用"),
        step(2, "var(--btn-danger-bg)", "安全红线", "不能审自己的代码，不能代用别人账号"),
        step(3, "var(--btn-warn-bg)", "角色与规则 · 拒绝优先", "命中任何一条拒绝就不放行"),
        step(4, "var(--btn-pri-bg)", "本人账号", "要用到的个人账号得自己接好"),
    ])

    def sim(perm, res, why):
        cls = {"允许": "tg-g", "拒绝": "tg-r", "没有": "tg-n", "不可用": "tg-n"}[res]
        return f'''<div class="row g10" style="height:46px;border-bottom:1px solid var(--hair)">
  <span class="f13 w6 grow ell">{perm}</span>{tag(cls, res)}<span class="f11 t3" style="width:178px;flex:none">{why}</span>
</div>'''
    sims = "".join([
        sim("查看项目与 Bug 单", "允许", "来自角色「QA 验收员」"),
        sim("提单与响应 Bot", "允许", "来自角色「QA 验收员」"),
        sim("审核修复结果", "允许", "来自角色「QA 验收员」"),
        sim("发起内置发布任务", "拒绝", "规则：在「审批」拒绝，12/31 到期"),
        sim("管理项目设置", "没有", "角色和规则里都没有"),
        sim("紧急回滚 · 执行回滚", "不可用", "插件已停用"),
    ])
    sel = lambda v, sub="": (f'<div class="cc-select cc-select-sm" style="flex:1;min-width:0"><span class="cc-sel-val">{v}</span>'
                            f'{f"<span class=cc-sel-sub>{sub}</span>" if sub else ""}<span class="cc-sel-caret">{I("chevd",12)}</span></div>')

    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">角色策略</span>
        <div class="f12 t3" style="margin-top:2px">在角色之外，给某个人在全空间或某个项目里单独允许或拒绝一项权限。改动记进安全审计。</div>
      </div>
      <button class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}新建规则</button>
    </div>
    <div class="row g8">{steps}</div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.45fr) minmax(0,1fr)">
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="row g10">
          <span class="f16 w7 grow">规则</span>
          <div class="cc-seg cc-seg-xs"><span class="on">全部 5</span><span>拒绝 3</span><span>允许 2</span><span>暂不生效 1</span></div>
        </div>
        <div class="col" style="flex:1;min-height:0">{head}{rules}</div>
        <div class="f11 t3" style="line-height:1.6">到期的规则自动失效，不用手动删。允许规则只能给出你自己拥有的权限；不能给自己加规则。</div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="col"><span class="f16 w7">权限模拟</span><span class="f11 t3" style="margin-top:3px">选一个人和项目，看他现在能不能做某件事</span></div>
        <div class="row g8">{sel("郑一", "QA 验收员")}{sel("审批", "项目")}</div>
        <div class="col">{sims}</div>
        <span class="grow"></span>
        <div class="f11 t3" style="line-height:1.6">这里只算角色、规则和插件；安全红线和本人账号在真正操作时再检查。</div>
      </div>
    </div>'''
    html = web_admin_wrap("企业管理后台 · 角色策略", "/admin/policies", "roles", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)
    if not with_dialog:
        return html
    dialog = f'''<div class="cc-dialog" style="position:absolute;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog);width:560px">
  <div class="cc-drawer-hd">
    <div class="col grow"><div class="f17 w7">新建规则</div><div class="f12 t3" style="margin-top:2px">只对这一个人生效，不改他的角色</div></div>
    <span class="cc-close">{I("x",15,2.2)}</span>
  </div>
  <div class="cc-drawer-bd" style="gap:14px">
    <div class="cc-field"><div class="cc-field-hd">成员</div>
      <div class="cc-select">{av("郑", "#FFC2A8,#F26B3A", 22)}<span class="cc-sel-val">郑一</span><span class="cc-sel-sub mono">zheng@partner.com · QA 验收员</span><span class="cc-sel-caret">{I("chevd",12)}</span></div>
    </div>
    <div style="display:grid;grid-template-columns:150px 1fr;gap:12px">
      <div class="cc-field"><div class="cc-field-hd">允许还是拒绝</div>
        <div class="cc-seg" style="width:max-content"><span>允许</span><span class="on" style="color:var(--ink-red)">拒绝</span></div>
      </div>
      <div class="cc-field"><div class="cc-field-hd">权限</div>
        <div class="cc-select"><span class="cc-sel-val">发起内置发布任务</span><span class="cc-sel-sub">发测试、合回主分支与发正式</span><span class="cc-sel-caret">{I("chevd",12)}</span></div>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
      <div class="cc-field"><div class="cc-field-hd">范围</div>
        <div class="row g8"><div class="cc-seg" style="flex:none"><span>全空间</span><span class="on">一个项目</span></div><div class="cc-select" style="flex:1;min-width:0"><span class="cc-sel-val">审批</span><span class="cc-sel-caret">{I("chevd",12)}</span></div></div>
      </div>
      <div class="cc-field"><div class="cc-field-hd"><span>到期</span><span class="cc-field-hint">留空就一直有效</span></div>
        <div class="cc-select">{I("clock",13,style="color:var(--text-3)")}<span class="cc-sel-val mono">2026-12-31</span><span class="cc-sel-sub">到期自动失效</span><span class="cc-sel-caret">{I("chevd",12)}</span></div>
      </div>
    </div>
    <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--red) 8%,var(--glass-2));border:1px solid color-mix(in srgb,var(--red) 30%,transparent)">
      {I("shield",15,2.1,"color:var(--ink-red);flex:none")}
      <div class="f12 t2" style="line-height:1.55">保存后郑一在「审批」里<b style="color:var(--ink-red)">不能发起发布</b>，即使他的角色有这项权限；桌面端对应的按钮会变成不可用。</div>
    </div>
  </div>
  <div class="cc-drawer-ft">
    <button class="cc-btn cc-btn-sm cc-btn-glass" style="margin-left:auto">取消</button>
    <button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",13,2.6)}保存规则</button>
  </div>
</div>'''
    return html.replace('<script src="icons.js">', f'<div class="scrim"></div>{dialog}<script src="icons.js">', 1)


# ---------- M2p-3：配置下发与锁定 ----------
def build_web_admin_scoped():
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:20px;font-size:11px;flex:none">{t}</span>'
    COLS = "grid-template-columns:minmax(0,1fr) minmax(0,1.4fr) 132px 78px"

    def val(v, sub=""):
        sub_html = f'<span class="cc-sel-sub ell">{sub}</span>' if sub else ""
        return (f'<div class="cc-select cc-select-sm" style="min-width:0"><span class="cc-sel-val ell">{v}</span>{sub_html}'
                f'<span class="cc-sel-sp"></span><span class="cc-sel-caret">{I("chevd",12)}</span></div>')

    def mode(locked):
        on = lambda k: ' class="on"' if (k == "lock") == locked else ""
        lock = f'<span{on("lock")} style="display:inline-flex;align-items:center;gap:4px">{I("lock",11,2.4)}锁定</span>'
        return f'<div class="cc-seg cc-seg-xs" style="width:max-content"><span{on("free")}>项目可改</span>{lock}</div>'

    def row(name, sub, v, vsub, locked, changed, sel=False, uniform=False):
        bg = "background:color-mix(in srgb,var(--blue) 7%,transparent);border-radius:10px;" if sel else ""
        if uniform:
            ch = '<span class="f11 t3">—</span>'
        elif locked:
            ch = '<span class="f11 t3">都跟空间</span>'
        elif changed:
            ch = f'<span class="lnk f12 w6">{changed} 个项目</span>'
        else:
            ch = '<span class="f11 t3">没有</span>'
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:54px;padding:0 8px;border-bottom:1px solid var(--hair);{bg}">
  <div class="col" style="min-width:0"><span class="f13 w6 ell">{name}</span><span class="f11 t3 ell">{sub}</span></div>
  {val(v, vsub)}
  {'<span class="tag tg-n" style="height:22px;font-size:11px;width:max-content">所有项目统一</span>' if uniform else mode(locked)}
  <div style="text-align:right">{ch}</div>
</div>'''

    def group(title, sub, rows):
        return f'''<div class="col" style="gap:0">
  <div class="row g8" style="padding:10px 8px 6px"><span class="f12 w7">{title}</span><span class="f11 t3">{sub}</span></div>
  {rows}
</div>'''

    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>配置项</span><span>空间的值</span><span>项目里</span><span style="text-align:right">项目自己改过</span></div>')
    g1 = group("发布与复测 · 谁来做", "每个仓库的发布配置里", "".join([
        row("合入测试分支", "谁审核修复的 MR", "工单的修复人", "", False, 2),
        row("发测试环境", "谁点发测试", "工单的修复人", "", False, 0),
        row("复测", "谁确认测试环境里修好了", "提单人", "", True, 0),
        row("合回主分支", "谁审核合回主分支的 MR", "指定的人", "林某、宋工", False, 1),
        row("发正式环境", "谁点发正式", "指定的人", "林某、赵磊", True, 0, sel=True),
    ]))
    g2 = group("分级审核", "决定一次修改走哪一级审核 · 只在这里设", "".join([
        row("小改动上限", "不超过就按小改动审", "30 行 · 3 个文件", "", False, 0, uniform=True),
        row("中等改动上限", "超过就按高风险审", "300 行 · 15 个文件", "", False, 0, uniform=True),
        row("高风险路径", "改到这些目录就按高风险审", "auth、rbac、pay 等 7 项", "", False, 0, uniform=True),
    ]))

    def stat(color, n, t, sub):
        return f'''<div class="row g10" style="flex:1;min-width:0;padding:10px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)">
  <span class="f20 w7" style="color:{color};flex:none">{n}</span>
  <div class="col" style="min-width:0"><span class="f12 w7 ell">{t}</span><span class="f11 t3 ell">{sub}</span></div>
</div>'''
    stats = "".join([
        stat("var(--ink-red)", "2", "项已锁定", "项目里只能看，不能改"),
        stat("var(--ink-blue)", "3", "项是默认值", "新项目照这个来，项目可以自己改"),
        f'''<div class="row g10" style="flex:1.35;min-width:0;padding:10px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)">
  {I("key",16,2.1,"color:var(--text-3);flex:none")}
  <div class="col" style="min-width:0"><span class="f12 w7 ell">令牌和账号不在这里下发</span><span class="f11 t3 ell">AI 网关令牌、个人代码令牌、发布账号各自单独保存，不向项目继承</span></div>
</div>''',
    ])

    def prj(name, v, src, after, warn=False):
        st = f'<span class="f11" style="color:var(--ink-orange)">{after}</span>' if warn else f'<span class="f11 t3">{after}</span>'
        return f'''<div class="row g10" style="height:52px;border-bottom:1px solid var(--hair)">
  <span class="f13 w6" style="width:64px;flex:none">{name}</span>
  <div class="col grow" style="min-width:0"><span class="f12 ell">{v}</span>{st}</div>
  {src}
</div>'''
    prjs = "".join([
        prj("审批", "指定的人 · 林某、赵磊", tag("tg-n", "跟空间"), "不变"),
        prj("OKR", "指定的人 · 林某、赵磊", tag("tg-n", "跟空间"), "不变"),
        prj("薪酬", "指定的人 · 林某、赵磊", tag("tg-b", "已按空间"), "原来是「孙浩」，解锁后恢复", warn=True),
        prj("官网", "指定的人 · 林某、赵磊", tag("tg-n", "跟空间"), "不变"),
    ])

    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">配置下发与锁定</span>
        <div class="f12 t3" style="margin-top:2px">给全空间的项目定统一的值。默认值项目可以自己改；锁定的项项目里只能看，解锁后恢复项目自己原来的值。改动记进安全审计。</div>
      </div>
    </div>
    <div class="row g8">{stats}</div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.62fr) minmax(0,1fr)">
      <div class="wcard" style="padding:14px 16px;gap:6px">
        <div class="col" style="flex:1;min-height:0">{head}{g1}{g2}</div>
        <div class="f11 t3" style="line-height:1.6;padding-top:6px">新建项目时照空间的值来；空间的值改了，没自己改过的项目跟着变。</div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="col"><span class="f16 w7">各项目现在的值</span><span class="f11 t3" style="margin-top:3px">发正式环境 · 谁点发正式</span></div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--red) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--red) 26%,transparent)">
          {I("lock",14,2.2,"color:var(--ink-red);flex:none")}
          <div class="f12 t2" style="line-height:1.55">已锁定。项目设置里这一项显示<b>由企业统一设置</b>，不能改。</div>
        </div>
        <div class="col">{prjs}</div>
        <span class="grow"></span>
        <div class="f11 t3" style="line-height:1.6">锁定时会把项目自己改过的值先记下；解锁后每个项目恢复它原来的值，没改过的继续跟空间。</div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台 · 配置下发与锁定", "/admin/configs", "scoped", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)

# ---------- M2p-4：域名验证 ----------
def build_web_admin_domains():
    COLS = "grid-template-columns:minmax(0,1fr) 112px 128px 150px"
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:22px;font-size:11px;width:max-content">{t}</span>'

    def row(domain, st, checked, ops, sel=False):
        bg = "background:color-mix(in srgb,var(--blue) 7%,transparent);border-radius:10px;" if sel else ""
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:54px;padding:0 8px;border-bottom:1px solid var(--hair);{bg}">
  <span class="mono f13 w6 ell">{domain}</span>
  {st}
  <span class="f12 t3">{checked}</span>
  <div class="row g6" style="justify-content:flex-end">{ops}</div>
</div>'''

    btn = lambda t, cls="cc-btn-sec": f'<span class="cc-btn cc-btn-sm {cls}">{t}</span>'
    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>域名</span><span>状态</span><span>最近检查</span><span style="text-align:right">操作</span></div>')
    rows = "".join([
        row("company.com", tag("tg-g", "已验证"), "12 月 2 日 10:14", btn("重新验证") + btn("删除", "cc-btn-ghost")),
        row("company.cn", tag("tg-o", "等待验证"), "还没检查", btn("验证", "cc-btn-pri") + btn("删除", "cc-btn-ghost"), sel=True),
        row("star-old.com", tag("tg-r", "验证失败"), "12 月 4 日 09:30", btn("重新验证") + btn("删除", "cc-btn-ghost")),
    ])
    add = f'''<div class="row g8">
  <div class="cc-input cc-input-sm grow">{I("globe",13,2,"color:var(--text-3);flex:none")}<input placeholder="填公司邮箱 @ 后面的部分，比如 company.com"></div>
  <span class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}添加域名</span>
</div>'''

    def field(label, value):
        return f'''<div class="col" style="gap:5px">
  <span class="f11 t3 w6">{label}</span>
  <div class="row g8" style="min-height:36px;padding:6px 6px 6px 12px;border-radius:10px;background:var(--well);border:1px solid var(--hair)">
    <span class="mono f12 grow" style="word-break:break-all;line-height:1.45">{value}</span>
    <span class="cc-btn cc-btn-sm cc-btn-ghost" style="height:26px">{I("copy",12,2.2)}复制</span>
  </div>
</div>'''

    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">域名验证</span>
        <div class="f12 t3" style="margin-top:2px">证明公司的邮箱域名归本空间所有：在域名解析里加一条记录，这里查到就算验证通过。一个域名只能被一个空间验证。改动记进安全审计。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.45fr) minmax(0,1fr)">
      <div class="wcard" style="padding:14px 16px;gap:10px">
        {add}
        <div class="col" style="flex:1;min-height:0">{head}{rows}</div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--red) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--red) 26%,transparent)">
          {I("alert",14,2.2,"color:var(--ink-red);flex:none")}
          <div class="f12 t2" style="line-height:1.55"><b class="mono">star-old.com</b> 上次查不到验证记录了，可能被删掉了。重新加上后点「重新验证」。</div>
        </div>
        <div class="f11 t3" style="line-height:1.6">公共邮箱的域名（如 qq.com、163.com、gmail.com）不能验证。</div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:14px">
        <div class="col"><span class="f16 w7">怎么验证</span><span class="f11 t3 mono" style="margin-top:3px">company.cn</span></div>
        <div class="row g10" style="align-items:flex-start">
          <span class="ic-box" style="width:22px;height:22px;border-radius:7px;background:var(--fill);color:var(--text-2);font-size:12px;font-weight:700;flex:none">1</span>
          <div class="col grow" style="gap:10px;min-width:0">
            <span class="f13 w6">到域名的解析服务商那里加一条 TXT 记录</span>
            {field("主机记录", "_cloudcraft-challenge")}
            {field("记录值", "cloudcraft-verification=7k2m9qx4ta5w8hc3pd6vnr2j")}
            <span class="f11 t3" style="line-height:1.55">有的服务商要求主机记录填完整的 <span class="mono">_cloudcraft-challenge.company.cn</span>。</span>
          </div>
        </div>
        <div class="row g10" style="align-items:flex-start">
          <span class="ic-box" style="width:22px;height:22px;border-radius:7px;background:var(--fill);color:var(--text-2);font-size:12px;font-weight:700;flex:none">2</span>
          <div class="col grow" style="gap:4px;min-width:0">
            <span class="f13 w6">等记录生效后，点左边的「验证」</span>
            <span class="f11 t3" style="line-height:1.55">一般几分钟就生效，个别服务商要几个小时。验证通过后这条记录要一直留着，删掉后再验证会失败。</span>
          </div>
        </div>
        <span class="grow"></span>
        <div class="f11 t3" style="line-height:1.6">记录值只给这个空间用，删掉这个域名再加回来会换一个新的值。</div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台 · 域名验证", "/admin/domains", "domains", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)


def build_web_admin_audit():
    COLS = "grid-template-columns:128px 96px 132px 64px minmax(0,1fr)"
    av = lambda n, c: f'<span class="ic-box" style="width:22px;height:22px;border-radius:50%;background:{c};color:#fff;font-size:10.5px;font-weight:700;flex:none">{n}</span>'
    tag = lambda t: f'<span class="tag tg-n" style="height:22px;font-size:11px;width:max-content">{t}</span>'

    def row(when, who, color, typ, act, obj):
        person = (f'<span class="row g6" style="min-width:0">{av(who[0], color)}<span class="f12 ell">{who}</span></span>'
                  if who else '<span class="f12 t3">系统</span>')
        return f"""<div style="display:grid;{COLS};align-items:center;gap:12px;height:44px;padding:0 8px;border-bottom:1px solid var(--hair)">
  <span class="f12 t2" style="font-variant-numeric:tabular-nums">{when}</span>
  {person}
  {tag(typ)}
  <span class="f12 t2">{act}</span>
  <span class="f12 ell">{obj}</span>
</div>"""

    B, P, G, O = "#3478F6", "#8E5CF0", "#30A46C", "#E8833A"
    rows = "".join([
        row("12 月 4 日 15:42", "林某", B, "导出审计", "导出", "近 30 天 · 全部类型 · 128 条"),
        row("12 月 4 日 15:30", "林某", B, "进入管理后台", "进入", "—"),
        row("12 月 4 日 14:08", "周敏", P, "允许与拒绝规则", "新增", "拒绝 王磊 · 发正式环境"),
        row("12 月 4 日 11:20", "林某", B, "域名验证", "检查", "company.com"),
        row("12 月 3 日 18:02", "周敏", P, "角色", "修改", "项目负责人"),
        row("12 月 3 日 16:45", "林某", B, "配置下发与锁定", "修改", "复测"),
        row("12 月 3 日 10:12", "陈晨", G, "插件", "停用", "高对比主题"),
        row("12 月 2 日 20:31", "周敏", P, "重置密码", "新增", "王磊"),
        row("12 月 2 日 09:55", "林某", B, "域名验证", "新增", "company.cn"),
        row("12 月 1 日 17:26", "王磊", O, "进入管理后台", "进入", "—"),
        row("12 月 1 日 14:03", "", "", "插件", "修改", "Token 费用"),
    ])
    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>时间</span><span>操作人</span><span>类型</span><span>动作</span><span>对象</span></div>')
    seg = lambda items, on: ('<div class="cc-seg cc-seg-sm">' + "".join(
        f'<span{' class="on"' if i == on else ""}>{t}</span>' for i, t in enumerate(items)) + '</div>')

    def chip(t, n, on=False):
        return (f'<span class="cc-chip{" is-selected" if on else ""}">{t}'
                f'<span class="f11 mono" style="opacity:.7;margin-left:5px">{n}</span></span>')

    chips = "".join([
        chip("全部", 128, True), chip("进入管理后台", 61), chip("域名验证", 14), chip("角色", 12),
        chip("允许与拒绝规则", 9), chip("插件", 8), chip("配置下发与锁定", 6), chip("重置密码", 3),
        chip("导出审计", 3), chip("紧急回滚", 2),
    ])
    date = lambda d: f'<div class="cc-input cc-input-sm" style="width:128px">{I("clock",13,2,"color:var(--text-3);flex:none")}<input value="{d}"></div>'
    body = f"""<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">安全审计</span>
        <div class="f12 t3" style="margin-top:2px">权限、角色、规则、插件、域名、进入管理后台这类敏感改动都记在这里，只能看、不能改。每次导出也会记一条。</div>
      </div>
      {seg(["CSV", "JSON"], 0)}
      <span class="cc-btn cc-btn-pri">{I("download",14,2.2)}导出 128 条</span>
    </div>
    <div class="wcard" style="padding:12px 16px;gap:12px;flex:none">
      <div class="row g10">
        <span class="f12 t3 w6" style="width:34px">时间</span>
        {seg(["近 7 天", "近 30 天", "近 90 天", "自定义"], 1)}
        <span class="grow"></span>
        {date("2026-11-05")}<span class="t3">—</span>{date("2026-12-04")}
      </div>
      <div class="row g10" style="align-items:flex-start">
        <span class="f12 t3 w6" style="width:34px;line-height:28px">类型</span>
        <div class="row g6" style="flex-wrap:wrap;flex:1">{chips}</div>
      </div>
    </div>
    <div class="wcard" style="flex:1;padding:14px 16px 10px;gap:0;position:relative;overflow:hidden">
      {head}
      <div class="col" style="flex:1;min-height:0;overflow:hidden;-webkit-mask-image:linear-gradient(#000 82%,transparent);mask-image:linear-gradient(#000 82%,transparent)">{rows}</div>
      <div class="row g10" style="padding-top:10px">
        <span class="f11 t3 grow">按时间从新到旧，已显示 11 / 128 条。导出包含符合条件的全部记录，一次最多 50000 条，超过请缩小时间范围。</span>
        <span class="cc-btn cc-btn-sm cc-btn-sec">加载更多</span>
      </div>
    </div>"""
    return web_admin_wrap("企业管理后台 · 安全审计", "/admin/audit", "audit", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)


# =====================================================================
# 16. PC-企业管理后台-域名自动加入（M3o）
# =====================================================================
def build_web_admin_domain_join(approve=False):
    COLS = "grid-template-columns:minmax(0,1fr) 84px 88px 116px 132px"
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:22px;font-size:11px;width:max-content">{t}</span>'
    btn = lambda t, cls="cc-btn-sec": f'<span class="cc-btn cc-btn-sm {cls}">{t}</span>'

    def row(domain, st, auto, checked, ops, sel=False):
        bg = "background:color-mix(in srgb,var(--blue) 7%,transparent);border-radius:10px;" if sel else ""
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:54px;padding:0 8px;border-bottom:1px solid var(--hair);{bg}">
  <span class="mono f13 w6 ell">{domain}</span>
  {st}
  <span>{auto}</span>
  <span class="f12 t3">{checked}</span>
  <div class="row g6" style="justify-content:flex-end">{ops}</div>
</div>'''

    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>域名</span><span>状态</span><span>自动加入</span><span>最近检查</span><span style="text-align:right">操作</span></div>')
    rows = "".join([
        row("company.com", tag("tg-g", "已验证"), tag("tg-b", "已开"), "今天 06:00",
            btn("设置") + btn("删除", "cc-btn-ghost"), sel=True),
        row("company.cn", tag("tg-o", "等待验证"), '<span class="f12 t3">验证后可开</span>', "还没检查",
            btn("验证", "cc-btn-pri") + btn("删除", "cc-btn-ghost")),
        row("star-old.com", tag("tg-r", "验证失败"), tag("tg-o", "已暂停"), "今天 06:00",
            btn("重新验证") + btn("删除", "cc-btn-ghost")),
    ])
    add = f'''<div class="row g8">
  <div class="cc-input cc-input-sm grow">{I("globe",13,2,"color:var(--text-3);flex:none")}<input placeholder="填公司邮箱 @ 后面的部分，比如 company.com"></div>
  <span class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}添加域名</span>
</div>'''

    def sel_field(label, val, sub):
        return f'''<div class="cc-field" style="gap:5px">
  <div class="cc-field-hd">{label}</div>
  <div class="cc-select cc-select-sm"><span class="cc-sel-val">{val}</span><span class="cc-sel-sub">{sub}</span><span class="cc-sel-caret">{I("chevd",12)}</span></div>
</div>'''

    def person(av, grad, name, mail, when):
        return f'''<div class="row g10" style="height:40px;padding:0 4px;border-bottom:1px solid var(--hair)">
  <span class="av" style="width:26px;height:26px;font-size:10.5px;background:linear-gradient(150deg,{grad})">{av}</span>
  <div class="col grow" style="min-width:0"><span class="f12 w6">{name}</span><span class="f11 t3 mono ell">{mail}</span></div>
  <span class="f11 t3" style="white-space:nowrap">{when}</span>
</div>'''

    def ask(av, grad, name, mail, when):
        return f'''<div class="row g10" style="height:46px;padding:0 4px;border-bottom:1px solid var(--hair)">
  <span class="av" style="width:26px;height:26px;font-size:10.5px;background:linear-gradient(150deg,{grad})">{av}</span>
  <div class="col grow" style="min-width:0"><span class="f12 w6">{name}<span class="f11 t3" style="font-weight:400;margin-left:6px">{when}</span></span><span class="f11 t3 mono ell">{mail}</span></div>
  <span class="cc-btn cc-btn-sm cc-btn-ghost">拒绝</span><span class="cc-btn cc-btn-sm cc-btn-pri">同意</span>
</div>'''

    people = "".join([
        person("周", "#A5B4FC,#6366F1", "周宁", "zhouning@company.com", "今天 09:12"),
        person("陈", "#8FD8C9,#3FAE9A", "陈曦", "chenxi@company.com", "昨天 17:40"),
        person("王", "#FBC38A,#F08A3C", "王磊", "wanglei@company.com", "12 月 5 日"),
    ])
    if approve:
        recent = f'''<div class="col" style="gap:2px">
          <div class="row"><span class="f12 w7 grow">等你同意<span class="tag tg-o" style="height:18px;font-size:10.5px;margin-left:6px">3</span></span><span class="f11 lnk w6">全部同意</span></div>
          {ask("周", "#A5B4FC,#6366F1", "周宁", "zhouning@company.com", "今天 09:12 申请")}
          {ask("陈", "#8FD8C9,#3FAE9A", "陈曦", "chenxi@company.com", "昨天 17:40 申请")}
          {ask("王", "#FBC38A,#F08A3C", "王磊", "wanglei@company.com", "12 月 5 日申请")}
          <div class="f11 t3" style="margin-top:6px;line-height:1.55">有人申请时在铃铛里通知管理员。7 天没人处理自动失效，对方可以再申请。</div>
        </div>'''
    else:
        recent = f'''<div class="col" style="gap:2px">
          <div class="row"><span class="f12 w7 grow">最近自动加入</span><span class="f11 lnk w6">全部 18 人 ›</span></div>
          {people}
        </div>'''
    desc = ('用 <span class="mono">@company.com</span> 邮箱注册、填对邮箱验证码的人先提出申请，管理员同意后才进本空间，不用再发邀请。'
            if approve else
            '用 <span class="mono">@company.com</span> 邮箱注册、填对邮箱验证码的人，直接进本空间，不用再发邀请。已经在空间里的人不受影响。')
    seg = ('<span>直接加入</span><span class="on">管理员同意后加入</span>' if approve
           else '<span class="on">直接加入</span><span>管理员同意后加入</span>')
    nav = [(ic, t, ("3" if approve and k == "domains" else c), k) for ic, t, c, k in WEB_ADMIN_NAV_M2]

    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">域名验证</span>
        <div class="f12 t3" style="margin-top:2px">证明公司的邮箱域名归本空间所有：在域名解析里加一条记录，这里查到就算验证通过。一个域名只能被一个空间验证。改动记进安全审计。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.38fr) minmax(0,1fr)">
      <div class="wcard" style="padding:14px 16px;gap:10px">
        {add}
        <div class="col" style="flex:1;min-height:0">{head}{rows}</div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--red) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--red) 26%,transparent)">
          {I("alert",14,2.2,"color:var(--ink-red);flex:none")}
          <div class="f12 t2" style="line-height:1.55"><b class="mono">star-old.com</b> 今天早上复查时查不到验证记录，这个域名的自动加入已暂停，已通知管理员。重新加上记录后点「重新验证」，通过后自动恢复。</div>
        </div>
        <div class="f11 t3" style="line-height:1.6">公共邮箱的域名（如 qq.com、163.com、gmail.com）不能验证。已验证的域名每天自动复查一次。</div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:13px">
        <div class="row g10">
          <div class="col grow"><span class="f16 w7">同域同事自动加入</span><span class="f11 t3 mono" style="margin-top:3px">company.com</span></div>
          <span class="cc-switch on"></span>
        </div>
        <div class="f12 t2" style="line-height:1.6">{desc}</div>
        <div class="cc-field" style="gap:5px">
          <div class="cc-field-hd">加入方式</div>
          <div class="cc-seg cc-seg-sm" style="width:max-content">{seg}</div>
        </div>
        <div class="row g10">
          <div class="grow" style="min-width:0">{sel_field("加入后的角色", "成员", "空间默认角色")}</div>
          <div class="grow" style="min-width:0">{sel_field("放进哪个部门", "待分配", "之后再分")}</div>
        </div>
        {recent}
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
          {I("refresh",14,2.2,"color:var(--text-3);flex:none")}
          <div class="f11 t2" style="line-height:1.55">每天自动复查一次验证记录，上次今天 06:00 通过。查不到记录时自动加入暂停，重新验证通过后自动恢复。</div>
        </div>
        <div class="f11 t3" style="line-height:1.6">没开邮件服务时用不了自动加入：没法确认邮箱是本人的。</div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台 · 域名自动加入", "/admin/domains", "domains", body,
                          nav_items=nav, side_bottom=admin_user_card(), pill=None, back_link=False)


# =====================================================================
# 17. PC-企业管理后台-集团汇总（M3q）
# =====================================================================
WEB_ADMIN_NAV_GROUP = [
    ("layers", "各空间汇总", "3", "sum"),
    ("users", "集团管理员", "2", "admins"),
]


def build_web_admin_group():
    def stat(label, value, sub, ink=""):
        color = f"color:var(--{ink})" if ink else ""
        return f'''<div class="wcard" style="padding:13px 16px;gap:4px;flex:1;min-width:0">
  <span class="f11 t3 w6">{label}</span>
  <span class="w7" style="font-size:24px;line-height:1.2;{color}">{value}</span>
  <span class="f11 t3">{sub}</span>
</div>'''

    COLS = "grid-template-columns:minmax(0,1.5fr) 96px 56px 72px 76px 116px 100px 90px"
    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>空间</span><span>管理员</span><span style="text-align:right">成员</span><span style="text-align:right">在修的单</span>'
            '<span style="text-align:right">修好的单</span><span style="text-align:right">平均修好用时</span><span>执行器</span><span>最近有动静</span></div>')

    def row(icon_grad, name, admin, members, open_, done, avg, runners, active, extra=""):
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:56px;padding:0 8px;border-bottom:1px solid var(--hair)">
  <div class="row g10" style="min-width:0">
    <span class="ic-box" style="width:28px;height:28px;border-radius:8px;background:linear-gradient(155deg,{icon_grad})">{I("layers",14,2)}</span>
    <div class="col" style="min-width:0"><span class="f13 w6 ell">{name}</span>{extra}</div>
  </div>
  <span class="f12 t2 ell">{admin}</span>
  <span class="f13 mono" style="text-align:right">{members}</span>
  <span class="f13 mono" style="text-align:right">{open_}</span>
  <span class="f13 mono w6" style="text-align:right">{done}</span>
  <span class="f13" style="text-align:right">{avg}</span>
  <span>{runners}</span>
  <span class="f12 t3">{active}</span>
</div>'''

    rtag = lambda cls, t: f'<span class="tag {cls}" style="height:22px;font-size:11px;width:max-content">{t}</span>'
    rows = "".join([
        row("#3478F6,#5B21B6", "星辰研发中心", "林某", "24", "9", "112", "3.1 小时", rtag("tg-g", "3 台在线"), "刚刚"),
        row("#F59E0B,#EA580C", "商业化事业部", "孙某", "16", "4", "53", "4.6 小时", rtag("tg-o", "1 / 2 在线"), "12 分钟前"),
        row("#10B981,#0E7490", "海外业务线", "Emma", "11", "2", "17", "5.8 小时", rtag("tg-r", "没有在线"), "3 天前"),
    ])
    pending = f'''<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;height:56px;padding:0 8px">
  <div class="row g10" style="min-width:0">
    <span class="ic-box" style="width:28px;height:28px;border-radius:8px;background:var(--fill);color:var(--text-3)">{I("layers",14,2)}</span>
    <div class="col" style="min-width:0"><span class="f13 w6 t2">数据平台组</span><span class="f11 t3">已邀请加入集团，等这个空间的管理员同意 · 邀请 2 天后过期</span></div>
  </div>
  <div class="row g6"><span class="cc-btn cc-btn-sm cc-btn-sec">再发一次</span><span class="cc-btn cc-btn-sm cc-btn-ghost">撤回</span></div>
</div>'''

    body = f'''<div class="row g10" style="align-items:flex-start">
      <div class="col grow">
        <span class="f20 w7">各空间汇总</span>
        <div class="f12 t3" style="margin-top:2px">云匠集团下各空间的数字汇总，看不到空间里的单、代码和成员名单。要管某个空间，用它的管理员身份进它的管理后台。</div>
      </div>
      <div class="cc-seg cc-seg-sm" style="flex:none"><span>近 7 天</span><span class="on">近 30 天</span><span>本季度</span></div>
      <span class="cc-btn cc-btn-sm cc-btn-pri" style="flex:none">{I("plus",13,2.4)}邀请空间加入</span>
    </div>
    <div class="row g12">
      {stat("空间", "3", "另有 1 个等对方同意")}
      {stat("成员", "49", "按人去重，一人在多个空间算一次")}
      {stat("修好的单", "182", "比上个 30 天多 24 单", "ink-green")}
      {stat("平均修好用时", "3.7 小时", "从提单到审核通过")}
    </div>
    <div class="wcard" style="flex:1;padding:14px 16px;gap:8px">
      <div class="row"><span class="f14 w7 grow">空间</span><span class="f11 t3">数字随时现算 · 修好的单、用时按近 30 天</span></div>
      <div class="col">{head}{rows}{pending}</div>
      <span class="grow"></span>
      <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
        {I("lock",14,2.2,"color:var(--text-3);flex:none")}
        <div class="f11 t2" style="line-height:1.55">空间加入集团要它自己的管理员同意，退出也由空间管理员决定。退出后它的数字马上从这里消失，以前的也不再显示。</div>
      </div>
    </div>'''
    return web_admin_wrap("集团管理后台 · 各空间汇总", "/admin/group", "sum", body,
                          nav_items=WEB_ADMIN_NAV_GROUP,
                          side_bottom=admin_user_card("王", "王某", "wang@company.com"), pill=None, back_link=False,
                          brand=("云匠集团", "集团管理后台", "#7C3AED,#DB2777", "layers"), brand_edit=True)


# =====================================================================
# 18. 同域注册后：已自动加入 / 等管理员同意（M3o，PC + 移动端）
# =====================================================================
def build_domain_joined_pc(wait=False):
    css = '''
.root{display:block;background:var(--wall)}
.aura{position:absolute;border-radius:50%;background:conic-gradient(from 210deg,#4F8BFF,#9B5CFF,#FF5FA8,#FFB14A,#4FD1FF,#4F8BFF);filter:blur(70px);opacity:.36}
html.dark .aura{opacity:.46}
.ring{position:absolute;border-radius:50%;border:1px solid color-mix(in srgb,var(--text) 7%,transparent)}
.card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:var(--r-panel);display:flex;flex-direction:column;z-index:2}
.ft{position:absolute;left:0;right:0;bottom:28px;display:flex;justify-content:center}
.ver{position:absolute;right:30px;top:26px;font-size:12px;color:var(--text-3)}
.step{display:flex;align-items:center;gap:10px;height:30px;font-size:12.5px}
.sdot{width:20px;height:20px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;color:#fff}
'''
    kv = lambda k, v: f'<div class="row f12"><span class="t3" style="width:92px;flex:none">{k}</span><span class="w6">{v}</span></div>'
    space = f'''<div style="border-radius:16px;padding:14px 16px;background:color-mix(in srgb,var(--blue) 7%,var(--glass-2));border:1px solid color-mix(in srgb,var(--blue) 26%,transparent)">
    <div class="row g10">
      <span class="ic-box" style="width:36px;height:36px;border-radius:10px;background:linear-gradient(155deg,#3478F6,#5B21B6)">{I("users",18,2.2)}</span>
      <div class="col grow">
        <div class="row g6"><span class="f15 w7">星辰研发中心</span><span class="tag tg-b" style="height:18px;font-size:10.5px">企业空间</span></div>
        <div class="f11 t3" style="margin-top:2px">管理员 林某 等 2 人 · 24 位成员</div>
      </div>
    </div>
    <div class="col g6" style="margin-top:11px;padding-top:10px;border-top:1px solid var(--hair)">
      {kv("怎么加入的", '同域同事自动加入 · <span class="mono">@company.com</span>')}
      {kv("角色", "成员（之后管理员可以调整）")}
      {kv("部门", "待分配，管理员之后会给你分")}
    </div>
  </div>'''
    if not wait:
        head = f'''<div class="row g8">
    <span class="tag tg-g" style="height:22px">{I("check",12,2.6)}邮箱验证已通过 · zhouning@company.com</span>
  </div>
  <div class="col" style="align-items:center;text-align:center;margin-top:2px">
    <img src="logo.svg" width="68" height="68" alt="" style="margin:-4px 0 2px">
    <div class="f20 w7">你已加入「星辰研发中心」</div>
    <div class="f12 t2" style="margin-top:5px;line-height:1.55">你用的是 <span class="mono">@company.com</span> 邮箱，这个空间开了同域同事自动加入，<br>不用再等邀请。</div>
  </div>'''
        mid = space
        tip = "你还有一个个人空间，点右上角头像就能切换。不想待在这个空间，可以在头像菜单的「我的空间」里退出。"
        btns = f'''<button class="cc-btn cc-btn-lg cc-btn-pri" style="width:100%">{I("arrowr",15,2.4)}进入星辰研发中心</button>
    <button class="cc-btn cc-btn-md cc-btn-glass" style="width:100%">先去我的个人空间</button>'''
        pill = "只有填对邮箱验证码的人才会自动加入"
        title = "同域自动加入 · PC"
    else:
        def step(state, label, sub):
            if state == "done":
                dot = f'<span class="sdot" style="background:var(--btn-ok-bg)">{I("check",11,2.8)}</span>'
            elif state == "wait":
                dot = f'<span class="sdot" style="background:var(--btn-warn-bg)">{I("clock",11,2.6)}</span>'
            else:
                dot = '<span class="sdot" style="border:1.5px solid var(--border-ctl-hover);background:var(--glass-2)"></span>'
            w = "w7" if state == "wait" else "w6"
            return f'<div class="step">{dot}<span class="{w}">{label}</span><span class="grow"></span><span class="f11 t3">{sub}</span></div>'
        head = f'''<div class="row g8">
    <span class="tag tg-g" style="height:22px">{I("check",12,2.6)}邮箱验证已通过 · zhouning@company.com</span>
    <span class="grow"></span>
    <span class="tag tg-o" style="height:22px">{I("clock",12,2.4)}等管理员同意</span>
  </div>
  <div class="col" style="align-items:center;text-align:center;margin-top:2px">
    <img src="logo.svg" width="68" height="68" alt="" style="margin:-4px 0 2px">
    <div class="f20 w7">已申请加入「星辰研发中心」</div>
    <div class="f12 t2" style="margin-top:5px;line-height:1.55">这个空间要管理员同意后才能加入，已经通知了管理员。同意后会在铃铛里告诉你，有邮件服务时也发邮件。</div>
  </div>'''
        mid = f'''<div style="border-radius:16px;padding:12px 16px;background:var(--glass-2);border:1px solid var(--stroke)">
    <div class="row g10" style="padding-bottom:8px;border-bottom:1px solid var(--hair);margin-bottom:4px">
      <span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:linear-gradient(155deg,#3478F6,#5B21B6)">{I("users",15,2.2)}</span>
      <div class="col grow"><span class="f14 w7">星辰研发中心</span><span class="f11 t3">同域同事加入 · <span class="mono">@company.com</span></span></div>
    </div>
    {step("done", "邮箱验证通过", "今天 09:12")}
    {step("done", "提交加入申请", "今天 09:12")}
    {step("wait", "管理员同意", "通常一个工作日内")}
    {step("todo", "进入空间开始修单", "")}
  </div>'''
        tip = "等的时候可以先用个人空间。申请 7 天没人处理会自动失效，到时可以再申请，或者请同事直接给你发邀请。"
        btns = f'''<button class="cc-btn cc-btn-lg cc-btn-pri" style="width:100%">先用我的个人空间</button>
    <button class="cc-btn cc-btn-md cc-btn-glass" style="width:100%">撤回申请</button>'''
        pill = "管理员同意前，你看不到这个空间里的任何内容"
        title = "同域等管理员同意 · PC"
    card = f'''<div class="card glass" style="width:490px;padding:28px 34px 26px;gap:14px">
  {head}
  {mid}
  <div class="row g8 f11 t2" style="padding:8px 11px;border-radius:11px;background:var(--well);border:1px solid var(--hair);line-height:1.5">
    {I("layers",14,style="color:var(--ink-blue);flex:none")}
    <span>{tip}</span>
  </div>
  <div class="col g8" style="margin-top:2px">
    {btns}
  </div>
</div>'''
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body>
<div class="root">
  <div class="ring" style="width:620px;height:620px;left:410px;top:140px"></div>
  <div class="ring" style="width:900px;height:900px;left:270px;top:0"></div>
  <div class="aura" style="width:420px;height:420px;left:510px;top:240px"></div>
  {card}
  <div class="ft"><span class="pill glass" style="padding:0 14px;height:28px;font-size:12px">{I("shield",13)}{pill}</span></div>
</div>
<script src="icons.js"></script></body></html>'''


def m_dj_hero(icon_html, title, desc):
    return f'''<div class="col" style="align-items:center;text-align:center;padding:26px 22px 4px">
  {icon_html}
  <div class="w7" style="font-size:21px;margin-top:12px;line-height:1.3">{title}</div>
  <div class="f13 t2" style="margin-top:8px;line-height:1.6">{desc}</div>
</div>'''


def m_dj_space(rows):
    kv = "".join(f'<div class="row f13" style="min-height:30px"><span class="t3" style="width:84px;flex:none">{k}</span><span class="w6">{v}</span></div>' for k, v in rows)
    return f'''<div class="card2" style="margin-top:16px">
  <div class="row g10" style="padding-bottom:9px;border-bottom:1px solid var(--hair);margin-bottom:5px">
    <span class="ic-box" style="width:34px;height:34px;border-radius:10px;background:linear-gradient(155deg,#3478F6,#5B21B6)">{I("users",17,2.2)}</span>
    <div class="col grow"><span class="f15 w7">星辰研发中心</span><span class="f12 t3">企业空间 · 24 位成员</span></div>
  </div>
  {kv}
</div>'''


def m_dj_joined():
    logo = '<img src="logo.svg" width="72" height="72" alt="">'
    inner = f'''<div class="pad">
  {m_dj_hero(logo, "你已加入<br>「星辰研发中心」", '你的邮箱是 <span class="mono">@company.com</span>，这个空间开了同域同事自动加入，不用再等邀请。')}
  {m_dj_space([("怎么加入的", "同域同事自动加入"), ("角色", "成员"), ("部门", "待分配")])}
  <div class="flat2" style="margin-top:12px"><div class="f12 t2" style="line-height:1.55">你还有一个个人空间，在「我的」里切换。不想待在这个空间，可以在「我的空间」里退出。</div></div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">进入星辰研发中心</button>
  <div class="f11 t3" style="text-align:center">只有填对邮箱验证码的人才会自动加入</div>
</div>'''
    return phone_m(inner)


def m_dj_wait():
    ic = f'<span style="width:68px;height:68px;border-radius:50%;background:color-mix(in srgb,var(--orange) 16%,transparent);color:var(--ink-orange);display:flex;align-items:center;justify-content:center">{I("clock",32,2)}</span>'

    def step(done, label, sub):
        dot = (f'<span class="ck2" style="background:var(--btn-ok-bg)">{I("check",10,2.8)}</span>' if done == 1 else
               f'<span class="ck2" style="background:var(--btn-warn-bg)">{I("clock",10,2.6)}</span>' if done == 0 else
               '<span class="ck2" style="border:1.5px solid var(--border-ctl-hover);background:var(--glass-2)"></span>')
        w = "w7" if done == 0 else "w6"
        return f'<div class="row g10 f13" style="min-height:34px">{dot}<span class="{w}">{label}</span><span class="grow"></span><span class="f12 t3">{sub}</span></div>'

    inner = f'''<div class="pad">
  {m_dj_hero(ic, "已申请加入<br>「星辰研发中心」", "这个空间要管理员同意后才能加入，已经通知了管理员。同意后会在通知里告诉你。")}
  <div class="card2" style="margin-top:16px;padding:8px 14px">
    {step(1, "邮箱验证通过", "09:12")}
    {step(1, "提交加入申请", "09:12")}
    {step(0, "管理员同意", "等待中")}
    {step(-1, "进入空间", "")}
  </div>
  <div class="flat2" style="margin-top:12px"><div class="f12 t2" style="line-height:1.55">同意前看不到这个空间里的内容。申请 7 天没人处理会自动失效，可以再申请，或请同事发邀请。</div></div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">先用我的个人空间</button>
  <button class="bigbtn" style="background:transparent;color:var(--ink-blue);height:36px;font-size:14px">撤回申请</button>
</div>'''
    return phone_m(inner)


def m_dj_rejected():
    ic = f'<span style="width:68px;height:68px;border-radius:50%;background:var(--fill);color:var(--text-2);display:flex;align-items:center;justify-content:center">{I("x",30,2)}</span>'
    inner = f'''<div class="pad">
  {m_dj_hero(ic, "这次申请没有通过", "「星辰研发中心」的管理员没有同意这次加入申请。你的账号和个人空间不受影响。")}
  {m_dj_space([("处理时间", "今天 10:05"), ("处理人", "空间管理员")])}
  <div class="flat2" style="margin-top:12px"><div class="f12 t2" style="line-height:1.55">如果你确实在这个团队，请同事从空间里给你发邀请；收到后在「我的空间」里接受就能加入。</div></div>
</div>
<div class="dock2 glass">
  <button class="bigbtn" style="background:var(--btn-pri-bg);color:#fff">进入我的个人空间</button>
  <div class="f11 t3" style="text-align:center">7 天内不能再申请这个空间</div>
</div>'''
    return phone_m(inner)


def build_m_domain_join():
    phones = [
        (m_dj_joined, "同域同事自动加入", "注册填对邮箱验证码后直接进空间"),
        (m_dj_wait, "等管理员同意", "空间设成「管理员同意后加入」时"),
        (m_dj_rejected, "申请没有通过", "账号和个人空间不受影响"),
    ]
    cols = "".join(f'<div class="col3">{fn()}<div class="lbl">{t}<em>{d}</em></div></div>' for fn, t, d in phones)
    return f'''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>移动端 · 同域自动加入</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="m.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
</head><body><div class="board">{cols}</div>
<script src="../v3/shots.js"></script><script src="icons.js"></script></body></html>'''


# =====================================================================
# 19. 集团管理员（M3q）
# =====================================================================
def build_web_admin_group_admins():
    COLS = "grid-template-columns:minmax(0,1fr) 150px 120px 96px"
    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>集团管理员</span><span>来自哪个空间</span><span>添加时间</span><span style="text-align:right">操作</span></div>')

    def row(av, grad, name, mail, space, when, ops, me=False):
        me_tag = '<span class="tag tg-b" style="height:18px;font-size:10.5px">我</span>' if me else ""
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:56px;padding:0 8px;border-bottom:1px solid var(--hair)">
  <div class="row g10" style="min-width:0">
    <span class="av" style="width:30px;height:30px;font-size:12px;background:linear-gradient(150deg,{grad})">{av}</span>
    <div class="col" style="min-width:0"><div class="row g6"><span class="f13 w6">{name}</span>{me_tag}</div><span class="f11 t3 mono ell">{mail}</span></div>
  </div>
  <span class="f12 t2 ell">{space}</span>
  <span class="f12 t3">{when}</span>
  <div class="row g6" style="justify-content:flex-end">{ops}</div>
</div>'''

    rows = "".join([
        row("王", "#FFB27A,#F0584A", "王某", "wang@company.com", "星辰研发中心", "创建集团时", '<span class="cc-btn cc-btn-sm cc-btn-ghost">移除</span>', me=True),
        row("孙", "#A5B4FC,#6366F1", "孙某", "sun@company.com", "商业化事业部", "11 月 20 日", '<span class="cc-btn cc-btn-sm cc-btn-ghost">移除</span>'),
    ])
    pending = f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:56px;padding:0 8px">
  <div class="row g10" style="min-width:0">
    <span class="av" style="width:30px;height:30px;font-size:12px;background:var(--fill);color:var(--text-3)">E</span>
    <div class="col" style="min-width:0"><div class="row g6"><span class="f13 w6 t2">Emma</span><span class="tag tg-o" style="height:18px;font-size:10.5px">等对方接受</span></div><span class="f11 t3 mono ell">emma@company.com</span></div>
  </div>
  <span class="f12 t2 ell">海外业务线</span>
  <span class="f12 t3">昨天邀请</span>
  <div class="row g6" style="justify-content:flex-end"><span class="cc-btn cc-btn-sm cc-btn-ghost">撤回</span></div>
</div>'''

    can = lambda ok, t: (f'<div class="row g8 f12" style="min-height:26px">'
                         f'{I("check" if ok else "x",13,2.6,"color:var(--ink-green);flex:none" if ok else "color:var(--text-3);flex:none")}'
                         f'<span class="{"t2" if ok else "t3"}">{t}</span></div>')

    body = f'''<div class="row g10" style="align-items:flex-start">
      <div class="col grow">
        <span class="f20 w7">集团管理员</span>
        <div class="f12 t3" style="margin-top:2px">集团管理员管集团这一层：看各空间汇总、邀请空间加入、增减集团管理员。至少要留一位。</div>
      </div>
      <span class="cc-btn cc-btn-sm cc-btn-pri" style="flex:none">{I("plus",13,2.4)}添加集团管理员</span>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.6fr) minmax(0,1fr)">
      <div class="wcard" style="padding:14px 16px;gap:8px">
        <div class="col">{head}{rows}{pending}</div>
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
          {I("users",14,2.2,"color:var(--text-3);flex:none")}
          <div class="f11 t2" style="line-height:1.55">只能从集团下各空间的成员里选。对方接受后才生效；增减集团管理员会通知其他集团管理员。只剩一位时不能移除。</div>
        </div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <span class="f14 w7">集团管理员能做什么</span>
        <div class="col">
          {can(True, "看各空间的数字汇总")}
          {can(True, "邀请空间加入、撤回邀请")}
          {can(True, "添加、移除集团管理员")}
          {can(True, "改集团名称")}
        </div>
        <div style="height:1px;background:var(--hair)"></div>
        <div class="col">
          {can(False, "看空间里的单、对话和代码")}
          {can(False, "看空间的成员名单和邮箱")}
          {can(False, "改空间的设置、角色和连接器")}
          {can(False, "把空间移出集团（由空间管理员决定）")}
        </div>
        <span class="grow"></span>
        <div class="f11 t3" style="line-height:1.6">要管某个空间，用那个空间的管理员身份进它的管理后台。集团管理员身份不会给你任何空间里的权限。</div>
      </div>
    </div>'''
    return web_admin_wrap("集团管理后台 · 集团管理员", "/admin/group/admins", "admins", body,
                          nav_items=WEB_ADMIN_NAV_GROUP,
                          side_bottom=admin_user_card("王", "王某", "wang@company.com"), pill=None, back_link=False,
                          brand=("云匠集团", "集团管理后台", "#7C3AED,#DB2777", "layers"), brand_edit=True)


# =====================================================================
# 20. 空间管理员收到加入集团邀请（M3q）
# =====================================================================
def build_web_admin_group_invite():
    nav = WEB_ADMIN_NAV_M2 + [("link", "所属集团", "1", "group")]
    see = lambda t: f'<div class="row g8 f12" style="min-height:28px">{I("check",13,2.6,"color:var(--ink-green);flex:none")}<span class="t2">{t}</span></div>'
    hide = lambda t: f'<div class="row g8 f12" style="min-height:28px">{I("x",13,2.6,"color:var(--text-3);flex:none")}<span class="t3">{t}</span></div>'
    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">所属集团</span>
        <div class="f12 t3" style="margin-top:2px">加入集团后，集团管理员能看到本空间的数字汇总。加入和退出都由本空间的管理员决定。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)">
      <div class="wcard" style="padding:18px 20px;gap:14px">
        <div class="row g12">
          <span class="ic-box" style="width:44px;height:44px;border-radius:12px;background:linear-gradient(155deg,#7C3AED,#DB2777)">{I("layers",22,2)}</span>
          <div class="col grow">
            <div class="row g8"><span class="f16 w7">云匠集团 邀请本空间加入</span><span class="tag tg-o" style="height:20px;font-size:11px">等你决定</span></div>
            <span class="f12 t3" style="margin-top:3px">王某（<span class="mono">wang@company.com</span>）12 月 5 日发出 · 2 天后过期</span>
          </div>
        </div>
        <div class="row g8" style="padding:10px 12px;border-radius:12px;background:var(--well);border:1px solid var(--hair)">
          {I("layers",14,2.2,"color:var(--ink-purple);flex:none")}
          <span class="f12 t2" style="line-height:1.55">集团里已有 3 个空间：星辰研发中心、商业化事业部、海外业务线。</span>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
          <div style="border-radius:14px;padding:12px 14px;background:color-mix(in srgb,var(--green) 6%,var(--glass-2));border:1px solid color-mix(in srgb,var(--green) 22%,transparent)">
            <div class="f12 w7" style="margin-bottom:4px">集团能看到</div>
            {see("空间名称和管理员")}
            {see("成员人数")}
            {see("在修和修好的单数")}
            {see("平均修好用时")}
            {see("执行器在线台数")}
            {see("最近有动静的时间")}
          </div>
          <div style="border-radius:14px;padding:12px 14px;background:var(--glass-2);border:1px solid var(--stroke)">
            <div class="f12 w7" style="margin-bottom:4px">集团看不到</div>
            {hide("单的内容和对话")}
            {hide("代码和合并请求")}
            {hide("成员名单和邮箱")}
            {hide("连接器和密钥")}
            {hide("操作记录和安全审计")}
            {hide("任何设置都改不了")}
          </div>
        </div>
        <span class="grow"></span>
        <div class="row g8">
          <span class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}同意加入云匠集团</span>
          <span class="cc-btn cc-btn-md cc-btn-sec">拒绝</span>
          <span class="grow"></span>
          <span class="f11 t3">同意和拒绝都会记进安全审计</span>
        </div>
      </div>
      <div class="wcard" style="padding:16px 18px;gap:12px">
        <span class="f14 w7">加入以后</span>
        <div class="col g10 f12 t2" style="line-height:1.6">
          <div class="row g8" style="align-items:flex-start">{I("layers",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>加入后这一页显示所属集团，本空间的管理员随时可以退出。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("eye",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>退出后集团马上看不到本空间的数字，以前的也不再显示。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("users",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>空间里的成员、单和设置都不变，成员也不会收到通知。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("lock",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>一个空间同一时间只能在一个集团里。</span></div>
        </div>
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
          {I("help",14,2.2,"color:var(--text-3);flex:none")}
          <div class="f11 t2" style="line-height:1.55">不认识这个集团或发邀请的人？直接拒绝，对方不会看到本空间的任何信息。</div>
        </div>
      </div>
    </div>'''
    return web_admin_wrap("企业管理后台 · 所属集团", "/admin/group-membership", "group", body,
                          nav_items=nav,
                          side_bottom=admin_user_card("赵", "赵某", "zhao@company.com"), pill=None, back_link=False,
                          brand=("数据平台组", "网页管理后台", "#10B981,#0E7490", "shield"))


# =====================================================================
# 21. 所属集团：还没加入 / 已加入；集团管理后台的两个弹窗；入口与确认（M3q，定稿图之外的状态）
# =====================================================================
GROUP_SIDE_NOTE = lambda: f"""<div class="wcard" style="padding:16px 18px;gap:12px">
        <span class="f14 w7">集团是什么</span>
        <div class="col g10 f12 t2" style="line-height:1.6">
          <div class="row g8" style="align-items:flex-start">{I("layers",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>集团把几个企业空间放在一起看数字：成员人数、在修和修好的单、平均用时、执行器在线台数。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("eye",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>集团看不到单、代码、成员名单、连接器和操作记录，也改不了本空间的任何设置。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("users",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>集团管理员从集团下各空间的成员里选，在桌面端头像菜单进「集团管理后台」。</span></div>
          <div class="row g8" style="align-items:flex-start">{I("lock",14,2.2,"color:var(--text-3);flex:none;margin-top:2px")}<span>一个空间同一时间只能在一个集团里，加入和退出都由本空间的管理员决定。</span></div>
        </div>
      </div>"""


def membership_page(card_html, nav_count=""):
    nav = WEB_ADMIN_NAV_M2 + [("link", "所属集团", nav_count, "group")]
    body = f"""<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">所属集团</span>
        <div class="f12 t3" style="margin-top:2px">加入集团后，集团管理员能看到本空间的数字汇总。加入和退出都由本空间的管理员决定。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.25fr) minmax(0,1fr)">
      {card_html}
      {GROUP_SIDE_NOTE()}
    </div>"""
    return web_admin_wrap("企业管理后台 · 所属集团", "/admin/group-membership", "group", body,
                          nav_items=nav,
                          side_bottom=admin_user_card("赵", "赵某", "zhao@company.com"), pill=None, back_link=False,
                          brand=("数据平台组", "网页管理后台", "#10B981,#0E7490", "shield"))


def build_web_admin_group_none():
    card = f"""<div class="wcard" style="padding:18px 20px;gap:14px">
        <div class="row g12">
          <span class="ic-box" style="width:44px;height:44px;border-radius:12px;background:var(--fill);color:var(--text-3)">{I("layers",22,2)}</span>
          <div class="col grow">
            <span class="f16 w7">本空间还没有加入集团</span>
            <span class="f12 t3" style="margin-top:3px">集团管理员邀请本空间时，邀请会出现在这一页，等你同意或拒绝。</span>
          </div>
        </div>
        <div style="height:1px;background:var(--hair)"></div>
        <div class="col g10">
          <span class="f14 w7">新建一个集团</span>
          <span class="f12 t2" style="line-height:1.6">本空间成为集团的第一个空间，你成为第一位集团管理员。之后在集团管理后台邀请其他空间加入。</span>
          <div class="cc-field"><div class="cc-field-hd">集团名称</div>
            <label class="cc-input"><span class="grow">云匠集团</span></label>
          </div>
          <div class="row g8"><span class="cc-btn cc-btn-md cc-btn-pri">{I("plus",14,2.4)}新建集团</span><span class="grow"></span><span class="f11 t3">新建会记进安全审计</span></div>
        </div>
        <span class="grow"></span>
      </div>"""
    return membership_page(card)


def build_web_admin_group_joined():
    def kv(k, v):
        return f'<div class="row g12" style="min-height:40px;border-bottom:1px solid var(--hair)"><span class="f12 t3" style="width:96px;flex:none">{k}</span><span class="f13 t2 grow" style="line-height:1.55">{v}</span></div>'
    card = f"""<div class="wcard" style="padding:18px 20px;gap:14px">
        <div class="row g12">
          <span class="ic-box" style="width:44px;height:44px;border-radius:12px;background:linear-gradient(155deg,#7C3AED,#DB2777)">{I("layers",22,2)}</span>
          <div class="col grow">
            <div class="row g8"><span class="f16 w7">云匠集团</span><span class="tag tg-g" style="height:20px;font-size:11px">已加入</span></div>
            <span class="f12 t3" style="margin-top:3px">12 月 6 日加入 · 集团管理员能看到本空间的数字汇总</span>
          </div>
        </div>
        <div class="col">
          {kv("集团里的空间", "星辰研发中心、商业化事业部、海外业务线、数据平台组")}
          {kv("集团管理员", "王某、孙某")}
        </div>
        <span class="grow"></span>
        <div class="row g8">
          <span class="cc-btn cc-btn-md cc-btn-sec" style="color:var(--ink-red)">退出集团</span>
          <span class="grow"></span>
          <span class="f11 t3">退出会记进安全审计，集团管理员会收到通知</span>
        </div>
      </div>"""
    return membership_page(card)


def group_dialog(title, sub, fields_html, note, ok):
    return f"""<div class="cc-dialog" style="position:absolute;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog);width:520px">
  <div class="cc-drawer-hd">
    <div class="col grow"><div class="f17 w7">{title}</div><div class="f12 t3" style="margin-top:2px">{sub}</div></div>
    <span class="cc-close">{I("x",15,2.2)}</span>
  </div>
  <div class="cc-drawer-bd" style="gap:14px">
    {fields_html}
    <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
      {I("lock",14,2.2,"color:var(--text-3);flex:none")}
      <div class="f12 t2" style="line-height:1.55">{note}</div>
    </div>
  </div>
  <div class="cc-drawer-ft">
    <button class="cc-btn cc-btn-sm cc-btn-glass" style="margin-left:auto">取消</button>
    <button class="cc-btn cc-btn-sm cc-btn-pri">{I("check",13,2.6)}{ok}</button>
  </div>
</div>"""


def field(label, value, hint="", mono=False):
    h = f'<span class="cc-field-hint">{hint}</span>' if hint else ""
    return f'<div class="cc-field"><div class="cc-field-hd"><span>{label}</span>{h}</div><label class="cc-input"><span class="grow{" mono" if mono else ""}">{value}</span></label></div>'


def build_web_admin_group_invite_dialog():
    dlg = group_dialog("邀请空间加入", "对方空间的管理员同意后才加入",
                       field("空间名称", "数据平台组", "和对方空间的名称完全一致") +
                       field("这个空间的一位管理员的邮箱", "zhao@company.com", mono=True),
                       "名称和邮箱对得上才会发出邀请，对不上时不会告诉你哪一项不对。邀请 7 天内有效，已在别的集团里的空间邀请不了。",
                       "发出邀请")
    return build_web_admin_group().replace('<script src="icons.js">', f'<div class="scrim"></div>{dlg}<script src="icons.js">', 1)


def build_web_admin_group_admin_dialog():
    dlg = group_dialog("添加集团管理员", "对方接受后才生效",
                       field("邮箱", "emma@company.com", "集团下任一空间的成员", mono=True),
                       "对方会收到通知，在桌面端头像菜单进「集团管理后台」后选择接受或暂不接受。集团管理员身份不给任何空间里的权限。",
                       "添加")
    return build_web_admin_group_admins().replace('<script src="icons.js">', f'<div class="scrim"></div>{dlg}<script src="icons.js">', 1)


def build_web_admin_group_rename():
    dlg = group_dialog("改集团名称", "每位集团管理员都能改",
                       field("集团名称", "云匠科技集团", "最多 60 个字"),
                       "保存后，这里、各空间的「所属集团」和头像菜单都显示新名称，其他集团管理员会收到通知。",
                       "保存")
    return build_web_admin_group().replace('<script src="icons.js">', f'<div class="scrim"></div>{dlg}<script src="icons.js">', 1)


def build_web_admin_group_edge():
    css = """
.root{background:var(--wall);padding:18px}
.eb{display:grid;grid-template-columns:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0}
.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 36px;text-align:center}
"""
    def tile(no, name, when, body):
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'
    dlg = group_dialog("改集团名称", "每位集团管理员都能改",
                       field("集团名称", "云匠科技集团", "最多 60 个字"),
                       "保存后，这里、各空间的「所属集团」和头像菜单都显示新名称，其他集团管理员会收到通知。",
                       "保存")
    dlg = dlg.replace("position:absolute;", "position:static;transform:none;text-align:left;", 1)
    # the error line sits under the note, as in the other group dialogs
    dlg = dlg.replace("""    </div>
  </div>
  <div class="cc-drawer-ft">""", """    </div>
    <div class="f12" style="color:var(--ink-red);line-height:1.55">集团名称刚被改成「云匠控股」。确认要用你填的名称，再点一次保存。</div>
  </div>
  <div class="cc-drawer-ft">""", 1)
    t1 = tile(1, "名称刚被别人改过", "两位集团管理员同时改时，后保存的人看到", dlg)
    t2 = tile(2, "不是集团管理员", "没有权限的人打开，或进入后被移除", f"""<span class="ic-box" style="width:52px;height:52px;border-radius:16px;background:linear-gradient(160deg,#FFC54D,#FF7A00)">{I("layers",24,2.2)}</span>
  <div class="f18 w7" style="margin-top:12px">你不是集团管理员</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">集团管理后台只有集团管理员能进。需要进入，请找集团管理员添加你；<br>管理自己的空间，从桌面端头像菜单进「企业管理后台」。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-pri">{I("ext",14)}打开桌面工作台</button></div>""")
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>集团管理后台 · 改名冲突与没有权限</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body><div class="root"><div class="eb">{t1}{t2}</div></div>
<script src="icons.js"></script></body></html>"""


def build_web_admin_group_entry():
    css = """
.root{background:var(--wall);padding:18px}
.eb{display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:18px;width:100%;height:100%}
.et{display:flex;flex-direction:column;gap:8px;min-height:0}
.el{display:flex;align-items:baseline;gap:10px;padding:0 4px}
.el .no{width:22px;height:22px;border-radius:50%;background:var(--btn-pri-bg);color:#fff;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;flex:none}
.el b{font-size:15px}.el em{font-style:normal;font-size:12.5px;color:var(--text-3)}
.ep{flex:1;min-height:0;border-radius:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px 36px;text-align:center}
.mi{height:36px;padding:0 10px;border-radius:9px;display:flex;align-items:center;gap:10px;font-size:13px}
"""
    def tile(no, name, when, body):
        return f'<div class="et"><div class="el"><span class="no">{no}</span><b>{name}</b><em>{when}</em></div><section class="glass ep">{body}</section></div>'
    big = lambda grad, ic: f'<span class="ic-box" style="width:52px;height:52px;border-radius:16px;background:linear-gradient(155deg,{grad})">{I(ic,24,2.2)}</span>'
    menu = f"""<div class="card col" style="width:340px;padding:12px;gap:4px;text-align:left;border-radius:18px">
    <div class="row g10" style="padding:4px 6px 10px;border-bottom:1px solid var(--hair)">
      <span class="av" style="width:34px;height:34px;font-size:13px;background:linear-gradient(150deg,#FFB27A,#F0584A)">王</span>
      <div class="col"><span class="f13 w7">王某</span><span class="f11 t3 mono">wang@company.com</span></div>
    </div>
    <div class="mi">{I("user",15)}<span>我的账号</span></div>
    <div class="mi">{I("shield",15)}<span class="grow">企业管理后台</span><span style="color:var(--ink-blue)">{I("ext",13)}</span></div>
    <div class="mi" style="background:var(--fill);font-weight:600">{I("layers",15)}<span class="grow">集团管理后台 · 云匠集团</span><span style="color:var(--ink-blue)">{I("ext",13)}</span></div>
    <div class="mi">{I("ext",15)}<span>退出登录</span></div>
  </div>
  <div class="f12 t3" style="margin-top:12px;line-height:1.6">你是集团管理员，或有人邀请你担任时出现；<br>不论当前在哪个空间。被邀请时项后面标「等你接受」。</div>"""
    t1 = tile(1, "头像菜单里的入口", "集团管理员和被邀请担任的人才有", menu)
    t2 = tile(2, "确认进入集团管理后台", "跳转链接 60 秒内有效，只能用一次", f"""{big("#7C3AED,#DB2777","layers")}
  <div class="f18 w7" style="margin-top:12px">确认进入「云匠集团」集团管理后台？</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">集团管理后台只看各空间的数字汇总，<br>看不到任何空间里的单、代码和成员。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-sec">取消</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}确认进入</button></div>""")
    t3 = tile(3, "被邀请担任集团管理员", "接受后才生效；暂不接受会告诉邀请的人", f"""{big("#7C3AED,#DB2777","users")}
  <div class="f18 w7" style="margin-top:12px">王某邀请你担任「云匠集团」的集团管理员</div>
  <div class="f13 t2" style="margin-top:6px;line-height:1.6">接受后你能看各空间的数字汇总、邀请空间加入、增减集团管理员；<br>不会因此得到任何空间里的权限。</div>
  <div class="row g10" style="margin-top:16px"><button class="cc-btn cc-btn-md cc-btn-sec">暂不接受</button><button class="cc-btn cc-btn-md cc-btn-pri">{I("check",14,2.6)}接受并进入</button></div>""")
    t4 = tile(4, "退出集团前确认", "在本空间的「所属集团」点「退出集团」", f"""<div class="cc-dialog cc-dialog-sm" style="position:static;transform:none;text-align:left;border:1px solid var(--stroke);box-shadow:var(--shadow-dialog)">
  <div class="cc-drawer-hd"><div class="col grow"><div class="f17 w7">退出云匠集团？</div><div class="f12 t3" style="margin-top:2px">集团管理员会收到通知</div></div></div>
  <div class="cc-drawer-bd"><div class="f13 t2" style="line-height:1.6">退出后集团马上看不到本空间的数字，以前的也不再显示。空间里的成员、单和设置都不变。要回来得等集团再次邀请。</div></div>
  <div class="cc-drawer-ft"><button class="cc-btn cc-btn-sm cc-btn-glass" style="margin-left:auto">取消</button><button class="cc-btn cc-btn-sm cc-btn-danger-solid">退出集团</button></div>
</div>""")
    return f"""<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>集团管理后台 · 入口与确认</title>
<link rel="stylesheet" href="../v3/base.css"><link rel="stylesheet" href="../v4/apple.css"><link rel="stylesheet" href="pc.css">
<script>(function(){{var q=new URLSearchParams(location.search);if(q.get('mode')==='dark')document.documentElement.classList.add('dark')}})()</script>
<style>{css}</style></head><body><div class="root"><div class="eb">{t1}{t2}{t3}{t4}</div></div>
<script src="icons.js"></script></body></html>"""



# =====================================================================
# 22. PC-企业管理后台-单点登录（M3p）
# =====================================================================
def build_web_admin_sso(saml=False):
    COLS = "grid-template-columns:minmax(96px,1fr) 48px 100px 86px 72px 128px"
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:22px;font-size:11px;width:max-content">{t}</span>'
    btn = lambda t, cls="cc-btn-sec": f'<span class="cc-btn cc-btn-sm {cls}">{t}</span>'

    def row(name, proto, domain, st, last, ops, sel=False):
        bg = "background:color-mix(in srgb,var(--blue) 7%,transparent);border-radius:10px;" if sel else ""
        return f'''<div style="display:grid;{COLS};align-items:center;gap:12px;height:54px;padding:0 8px;border-bottom:1px solid var(--hair);{bg}">
  <span class="f13 w6 ell">{name}</span>
  <span class="f12 t2 mono">{proto}</span>
  <span class="f12 mono ell">{domain}</span>
  {st}
  <span class="f12 t3">{last}</span>
  <div class="row g6" style="justify-content:flex-end">{ops}</div>
</div>'''

    head = (f'<div style="display:grid;{COLS};gap:12px;padding:0 8px 8px;border-bottom:1px solid var(--hair)" class="f11 t3 w6">'
            '<span>名称</span><span>方式</span><span>适用域名</span><span>状态</span><span>最近登录</span><span style="text-align:right">操作</span></div>')
    rows = "".join([
        row("公司统一登录", "OIDC", "company.com", tag("tg-g", "已启用"), "今天 09:30",
            btn("设置") + btn("停用", "cc-btn-ghost"), sel=not saml),
        row("海外子公司", "SAML", "company.cn", tag("tg-o", "域名待验证"), "还没人用",
            btn("设置") + btn("删除", "cc-btn-ghost"), sel=saml),
    ])
    top = f'''<div class="row g8">
  <div class="col grow"><span class="f14 w7">身份提供方</span><span class="f11 t3" style="margin-top:2px">同事输入公司邮箱后，按邮箱域名找到对应的身份提供方去登录。</span></div>
  <span class="cc-btn cc-btn-sm cc-btn-pri">{I("plus",13,2.4)}添加身份提供方</span>
</div>'''

    def inp(label, val, hint="", mono=True, right=""):
        h = f'<div class="f11 t3" style="margin-top:4px;line-height:1.5">{hint}</div>' if hint else ""
        cls = "mono" if mono else ""
        return f'''<div class="cc-field" style="gap:5px">
  <div class="cc-field-hd">{label}</div>
  <div class="row g6"><div class="cc-input cc-input-sm grow"><span class="{cls} f12 ell" style="min-width:0">{val}</span></div>{right}</div>{h}
</div>'''

    def sel_field(label, val, sub):
        return f'''<div class="cc-field" style="gap:5px">
  <div class="cc-field-hd">{label}</div>
  <div class="cc-select cc-select-sm"><span class="cc-sel-val">{val}</span><span class="cc-sel-sub">{sub}</span><span class="cc-sel-caret">{I("chevd",12)}</span></div>
</div>'''

    copy = f'<span class="cc-btn cc-btn-sm cc-btn-sec">{I("copy",12,2.2)}复制</span>'
    oidc_card = f'''      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="row g10">
          <div class="col grow"><span class="f16 w7">公司统一登录</span><span class="f11 t3" style="margin-top:3px"><span class="mono">OIDC</span> · <span class="mono">company.com</span></span></div>
          <span class="cc-switch on"></span>
        </div>
        <div class="cc-field" style="gap:5px">
          <div class="cc-field-hd">对接方式</div>
          <div class="cc-seg cc-seg-sm" style="width:max-content"><span class="on">OIDC</span><span>SAML</span></div>
        </div>
        {inp("签发方地址", "https://sso.company.com", "填身份提供方给的地址，其余设置从这个地址自动读取。")}
        <div class="row g10">
          <div class="grow" style="min-width:0">{inp("客户端 ID", "cloudcraft")}</div>
          <div class="grow" style="min-width:0">{inp("客户端密钥", "已保存 ••••••••", right=btn("更换"))}</div>
        </div>
        {inp("回调地址", "https://craft.company.com/sso/k7q2m9/callback", "复制到身份提供方的应用设置里。", right=copy)}
        <div class="cc-field" style="gap:5px">
          <div class="cc-field-hd">登录要求</div>
          <div class="cc-seg cc-seg-sm" style="width:max-content"><span class="on">也能用邮箱密码</span><span>必须用单点登录</span></div>
        </div>
        <div class="row g10" style="padding-top:2px">
          <div class="col grow"><span class="f12 w6">第一次登录的人自动加入本空间</span><span class="f11 t3" style="margin-top:2px">没有云匠账号的会自动建一个</span></div>
          <span class="cc-switch on"></span>
        </div>
        <div class="row g10">
          <div class="grow" style="min-width:0">{sel_field("加入后的角色", "成员", "空间默认角色")}</div>
          <div class="grow" style="min-width:0">{sel_field("放进哪个部门", "待分配", "之后再分")}</div>
        </div>
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--green) 8%,var(--glass-2));border:1px solid color-mix(in srgb,var(--green) 24%,transparent)">
          {I("check",14,2.4,"color:var(--ink-green);flex:none")}
          <div class="f11 t2 grow" style="line-height:1.55">今天 09:28 测试登录通过（<span class="mono">lin@company.com</span>）。改了设置要重新测试才能保存。</div>
        </div>
        <div class="row g8" style="justify-content:flex-end">{btn("测试登录")}<span class="cc-btn cc-btn-sm cc-btn-pri">保存</span></div>
      </div>
'''
    def mini_copy(label, val):
        return f'''<div class="col" style="gap:3px">
  <span class="f11 t3">{label}</span>
  <div class="row g6"><span class="mono f12 ell grow" style="min-width:0">{val}</span><span class="f11 lnk" style="flex:none">{I("copy",11,2.2)}复制</span></div>
</div>'''
    saml_card = f'''      <div class="wcard" style="padding:16px 18px;gap:10px">
        <div class="row g10">
          <div class="col grow"><span class="f16 w7">海外子公司</span><span class="f11 t3" style="margin-top:3px"><span class="mono">SAML</span> · <span class="mono">company.cn</span></span></div>
          <span class="cc-switch is-disabled"></span>
        </div>
        <div class="cc-field" style="gap:5px">
          <div class="cc-field-hd">对接方式</div>
          <div class="cc-seg cc-seg-sm" style="width:max-content"><span>OIDC</span><span class="on">SAML</span></div>
        </div>
        {inp("身份提供方的元数据地址", "https://idp.company.cn/saml/metadata", "登录地址和签名证书从这里读取，也可以上传元数据文件。")}
        <div class="col" style="gap:6px;padding:9px 12px;border-radius:11px;background:var(--fill)">
          <div class="row g8"><span class="f12 w6 grow">填到身份提供方那边</span><span class="f11 lnk">{I("download",11,2.2)}下载本系统的元数据</span></div>
          {mini_copy("实体 ID", "https://craft.company.com/sso/p3x8w1")}
          {mini_copy("接收地址", "https://craft.company.com/sso/p3x8w1/acs")}
        </div>
        <div class="cc-field" style="gap:5px">
          <div class="cc-field-hd">登录要求</div>
          <div class="cc-seg cc-seg-sm" style="width:max-content"><span>也能用邮箱密码</span><span class="on">必须用单点登录</span></div>
          <div class="f11 t3" style="margin-top:4px;line-height:1.5">空间拥有者仍可用邮箱密码登录，公司登录出问题时不至于谁都进不来。</div>
        </div>
        <div class="row g10" style="padding-top:2px">
          <div class="col grow"><span class="f12 w6">第一次登录的人自动加入本空间</span><span class="f11 t3" style="margin-top:2px">没有云匠账号的会自动建一个</span></div>
          <span class="cc-switch on"></span>
        </div>
        <div class="row g10">
          <div class="grow" style="min-width:0">{sel_field("加入后的角色", "成员", "空间默认角色")}</div>
          <div class="grow" style="min-width:0">{sel_field("放进哪个部门", "海外事业部", "")}</div>
        </div>
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--orange) 8%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 26%,transparent)">
          {I("alert",14,2.2,"color:var(--ink-orange);flex:none")}
          <div class="f11 t2 grow" style="line-height:1.55">域名验证通过后才能测试登录；可以先保存，测试通过才能打开。</div>
        </div>
        <div class="row g8" style="justify-content:flex-end"><span class="cc-btn cc-btn-sm cc-btn-sec is-disabled">测试登录</span><span class="cc-btn cc-btn-sm cc-btn-pri">保存</span></div>
      </div>
'''
    right = saml_card if saml else oidc_card
    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">单点登录</span>
        <div class="f12 t3" style="margin-top:2px">同事用公司的统一账号登录云匠，不用另记一套密码。只对已验证的域名生效；改动记进安全审计。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.3fr) minmax(0,1fr)">
      <div class="wcard" style="padding:14px 16px;gap:10px">
        {top}
        <div class="col" style="flex:1;min-height:0">{head}{rows}</div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--orange) 8%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 26%,transparent)">
          {I("alert",14,2.2,"color:var(--ink-orange);flex:none")}
          <div class="f12 t2" style="line-height:1.55"><b>海外子公司</b>还不能用：<b class="mono">company.cn</b> 没有通过域名验证。去「域名验证」加上记录，验证通过后自动可用。</div>
        </div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
          {I("lock",14,2.2,"color:var(--text-3);flex:none")}
          <div class="f11 t2" style="line-height:1.55">停用后，这些同事回到邮箱密码登录。第一次用单点登录建的账号没有密码，要在登录页点「忘记密码」，用邮箱验证码设一个。</div>
        </div>
      </div>
{right}
    </div>'''
    return web_admin_wrap("企业管理后台 · 单点登录", "/admin/sso", "sso", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)



def build_web_admin_encryption():
    """M3r 数据加密（端到端加密已打开）：加密范围、托管人、执行器拿到空间密钥的情况。"""
    tag = lambda cls, t: f'<span class="tag {cls}" style="height:22px;font-size:11px;width:max-content;flex:none">{t}</span>'
    btn = lambda t, cls="cc-btn-sec": f'<span class="cc-btn cc-btn-sm {cls}">{t}</span>'

    def scope_row(on, title, sub):
        ic = (I("check", 13, 2.6, "color:var(--ink-green)") if on
              else I("x", 13, 2.6, "color:var(--text-3)"))
        return f'''<div class="row g10" style="align-items:flex-start;padding:7px 0">
  <span style="width:20px;height:20px;border-radius:6px;display:flex;align-items:center;justify-content:center;flex:none;background:{"color-mix(in srgb,var(--green) 14%,transparent)" if on else "var(--fill)"}">{ic}</span>
  <div class="col grow" style="min-width:0"><span class="f13 w6">{title}</span><span class="f11 t3" style="margin-top:2px;line-height:1.5">{sub}</span></div>
</div>'''

    def person(name, grad, sub, st, ops=""):
        return f'''<div class="row g10" style="height:52px;border-bottom:1px solid var(--hair)">
  <span class="av" style="width:30px;height:30px;border-radius:50%;background:linear-gradient(155deg,{grad});color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex:none">{name[0]}</span>
  <div class="col grow" style="min-width:0"><span class="f13 w6 ell">{name}</span><span class="f11 t3 ell" style="margin-top:2px">{sub}</span></div>
  {st}{ops}
</div>'''

    def runner(name, sub, st, ops=""):
        return f'''<div class="row g10" style="height:52px;border-bottom:1px solid var(--hair)">
  <span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:var(--fill);color:var(--text-2);flex:none">{I("server",15,2)}</span>
  <div class="col grow" style="min-width:0"><span class="f13 w6 ell">{name}</span><span class="f11 t3 ell" style="margin-top:2px">{sub}</span></div>
  {st}{ops}
</div>'''

    left = f'''      <div class="wcard" style="padding:16px 18px;gap:12px">
        <div class="row g10">
          <div class="col grow"><span class="f16 w7">保存方式</span><span class="f11 t3" style="margin-top:3px">空间里的账号和令牌怎么保存</span></div>
          {tag("tg-g", "端到端加密 · 已打开")}
        </div>
        <div class="cc-seg cc-seg-sm" style="width:max-content"><span>平台托管</span><span class="on">端到端加密</span></div>
        <div class="f12 t2" style="line-height:1.6">账号和令牌在填写的那台电脑或手机上就加密好，只有本空间的执行器解得开。平台和运维人员都看不到原文，数据库被拖走也没用。</div>
        <div class="col" style="gap:0;padding:4px 12px;border-radius:12px;background:var(--fill)">
          {scope_row(True, "代码源、发布、收单这些连接器的账号和令牌", "调用改由执行器来做：平台把加密的令牌交给执行器，执行器解开后调用")}
          {scope_row(True, "测试环境账号", "只在执行器复现问题时解开")}
          {scope_row(True, "插件设置里的密钥", "插件要跑在我们的执行器上；由作者托管的插件拿不到密钥")}
          {scope_row(True, "个人执行账号", "只加密给本人核对过的发布执行器，托管人也解不开")}
          {scope_row(False, "模型令牌、单点登录的客户端密钥、插件市场的读取令牌", "调用模型、登录和读市场都在平台上做，仍由平台托管")}
        </div>
        <div class="row g10" style="padding:10px 12px;border-radius:12px;border:1px solid var(--hair)">
          <span class="ic-box" style="width:30px;height:30px;border-radius:9px;background:color-mix(in srgb,var(--green) 13%,transparent);color:var(--ink-green);flex:none">{I("vault",15,2)}</span>
          <div class="col grow" style="min-width:0"><span class="f12 w6">空间密钥</span><span class="f11 t3" style="margin-top:2px">指纹 <span class="mono">5D19 · 8A2C · F0B7</span> · 12-03 林某打开端到端加密时生成</span></div>
          <span class="f11 t3" style="flex:none">平台只存公开的一半</span>
        </div>
        <span class="grow"></span>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:color-mix(in srgb,var(--orange) 8%,var(--glass-2));border:1px solid color-mix(in srgb,var(--orange) 26%,transparent)">
          {I("alert",14,2.2,"color:var(--ink-orange);flex:none")}
          <div class="f11 t2 grow" style="line-height:1.55">插件<b>「需求看板」</b>由作者托管，端到端加密下拿不到它的密钥，已暂停使用。改成跑在我们的执行器上就能恢复。</div>
          <span class="f11 lnk w6" style="flex:none">去改 ›</span>
        </div>
        <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
          {I("lock",14,2.2,"color:var(--text-3);flex:none")}
          <div class="f11 t2 grow" style="line-height:1.55">改回平台托管时，由托管人在自己电脑上把账号和令牌解开，交回平台重新保存。</div>
        </div>
      </div>
'''
    holders = "".join([
        person("林某（你）", "#3478F6,#5B21B6", "恢复码已保存 · 这台电脑有密钥", tag("tg-g", "可用")),
        person("周某", "#F59E0B,#EF4444", "恢复码已保存 · 12-06 换了新电脑，还没找回", tag("tg-o", "待找回"), btn("提醒他", "cc-btn-ghost")),
    ])
    runners = "".join([
        runner("团队执行器 · 上海机房 1", "指纹 <span class='mono'>7F3A · 9C21 · 44E0</span> · 在线", tag("tg-g", "已拿到密钥")),
        runner("发布执行器", "指纹 <span class='mono'>B812 · 0D5C · E7A9</span> · 在线", tag("tg-g", "已拿到密钥")),
        runner("团队执行器 · 测试机", "指纹 <span class='mono'>E05B · 72D1 · 9F3C</span> · 3 天前在线", tag("tg-n", "已拿到密钥 · 离线")),
        runner("团队执行器 · 上海机房 2", "指纹 <span class='mono'>31C8 · A0F4 · 6B2D</span> · 今天 10:12 登记", tag("tg-o", "等核对指纹"), btn("核对", "cc-btn-pri")),
    ])
    right = f'''      <div class="col" style="gap:14px;min-height:0">
        <div class="wcard" style="padding:14px 16px;gap:8px">
          <div class="row g8">
            <div class="col grow"><span class="f14 w7">托管人</span><span class="f11 t3" style="margin-top:2px">丢了设备时，凭自己的恢复码找回空间密钥的人</span></div>
            <span class="cc-btn cc-btn-sm cc-btn-sec">{I("plus",12,2.4)}添加托管人</span>
          </div>
          <div class="col">{holders}</div>
          <div class="f11 t3" style="line-height:1.55">至少两位：只有一位托管人时，他的设备和恢复码都丢了，空间里的账号和令牌就只能重新填。</div>
        </div>
        <div class="wcard" style="padding:14px 16px;gap:8px;flex:1">
          <div class="row g8">
            <div class="col grow"><span class="f14 w7">执行器</span><span class="f11 t3" style="margin-top:2px">新登记的执行器要托管人核对指纹后才拿得到空间密钥</span></div>
          </div>
          <div class="col">{runners}</div>
          <span class="grow"></span>
          <div class="row g8" style="padding:9px 12px;border-radius:11px;background:var(--fill)">
            {I("monitor",14,2.2,"color:var(--text-3);flex:none")}
            <div class="f11 t2 grow" style="line-height:1.55">指纹在执行器那台机器上看：运行 <span class="mono">cloudcraft-runner fingerprint</span>，或者桌面客户端「设置 → 执行器」。两边一致再点确认。</div>
          </div>
        </div>
      </div>
'''
    body = f'''<div class="row g10">
      <div class="col grow">
        <span class="f20 w7">数据加密</span>
        <div class="f12 t3" style="margin-top:2px">决定平台能不能看到空间里的账号和令牌。只有空间拥有者能改；改动记进安全审计。</div>
      </div>
    </div>
    <div class="wgrid" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)">
{left}{right}
    </div>'''
    return web_admin_wrap("企业管理后台 · 数据加密", "/admin/encryption", "encryption", body,
                          nav_items=WEB_ADMIN_NAV_M2, side_bottom=admin_user_card(), pill=None, back_link=False)


FILES = {
    "pc-org-defaults.html": build_org_defaults(),
    "pc-member-edit.html": build_member_edit(),
    "pc-member-handoff.html": build_member_handoff(),
    "pc-roles.html": build_pc_roles(),
    "join-existing-pc.html": build_join_existing(),
    "m-org-members.html": build_m_org(),
    "web-admin-blueprint.html": build_web_admin(),
    "web-admin-roles.html": build_web_admin_roles(),
    "web-admin-org.html": build_web_admin_org(),
    "web-admin-entry.html": build_web_admin_entry(),
    "web-admin-policies.html": build_web_admin_policies(),
    "web-admin-policy-edit.html": build_web_admin_policies(with_dialog=True),
    "web-admin-scoped.html": build_web_admin_scoped(),
    "web-admin-domains.html": build_web_admin_domains(),
    "web-admin-audit.html": build_web_admin_audit(),
    "web-admin-domain-join.html": build_web_admin_domain_join(),
    "web-admin-sso.html": build_web_admin_sso(),
    "web-admin-sso-saml.html": build_web_admin_sso(saml=True),
    "web-admin-encryption.html": build_web_admin_encryption(),
    "web-admin-group.html": build_web_admin_group(),
    "web-admin-domain-join-approve.html": build_web_admin_domain_join(approve=True),
    "web-admin-group-admins.html": build_web_admin_group_admins(),
    "web-admin-group-invite.html": build_web_admin_group_invite(),
    "web-admin-group-none.html": build_web_admin_group_none(),
    "web-admin-group-joined.html": build_web_admin_group_joined(),
    "web-admin-group-invite-dialog.html": build_web_admin_group_invite_dialog(),
    "web-admin-group-admin-dialog.html": build_web_admin_group_admin_dialog(),
    "web-admin-group-entry.html": build_web_admin_group_entry(),
    "web-admin-group-rename.html": build_web_admin_group_rename(),
    "web-admin-group-edge.html": build_web_admin_group_edge(),
    "domain-joined-pc.html": build_domain_joined_pc(),
    "domain-join-wait-pc.html": build_domain_joined_pc(wait=True),
    "m-domain-join.html": build_m_domain_join(),
}

for fn, html in FILES.items():
    p = OUT / fn
    p.write_text(html, encoding="utf-8")
    print("→", p)
