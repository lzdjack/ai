#!/usr/bin/env python3
"""统一生成与出图：按依赖顺序生成全部页面 HTML → 渲染亮暗 PNG → 生成 index.html。

用法：
  python3 scripts/build-all.py                 # 全量：生成 HTML + 出全部图 + 生成 index.html
  python3 scripts/build-all.py --changed       # 只重出 HTML 相对 git HEAD 有改动的页面（改了公共样式则全量）
  python3 scripts/build-all.py --only 流程模板 pc-roles   # 只出 HTML 名或图名包含关键字的页面
  python3 scripts/build-all.py --no-render     # 只生成 HTML 和 index.html，不出图
  python3 scripts/build-all.py --check         # 只核对对照表：缺源文件、有图没登记、登记了没图

新增页面时：在 GENERATORS 里登记生成脚本（注意依赖顺序），在 RENDERS 里登记「HTML → 图」一行，
然后运行 --check 确认没有遗漏。render.sh 共用一个 Chrome 配置目录，所以出图只能串行。
"""
import argparse
import pathlib
import struct
import subprocess
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "reference" / "src"
IMG = ROOT / "reference" / "images"

# 生成脚本，按依赖顺序执行（参数为相对仓库根目录的路径）。
# 依赖：gen-clipboard-invite 读 pc-ai.html；gen-missing-gaps 读 onboard-pc-4 / onboard-pc-prod / pc-code / pc-evidence，
# 所以这两个必须排在 gen-pages、gen-onboard 之后。
GENERATORS = [
    ("gen-mobile.py", "reference/src/v4/mobile.html"),
    ("gen-pages.py",),
    ("gen-onboard.py",),
    ("gen-onboard-m.py",),
    ("gen-onboard-m2.py",),       # 依赖 gen-onboard-m
    ("gen-mobile-pages.py",),
    ("gen-login.py",),
    ("gen-splash.py",),
    ("gen-desktop-error.py",),
    ("gen-runner-select.py",),
    ("gen-runner-init.py",),
    ("gen-runner-server.py",),
    ("gen-runner-pro.py",),
    ("gen-market.py",),
    ("gen-m2-gaps.py",),            # 依赖 gen-market 的市场页
    ("gen-runner-connect.py",),     # 依赖 gen-m2-gaps
    ("gen-delivery-states.py",),
    ("gen-merge-conflict.py",),
    ("gen-code-ask-states.py",),
    ("gen-code-seen-states.py",),
    ("gen-workflow-retest-states.py",),
    ("gen-evidence-verify-states.py",),
    ("gen-mobile-evidence-verify-states.py",),
    ("gen-soft-gate.py",),
    ("gen-mobile-soft-gate.py",),
    ("gen-team-triage.py",),        # 依赖 shell_pc、pages_pc（AC9 团队同事分诊）
    ("gen-mobile-team-triage.py",),
    ("gen-dp11.py",),               # 依赖 shell_pc、pages_pc（DP11 真实走查缺陷修复）
    ("gen-mobile-dp11.py",),
    ("gen-plugin-waits.py",),           # 依赖 shell_pc、shell_m（AL6a 插件慢了、断了）
    ("gen-plugin-together.py",),        # 依赖 shell_pc、shell_m（AL6b 插件之间配合）
    ("gen-dp13c2.py",),             # 依赖 shell_pc（DP13c2 让修单的 Bot 看到图，PC）
    ("gen-dp16.py",),               # 依赖 shell_pc、shell_m、pages_pc（DP16 审核通过后重新开一轮，PC 和移动端）
    ("gen-custom-fields.py",),      # 依赖 shell_pc、shell_m、pc-connectors.html（CF1 工单自定义字段）
    ("gen-item-kinds.py",),         # 依赖 shell_pc、shell_m（AL7a 事项的种类）
    ("gen-repo-remove-states.py",),  # 依赖 gen-onboard 的 onboard-pc-2
    ("gen-plugin-dist.py",),        # 依赖 gen-market、gen-onboard、gen-onboard-m
    ("gen-plugin-manifest.py",),    # 依赖 gen-plugin-dist
    ("gen-local-dir.py",),          # 依赖 gen-plugin-dist 的第 1 步
    ("gen-components.py",),
    ("gen-components-2.py",),
    ("gen-mobile-components.py",),
    ("gen-org-suite.py",),
    ("gen-encryption.py",),         # 借 gen-login 的看板样式
    ("gen-audit-gaps.py",),
    ("gen-phase2.py",),
    ("gen-flow.py",),
    ("gen-clipboard-invite.py",),   # 依赖 pc-ai.html
    ("gen-mobile-settings-pages.py",),  # 依赖 shell_m（手机设置里只看的四页，01 §10.14）
    ("gen-mobile-language.py",),    # 依赖 shell_m（手机上换界面语言，01 §10.14）
    ("gen-learning.py",),           # 依赖 shell_pc、pages_pc、se_parts（教它一次、AI 记住的）
    ("gen-search.py",),             # 依赖 shell_pc、pages_pc（TS1 顶栏搜索）
    ("gen-one-line.py",),           # 依赖 shell_pc、pages_pc、se_parts（说一句就行）
    ("gen-same-problem.py",),       # 依赖 shell_pc、pages_pc、se_parts（SD 同一个问题只修一遍）
    ("gen-mobile-same-problem.py",),  # 依赖 se_parts_m（SD）
    ("gen-server-logs.py",),        # 依赖 shell_pc、pages_pc、se_parts（SE10 查服务器日志）
    ("gen-mobile-server-logs.py",),  # 依赖 se_parts_m（SE10）
    ("gen-projects.py",),           # 依赖 shell_pc、pages_pc、se_parts（PJ2 项目、对话、任务，10 §17）
    ("gen-mobile-projects.py",),    # 依赖 gen-projects、shell_m、se_parts_m（PJ2）
    ("gen-unattended.py",),         # 依赖 shell_pc、pages_pc、se_parts（SE1 不停下来问）
    ("gen-ai-trouble.py",),         # 依赖 shell_pc、se_parts、se_parts_m（AL4b 模型慢了、四种结果、两边同时改）
    ("gen-ai-limits.py",),          # 依赖 shell_pc、pages_pc、se_parts、se_parts_m（AL1b 发测试确认、只能看、停下来）
    ("gen-ai-usage.py",),           # 依赖 shell_pc、se_parts、se_parts_m（AL4a 排队、用量用完了）
    ("gen-ai-forms.py",),           # 依赖 shell_pc、se_parts、se_parts_m（AL3c 差一步，你来填）
    ("gen-ai-several.py",),         # 依赖 shell_pc、se_parts、se_parts_m（AL3e 一张确认卡、打开页面）
    ("gen-ai-undo.py",),            # 依赖 shell_pc、se_parts、se_parts_m（AL3b 撤回和一起撤回）
    ("gen-mobile-unattended.py",),  # 依赖 se_parts_m（SE1）
    ("gen-mobile-learning.py",),    # 依赖 se_parts_m（教它一次、AI 记住的）
    ("gen-item-page.py",),          # 依赖 shell_pc、pages_pc、se_parts（AL5b 编辑页面）
    ("gen-item-fields.py",),        # 依赖 gen-item-kinds、gen-item-page（AL7a-2 团队加的字段）
    ("gen-mobile-item-page.py",),   # 依赖 se_parts_m（AL5b 编辑页面）
    ("gen-mobile-one-line.py",),    # 依赖 se_parts_m（说一句就行、没联网时新建）
    ("gen-mobile-skill-import.py",),  # 依赖 shell_m（手机上导入 Skill）
    ("gen-missing-gaps.py",),       # 依赖 onboard-pc-4 / onboard-pc-prod / pc-code / pc-evidence
]

# 改了这些公共样式，所有页面都要重出（--changed 时自动切换为全量）
SHARED = ("tokens/", "reference/src/v3/", "reference/src/v4/apple.css",
          "reference/src/v5/pc.css", "reference/src/v5/m.css", "reference/src/v5/icons.js")

# 出图对照表：(HTML 相对 reference/src, 查询参数, 图片前缀相对 reference/images[, 宽, 高])，默认 1440×900。
# 每行产出「前缀-亮色.png」和「前缀-暗色.png」。reference/images/explore/ 与 logo/AppIcon-1024.png 是一次性产物，不在此列。
RENDERS = [
    ("v4/apple-chat.html", "v=10&sel=5&ic=3", "PC-主界面"),
    ("v4/apple-chat.html", "v=10&sel=5&ic=3&tb=mac", "pages/PC-主界面-隐藏标题栏"),
    ("v4/mobile.html", "", "移动端", 1440, 1000),
    ("v5/pc-ai.html", "", "pages/PC-AI同事"),
    ("v5/pc-ai-task.html", "", "pages/PC-AI同事-任务详情"),
    ("v5/pc-ai-topic.html", "", "pages/PC-AI同事-话题"),
    ("v5/pc-ai-stop.html", "", "pages/PC-AI同事-任务已停止"),
    ("v5/pc-ai-cards.html", "", "pages/PC-AI同事-确认卡"),
    ("v5/pc-ai-usage.html", "", "pages/PC-AI同事-排队和用量用完"),
    ("v5/pc-ai-trouble.html", "", "pages/PC-AI同事-模型慢了和四种结果"),
    ("v5/pc-ai-clash.html", "", "pages/PC-AI同事-两边同时改"),
    ("v5/pc-ai-limits.html", "", "pages/PC-AI同事-发测试确认和停下来"),
    ("v5/pc-ai-forms.html", "", "pages/PC-AI同事-差一步你来填"),
    ("v5/pc-ai-several.html", "", "pages/PC-AI同事-一张确认卡和打开页面", 1440, 1060),
    ("v5/m-ai-several.html", "", "pages/移动端-AI同事-一张确认卡和打开页面", 1440, 1000),
    ("v5/pc-ai-undo.html", "", "pages/PC-AI同事-撤回和一起撤回", 1440, 1100),
    ("v5/pc-ai-routine.html", "", "pages/PC-AI同事-定时"),
    ("v5/pc-ai-routine-new.html", "", "pages/PC-AI同事-建定时"),
    ("v5/pc-ai-uis.html", "", "pages/PC-AI同事-结果卡零件"),
    ("v5/pc-ai-memory.html", "", "pages/PC-AI同事-AI记住的"),
    ("v5/pc-teach.html", "", "pages/PC-AI同事-教它一次"),
    ("v5/pc-teach-states.html", "", "pages/PC-AI同事-教它一次-各种状态", 1440, 960),
    ("v5/pc-remembered-states.html", "", "pages/PC-AI同事-AI记住的-各种状态", 1440, 860),
    ("v5/pc-ai-feed.html", "", "pages/PC-AI同事-动态"),
    ("v5/pc-ly-board.html", "", "pages/PC-可搭界面-团队看板"),
    ("v5/pc-ly-slot.html", "", "pages/PC-可搭界面-工单详情区块空态"),
    ("v5/pc-ly-edit.html", "", "pages/PC-可搭界面-编辑页"),
    ("v5/pc-ly-draft.html", "", "pages/PC-可搭界面-AI起草预览卡"),
    ("v5/pc-ly-history.html", "", "pages/PC-可搭界面-历史版本"),
    ("v5/pc-ly-states.html", "", "pages/PC-可搭界面-卡片的几种样子"),
    ("v5/pc-ly-check.html", "", "pages/PC-可搭界面-检查没过与保存冲突"),
    ("v5/pc-ai-result.html", "", "pages/PC-AI同事-结果卡"),
    ("v5/pc-ai-results.html", "", "pages/PC-AI同事-主对话里的结果卡"),
    ("v5/pc-ai-view.html", "", "pages/PC-AI同事-看画面-你在操作"),
    ("v5/pc-ai-view-ai.html", "", "pages/PC-AI同事-看画面-AI在操作"),
    ("v5/pc-ai-computer.html", "", "pages/PC-AI同事-我的电脑"),
    ("v5/pc-ai-local.html", "", "pages/PC-AI同事-登记本机"),
    ("v5/pc-ask.html", "", "pages/PC-Bot提问回复"),
    ("v5/pc-skills.html", "", "pages/PC-Skills"),
    ("v5/pc-skimport.html", "", "pages/PC-Skills-导入"),
    ("v5/pc-skhistory.html", "", "pages/PC-Skills-版本历史"),
    ("v5/pc-code.html", "", "pages/PC-代码改动"),
    ("v5/web-admin-blueprint.html", "", "pages/PC-企业管理后台-蓝图"),
    ("v5/web-admin-roles.html", "", "pages/PC-企业管理后台-角色策略"),
    ("v5/web-admin-org.html", "", "pages/PC-企业管理后台-组织架构"),
    ("v5/web-admin-entry.html", "", "pages/PC-企业管理后台-进入与失效"),
    ("v5/web-admin-policies.html", "", "pages/PC-企业管理后台-允许与拒绝规则"),
    ("v5/web-admin-policy-edit.html", "", "pages/PC-企业管理后台-新建规则"),
    ("v5/web-admin-scoped.html", "", "pages/PC-企业管理后台-配置下发与锁定"),
    ("v5/web-admin-domains.html", "", "pages/PC-企业管理后台-域名验证"),
    ("v5/web-admin-audit.html", "", "pages/PC-企业管理后台-安全审计"),
    ("v5/web-admin-domain-join.html", "", "pages/PC-企业管理后台-域名自动加入"),
    ("v5/web-admin-sso.html", "", "pages/PC-企业管理后台-单点登录"),
    ("v5/web-admin-sso-saml.html", "", "pages/PC-企业管理后台-单点登录-SAML"),
    ("v5/web-admin-encryption.html", "", "pages/PC-企业管理后台-数据加密"),
    ("v5/web-admin-group.html", "", "pages/PC-企业管理后台-集团汇总"),
    ("v5/web-admin-domain-join-approve.html", "", "pages/PC-企业管理后台-域名自动加入-待同意"),
    ("v5/web-admin-group-admins.html", "", "pages/PC-企业管理后台-集团管理员"),
    ("v5/web-admin-group-invite.html", "", "pages/PC-企业管理后台-所属集团"),
    ("v5/web-admin-group-none.html", "", "pages/PC-企业管理后台-所属集团-未加入"),
    ("v5/web-admin-group-joined.html", "", "pages/PC-企业管理后台-所属集团-已加入"),
    ("v5/web-admin-group-invite-dialog.html", "", "pages/PC-企业管理后台-邀请空间加入"),
    ("v5/web-admin-group-admin-dialog.html", "", "pages/PC-企业管理后台-添加集团管理员"),
    ("v5/web-admin-group-entry.html", "", "pages/PC-企业管理后台-集团入口与确认"),
    ("v5/web-admin-group-rename.html", "", "pages/PC-企业管理后台-改集团名称"),
    ("v5/web-admin-group-edge.html", "", "pages/PC-企业管理后台-集团改名冲突与没有权限"),
    ("v5/domain-joined-pc.html", "", "pages/PC-同域自动加入"),
    ("v5/domain-join-wait-pc.html", "", "pages/PC-同域等管理员同意"),
    ("v5/m-domain-join.html", "", "pages/移动端-同域自动加入", 1440, 1000),
    ("v5/pc-clipboard-invite.html", "", "pages/PC-剪贴板识别邀请"),
    ("v5/pc-release.html", "", "pages/PC-发布"),
    ("v5/pc-pubpassed.html", "", "pages/PC-发布-复测通过"),
    ("v5/pc-pubfail.html", "", "pages/PC-发布-失败"),
    ("v5/pc-waittest.html", "", "pages/PC-发布-等复测"),
    ("v5/pc-approval.html", "", "pages/PC-发布-负责人审批"),
    ("v5/pc-pubrolledback.html", "", "pages/PC-发布-正式已回滚"),
    ("v5/pc-prod.html", "", "pages/PC-发正式"),
    ("v5/pc-pubbefore.html", "", "pages/PC-发测试-发布前"),
    ("v5/pc-mrmain.html", "", "pages/PC-合回主分支-MR审核"),
    ("v5/pc-release-port.html", "", "pages/PC-发布-测试分支冲突"),
    ("v5/pc-mrmain-conflict.html", "", "pages/PC-合回主分支-主分支冲突"),
    ("v5/pc-bundle.html", "", "pages/PC-大包明细"),
    ("v5/pc-fullpreview.html", "", "pages/PC-完整文件与证据预览"),
    ("v5/pc-approve.html", "", "pages/PC-审核通过-有未测项"),
    ("v5/pc-edge-extra.html", "", "pages/PC-工作台-边界补全"),
    ("v5/pc-working.html", "", "pages/PC-工单-修复中"),
    ("v5/pc-tkrelease.html", "", "pages/PC-工单-发布"),
    ("v5/pc-tkrolledback.html", "", "pages/PC-工单-发布-正式已回滚"),
    ("v5/pc-confirm.html", "", "pages/PC-工单-待原平台确认"),
    ("v5/pc-nofixer.html", "", "pages/PC-工单-缺修复人"),
    ("v5/pc-fixerpick.html", "", "pages/PC-补上修复人"),
    ("v5/join-existing-pc.html", "", "pages/PC-已注册成员确认加入"),
    ("v5/runner-pro-pc.html", "", "pages/PC-开通云端托管Pro"),
    ("v5/pc-ip-edit.html", "", "pages/PC-编辑页面"),
    ("v5/pc-ip-tab.html", "", "pages/PC-编辑页面-自己搭的标签"),
    ("v5/pc-ip-build.html", "", "pages/PC-编辑页面-搭一个标签"),
    ("v5/pc-ip-states.html", "", "pages/PC-编辑页面-各种状态", 1440, 1150),
    ("v5/m-ip-page.html", "", "pages/移动端-编辑页面-照配置显示", 2756, 1000),
    ("v5/m-ip-states.html", "", "pages/移动端-编辑页面-各种状态", 2756, 1000),
    ("v5/pc-search.html", "", "pages/PC-顶栏搜索"),
    ("v5/pc-search-states.html", "", "pages/PC-顶栏搜索-各种状态"),
    ("v5/pc-one-line.html", "", "pages/PC-新建工单-说一句"),
    ("v5/pc-one-line-states.html", "", "pages/PC-新建工单-说一句-各种状态", 1440, 1240),
    ("v5/pc-ai-say.html", "", "pages/PC-AI同事-说一句就修"),
    ("v5/pc-projects.html", "view=home", "pages/PC-项目-我的事情"),
    ("v5/pc-projects.html", "view=project", "pages/PC-项目-项目里的对话"),
    ("v5/pc-projects.html", "view=files", "pages/PC-项目-资料"),
    ("v5/pc-projects.html", "view=myfiles", "pages/PC-项目-我的事情的资料"),
    ("v5/pc-projects.html", "view=all", "pages/PC-项目-全部任务"),
    ("v5/pc-projects.html", "view=new", "pages/PC-项目-新建项目"),
    ("v5/pc-projects.html", "view=empty", "pages/PC-项目-刚建好的项目"),
    ("v5/pc-projects.html", "view=bug", "pages/PC-项目-看Bug结果"),
    ("v5/pc-projects.html", "view=need", "pages/PC-项目-看需求结果"),
    ("v5/pc-projects.html", "view=plan", "pages/PC-项目-先看计划"),
    ("v5/pc-projects.html", "view=stop", "pages/PC-项目-停下了缺账号"),
    ("v5/pc-projects.html", "view=run", "pages/PC-项目-进行中"),
    ("v5/pc-projects.html", "view=open", "pages/PC-项目-打开菜单"),
    ("v5/pc-projects.html", "view=code", "pages/PC-项目-看代码"),
    ("v5/pc-projects.html", "view=evidence", "pages/PC-项目-看证据"),
    ("v5/pc-projects.html", "view=log", "pages/PC-项目-看日志"),
    ("v5/pc-projects.html", "view=big", "pages/PC-项目-放大看"),
    ("v5/pc-projects.html", "view=ship", "pages/PC-项目-可以发布"),
    ("v5/pc-projects.html", "view=publish", "pages/PC-项目-确认发布"),
    ("v5/pc-projects.html", "view=release", "pages/PC-项目-发布进度"),
    ("v5/m-projects.html", "", "pages/移动端-项目-对话与资料", 2756, 1000),
    ("v5/m-projects-task.html", "", "pages/移动端-项目-看任务", 2756, 1000),
    ("v5/m-projects-ship.html", "", "pages/移动端-项目-进行中与发布", 1454, 1000),
    ("v5/pc-result-once.html", "", "pages/PC-工单-一次看完结果"),
    ("v5/pc-same-problem.html", "", "pages/PC-工单-几个人说的是同一个问题"),
    ("v5/pc-same-states.html", "", "pages/PC-工单-同一个问题-各种状态", 1440, 1080),
    ("v5/pc-server-logs.html", "", "pages/PC-设置-项目-服务器日志"),
    ("v5/pc-server-logs-add.html", "", "pages/PC-设置-项目-服务器日志-加一份"),
    ("v5/pc-server-logs-ticket.html", "", "pages/PC-工单-查了服务器日志"),
    ("v5/pc-server-logs-states.html", "", "pages/PC-设置-项目-服务器日志-各种状态", 1440, 1340),
    ("v5/pc-ai-read.html", "", "pages/PC-连接器-AI能看哪些代码"),
    ("v5/pc-reject.html", "", "pages/PC-打回原因"),
    ("v5/runner-init-pc.html", "", "pages/PC-执行器初始化"),
    ("v5/runner-init-err-pc.html", "", "pages/PC-执行器初始化-出错"),
    ("v5/pc-log.html", "", "pages/PC-执行日志报错"),
    ("v5/pc-queue.html", "", "pages/PC-排队"),
    ("v5/pc-market.html", "", "pages/PC-插件市场"),
    ("v5/pc-plugin-tools.html", "", "pages/PC-插件市场-AI同事能用的工具"),
    ("v5/pc-plugin-no-confirm.html", "", "pages/PC-插件市场-流程免确认"),
    ("v5/pc-plugin-runtime.html", "", "pages/PC-插件运行态规范"),
    ("v5/pc-doubt-chat.html", "", "pages/PC-工单-独立复核疑点"),
    ("v5/pc-doubt-code.html", "", "pages/PC-代码改动-独立复核疑点"),
    ("v5/pc-doubt-states.html", "", "pages/PC-独立复核-四种状态"),
    ("v5/pc-delivery-states.html", "", "pages/PC-交付卡-根因改法与验证"),
    ("v5/pc-code-ask-states.html", "", "pages/PC-代码改动-选中一行问AI", 1440, 1640),
    ("v5/pc-code-seen-states.html", "", "pages/PC-代码改动-已看文件", 1440, 1060),
    ("v5/pc-evidence-verify-states.html", "", "pages/PC-证据-没在页面上验过", 1440, 1060),
    ("v5/m-soft-gate.html", "", "pages/移动端-审核通过-检查没过", 940, 1000),
    ("v5/m-evidence-verify-states.html", "", "pages/移动端-证据-没在页面上验过", 1880, 1000),
    ("v5/pc-soft-gate.html", "", "pages/PC-审核通过-检查没过", 1440, 800),
    ("v5/pc-triage.html", "", "pages/PC-工单-团队同事分诊卡"),
    ("v5/pc-triage-states.html", "", "pages/PC-工单-分诊卡-各种状态", 1440, 1760),
    ("v5/pc-info-request.html", "", "pages/PC-工单-补充信息请求", 1440, 900),
    ("v5/pc-aiset-team.html", "", "pages/PC-设置-全局AI-团队同事"),
    ("v5/pc-aiset-team-ask.html", "", "pages/PC-设置-全局AI-团队同事-缺信息时怎么问"),
    ("v5/pc-aiset-team-skill.html", "", "pages/PC-设置-全局AI-团队同事-照哪份Skill", 1440, 900),
    ("v5/m-triage.html", "", "pages/移动端-工单-团队同事分诊卡", 1880, 1000),
    ("v5/m-team-agent.html", "", "pages/移动端-设置-团队同事", 980, 1000),
    ("v5/pc-dp11-accept.html", "", "pages/PC-工单-确认验收检查"),
    ("v5/pc-dp11-states.html", "", "pages/PC-真实走查修复-各种状态", 1440, 2200),
    ("v5/m-dp11.html", "", "pages/移动端-工单-确认验收检查和交付完成", 1880, 1000),
    ("v5/pc-dp13c2.html", "", "pages/PC-设置-全局AI-看截图", 1440, 920),
    ("v5/pc-dp16.html", "", "pages/PC-工单-审核通过后重新开一轮", 1440, 1390),
    ("v5/m-dp16.html", "", "pages/移动端-工单-审核通过后重新开一轮", 1430, 1000),
    ("v5/pc-cf-drawer.html", "", "pages/PC-连接器-自定义字段"),
    ("v5/pc-cf-add.html", "", "pages/PC-连接器-添加字段"),
    ("v5/pc-cf-ticket.html", "", "pages/PC-工单-原单字段和筛选"),
    ("v5/pc-cf-states.html", "", "pages/PC-自定义字段-各种状态", 1440, 1340),
    ("v5/pc-kinds-filter.html", "", "pages/PC-工单-筛选里选种类"),
    ("v5/pc-kinds-edit.html", "", "pages/PC-工单-改一种事项"),
    ("v5/pc-kinds-states.html", "", "pages/PC-事项的种类-各种状态", 1440, 1700),
    ("v5/pc-fields-kind.html", "", "pages/PC-工单-一种事项的字段"),
    ("v5/pc-fields-ticket.html", "", "pages/PC-工单-填字段和按字段筛"),
    ("v5/pc-fields-page.html", "", "pages/PC-编辑页面-选哪一种"),
    ("v5/pc-fields-states.html", "", "pages/PC-事项的字段-各种状态", 1440, 1900),
    ("v5/m-cf.html", "", "pages/移动端-工单自定义字段", 1880, 1000),
    ("v5/m-kinds.html", "", "pages/移动端-事项的种类", 1880, 1900),
    ("v5/m-fields.html", "", "pages/移动端-事项的字段", 1880, 1900),
    ("v5/pc-recalled.html", "", "pages/PC-工单-原单已撤回"),
    ("v5/pc-myacct-pwd.html", "", "pages/PC-设置-我的账号-改密码"),
    ("v5/pc-oplog-people.html", "", "pages/PC-设置-操作记录-只看人做的"),
    ("v5/pc-oplog-how.html", "", "pages/PC-设置-操作记录-怎么来的"),
    ("v5/pc-oplog-system.html", "", "pages/PC-设置-操作记录-显示系统记录"),
    ("v5/pc-runners-drain.html", "", "pages/PC-设置-执行器-排空"),
    ("v5/pc-runners-addr.html", "", "pages/PC-设置-执行器-连的地址"),
    ("v5/pc-runner-join.html", "", "pages/PC-执行器-接入命令"),
    ("v5/pc-runner-join-states.html", "", "pages/PC-执行器-接入-各种状态"),
    ("v5/pc-runners-ops.html", "", "pages/PC-设置-执行器-运行状况"),
    ("v5/pc-selfhost-acct.html", "", "pages/PC-私有部署-账号状态"),
    ("v5/pc-token-cost.html", "", "pages/PC-Token费用"),
    ("v5/pc-import-yaml.html", "", "pages/PC-插件市场-导入YAML"),
    ("v5/pc-import-yaml-err.html", "", "pages/PC-插件市场-导入YAML-写错"),
    ("v5/pc-connect-mcp.html", "", "pages/PC-插件市场-接入MCP"),
    ("v5/pc-connect-mcp-ui.html", "", "pages/PC-插件市场-接入MCP-带界面", 1440, 1140),
    ("v5/pc-market-sources.html", "", "pages/PC-插件市场-按来源"),
    ("v5/pc-market-paging.html", "", "pages/PC-插件市场-分页加载"),
    ("v5/pc-market-publish.html", "", "pages/PC-插件市场-发布可见范围"),
    ("v5/pc-market-install.html", "", "pages/PC-插件市场-安装填配置"),
    ("v5/pc-market-install-executor.html", "", "pages/PC-插件市场-安装-我的执行器"),
    ("v5/pc-market-executor-state.html", "", "pages/PC-插件市场-执行器上的服务状态"),
    ("v5/pc-manifest-draft.html", "", "pages/PC-插件市场-接入MCP-草稿清单"),
    ("v5/pc-manifest-secrets.html", "", "pages/PC-插件市场-安装同意密钥"),
    ("v5/pc-manifest-review.html", "", "pages/PC-插件市场-新版本复核"),
    ("v5/pc-plugin-waits.html", "", "pages/PC-插件慢了断了-各种状态", 1440, 1240),
    ("v5/m-plugin-waits.html", "", "pages/移动端-插件慢了断了", 1440, 1000),
    ("v5/pc-plugin-together.html", "", "pages/PC-插件之间配合-各种状态", 1440, 1920),
    ("v5/m-plugin-together.html", "", "pages/移动端-插件之间配合", 1880, 1000),
    ("v5/pc-manifest-others.html", "", "pages/PC-插件市场-接入MCP-别的团队怎么用", 1440, 1300),
    ("v5/pc-manifest-env.html", "", "pages/PC-插件市场-新版本要填启动变量"),
    ("v5/pc-market-limits.html", "", "pages/PC-插件市场-调用上限"),
    ("v5/pc-plugin-settings.html", "", "pages/PC-插件设置抽屉"),
    ("v5/pc-plugin-tabs-more.html", "", "pages/PC-工单-插件标签更多"),
    ("v5/onboard-pc-0-ai.html", "", "pages/PC-步骤器-0-连接AI"),
    ("v5/onboard-pc-1-ai.html", "", "pages/PC-步骤器-1-向导AI帮手"),
    ("v5/onboard-pc-1-ticket.html", "", "pages/PC-步骤器-1-工单鉴权与触发条件"),
    ("v5/onboard-pc-1-new.html", "", "pages/PC-步骤器-1-新建连接器鉴权"),
    ("v5/onboard-pc-1.html", "", "pages/PC-步骤器-1-连接器与鉴权"),
    ("v5/onboard-pc-1-plugins.html", "", "pages/PC-步骤器-1-插件推荐"),
    ("v5/onboard-pc-1-local.html", "", "pages/PC-步骤器-1-本机代码目录-未选"),
    ("v5/onboard-pc-1-local-dirs.html", "", "pages/PC-步骤器-1-本机代码目录-增减目录"),
    ("v5/onboard-pc-2-tune.html", "", "pages/PC-步骤器-2-微调配置"),
    ("v5/onboard-pc-2-pick.html", "", "pages/PC-步骤器-2-挑选仓库"),
    ("v5/onboard-pc-2.html", "", "pages/PC-步骤器-2-授权项目与代码"),
    ("v5/onboard-pc-2-removed.html", "", "pages/PC-步骤器-2-移出仓库后可撤销"),
    ("v5/onboard-pc-2-in-use.html", "", "pages/PC-步骤器-2-仓库还在用不能移出"),
    ("v5/onboard-pc-3-acct.html", "", "pages/PC-步骤器-3-添加账号"),
    ("v5/onboard-pc-4-log.html", "", "pages/PC-步骤器-4-体检完整日志"),
    ("v5/onboard-pc-4.html", "", "pages/PC-步骤器-4-体检并开工"),
    ("v5/register-pc.html", "", "pages/PC-注册"),
    ("v5/login-pc.html", "", "pages/PC-登录"),
    ("v5/login-invite-only-pc.html", "", "pages/PC-登录-仅邀请注册"),
    ("v5/pc-empty.html", "", "pages/PC-空状态"),
    ("v5/pc-empty2.html", "", "pages/PC-空状态-2"),
    ("v5/pc-acctneed.html", "", "pages/PC-第一次发布-配账号"),
    ("v5/pc-rollback.html", "", "pages/PC-紧急回滚"),
    ("v5/pc-rollback-offline.html", "", "pages/PC-紧急回滚-执行器不在线"),
    ("v5/pc-components.html", "", "pages/PC-组件库规范"),
    ("v5/pc-components-2.html", "", "pages/PC-组件库规范-2"),
    ("v5/pc-member-handoff.html", "", "pages/PC-组织-停用交接"),
    ("v5/pc-member-edit.html", "", "pages/PC-组织-添加编辑成员"),
    ("v5/pc-org-defaults.html", "", "pages/PC-组织-部门默认设置"),
    ("v5/pc-settings.html", "", "pages/PC-设置"),
    ("v5/pc-retention.html", "", "pages/PC-设置-项目-截图和录像保留"),
    ("v5/pc-retention-on.html", "", "pages/PC-设置-项目-截图和录像保留-已开启"),
    ("v5/pc-relconfig.html", "", "pages/PC-设置-项目-发布配置"),
    ("v5/pc-relconfig-locked.html", "", "pages/PC-设置-项目-发布配置-企业锁定"),
    ("v5/pc-relconfig-cmd.html", "", "pages/PC-设置-项目-发布配置-命令发布"),
    ("v5/pc-settings-merge-only.html", "", "pages/PC-设置-项目-只合回主分支", 1440, 1010),
    ("v5/pc-relconfig-merge-only.html", "", "pages/PC-设置-项目-发布配置-只合回主分支"),
    ("v5/pc-relconfig-no-release.html", "", "pages/PC-设置-项目-发布配置-不发布只合代码"),
    ("v5/pc-codesrc-git.html", "", "pages/PC-设置-项目-代码来源-通用Git"),
    ("v5/pc-codesrc-svc.html", "", "pages/PC-设置-项目-代码来源-接入服务"),
    ("v5/pc-codesrc-in-use.html", "", "pages/PC-设置-项目-代码来源-仓库还在用不能移出"),
    ("v5/pc-settings-repo-removed.html", "", "pages/PC-设置-项目-移出仓库后可撤销"),
    ("v5/pc-aiset.html", "", "pages/PC-设置-全局AI"),
    ("v5/pc-aiset-routes.html", "", "pages/PC-设置-全局AI-按单选模型"),
    ("v5/pc-aiset-route-new.html", "", "pages/PC-设置-全局AI-加一条按单选模型"),
    ("v5/pc-aiset-guard.html", "", "pages/PC-设置-全局AI-AI同事能做什么", 1440, 1060),
    ("v5/pc-aiset-only-look.html", "", "pages/PC-设置-全局AI-AI只能看不能改", 1440, 1060),
    ("v5/pc-aiset-usage.html", "", "pages/PC-设置-全局AI-用量和上限"),
    ("v5/pc-aiset-usage-log.html", "", "pages/PC-设置-全局AI-AI用量"),
    ("v5/pc-aiset-models.html", "", "pages/PC-设置-全局AI-快的模型和备用模型"),
    ("v5/pc-aiset-models-down.html", "", "pages/PC-设置-全局AI-正在用备用模型"),
    ("v5/pc-aiset-backup-dlg.html", "", "pages/PC-设置-全局AI-填备用模型"),
    ("v5/pc-aiset-usage-dlg.html", "", "pages/PC-设置-全局AI-改用量和上限"),
    ("v5/pc-aiset-blocked.html", "", "pages/PC-设置-全局AI-被拦记录"),
    ("v5/pc-aiset-egress.html", "", "pages/PC-设置-全局AI-AI同事出网"),
    ("v5/pc-aiset-egress-rule.html", "", "pages/PC-设置-全局AI-加一条出网规则"),
    ("v5/pc-aiset-egress-log.html", "", "pages/PC-设置-全局AI-出网记录"),
    ("v5/pc-aiset-roles.html", "", "pages/PC-设置-全局AI-给AI的说明"),
    ("v5/pc-aiset-role.html", "", "pages/PC-设置-全局AI-给AI的说明-AI同事"),
    ("v5/pc-aiset-actions.html", "", "pages/PC-设置-全局AI-能做的操作"),
    ("v5/pc-aiset-role-edit.html", "", "pages/PC-设置-全局AI-给AI的说明-改做法"),
    ("v5/pc-aiset-role-fixed.html", "", "pages/PC-设置-全局AI-给AI的说明-自动审查"),
    ("v5/pc-members.html", "", "pages/PC-设置-成员与身份"),
    ("v5/pc-myacct.html", "", "pages/PC-设置-我的账号"),
    ("v5/pc-myacct-codehost.html", "", "pages/PC-设置-我的账号-往代码仓库网站写"),
    ("v5/pc-myacct-keys.html", "", "pages/PC-设置-我的账号-登录钥匙"),
    ("v5/pc-myacct-key-me.html", "", "pages/PC-设置-我的账号-新建登录钥匙-我自己用"),
    ("v5/pc-myacct-key-my-ai.html", "", "pages/PC-设置-我的账号-新建登录钥匙-给我的AI用"),
    ("v5/pc-myacct-key-others.html", "", "pages/PC-设置-我的账号-新建登录钥匙-给别人用"),
    ("v5/pc-myacct-key-once.html", "", "pages/PC-设置-我的账号-登录钥匙-只显示一次"),
    ("v5/pc-runners.html", "", "pages/PC-设置-执行器"),
    ("v5/pc-operation-log.html", "", "pages/PC-设置-操作记录与数据回滚"),
    ("v5/pc-source.html", "", "pages/PC-设置-来源采集"),
    ("v5/pc-roles.html", "", "pages/PC-设置-角色与权限"),
    ("v5/pc-connectors.html", "", "pages/PC-设置-连接器"),
    ("v5/pc-notify.html", "", "pages/PC-设置-通知"),
    ("v5/pc-project-workflow.html", "", "pages/PC-设置-项目-流程模板"),
    ("v5/pc-project-workflow-fixed.html", "", "pages/PC-设置-项目-流程模板-AI修复系统固定做的"),
    ("v5/pc-project-workflow-acceptance.html", "", "pages/PC-设置-项目-流程模板-写验收测试"),
    ("v5/pc-workflow-retest-states.html", "", "pages/PC-设置-项目-流程模板-复测由谁来做", 1440, 800),
    ("v5/pc-evidence.html", "", "pages/PC-证据"),
    ("v5/pc-evidence-zoom.html", "", "pages/PC-证据大图对照"),
    ("v5/pc-edge.html", "", "pages/PC-边界状态"),
    ("v5/runner-server-pc.html", "", "pages/PC-连接团队服务器"),
    ("v5/runner-select-pc.html", "", "pages/PC-选择执行环境"),
    ("v5/join-invite-pc.html", "", "pages/PC-邀请加入"),
    ("v5/invite-register-pc.html", "", "pages/PC-邀请注册"),
    ("v5/pc-invite-expired.html", "", "pages/PC-邀请失效与切号"),
    ("v5/reset-pwd-pc.html", "", "pages/PC-重置密码"),
    ("v5/pc-ws-switch.html", "", "pages/PC-头像菜单-切换空间与升级团队"),
    ("v5/onboard-pc.html", "", "pages/PC-首次使用步骤器"),
    ("v5/onboard-pc-prod.html", "", "pages/PC-首次使用步骤器-正式环境"),
    ("v5/m-ai-topics.html", "", "pages/移动端-AI同事-话题与任务", 1440, 1000),
    ("v5/m-ai-cards.html", "", "pages/移动端-AI同事-确认卡", 1440, 1000),
    ("v5/m-ai-usage.html", "", "pages/移动端-AI同事-排队和用量用完", 1440, 1000),
    ("v5/m-ai-trouble.html", "", "pages/移动端-AI同事-模型慢了和四种结果", 1440, 1000),
    ("v5/m-ai-clash.html", "", "pages/移动端-AI同事-两边同时改", 1440, 1000),
    ("v5/m-ai-limits.html", "", "pages/移动端-AI同事-发测试确认和停下来", 1440, 1000),
    ("v5/m-ai-forms.html", "", "pages/移动端-AI同事-差一步你来填", 1440, 1000),
    ("v5/m-ai-undo.html", "", "pages/移动端-AI同事-撤回和一起撤回", 1440, 1000),
    ("v5/m-ai-routine.html", "", "pages/移动端-AI同事-定时", 1440, 1000),
    ("v5/m-ai-uis.html", "", "pages/移动端-AI同事-结果卡零件", 1440, 1000),
    ("v5/m-ai-memory.html", "", "pages/移动端-AI同事-AI记住的", 1440, 1000),
    ("v5/m-ai-feed.html", "", "pages/移动端-AI同事-动态", 1440, 1000),
    ("v5/m-ly-blocks.html", "", "pages/移动端-可搭界面-区块", 1440, 1000),
    ("v5/m-ly-draft.html", "", "pages/移动端-可搭界面-AI起草与历史版本", 1440, 1000),
    ("v5/m-ly-states.html", "", "pages/移动端-可搭界面-卡片的几种样子", 1440, 1000),
    ("v5/m-ai-computer.html", "", "pages/移动端-AI同事-电脑与看画面", 1440, 1000),
    ("v5/m-ai-task.html", "", "pages/移动端-AI同事-任务页", 1880, 1000),
    ("v5/m-ai-result.html", "", "pages/移动端-AI同事-结果卡", 1880, 1000),
    ("v5/m-skills.html", "", "pages/移动端-Skills与设置", 1440, 1000),
    ("v5/m-code.html", "", "pages/移动端-代码与审核", 1440, 1000),
    ("v5/m-code-ask.html", "", "pages/移动端-代码改动-选中几行问AI", 1440, 1000),
    ("v5/m-code-ask2.html", "", "pages/移动端-代码改动-问AI的其他状态", 1440, 1000),
    ("v5/m-clipboard-invite.html", "", "pages/移动端-剪贴板识别邀请", 1440, 1000),
    ("v5/m-language.html", "", "pages/移动端-界面语言", 1880, 1000),
    ("v5/m-set-sources.html", "", "pages/移动端-设置-来源采集和连接器", 1430, 1000),
    ("v5/m-set-projects-ai.html", "", "pages/移动端-设置-项目和全局AI", 1430, 1000),
    ("v5/m-set-ai-roles.html", "", "pages/移动端-设置-给AI的说明", 1430, 1000),
    ("v5/m-set-ai-actions.html", "", "pages/移动端-设置-能做的操作", 1430, 1000),
    ("v5/m-skill-import.html", "", "pages/移动端-Skills-导入", 2320, 1000),
    ("v5/m-teach.html", "", "pages/移动端-AI同事-教它一次", 2756, 1000),
    ("v5/m-result-once.html", "", "pages/移动端-工单-一次看完结果", 1440, 1000),
    ("v5/m-same-problem.html", "", "pages/移动端-工单-同一个问题只修一遍", 2756, 1000),
    ("v5/m-server-logs.html", "", "pages/移动端-工单-查了服务器日志", 1880, 1000),
    ("v5/m-one-line.html", "", "pages/移动端-新建工单-说一句", 2756, 1000),
    ("v5/m-release.html", "", "pages/移动端-发布", 1440, 1000),
    ("v5/m-approval.html", "", "pages/移动端-发布-负责人审批", 1440, 1000),
    ("v5/m-rollback.html", "", "pages/移动端-大包与紧急回滚", 1440, 1000),
    ("v5/m-preview.html", "", "pages/移动端-完整文件与证据预览", 1440, 1000),
    ("v5/m-rules.html", "", "pages/移动端-审核与排队", 1440, 1000),
    ("v5/m-market.html", "", "pages/移动端-插件市场与执行器", 1440, 1000),
    ("v5/m-offline.html", "", "pages/移动端-离线", 1440, 1000),
    ("v5/m-offline-new.html", "", "pages/移动端-离线-新建工单", 1890, 1000),
    ("v5/m-plugin.html", "", "pages/移动端-插件自带界面", 1440, 1000),
    ("v5/m-plugin-dist.html", "", "pages/移动端-插件市场-按来源", 1440, 1000),
    ("v5/m-market-paging.html", "", "pages/移动端-插件市场-分页加载", 1440, 1000),
    ("v5/m-plugin-dist2.html", "", "pages/移动端-插件推荐发布与安装策略", 1440, 1000),
    ("v5/m-egress.html", "", "pages/移动端-AI同事出网", 1440, 1000),
    ("v5/m-plugin-dist3.html", "", "pages/移动端-插件状态与部署说明", 1440, 1000),
    ("v5/m-plugin-dist4.html", "", "pages/移动端-插件跑在执行器上", 1440, 1000),
    ("v5/login-m.html", "", "pages/移动端-登录", 1880, 1000),
    ("v5/login-invite-only-m.html", "", "pages/移动端-登录-仅邀请注册", 520, 1000),
    ("v5/sso-pc.html", "", "pages/PC-登录-单点登录", 1920, 900),
    ("v5/sso-error-pc.html", "", "pages/PC-登录-单点登录-异常"),
    ("v5/cli-login-pc.html", "", "pages/PC-命令行登录"),
    ("v5/cli-login-ends-pc.html", "", "pages/PC-命令行登录-结果"),
    ("v5/sso-m.html", "", "pages/移动端-单点登录", 1880, 1000),
    ("v5/e2e-setup-pc.html", "", "pages/PC-数据加密-打开", 1920, 900),
    ("v5/e2e-recover-pc.html", "", "pages/PC-数据加密-找回"),
    ("v5/e2e-verify-pc.html", "", "pages/PC-数据加密-核对执行器"),
    ("v5/e2e-secrets-pc.html", "", "pages/PC-数据加密-填账号和令牌"),
    ("v5/e2e-m.html", "", "pages/移动端-数据加密", 1880, 1000),
    ("v5/m-empty.html", "", "pages/移动端-空状态", 1440, 1000),
    ("v5/m-joined.html", "", "pages/移动端-加入提示与账号补充", 1440, 1000),
    ("v5/m-empty2.html", "", "pages/移动端-空状态-2", 1440, 1000),
    ("v5/m-components.html", "", "pages/移动端-组件库规范", 1440, 1000),
    ("v5/m-org-members.html", "", "pages/移动端-组织与成员", 1440, 1000),
    ("v5/m-evidence.html", "", "pages/移动端-证据报错发布", 1440, 1000),
    ("v5/m-runtime-extra.html", "", "pages/移动端-运行态与异常补齐", 1440, 1000),
    ("v5/m-notify.html", "", "pages/移动端-通知", 1440, 1000),
    ("v5/m-notices.html", "", "pages/移动端-通知列表", 1880, 1000),
    ("v5/m-auth-extra.html", "", "pages/移动端-重设密码与邀请", 1440, 1000),
    ("v5/onboard-m.html", "", "pages/移动端-首次使用步骤器", 1880, 1000),
    ("v5/onboard-m-repos.html", "", "pages/移动端-步骤器-2-授权项目与代码", 2320, 1000),
    ("v5/onboard-m-envs.html", "", "pages/移动端-步骤器-3-环境与账号补充", 2320, 1000),
    ("v5/flow.html", "", "flow/链路总图", 2400, 1300),
    ("v5/phase2-spec.html", "", "phase2/二期-1-需求变更集与活原型"),
    ("v5/phase2-drawer.html", "", "phase2/二期-2-无损抽屉下钻审切片"),
    ("v5/phase2-ticket.html", "", "phase2/二期-3-工单实战三栏与契约护栏"),
    ("v5/phase2-qa.html", "", "phase2/二期-4-QA联调验收与AI归因"),
    ("v5/splash-pc.html", "", "splash/PC-闪屏"),
    ("v5/splash-m.html", "", "splash/移动端-闪屏", 1440, 1000),
    ("v5/desktop-error-net.html", "", "splash/PC-桌面端出错-连不上服务器"),
    ("v5/desktop-error-server.html", "", "splash/PC-桌面端出错-服务器出错"),
    ("v5/desktop-error-page.html", "", "splash/PC-桌面端出错-页面没能打开"),
    ("v5/logo.html", "", "logo/Logo-展示"),
]


def run(cmd, **kw):
    return subprocess.run(cmd, cwd=ROOT, **kw)


def png_size(p):
    w, h = struct.unpack(">II", p.read_bytes()[16:24])
    return w // 2, h // 2


def targets():
    for row in RENDERS:
        src, qs, out = row[:3]
        w, h = (row[3], row[4]) if len(row) == 5 else (1440, 900)
        yield src, qs, out, w, h


def check():
    problems = 0
    listed = set()
    for src, qs, out, w, h in targets():
        listed.add(out)
        if not (SRC / src).exists():
            print(f"缺源文件   {src}  →  {out}"); problems += 1
        light = IMG / f"{out}-亮色.png"
        if not light.exists():
            print(f"登记了没图 {out}"); problems += 1
        elif png_size(light) != (w, h):
            print(f"尺寸不符   {out}：图是 {png_size(light)}，登记 {(w, h)}"); problems += 1
    for p in sorted(IMG.rglob("*-亮色.png")):
        rel = str(p.relative_to(IMG))[: -len("-亮色.png")]
        if rel not in listed:
            print(f"有图没登记 {rel}"); problems += 1
    for py, *_ in GENERATORS:
        if not (ROOT / "scripts" / py).exists():
            print(f"缺生成脚本 scripts/{py}"); problems += 1
    registered = {g[0] for g in GENERATORS}
    for p in sorted((ROOT / "scripts").glob("gen-*.py")):
        if p.name not in registered:
            print(f"生成脚本没登记 scripts/{p.name}"); problems += 1
    print(f"对照表 {len(RENDERS)} 行，问题 {problems} 个")
    return problems


def generate():
    for py, *args in GENERATORS:
        r = run([sys.executable, f"scripts/{py}", *args], capture_output=True, text=True)
        if r.returncode != 0:
            sys.exit(f"生成失败：scripts/{py}\n{r.stderr}")
    print(f"已生成 HTML（{len(GENERATORS)} 个脚本）")


def changed_paths():
    out = run(["git", "status", "--porcelain", "--untracked-files=all"], capture_output=True, text=True).stdout
    paths = []
    for line in out.splitlines():
        p = line[3:].strip().strip('"')
        if " -> " in p:
            p = p.split(" -> ", 1)[1]
        paths.append(p)
    return paths


def pick(args):
    rows = list(targets())
    if args.only:
        rows = [r for r in rows if any(k in r[0] or k in r[2] for k in args.only)]
    if args.changed:
        paths = changed_paths()
        if any(p.startswith(SHARED) for p in paths):
            print("公共样式有改动，全部重出")
        else:
            srcs = {p[len("reference/src/"):] for p in paths if p.startswith("reference/src/")}
            rows = [r for r in rows if r[0] in srcs]
    return rows


def render(rows):
    t0 = time.time()
    for i, (src, qs, out, w, h) in enumerate(rows, 1):
        r = run(["bash", "scripts/render.sh", f"reference/src/{src}", qs, f"reference/images/{out}", str(w), str(h)],
                capture_output=True, text=True)
        status = "ok" if r.returncode == 0 else f"失败\n{r.stderr}"
        print(f"[{i}/{len(rows)}] {out} {status}")
        if r.returncode != 0:
            sys.exit(1)
    print(f"已出图 {len(rows)} 组（{time.time() - t0:.0f}s）")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--changed", action="store_true", help="只重出 HTML 有改动的页面")
    ap.add_argument("--only", nargs="+", metavar="关键字", help="只出 HTML 名或图名包含关键字的页面")
    ap.add_argument("--no-render", action="store_true", help="不出图")
    ap.add_argument("--check", action="store_true", help="只核对对照表")
    args = ap.parse_args()
    sys.stdout.reconfigure(line_buffering=True)  # 与子进程输出保持先后顺序

    if args.check:
        sys.exit(1 if check() else 0)
    generate()
    if not args.no_render:
        rows = pick(args)
        if rows:
            render(rows)
        else:
            print("没有需要重出的页面")
    run([sys.executable, "scripts/build-index.py"], check=True)


if __name__ == "__main__":
    main()
