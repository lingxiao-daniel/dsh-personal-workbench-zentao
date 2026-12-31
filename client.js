/**
 * 禅道面板 Client 半边。
 *
 * 注册两块 UI：左侧栏的「禅道」入口图标，以及该入口选中后在主区域渲染的面板页面。
 * 数据全部走同源只读接口 `/zentao-panel/api/*`，由 Host 半边带凭据访问禅道。
 */
window.__ModuleLoader__.load({
  // ⚠️ 必须与 package.json 的 `name` 完全一致：不一致时宿主按包名找不到这个
  // 模块，Client 半边**静默不加载**（不报错、只是面板不出来）。
  id: '@lingxiao-daniel/dsh-personal-workbench',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } = React

    /** 本插件的 locale 命名空间。 */
    const NS = 'zentao-panel'
    /** 面板在左侧栏里的行 ID，同时也是主区域 key。 */
    const PANEL_ID = 'personal-workbench'
    /** 左侧栏行顺序：插件 0 / **本面板 5** / 定时 10 / 看板 20 / 技能中心 30。 */
    const PANEL_ORDER = 5

    /** 中文字典。 */
    const zh = {
      'entry.label': '个人工作台',
      'panel.title': '个人工作台',
      'panel.refresh': '刷新',
      'panel.close': '关闭',
      'common.loading': '加载中…',
      'settings.open': '设置',
      'settings.title': '禅道登录',
      'settings.hint': '账号密码只保存在本机 profile 数据目录，不会写进插件配置文件。',
      'settings.baseUrl': '禅道地址',
      'settings.account': '账号',
      'settings.password': '密码',
      'settings.passwordPlaceholder': '每次保存都要重新输入密码',
      'settings.baseUrlHint': '只填主机地址也可以，保存时会自动探测到 /biz/api.php/v2。',
      'settings.save': '保存并登录',
      'settings.saving': '登录中…',
      'settings.logout': '退出登录',
      'settings.saved': '当前登录：{user}',
      // 写保护：默认禁止 Agent 工具改动禅道上的需求/缺陷（团队共享数据，误改不可撤销）。
      'write.title': '写保护',
      'write.hint': '默认禁止 Agent（模型）改动禅道上的需求与缺陷——严禁擅自修改团队共享数据。面板上人工点击的操作不受影响。',
      'write.allowBug': '允许 Agent 写缺陷',
      'write.allowStory': '允许 Agent 写需求',
      'write.loading': '读取中…',
      'write.save': '保存写保护设置',
      'write.saved': '已保存',
      'write.failed': '保存失败',
      'act.resolve': '解决',
      'act.close': '关闭',
      'act.assign': '指派',
      'act.assignUnchanged': '处理人没有变化，禅道不会为同值指派生成历史记录。',
      'act.activate': '激活',
      'act.edit': '编辑',
      'act.start': '开始',
      'act.finish': '完成',
      'act.change': '变更',
      'act.create': '新建',
      'act.submit': '确认',
      'act.cancel': '取消',
      'act.saving': '提交中…',
      'act.required': '请填写：{field}',
      'session.toSession': '转为会话',
      'session.title': '转为会话',
      'session.hint': '创建后跳到新会话，这段上下文只放进输入框，确认后自己按回车发送。',
      'session.workspace': '选择工作区',
      'session.prompt': '初始提示词（可修改）',
      'session.create': '创建会话',
      'session.creating': '创建中…',
      'session.newWorkspace': '新建工作区',
      'session.pickDir': '选择目录…',
      'session.dirBrowserTitle': '选择工作区目录',
      'session.dirCreateFolder': '新建文件夹',
      'session.dirFolderName': '文件夹名…',
      'session.dirUseThis': '用此目录',
      'session.dirUp': '上一级',
      'session.dirLoading': '读取目录…',
      'session.dirEmpty': '此目录没有子目录（可直接用当前目录）',
      'session.dirCreateFailed': '新建文件夹失败',
      'session.dirNoService': '这个环境不支持浏览目录',
      'session.dirDrives': '磁盘',
      'session.dirDrivesUnavailable': '磁盘列表不可用（可手动输入完整路径）',
      'session.dirJump': '跳转',
      'session.dirPathPlaceholder': '完整路径，如 D:\\work\\repo',
      'session.dirTruncated': '此目录子文件夹过多，仅显示前 1000 个',
      'session.dirBadPath': '路径无效，请填写完整路径（如 D:\\work）',
      'session.exportingAssets': '正在把缺陷图片导出到工作区…',
      'session.exportFailed': '图片导出失败（会话照常创建，图片没带过去）',
      'session.exportedImages': '相关截图已导出到所选工作区，路径见提示词末尾。',
      'session.exportedFallback': '所选工作区不可写，图片导到了插件数据目录（路径见提示词末尾）。',
      'session.promptImages': '相关截图',
      'session.promptAttachments': '附件清单',
      'session.promptMissing': '（以下文件未能导出）',
      'session.missing': '目录不存在',
      'session.empty': '还没有工作区',
      'session.search': '搜索工作区',
      'session.emptyPrompt': '提示词不能为空',
      'session.copied': '当前环境无法新建会话，已把上下文复制到剪贴板。',
      'session.noPicker': '这个环境不支持选择目录',
      'session.createFailed': '创建工作区失败',
      'session.noService': '宿主没有提供新建会话的服务',
      // 会话状态联动（P1-3）。文案对齐 DSH 自己的会话状态语义。
      'live.ask': '等你决策',
      'live.ask.approval': '等你审批',
      'live.ask.planReview': '等你确认方案',
      'live.ask.question': '等你回答',
      'live.running': '处理中',
      'live.done': '已结束 · 待你核对',
      'live.ended': '已结束',
      'live.archived': '会话已归档',
      'live.unlink': '解除会话跟踪',
      'live.unlinkFailed': '解除失败',
      'live.linked': '已关联会话 {id}',
      // 浮层窗口（P1-2）：把工作台浮在对话之上，两者同时可用。
      'float.close': '关闭',
      'float.resize': '拖动调整大小',
      'float.hint': '右键侧栏图标可在浮层里打开，对话不再被顶掉',
      'float.toFloat': '浮层打开',
      'float.toMain': '放回主区域',
      'field.title': '标题',
      'field.name': '名称',
      'field.comment': '备注',
      'field.steps': '重现步骤',
      // 新建缺陷表单：标题在禅道叫「Bug 标题」，与需求的「标题」区分开。
      'field.bugTitle': 'Bug 标题',
      'field.estimateHours': '预计工时',
      'field.consumedHours': '实际工时',
      'field.closedReason': '关闭原因',
      'field.reviewer': '评审人',
      'field.resolvedBuild': '解决版本',
      'field.currentConsumed': '本次消耗',
      'field.openedBuild': '影响版本',
      'field.deadlineShort': '截止日期',
      'bugtype.codeerror': '代码错误',
      'bugtype.config': '配置相关',
      'bugtype.install': '安装部署',
      'bugtype.security': '安全相关',
      'bugtype.performance': '性能问题',
      'bugtype.standard': '标准规范',
      'bugtype.automation': '测试脚本',
      'bugtype.designdefect': '设计缺陷',
      'bugtype.others': '其他',
      'resolution.fixed': '已修复',
      'resolution.notrepro': '无法重现',
      'resolution.bydesign': '设计如此',
      'resolution.duplicate': '重复缺陷',
      'resolution.external': '外部原因',
      'resolution.postponed': '延期处理',
      'resolution.willnotfix': '不予解决',
      'resolution.tostory': '转为需求',
      'closedReason.done': '已完成',
      'closedReason.subdivided': '已拆分',
      'closedReason.duplicate': '重复',
      'closedReason.postponed': '延期',
      'closedReason.willnotdo': '不做',
      'closedReason.cancel': '已取消',
      'closedReason.bydesign': '设计如此',
      'panel.loading': '加载中…',
      'panel.empty': '暂无数据',
      'panel.error': '加载失败',
      'panel.retry': '重试',
      'panel.summary': '{user} · {p} 个产品 · {e} 个迭代',
      'field.unassigned': '未指派',
      'filter.all': '全部',
      'filter.any': '不限',
      'filter.sort': '排序',
      'filter.keyword': '搜索编号 / 标题 / 处理人',
      'filter.overdue': '只看逾期',
      'filter.includeDone': '显示已完成',
      'filter.clear': '清除筛选',
      'filter.none': '未指派',
      'sort.id': '编号 ↓',
      'sort.pri': '优先级',
      'sort.severity': '严重度',
      'sort.deadline': '截止日',
      'sort.progress': '进度',
      'sort.estimate': '预估工时',
      // 严重程度：禅道实际取值是 2-5（不是 1-4），照抄它自己的 severityPicker.items。
      'severity.2': '严重',
      'severity.3': '较大',
      'severity.4': '一般',
      'severity.5': '较小',
      // 优先级：禅道就是 P0/P1/P2（取值 1-3），不要译成形容词。
      'pri.1': 'P0',
      'pri.2': 'P1',
      'pri.3': 'P2',
      'tab.bugs': '禅道缺陷',
      'tab.mine': '禅道待办',
      'tab.tasks': '禅道任务',
      'tab.stories': '禅道需求',
      'type.bug': '缺陷',
      'type.task': '任务',
      'tab.overview': '总览',
      'tab.offline': '线下',
      'risk.high': '高',
      'risk.medium': '中',
      'risk.low': '低',
      'risk.overdue': '逾期',
      'risk.dueSoon': '临近到期',
      'risk.aging': '久未解决',
      'risk.stalled': '停滞',
      'risk.progressLag': '进度滞后',
      'risk.blocked': '阻塞',
      'risk.onlyHigh': '只看高风险',
      'risk.settings': '风险设置',
      'risk.restoreDefaults': '恢复默认',
      'risk.save': '保存',
      'risk.dueSoonDays': '临近到期天数',
      'risk.stalledDays': '停滞天数',
      'risk.dailyHours': '每日工时（小时）',
      'risk.progressLagRatio': '进度滞后比例',
      'risk.paceMinDays': '节奏观察窗（天）',
      'risk.longRunningDays': '周期过长阈值（天）',
      'risk.agingDays': '久未解决阈值（天，仅缺陷）',
      'risk.agingMax': '久未解决封顶分',
      'risk.overdueStepDays': '逾期梯度步长（天）',
      'risk.overdueStepScore': '逾期每档加分',
      'risk.weights': '规则权重',
      'risk.thresholds': '等级阈值',
      'risk.threshold.high': '高风险阈值',
      'risk.threshold.medium': '中风险阈值',
      'risk.params': '参数',
      'risk.rule.overdue': '已逾期',
      'risk.rule.dueSoon': '临近到期',
      'risk.rule.stalled': '停滞',
      'risk.rule.progressLag': '进度滞后',
      'risk.rule.aging': '久未解决',
      'risk.rule.paceLag': '节奏滞后',
      'risk.rule.longRunning': '周期过长',
      'risk.rule.blocked': '阻塞',
      'offline.new': '新建任务',
      'offline.edit': '编辑',
      'offline.delete': '删除',
      'offline.deleteConfirm': '删除后不可恢复，确认删除「{title}」？',
      'offline.title': '标题',
      'offline.description': '描述',
      'offline.status': '状态',
      'offline.status.todo': '待办',
      'offline.status.doing': '进行中',
      'offline.status.blocked': '阻塞',
      'offline.status.done': '已完成',
      'offline.priority': '优先级',
      'offline.priority.P0': 'P0 紧急',
      'offline.priority.P1': 'P1 高',
      'offline.priority.P2': 'P2 中',
      'offline.priority.P3': 'P3 低',
      'offline.owner': '处理人',
      'offline.due': '截止日期',
      'offline.startedAt': '实际开始',
      'offline.estimateHours': '预计工时',
      'offline.consumedHours': '已耗工时',
      'offline.tags': '标签（逗号分隔）',
      'offline.links': '关联禅道',
      'offline.linkKind': '类型',
      'offline.linkId': 'ID',
      'offline.linkAdd': '+ 添加关联',
      'offline.progress': '进度',
      'offline.history': '变更历史',
      'offline.history.empty': '暂无变更',
      'offline.empty': '暂无线下任务',
      'offline.empty.hint': '点右上角「新建任务」创建第一条',
      'offline.overview.empty': '暂无工作项',
      'offline.unavailable': '禅道未连接，仅显示线下任务',
      'offline.openZentao': '打开禅道',
      'offline.save': '保存',
      'offline.cancel': '取消',
      'offline.detail': '任务详情',
      'offline.statusChange': '改状态',
      'offline.riskReasons': '风险原因',
      'offline.updatedAt': '最近更新',
      'filter.source': '来源',
      'filter.source.all': '全部',
      'filter.source.zentao': '禅道',
      'filter.source.offline': '线下',
      'chart.show': '图示',
      'chart.hide': '收起图示',
      'chart.gantt': '甘特图（按截止日）',
      'chart.heatmap': '到期热力图（4 周）',
      'chart.empty': '暂无带截止日的未完成工作项',
      'chart.less': '少',
      'chart.more': '多',
      'chart.status': '状态分布',
      'chart.filterDay': '点击只看当天到期',
      'chart.dueCount': '个到期',
      'chart.selected': '已选中',
      'chart.dayFilter': '只看 {date} 到期',
      'chart.overdueHidden': '逾期 {n} 项不在此范围',
      // 热力图翻页（一次 4 周）。
      'chart.prevWeeks': '往前 4 周',
      'chart.nextWeeks': '往后 4 周',
      'chart.thisWeek': '本周',
      'chart.weeksAway': '距本周 {n} 周',
      'chart.rangeLimit': '已到翻页上限',
      'page.prev': '上一页',
      'page.next': '下一页',
      'page.info': '第 {page} / {total} 页',
      'page.total': '共 {n} 条',
      'kind.story': '需求',
      'kind.bug': 'BUG',
      'kind.task': '任务',
      'kind.offline': '线下',
      'group.byKind': '分列看板',
      'group.byRisk': '平铺列表',
      'group.byStatus': '按状态分组',
      'group.switch': '视图切换',
      'group.collapsed': '已折叠',
      'group.count': '{n} 条',
      'group.empty': '暂无{label}',
      'group.label.story': '禅道需求',
      'group.label.bug': '禅道缺陷',
      'group.label.task': '禅道任务',
      'group.label.offline': '线下任务',
      'bugs.product': '产品',
      'bugs.product.all': '全部产品',
      // 可输入筛选的下拉（产品等）：提示语与"无匹配"文案。
      'combo.filterPlaceholder': '输入筛选…',
      'combo.noMatch': '无匹配',
      'combo.loading': '加载中…',
      'combo.pickProductFirst': '先选「所属产品」',
      'combo.pickExecutionFirst': '先选「所属执行」',
      'combo.noneForProduct': '该产品下没有选项',
      'combo.noneForProject': '该项目下没有执行',
      'field.more': '更多',
      'field.branch': '分支',
      'field.module': '所属模块',
      'bugs.status': '状态',
      'bugs.status.unclosed': '未关闭',
      'bugs.status.all': '全部',
      'bugs.status.mine': '指派给我',
      'bugs.total': '共 {n} 条',
      // 数据范围提示：个人工作台只显示与我相关的缺陷，避免被全公司的缺陷淹没。
      'bugs.scope.hint': '仅显示我创建的或指派给我的缺陷',
      'bugs.scope.unavailable': '拿不到当前禅道账号，无法判定缺陷归属',
      // 截断提示：正常情况下不该出现（客户端会循环翻页取满）。
      // 留着是为了让"数据莫名少一截"永远有话说，而不是静默丢弃——
      // 静默截断曾把产品 #63 的 754 条缺陷变成用户翻不到、界面也不提示的黑洞。
      'bugs.truncated': '已达单次上限，仅显示 {shown} / {total} 条',
      'bugs.detail': '缺陷详情',
      'bugs.steps': '重现步骤',
      'bugs.stepImages': '步骤截图',
      'bugs.stepImageFailed': '步骤截图加载失败',
      'detail.closeImage': '关闭大图预览',
      'bugs.pager.prev': '上一页',
      'bugs.pager.next': '下一页',
      'bugs.pager.info': '第 {page} / {total} 页',
      'mine.title': '禅道待办',
      'mine.bugs': '指派给我的缺陷',
      'mine.tasks': '指派给我的任务',
      'mine.account': '当前账号',
      'tasks.execution': '迭代',
      'tasks.subtasks': '子任务',
      'tasks.main': '主任务',
      'tasks.parent': '所属父任务',
      'tasks.subCount': '子任务 {n} · 完成 {d}',
      'tasks.belongsTo': '↳ 父任务 #{id}',
      'tasks.collapseAll': '全部折叠',
      'tasks.expandAll': '全部展开',
      'tasks.progress': '进度',
      'stories.product': '产品',
      'stories.scope': '视图',
      // 口径已收敛为「我参与的需求」：创建/指派/评审/我转派过，且含已关闭（全生命周期）。
      'stories.scope.mine': '我参与的',
      // 「未关闭」现在等于「还需要我处理」：未关闭 且 处理人是我 / 待我评审。
      // 转派出去、我已评审完的球已不在我手上，归到「全部」里追溯。
      'stories.scope.open': '待我处理',
      'stories.scope.all': '全部（含已关闭）',
      'stories.scope.hint': '仅显示我参与的需求；「待我处理」不含已转派出去的',
      'stories.scope.unavailable': '拿不到当前禅道账号，无法判定需求归属',
      'stories.scope.degraded': '部分数据拉取失败，结果可能不全',
      'stories.participation': '参与方式',
      'stories.dim.openedBy': '我创建',
      'stories.dim.assignedTo': '指派给我',
      'stories.dim.reviewer': '待我评审',
      'stories.dim.reviewedBy': '我评审过',
      'stories.dim.closedBy': '我关闭',
      'stories.dim.lastEditedBy': '我最后编辑',
      'stories.dim.assigned': '我转派过',
      'stories.fromLedger': '来自台账',
      'stories.delegated': '已转出',
      'stories.empty.nothingToDo': '我参与的需求里，目前没有需要我处理的（都已转派出去或已完成）',
      'stories.empty.seeAll': '查看全部参与的',
      // 收敛后空态的语义变了：不是"没指派给我"，而是"和我相关的缺陷一条都没有"。
      'bugs.empty.unclosed': '没有与我相关的未关闭缺陷',
      'bugs.empty.scope': '与你相关的缺陷一条都没有（既不是你创建的，也没有指派给你）',
      'mine.empty': '当前没有指派给你的缺陷或任务',
      'field.severity': '严重程度',
      'field.pri': '优先级',
      'field.assignee': '处理人',
      'field.status': '状态',
      'field.assignedTo': '指派给',
      'field.openedBy': '创建者',
      'field.openedDate': '创建时间',
      'field.product': '产品',
      'field.deadline': '截止',
      'field.estimate': '预计',
      'field.consumed': '消耗',
      'field.left': '剩余',
      'field.progress': '进度',
      'field.type': '类型',
      'field.execution': '执行',
      'field.project': '项目',
      'field.story': '关联需求',
      'field.stage': '阶段',
      // 禅道需求用 qwtime 存期望交付时间（需求的 deadline 恒为空）。
      'field.expectedDelivery': '期望交付时间',
      'field.planOnline': '计划上线日期',
      'field.resolution': '解决方案',
      'field.resolvedBy': '解决者',
      'field.resolvedDate': '解决时间',
      'field.desc': '描述',
      'field.spec': '需求描述',
      'field.verify': '验收标准',
      'field.estStarted': '预计开始',
      'field.realStarted': '实际开始',
      'field.finishedDate': '完成时间',
      'field.overdue': '已逾期',
      'field.today': '今天到期',
      'detail.task': '任务详情',
      'detail.story': '需求详情',
      'detail.history': '动态',
      'detail.noHistory': '暂无动态记录',
      'detail.attachments': '附件',
      'search.placeholder': '搜索缺陷 / 任务 / 需求',
      'search.hint': '输入关键词后回车（编号、标题都能搜；编号会同时匹配缺陷/任务/需求）',
      'search.searching': '搜索中…',
      'search.empty': '没有匹配的结果',
      'search.bugs': '缺陷',
      'search.tasks': '任务',
      'search.stories': '需求',
      'search.shortcut': 'Ctrl+K',
      'batch.selected': '已选 {n} 条',
      'batch.assign': '批量指派',
      'batch.close': '批量关闭',
      'batch.clear': '取消选择',
      'batch.title': '批量操作 {n} 条',
      'batch.running': '处理中…',
      'batch.result': '成功 {ok} 条，失败 {n} 条',
      'batch.selectAll': '全选本页',
      'detail.commentOnly': '禅道 OpenAPI 不支持单独发表评论，评论随「解决/关闭/开始/完成/变更」的说明一起提交。',
      'unit.hour': '小时',
      // 数据新鲜度提示：禅道侧"我的待办"是缓存聚合，必须让用户看出列表是不是旧的。
      'fresh.fresh': '{ago}更新',
      'fresh.stale': '数据为 {ago}的缓存，正在后台校正…',
      'fresh.partial': '先显示快速结果，正在后台校准…',
      'fresh.degraded': '本次取数有部分失败，列表可能不全（详见提示条）',
      'fresh.refreshing': '刷新中…',
      'fresh.forceRefresh': '强制刷新',
      'fresh.justNow': '刚刚',
      'fresh.minutesAgo': '{n} 分钟前',
      'fresh.hoursAgo': '{n} 小时前',
      'fresh.daysAgo': '{n} 天前',
    }

    /** 英文字典（保持与中文同键，便于界面切换）。 */
    const en = {
      'entry.label': 'Personal Workbench',
      'panel.title': 'Personal Workbench',
      'panel.refresh': 'Refresh',
      'panel.close': 'Close',
      'common.loading': 'Loading…',
      'settings.open': 'Settings',
      'settings.title': 'ZenTao sign-in',
      'settings.hint': 'Credentials are stored in your local profile data, not in the plugin config.',
      'settings.baseUrl': 'Base URL',
      'settings.account': 'Account',
      'settings.password': 'Password',
      'settings.passwordPlaceholder': 'Re-enter the password on each save',
      'settings.baseUrlHint': 'http://host alone is fine; /biz/api.php/v2 is auto-detected on save.',
      'settings.save': 'Save & sign in',
      'settings.saving': 'Signing in…',
      'settings.logout': 'Sign out',
      'settings.saved': 'Signed in as {user}',
      'write.title': 'Write protection',
      'write.hint': 'By default the agent (model) may not modify ZenTao stories or bugs — shared team data must not be changed without permission. Manual clicks in this panel are unaffected.',
      'write.allowBug': 'Allow agent to write bugs',
      'write.allowStory': 'Allow agent to write stories',
      'write.loading': 'Loading…',
      'write.save': 'Save write protection',
      'write.saved': 'Saved',
      'write.failed': 'Save failed',
      'act.resolve': 'Resolve',
      'act.close': 'Close',
      'act.assign': 'Assign',
      'act.assignUnchanged': 'The assignee is unchanged; Zentao does not record history for an identical assignment.',
      'act.activate': 'Activate',
      'act.edit': 'Edit',
      'act.start': 'Start',
      'act.finish': 'Finish',
      'act.change': 'Change',
      'act.create': 'New',
      'act.submit': 'Confirm',
      'act.cancel': 'Cancel',
      'act.saving': 'Saving…',
      'act.required': 'Required: {field}',
      'session.toSession': 'To session',
      'session.title': 'Send to a session',
      'session.hint': 'Opens a new session with this context in the composer; nothing is sent until you press Enter.',
      'session.workspace': 'Workspace',
      'session.prompt': 'Initial prompt (editable)',
      'session.create': 'Create session',
      'session.creating': 'Creating…',
      'session.newWorkspace': 'New workspace',
      'session.pickDir': 'Choose folder…',
      'session.dirBrowserTitle': 'Choose the workspace folder',
      'session.dirCreateFolder': 'New folder',
      'session.dirFolderName': 'Folder name…',
      'session.dirUseThis': 'Use this folder',
      'session.dirUp': 'Up one level',
      'session.dirLoading': 'Reading directory…',
      'session.dirEmpty': 'No subfolders here (you can still use this folder)',
      'session.dirCreateFailed': 'Could not create the folder',
      'session.dirNoService': 'Browsing folders is not supported here',
      'session.dirDrives': 'Drives',
      'session.dirDrivesUnavailable': 'Drive list unavailable (type a full path instead)',
      'session.dirJump': 'Go',
      'session.dirPathPlaceholder': 'Full path, e.g. D:\\work\\repo',
      'session.dirTruncated': 'Too many subfolders here; showing the first 1000 only',
      'session.dirBadPath': 'Invalid path — use a full path such as D:\\work',
      'session.exportingAssets': 'Exporting bug images to the workspace…',
      'session.exportFailed': 'Image export failed (the session was still created, without the images)',
      'session.exportedImages': 'Bug images were exported into the selected workspace; see the paths at the end of the prompt.',
      'session.exportedFallback': 'The selected workspace is not writable, so images went to the plugin data directory (see the end of the prompt).',
      'session.promptImages': 'Bug images',
      'session.promptAttachments': 'Attachments',
      'session.promptMissing': '(the following files could not be exported)',
      'session.missing': 'Folder missing',
      'session.empty': 'No workspaces yet',
      'session.search': 'Search workspaces',
      'session.emptyPrompt': 'The prompt must not be empty',
      'session.copied': 'Session creation is unavailable here; the context was copied to your clipboard.',
      'session.noPicker': 'Choosing a folder is not supported here',
      'session.createFailed': 'Could not create the workspace',
      'session.noService': 'The host does not provide session creation',
      // Session-state linkage (P1-3). Wording mirrors DSH's own session-state semantics.
      'live.ask': 'Waiting on you',
      'live.ask.approval': 'Approval needed',
      'live.ask.planReview': 'Review the plan',
      'live.ask.question': 'Answer needed',
      'live.running': 'Working',
      'live.done': 'Finished · to review',
      'live.ended': 'Finished',
      'live.archived': 'Session archived',
      'live.unlink': 'Stop tracking session',
      'live.unlinkFailed': 'Could not stop tracking',
      'live.linked': 'Linked to session {id}',
      // Floating window (P1-2): the workbench floats over the conversation so both stay usable.
      'float.close': 'Close',
      'float.resize': 'Drag to resize',
      'float.hint': 'Right-click the sidebar icon to open it in a floating window',
      'float.toFloat': 'Open floating',
      'float.toMain': 'Back to main area',
      'field.title': 'Title',
      'field.name': 'Name',
      'field.comment': 'Comment',
      'field.steps': 'Steps',
      // New-bug form: ZenTao calls this field "Bug title", separate from a story's title.
      'field.bugTitle': 'Bug title',
      'field.estimateHours': 'Estimate',
      'field.consumedHours': 'Consumed',
      'field.closedReason': 'Close reason',
      'field.reviewer': 'Reviewer',
      'field.resolvedBuild': 'Resolved build',
      'field.currentConsumed': 'Consumed now',
      'field.openedBuild': 'Opened build',
      'field.deadlineShort': 'Deadline',
      'bugtype.codeerror': 'Code error',
      'bugtype.config': 'Configuration',
      'bugtype.install': 'Installation',
      'bugtype.security': 'Security',
      'bugtype.performance': 'Performance',
      'bugtype.standard': 'Standard',
      'bugtype.automation': 'Test script',
      'bugtype.designdefect': 'Design defect',
      'bugtype.others': 'Other',
      'resolution.fixed': 'Fixed',
      'resolution.notrepro': 'Cannot reproduce',
      'resolution.bydesign': 'By design',
      'resolution.duplicate': 'Duplicate',
      'resolution.external': 'External',
      'resolution.postponed': 'Postponed',
      'resolution.willnotfix': "Won't fix",
      'resolution.tostory': 'To story',
      'closedReason.done': 'Done',
      'closedReason.subdivided': 'Subdivided',
      'closedReason.duplicate': 'Duplicate',
      'closedReason.postponed': 'Postponed',
      'closedReason.willnotdo': "Won't do",
      'closedReason.cancel': 'Cancelled',
      'closedReason.bydesign': 'By design',
      'panel.loading': 'Loading…',
      'panel.empty': 'Nothing here',
      'panel.error': 'Failed to load',
      'panel.retry': 'Retry',
      'panel.summary': '{user} · {p} products · {e} iterations',
      'field.unassigned': 'Unassigned',
      'filter.all': 'All',
      'filter.any': 'Any',
      'filter.sort': 'Sort',
      'filter.keyword': 'Search id / title / owner',
      'filter.overdue': 'Overdue only',
      'filter.includeDone': 'Show completed',
      'filter.clear': 'Clear',
      'filter.none': 'Unassigned',
      'sort.id': 'ID ↓',
      'sort.pri': 'Priority',
      'sort.severity': 'Severity',
      'sort.deadline': 'Due date',
      'sort.progress': 'Progress',
      'sort.estimate': 'Estimate',
      // Severity: ZenTao actually uses codes 2-5 (not 1-4), matching its own severityPicker.items.
      'severity.2': 'Severe',
      'severity.3': 'Major',
      'severity.4': 'Normal',
      'severity.5': 'Minor',
      // Priority: ZenTao labels these P0/P1/P2 (codes 1-3); keep the codes, do not translate them.
      'pri.1': 'P0',
      'pri.2': 'P1',
      'pri.3': 'P2',
      'tab.bugs': 'ZenTao bugs',
      'tab.mine': 'ZenTao work',
      'tab.tasks': 'ZenTao tasks',
      'tab.stories': 'ZenTao stories',
      'type.bug': 'Bugs',
      'type.task': 'Tasks',
      'tab.overview': 'Overview',
      'tab.offline': 'Offline',
      'risk.high': 'High',
      'risk.medium': 'Medium',
      'risk.low': 'Low',
      'risk.overdue': 'Overdue',
      'risk.dueSoon': 'Due soon',
      'risk.aging': 'Aging',
      'risk.stalled': 'Stalled',
      'risk.progressLag': 'Progress lag',
      'risk.blocked': 'Blocked',
      'risk.onlyHigh': 'High risk only',
      'risk.settings': 'Risk settings',
      'risk.restoreDefaults': 'Restore defaults',
      'risk.save': 'Save',
      'risk.dueSoonDays': 'Due-soon days',
      'risk.stalledDays': 'Stall days',
      'risk.dailyHours': 'Daily hours',
      'risk.progressLagRatio': 'Progress lag ratio',
      'risk.paceMinDays': 'Pace window (days)',
      'risk.longRunningDays': 'Long-running (days)',
      'risk.agingDays': 'Aging threshold (days, bugs only)',
      'risk.agingMax': 'Aging cap score',
      'risk.overdueStepDays': 'Overdue step (days)',
      'risk.overdueStepScore': 'Overdue step score',
      'risk.weights': 'Rule weights',
      'risk.thresholds': 'Thresholds',
      'risk.threshold.high': 'High threshold',
      'risk.threshold.medium': 'Medium threshold',
      'risk.params': 'Parameters',
      'risk.rule.overdue': 'Overdue',
      'risk.rule.dueSoon': 'Due soon',
      'risk.rule.stalled': 'Stalled',
      'risk.rule.progressLag': 'Progress lag',
      'risk.rule.aging': 'Aging',
      'risk.rule.paceLag': 'Pace lag',
      'risk.rule.longRunning': 'Long running',
      'risk.rule.blocked': 'Blocked',
      'offline.new': 'New task',
      'offline.edit': 'Edit',
      'offline.delete': 'Delete',
      'offline.deleteConfirm': 'This cannot be undone. Delete "{title}"?',
      'offline.title': 'Title',
      'offline.description': 'Description',
      'offline.status': 'Status',
      'offline.status.todo': 'To do',
      'offline.status.doing': 'Doing',
      'offline.status.blocked': 'Blocked',
      'offline.status.done': 'Done',
      'offline.priority': 'Priority',
      'offline.priority.P0': 'P0 Urgent',
      'offline.priority.P1': 'P1 High',
      'offline.priority.P2': 'P2 Medium',
      'offline.priority.P3': 'P3 Low',
      'offline.owner': 'Owner',
      'offline.due': 'Due',
      'offline.startedAt': 'Started',
      'offline.estimateHours': 'Estimate (h)',
      'offline.consumedHours': 'Consumed (h)',
      'offline.tags': 'Tags (comma separated)',
      'offline.links': 'Link Zentao',
      'offline.linkKind': 'Kind',
      'offline.linkId': 'ID',
      'offline.linkAdd': '+ Add link',
      'offline.progress': 'Progress',
      'offline.history': 'History',
      'offline.history.empty': 'No changes yet',
      'offline.empty': 'No offline tasks',
      'offline.empty.hint': 'Click "New task" to create one',
      'offline.overview.empty': 'No work items',
      'offline.unavailable': 'Zentao unavailable, showing offline tasks only',
      'offline.openZentao': 'Open Zentao',
      'offline.save': 'Save',
      'offline.cancel': 'Cancel',
      'offline.detail': 'Task detail',
      'offline.statusChange': 'Change status',
      'offline.riskReasons': 'Risk reasons',
      'offline.updatedAt': 'Updated',
      'filter.source': 'Source',
      'filter.source.all': 'All',
      'filter.source.zentao': 'Zentao',
      'filter.source.offline': 'Offline',
      'chart.show': 'Charts',
      'chart.hide': 'Hide charts',
      'chart.gantt': 'Gantt (by due date)',
      'chart.heatmap': 'Due-date heatmap (4 weeks)',
      'chart.empty': 'No open items with a due date',
      'chart.less': 'Less',
      'chart.more': 'More',
      'chart.status': 'Status distribution',
      'chart.filterDay': 'Click to filter by this day',
      'chart.dueCount': 'due',
      'chart.selected': 'selected',
      'chart.dayFilter': 'Only {date}',
      'chart.overdueHidden': '{n} overdue outside this range',
      // Heatmap paging (4 weeks per step).
      'chart.prevWeeks': 'Back 4 weeks',
      'chart.nextWeeks': 'Forward 4 weeks',
      'chart.thisWeek': 'This week',
      'chart.weeksAway': '{n} weeks from this week',
      'chart.rangeLimit': 'Paging limit reached',
      'page.prev': 'Prev',
      'page.next': 'Next',
      'page.info': 'Page {page} / {total}',
      'page.total': '{n} items',
      'kind.story': 'Story',
      'kind.bug': 'Bug',
      'kind.task': 'Task',
      'kind.offline': 'Offline',
      'group.byKind': 'Board',
      'group.byRisk': 'Flat list',
      'group.byStatus': 'By status',
      'group.switch': 'View mode',
      'group.collapsed': 'Collapsed',
      'group.count': '{n} items',
      'group.empty': 'No {label}',
      'group.label.story': 'Zentao stories',
      'group.label.bug': 'Zentao bugs',
      'group.label.task': 'Zentao tasks',
      'group.label.offline': 'Offline tasks',
      'bugs.product': 'Product',
      'bugs.product.all': 'All products',
      // Type-to-filter dropdown (products etc.): placeholder and "no match" text.
      'combo.filterPlaceholder': 'Type to filter…',
      'combo.noMatch': 'No match',
      'combo.loading': 'Loading…',
      'combo.pickProductFirst': 'Select a product first',
      'combo.pickExecutionFirst': 'Select an execution first',
      'combo.noneForProduct': 'No options for this product',
      'combo.noneForProject': 'No executions in this project',
      'field.more': 'More',
      'field.branch': 'Branch',
      'field.module': 'Module',
      'bugs.status': 'Status',
      'bugs.status.unclosed': 'Open',
      'bugs.status.all': 'All',
      'bugs.status.mine': 'Assigned to me',
      'bugs.total': '{n} items',
      // Data-scope hint: this is a personal workbench, so only my bugs are listed.
      'bugs.scope.hint': 'Only bugs you created or that are assigned to you',
      'bugs.scope.unavailable': 'No ZenTao account available, so bug ownership cannot be determined',
      // Truncation notice: should not normally appear (the client pages through everything).
      'bugs.truncated': 'Single-request limit reached; showing {shown} of {total}',
      'bugs.detail': 'Bug detail',
      'bugs.steps': 'Steps',
      'bugs.stepImages': 'Step screenshots',
      'bugs.stepImageFailed': 'Step screenshot failed to load',
      'detail.closeImage': 'Close image preview',
      'bugs.pager.prev': 'Prev',
      'bugs.pager.next': 'Next',
      'bugs.pager.info': 'Page {page} / {total}',
      'mine.title': 'ZenTao work',
      'mine.bugs': 'Bugs assigned to me',
      'mine.tasks': 'Tasks assigned to me',
      'mine.account': 'Account',
      'tasks.execution': 'Iteration',
      'tasks.subtasks': 'Subtasks',
      'tasks.main': 'Main task',
      'tasks.parent': 'Parent task',
      'tasks.subCount': 'Subtasks {n} · {d} done',
      'tasks.belongsTo': '↳ Parent #{id}',
      'tasks.collapseAll': 'Collapse all',
      'tasks.expandAll': 'Expand all',
      'tasks.progress': 'Progress',
      'stories.product': 'Product',
      'stories.scope': 'View',
      'stories.scope.mine': 'I take part in',
      'stories.scope.open': 'Needs my action',
      'stories.scope.all': 'All (incl. closed)',
      'stories.scope.hint': 'Only stories you take part in; "Needs my action" excludes ones you reassigned away',
      'stories.scope.unavailable': 'No ZenTao account available, so story ownership cannot be determined',
      'stories.scope.degraded': 'Some data failed to load; results may be incomplete',
      'stories.participation': 'How you take part',
      'stories.dim.openedBy': 'Created by me',
      'stories.dim.assignedTo': 'Assigned to me',
      'stories.dim.reviewer': 'Awaiting my review',
      'stories.dim.reviewedBy': 'Reviewed by me',
      'stories.dim.closedBy': 'Closed by me',
      'stories.dim.lastEditedBy': 'Last edited by me',
      'stories.dim.assigned': 'Reassigned by me',
      'stories.fromLedger': 'From ledger',
      'stories.delegated': 'Handed over',
      'stories.empty.nothingToDo': 'Nothing you take part in needs your action right now (all handed over or done)',
      'stories.empty.seeAll': 'Show everything you take part in',
      'bugs.empty.unclosed': 'No open bugs related to you',
      'bugs.empty.scope': 'Nothing related to you — neither created by you nor assigned to you',
      'mine.empty': 'Nothing is currently assigned to you',
      'field.severity': 'Severity',
      'field.pri': 'Priority',
      'field.assignee': 'Owner',
      'field.status': 'Status',
      'field.assignedTo': 'Assigned to',
      'field.openedBy': 'Opened by',
      'field.openedDate': 'Opened',
      'field.product': 'Product',
      'field.deadline': 'Deadline',
      'field.estimate': 'Estimate',
      'field.consumed': 'Consumed',
      'field.left': 'Left',
      'field.progress': 'Progress',
      'field.type': 'Type',
      'field.execution': 'Execution',
      'field.project': 'Project',
      'field.story': 'Story',
      'field.stage': 'Stage',
      // ZenTao keeps a story's expected delivery in `qwtime`; a story's `deadline` is always empty.
      'field.expectedDelivery': 'Expected delivery',
      'field.planOnline': 'Planned release',
      'field.resolution': 'Resolution',
      'field.resolvedBy': 'Resolved by',
      'field.resolvedDate': 'Resolved on',
      'field.desc': 'Description',
      'field.spec': 'Specification',
      'field.verify': 'Acceptance',
      'field.estStarted': 'Planned start',
      'field.realStarted': 'Started',
      'field.finishedDate': 'Finished',
      'field.overdue': 'Overdue',
      'field.today': 'Due today',
      'detail.task': 'Task detail',
      'detail.story': 'Story detail',
      'detail.history': 'Activity',
      'detail.noHistory': 'No activity yet',
      'detail.attachments': 'Files',
      'search.placeholder': 'Search bugs / tasks / stories',
      'search.hint': 'Type a keyword and press Enter (title, or an id which matches all three kinds)',
      'search.searching': 'Searching…',
      'search.empty': 'No matching result',
      'search.bugs': 'Bugs',
      'search.tasks': 'Tasks',
      'search.stories': 'Stories',
      'search.shortcut': 'Ctrl+K',
      'batch.selected': '{n} selected',
      'batch.assign': 'Assign',
      'batch.close': 'Close',
      'batch.clear': 'Clear',
      'batch.title': 'Batch action on {n} items',
      'batch.running': 'Running…',
      'batch.result': '{ok} succeeded, {n} failed',
      'batch.selectAll': 'Select page',
      'detail.commentOnly': 'The Zentao OpenAPI cannot post a standalone comment; comments are submitted with resolve/close/start/finish/change.',
      'unit.hour': 'h',
      // Data-freshness hints (the ZenTao "assigned to me" aggregate is cache-backed).
      'fresh.fresh': 'Updated {ago}',
      'fresh.stale': 'Showing cached data from {ago}, revalidating in background…',
      'fresh.partial': 'Showing a quick partial result, calibrating in background…',
      'fresh.degraded': 'Some data could not be fetched — the list may be incomplete',
      'fresh.refreshing': 'Refreshing…',
      'fresh.forceRefresh': 'Force refresh',
      'fresh.justNow': 'just now',
      'fresh.minutesAgo': '{n} min ago',
      'fresh.hoursAgo': '{n} h ago',
      'fresh.daysAgo': '{n} d ago',
    }

    /** 主题取色：全部走宿主的设计变量，深浅色自动跟随。 */
    const C = {
      text: 'var(--dsw-alias-label-primary)',
      sub: 'var(--dsw-alias-label-secondary)',
      dim: 'var(--dsw-alias-label-tertiary, var(--dsw-alias-label-secondary))',
      line: 'var(--dsw-alias-border-l2)',
      layer1: 'var(--dsw-alias-bg-layer-1)',
      layer2: 'var(--dsw-alias-bg-layer-2)',
      brand: 'var(--dsw-alias-brand-primary, var(--color-blue-500))',
      danger: 'var(--dsw-alias-state-danger-primary, var(--color-red-500))',
      warn: 'var(--dsw-alias-state-warning-primary, var(--color-amber-500))',
      ok: 'var(--dsw-alias-state-success-primary, var(--color-green-500))',
    }

    /** 彩色调色板：让工作台跳出灰度；深浅主题下都保持可读。 */
    const PALETTE = {
      red: '#ef4444',
      orange: '#f97316',
      amber: '#f59e0b',
      yellow: '#eab308',
      lime: '#84cc16',
      green: '#22c55e',
      teal: '#14b8a6',
      cyan: '#06b6d4',
      sky: '#0ea5e9',
      blue: '#3b82f6',
      indigo: '#6366f1',
      violet: '#8b5cf6',
      purple: '#a855f7',
      pink: '#ec4899',
      rose: '#f43f5e',
    }

    /** 面板样式：hover / 选中 / 焦点 / 滚动条。随插件卸载一起移除。 */
    const PANEL_CSS = `
.zt-row{transition:background .12s ease,border-color .12s ease,box-shadow .12s ease}
.zt-row[role="button"]:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)!important;box-shadow:0 2px 12px rgba(15,23,42,.07)}
.zt-row[role="button"]:focus-visible{outline:none;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#3b82f6) 40%,transparent)}
.zt-row[data-active="1"]{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#3b82f6) 50%,transparent)!important;box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-brand-primary,#3b82f6) 12%,transparent)}
.zt-row[data-overdue="1"]{background:color-mix(in srgb,#ef4444 5%,var(--dsw-alias-bg-layer-1,#fff))!important}
@keyframes zt-shimmer{0%{background-position:-320px 0}100%{background-position:320px 0}}
.zt-skel{background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-bg-layer-2,#f2f3f5) 100%,transparent) 25%,color-mix(in srgb,var(--dsw-alias-bg-layer-1,#fff) 70%,transparent) 37%,color-mix(in srgb,var(--dsw-alias-bg-layer-2,#f2f3f5) 100%,transparent) 63%);background-size:640px 100%;animation:zt-shimmer 1.2s linear infinite;border-radius:6px}
.zt-tab{font:inherit;font-size:12.5px;line-height:1.6;padding:5px 14px;border-radius:8px;border:none;cursor:pointer;color:var(--dsw-alias-label-secondary,#666);background:transparent;transition:background .12s ease,color .12s ease}
.zt-tab:hover{color:var(--dsw-alias-label-primary,#111);background:color-mix(in srgb,var(--dsw-alias-label-primary,#111) 6%,transparent)}
.zt-tab[data-on="1"]{color:var(--dsw-alias-label-primary,#111);background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 1px 3px rgba(15,23,42,.12);font-weight:600}
.zt-scroll{scrollbar-width:thin}
.zt-scroll::-webkit-scrollbar{width:8px;height:8px}
.zt-scroll::-webkit-scrollbar-thumb{background:color-mix(in srgb,var(--dsw-alias-label-tertiary,#999) 35%,transparent);border-radius:4px}
.zt-scroll::-webkit-scrollbar-track{background:transparent}
.zt-chipbtn{font:inherit;border-radius:8px;cursor:pointer;transition:background .12s ease}
.zt-chipbtn:hover{background:color-mix(in srgb,var(--dsw-alias-label-primary,#111) 8%,transparent)}
/* 任务树：主任务 / 子任务 / 独立任务三层视觉 */
.zt-row[data-kind="parent"]{box-shadow:0 1px 2px rgba(15,23,42,.05)}
.zt-row[data-kind="parent"]::after{content:'';position:absolute;left:0;top:11px;bottom:11px;width:3px;border-radius:0 3px 3px 0;background:var(--dsw-alias-brand-primary,#3b82f6)}
.zt-row[data-kind="parent"] .zt-title{font-weight:700}
.zt-row[data-kind="child"]{background:transparent;border-color:transparent}
.zt-row[role="button"][data-kind="child"]:hover{background:var(--dsw-alias-bg-layer-2,#f6f7f9)!important;border-color:var(--dsw-alias-border-l2,#e3e6ea)!important;box-shadow:none}
.zt-row[data-kind="child"] .zt-title{font-size:12.6px;font-weight:500;color:var(--dsw-alias-label-secondary,#475569)}
.zt-kids{position:relative;margin-left:20px;padding-left:14px;border-left:2px solid var(--dsw-alias-border-l2,#e3e6ea);display:flex;flex-direction:column;gap:8px;margin-top:8px}
.zt-kids::before{content:'';position:absolute;left:-2px;top:0;width:2px;height:16px;background:var(--dsw-alias-brand-primary,#3b82f6);border-radius:2px}
/* 图示：热度格与状态分布 */
.zt-heat{position:relative;transition:transform .1s ease,box-shadow .1s ease;cursor:pointer}
.zt-heat:hover{transform:scale(1.18);z-index:2}
.zt-heat[data-today="1"]{box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-brand-primary,#3b82f6) 55%,transparent)}
.zt-heat[data-sel="1"]{box-shadow:0 0 0 2px var(--dsw-alias-brand-primary,#3b82f6);z-index:1}
/* 热力图翻页按钮：仅在可点击时给悬停反馈，禁用态不该"看起来能点" */
.zt-navbtn:not(:disabled):hover{border-color:var(--dsw-alias-brand-primary,#3b82f6)!important;color:var(--dsw-alias-brand-primary,#3b82f6)!important;background:color-mix(in srgb,var(--dsw-alias-brand-primary,#3b82f6) 8%,transparent)!important}
.zt-navbtn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}
.zt-seg{transition:filter .1s ease}
.zt-seg:hover{filter:brightness(1.12)}
/* KPI 卡片：网页看板式数字卡 */
.zt-kpi{transition:transform .14s ease,box-shadow .14s ease}
.zt-kpi[role="button"]:hover{transform:translateY(-1px);box-shadow:0 6px 16px rgba(15,23,42,.10)}
.zt-kpi[role="button"]:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:2px}
/* 会话状态徽标（P1-3）：只在"正在跑/等你决策"时呼吸，静止状态不抢注意力。 */
@keyframes zt-live-pulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.82)}}
@media (prefers-reduced-motion:reduce){.zt-live span[aria-hidden]{animation:none!important;opacity:1!important}}
`

    /**
     * 请求同源接口。
     * @param {string} path - 相对 `/zentao-panel/api` 的路径。
     * @returns {Promise<any>} JSON 响应。
     */
    /**
     * 调本插件的 Host 接口。
     * @param {string} path - 以 / 开头的相对路径。
     * @param {{ method?: string, body?: any }} [options] - 请求选项。
     */
    async function api(path, options) {
      const init = { cache: 'no-store' }
      if (options?.method) init.method = options.method
      if (options?.body !== undefined) {
        init.method = init.method || 'POST'
        init.headers = { 'content-type': 'application/json' }
        init.body = JSON.stringify(options.body)
      }
      const response = await fetch(`/zentao-panel/api${path}`, init)
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        const error = new Error(body.error || `HTTP ${response.status}`)
        // 401 表示账号没配或登录失效，界面据此弹登录抽屉。
        error.status = response.status
        throw error
      }
      return body
    }

    /** 填充占位符的简易模板函数。 */
    function fill(text, values) {
      return String(text).replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ''))
    }

    /** 相对时间：把 ISO 时间说成「刚刚 / N 分钟前 / N 小时前」。取不到时间返回空串。 */
    function agoText(iso, t) {
      const at = Date.parse(String(iso ?? ''))
      if (!Number.isFinite(at)) return ''
      const minutes = Math.floor((Date.now() - at) / 60000)
      if (minutes < 1) return t('fresh.justNow')
      if (minutes < 60) return fill(t('fresh.minutesAgo'), { n: minutes })
      const hours = Math.floor(minutes / 60)
      if (hours < 24) return fill(t('fresh.hoursAgo'), { n: hours })
      return fill(t('fresh.daysAgo'), { n: Math.floor(hours / 24) })
    }

    /**
     * 禅道数据新鲜度提示。
     *
     * 「我的待办」是聚合扫描（权威全量约 25s），所以禅道侧会先回旧数据、再在后台刷新。
     * 不把这件事说出来，用户完全看不出列表是旧的——"需求已经转派出去了、工作台里还在我名下"
     * 正是这样发生的：列表命中了缓存，而界面对此毫无提示。
     */
    function FreshnessNote({ freshness, t, style }) {
      if (!freshness || (!freshness.generatedAt && !freshness.partial && !freshness.stale && !freshness.degraded)) return null
      // degraded 优先级最高：它表示"这次没取全"，比"旧/快"更该让用户看见。
      const state = freshness.degraded ? 'degraded' : freshness.partial ? 'partial' : freshness.stale ? 'stale' : 'fresh'
      const detail = agoText(freshness.generatedAt, t)
      const color = state === 'fresh' ? C.dim : state === 'degraded' ? C.danger : C.warn
      const text =
        state === 'degraded'
          ? t('fresh.degraded')
          : state === 'partial'
            ? t('fresh.partial')
            : state === 'stale'
              ? fill(t('fresh.stale'), { ago: detail })
              : fill(t('fresh.fresh'), { ago: detail })
      return h(
        'div',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 11.5,
            color,
            flex: 'none',
            whiteSpace: 'nowrap',
            ...(style ?? {}),
          },
        },
        state === 'fresh'
          ? null
          : h('span', { style: { width: 6, height: 6, borderRadius: 999, background: color, flex: 'none' } }),
        h('span', null, text),
      )
    }

    /** 状态徽章配色（彩色区分）。 */
    function statusColor(status) {
      if (status === 'todo' || status === 'wait' || status === 'draft') return PALETTE.cyan
      if (status === 'active') return PALETTE.blue
      if (status === 'doing') return PALETTE.violet
      if (status === 'resolved' || status === 'done' || status === 'verified' || status === 'released') return PALETTE.green
      if (status === 'closed' || status === 'cancelled') return C.dim
      if (status === 'blocked') return PALETTE.red
      if (status === 'pause' || status === 'paused' || status === 'postponed') return PALETTE.amber
      return PALETTE.orange
    }

    /** 把禅道日期（YYYY-MM-DD 或带时间）转成当天 0 点的毫秒数，非法值返回 0。 */
    function dayMs(value) {
      const text = String(value ?? '').slice(0, 10)
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return 0
      const time = Date.parse(`${text}T00:00:00`)
      return Number.isFinite(time) ? time : 0
    }

    /**
     * 状态是否视为「已完成」（不参与风险与逾期判定）。
     *
     * ⚠️ 必须与 Host 侧 `lib/risk.mjs` 的 `isDone` **完全一致**：
     * 风险引擎用它决定"这条不参与逾期计分"，而界面用它决定"要不要显示逾期红标"。
     * 两处不一致就会出现本次的真实缺陷——已完成的任务，
     * 风险引擎说它没风险，徽标却红着说"已逾期"。
     */
    function isDoneStatus(status) {
      return status === 'done' || status === 'closed' || status === 'cancelled'
    }

    /** 截止日期状态：逾期 / 今天到期 / 正常 / 无截止 / 已完成。 */
    function dueInfo(value, done = false) {
      const time = dayMs(value)
      if (time === 0) return { level: 'none', color: C.dim }
      // 已完成的任务不存在"逾期"：它的截止日只是历史记录。
      // 这一步必须在日期比较**之前**——否则 11-26 到期的任务在 12-05 看永远是"逾期"。
      if (done) return { level: 'done', color: C.dim }
      const now = new Date()
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
      if (time < today) return { level: 'overdue', color: C.danger }
      if (time === today) return { level: 'today', color: C.warn }
      return { level: 'normal', color: C.sub }
    }

    /**
     * 截止日期徽章：逾期红、今天到期橙、已完成/普通灰。
     *
     * @param {object} props - { value, t, done }。
     *   `done` 必须由调用方传入（组件不该猜；同一条 item 在不同列表里的完成态来源不同）。
     */
    function DueBadge({ value, t, done = false }) {
      const due = dueInfo(value, done)
      if (due.level === 'none') return null
      const prefix = due.level === 'overdue' ? t('field.overdue') : due.level === 'today' ? t('field.today') : t('field.deadline')
      return h(Badge, { color: due.color }, `${prefix} ${String(value).slice(0, 10)}`)
    }

    /** 进度条。 */
    function ProgressBar({ value }) {
      const percent = Math.max(0, Math.min(100, Number(value) || 0))
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 6, flex: 1, minWidth: 80 } },
        h(
          'div',
          { style: { flex: 1, height: 4, borderRadius: 2, background: C.layer2, overflow: 'hidden' } },
          h('div', { style: { width: `${percent}%`, height: '100%', background: C.brand } }),
        ),
        h('span', { style: { fontSize: 11, color: C.dim, fontVariantNumeric: 'tabular-nums', flex: 'none' } }, `${percent}%`),
      )
    }

    /** 一行灰色小字（用 · 连接，自动忽略空值）。 */
    function Meta({ items }) {
      const parts = items.filter((item) => item !== null && item !== undefined && String(item) !== '')
      if (parts.length === 0) return null
      return h(
        'span',
        {
          style: {
            fontSize: 11.5,
            color: C.dim,
            lineHeight: 1.55,
            overflowWrap: 'anywhere',
            display: 'block',
          },
        },
        parts.join(' · '),
      )
    }

    /** 头像底色池：同一个人颜色稳定。 */
    const AVATAR_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#06b6d4', '#f97316', '#6366f1']

    /** 字符串稳定哈希，用于挑头像颜色。 */
    function hashOf(text) {
      const value = String(text ?? '')
      let hash = 7
      for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) % 99991
      return hash
    }

    /** 处理人头像：姓名末两字 + 配色。 */
    function Avatar({ name, size }) {
      const label = String(name ?? '').trim()
      const color = AVATAR_COLORS[hashOf(label) % AVATAR_COLORS.length]
      const box = size ?? 24
      return h(
        'span',
        {
          style: {
            width: box,
            height: box,
            flex: 'none',
            borderRadius: '50%',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: '-0.03em',
            color,
            background: `color-mix(in srgb, ${color} 15%, transparent)`,
            border: `1px solid color-mix(in srgb, ${color} 32%, transparent)`,
          },
        },
        label ? label.slice(0, 1) : '?',
      )
    }

    /** 处理人：列表行右侧固定列，最显眼的位置。 */
    function Assignee({ name, fallback }) {
      const label = String(name ?? '').trim()
      // 未指派时不画头像圈（避免孤零零一个问号），改成虚线描边的文字胶囊。
      if (!label) {
        return h(
          'span',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              padding: '1px 9px',
              borderRadius: 999,
              border: `1px dashed ${C.border}`,
              fontSize: 12,
              fontWeight: 500,
              color: C.dim,
              whiteSpace: 'nowrap',
            },
          },
          fallback,
        )
      }
      return h(
        'span',
        { style: { display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 } },
        h(Avatar, { name: label }),
        h(
          'span',
          {
            style: {
              fontSize: 12,
              fontWeight: 560,
              color: label ? C.text : C.dim,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              maxWidth: 84,
            },
          },
          label || fallback,
        ),
      )
    }

    /** 状态胶囊：小圆点 + 文字，带同色浅底。 */
    function StatusPill({ text, color }) {
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            padding: '2px 8px',
            borderRadius: 999,
            fontSize: 11,
            lineHeight: 1.5,
            whiteSpace: 'nowrap',
            color,
            background: `color-mix(in srgb, ${color} 11%, transparent)`,
          },
        },
        h('span', { style: { width: 5, height: 5, borderRadius: '50%', background: color, flex: 'none' } }),
        text,
      )
    }

    /** 列表行外壳：左侧信息区 + 右侧处理人列。 */
    function Row({ children, right, active, overdue, onClick, selected, mixed = false, onSelect, dim, inset = 0, kind = 'card', accent = false, accentColor }) {
      return h(
        'div',
        {
          role: onClick ? 'button' : undefined,
          tabIndex: onClick ? 0 : undefined,
          onClick,
          onKeyDown:
            onClick === undefined
              ? undefined
              : (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onClick()
                  }
                },
          className: 'zt-row',
          'data-active': active ? '1' : undefined,
          'data-overdue': overdue ? '1' : undefined,
          'data-kind': kind,
          style: {
            position: 'relative',
            display: 'flex',
            alignItems: 'flex-start',
            gap: 14,
            width: inset > 0 ? `calc(100% - ${inset}px)` : '100%',
            marginLeft: inset,
            boxSizing: 'border-box',
            padding: kind === 'child' ? '8px 12px' : '11px 14px',
            borderRadius: kind === 'child' ? 9 : 11,
            // 主任务：品牌色浅底 + 淡描边；子任务：中性浅底、无描边 —— 一眼分两层
            border: `1px solid ${kind === 'child' ? 'transparent' : `color-mix(in srgb, ${C.brand} 22%, ${C.line})`}`,
            background:
              kind === 'child'
                ? `color-mix(in srgb, ${C.text} 4%, transparent)`
                : `color-mix(in srgb, ${C.brand} 5%, ${C.layer1})`,
            textAlign: 'left',
            opacity: dim ? 0.62 : 1,
            cursor: onClick ? 'pointer' : 'default',
          },
        },
        overdue || accent
          ? h('span', {
              style: {
                position: 'absolute',
                left: 0,
                top: accent && !overdue ? 11 : 0,
                bottom: accent && !overdue ? 11 : 0,
                width: 3,
                background: overdue ? C.danger : accentColor || C.brand,
                borderTopLeftRadius: overdue ? 11 : 3,
                borderBottomLeftRadius: overdue ? 11 : 3,
              },
            })
          : null,
        onSelect === undefined
          ? null
          : h('input', {
              type: 'checkbox',
              ref: (node) => {
                if (node) node.indeterminate = Boolean(mixed)
              },
              checked: Boolean(selected),
              onClick: (event) => event.stopPropagation(),
              onKeyDown: (event) => event.stopPropagation(),
              onChange: (event) => onSelect(event.target.checked),
              style: { marginTop: 3, flex: 'none', width: 14, height: 14, cursor: 'pointer' },
            }),
        h('span', { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 } }, children),
        right === undefined || right === null
          ? null
          : h(
              'span',
              {
                style: {
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  gap: 6,
                  flex: 'none',
                  width: 108,
                  paddingTop: 1,
                },
              },
              right,
            ),
      )
    }

    /**
     * 竞态守卫：返回一个 `guard()`，调用它可以拿到「本次请求是否仍是最后一次」。
     *
     * 背景：列表 `load()` 依筛选条件重新发请求时，**旧请求可能后返回**，
     * 于是把新筛选的结果覆盖成旧的（用户看到"列表和筛选器对不上"）。
     * 快速切换产品/迭代/状态，或写操作后 `REFRESH.emit()` 同时触发多个页签时最容易出现。
     *
     * 用法（每个 load 里）：
     *   const current = useLatest();
     *   const load = useCallback(async () => {
     *     const isCurrent = current();
     *     const body = await api(...);
     *     if (!isCurrent()) return;   // ← 已经有更新的请求发出，丢弃本次结果
     *     setState({ kind: 'ready', ... });
     *   }, [deps]);
     *
     * 注意 `isCurrent` 必须在 await **之前**取，否则拿到的是自增后的序号，永远不相等。
     */
    function useLatest() {
      const seq = useRef(0)
      return useCallback(() => {
        seq.current += 1
        const mine = seq.current
        return () => seq.current === mine
      }, [])
    }

    /** 多选状态：Set + 便捷方法。 */
    function useSelection() {
      const [ids, setIds] = useState(() => new Set())
      const has = useCallback((id) => ids.has(id), [ids])
      const toggle = useCallback((id, on) => {
        setIds((prev) => {
          const next = new Set(prev)
          if (on) next.add(id)
          else next.delete(id)
          return next
        })
      }, [])
      const replace = useCallback((list) => setIds(new Set(list)), [])
      const clear = useCallback(() => setIds(new Set()), [])
      const setMany = useCallback((list, on) => {
        setIds((previous) => {
          const next = new Set(previous)
          for (const id of list) {
            if (on) next.add(id)
            else next.delete(id)
          }
          return next
        })
      }, [])
      return { ids, list: [...ids], count: ids.size, has, toggle, replace, clear, setMany }
    }

    /** 批量操作条：选中若干行后出现在列表上方。 */
    function SelectionBar({ count, list, shownIds, t, busy, onAction, onSelectAll, onClear }) {
      if (count === 0) return null
      const allPicked = shownIds.length > 0 && shownIds.every((id) => list.includes(id))
      return h(
        'div',
        {
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            padding: '8px 10px',
            borderRadius: 10,
            border: `1px solid color-mix(in srgb, ${C.brand} 30%, transparent)`,
            background: `color-mix(in srgb, ${C.brand} 7%, transparent)`,
            flex: 'none',
          },
        },
        h('span', { style: { fontSize: 12.5, fontWeight: 620, color: C.text } }, fill(t('batch.selected'), { n: count })),
        h(Button, { onClick: () => onSelectAll(allPicked ? [] : shownIds) }, t('batch.selectAll')),
        h('span', { style: { flex: 1 } }),
        h(Button, { disabled: busy, onClick: () => onAction('assign') }, t('batch.assign')),
        h(Button, { disabled: busy, onClick: () => onAction('close') }, t('batch.close')),
        // 批量删除已移除：删除不可逆，属于高危操作，请到禅道网页处理。
        h(Button, { onClick: onClear }, t('batch.clear')),
      )
    }

    /** 批量操作弹窗：指派（edit + assignedTo）/ 关闭（comment）。删除已移除（高危，去禅道做）。 */
    function BatchModal({ kind, action, ids, t, onClose, onDone }) {
      const [values, setValues] = useState({})
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [result, setResult] = useState(null)

      const fields =
        action === 'assign'
          // 批量指派的备注：任务不支持（禅道任务表单无 comment 字段），
          // 所以对任务不给输入框，避免"填了却没写进去"。
          ? [
              { key: 'assignedTo', kind: 'owner', label: t('field.assignee'), required: true },
              ...(kind === 'task' ? [] : [{ key: 'comment', kind: 'textarea', label: t('field.comment') }]),
            ]
          : action === 'close'
            ? kind === 'story'
              ? [
                  { key: 'closedReason', kind: 'select', label: t('field.closedReason'), required: true, options: closeReasonOptions(t) },
                  { key: 'comment', kind: 'textarea', label: t('field.comment') },
                ]
              : [{ key: 'comment', kind: 'textarea', label: t('field.comment') }]
            : []

      const submit = async () => {
        for (const field of fields) {
          if (field.required && String(values[field.key] ?? '').trim() === '') {
            setError(fill(t('act.required'), { field: field.label }))
            return
          }
        }
        setBusy(true)
        setError('')
        try {
          // 走真正的 assign 动作（而不是伪装成 edit）：需求的指派必须经专用
          // /assignTo 才会留下 assigned 历史；伪装成 edit 会让需求"改了处理人但没记录"。
          const body = { kind, ids, action, fields: values }
          const payload = await api('/batch', { method: 'POST', body })
          REFRESH.emit()
          setResult(payload)
          if ((payload?.failed ?? []).length === 0) onDone(payload)
        } catch (caught) {
          setError(caught instanceof Error ? caught.message : String(caught))
        } finally {
          setBusy(false)
        }
      }

      return h(
        Modal,
        { title: fill(t('batch.title'), { n: ids.length }), onClose },
        result === null
          ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
              fields.map((field) =>
                h(FormField, {
                  key: field.key,
                  field,
                  value: values[field.key] ?? '',
                  onChange: (value) => setValues((prev) => ({ ...prev, [field.key]: value })),
                  t,
                }),
              ),
              error === '' ? null : h('div', { style: { fontSize: 12, color: C.danger } }, error),
              h(
                'div',
                { style: { display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 4 } },
                h(Button, { onClick: onClose }, t('act.cancel')),
                h(Button, { disabled: busy, primary: true, onClick: () => void submit() }, busy ? t('batch.running') : t('act.submit')),
              ),
            )
          : h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
              h(
                'div',
                { style: { fontSize: 12.5, color: (result.failed ?? []).length > 0 ? C.danger : C.ok } },
                fill(t('batch.result'), { ok: result.ok ?? 0, n: (result.failed ?? []).length }),
              ),
              (result.failed ?? []).slice(0, 6).map((item) =>
                h('div', { key: `f${item.id}`, style: { fontSize: 11.5, color: C.dim } }, `#${item.id} ${item.error}`),
              ),
              h('div', { style: { display: 'flex', justifyContent: 'flex-end', marginTop: 6 } }, h(Button, { onClick: onClose }, t('panel.close'))),
            ),
      )
    }

    /** 行首编号。 */
    function IdTag({ id }) {
      return h(
        'span',
        { style: { fontSize: 11.5, color: C.dim, flex: 'none', fontVariantNumeric: 'tabular-nums', fontWeight: 500 } },
        `#${id}`,
      )
    }

    /** 行标题。 */
    function Title({ children, size = 13.5, weight = 580, color = C.text }) {
      return h(
        'span',
        {
          className: 'zt-title',
          style: {
            fontSize: size,
            color,
            fontWeight: weight,
            lineHeight: 1.45,
            overflow: 'hidden',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflowWrap: 'anywhere',
          },
        },
        children,
      )
    }

    /** 详情抽屉外壳：标题栏 + 可滚动正文。 */
    /**
     * 详情容器：大尺寸悬浮框（覆盖在列表之上），带遮罩与 Esc 关闭。
     * 四个详情（缺陷 / 任务 / 需求 / 线下）共用，改这里即全部生效。
     */
    function DetailShell({ title, subtitle, onClose, children }) {
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])
      return h(
        // 遮罩：点空白处关闭；z-index 38 让「编辑/写操作」弹窗（Modal 40）仍浮在详情之上。
        'div',
        {
          // 遮罩对读屏隐藏：只是视觉背景，不承载信息。
          role: 'presentation',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 38,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px 28px',
            background: 'rgba(15,20,30,0.34)',
          },
          onClick: onClose,
        },
        // 悬浮框本体：大宽幅 + 自身滚动，内容再长也不会撑破页面。
        h(
          'div',
          {
            /*
             * 无障碍语义：详情页也是一个模态对话框（它同样遮挡背景、支持 Esc 关闭）。
             * `aria-label` 取标题文本；本项目所有 DetailShell 调用点传的都是字符串
             * （模板串或 t()），所以不必做节点归一化。
             */
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': title,
            onClick: (event) => event.stopPropagation(),
            className: 'zt-scroll',
            style: {
              display: 'flex',
              flexDirection: 'column',
              width: 'min(1080px, 94vw)',
              maxHeight: '88vh',
              borderRadius: 16,
              border: `1px solid ${C.line}`,
              background: C.layer1,
              boxShadow: '0 24px 64px rgba(15,23,42,0.26)',
              overflow: 'hidden',
              boxSizing: 'border-box',
            },
          },
          // 标题栏：固定在顶部，不随内容滚动。
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                flex: 'none',
                padding: '13px 18px',
                borderBottom: `1px solid ${C.line}`,
                background: C.layer2,
              },
            },
            h(
              'span',
              { style: { display: 'flex', flexDirection: 'column', gap: 1, flex: 1, minWidth: 0 } },
              h('span', { style: { fontSize: 13, color: C.sub, fontWeight: 600 } }, title),
              subtitle ? h('span', { style: { fontSize: 11.5, color: C.dim } }, subtitle) : null,
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: onClose,
                className: 'zt-chipbtn',
                title: 'Esc',
                style: {
                  font: 'inherit',
                  fontSize: 14,
                  width: 28,
                  height: 28,
                  flex: 'none',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: C.sub,
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  borderRadius: 8,
                },
              },
              '✕',
            ),
          ),
          // 内容区：独立竖向滚动。
          h(
            'div',
            {
              className: 'zt-scroll',
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
                padding: '16px 18px',
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
              },
            },
            children,
          ),
        ),
      )
    }

    /**
     * 详情加载/失败的悬浮占位：与 DetailShell 同样悬浮，加载中不占列表宽度。
     */
    function DetailPlaceholder({ kind, message, onClose, t }) {
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape' && onClose) onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])
      return h(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 38,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px 28px',
            background: 'rgba(15,20,30,0.34)',
          },
          onClick: onClose,
        },
        h(
          'div',
          {
            onClick: (event) => event.stopPropagation(),
            style: {
              width: 'min(1080px, 94vw)',
              borderRadius: 16,
              border: `1px solid ${C.line}`,
              background: C.layer1,
              boxShadow: '0 24px 64px rgba(15,23,42,0.26)',
              overflow: 'hidden',
            },
          },
          h(State, { kind: kind === 'error' ? 'error' : 'loading', message, t }),
        ),
      )
    }

    /** 详情分组：小标题 + 上方细线。 */
    function Section({ title, children }) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        h(
          'span',
          {
            style: {
              fontSize: 11,
              color: C.dim,
              letterSpacing: '0.04em',
              paddingTop: 8,
              borderTop: `1px solid ${C.line}`,
            },
          },
          title,
        ),
        children,
      )
    }

    /** 详情里的长文本块。 */
    function TextBlock({ label, text }) {
      if (text === undefined || text === null || String(text) === '') return null
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
        h('span', { style: { fontSize: 11, color: C.dim, letterSpacing: '0.04em' } }, label),
        h(
          'pre',
          {
            style: {
              margin: 0,
              padding: '10px 12px',
              borderRadius: 9,
              background: C.layer2,
              border: `1px solid ${C.line}`,
              fontSize: 12,
              lineHeight: 1.7,
              color: C.text,
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              fontFamily: 'inherit',
            },
          },
          String(text),
        ),
      )
    }

    /** 小徽章。 */
    function Badge({ children, color }) {
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '1px 7px',
            borderRadius: 999,
            fontSize: 11,
            lineHeight: 1.6,
            whiteSpace: 'nowrap',
            color: color || C.sub,
            border: `1px solid ${color ? `color-mix(in srgb, ${color} 35%, transparent)` : C.line}`,
            background: color ? `color-mix(in srgb, ${color} 8%, transparent)` : 'transparent',
          },
        },
        children,
      )
    }

    /** 通用按钮。 */
    function Button({ children, onClick, disabled, primary }) {
      return h(
        'button',
        {
          type: 'button',
          onClick,
          disabled,
          className: 'zt-chipbtn',
          style: {
            font: 'inherit',
            fontSize: 12,
            fontWeight: 520,
            lineHeight: 1.6,
            padding: '4px 12px',
            borderRadius: 8,
            cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.45 : 1,
            color: primary ? 'var(--dsw-alias-label-primary-foreground, #fff)' : C.text,
            background: primary ? C.brand : C.layer1,
            border: primary ? '1px solid transparent' : `1px solid ${C.line}`,
          },
        },
        children,
      )
    }

    /**
     * 三段式视图切换器：看板 / 平铺 / 分组。
     *
     * 为什么不做成一个"循环切换"的按钮（像原先的布尔那样）：三个选项循环时，
     * 用户看不出"还有几种、现在是第几种"。分段控件把选项**全摆出来**，
     * 一眼就知道有哪些、当前在哪个。
     */
    function ViewModeSwitch({ value, onChange, t }) {
      const modes = [
        { id: 'board', label: t('group.byKind') },
        { id: 'list', label: t('group.byRisk') },
        { id: 'grouped', label: t('group.byStatus') },
      ]
      return h(
        'div',
        {
          role: 'radiogroup',
          'aria-label': t('group.switch'),
          style: { display: 'inline-flex', flex: 'none', padding: 2, borderRadius: 9, background: C.layer2, border: `1px solid ${C.line}` },
        },
        modes.map((mode) =>
          h(
            'button',
            {
              key: mode.id,
              type: 'button',
              role: 'radio',
              'aria-checked': value === mode.id,
              className: 'zt-chipbtn',
              onClick: () => onChange(mode.id),
              style: {
                font: 'inherit',
                fontSize: 12,
                lineHeight: 1.6,
                padding: '3px 10px',
                borderRadius: 7,
                border: 'none',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                fontWeight: value === mode.id ? 620 : 500,
                color: value === mode.id ? C.text : C.sub,
                background: value === mode.id ? C.layer1 : 'transparent',
                boxShadow: value === mode.id ? '0 1px 2px rgba(15,23,42,.10)' : 'none',
              },
            },
            mode.label,
          ),
        ),
      )
    }

    /** 下拉选择。 */
    function Select({ value, onChange, options, width }) {
      return h(
        'select',
        {
          value,
          onChange: (event) => onChange(event.target.value),
          style: {
            font: 'inherit',
            fontSize: 12,
            padding: '4px 8px',
            minWidth: width ?? 120,
            maxWidth: 280,
            color: C.text,
            background: C.layer1,
            border: `1px solid ${C.line}`,
            borderRadius: 8,
            outline: 'none',
            cursor: 'pointer',
          },
        },
        options.map((option) => h('option', { key: String(option.value), value: option.value }, option.label)),
      )
    }

    /** 空态 / 加载 / 错误 三态展示。 */
    function State({ kind, message, onRetry, action, t }) {
      // 空态允许调用方给出更具体的解释（例如"没有指派给你的缺陷"），避免看起来像加载失败。
      const text =
        kind === 'loading'
          ? t('panel.loading')
          : kind === 'error'
            ? `${t('panel.error')}：${message ?? ''}`
            : String(message ?? '') !== ''
              ? String(message)
              : t('panel.empty')
      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: '48px 16px',
            color: C.sub,
            fontSize: 12.5,
          },
        },
        kind === 'loading'
          ? h('span', {
              style: {
                width: 18,
                height: 18,
                borderRadius: '50%',
                border: `2px solid ${C.line}`,
                borderTopColor: C.brand,
              },
            })
          : h(
              'span',
              {
                style: {
                  width: 34,
                  height: 34,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 10,
                  border: `1px dashed ${C.line}`,
                  color: C.dim,
                  fontSize: 15,
                },
              },
              kind === 'error' ? '!' : '∅',
            ),
        h('div', null, text),
        kind === 'error' && onRetry ? h(Button, { onClick: onRetry }, t('panel.retry')) : null,
        // 空态可以带一个"换个范围看看"的出口，避免用户以为功能坏了。
        kind !== 'error' ? action ?? null : null,
      )
    }

    /** 列表加载骨架：几条带微光的占位行，避免加载时整块空白。 */
    function SkeletonRows({ count = 5 }) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        Array.from({ length: count }).map((_unused, index) =>
          h(
            'div',
            {
              key: `sk${index}`,
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: 9,
                padding: '12px 14px',
                borderRadius: 11,
                border: `1px solid ${C.line}`,
                background: C.layer1,
              },
            },
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
              h('span', { className: 'zt-skel', style: { width: 34, height: 12 } }),
              h('span', { className: 'zt-skel', style: { flex: 1, height: 13, maxWidth: 380 } }),
            ),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('span', { className: 'zt-skel', style: { width: 62, height: 18, borderRadius: 999 } }),
              h('span', { className: 'zt-skel', style: { width: 48, height: 18, borderRadius: 999 } }),
              h('span', { className: 'zt-skel', style: { width: 40, height: 18, borderRadius: 999 } }),
            ),
            h('span', { className: 'zt-skel', style: { width: '46%', height: 10 } }),
          ),
        ),
      )
    }

    /** 全局搜索框：回车搜索缺陷 / 任务 / 需求，点结果跳到对应页签并打开详情。 */
    function SearchBox({ t, onPick }) {
      const [keyword, setKeyword] = useState('')
      const [state, setState] = useState({ kind: 'idle' })
      const [open, setOpen] = useState(false)
      const inputRef = useRef(null)
      const boxRef = useRef(null)
      /**
       * 竞态守卫。**搜索这里尤其需要**：实测单次搜索就要 17–61 秒
       * （慢在禅道服务端的全文检索，不是本插件），耗时极差有 40 秒以上。
       *
       * 没有它时：用户搜「测试」（61 秒才回），等不及又搜「登录」（17 秒就回），
       * 界面先显示「登录」的结果，随后**被迟到的「测试」结果覆盖** ——
       * 用户看到的与刚输入的完全不符，且没有任何提示。
       * 这不是"快速连搜才触发"的边界情况，而是必然发生。
       */
      const latest = useLatest()

      // Ctrl+K 聚焦搜索框（面板可见时生效）。
      useEffect(() => {
        const onKey = (event) => {
          if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'k') {
            event.preventDefault()
            inputRef.current?.focus()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [])

      // 点空白处收起结果面板。
      useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false)
        }
        window.addEventListener('mousedown', onDown)
        return () => window.removeEventListener('mousedown', onDown)
      }, [open])

      const run = useCallback(async () => {
        const needle = keyword.trim()
        if (needle === '') {
          setState({ kind: 'idle' })
          return
        }
        // ⚠️ isCurrent 必须在 await **之前**取。放后面拿到的是自增后的序号，永远不相等。
        const isCurrent = latest()
        setState({ kind: 'loading' })
        setOpen(true)
        try {
          const body = await api(`/search?keyword=${encodeURIComponent(needle)}&limit=6`)
          // 已有更新的搜索发出 → 丢弃本次结果，避免旧响应覆盖新结果。
          if (!isCurrent()) return
          setState({ kind: 'ready', ...body })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [keyword])

      const groups = state.kind === 'ready'
        ? [
            { kind: 'bug', label: t('search.bugs'), items: state.bugs ?? [], pick: (item) => item.title, owner: (item) => item.ownerName },
            { kind: 'task', label: t('search.tasks'), items: state.tasks ?? [], pick: (item) => item.name, owner: (item) => item.assignedToName },
            { kind: 'story', label: t('search.stories'), items: state.stories ?? [], pick: (item) => item.title, owner: (item) => item.assignedToName },
          ]
        : []

      return h(
        'span',
        { ref: boxRef, style: { position: 'relative', display: 'inline-flex' } },
        h(
          'span',
          {
            style: {
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              height: 30,
              padding: '0 9px',
              borderRadius: 9,
              border: `1px solid ${C.line}`,
              background: C.layer1,
              width: 232,
            },
          },
          h('span', { style: { fontSize: 12.5, color: C.dim } }, '⌕'),
          h('input', {
            ref: inputRef,
            value: keyword,
            placeholder: t('search.placeholder'),
            onChange: (event) => {
              setKeyword(event.target.value)
              if (event.target.value.trim() === '') {
                setState({ kind: 'idle' })
                setOpen(false)
              }
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void run()
              } else if (event.key === 'Escape') {
                setOpen(false)
              }
            },
            style: { flex: 1, minWidth: 0, font: 'inherit', fontSize: 12.5, border: 'none', outline: 'none', background: 'transparent', color: C.text },
          }),
          keyword.trim() === '' ? h('span', { style: { fontSize: 10.5, color: C.dim, flex: 'none' } }, t('search.shortcut')) : null,
        ),
        open
          ? h(
              'div',
              {
                className: 'zt-scroll',
                style: {
                  position: 'absolute',
                  top: 36,
                  right: 0,
                  width: 460,
                  maxHeight: 420,
                  overflow: 'auto',
                  zIndex: 40,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  borderRadius: 12,
                  border: `1px solid ${C.line}`,
                  background: C.layer1,
                  boxShadow: '0 12px 32px rgba(15,23,42,.16)',
                },
              },
              state.kind === 'loading'
                ? h('span', { style: { fontSize: 12, color: C.dim, padding: '8px 4px' } }, t('search.searching'))
                : state.kind === 'error'
                  ? h('span', { style: { fontSize: 12, color: C.danger, padding: '8px 4px' } }, `${t('panel.error')}：${state.message}`)
                  : state.kind === 'ready' && groups.every((group) => group.items.length === 0)
                    ? h('span', { style: { fontSize: 12, color: C.dim, padding: '8px 4px' } }, t('search.empty'))
                    : state.kind === 'ready'
                      ? groups
                          .filter((group) => group.items.length > 0)
                          .map((group) =>
                            h(
                              'div',
                              { key: group.kind, style: { display: 'flex', flexDirection: 'column', gap: 2 } },
                              h('span', { style: { fontSize: 11, color: C.dim, letterSpacing: '0.04em', padding: '2px 4px' } }, group.label),
                              group.items.map((item) =>
                                h(
                                  'button',
                                  {
                                    key: `${group.kind}${item.id}`,
                                    type: 'button',
                                    className: 'zt-row',
                                    onClick: () => {
                                      setOpen(false)
                                      onPick({ kind: group.kind, id: item.id })
                                    },
                                    style: {
                                      font: 'inherit',
                                      textAlign: 'left',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 8,
                                      padding: '6px 8px',
                                      borderRadius: 8,
                                      border: 'none',
                                      background: 'transparent',
                                      color: C.text,
                                      cursor: 'pointer',
                                    },
                                  },
                                  h(IdTag, { id: item.id }),
                                  h('span', { style: { flex: 1, minWidth: 0, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(group.pick(item) ?? '')),
                                  h('span', { style: { fontSize: 11, color: C.dim, flex: 'none' } }, String(group.owner(item) ?? '')),
                                ),
                              ),
                            ),
                          )
                      : h('span', { style: { fontSize: 12, color: C.dim, padding: '8px 4px' } }, t('search.hint')),
            )
          : null,
      )
    }

    /** 一行键值。 */
    function Field({ label, children }) {
      return h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '76px minmax(0, 1fr)', gap: 10, fontSize: 12.5, lineHeight: 1.65 } },
        h('span', { style: { color: C.dim } }, label),
        h('span', { style: { color: C.text, overflowWrap: 'anywhere' } }, children),
      )
    }

    /** 动态里单个动作的配色：完成类绿、关闭/删除灰、其余品牌色。 */
    function actionTone(code) {
      if (code === 'resolved' || code === 'finished' || code === 'confirmed') return C.ok
      if (code === 'closed' || code === 'deleted') return C.sub
      if (code === 'activated' || code === 'started' || code === 'resumed') return C.warn
      return C.brand
    }

    /** 动态时间线的一条：左侧圆点与竖线，右侧动作、人、时间、备注、附件。 */
    function TimelineRow({ item, last, t }) {
      const tone = actionTone(item.code)
      const files = Array.isArray(item.files) ? item.files : []
      const children = [
        h(
          'span',
          { key: 'head', style: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' } },
          h('span', { style: { fontSize: 12, fontWeight: 600, color: C.text } }, item.text || item.code || '—'),
          // 目标对象名（如「关联构建」的构建号）：没有它这条动态等于没说。
          item.detail ? h('span', { style: { fontSize: 11.5, color: C.sub } }, item.detail) : null,
          item.actorName ? h('span', { style: { fontSize: 11.5, color: C.sub } }, item.actorName) : null,
          h('span', { style: { fontSize: 11, color: C.dim, marginLeft: 'auto' } }, item.date || ''),
        ),
      ]
      if (item.comment) {
        children.push(
          h(
            'span',
            {
              key: 'comment',
              style: {
                fontSize: 12,
                lineHeight: 1.65,
                color: C.sub,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
                padding: '6px 9px',
                borderRadius: 8,
                background: C.layer2,
                border: `1px solid ${C.line}`,
              },
            },
            item.comment,
          ),
        )
      }
      if (files.length > 0) {
        children.push(
          h(
            'span',
            { key: 'files', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5, color: C.dim } },
            h('span', null, t('detail.attachments')),
            files.map((file) =>
              h(
                'span',
                {
                  key: file.id,
                  title: file.title,
                  style: {
                    padding: '1px 7px',
                    borderRadius: 6,
                    background: C.layer2,
                    border: `1px solid ${C.line}`,
                    color: C.sub,
                    maxWidth: 170,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                file.title || `#${file.id}`,
              ),
            ),
          ),
        )
      }
      // 动态评论里也可能贴了截图，和重现步骤一样单独渲染（label 为空，不再重复"步骤截图"标题）。
      const commentImages = Array.isArray(item.commentImages) ? item.commentImages : []
      if (commentImages.length > 0) {
        children.push(h(StepImages, { key: 'images', images: commentImages, t, label: null, compact: true }))
      }
      return h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '12px minmax(0, 1fr)', gap: 10 } },
        h(
          'span',
          { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: 5 } },
          h('span', { style: { width: 7, height: 7, borderRadius: 99, background: tone, flex: 'none' } }),
          last ? null : h('span', { style: { flex: 1, width: 1, background: C.line, marginTop: 3 } }),
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 5, paddingBottom: last ? 0 : 12, minWidth: 0 } },
          children,
        ),
      )
    }

    /** 详情里的历史动态（禅道详情接口返回的 actions）。 */
    function Timeline({ actions, t }) {
      const list = Array.isArray(actions) ? actions : []
      if (list.length === 0) {
        return h(
          Section,
          { title: t('detail.history') },
          h('span', { style: { fontSize: 12, color: C.dim } }, t('detail.noHistory')),
        )
      }
      return h(
        Section,
        { title: t('detail.history') },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 0 } },
          list.map((item, index) =>
            h(TimelineRow, { key: item.id === undefined ? `a${index}` : `a${item.id}`, item, last: index === list.length - 1, t }),
          ),
        ),
      )
    }

    // ---- 写操作（解决 / 关闭 / 激活 / 编辑 / 删除 / 新建） ----

    /**
     * 写操作成功后广播刷新：动作按钮在详情抽屉里，层级较深，用事件通知各页签重新拉数据。
     */
    // 客户端 uiWorkspace 服务句柄：apply 时取一次；取不到时「转为会话」降级为复制到剪贴板。
    let UI_WORKSPACE = null

    // ==================== 会话状态联动（P1-3） ====================
    //
    // 目标：回答"这条 Bug 的 AI 处理到哪了"。
    //
    // 面板此前只有**单向** startSession——创建完就断了，既不知道新会话 id，
    // 也读不回它的状态。这里补上后半段：① 存关联 ② 读实时状态 ③ 渲染到卡片。
    //
    // 状态语义直接对齐 DSH 自己的三份快照（`uiSession.sessionStatus` 的
    // running / pendingInteraction / completionUnread + `sessions.list` 的
    // retainedBy / 归档集），不自造一套。
    //
    // 最重要的一条约定：**绝不把"不 running"当成"已完成"**。
    // running 只是"此刻没有 turn 在跑"，手动停止 / 报错 / 截断 / 跑完待验收
    // 在它上面长得一模一样。所以我们只区分"有没有 completionUnread 提醒"，
    // 其余一律收敛为"已结束"，绝不替用户宣布"AI 干完了"。

    /** 宿主服务句柄（apply 时取一次）。取不到就整体降级为"没有会话状态"。 */
    let SESSIONS = null
    let UI_SESSION = null
    let WORKSPACES = null
    /**
     * apply 收到的 Cordis 上下文。
     *
     * 为什么要存下来：查服务要用 `ctx.get(name)`，而 `ctx` 是 apply 的**参数**，
     * 模块级函数拿不到它。原先写成"`lookupService` 里直接用 `ctx`"是引用未定义标识符
     * （在严格模式下 ReferenceError，被 catch 吞掉后表现为"服务永远取不到"——
     * 一个查起来很费劲的静默失效）。
     */
    let HOST_CTX = null

    /**
     * 取宿主服务。**任何异常/缺失都返回 null**。
     *
     * 为什么不写进 `inject`：写进去就等于"这些插件不在就不激活本面板"。
     * 但会话联动是**增强**——精简宿主（或还没装上 session 控制器时）里，
     * 面板本身必须照常可用。所以按"取得到就用、取不到就降级"处理。
     */
    function lookupService(name) {
      try {
        // `ctx.get(name)` 默认 strict=true：**提供该服务的 fiber 还没进入 ACTIVE
        // 状态时一律返回 undefined**。而本插件在 apply 时取一次句柄，那一刻
        // uiWorkspace 这类注射依赖很多的服务很可能还在 pending，于是取到 null
        // 并被永久缓存 —— 症状就是"当前环境无法新建会话"，且永远好不了。
        //
        // 所以这里加一次非 strict 兜底：服务实例已经 provide 出来就用它，
        // 不再因为"激活时序"被判为不存在。
        const strict = HOST_CTX?.get?.(name)
        if (strict !== undefined && strict !== null) return strict
        return HOST_CTX?.get?.(name, false) ?? null
      } catch {
        return null
      }
    }

    /**
     * 重新解析全部宿主服务句柄。
     *
     * ⚠️ **不能只在 apply 里取一次。** 它依赖别的插件先激活，而激活顺序由
     * 宿主的插件图决定 —— 取早了就是 null，且永久失效。所以凡是"要用之前"
     * 都再绑一次：弹窗打开时、点「创建会话」时。
     */
    function bindServiceHandles() {
      UI_WORKSPACE = lookupService('uiWorkspace')
      SESSIONS = lookupService('sessions')
      UI_SESSION = lookupService('uiSession')
      WORKSPACES = lookupService('workspaces')
    }

    /** 服务句柄状态的一行摘要，用于把失败原因**显示给用户**而不是只写日志。 */
    function describeServiceHandles() {
      const flag = (value) => (value === null || value === undefined ? '缺失' : '就绪')
      return 'uiWorkspace=' + flag(UI_WORKSPACE)
        + ' workspaces=' + flag(WORKSPACES)
        + ' sessions=' + flag(SESSIONS)
        + ' uiSession=' + flag(UI_SESSION)
    }

    /** 状态优先级：数据本身还是渲染用（越小越靠前）。 */
    const LIVE_STATE_RANK = { ask: 0, running: 1, done: 2, ended: 3, archived: 4 }

    /**
     * 排序权重：把「**等你决策**」的工作项提到最前。
     *
     * 刻意**只**抬 `ask`，不抬 `running`：`running` 是"AI 正在干，还没轮到我"，
     * 把它也提前会让一屏都是"进行中"，反而稀释掉真正等我动手的条目；
     * 而 `ask` 的含义就是"球在我这边"。
     *
     * ⚠️ 本函数只作为排序的**第一关键字**，返回 0 的排前面、其余仍完全沿用
     * 原有的风险排序，不改变任何条目之间的既有相对顺序。
     *
     * @param {object|undefined} live - 该工作项的实时状态（可能不存在）。
     * @returns {number} 0 = 等你决策；1 = 其余一切（保持原序）。
     */
    function liveSortWeight(live) {
      return live?.state === 'ask' ? 0 : 1
    }

    /** 交互类型 → 细分文案键。DSH 把"等用户"分成这三类。 */
    const ASK_KIND_KEYS = {
      approval: 'live.ask.approval',
      'plan-review': 'live.ask.planReview',
      question: 'live.ask.question',
    }

    /** 状态 → 文案键。 */
    const LIVE_STATE_KEYS = {
      ask: 'live.ask',
      running: 'live.running',
      done: 'live.done',
      ended: 'live.ended',
      archived: 'live.archived',
    }

    /** 状态 → 颜色。ask/done 需要用户动作，用暖色；running 用品牌色；结束/归档用中性色。 */
    const LIVE_STATE_COLORS = {
      ask: 'var(--dsw-alias-warning, #d68b00)',
      running: null, // 运行时取 C.brand
      done: 'var(--dsw-alias-success, #2ea043)',
      ended: null, // 中性
      archived: null,
    }

    /**
     * 由若干快照事实解析状态。**这是唯一的判定点**（渲染与排序都读它的结果）。
     *
     * 优先级依据"用户此刻该做什么"：等我决策 > 正在跑 > 跑完待看 > 已结束 > 已归档。
     * 归档排在最后但**不被前几项覆盖**：一个已归档的会话不该再报"处理中"催用户。
     *
     * @param {object} facts - { running, pendingInteraction, completionUnread, archived }。
     * @returns {'ask'|'running'|'done'|'ended'|'archived'}
     */
    function resolveLiveState(facts = {}) {
      // 归档是生命周期事实，比运行态更根本。
      // （DSH 归档时会拒绝归档正在跑的会话，两者本不该同时为真；真撞上时以归档为准，
      //   避免给一个已经收起来的会话报"处理中"。）
      if (facts.archived === true) return 'archived'
      const pending = facts.pendingInteraction
      if (pending && typeof pending === 'object' && typeof pending.kind === 'string' && pending.kind !== '') {
        return 'ask'
      }
      if (facts.running === true) return 'running'
      if (facts.completionUnread === true) return 'done'
      return 'ended'
    }

    /**
     * 从 Map / 普通对象里读一条值（两种形状都认）。
     *
     * `uiSession.sessionStatus` 是 `ReadonlyMap`（`.get`），`sessions.list` 的
     * `byId` 是普通对象（`[id]`）。调用处不该各写一遍 `instanceof Map`。
     */
    function readFrom(source, id) {
      if (source === undefined || source === null) return null
      try {
        if (typeof source.get === 'function') return source.get(id) ?? null
        if (typeof source === 'object') return source[id] ?? null
      } catch {
        // 宿主实现变了/拿到非预期形状：不能让整个面板崩。
        return null
      }
      return null
    }

    /** 归档集合判定（数组 / Set / 对象三种都可能）。 */
    function isArchived(archivedIds, id) {
      if (archivedIds === undefined || archivedIds === null) return false
      try {
        if (typeof archivedIds.has === 'function') return archivedIds.has(id) === true
        if (Array.isArray(archivedIds)) return archivedIds.includes(id)
        if (typeof archivedIds === 'object') return archivedIds[id] === true
      } catch {
        return false
      }
      return false
    }

    /**
     * 解析某会话的实时状态。
     * @param {object} snapshot - { statuses, byId, archivedIds }（都可缺失）。
     * @param {string} sessionId - 目标会话。
     * @returns {{state: string, pendingKind: string, running: boolean}|null} 无信息时 null。
     */
    function resolveSessionState(snapshot, sessionId) {
      const id = String(sessionId ?? '')
      if (id === '') return null
      const status = readFrom(snapshot?.statuses, id)
      const row = readFrom(snapshot?.byId, id)
      // 两份快照都查不到这条会话：多半已被删除。返回 ended 会让用户以为
      // 它好好结束了——所以返回 null，由调用方决定不渲染徽标。
      if (status === null && row === null) return null
      const pendingInteraction = status?.pendingInteraction ?? null
      const facts = {
        running: status?.running === true || row?.running === true,
        pendingInteraction,
        completionUnread: status?.completionUnread === true,
        archived: isArchived(snapshot?.archivedIds, id),
      }
      const state = resolveLiveState(facts)
      return {
        state,
        pendingKind: state === 'ask' ? String(pendingInteraction?.kind ?? '') : '',
        running: facts.running,
      }
    }

    /**
     * 读一次宿主提供的全部"会话状态原料"。
     *
     * 全部走 `getSnapshot()`（同步、无副作用），**不轮询**——
     * `uiSession.sessionStatus` 与 `sessions.list` 都提供 `subscribe`，
     * 由 `useLiveSessionStates` 订阅变化后重读。
     *
     * @returns {{statuses: any, byId: any, archivedIds: any, available: boolean}}
     */
    function readSessionSnapshot() {
      const empty = { statuses: null, byId: null, archivedIds: null, available: false }
      if (UI_SESSION === null && SESSIONS === null) return empty
      try {
        // 全部走 readServiceChild：服务对象是 cordis 的 traceable 代理，
        // 直接取属性可能被重定向成「未在 inject 声明的复合属性」而抛错。
        // 这层 try 是第二道保险（readServiceChild 内部已兜）。
        const statusHandle = readServiceChild(UI_SESSION, 'sessionStatus')
        const statuses = statusHandle && typeof statusHandle.getSnapshot === 'function'
          ? statusHandle.getSnapshot()
          : null
        const listHandle = readServiceChild(SESSIONS, 'list')
        const list = listHandle && typeof listHandle.getSnapshot === 'function' ? listHandle.getSnapshot() : null
        // 归档集：DSH 把它放在工作区视图的 rowState 里（`archivedSessionIds`），
        // 不是 sessions 服务上的字段。取不到就是空集（不归档任何会话），
        // 后果仅仅是归档中的会话显示成"已结束"，不影响正确性。
        // 注：WORKSPACES 目前恒为 null（未接线），此处保留结构以便将来接入。
        const rowState = readServiceChild(WORKSPACES, 'sessionRowState')
        const archivedIds = rowState && typeof rowState.getSnapshot === 'function'
          ? (rowState.getSnapshot()?.archivedSessionIds ?? null)
          : null
        return { statuses, byId: list?.byId ?? null, archivedIds, available: true }
      } catch {
        return empty
      }
    }

    /**
     * 订阅会话状态 + 重新解析关联表 → 返回 `{ [工作项key]: live }`。
     *
     * 为什么订阅而不是轮询：ai 状态是秒级变化的，轮询要么太慢（看不到"等你决策"）
     * 要么太费。DSH 两个 store 都给了 subscribe，直接跟着推。
     *
     * @param {object[]} links - `session_links` 的返回（每项含 key / sessionId）。
     * @returns {Record<string, {state: string, pendingKind: string, running: boolean, sessionId: string}>}
     */
    /**
     * 安全读取宿主服务上的某个「子属性」（如 `uiSession.sessionStatus`）。
     *
     * ⚠️ **不能直接写 `service.sub`。** DSH 0.3.0 起，服务对象是 cordis 的
     * traceable 代理：读取属性时若该服务声明了 `associate`（`uiSession` 就是），
     * 会把它**重定向**成对复合属性 `uiSession.sessionStatus` 的访问
     * （cordis `createTraceable` 的 get 陷阱）。而复合属性**必须在插件
     * 的 inject 里声明过**，否则抛
     * `cannot get property "uiSession.sessionStatus" without inject`。
     *
     * 我们不把 uiSession 等写进 inject：它们是**增强**，写进去就意味着
     * 「宿主没装这些插件时本面板不激活」。所以按"取得到就用、取不到就降级"处理，
     * 并且**必须把这次访问包在 try 里** —— 它可能在代理层抛错。
     *
     * 这条踩坑记录来自真实故障（2026-12-17 升级 0.3.0-rc.3 后面板白屏）：
     * 原先 `for (const handle of [UI_SESSION?.sessionStatus, ...])` 写在
     * useEffect 顶层、try 之外，一抛错就整个 main slot 崩掉。
     *
     * @param {object|null} service - `lookupService()` 拿到的句柄（可能为 null）。
     * @param {string} name - 子属性名。
     * @returns {any} 子属性值；服务缺失、访问被拒或抛错时一律返回 null。
     */
    function readServiceChild(service, name) {
      if (service === null || service === undefined) return null
      try {
        const value = service[name]
        return value === undefined ? null : value
      } catch {
        // 服务未在 inject 声明 → cordis 代理抛错。降级为"没有这个能力"。
        return null
      }
    }

    function useLiveSessionStates(links) {
      const [tick, setTick] = useState(0)
      const latest = useLatest()
      useEffect(() => {
        // 两个订阅一起挂；任一变化都重算。
        const unsubscribers = []
        const bump = () => {
          if (latest()) setTick((n) => n + 1)
        }
        // ⚠️ 取句柄时必须走 readServiceChild：直接写 `UI_SESSION?.sessionStatus`
        // 会在 SESSION 非空但属性被代理拒绝时抛错，而这行原先在 try 之外。
        const handles = [
          readServiceChild(UI_SESSION, 'sessionStatus'),
          readServiceChild(SESSIONS, 'list'),
        ]
        for (const handle of handles) {
          if (handle && typeof handle.subscribe === 'function') {
            try {
              const dispose = handle.subscribe(bump)
              if (typeof dispose === 'function') unsubscribers.push(dispose)
            } catch {
              // 订阅失败：退化为"只在 links 变化时重算"，不报错。
            }
          }
        }
        return () => {
          for (const dispose of unsubscribers) {
            try {
              dispose()
            } catch {
              /* 清理失败不影响其他订阅 */
            }
          }
        }
      }, [latest])

      // tick 是重算的触发源：宿主推来变化 → tick+1 → 这里重读快照。
      // 没有订阅能力时 tick 恒为 0，等价于"每次 links 变化才算一次"，依然是可用的。
      return useMemo(() => {
        const snapshot = readSessionSnapshot()
        const out = {}
        for (const link of Array.isArray(links) ? links : []) {
          const key = String(link?.key ?? '')
          if (key === '') continue
          const resolved = resolveSessionState(snapshot, link?.sessionId)
          // 解析不出来（会话已被删除）就不放进表：卡片因此不会显示一个骗人的状态。
          if (resolved === null) continue
          out[key] = { ...resolved, sessionId: String(link?.sessionId ?? '') }
        }
        return out
        // tick 刻意在依赖里：它是"宿主状态变了"的唯一信号。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [links, tick])
    }

    /**
     * 会话状态徽标。**没有关联会话时不渲染**——不给每条都加噪音。
     *
     * @param {object} props - { live, t, compact }。
     */
    function LiveBadge({ live, t, compact }) {
      if (!live || typeof live.state !== 'string') return null
      const label = live.state === 'ask' && ASK_KIND_KEYS[live.pendingKind]
        ? t(ASK_KIND_KEYS[live.pendingKind])
        : t(LIVE_STATE_KEYS[live.state] ?? 'live.ended')
      const color = LIVE_STATE_COLORS[live.state] ?? null
      const tone = color ?? C.brand
      // running 用呼吸动画点（"还在动"），ask 用同一个点但配暖色 + 更实的底
      // （"要我动手了"）。结束/归档不带动画——它们不需要吸引注意力。
      const animated = live.state === 'ask' || live.state === 'running'
      return h(
        'span',
        {
          className: animated ? 'zt-live' : undefined,
          title: label,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            flex: 'none',
            padding: compact ? '1px 6px' : '2px 8px',
            borderRadius: 999,
            fontSize: compact ? 10.5 : 11,
            fontWeight: 600,
            lineHeight: 1.5,
            whiteSpace: 'nowrap',
            color: tone,
            background: `color-mix(in srgb, ${tone} ${live.state === 'ask' ? 16 : 10}%, transparent)`,
            border: `1px solid color-mix(in srgb, ${tone} ${live.state === 'ask' ? 42 : 26}%, transparent)`,
          },
        },
        h('span', {
          'aria-hidden': 'true',
          style: {
            width: 6,
            height: 6,
            borderRadius: 999,
            flex: 'none',
            background: tone,
            animation: animated ? 'zt-live-pulse 1.4s ease-in-out infinite' : undefined,
          },
        }),
        label,
      )
    }

    // ==================== 浮层窗口模式（P1-2） ====================
    //
    // 痛点：`main` 是 **keyed** 槽位，同一时刻只渲染一个。所以"选中工作台"必然
    // 把对话顶掉——用户想边看工作台边跟 AI 对话就不可能。
    //
    // 解法：把工作台做成 `shell.overlay`（**list** 槽位，浮在全应用之上、
    // 且空白处点击穿透），需要时把主区域**还给对话**。
    //
    // ⚠️ 单实例不变量（这是本批次最容易做错的地方）：
    //   浮层与 `main` 若同时挂载，两边会**各自拉一遍数据**（重复请求 + 状态不一致）。
    //   所以这里用**一个**共享布尔量 `FLOAT.open` 决定谁渲染：
    //     - 浮层打开时，`main` 的注册点渲染 `null`（即使宿主仍选中我们）；
    //     - `main` 一挂载就强制关掉浮层（"从侧栏点进来 = 固定到主区域"）。
    //   两者合起来保证任何时刻**只有一个**面板实例存在，与宿主是否成功
    //   取消选中无关（`ctx.layout` 取不到时也成立）。

    /** 浮层在 `shell.overlay` 里的条目 id 与顺序。 */
    const FLOAT_ID = 'personal-workbench.float'
    const FLOAT_ORDER = 15

    /**
     * 打开浮层，并**尽力**把主区域还给对话。
     *
     * 为什么要顺手切主区域：如果宿主此刻仍"选中"着我们的主面板，
     * 那它其实被 `floating ? null` 挡住了（用户会看到一片空白）。
     * 让主区域回到对话，浮层才有"浮在对话之上"的意义。
     *
     * 失败不影响浮层打开（`layout` 可能不存在）：那时主区域仍是我们的空位，
     * 但用户左键点侧栏图标即可恢复——见 `ZentaoIcon` 的左键处理。
     */
    function openFloat() {
      const layout = lookupService('layout')
      try {
        layout?.selectPanel?.(null)
      } catch {
        /* 取不到 layout 或它拒绝切换：浮层照开，主区域靠左键恢复 */
      }
      FLOAT.set(true)
    }

    /** 浮层开合状态。模块级单例 + 订阅，让两个注册点读到同一个值。 */
    const FLOAT = {
      open: false,
      listeners: new Set(),
      set(open) {
        const next = open === true
        if (next === FLOAT.open) return
        FLOAT.open = next
        for (const listener of [...FLOAT.listeners]) listener()
      },
      subscribe(listener) {
        FLOAT.listeners.add(listener)
        return () => FLOAT.listeners.delete(listener)
      },
    }

    /** 订阅浮层开合状态（两个注册点共用，保证不会各持一份而错位）。 */
    function useFloatOpen() {
      const [open, setOpen] = useState(FLOAT.open)
      useEffect(() => FLOAT.subscribe(() => setOpen(FLOAT.open)), [])
      return open
    }

    /** 浮层默认位置与最小尺寸；窄屏不用这些值（走全屏）。 */
    const FLOAT_MIN_WIDTH = 320
    const FLOAT_MIN_HEIGHT = 240
    /** 视口窄于此时浮层退化为全屏（手机上拖动/缩放没有意义）。 */
    const FLOAT_STACK_BREAKPOINT = 768

    /**
     * 浮层**内容**的最小尺寸——"再小就让整窗外层滚动，而不是把内容裁掉"的下限。
     *
     * 为什么必须有它：面板根是一个"应用外壳"（`height:100%` + `minHeight:0` +
     * `overflow:hidden`，头部/工具条/KPI/图示固定高度，只有列表**内部**滚动）。
     * 它会被**恰好**缩到外层滚动容器的大小，于是外层**永远没有可滚动的溢出**——
     * 窗口拉小后固定区之外的内容被直接裁掉：列表高度归零，而且**没有任何滚动条**
     * 能把它们找回来（用户实测到的"调整浮层大小后没有上下/左右滚动条"）。
     *
     * 修法：下限**不能**写在面板自己身上（那会破坏列表内部滚动与头部吸顶），
     * 要写在面板外面加的一层"中间层"上。窗口大于下限时该层等于窗口、
     * 面板照常内部滚动；窗口小于下限时该层撑住内容高度/宽度，外层容器就真的
     * 产生上下与左右滚动条。
     *
     * ⚠️ 试过但**不可行**：中间层写 `minHeight:'min-content'`（也试过 `fit-content`、
     * 以及把 `min-content` 挪到面板自己身上）。面板的 `height:100%` + 各级 `min-height:0`
     * 会把 min-content 贡献压成 0，实测该层仍被压到容器高度——**上下依然没有滚动条**。
     * 所以这里只能用**显式数值**下限（已用 headless Chrome 逐个变体实测过）。
     *
     * 取值依据（**按真实渲染量出来的**，别随意调小；宁可略大）：
     *
     * 高度 = **固定区实测 679px** + 要留给列表的可用高度。
     *   - 固定区（实测，含面板留白/gap）＝头部 46 + 页签 34 + 新鲜度 28
     *     + **风险条 116（KPI 折行 + 两个按钮）** + **图示区 379（到期热力图 4 周）**
     *     + 各处 gap ≈ 679。
     *   - 列表再留 **~240**（列表卡片 = 工具条 38 + 列体 ~200，能显示 2~3 张卡）→ **920**。
     *
     * 🔴 **踩过的坑（两次，都是"值取小了"）**：
     *   1. 第一版按"图示 ~180"估出 **560** → 热力图仍被裁掉且不出滚动条；
     *   2. 第二版按"图示 ~287、固定区 ~651"估出 **780** → 滚动条出来了，但
     *      固定区实测要 **679**，只剩 89px 给列表卡片（**列体仅 16px**，就是一条线）——
     *      表现成"滚到底了列表还是看不见"。
     *   结论：**这个值必须用真实 DOM 量，不能按印象估算**（实测方法见下）。
     *
     * 实测判据（headless Chrome 量 DOM）：某下限下「列体高度 ≥ 100 且 列体内部可滚」才算够用。
     *   | 下限 | 列表卡片 | 列体 | 可用？ |
     *   |---|---|---|---|
     *   | 780 | 89 | **16** | ❌ 只显示一条线 |
     *   | 920 | 229 | **132** | ✅ |
     *
     * - 宽度：**850**。实测（headless Chrome 逐 10px 扫描）这次要按"布局是否还成立"定，
     *   而不是"字还放不放得下"：
     *   | 窗口宽 | 工具条行数 | KPI 行数 | 图示两块并排 |
     *   |---|---|---|---|
     *   | ≤ 840 | 4 行 | 2 行 | ❌ 换行堆叠 |
     *   | ≥ 850 | 2~3 行 | **1 行** | ✅ 并排 |
     *   也就是说窗口再窄，界面虽然"还能显示"，但已经换了形态（KPI 折成两行、
     *   图示上下堆叠、工具条排到 4 行）——这正是用户说的"横向滚动条出现得太晚"。
     *   临界点在 840~850 之间，取 **850**：这样窗口一旦窄于 850，内容就钉在 850 渲染，
     *   既出现横向滚动条、又保证渲染出来的仍是"并排"这种正常形态。
     *   ⚠️ 之所以不能只靠 `flexWrap`：内容可以无限折行、永远不产生横向溢出，
     *   于是外层永远不滚——必须靠这个下限把"变形前"的宽度钉住。
     */
    const FLOAT_CONTENT_MIN_WIDTH = 850
    const FLOAT_CONTENT_MIN_HEIGHT = 920

    /**
     * 读回浮层的位置与尺寸（复用批次 1 的偏好层）。
     * 任何非法值都回退到默认，绝不让脏数据把窗口丢到看不见的地方。
     */
    function readFloatRect() {
      const saved = readPref(PREF_KEYS.floatRect, null)
      if (saved === null || typeof saved !== 'object') return null
      const width = Number(saved.width)
      const height = Number(saved.height)
      const left = Number(saved.left)
      const top = Number(saved.top)
      if (![width, height, left, top].every((n) => Number.isFinite(n))) return null
      return {
        width: Math.max(FLOAT_MIN_WIDTH, width),
        height: Math.max(FLOAT_MIN_HEIGHT, height),
        left,
        top,
      }
    }

    /** 把浮层位置/尺寸写盘（拖拽结束时调用一次，避免每一帧都写）。 */
    function writeFloatRect(rect) {
      if (rect === null) return
      writePref(PREF_KEYS.floatRect, {
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        left: Math.round(rect.left),
        top: Math.round(rect.top),
      })
    }

    /**
     * 把浮层夹回可视区域内。
     *
     * 必须做，而且要在**读回时**和**每次移动后**都做：
     * 用户可能在外接大屏上把窗口拖到右侧，然后拔掉屏幕用笔记本打开——
     * 存下来的 left 会大于当前视口宽度，窗口就再也看不见了（还打不开，
     * 因为它就在那儿只是屏幕外）。夹回来等于"总是可见"。
     */
    function clampFloatRect(rect, viewport) {
      const maxLeft = Math.max(0, viewport.width - FLOAT_MIN_WIDTH)
      const maxTop = Math.max(0, viewport.height - FLOAT_MIN_HEIGHT)
      return {
        width: Math.min(Math.max(FLOAT_MIN_WIDTH, rect.width), Math.max(FLOAT_MIN_WIDTH, viewport.width)),
        height: Math.min(Math.max(FLOAT_MIN_HEIGHT, rect.height), Math.max(FLOAT_MIN_HEIGHT, viewport.height)),
        left: Math.min(Math.max(0, rect.left), maxLeft),
        top: Math.min(Math.max(0, rect.top), maxTop),
      }
    }

    /** 当前视口尺寸（拿不到 window 时给一个保守值）。 */
    function viewportSize() {
      if (typeof window === 'undefined') return { width: 1280, height: 800 }
      return { width: window.innerWidth || 1280, height: window.innerHeight || 800 }
    }

    /**
     * 浮层里的工作台窗口：可拖动标题栏 + 关闭按钮 + 位置记忆 + Esc 关闭。
     *
     * 它渲染的就是同一个 `ZentaoPanel`——浮层与主区域不是两套界面，
     * 所以功能/筛选/详情完全一致，只是"住在哪儿"不同。
     */
    function WorkbenchFloat({ t }) {
      const [rect, setRect] = useState(() => {
        const viewport = viewportSize()
        const saved = readFloatRect() ?? {
          // 默认尺寸要**至少**够内容下限，否则一打开就顶着滚动条。
          // 上限 1180/960 是"再大也没必要"的人体工学上限，而不是"能放多大"——
          // 它必须 ≥ 内容下限，否则默认值反而比下限还小（曾出现"下限 920、
          // 默认高 860"的矛盾，一打开就带滚动条）。
          // 视口比下限还小时会被 clampFloatRect 收窄，那种情况下面滚是对的。
          width: Math.min(Math.max(1180, FLOAT_CONTENT_MIN_WIDTH), Math.max(FLOAT_CONTENT_MIN_WIDTH, viewport.width - 96)),
          height: Math.min(Math.max(960, FLOAT_CONTENT_MIN_HEIGHT), Math.max(FLOAT_CONTENT_MIN_HEIGHT, viewport.height - 96)),
          left: 48,
          top: 40,
        }
        return clampFloatRect(saved, viewport)
      })
      const [stacked, setStacked] = useState(() => viewportSize().width < FLOAT_STACK_BREAKPOINT)
      const shellRef = useRef(null)
      // 拖拽会话：用 ref 存"按下时的偏移"，避免每一帧都 setState 触发重渲染抖动。
      const drag = useRef(null)
      const resize = useRef(null)

      // 视口变化：重新夹回可视区（拔掉外接屏的场景），并决定是否退化为全屏。
      useEffect(() => {
        const onResize = () => {
          const viewport = viewportSize()
          setStacked(viewport.width < FLOAT_STACK_BREAKPOINT)
          setRect((previous) => clampFloatRect(previous, viewport))
        }
        window.addEventListener('resize', onResize)
        return () => window.removeEventListener('resize', onResize)
      }, [])

      /**
       * Esc 关闭，但**不抢对话输入框的焦点**。
       *
       * 浮层的意义就是"让对话同时可用"，所以用户很可能正把光标放在对话输入框里。
       * 那种情况下 Esc 是对话自己的语义（清空/取消），不该被我们劫持关掉工作台。
       * 判据：只有焦点落在浮层内部（或没在可编辑元素上）时才响应。
       */
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          const active = typeof document !== 'undefined' ? document.activeElement : null
          const insideFloat = shellRef.current !== null && active !== null && shellRef.current.contains(active)
          const editable = active !== null && (
            active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            active.isContentEditable === true
          )
          // 焦点在别的可编辑控件里（多数情况就是对话输入框）→ 让给宿主。
          if (!insideFloat && editable) return
          // 焦点在浮层里 → 关掉浮层（符合"Esc 关掉我正在看的窗口"）。
          // 焦点在 body（刚打开还没点过）也关，否则 Esc 会"没反应"，用户以为卡了。
          event.stopPropagation()
          FLOAT.set(false)
        }
        // capture 阶段抢先处理，避免宿主的 Esc 处理器先把焦点移走。
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [])

      /** 统一的拖拽/缩放开始。 */
      const startDrag = (event, mode) => {
        // 只响应主键；右键/中键不参与拖拽。
        if (event.button !== 0) return
        const origin = mode === 'move' ? drag : resize
        origin.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          rect: { ...rect },
        }
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // 指针捕获不支持时仍可用（mousemove 会冒泡到 window）。
        }
        event.preventDefault()
      }

      // 拖拽/缩放过程与结束：绑在 window 上，指针移出窗口也不丢事件。
      useEffect(() => {
        const onMove = (event) => {
          const active = drag.current ?? resize.current
          if (active === null || event.pointerId !== active.pointerId) return
          const dx = event.clientX - active.startX
          const dy = event.clientY - active.startY
          const viewport = viewportSize()
          if (drag.current !== null) {
            setRect(clampFloatRect({ ...active.rect, left: active.rect.left + dx, top: active.rect.top + dy }, viewport))
          } else {
            setRect(clampFloatRect({ ...active.rect, width: active.rect.width + dx, height: active.rect.height + dy }, viewport))
          }
        }
        const onUp = (event) => {
          const active = drag.current ?? resize.current
          if (active === null || event.pointerId !== active.pointerId) return
          drag.current = null
          resize.current = null
          // 只在结束时落盘一次：拖拽过程中每帧写 localStorage 没有必要。
          setRect((latest) => {
            writeFloatRect(latest)
            return latest
          })
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onUp)
        return () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onUp)
        }
      }, [])

      // 窄屏退化：全屏浮层，不拖动不缩放（拖动在手机上只会帮倒忙）。
      const boxStyle = stacked
        ? { position: 'absolute', inset: 12, borderRadius: 14 }
        : {
            position: 'absolute',
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            borderRadius: 14,
          }

      return h(
        // 本条目**自己**声明 pointer-events:auto：宿主的 overlayLayer 是穿透的，
        // 只有条目本体接管指针事件，空白处继续透给下面的对话。
        'div',
        { ref: shellRef, style: { ...boxStyle, pointerEvents: 'auto', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flex: 'none',
              padding: '6px 8px 6px 12px',
              borderTopLeftRadius: 14,
              borderTopRightRadius: 14,
              border: `1px solid ${C.line}`,
              borderBottom: 'none',
              background: C.layer2,
              cursor: stacked ? 'default' : 'grab',
              userSelect: 'none',
            },
            // 标题栏整条可拖（除按钮外）。
            onPointerDown: stacked ? undefined : (event) => {
              if (event.target?.closest?.('button') != null) return
              startDrag(event, 'move')
            },
          },
          h('span', { style: { flex: 1 } }),
          h(
            'button',
            {
              type: 'button',
              className: 'zt-chipbtn',
              title: t('float.close'),
              'aria-label': t('float.close'),
              onClick: () => FLOAT.set(false),
              style: { font: 'inherit', fontSize: 13, lineHeight: 1, padding: '4px 8px', border: 'none', color: C.sub, background: 'transparent', cursor: 'pointer' },
            },
            '✕',
          ),
        ),
        h(
          'div',
          {
            className: 'zt-scroll',
            style: {
              flex: '1 1 auto',
              minHeight: 0,
              overflow: 'auto',
              border: `1px solid ${C.line}`,
              borderTop: 'none',
              borderBottomLeftRadius: 14,
              borderBottomRightRadius: 14,
              background: C.layer1,
              // 多层阴影：让浮层明显"在对话之上"，与详情弹窗（z-index 38）区分开。
              boxShadow: '0 18px 48px rgba(15,23,42,0.22)',
            },
          },
          // 中间层：给内容一个**显式尺寸下限**，让"窗口被拉得比内容还小"时
          // 由**这一层外层滚动容器**出滚动条，而不是把内容裁掉。
          //
          // 为什么不能直接把 minWidth/minHeight 写在面板上：面板根是"应用外壳"，
          // 它的 `overflow:hidden` + 内部列表滚动是主区域/浮层两种模式共用的；
          // 给它加下限会让列表永远撑开、头部不再吸顶，等于改坏了面板本身。
          // 夹一层就只在"窗口太小"这个场景生效，窗口够大时该层等于窗口、行为不变。
          //
          // 窄屏（stacked）**不加下限**：那时浮层是铺满屏幕的，内容按窄屏自适应
          // （工具条换行、看板横向滚动），强行给一个 420 的下限只会在手机上凭空
          // 多出一条横向滚动条。
          h(
            'div',
            {
              style: {
                display: 'flex',
                flexDirection: 'column',
                width: '100%',
                height: '100%',
                ...(stacked ? null : { minWidth: FLOAT_CONTENT_MIN_WIDTH, minHeight: FLOAT_CONTENT_MIN_HEIGHT }),
              },
            },
            h(ZentaoPanel, { t, floating: true }),
          ),
        ),
        // 右下角缩放把手（窄屏不显示）。
        stacked
          ? null
          : h('span', {
              onPointerDown: (event) => startDrag(event, 'resize'),
              title: t('float.resize'),
              style: {
                position: 'absolute',
                right: 2,
                bottom: 2,
                width: 16,
                height: 16,
                cursor: 'nwse-resize',
                background: `linear-gradient(135deg, transparent 45%, ${C.sub} 45%, ${C.sub} 55%, transparent 55%, transparent 70%, ${C.sub} 70%, ${C.sub} 80%, transparent 80%)`,
                borderRadius: 4,
              },
            }),
      )
    }

    /**
     * `shell.overlay` 的注册点：**自己订阅**开合状态。
     *
     * 为什么不能让宿主渲染函数直接读 `FLOAT.open`：那个函数只在宿主
     * 自己重渲染时才被调用，而宿主完全不知道我们改了状态——
     * 表现会是"右键点了没反应"（状态改了但没人重渲染）。
     * 把订阅放进组件里，状态一变就由 React 重渲染这个条目。
     */
    function FloatOverlaySlot({ t }) {
      const open = useFloatOpen()
      return open ? h(WorkbenchFloat, { t }) : null
    }

    /**
     * "在主区域打开 / 在浮层打开"的切换按钮。
     *
     * 为什么两个方向都要有：右键侧栏图标虽然快，但**没人猜得到**。
     * 这个按钮让两种模式都能从界面本身发现——
     * 主区域里点它就"抽出来浮着"，浮层里点它就"放回主区域"。
     * 右键只是同一条路径的快捷方式（见 `ZentaoIcon`）。
     */
    function ModeToggle({ t, floating }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'zt-chipbtn',
          title: floating ? t('float.toMain') : t('float.toFloat'),
          'aria-label': floating ? t('float.toMain') : t('float.toFloat'),
          onClick: () => (floating ? FLOAT.set(false) : openFloat()),
          style: {
            font: 'inherit',
            fontSize: 12,
            fontWeight: 520,
            lineHeight: 1.6,
            padding: '4px 10px',
            borderRadius: 8,
            flex: 'none',
            cursor: 'pointer',
            color: C.sub,
            background: C.layer1,
            border: `1px solid ${C.line}`,
          },
        },
        floating ? t('float.toMain') : t('float.toFloat'),
      )
    }

    const REFRESH = {
      listeners: new Set(),
      on(fn) {
        this.listeners.add(fn)
        return () => this.listeners.delete(fn)
      },
      emit() {
        for (const fn of [...this.listeners]) fn()
      },
    }

    /**
     * 面板级共享数据（人员 / 产品 / 迭代）。
     *
     * 这些曾经是三个**模块级可变 `let`**，在 `ZentaoPanel` 的**渲染体内**被赋值，
     * 再被深层的 `CreateButton` / `ActionBar` / `useOwnerOptions` 读取。
     * 那是明显的反模式：
     *   ① 渲染期副作用（React 可能在提交前丢弃/重放渲染）；
     *   ② 改这些变量**不触发重渲染**，`useOwnerOptions` 只能靠
     *      `useState(USER_LIST.length)` + 自增 version 这种 hack 硬逼一次渲染；
     *   ③ 内容变了但长度没变时，界面会静默过期。
     * 现在改成 Context：写入方是 `ZentaoPanel`（正常 setState），消费方用 `useWorkbenchData()`。
     */
    const WorkbenchDataContext = createContext({ users: [], products: [], executions: [], projects: [] })

    /** 读取面板级共享数据（任何组件内可用，无需逐层传 props）。 */
    function useWorkbenchData() {
      return useContext(WorkbenchDataContext)
    }

    const toOptions = (pairs) => pairs.map((pair) => ({ value: pair[0], label: pair[1] }))

    // 严重程度 / 优先级：取值域来自禅道自己的 picker 定义，不是凭印象排的。
    // 实测该实例 severity 只有 2/3/4/5，pri 只有 1/2/3——写 1-4 会漏掉「较小」并错挂「致命」。
    const severityOptions = (t) =>
      toOptions([['2', t('severity.2')], ['3', t('severity.3')], ['4', t('severity.4')], ['5', t('severity.5')]])

    const priOptions = (t) => toOptions([['1', t('pri.1')], ['2', t('pri.2')], ['3', t('pri.3')]])

    const resolutionOptions = (t) =>
      toOptions([
        ['fixed', t('resolution.fixed')],
        ['notrepro', t('resolution.notrepro')],
        ['bydesign', t('resolution.bydesign')],
        ['duplicate', t('resolution.duplicate')],
        ['external', t('resolution.external')],
        ['postponed', t('resolution.postponed')],
        ['willnotfix', t('resolution.willnotfix')],
        ['tostory', t('resolution.tostory')],
      ])

    const closeReasonOptions = (t) =>
      toOptions([
        ['done', t('closedReason.done')],
        ['subdivided', t('closedReason.subdivided')],
        ['duplicate', t('closedReason.duplicate')],
        ['postponed', t('closedReason.postponed')],
        ['willnotdo', t('closedReason.willnotdo')],
        ['cancel', t('closedReason.cancel')],
        ['bydesign', t('closedReason.bydesign')],
      ])

    const bugTypeOptions = (t) =>
      toOptions([
        ['codeerror', t('bugtype.codeerror')],
        ['config', t('bugtype.config')],
        ['install', t('bugtype.install')],
        ['security', t('bugtype.security')],
        ['performance', t('bugtype.performance')],
        ['standard', t('bugtype.standard')],
        ['automation', t('bugtype.automation')],
        ['designdefect', t('bugtype.designdefect')],
        ['others', t('bugtype.others')],
      ])

    const assignToOptions = (t, users) =>
      toOptions([['', t('filter.none')]].concat((users ?? []).map((user) => [user.account, user.realname || user.account])))

    /**
     * 指派人员选项。
     *
     * 人员列表来自 Context（`bootstrap` 带下来）。为空时（例如 host 未重启、
     * bootstrap 未带人员）自动调一次 `/users` 补上——补的结果通过 setState 回写，
     * 不再靠"改模块变量 + 自增 version"逼渲染。
     */
    function useOwnerOptions(t, enabled) {
      const { users } = useWorkbenchData()
      const [fetched, setFetched] = useState([])
      useEffect(() => {
        if (!enabled || users.length > 0 || fetched.length > 0) return undefined
        let alive = true
        api('/users')
          .then((body) => {
            const list = Array.isArray(body?.users) ? body.users : []
            if (!alive || list.length === 0) return
            setFetched(list)
          })
          .catch((error) => {
            // 曾经是 `.catch(() => {})`：人员列表拉取失败完全静默，
            // 用户只看到下拉是空的，无从判断是"没有人员"还是"请求失败"。
            console.warn('[personal-workbench] 拉取人员列表失败，指派下拉可能不全：', error)
          })
        return () => {
          alive = false
        }
      }, [enabled, users.length, fetched.length])
      return assignToOptions(t, users.length > 0 ? users : fetched)
    }

    /**
     * 每种对象在每个状态下可用哪些动作，以及每个动作要填哪些字段。
     * @param {string} kind - bug | task | story。
     * @param {any} item - 当前对象（用来按状态决定动作、按现值预填）。
     */
    function actionsFor(kind, item, t) {
      const comment = { key: 'comment', kind: 'textarea', label: t('field.comment') }
      const owner = { key: 'assignedTo', kind: 'owner', label: t('field.assignedTo') }
      /**
       * 「指派」动作（独立按钮，不再藏在编辑里）。
       *
       * 为什么单独给一个动作：用户问的正是"详情里缺指派按钮、只能进编辑改处理人"。
       * 编辑表单换处理人既难发现，又容易顺带改动别的字段；指派应当是一等操作。
       *
       * 备注字段只给**支持它**的对象：
       *  - 需求：`PUT /stories/{id}/assignTo` 接受 comment（实测指代表单含该字段）
       *  - 缺陷：`PUT /bugs/{id}`（通用 edit）接受 comment（实测指代表单含该字段）
       *  - 任务：实测编辑表单**没有** comment 字段，故不给备注输入框
       *    （避免"界面能填、禅道里没有"的假象）。
       */
      const assign = (withComment) => ({
        id: 'assign',
        label: t('act.assign'),
        // 处理人在「指派」里是**必填**：空着提交会走到 Host 才报错，
        // 不如在提交前就拦住（ActionBar 会校验 required 并给出字段名）。
        fields: withComment
          ? [{ ...owner, required: true }, comment]
          : [{ ...owner, required: true }],
      })
      // 注意：三种对象**都不提供删除**。删除不可逆，且禅道是团队共享数据，
      // 高危操作一律去禅道网页做（面板只提供可留痕、可追溯的流转动作）。

      if (kind === 'bug') {
        const list = []
        // 指派与状态无关：任何未删除的缺陷都可能需要转派（含已解决/已关闭后重新指回）。
        list.push(assign(true))
        if (item.status !== 'resolved' && item.status !== 'closed') {
          list.push({
            id: 'resolve',
            label: t('act.resolve'),
            fields: [
              { key: 'resolution', kind: 'select', label: t('field.resolution'), options: resolutionOptions(t), required: true },
              /**
               * 解决版本：**可输入筛选的下拉**，不是纯文本框。
               *
               * 禅道的「解决版本」是一个 picker（录制里点开 `pick-_pick150`
               * 从 `V1.0.3（Flow）/Flow-1.0.3-beta5` 这类里选），
               * 而我们原来给的是 `kind: 'text'` —— 一个空白文本框，
               * 用户既不知道填什么格式，也没法确认版本名是否拼对。
               *
               * 候选由 `ActionBar` 按该缺陷的产品异步拉取后注入 `options`
               * （`actionsFor` 是纯函数，拿不到网络数据）。
               */
              { key: 'resolvedBuild', kind: 'combo', label: t('field.resolvedBuild'), options: [] },
              owner,
              comment,
            ],
          })
        }
        list.push({ id: 'close', label: t('act.close'), fields: [comment] })
        if (item.status === 'resolved' || item.status === 'closed') {
          list.push({ id: 'activate', label: t('act.activate'), fields: [owner, comment] })
        }
        list.push({
          id: 'edit',
          label: t('act.edit'),
          fields: [
            { key: 'title', kind: 'text', label: t('field.title'), value: item.title },
            { key: 'severity', kind: 'select', label: t('field.severity'), options: severityOptions(t), value: String(item.severity ?? ''), required: true },
            { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: String(item.pri ?? ''), required: true },
            { key: 'type', kind: 'select', label: t('field.type'), options: bugTypeOptions(t), value: item.type || '', required: true },
            { key: 'steps', kind: 'textarea', label: t('field.steps') },
          ],
        })
        return list
      }

      if (kind === 'task') {
        const list = []
        if (item.status === 'wait') {
          list.push({
            id: 'start',
            label: t('act.start'),
            fields: [
              { key: 'realStarted', kind: 'date', label: t('field.realStarted'), value: today() },
              { key: 'left', kind: 'number', label: t('field.left'), value: String(item.left ?? item.estimate ?? 0) },
              { key: 'consumed', kind: 'number', label: t('field.currentConsumed'), value: '0' },
              comment,
            ],
          })
        }
        if (item.status === 'wait' || item.status === 'doing') {
          list.push({
            id: 'finish',
            label: t('act.finish'),
            fields: [
              { key: 'finishedDate', kind: 'date', label: t('field.finishedDate'), value: today(), required: true },
              { key: 'realStarted', kind: 'date', label: t('field.realStarted'), value: item.realStarted || today(), required: true },
              { key: 'currentConsumed', kind: 'number', label: t('field.currentConsumed'), value: String(item.consumed ?? 0), required: true },
              comment,
            ],
          })
        }
        list.push({ id: 'close', label: t('act.close'), fields: [comment] })
        if (item.status === 'done' || item.status === 'closed' || item.status === 'pause') {
          list.push({
            id: 'activate',
            label: t('act.activate'),
            fields: [{ key: 'left', kind: 'number', label: t('field.left'), value: String(item.left ?? 0) }, owner, comment],
          })
        }
        list.push({
          id: 'edit',
          label: t('act.edit'),
          fields: [
            { key: 'name', kind: 'text', label: t('field.name'), value: item.name, required: true },
            owner,
            { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: String(item.pri ?? '') },
            { key: 'estimate', kind: 'number', label: t('field.estimate'), value: String(item.estimate ?? 0) },
            { key: 'deadline', kind: 'date', label: t('field.deadlineShort'), value: item.deadline || '' },
            { key: 'desc', kind: 'textarea', label: t('field.desc') },
          ],
        })
        return list
      }

      const list = []
      /**
       * 「指派」作为**独立动作**（用户诉求 1：需求详情里缺指派按钮、被藏进编辑）。
       *
       * 需求走 Host 的 `assign()` → 专用 `PUT /stories/{id}/assignTo`，
       * 该端点既写 `assigned` 历史、也接受 comment（实测指代表单字段为
       * `assignedTo, comment, ...`）——所以备注能同步到禅道。
       * 不能走通用 edit：它换处理人**不留痕**（story::update 的比较字段集不含 assignedTo）。
       */
      list.push(assign(true))
      // 已关闭的需求：只给「指派」「激活」（重新打开）+「编辑」。
      // 不能再给「关闭」——已关闭的再关闭会被禅道拒绝，那是无效按钮。
      // 「变更」也不给：它对已关闭需求没有意义（变更会走评审流程并要求版本推进）。
      if (item.status === 'closed') {
        list.push({ id: 'activate', label: t('act.activate'), fields: [owner, comment] })
      }
      list.push({
        id: 'edit',
        label: t('act.edit'),
        fields: [
          { key: 'title', kind: 'text', label: t('field.title'), value: item.title, required: true },
          { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: String(item.pri ?? '') },
          { key: 'estimate', kind: 'number', label: t('field.estimate'), value: String(item.estimate ?? 0) },
          // 期望交付时间（禅道字段名是 qwtime，不是 deadline）。
          { key: 'qwtime', kind: 'date', label: t('field.expectedDelivery'), value: item.deadline || '' },
          owner,
        ],
      })
      // 只有未关闭的需求才走正式变更流程（要指定评审人、禅道会推进版本）。
      if (item.status !== 'closed') {
        list.push({
          id: 'change',
          label: t('act.change'),
          fields: [
            { key: 'title', kind: 'text', label: t('field.title'), value: item.title, required: true },
            { key: 'reviewer', kind: 'owner', label: t('field.reviewer'), required: true },
            { key: 'spec', kind: 'textarea', label: t('field.spec') },
            { key: 'verify', kind: 'textarea', label: t('field.verify') },
          ],
        })
        list.push({
          id: 'close',
          label: t('act.close'),
          fields: [
            { key: 'closedReason', kind: 'select', label: t('field.closedReason'), options: closeReasonOptions(t), required: true },
            comment,
          ],
        })
      }
      // 需求**不提供删除**：删除是不可逆的高危操作，团队共享数据应在禅道上处理。
      return list
    }

    /** 今天的 yyyy-mm-dd（日期输入框默认值）。 */
    function today() {
      const now = new Date()
      const pad = (value) => String(value).padStart(2, '0')
      return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    }

    /** 通用模态框（动作表单 / 新建表单 / 批量操作共用）。 */
    function Modal({ title, onClose, children, footer }) {
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [onClose])
      return h(
        'div',
        {
          // 遮罩层对读屏软件隐藏：它只是视觉背景，不承载信息。
          // `presentation` 不给它任何语义角色，避免被当成一个空的可读区域。
          role: 'presentation',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            background: 'rgba(15,20,30,0.34)',
          },
          onClick: onClose,
        },
        h(
          'div',
          {
            /*
             * 无障碍语义：这是个模态对话框。
             * - `role="dialog"` 让读屏软件把它识别为对话框而不是普通容器；
             * - `aria-modal="true"` 告诉辅助技术"背景内容当前不可交互"；
             * - `aria-label` 用标题作为可访问名 —— 没有它，读屏只会念出
             *   一个无名对话框，用户不知道弹的是什么。
             *
             * 不自己实现焦点陷阱：DSH 宿主已有统一的模态处理，
             * 重复实现容易与宿主行为打架（两套 keydown 抢焦点）。
             */
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': title,
            onClick: (event) => event.stopPropagation(),
            style: {
              width: 460,
              maxWidth: '100%',
              maxHeight: '82vh',
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: '16px 18px',
              borderRadius: 14,
              background: C.layer1,
              border: `1px solid ${C.line}`,
              boxShadow: '0 20px 48px rgba(15,23,42,0.22)',
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 10 } },
            h('span', { style: { flex: 1, fontSize: 14.5, fontWeight: 660, color: C.text } }, title),
            h(
              'button',
              {
                type: 'button',
                onClick: onClose,
                style: { border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 15, lineHeight: 1, color: C.dim },
              },
              '✕',
            ),
          ),
          children,
          footer ? h('div', { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } }, footer) : null,
        ),
      )
    }

    /**
     * 可输入可搜索的下拉：用于 600+ 人员的「指派给」，以及产品下拉框。
     * 聚焦展开、输入过滤（标签或值）、上下键选择、回车确认、Esc 关闭。
     *
     * 与原生 `<select>` 的区别：**可以打字筛选**。产品有几十个、人员有几百个，
     * 纯下拉要在一长串里用眼睛找；能输入就能直接筛掉大半。
     *
     * 注意保留原生 `<select>` 的行为习惯，避免"改了个控件、交互却变了"：
     *   - `commitOnEmpty`：人员选择里允许清空（选"未指派"），产品选择里不允许
     *     （产品必须有值，清空会等于没选产品）。
     *   - `compact`：筛选栏里的控件要比表单里的矮一点，否则会把工具条撑高。
     */
    function ComboInput({ value, options, onChange, placeholder, width, compact = false, t, emptyHint }) {
      const [open, setOpen] = useState(false)
      const [query, setQuery] = useState('')
      const [active, setActive] = useState(0)
      const wrapRef = useRef(null)
      const list = options ?? []
      const selected = list.find((option) => option.value === value)
      const needle = query.trim().toLowerCase()
      const filtered = useMemo(() => {
        if (needle === '') return list.slice(0, 60)
        return list
          .filter(
            (option) =>
              String(option.label ?? '').toLowerCase().includes(needle) ||
              String(option.value ?? '').toLowerCase().includes(needle),
          )
          .slice(0, 60)
      }, [list, needle])

      useEffect(() => {
        if (!open) return undefined
        const onDown = (event) => {
          if (wrapRef.current && !wrapRef.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('mousedown', onDown)
        return () => document.removeEventListener('mousedown', onDown)
      }, [open])

      const commit = (option) => {
        if (!option) return
        onChange(option.value)
        setQuery('')
        setOpen(false)
      }

      return h(
        'div',
        { ref: wrapRef, style: { position: 'relative', width: width ?? '100%', flexShrink: 0 } },
        h('input', {
          value: open ? query : selected?.label ?? '',
          placeholder: placeholder ?? '',
          onFocus: () => {
            setQuery('')
            setActive(0)
            setOpen(true)
          },
          onChange: (event) => {
            setQuery(event.target.value)
            setActive(0)
            setOpen(true)
          },
          onKeyDown: (event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setOpen(true)
              setActive((index) => Math.min(index + 1, Math.max(0, filtered.length - 1)))
            } else if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((index) => Math.max(0, index - 1))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              if (open && filtered.length > 0) commit(filtered[active] ?? filtered[0])
            } else if (event.key === 'Escape') {
              // 取消输入时把已选值还原回输入框（不回滚选择，只丢弃本次查询）。
              setQuery('')
              setOpen(false)
            }
          },
          style: {
            width: '100%',
            boxSizing: 'border-box',
            font: 'inherit',
            fontSize: compact ? 12 : 12.5,
            padding: compact ? '4px 8px' : '6px 10px',
            borderRadius: compact ? 8 : 9,
            border: `1px solid ${open ? C.brand : C.line}`,
            background: compact ? C.layer1 : C.layer2,
            color: C.text,
            outline: 'none',
            cursor: 'pointer',
          },
        }),
        open
          ? h(
              'div',
              {
                style: {
                  position: 'absolute',
                  top: 'calc(100% + 4px)',
                  left: 0,
                  right: 0,
                  zIndex: 60,
                  maxHeight: 260,
                  overflow: 'auto',
                  background: C.layer1,
                  border: `1px solid ${C.line}`,
                  borderRadius: 10,
                  boxShadow: '0 10px 28px rgba(15,23,42,.18)',
                  padding: 4,
                  // 下拉列表本身不换行、不撑宽父级：标签过长时省略。
                  minWidth: '100%',
                },
              },
              filtered.length === 0
                // 没有候选时优先给调用方的具体提示（如"先选执行"），
                // 否则一律说"无匹配"会让人以为是自己搜错了。
                ? h(
                    'div',
                    { style: { padding: '8px 10px', fontSize: 12, color: C.dim } },
                    list.length === 0 && emptyHint ? emptyHint : t?.('combo.noMatch') ?? '无匹配',
                  )
                : filtered.map((option, index) =>
                    h(
                      'div',
                      {
                        key: `${option.value || 'empty'}-${index}`,
                        onMouseDown: (event) => {
                          event.preventDefault()
                          commit(option)
                        },
                        onMouseEnter: () => setActive(index),
                        title: option.label,
                        style: {
                          padding: '6px 10px',
                          borderRadius: 7,
                          fontSize: 12.5,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          color: option.value === value ? C.brand : C.text,
                          background: index === active ? `color-mix(in srgb, ${C.brand} 10%, transparent)` : 'transparent',
                        },
                      },
                      option.label,
                    ),
                  ),
            )
          : null,
      )
    }

    /** 表单里的一行（标签 + 控件）。 */
    function FormField({ field, value, onChange, t }) {
      const ownerOptions = useOwnerOptions(t, field.kind === 'owner')
      const options = field.kind === 'owner' ? ownerOptions : field.options
      /**
       * `combo` 是"可输入筛选的下拉"（产品这类选项多、又必须选一个的字段）。
       *
       * 两个差异要单独处理，否则会踩坑：
       *   1. **不插"不限"空项**：产品必须有值，插一个空选项只会让用户误选后提交失败；
       *   2. 走 ComboInput 而不是 Select，这样几十个产品可以直接打字筛。
       *
       * `narrow` 用来标记"下拉框本身就窄、不需要额外占宽"的字段。
       */
      const list =
        field.kind === 'combo'
          ? options ?? []
          : field.required
            ? options
            : [{ value: '', label: t('filter.any') }].concat(options ?? [])
      return h(
        'div',
        {
          style: {
            display: 'grid',
            gridTemplateColumns: '76px minmax(0, 1fr)',
            gap: 10,
            alignItems: 'center',
            fontSize: 12.5,
          },
        },
        h('span', { style: { color: C.dim } }, field.label),
        field.kind === 'textarea'
          ? h('textarea', {
              value: value ?? '',
              rows: 4,
              onChange: (event) => onChange(event.target.value),
              style: {
                width: '100%',
                boxSizing: 'border-box',
                font: 'inherit',
                fontSize: 12.5,
                lineHeight: 1.6,
                padding: '7px 10px',
                borderRadius: 9,
                border: `1px solid ${C.line}`,
                background: C.layer2,
                color: C.text,
                outline: 'none',
                resize: 'vertical',
              },
            })
          : field.kind === 'owner'
            ? h(ComboInput, { value: value ?? '', options: list, onChange, placeholder: field.label })
            // 可输入筛选的下拉：产品这类选项多、又必须选一个的字段。
            // 与 `owner` 的区别是它不解析人员、也不允许留空。
            : field.kind === 'combo'
              ? h(ComboInput, {
                  value: value ?? '',
                  options: list,
                  onChange,
                  placeholder: list.length === 0 && field.emptyHint ? field.emptyHint : t('combo.filterPlaceholder'),
                  t,
                })
              : field.kind === 'select'
                ? h(Select, { value: value ?? '', onChange, options: list, width: 170 })
                : h(TextInput, {
                  value: value ?? '',
                  onChange,
                  type: field.kind === 'number' ? 'number' : field.kind === 'date' ? 'date' : 'text',
                }),
      )
    }

    /** 详情抽屉底部的操作栏：按状态给出按钮，点开填表提交。 */
    function ActionBar({ kind, item, t, onDone }) {
      const [open, setOpen] = useState(null)
      const [values, setValues] = useState({})
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [toSession, setToSession] = useState(false)
      /**
       * 「解决版本」的候选：按该缺陷所属产品拉取。
       *
       * 用 **branch 0（主干）** 的 builds：实测它返回的是该产品的**全量合集**
       * （产品 63 有 41 个，含所有分支的版本，且每条名字自带分支前缀
       * `V1.0.3（Flow）/Flow-1.0.3-beta5`），正好让用户在一个下拉里看到全部可选版本。
       * 而具体分支（如 128）只回该分支的 6 个，反而漏掉兄弟分支的版本。
       *
       * 缺陷记录里没有 `branch` 字段（实测），所以也没法按分支精确过滤——
       * 用合集是更稳的选择。
       */
      const [buildOptions, setBuildOptions] = useState([])
      useEffect(() => {
        if (open === null || open.id !== 'resolve' || kind !== 'bug') return undefined
        const productID = Number(item?.product ?? 0)
        if (!Number.isFinite(productID) || productID <= 0) return undefined
        let alive = true
        api(`/create-options?productID=${encodeURIComponent(productID)}&branchID=0`)
          .then((body) => {
            if (!alive) return
            const list = Array.isArray(body?.builds) ? body.builds : []
            setBuildOptions(list.map((b) => ({ value: String(b.id), label: b.name })))
          })
          .catch(() => { if (alive) setBuildOptions([]) })
        return () => { alive = false }
      }, [open, kind, item?.product])

      const actions = actionsFor(kind, item, t)
      /**
       * 把拉到的候选注入到 resolve 的 `resolvedBuild` 字段上。
       *
       * 为什么在这里拼而不是改 `actionsFor`：`actionsFor` 是纯函数，
       * 没有网络上下文；把异步数据塞进去会破坏它的可测试性。
       */
      const fieldsOf = (action) => {
        if (action === null) return []
        if (action.id !== 'resolve' || buildOptions.length === 0) return action.fields
        return action.fields.map((f) =>
          f.key === 'resolvedBuild' ? { ...f, options: buildOptions } : f,
        )
      }

      const start = (action) => {
        const initial = {}
        for (const field of action.fields) {
          if (field.value !== undefined) initial[field.key] = field.value
        }
        setValues(initial)
        setError('')
        setOpen(action)
      }

      const submit = async () => {
        setBusy(true)
        setError('')
        try {
          const missing = fieldsOf(open).find((field) => field.required && !String(values[field.key] ?? '').trim())
          if (missing) throw new Error(fill(t('act.required'), { field: missing.label }))
          const payload = await api('/action', { method: 'POST', body: { kind, id: item.id, action: open.id, fields: values } })
          setOpen(null)
          REFRESH.emit()
          onDone?.()
          /**
           * 禅道对**同值指派**不写历史（需求侧实测）。
           * 如果不告诉用户，表现就是"点完指派，禅道里什么都没发生"——
           * 与"操作失败了"无法区分。所以这里把 Host 的说明弹出来。
           */
          if (payload?.unchanged === true) {
            window.alert(payload.note ?? t('act.assignUnchanged'))
          }
        } catch (problem) {
          setError(problem instanceof Error ? problem.message : String(problem))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 10, borderTop: `1px solid ${C.line}` } },
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6 } },
          [h(Button, { key: 'to-session', onClick: () => setToSession(true) }, t('session.toSession'))].concat(
            actions.map((action) =>
              h(
                Button,
                {
                  key: action.id,
                  onClick: () => start(action),
                },
                action.label,
              ),
            ),
          ),
        ),
        // 删除入口已整体移除（见 actionsFor 注释）：如需删除请到禅道网页操作。
        error && open === null
          ? h('div', { style: { fontSize: 12, color: C.danger } }, error)
          : null,
        open
          ? h(
              Modal,
              {
                title: open.label,
                onClose: () => setOpen(null),
                footer: [
                  h(Button, { key: 'cancel', onClick: () => setOpen(null) }, t('act.cancel')),
                  h(Button, { key: 'ok', onClick: () => void submit(), primary: true, disabled: busy }, busy ? t('act.saving') : t('act.submit')),
                ],
              },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                fieldsOf(open).map((field) =>
                  h(FormField, {
                    key: field.key,
                    field,
                    value: values[field.key],
                    onChange: (next) => setValues((previous) => ({ ...previous, [field.key]: next })),
                    t,
                  }),
                ),
              ),
              error ? h('div', { style: { fontSize: 12, color: C.danger } }, error) : null,
            )
          : null,
        toSession ? h(SessionModal, { kind, item, t, onClose: () => setToSession(false) }) : null,
      )
    }

    /** 把禅道对象整理成一段可以直接丢进会话的上下文。 */
    function sessionPrompt(kind, item, baseUrl) {
      const line = (label, value) => {
        const text = value === undefined || value === null ? '' : String(value).trim()
        return text === '' ? null : '- ' + label + '：' + text
      }
      const heading = (text) => '# ' + text
      const section = (title, body) => {
        const text = body === undefined || body === null ? '' : String(body).trim()
        return text === '' ? [] : ['', '## ' + title, text]
      }
      const rows = []
      let title = ''

      if (kind === 'bug') {
        title = '禅道缺陷 #' + item.id + ' ' + String(item.title ?? '')
        rows.push(
          line('状态', item.statusText),
          line('类型', item.typeText),
          line('严重程度', item.severityText),
          line('优先级', item.priText),
          line('产品', item.productName),
          line('执行', item.executionName),
          line('处理人', item.assignedToName),
          line('创建者', item.openedByName),
          line('创建时间', item.openedDate),
          line('截止', item.deadline),
        )
      } else if (kind === 'task') {
        title = '禅道任务 #' + item.id + ' ' + String(item.name ?? '')
        rows.push(
          line('迭代', item.executionName),
          line('负责人', item.assignedToName),
          line('状态', item.statusText),
          line('优先级', item.priText),
          line('进度', (item.progress ?? 0) + '%'),
          line('预计 / 已耗 / 剩余', (item.estimate ?? 0) + ' / ' + (item.consumed ?? 0) + ' / ' + (item.left ?? 0) + ' 小时'),
          line('预计开始', item.estStarted),
          line('实际开始', item.realStarted),
          line('截止', item.deadline),
          line('完成时间', item.finishedDate),
        )
      } else {
        title = '禅道需求 #' + item.id + ' ' + String(item.title ?? '')
        rows.push(
          line('产品', item.productName),
          line('状态', item.statusText),
          line('阶段', item.stageText),
          line('优先级', item.priText),
          line('预估工时', item.estimate === undefined ? '' : item.estimate + ' 小时'),
          line('处理人', item.assignedToName),
          line('创建者', item.openedByName),
          line('创建时间', item.openedDate),
        )
      }

      const parts = [heading(title), '', rows.filter(Boolean).join('\n')]

      if (kind === 'bug') {
        parts.push(...section('重现步骤', item.steps))
        parts.push(...section('关联需求', item.storyTitle))
        parts.push(...section('解决方案', item.resolutionText))
      } else if (kind === 'task') {
        parts.push(...section('描述', item.desc))
        const story = [item.storyTitle, item.storySpec].filter((entry) => entry !== undefined && String(entry).trim() !== '')
        parts.push(...section('关联需求' + (item.storyID ? ' #' + item.storyID : ''), story.join('\n\n')))
        parts.push(...section('验收标准', item.storyVerify))
        const children = Array.isArray(item.children) ? item.children : []
        if (children.length > 0) {
          const list = children.map((child) => '- #' + child.id + ' ' + child.name + '（' + (child.statusText ?? '') + '）').join('\n')
          parts.push(...section('子任务', list))
        }
      } else {
        parts.push(...section('需求描述', item.spec))
        parts.push(...section('验收标准', item.verify))
      }

      if (baseUrl !== '') {
        const object = kind === 'bug' ? 'bug' : kind === 'task' ? 'task' : 'story'
        parts.push('', '来源：' + baseUrl + '/' + object + '-view-' + item.id + '.html')
      }

      return parts.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n'
    }

    /**
     * 把本地绝对路径写成 Markdown 图片目标。
     *
     * **两处都必须做，都有实证**（用 DSH 同源的 micromark 解析真实产物）：
     *
     * 1. **反斜杠换正斜杠**：`E:\demo\.dsh-zentao\x.png` 会被 CommonMark
     *    按「反斜杠转义」解析成 `E:\demo.dsh-zentao\x.png`——`\.` 是合法转义，
     *    反斜杠被吃掉，路径指向不存在的文件。我们的目录名恰好是 `.dsh-zentao`，
     *    **每一张导出图都命中**。正斜杠形式则逐字符保留。
     * 2. **尖括号包裹目标**：路径含空格（如 `C:\Program Files\…`）时，
     *    裸目标会被解析成 `undefined`（整条图片语法失效）；`<…>` 形式正常保留。
     *
     * DSH 的 `fileMediaUrl` 认 Windows 形态的绝对路径（`/^[A-Za-z]:[/\\]/`），
     * 正斜杠同样满足；URL 编码由它自己 `encodeURIComponent` 处理，这里不做编码，
     * 免得把 `%20` 二次编码成 `%2520`。
     *
     * @param {string} path - 导出后的本地绝对路径。
     * @returns {string} 可直接放进 `![](…)` 的目标（已含尖括号）。
     */
    function markdownImageTarget(path) {
      const normalized = String(path ?? '').replace(/\\/g, '/')
      return '<' + normalized + '>'
    }

    /**
     * 把导出结果（images/skipped/attachments）追加成提示词末尾的清单。
     *
     * 为什么单独一个函数：sessionPrompt 在「打开弹窗」和「拿到 baseUrl」两个时机
     * 各生成一次；导出清单只在创建前生成一次，两者不能互相覆盖。
     *
     * @param {string} prompt - 当前提示词。
     * @param {t} t - 文案函数。
     * @param {{ images?: any[], skipped?: any[], attachments?: any[] }} assets - 导出结果。
     * @returns {string} 追加后的提示词（无可追加内容时原样返回）。
     */
    function appendAssetSections(prompt, t, assets) {
      const images = Array.isArray(assets?.images) ? assets.images : []
      const skipped = Array.isArray(assets?.skipped) ? assets.skipped : []
      const attachments = Array.isArray(assets?.attachments) ? assets.attachments : []
      if (images.length === 0 && skipped.length === 0 && attachments.length === 0) return prompt
      const lines = ['']
      if (images.length > 0) {
        lines.push('## ' + t('session.promptImages'))
        for (const image of images) lines.push(`- ![截图](${markdownImageTarget(image.path)})（${image.name}）`)
      }
      if (skipped.length > 0) {
        lines.push('', t('session.promptMissing'))
        for (const entry of skipped) lines.push(`- ${entry.title}：${entry.reason}`)
      }
      if (attachments.length > 0) {
        lines.push('', '## ' + t('session.promptAttachments'))
        for (const file of attachments) lines.push(`- ${file.title}（#${file.id}）`)
      }
      return String(prompt).replace(/\n{3,}/g, '\n\n').trimEnd() + '\n' + lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n'
    }

    /** 复制到剪贴板（新建会话不可用时的兜底）。 */
    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }

    /**
     * 收集缺陷的附件清单（名字 + 编号，写进提示词让会话知道有什么可问）。
     *
     * 口径与 Host 导出一致：图片附件会落盘，所以**不**在这里重复列图片
     * （清单只列 Host 判定的非图片文件，图片走 images 路径段）。
     *
     * @param {any} item - 缺陷对象（详情口径，含 actions）。
     * @param {Set<string>} exportedIds - 已落盘的文件 ID（这些不进附件清单）。
     */
    function collectAttachments(item, exportedIds) {
      const out = []
      const seen = new Set()
      for (const action of Array.isArray(item?.actions) ? item.actions : []) {
        for (const file of Array.isArray(action?.files) ? action.files : []) {
          const id = String(file.id ?? '')
          if (id === '' || id === '0' || seen.has(id) || exportedIds.has(id)) continue
          if (String(file.url ?? '') !== '') continue
          seen.add(id)
          out.push({ id, title: String(file.title ?? `#${id}`) })
        }
      }
      return out
    }

    /**
     * 内置目录浏览器：在弹窗内逐级浏览目录，选一个作为新工作区的目录。
     *
     * 为什么不用系统的 `pickDirectory()`：DSH NEXT 会把 LAN 地址写进
     * `connection.trustedHosts`（为了让局域网设备以后能访问），自适应目录
     * 选择器因此解析为 `browse`——而 wire 上的 `directoryPicker/pick` 只服务
     * `native` capability，必然被拒（实测报错见 DESIGN-NOTES）。
     * `listDirectory` / `createDirectory` 正是 browse 原语，本机可用。
     *
     * 另一个好处：远程浏览器场景（官方 browse 流程）同样适用，不再依赖
     * 宿主的交互形态。
     */
    function DirectoryBrowser({ t, onPick, onCancel }) {
      /** 当前目录信息：{path, home, crumbs, entries, truncated}。 */
      const [listing, setListing] = useState(null)
      const [phase, setPhase] = useState('loading')
      const [err, setErr] = useState('')
      const [folderName, setFolderName] = useState('')
      const [creating, setCreating] = useState(false)
      /**
       * 盘符行（Windows）：home 只在一个盘里，「上一级」走到盘根就到头，
       * 没有这行就永远到不了其他盘（用户实测反馈）。探测失败不报错——
       * 还有手动路径输入兜底。
       */
      const [drives, setDrives] = useState([])
      const [drivesPhase, setDrivesPhase] = useState('loading')
      const [pathDraft, setPathDraft] = useState('')

      /**
       * 目录浏览错误 → 用户看得懂的中文。
       *
       * 宿主抛的是 `DirectoryBrowseError`，message 形如
       * `directory browse failed: directory-unreadable: cannot list "work": not a fully qualified path`
       * —— 普通用户读到这串英文不知所以，而绝大多数错误就是"路径没写全"。
       * 因此识别出这一类给专门文案，其余保留原文（便于排查）。
       */
      const explainError = (problem) => {
        const raw = problem instanceof Error ? problem.message : String(problem)
        if (/not a fully qualified path/i.test(raw)) return t('session.dirBadPath')
        return raw
      }

      const load = async (path) => {
        setPhase('loading')
        setErr('')
        try {
          const next = await UI_WORKSPACE.listDirectory(path === '' ? undefined : path)
          setListing(next)
          setPhase('ready')
          return true
        } catch (problem) {
          setErr(explainError(problem))
          setPhase('error')
          return false
        }
      }

      useEffect(() => {
        // 无参 list 回宿主 home；这里不猜起始目录。
        void load('')
      }, [])

      useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const listed = await api('/drives')
            if (!alive) return
            setDrives(Array.isArray(listed?.drives) ? listed.drives : [])
            setDrivesPhase('ready')
          } catch {
            if (!alive) return
            // 列不到盘就不显示盘符行；手动路径输入仍在。
            setDrivesPhase('unavailable')
          }
        })()
        return () => {
          alive = false
        }
      }, [])

      const crumbs = Array.isArray(listing?.crumbs) ? listing.crumbs : []
      const entries = Array.isArray(listing?.entries) ? listing.entries : []
      const current = String(listing?.path ?? '')
      const truncated = listing?.truncated === true

      /**
       * 盘符是否高亮：按**盘根前缀**判断，不是精确相等。
       *
        * 精确相等时，在 `C:\Users\<用户名>` 子目录里浏览不会点亮 `C:\`，
       * 用户看不出"当前在哪个盘"（自测发现）。比较时都取首字符（盘符字母），
       * 免得依赖结尾反斜杠的书写形式。
       */
      const sameDrive = (drivePath) => {
        const a = String(current).trim().toUpperCase()
        const b = String(drivePath).trim().toUpperCase()
        return a !== '' && b !== '' && a.charAt(0) === b.charAt(0) && /^[A-Z]:\\?$/.test(b)
      }

      const createFolder = async () => {
        const name = folderName.trim()
        if (name === '' || creating) return
        setCreating(true)
        setErr('')
        try {
          const created = await UI_WORKSPACE.createDirectory(current, name)
          setFolderName('')
          await load(created)
        } catch (problem) {
          const raw = problem instanceof Error ? problem.message : String(problem)
          // 目录已存在是最常见的一种失败，给用户能懂的说法；其余保留原文。
          setErr(/directory-exists/i.test(raw) ? t('session.dirCreateFailed') + '：' + name : explainError(problem) || t('session.dirCreateFailed'))
        } finally {
          setCreating(false)
        }
      }

      const canGoUp = crumbs.length > 1
      const upPath = canGoUp ? String(crumbs[crumbs.length - 2].path ?? '') : ''

      /** 手动跳转：非空才请求；fullyQualified 由宿主校验，报错显示原文。 */
      const jumpToDraft = async () => {
        const target = pathDraft.trim()
        if (target === '') return
        // load 失败不抛（内部 setPhase('error')），所以用返回值判断成败：
        // 成功才清空输入，失败时保留，用户可以在原路径上改。
        if (await load(target)) setPathDraft('')
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        // 盘符行：点任意盘直接列它的根目录。
        drivesPhase === 'ready' && drives.length > 0
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 } },
              h('span', { style: { color: C.dim, flex: 'none' } }, t('session.dirDrives') + '：'),
              drives.map((drive) =>
                h(
                  'button',
                  {
                    key: drive.path,
                    type: 'button',
                    onClick: () => void load(String(drive.path ?? '')),
                    style: {
                      border: '1px solid ' + (sameDrive(drive.path) ? C.brand : C.line),
                      background: sameDrive(drive.path) ? 'color-mix(in srgb, ' + C.brand + ' 10%, transparent)' : 'transparent',
                      cursor: 'pointer',
                      font: 'inherit',
                      fontSize: 11.5,
                      padding: '2px 8px',
                      borderRadius: 999,
                      color: sameDrive(drive.path) ? C.brand : C.text,
                      fontWeight: sameDrive(drive.path) ? 620 : 400,
                    },
                  },
                  String(drive.label ?? drive.path),
                ),
              ),
              // 当前所在盘的说明：光靠高亮在色弱/暗色下不够明确。
              sameDrive(drives[0]?.path) || drives.some((drive) => sameDrive(drive.path))
                ? h(
                    'span',
                    { style: { color: C.dim, flex: 'none' } },
                    '（当前：' + String(current).charAt(0).toUpperCase() + ' 盘）',
                  )
                : null,
            )
          : null,
        // 面包屑：点任意一级跳转；"上一级"按钮对齐右侧。
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 } },
          h(
            'button',
            {
              type: 'button',
              onClick: onCancel,
              style: { border: 'none', background: 'transparent', color: C.brand, cursor: 'pointer', fontSize: 11.5, padding: 0, font: 'inherit' },
            },
            '← ' + t('act.cancel'),
          ),
          h('span', { style: { color: C.dim } }, '·'),
          ...crumbs.map((crumb, index) =>
            h(
              'span',
              { key: crumb.path, style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
              index > 0 ? h('span', { style: { color: C.dim } }, '›') : null,
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => void load(String(crumb.path ?? '')),
                  style: {
                    border: 'none',
                    background: 'transparent',
                    cursor: 'pointer',
                    font: 'inherit',
                    fontSize: 11.5,
                    padding: 0,
                    color: crumb.path === current ? C.text : C.brand,
                    fontWeight: crumb.path === current ? 620 : 400,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  },
                },
                crumb.name === '' ? String(listing?.home ?? '') : String(crumb.name ?? ''),
              ),
            ),
          ),
        ),
        // 手动路径跳转：盘符行失效（探测失败/特殊挂载点）时的兜底入口。
        h(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'center' } },
          h('input', {
            value: pathDraft,
            onChange: (event) => setPathDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') void jumpToDraft()
            },
            placeholder: drivesPhase === 'ready' ? t('session.dirPathPlaceholder') : t('session.dirDrivesUnavailable'),
            spellCheck: false,
            style: {
              flex: 1,
              minWidth: 160,
              padding: '6px 9px',
              borderRadius: 8,
              border: '1px solid ' + C.line,
              background: C.layer1,
              color: C.text,
              font: '12px/1.4 ui-monospace, SFMono-Regular, Consolas, monospace',
              boxSizing: 'border-box',
            },
          }),
          h(Button, { onClick: () => void jumpToDraft(), disabled: pathDraft.trim() === '' }, t('session.dirJump')),
        ),
        // 目录列表（ Miller 一栏 ）
        h(
          'div',
          {
            className: 'zt-scroll',
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 2,
              maxHeight: 240,
              overflowY: 'auto',
              padding: 4,
              borderRadius: 10,
              border: '1px solid ' + C.line,
              background: C.layer2,
            },
          },
          phase === 'loading'
            ? h('div', { style: { padding: '10px 8px', fontSize: 12, color: C.dim } }, t('session.dirLoading'))
            : phase === 'error'
              ? h('div', { style: { padding: '10px 8px', fontSize: 12, color: C.danger } }, err)
              : entries.length === 0
                ? h('div', { style: { padding: '10px 8px', fontSize: 12, color: C.dim } }, t('session.dirEmpty'))
                : entries.map((entry) =>
                    h(
                      'button',
                      {
                        key: entry.path,
                        type: 'button',
                        onClick: () => void load(String(entry.path ?? '')),
                        style: {
                          display: 'flex',
                          alignItems: 'center',
                          gap: 7,
                          width: '100%',
                          padding: '6px 8px',
                          borderRadius: 8,
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          textAlign: 'left',
                          font: 'inherit',
                          fontSize: 12,
                          color: C.text,
                        },
                      },
                      h('span', { style: { color: C.dim, flex: 'none' } }, '📁'),
                      h(
                        'span',
                        {
                          style: {
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            opacity: entry.hidden ? 0.6 : 1,
                          },
                        },
                        String(entry.name ?? ''),
                      ),
                    ),
                  ),
        ),
        // 截断提示：宿主 maxEntries 默认 1000，超出的层级不列出（truncated=true）。
        // 不提示的话用户会以为"这个目录只有这些"，从而漏掉目标目录。
        truncated
          ? h('div', { style: { fontSize: 11, color: C.warn, lineHeight: 1.5 } }, t('session.dirTruncated'))
          : null,
        // 新建文件夹 + 用此目录 + 上一级
        h(
          'div',
          { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
          h('input', {
            value: folderName,
            onChange: (event) => setFolderName(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') void createFolder()
            },
            placeholder: t('session.dirFolderName'),
            spellCheck: false,
            style: {
              flex: 1,
              minWidth: 120,
              padding: '7px 9px',
              borderRadius: 8,
              border: '1px solid ' + C.line,
              background: C.layer1,
              color: C.text,
              font: 'inherit',
              fontSize: 12,
              boxSizing: 'border-box',
            },
          }),
          h(Button, { onClick: () => void createFolder(), disabled: creating }, t('session.dirCreateFolder')),
          h(Button, { onClick: () => void load(upPath), disabled: !canGoUp }, t('session.dirUp')),
          h(
            Button,
            {
              onClick: () => void (async () => {
                try {
                  await onPick(current)
                } catch (problem) {
                  setErr(explainError(problem))
                }
              })(),
              primary: true,
              disabled: phase !== 'ready' || current === '',
            },
            t('session.dirUseThis'),
          ),
        ),
        err !== '' && phase !== 'error' ? h('div', { style: { fontSize: 12, color: C.danger, lineHeight: 1.5 } }, err) : null,
      )
    }

    /** 「转为会话」弹窗：选工作区 + 编辑初始提示词，只预填不发送。 */
    function SessionModal({ kind, item, t, onClose }) {
      const [workspaces, setWorkspaces] = useState([])
      const [phase, setPhase] = useState('loading')
      const [query, setQuery] = useState('')
      const [selected, setSelected] = useState('')
      const [prompt, setPrompt] = useState(() => sessionPrompt(kind, item, ''))
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [hint, setHint] = useState('')
      // 'list' = 工作区列表（默认）；'dir' = 内置目录浏览（新建工作区用）。
      const [dirMode, setDirMode] = useState(false)
      // 缺陷图片导出：done 前 busy 提示 exporting；结果进提示词。
      const [exportState, setExportState] = useState(null)

      useEffect(() => {
        let alive = true
        void (async () => {
          try {
            const [config, listed] = await Promise.all([
              api('/config').catch(() => ({ baseUrl: '' })),
              api('/workspaces').catch(() => ({ workspaces: [] })),
            ])
            if (!alive) return
            const root = String(config?.baseUrl ?? '').replace(/\/api\.php\/v2\/?$/, '')
            setPrompt(sessionPrompt(kind, item, root))
            // 弹窗打开时重新解析服务：apply 那一刻宿主插件图可能还没把
            // uiWorkspace 推成 ACTIVE，早取的句柄是 null 且不会自愈。
            bindServiceHandles()
            /**
             * 工作区列表：**优先读客户端 `workspaces` 服务**，回落到 Host 路由。
             *
             * 为什么优先：Host 的 `workspaceRegistry` 实体只有 `id`，没有 `workspaceId`；
             * 而 `uiWorkspace.startSession()` 按 `workspaceId` 匹配。用 id 会抛
             * `unknown workspace`，表现为"无法新建会话"。
             * 客户端服务的 items 才有 workspaceId，所以从这里取。
             */
            const fromService = (() => {
              const handle = readServiceChild(WORKSPACES, 'list')
              const snap = handle && typeof handle.getSnapshot === 'function' ? handle.getSnapshot() : null
              const rows = Array.isArray(snap?.items) ? snap.items : []
              return rows.map((w) => ({
                id: String(w.workspaceId ?? ''),
                workspaceId: String(w.workspaceId ?? ''),
                title: String(w.title ?? ''),
                path: String(w.path ?? ''),
                missing: false,
              })).filter((w) => w.id !== '')
            })()
            const items = fromService.length > 0
              ? fromService
              : (Array.isArray(listed?.workspaces) ? listed.workspaces : [])
            setWorkspaces(items)
            const remembered = items.find((entry) => entry.id === VIEW.sessionWorkspace && entry.missing !== true)
            const pick = remembered ?? items.find((entry) => entry.missing !== true) ?? items[0]
            // ⚠️ 选中值必须是 **workspaceId**，不是 Host registry 的 id：
            // DSH 的 uiWorkspace.startSession() / connectWorkspace() 按
            // `items.find(item => item.workspaceId === x)` 匹配，传 id 会抛
            // `unknown workspace <id>`，被 catch 后降级成"无法新建会话"。
            setSelected(pick ? String(pick.workspaceId ?? pick.id) : '')
            setPhase('ready')
          } catch (problem) {
            if (!alive) return
            setPhase('error')
            setError(problem instanceof Error ? problem.message : String(problem))
          }
        })()
        return () => {
          alive = false
        }
      }, [])

        const needle = query.trim().toLowerCase()
        const shown = needle === ''
          ? workspaces
          : workspaces.filter((entry) => (entry.title + ' ' + entry.path).toLowerCase().indexOf(needle) >= 0)

        /** 所选工作区的磁盘路径（图片导出目标）；取不到返回空串，由 Host 兜底目录接手。 */
        const findSelectedPath = () => {
          const hit = workspaces.find((entry) => String(entry.workspaceId ?? entry.id) === selected)
          return String(hit?.path ?? '')
        }

        /** 在给定路径上创建工作区（内置目录浏览器收尾：建好即选中）。 */
        const createWorkspaceAt = async (path) => {
          const created = await api('/workspaces', { method: 'POST', body: { path } })
          const entry = created?.workspace
          if (!entry || !entry.id) throw new Error(t('session.createFailed'))
          setWorkspaces((previous) => [entry].concat(previous.filter((old) => old.id !== entry.id)))
          // 新建成的工作区同样要选 workspaceId（见上方说明）。
          setSelected(String(entry.workspaceId ?? entry.id))
        }

      const create = () => {
        setError('')
        setHint('')
        // let 而不是 const：缺陷图片导出的路径清单要追加进来，
        // startSession / 剪贴板兜底都必须拿到**追加后**的完整提示词。
        let text = prompt.trim()
        if (text === '') {
          setError(t('session.emptyPrompt'))
          return
        }
        setBusy(true)
        void (async () => {
          try {
            // 点「创建会话」时再绑一次：用户可能在弹窗里停留很久，
            // 而 apply 时的句柄可能是在宿主插件图未就绪时取的 null。
            bindServiceHandles()
            if (UI_WORKSPACE === null || typeof UI_WORKSPACE.startSession !== 'function') {
              // ⚠️ 不吞：把"是哪个服务缺失"直接显示出来。
              throw new Error(t('session.noService') + '（' + describeServiceHandles() + '）')
            }
            if (selected !== '') VIEW.sessionWorkspace = selected

            // ── 缺陷图片落盘（kind=bug 且选中了工作区才有意义） ──
            //
            // 会话进程读不了插件的同源图片路由（带连接信任检查，实测无 Cookie 即 401），
            // 所以由 Host 把图写进所选工作区的 `.dsh-zentao/bug-<id>/`，
            // 提示词末尾给绝对路径清单。失败**不阻断创建**：图没带过去也要开会话。
            let exportNote = ''
            let assets = null
            if (kind === 'bug') {
              try {
                setHint(t('session.exportingAssets'))
                const exported = await api(`/bug-assets?id=${encodeURIComponent(item.id)}`, {
                  method: 'POST',
                  body: { dir: findSelectedPath() },
                })
                assets = exported?.assets ?? null
                if (assets !== null) {
                  const attachments = collectAttachments(item, new Set(assets.images.map((image) => String(image.id))))
                  text = appendAssetSections(text, t, { ...assets, attachments })
                  setPrompt(text)
                  exportNote = assets.fallbackHint === true ? t('session.exportedFallback') : t('session.exportedImages')
                }
              } catch (problem) {
                console.warn('[PW] 图片导出失败（继续创建会话）:', problem)
                exportNote = t('session.exportFailed')
              }
            }
            setHint(exportNote)

            // ── 会话 id 的取法（P1-3 的关键一步） ──
            //
            // `startSession` 返回 void，拿不到它创建出来的会话 id，而**没有 id 就
            // 无法回读状态**。所以改成先 `connectWorkspace` 拿到 id 再 startSession。
            //
            // 这个组合是 DSH 文档写明的：`connectWorkspace` 返回"已经可通过
            // Session 控制器寻址的会话"，而 `startSession` 的文档原话是
            // "Open the Workspace blank `connectWorkspace` resolves" —— 即
            // startSession 打开的就是 connectWorkspace 刚解析出的那个 blank。
            // 两者指向同一会话，因此这里拿到的 id 就是随后跳过去的那个。
            //
            // 没有选中工作区时无法调 connectWorkspace（它必填 workspaceId），
            // 此时退回原先的纯 startSession —— 代价仅仅是这条没有会话追踪，
            // 而不是报错。
            let sessionId = ''
            if (selected !== '' && typeof UI_WORKSPACE.connectWorkspace === 'function') {
              // ⚠️ 这里**不能吞错**。
              //
              // 原先 catch 掉 connectWorkspace 的错误再退回 startSession，看似
              // "降级"，实际是双重静默：startSession 返回 void，它内部把失败
              // 吞成 `console.warn('new session failed:')` —— 既不抛给调用方，
              // 也不进 DSH 日志文件。结果就是"点「创建会话」什么都不发生，
              // 也没有任何提示"，比报错还难查。
              //
              // 所以让错误照实往上抛，由外层 catch 显示给用户。
              sessionId = String((await UI_WORKSPACE.connectWorkspace(selected)) ?? '')
            }

            UI_WORKSPACE.startSession(selected === '' ? undefined : selected, { prompt: text, whenDraftExists: 'append' })

            // 记下「条目 ↔ 会话」关联。**失败不影响创建** —— 用户已经跳去会话了，
            // 这里报错也回不来；代价只是这条没有徽标。
            if (sessionId !== '') {
              try {
                await api('/session-links', {
                  method: 'POST',
                  body: {
                    kind: kind === 'offline' ? 'offline' : kind,
                    id: item.id,
                    sessionId,
                    workspaceId: selected,
                    origin: 'manual',
                  },
                })
                // 让总览立刻知道多了一条关联（不必等下次拉数据）。
                REFRESH.emit()
              } catch {
                /* 关联写失败：静默降级为"无追踪" */
              }
            }
            onClose()
          } catch (problem) {
            // ⚠️ 这里原先**吞掉真因**，只显示一句"已复制到剪贴板"，用户和
            // 维护者都看不到到底哪一步失败（工作区标识？服务缺失？宿主拒绝？）。
            // 改为：原始消息照实显示，剪贴板兜底文案降级成补充提示。
            console.error('[PW] 创建会话失败:', problem)
            void copyText(text)
            const message = problem instanceof Error ? problem.message : String(problem)
            setError(message)
            setHint(t('session.copied'))
          } finally {
            setBusy(false)
          }
        })()
      }

      const body = h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h('div', { style: { fontSize: 12, lineHeight: 1.6, color: C.dim } }, t('session.hint')),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { fontSize: 12, fontWeight: 600, color: C.sub } }, t('session.workspace')),
          workspaces.length > 5
            ? h(SearchInput, { value: query, onChange: setQuery, placeholder: t('session.search') })
            : null,
          h(
            'div',
            {
              className: 'zt-scroll',
              style: {
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                maxHeight: 248,
                overflowY: 'auto',
                padding: 4,
                borderRadius: 10,
                border: '1px solid ' + C.line,
                background: C.layer2,
              },
            },
            phase === 'loading'
              ? h('div', { style: { padding: '10px 8px', fontSize: 12, color: C.dim } }, t('common.loading'))
              : shown.length === 0
                ? h('div', { style: { padding: '10px 8px', fontSize: 12, color: C.dim } }, t('session.empty'))
                : shown.map((entry) =>
                    h(
                      'button',
                      {
                        key: entry.id,
                        type: 'button',
                        onClick: () => {
                          if (entry.missing === true) return
                          // 传 workspaceId（DSH 服务的匹配键），不是 id。
                          setSelected(String(entry.workspaceId ?? entry.id))
                        },
                        style: {
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'flex-start',
                          gap: 2,
                          width: '100%',
                          padding: '7px 9px',
                          borderRadius: 8,
                          border: '1px solid ' + (entry.id === selected ? C.brand : 'transparent'),
                          background: entry.id === selected ? 'color-mix(in srgb, ' + C.brand + ' 10%, transparent)' : 'transparent',
                          cursor: entry.missing === true ? 'not-allowed' : 'pointer',
                          opacity: entry.missing === true ? 0.5 : 1,
                          textAlign: 'left',
                          font: 'inherit',
                        },
                      },
                      h(
                        'span',
                        { style: { fontSize: 12.5, fontWeight: 600, color: C.text } },
                        (entry.title === '' ? entry.path : entry.title) + (entry.missing === true ? ' · ' + t('session.missing') : ''),
                      ),
                      h(
                        'span',
                        {
                          style: {
                            fontSize: 11,
                            color: C.dim,
                            fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
                            maxWidth: '100%',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          },
                        },
                        entry.path,
                      ),
                    ),
                  ),
          ),
          UI_WORKSPACE !== null && typeof UI_WORKSPACE?.listDirectory === 'function'
            ? h(
                'div',
                { style: { display: 'flex', justifyContent: 'flex-end' } },
                h(Button, { onClick: () => { setError(''); setDirMode(true) } }, t('session.newWorkspace')),
              )
            : null,
          dirMode
            ? h(DirectoryBrowser, {
                t,
                onCancel: () => setDirMode(false),
                onPick: async (path) => {
                  await createWorkspaceAt(path)
                  setDirMode(false)
                },
              })
            : null,
        ),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', { style: { fontSize: 12, fontWeight: 600, color: C.sub } }, t('session.prompt')),
          h('textarea', {
            value: prompt,
            onChange: (event) => setPrompt(event.target.value),
            spellCheck: false,
            style: {
              width: '100%',
              minHeight: 180,
              resize: 'vertical',
              padding: '9px 10px',
              borderRadius: 10,
              border: '1px solid ' + C.line,
              background: C.layer1,
              color: C.text,
              font: '12px/1.6 ui-monospace, SFMono-Regular, Consolas, monospace',
              boxSizing: 'border-box',
            },
          }),
        ),
        hint === '' ? null : h('div', { style: { fontSize: 12, color: C.warn, lineHeight: 1.6 } }, hint),
        error === '' ? null : h('div', { style: { fontSize: 12, color: C.danger, lineHeight: 1.6 } }, error),
      )

      return h(
        Modal,
        {
          title: t('session.title'),
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, t('act.cancel')),
            h(Button, { key: 'ok', onClick: create, primary: true, disabled: busy }, busy ? t('session.creating') : t('session.create')),
          ],
        },
        body,
      )
    }

    /** 新建按钮：弹窗填必填字段后提交。 */
    function CreateButton({ kind, t, onDone }) {
      const [open, setOpen] = useState(false)
      const [values, setValues] = useState({})
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      /**
       * 「影响版本」的候选需要**按执行异步拉取**。
       *
       * 为什么不像别的字段那样从 Context 拿：
       * 版本候选来自 `/executions/{id}/builds`，它依赖用户当前选中的执行，
       * 不可能在 bootstrap 时一次性预取（174 个执行 × N 条版本）。
       *
       * 只在 kind=bug 且已选执行时才请求；未选执行时给空数组，
       * 前端就显示"选执行后可选版本"——**不画一个装了错数据的下拉**。
       */
      /**
       * 新建表单的级联候选：项目 / 执行 / 版本，全部由所选产品决定。
       *
       * 为什么合并成一个 state：三者在禅道那边是同一个响应，
       * 分开存只会让"切换产品时漏清某一个"变成容易犯的错。
       */
      const [cascade, setCascade] = useState({ branches: [], projects: [], executions: [], builds: [], modules: [] })
      const [cascadeLoading, setCascadeLoading] = useState(false)
      /** 「更多」折叠区是否展开（次要字段默认收起）。 */
      const [showMore, setShowMore] = useState(false)
      // 产品 / 迭代 / 项目选项来自 Context（原先读模块级变量，见 WorkbenchDataContext 的说明）。
      const { products, executions, projects } = useWorkbenchData()

      /**
       * 选了产品 → 拉该产品下的级联候选（项目 / 执行 / 版本）。
       *
       * 为什么在**产品**这一层拉，而不是原来那样在执行层拉版本：
       * 这三个候选在禅道那边是同一个响应（`/bug-create-{productID}-0.json`），
       * 而且我们做不了"产品 → 项目"的本地推导——
       * 项目记录没有 product 字段，执行记录的 product 又恒为 0（多产品执行）。
       * 只有禅道自己那个接口才知道"这个产品下有哪些项目"。
       *
       * 竞态保护：快速切产品时先发的请求可能后到，把旧产品的候选写进新选择。
       * 用 `alive` 标记丢弃过期响应——这类"先发后到"是本项目修过的老毛病
       * （见 ARCHITECTURE-REVIEW 的 P1-1）。
       */
      useEffect(() => {
        if (!open || kind !== 'bug') return undefined
        const productID = String(values.productID ?? '').trim()
        if (productID === '') {
          setCascade({ branches: [], projects: [], executions: [], builds: [], modules: [] })
          return undefined
        }
        // 分支影响 模块 与 版本 两个候选集，一并送过去。
        const branchID = String(values.branch ?? '0').trim() || '0'
        let alive = true
        setCascadeLoading(true)
        api(`/create-options?productID=${encodeURIComponent(productID)}&branchID=${encodeURIComponent(branchID)}`)
          .then((body) => {
            if (!alive) return
            setCascade({
              branches: Array.isArray(body?.branches) ? body.branches : [],
              projects: Array.isArray(body?.projects) ? body.projects : [],
              executions: Array.isArray(body?.executions) ? body.executions : [],
              builds: Array.isArray(body?.builds) ? body.builds : [],
              modules: Array.isArray(body?.modules) ? body.modules : [],
            })
          })
          .catch(() => {
            if (alive) setCascade({ branches: [], projects: [], executions: [], builds: [], modules: [] })
          })
          .finally(() => {
            if (alive) setCascadeLoading(false)
          })
        return () => {
          alive = false
        }
      }, [open, kind, values.productID, values.branch])

      /**
       * 换产品时清掉已选的项目/执行/版本——它们属于上一个产品，留着就是错归属。
       * 只在产品**真的变了**时清，否则用户刚选完就被重置。
       */
      const lastProduct = useRef(null)
      useEffect(() => {
        if (!open) return
        const current = String(values.productID ?? '')
        if (lastProduct.current === null) {
          // 首次打开：记下初值，不清空
          lastProduct.current = current
          return
        }
        if (lastProduct.current === current) return
        lastProduct.current = current
        setValues((previous) => {
          const next = { ...previous }
          delete next.project
          delete next.execution
          delete next.openedBuild
          delete next.module
          // 分支也要重置：换产品后旧分支 ID 在别的产品里可能不存在。
          next.branch = '0'
          return next
        })
      }, [open, values.productID])

      /**
       * 换分支时清掉已选模块与版本——它们按分支取，留着就是错归属。
       * 模块路径带分支前缀（`/V1.0.0（Flow）/工作台`），旧分支的模块在新分支里根本不成立。
       */
      const lastBranch = useRef(null)
      useEffect(() => {
        if (!open) return
        const current = String(values.branch ?? '')
        if (lastBranch.current === null) {
          lastBranch.current = current
          return
        }
        if (lastBranch.current === current) return
        lastBranch.current = current
        setValues((previous) => {
          const next = { ...previous }
          delete next.module
          delete next.openedBuild
          return next
        })
      }, [open, values.branch])

      /**
       * 新建表单字段。
       *
       * 字段顺序对齐**禅道「提 Bug」页的实际填写顺序**（依据一份真实提单录屏还原）：
       *   所属产品 → 所属项目 → 所属执行 → 影响版本 → 严重程度 → 优先级 →
       *   当前指派 → Bug 标题 → 重现步骤 → （次要字段收进「更多」）
       *
       * 早期版本把「Bug 标题」放第一位、项目放倒数第三位，与实际习惯相反：
       * 填过禅道的人按顺序找，标题在最前面会让人以为不用选项目。
       *
       * 产品、项目、执行都用 `combo`（可输入筛选）——36 个项目、174 个执行，纯下拉不好找。
       *
       * ⚠️ **所属项目 / 所属执行 / 影响版本都是非必填**（用户确认；禅道页面上也不带红星）。
       * 有些人只报缺陷、不挂项目，强制必填会把人卡住。
       *
       * ⚠️ 刻意**没有**「所属模块 / 所属计划」：
       * 这两个下拉的候选来自 `/products/{id}/modules|plans`，当前账号一律 `Not allowed`
       * （实测）。没有候选数据还画下拉，只会给用户一个**空列表框**——比没有这个字段更糟。
       */
      const productField = {
        key: 'productID',
        kind: 'combo',
        label: t('field.product'),
        required: true,
        options: toOptions(products.map((item) => [String(item.id), item.name])),
      }
      const projectField = {
        key: 'project',
        kind: 'combo',
        label: t('field.project'),
        options: cascade.projects.map((item) => ({ value: String(item.id), label: item.name })),
        emptyHint: cascadeLoading
          ? t('combo.loading')
          : String(values.productID ?? '').trim() === ''
            ? t('combo.pickProductFirst')
            : t('combo.noneForProduct'),
      }
      /**
       * 所属执行：**按已选项目级联过滤**。
       *
       * 归属判定用 `projectName`（后端从执行显示名 `项目名/执行名` 里切出来的），
       * 不再前端解析字符串——那属于数据加工，放后端更不容易漂。
       * 未选项目时给全部（允许跳过项目直接选执行）。
       */
      const executionField = {
        key: 'execution',
        kind: 'combo',
        label: t('field.execution'),
        options: cascade.executions
          .filter((item) => {
            const picked = cascade.projects.find((p) => String(p.id) === String(values.project ?? ''))
            if (picked === undefined) return true
            return item.projectName === picked.name
          })
          .map((item) => ({ value: String(item.id), label: item.name })),
        emptyHint: cascadeLoading
          ? t('combo.loading')
          : t('combo.noneForProject'),
      }
      /**
       * 影响版本：候选来自产品级联（`cascade.builds`），显示名已是禅道格式
       * （`V1.0.3（Flow）/Flow-1.0.3-beta5`），直接给 label。
       *
       * 注意 `value` 可能是字符串 `trunk`（禅道"主干"的哨兵值），不是数字 ID，
       * 所以全程按字符串处理，不要 Number()。
       */
      const versionField = {
        key: 'openedBuild',
        kind: 'combo',
        label: t('field.openedBuild'),
        options: cascade.builds.map((item) => ({ value: item.id, label: item.name })),
        emptyHint: cascadeLoading
          ? t('combo.loading')
          : String(values.productID ?? '').trim() === ''
            ? t('combo.pickProductFirst')
            : t('combo.noneForProduct'),
      }
      /**
       * 分支：决定「模块」与「影响版本」的候选集。
       *
       * 实测同一产品下各分支的模块数完全不同（主干 181 / V1.0.0 19 / V1.0.1 57 /
       * V1.0.2 39 / V1.0.3 72），且模块路径带分支前缀（`/V1.0.0（Flow）/工作台`）。
       * 所以它必须是一个显式字段，不能隐藏成"默认主干"。
       *
       * ⚠️ `value: '0'` 是必需的，不是装饰：
       * 没有初值时 `values.branch` 是 `undefined`，会引发两个副作用——
       *   1. 分支下拉拿不到选中项，只显示一个空的「不限」；
       *   2. 「换产品时清空」的 effect 把 branch 设成 `'0'`，
       *      又触发「换分支时清空」的 effect，两个 effect 连环重置，
       *      把 module/builds 反复清掉，界面卡在「加载中…」。
       * 给它一个稳定初值 `'0'`（主干）就把这条链断开了。
       */
      const branchField = {
        key: 'branch',
        kind: 'select',
        label: t('field.branch'),
        value: '0',
        // required 同时起两个作用：不插「不限」空项（分支不能为空，
        // 它决定模块/版本候选），且让下拉在候选未到时保持待选而不是显示"不限"。
        required: true,
        options: cascade.branches.map((item) => ({ value: String(item.id), label: item.name })),
      }
      /**
       * 所属模块：**必填**（禅道 form-group.required 九项之一）。
       *
       * 这是实测撞出来的：不传 module 禅道直接报「所属模块不能为空」，
       * 用户点了「确认」才看到失败。早期版本把它判成"做不了"是错的——
       * 候选数据就在提单页 JSON 的 `moduleOptionMenu` 里。
       *
       * `0` 是根节点（路径显示为 `/`），禅道认它作合法值，即"不指定具体模块"。
       */
      const moduleField = {
        key: 'module',
        kind: 'combo',
        label: t('field.module'),
        required: true,
        options: cascade.modules.map((item) => ({ value: item.id, label: item.path })),
        emptyHint: cascadeLoading
          ? t('combo.loading')
          : String(values.productID ?? '').trim() === ''
            ? t('combo.pickProductFirst')
            : t('combo.noneForProduct'),
      }
      const fields =
        kind === 'bug'
          ? [
              productField,
              branchField,
              moduleField,
              projectField,
              executionField,
              versionField,
              { key: 'type', kind: 'select', label: t('field.type'), options: bugTypeOptions(t), value: 'codeerror', required: true },
              { key: 'severity', kind: 'select', label: t('field.severity'), options: severityOptions(t), value: '3', required: true },
              { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: '3', required: true },
              { key: 'assignedTo', kind: 'owner', label: t('field.assignedTo') },
              { key: 'title', kind: 'text', label: t('field.bugTitle'), required: true },
              // 重现步骤在禅道网页上带红星，但 v2 API 不强制（实测已有多条空 steps 的缺陷）。
              // UI 上不加 required，避免拦掉"确实没什么可复现步骤"的缺陷。
              { key: 'steps', kind: 'textarea', label: t('field.steps') },
            ]
          : kind === 'task'
            ? [
                { key: 'executionID', kind: 'select', label: t('field.execution'), required: true, options: toOptions(executions.map((item) => [String(item.id), item.name])) },
                { key: 'name', kind: 'text', label: t('field.name'), required: true },
                { key: 'assignedTo', kind: 'owner', label: t('field.assignedTo') },
                { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: '3' },
                { key: 'estimate', kind: 'number', label: t('field.estimate'), value: '0' },
                { key: 'estStarted', kind: 'date', label: t('field.estStarted'), value: today() },
                { key: 'deadline', kind: 'date', label: t('field.deadlineShort') },
                { key: 'desc', kind: 'textarea', label: t('field.desc') },
              ]
            : [
                productField,
                { key: 'title', kind: 'text', label: t('field.title'), required: true },
                { key: 'pri', kind: 'select', label: t('field.pri'), options: priOptions(t), value: '3' },
                { key: 'estimate', kind: 'number', label: t('field.estimate'), value: '0' },
                { key: 'qwtime', kind: 'date', label: t('field.expectedDelivery') },
                { key: 'assignedTo', kind: 'owner', label: t('field.assignedTo') },
                { key: 'spec', kind: 'textarea', label: t('field.spec') },
                { key: 'verify', kind: 'textarea', label: t('field.verify') },
              ]

      /**
       * 「更多」折叠区里的次要字段。
       *
       * 真实提单录屏里，用户只填了 项目/执行/版本/严重程度/优先级/指派/标题。
       * 这几项多数情况下不填，收进折叠区：默认收起，需要时展开。
       *
       * 注意 Bug 类型**不在**这里——它是禅道九项必填之一，
       * 藏进折叠区会让用户填完主表单点确认才发现漏了。
       *
       * 只有缺陷表单有折叠区；任务和需求的字段本来就少，平铺即可。
       */
      const moreFields =
        kind === 'bug'
          ? [
              { key: 'deadline', kind: 'date', label: t('field.deadlineShort') },
              { key: 'estimate', kind: 'number', label: t('field.estimateHours') },
              { key: 'consumed', kind: 'number', label: t('field.consumedHours') },
              { key: 'qwtime', kind: 'date', label: t('field.expectedDelivery') },
            ]
          : []

      /**
       * 必填校验与提交都要覆盖**主字段 + 折叠字段**。
       * 只校验 `fields` 会漏掉折叠区里的必填项（当前折叠区没有必填，但别留这个坑）。
       */
      const allFields = [...fields, ...moreFields]

      const start = () => {
        const initial = {}
        for (const field of allFields) {
          if (field.value !== undefined) initial[field.key] = field.value
        }
        setValues(initial)
        setError('')
        setShowMore(false)
        setOpen(true)
      }

      const submit = async () => {
        setBusy(true)
        setError('')
        try {
          const missing = allFields.find((field) => field.required && !String(values[field.key] ?? '').trim())
          if (missing) throw new Error(fill(t('act.required'), { field: missing.label }))
          const payload = { ...values }
          // 级联保护：切了项目之后，早先选中的执行可能已不属于新项目。
          // 不剔掉就会把缺陷挂到**别的项目**的执行下——禅道不会报错，但归属是错的。
          // 这与"openedBuild 填错值"是同一类问题：宁可不填，也不填错。
          const pickedProject = String(payload.project ?? '').trim()
          const pickedExecution = String(payload.execution ?? '').trim()
          if (pickedProject !== '' && pickedExecution !== '') {
            // 候选来源已改成产品级联（cascade.executions），校验也要跟着改，
            // 否则会拿另一套 ID 集合去比对，把合法值误删。
            const stillValid = (cascade.executions ?? []).some(
              (item) => String(item.id) === pickedExecution,
            )
            if (!stillValid) delete payload.execution
          }
          // ⚠️ 这里曾强行写 `openedBuild = ['trunk']`，已移除。
          // 那条是凭空的假值：该产品的真实版本名是 `Ultra-Flow V1.0.2.1版本第四轮测试` 这类，
          // 提交 `trunk` 只会让缺陷挂在一个不存在的版本下。
          // 现在不填影响版本（接口无权限拿候选），
          // 需要时由人在禅道网页补齐——比自动填一个错值诚实。
          await api('/create', { method: 'POST', body: { kind, fields: payload } })
          setOpen(false)
          REFRESH.emit()
          onDone?.()
        } catch (problem) {
          setError(problem instanceof Error ? problem.message : String(problem))
        } finally {
          setBusy(false)
        }
      }

      return h(
        'span',
        { style: { display: 'inline-flex' } },
        h(Button, { onClick: start, primary: true }, t('act.create')),
        open
          ? h(
              Modal,
              {
                title: t('act.create'),
                onClose: () => setOpen(false),
                footer: [
                  h(Button, { key: 'cancel', onClick: () => setOpen(false) }, t('act.cancel')),
                  h(Button, { key: 'ok', onClick: () => void submit(), primary: true, disabled: busy }, busy ? t('act.saving') : t('act.submit')),
                ],
              },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                fields.map((field) =>
                  h(FormField, {
                    key: field.key,
                    field,
                    value: values[field.key],
                    onChange: (next) => setValues((previous) => ({ ...previous, [field.key]: next })),
                    t,
                  }),
                ),
                // 「更多」折叠区：次要字段默认收起，不挡主流程。
                moreFields.length > 0
                  ? h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: 9 } },
                      h(
                        'button',
                        {
                          type: 'button',
                          onClick: () => setShowMore((previous) => !previous),
                          style: {
                            alignSelf: 'flex-start',
                            font: 'inherit',
                            fontSize: 12,
                            padding: '2px 8px',
                            borderRadius: 7,
                            border: `1px solid ${C.line}`,
                            background: 'transparent',
                            color: C.sub,
                            cursor: 'pointer',
                          },
                        },
                        `${showMore ? '▾' : '▸'} ${t('field.more')}`,
                      ),
                      showMore
                        ? moreFields.map((field) =>
                            h(FormField, {
                              key: field.key,
                              field,
                              value: values[field.key],
                              onChange: (next) => setValues((previous) => ({ ...previous, [field.key]: next })),
                              t,
                            }),
                          )
                        : null,
                    )
                  : null,
              ),
              error ? h('div', { style: { fontSize: 12, color: C.danger } }, error) : null,
            )
          : null,
      )
    }

    /** 单行文本输入框。 */
    function TextInput({ value, onChange, type, placeholder }) {
      return h('input', {
        type: type || 'text',
        value,
        placeholder,
        onChange: (event) => onChange(event.target.value),
        style: {
          width: '100%',
          boxSizing: 'border-box',
          font: 'inherit',
          fontSize: 12.5,
          padding: '7px 10px',
          borderRadius: 9,
          border: `1px solid ${C.line}`,
          background: C.layer2,
          color: C.text,
          outline: 'none',
        },
      })
    }

    /**
     * 登录设置抽屉：填禅道地址 / 账号 / 密码，保存前 Host 会先真登录一次。
     * @param {{ t: (key: string) => string, onClose: () => void, onSaved: (user: any) => void }} props
     */
    function SettingsDrawer({ t, onClose, onSaved }) {
      const [form, setForm] = useState({ baseUrl: '', account: '', password: '' })
      const [view, setView] = useState({ kind: 'loading' })
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      // 写保护：默认"禁止 Agent 改禅道需求/缺陷"。单独一份状态，保存与登录表单解耦
      // （登录失败不该影响写保护设置，反之亦然）。
      const [policy, setPolicy] = useState(null)
      const [policyBusy, setPolicyBusy] = useState(false)
      const [policyNote, setPolicyNote] = useState('')

      useEffect(() => {
        let alive = true
        api('/write-policy')
          .then((body) => {
            if (alive) setPolicy(body.policy ?? null)
          })
          .catch(() => {
            // 读不到就按最严格处理（界面上两个开关都显示为关闭）。
            if (alive) setPolicy({ allowAgentWriteBug: false, allowAgentWriteStory: false })
          })
        return () => {
          alive = false
        }
      }, [])

      const savePolicy = async (next) => {
        if (policyBusy) return
        setPolicyBusy(true)
        setPolicyNote('')
        try {
          const body = await api('/write-policy', { method: 'POST', body: next })
          setPolicy(body.policy ?? next)
          setPolicyNote(t('write.saved'))
        } catch (failure) {
          setPolicyNote(`${t('write.failed')}：${failure instanceof Error ? failure.message : String(failure)}`)
          // 保存失败就把开关退回服务端的真实值，避免界面显示"已放开"但实际仍被拦。
          try {
            const fresh = await api('/write-policy')
            setPolicy(fresh.policy ?? null)
          } catch {
            /* 读不到就保持原样，用户可重试 */
          }
        } finally {
          setPolicyBusy(false)
        }
      }

      useEffect(() => {
        let alive = true
        api('/config')
          .then((body) => {
            if (!alive) return
            setForm({
              baseUrl: body.baseUrl || '',
              account: body.account || '',
              password: '',
            })
            setView({ kind: 'ready', ...body })
          })
          .catch((failure) => {
            if (alive) setView({ kind: 'error', message: failure instanceof Error ? failure.message : String(failure) })
          })
        return () => {
          alive = false
        }
      }, [])

      const submit = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const payload = { baseUrl: form.baseUrl, account: form.account, password: form.password }
          const body = await api('/config', { method: 'POST', body: payload })
          onSaved(body.user)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(false)
        }
      }

      const logout = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          await api('/logout', { method: 'POST', body: {} })
          onSaved(null)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(false)
        }
      }

      const current = view.kind === 'ready' && view.user ? view.user.realname || view.user.account : ''

      return h(
        'div',
        {
          style: {
            position: 'absolute',
            inset: 0,
            zIndex: 30,
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            paddingTop: 72,
            background: 'rgba(15, 23, 42, 0.26)',
          },
          onClick: (event) => {
            if (event.target === event.currentTarget) onClose()
          },
        },
        h(
          'div',
          {
            style: {
              width: 440,
              maxWidth: '92%',
              borderRadius: 14,
              border: `1px solid ${C.line}`,
              background: C.layer1,
              boxShadow: '0 18px 48px rgba(15, 23, 42, 0.22)',
              padding: '16px 18px',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            },
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: { fontSize: 13.5, fontWeight: 660 } }, t('settings.title')),
            h('span', { style: { flex: 1 } }),
            h(
              'button',
              {
                type: 'button',
                onClick: onClose,
                style: {
                  border: 'none',
                  background: 'transparent',
                  color: C.dim,
                  fontSize: 15,
                  lineHeight: 1,
                  cursor: 'pointer',
                  padding: 4,
                },
              },
              '✕',
            ),
          ),
          h('span', { style: { fontSize: 11.5, color: C.dim, lineHeight: 1.6 } }, t('settings.hint')),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5 } }, h('span', { style: { fontSize: 11.5, color: C.dim } }, t('settings.baseUrl')), h(TextInput, { value: form.baseUrl, onChange: (value) => setForm({ ...form, baseUrl: value }), placeholder: 'http://zentao.example.com/biz/api.php/v2' })),
          h('span', { style: { fontSize: 10.5, color: C.dim, lineHeight: 1.5, marginTop: -2 } }, t('settings.baseUrlHint')),
          h('label', { style: { display: 'flex', flexDirection: 'column', gap: 5 } }, h('span', { style: { fontSize: 11.5, color: C.dim } }, t('settings.account')), h(TextInput, { value: form.account, onChange: (value) => setForm({ ...form, account: value }) })),
          h(
            'label',
            { style: { display: 'flex', flexDirection: 'column', gap: 5 } },
            h('span', { style: { fontSize: 11.5, color: C.dim } }, t('settings.password')),
            h(TextInput, { type: 'password', value: form.password, onChange: (value) => setForm({ ...form, password: value }), placeholder: t('settings.passwordPlaceholder') }),
          ),
          current
            ? h('span', { style: { fontSize: 11.5, color: C.ok } }, fill(t('settings.saved'), { user: current }))
            : null,
          error ? h('span', { style: { fontSize: 11.5, color: C.danger, overflowWrap: 'anywhere' } }, error) : null,
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 } },
            h(Button, { onClick: () => void submit(), disabled: busy, primary: true }, busy ? t('settings.saving') : t('settings.save')),
            h('span', { style: { flex: 1 } }),
            h(Button, { onClick: () => void logout(), disabled: busy }, t('settings.logout')),
          ),
          // ---------- 写保护（严禁擅自修改禅道提需求/缺陷） ----------
          h('div', { style: { height: 1, background: C.line, margin: '4px 0 2px' } }),
          h('span', { style: { fontSize: 12.5, fontWeight: 650 } }, t('write.title')),
          h('span', { style: { fontSize: 10.5, color: C.dim, lineHeight: 1.55 } }, t('write.hint')),
          policy === null
            ? h('span', { style: { fontSize: 11.5, color: C.dim } }, t('write.loading'))
            : h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
                ...[
                  ['allowAgentWriteBug', t('write.allowBug')],
                  ['allowAgentWriteStory', t('write.allowStory')],
                ].map(([key, label]) =>
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' } },
                    h('input', {
                      type: 'checkbox',
                      checked: policy[key] === true,
                      disabled: policyBusy,
                      onChange: (event) => void savePolicy({ ...policy, [key]: event.target.checked }),
                      style: { width: 14, height: 14, cursor: 'pointer' },
                    }),
                    h('span', { style: { fontSize: 11.5 } }, label),
                  ),
                ),
                policyNote
                  ? h(
                      'span',
                      {
                        style: {
                          fontSize: 10.5,
                          color: policyNote.startsWith(t('write.failed')) ? C.danger : C.ok,
                          overflowWrap: 'anywhere',
                        },
                      },
                      policyNote,
                    )
                  : null,
              ),
        ),
      )
    }

/** 缺陷列表行。 */
    function BugRow({ bug, t, active, overdue, onOpen, selected, onSelect }) {
      const due = dueInfo(bug.deadline)
      return h(
        Row,
        {
          active,
          overdue: overdue ?? due.level === 'overdue',
          onClick: onOpen,
          selected,
          onSelect,
        },
        h(
          'span',
          { style: { display: 'flex', gap: 8, alignItems: 'center', minWidth: 0, width: '100%' } },
          h(IdTag, { id: bug.id }),
          h('span', { style: { flex: 1, minWidth: 0, display: 'flex' } }, h(Title, null, bug.title)),
        ),
        h(
          'span',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
          h(Assignee, { name: bug.ownerName ?? bug.assignedToName, fallback: t('field.unassigned') }),
          h(StatusPill, { text: bug.statusText, color: statusColor(bug.status) }),
          bug.typeText ? h(Badge, null, bug.typeText) : null,
          h(Badge, { color: bug.severity <= 2 ? C.danger : C.sub }, bug.severityText),
          h(Badge, { color: bug.pri <= 2 ? C.warn : C.sub }, bug.priText),
          h(DueBadge, { value: bug.deadline, t, done: isDoneStatus(bug.status) }),
        ),
        h(Meta, { items: [bug.executionName || bug.productName, bug.openedDate] }),
      )
    }

    /** 缺陷详情。 */
    /**
     * 大图浮层：点详情里的截图/图片附件时全屏预览。
     *
     * 为什么不用 `<a target="_blank">`：面板跑在 DSH 的内嵌 webview 里，
     * 新开窗口没有去处，点击毫无反应（0.1.4 用户实测）。这里是同源渲染层，
     * 用同一张代理图（`/api/image?file=<id>`），凭据仍由 Host 侧带，不泄露。
     *
     * 分层：50 > Modal(40) > DetailShell(38)——盖在详情抽屉之上，
     * 关掉后详情原样还在。
     */
    function ImageLightbox({ src, alt, t, onClose }) {
      // Esc 必须走**捕获阶段**：DetailShell / Modal 都在 document 冒泡阶段监听
      // Esc，普通冒泡监听会让一次按键把浮层和底下的详情一起关掉。
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
          }
        }
        document.addEventListener('keydown', onKeyDown, true)
        return () => document.removeEventListener('keydown', onKeyDown, true)
      }, [onClose])
      return h(
        'div',
        {
          role: 'presentation',
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 50,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            background: 'rgba(8,11,17,0.78)',
            backdropFilter: 'blur(2px)',
          },
          onClick: onClose,
        },
        h('img', {
          src,
          alt,
          style: {
            maxWidth: '100%',
            maxHeight: '100%',
            objectFit: 'contain',
            borderRadius: 10,
            // 独立描边 + 轻阴影，让深色遮罩上的浅色截图仍有边界感。
            border: `1px solid ${C.line}`,
            boxShadow: '0 24px 64px rgba(0,0,0,0.5)',
            background: C.layer2,
            // 遮罩本身可点关闭，图片上点击也不应该关闭：挡住冒泡。
          },
          onClick: (event) => event.stopPropagation(),
        }),
        h(
          'button',
          {
            type: 'button',
            'aria-label': t('detail.closeImage'),
            title: t('detail.closeImage'),
            onClick: onClose,
            style: {
              position: 'absolute',
              // 不能贴窗口右上角 16px：DSH 自带的窗口关闭钮就在那条带里，
              // 两者太近极易误点，把整个 DSH 窗口关掉。下移到标题栏（约 40px）之下。
              top: 52,
              right: 18,
              width: 34,
              height: 34,
              borderRadius: 99,
              border: `1px solid ${C.line}`,
              background: 'rgba(255,255,255,0.08)',
              color: '#e8ecf4',
              fontSize: 15,
              lineHeight: 1,
              cursor: 'pointer',
            },
          },
          '✕',
        ),
      )
    }

    /** 附件区块：名称 + 大小 + 点击下载（图片走同源代理，其余仅展示）。 */
    function FilesBlock({ files, t }) {
      const list = Array.isArray(files) ? files : []
      // 图片附件点击打开大图浮层，非图片保持原样（无链接则纯展示）。
      const [preview, setPreview] = useState(null)
      if (list.length === 0) return null
      return h(
        Section,
        { title: t('detail.attachments') },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          list.map((file) => {
            const clickable = Boolean(file.url)
            const onOpen = clickable
              ? (event) => {
                  event.preventDefault()
                  setPreview({ src: file.url, alt: file.title || `#${file.id}` })
                }
              : undefined
            return h(
              'a',
              {
                key: file.id,
                href: file.url || undefined,
                target: clickable ? undefined : '_blank',
                rel: clickable ? undefined : 'noreferrer',
                title: file.title,
                onClick: onOpen,
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 12,
                  color: file.url ? C.brand : C.text,
                  textDecoration: 'none',
                  padding: '6px 8px',
                  borderRadius: 8,
                  border: `1px solid ${C.line}`,
                  background: C.layer1,
                  cursor: clickable ? 'zoom-in' : undefined,
                },
              },
              h(
                'span',
                { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                file.title || `#${file.id}`,
              ),
              file.size ? h('span', { style: { color: C.dim, fontSize: 11, flex: 'none' } }, `${Math.max(1, Math.round(file.size / 1024))} KB`) : null,
            )
          }),
          preview ? h(ImageLightbox, { key: 'preview', src: preview.src, alt: preview.alt, t, onClose: () => setPreview(null) }) : null,
        ),
      )
    }

    /**
     * 重现步骤/动态里内嵌的截图：禅道把图放在步骤与评论 HTML 里，正文剥离后单独渲染。
     * @param {{ images?: any[], t: any, label?: string, compact?: boolean }} props
     */
    function StepImages({ images, t, label, compact = false }) {
      const list = Array.isArray(images) ? images : []
      const [failed, setFailed] = React.useState({})
      // 当前放大查看的截图（点缩略图打开，Esc/点遮罩/✕ 关闭）。
      const [preview, setPreview] = useState(null)
      if (list.length === 0) return null
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: compact ? 6 : 8 } },
        label === null
          ? null
          : h('span', { style: { fontSize: 11, color: C.dim, letterSpacing: '0.04em' } }, label ?? t('bugs.stepImages')),
        list.map((image) =>
          h(
            'div',
            { key: image.url, style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            // 图片走本插件同源代理：浏览器跨站请求禅道不会带 zentaosid，直连必然裂图。
            // 点击打开同源大图浮层（webview 里 target="_blank" 没有去处，点了没反应）。
            failed[image.url]
              ? h(
                  'span',
                  { style: { fontSize: 12, color: C.danger } },
                  `${t('bugs.stepImageFailed')}：${image.alt || image.id}`,
                )
              : h('img', {
                  src: image.src || image.url,
                  alt: image.alt || image.id,
                  loading: 'lazy',
                  role: 'button',
                  tabIndex: 0,
                  'aria-label': `${image.alt || image.id}（${t('bugs.stepImages')}）`,
                  onError: () => setFailed((prev) => ({ ...prev, [image.url]: true })),
                  onClick: () => setPreview(image),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setPreview(image)
                    }
                  },
                  style: {
                    display: 'block',
                    maxWidth: '100%',
                    maxHeight: compact ? 200 : 320,
                    objectFit: 'contain',
                    borderRadius: 9,
                    border: `1px solid ${C.line}`,
                    background: C.layer2,
                    cursor: 'zoom-in',
                  },
                }),
            preview && (preview.url || '') === (image.url || '')
              ? h(ImageLightbox, {
                  key: 'preview',
                  src: preview.src || preview.url,
                  alt: preview.alt || preview.id,
                  t,
                  onClose: () => setPreview(null),
                })
              : null,
            h(
              'a',
              {
                href: image.url,
                target: '_blank',
                rel: 'noreferrer',
                style: { fontSize: 11, color: C.brand, textDecoration: 'none' },
              },
              image.alt || image.id,
            ),
          ),
        ),
      )
    }

    function BugDetail({ bug, t, onClose, onDone }) {
      return h(
        DetailShell,
        { title: `${t('bugs.detail')} #${bug.id}`, onClose },
        h('div', { style: { fontSize: 14, fontWeight: 650, lineHeight: 1.5, color: C.text } }, bug.title),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
          h(Field, { label: t('field.status') }, bug.statusText),
          h(Field, { label: t('field.type') }, bug.typeText || '—'),
          h(Field, { label: t('field.severity') }, bug.severityText),
          h(Field, { label: t('field.pri') }, bug.priText),
          h(Field, { label: t('field.product') }, bug.productName || '—'),
          h(Field, { label: t('field.execution') }, bug.executionName || '—'),
          h(Field, { label: t('field.story') }, bug.storyTitle || '—'),
          h(Field, { label: t('field.assignedTo') }, bug.assignedToName || '—'),
          h(Field, { label: t('field.deadline') }, bug.deadline || '—'),
          h(Field, { label: t('field.openedBy') }, `${bug.openedByName || '—'}${bug.openedDate ? ` · ${bug.openedDate}` : ''}`),
          bug.resolvedDate
            ? h(
                Field,
                { label: t('field.resolvedBy') },
                `${bug.resolvedByName || '—'} · ${bug.resolvedDate}${bug.resolutionText ? ` · ${bug.resolutionText}` : ''}`,
              )
            : null,
        ),
        h(TextBlock, { label: t('bugs.steps'), text: bug.steps }),
        h(StepImages, { images: bug.stepImages, t }),
        h(FilesBlock, { files: bug.files, t }),
        h(Timeline, { actions: bug.actions, t }),
        h(ActionBar, { kind: 'bug', item: bug, t, onDone }),
      )
    }

    /** 任务列表行。 */
    function TaskRow({ task, t, active, onOpen, selected, onSelect, kind = 'card', collapsed = false, childCount = 0, onToggle = null, summary = null, parentLabel = '', dimmed = false }) {
      const due = dueInfo(task.deadline)
      const finished = task.status === 'done' || task.status === 'closed'
      const percent = Math.max(0, Math.min(100, Number(task.progress) || 0))
      const shownPercent = summary ? summary.progress : percent
      /** 折叠箭头只对父任务渲染；点击不触发行本身的打开详情。 */
      const toggle =
        childCount > 0 && onToggle
          ? h(
              'span',
              {
                role: 'button',
                tabIndex: 0,
                'aria-label': t('tasks.subtasks'),
                onClick: (event) => {
                  event.stopPropagation()
                  onToggle()
                },
                onKeyDown: (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    event.stopPropagation()
                    onToggle()
                  }
                },
                style: {
                  flex: 'none',
                  width: 14,
                  height: 14,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                  color: C.sub,
                  fontSize: 10,
                  transform: collapsed ? 'rotate(-90deg)' : 'none',
                  transition: 'transform .12s ease',
                },
              },
              '▼',
            )
          : null
      /** 子任务：单行紧凑呈现，与父任务卡片、独立任务卡片形成三级差异。 */
      if (kind === 'child') {
        return h(
          Row,
          {
            active,
            overdue: due.level === 'overdue' && !finished,
            onClick: onOpen,
            selected,
            onSelect,
            dim: dimmed,
            kind,
          },
          h(
            'span',
            { style: { display: 'flex', alignItems: 'center', gap: 9, minWidth: 0, width: '100%' } },
            h(IdTag, { id: task.id }),
            h(
              'span',
              { style: { minWidth: 0, maxWidth: '52%', display: 'flex', overflow: 'hidden' } },
              h(Title, { size: 12.6, weight: 500, color: C.sub }, task.name),
            ),
            h(Assignee, { name: task.assignedToName, fallback: t('field.unassigned') }),
            h(StatusPill, { text: task.statusText, color: statusColor(task.status) }),
            h(Badge, { color: shownPercent >= 100 ? C.ok : C.sub }, `${shownPercent}%`),
            h(DueBadge, { value: task.deadline, t, done: isDoneStatus(task.status) }),
            h('span', { style: { flex: 1 } }),
          ),
        )
      }

      return h(
        Row,
        {
          active,
          overdue: due.level === 'overdue' && !finished,
          onClick: onOpen,
          selected,
          onSelect,
          dim: dimmed,
          kind,
        },
        h(
          'span',
          { style: { display: 'flex', gap: 8, alignItems: 'center', minWidth: 0, width: '100%' } },
          toggle,
          h(IdTag, { id: task.id }),
          h(
            'span',
            { style: { flex: 1, minWidth: 0, display: 'flex' } },
            kind === 'child'
              ? h(Title, { size: 12.6, weight: 500, color: C.sub }, task.name)
              : h(Title, null, task.name),
          ),
        ),
        h(
          'span',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
          kind === 'parent' ? h(Badge, { color: C.brand }, t('tasks.main')) : null,
          h(Assignee, { name: task.assignedToName, fallback: t('field.unassigned') }),
          h(StatusPill, { text: task.statusText, color: statusColor(task.status) }),
          h(Badge, { color: task.pri <= 2 ? C.warn : C.sub }, task.priText),
          h(Badge, { color: shownPercent > 0 ? C.ok : C.sub }, `${t('field.progress')} ${shownPercent}%`),
          h(DueBadge, { value: task.deadline, t, done: isDoneStatus(task.status) }),
          summary
            ? h(Badge, { color: summary.done === summary.total ? C.ok : C.brand }, fill(t('tasks.subCount'), { n: summary.total, d: summary.done }))
            : null,
        ),
        h(Meta, {
          items: [
            parentLabel,
            task.executionName,
            `${t('field.estimate')} ${task.estimate || 0} / ${t('field.consumed')} ${task.consumed || 0} / ${t('field.left')} ${task.left || 0}${t('unit.hour')}`,
            task.openedDate,
          ],
        }),
      )
    }

    /** 把扁平任务列表按 parent 组装成树；父任务不在列表里时当根，保证不丢行。 */
    function buildTaskTree(list, compare) {
      const nodes = new Map()
      list.forEach((task) => nodes.set(task.id, { task, children: [] }))
      const roots = []
      nodes.forEach((node) => {
        const parent = nodes.get(node.task.parent)
        if (parent && parent !== node) parent.children.push(node)
        else roots.push(node)
      })
      const sortLevel = (items) => {
        items.sort((left, right) => compare(left.task, right.task))
        items.forEach((item) => sortLevel(item.children))
      }
      sortLevel(roots)
      return roots
    }

    /** 父任务的子任务汇总：条数、完成数、平均进度。 */
    function childSummary(children) {
      if (children.length === 0) return null
      const done = children.filter((node) => node.task.status === 'done' || node.task.status === 'closed').length
      const progress = Math.round(children.reduce((sum, node) => sum + (Number(node.task.progress) || 0), 0) / children.length)
      return { total: children.length, done, progress }
    }

    /** 任务详情。 */
    function TaskDetail({ task, t, onClose, onDone, onOpenTask }) {
      return h(
        DetailShell,
        { title: `${t('detail.task')} #${task.id}`, onClose },
        h('div', { style: { fontSize: 14, fontWeight: 650, lineHeight: 1.5, color: C.text } }, task.name),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
          h(Field, { label: t('field.status') }, task.statusText),
          h(Field, { label: t('field.pri') }, task.priText),
          h(Field, { label: t('field.progress') }, `${task.progress}%`),
          h(Field, { label: t('field.execution') }, task.executionName || '—'),
          h(Field, { label: t('field.estimate') }, `${task.estimate}${t('unit.hour')}`),
          h(Field, { label: t('field.consumed') }, `${task.consumed}${t('unit.hour')}`),
          h(Field, { label: t('field.left') }, `${task.left}${t('unit.hour')}`),
          h(Field, { label: t('field.estStarted') }, task.estStarted || '—'),
          h(Field, { label: t('field.realStarted') }, task.realStarted || '—'),
          h(Field, { label: t('field.deadline') }, task.deadline || '—'),
          h(Field, { label: t('field.finishedDate') }, task.finishedDate || '—'),
          h(Field, { label: t('field.assignedTo') }, task.assignedToName || '—'),
          h(Field, { label: t('field.openedBy') }, `${task.openedByName || '—'}${task.openedDate ? ` · ${task.openedDate}` : ''}`),
        ),
        task.parent > 0
          ? h(
              'div',
              { style: { display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 12, color: C.dim } },
              h('span', null, t('tasks.parent')),
              onOpenTask
                ? h(
                    'span',
                    {
                      role: 'button',
                      tabIndex: 0,
                      onClick: () => onOpenTask(task.parent),
                      onKeyDown: (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          onOpenTask(task.parent)
                        }
                      },
                      style: { color: C.brand, cursor: 'pointer', fontWeight: 600 },
                    },
                    `#${task.parent} ${task.parentName || ''}`.trim(),
                  )
                : h('span', null, `#${task.parent} ${task.parentName || ''}`.trim()),
            )
          : null,
        Array.isArray(task.children) && task.children.length > 0
          ? h(
              Section,
              { title: `${t('tasks.subtasks')} (${task.children.length})` },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 6, marginTop: 2 } },
                task.children.map((child) =>
                  h(
                    'div',
                    {
                      key: child.id,
                      role: onOpenTask ? 'button' : undefined,
                      tabIndex: onOpenTask ? 0 : undefined,
                      onClick: onOpenTask ? () => onOpenTask(child.id) : undefined,
                      onKeyDown: onOpenTask
                        ? (event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              onOpenTask(child.id)
                            }
                          }
                        : undefined,
                      style: {
                        display: 'flex',
                        gap: 8,
                        alignItems: 'center',
                        padding: '6px 8px',
                        borderRadius: 8,
                        border: `1px solid ${C.line}`,
                        background: C.layer1,
                        cursor: onOpenTask ? 'pointer' : 'default',
                        fontSize: 12,
                      },
                    },
                    h(IdTag, { id: child.id }),
                    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, child.name),
                    h(StatusPill, { text: child.statusText, color: statusColor(child.status) }),
                    h('span', { style: { color: C.dim, fontVariantNumeric: 'tabular-nums' } }, `${child.progress}%`),
                  ),
                ),
              ),
            )
          : null,
        h(TextBlock, { label: t('field.desc'), text: task.desc }),
        h(FilesBlock, { files: task.files, t }),
        task.storyTitle
          ? h(TextBlock, { label: `${t('field.story')} #${task.storyID} ${task.storyTitle}`, text: task.storySpec })
          : null,
        h(TextBlock, { label: t('field.verify'), text: task.storyVerify }),
        h(Timeline, { actions: task.actions, t }),
        h(ActionBar, { kind: 'task', item: task, t, onDone }),
      )
    }

    /** 需求列表行。 */
    function StoryRow({ story, t, active, onOpen, selected, onSelect }) {
      return h(
        Row,
        {
          active,
          onClick: onOpen,
          selected,
          onSelect,
        },
        h(
          'span',
          { style: { display: 'flex', gap: 8, alignItems: 'center', minWidth: 0, width: '100%' } },
          h(IdTag, { id: story.id }),
          h('span', { style: { flex: 1, minWidth: 0, display: 'flex' } }, h(Title, null, story.title)),
        ),
        h(
          'span',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
          h(Assignee, { name: story.assignedToName, fallback: t('field.unassigned') }),
          h(StatusPill, { text: story.statusText, color: statusColor(story.status) }),
          // 已转出：在「全部」里看到它时，明确说明"球已不在我手上"，
          // 否则处理人是别人、用户会疑惑为什么还要跟踪它。
          story.needsAction !== true ? h(Badge, { color: C.dim }, t('stories.delegated')) : null,
          story.stageText && story.stageText !== story.statusText ? h(Badge, null, story.stageText) : null,
          h(Badge, { color: story.pri <= 2 ? C.warn : C.sub }, story.priText),
          story.estimate ? h(Badge, null, `${t('field.estimate')} ${story.estimate}${t('unit.hour')}`) : null,
          // 期望交付时间（禅道字段 qwtime）：需求列表里最该看见的时间点。
          story.deadline ? h(DueBadge, { value: story.deadline, t, done: isDoneStatus(story.status) }) : null,
          // 「我以什么身份参与」：口径收敛后一个列表里混着创建/指派/评审/转派多种来源，
          // 不标出来用户无法判断这条为什么在这里（尤其"我转派过"的，处理人已经是别人）。
          ...(Array.isArray(story.participation?.dimensions) && story.participation.dimensions.length > 0
            ? [
                h(
                  Badge,
                  { color: story.participation.reason === 'action' ? C.brand : C.sub },
                  story.participation.dimensions
                    .map((dim) => t(`stories.dim.${dim}`))
                    .filter((label) => !label.startsWith('stories.dim.'))
                    .join(' · '),
                ),
              ]
            : []),
        ),
        h(Meta, {
          items: [
            story.productName,
            story.taskCount ? `${story.taskCount} 个任务` : '',
            story.openedDate,
          ],
        }),
      )
    }

    /** 需求详情。 */
    function StoryDetail({ story, t, onClose, onDone }) {
      return h(
        DetailShell,
        { title: `${t('detail.story')} #${story.id}`, onClose },
        h('div', { style: { fontSize: 14, fontWeight: 650, lineHeight: 1.5, color: C.text } }, story.title),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
          h(Field, { label: t('field.status') }, story.statusText),
          h(Field, { label: t('field.stage') }, story.stageText || '—'),
          h(Field, { label: t('field.pri') }, story.priText),
          h(Field, { label: t('field.estimate') }, `${story.estimate}${t('unit.hour')}`),
          h(Field, { label: t('field.expectedDelivery') }, story.deadline || '—'),
          story.planOnline ? h(Field, { label: t('field.planOnline') }, story.planOnline) : null,
          h(Field, { label: t('field.assignedTo') }, story.assignedToName || '—'),
          h(Field, { label: t('field.openedBy') }, `${story.openedByName || '—'}${story.openedDate ? ` · ${story.openedDate}` : ''}`),
          h(Field, { label: '关联任务' }, String(story.taskCount ?? 0)),
        ),
        h(TextBlock, { label: t('field.spec'), text: story.spec }),
        h(TextBlock, { label: t('field.verify'), text: story.verify }),
        h(FilesBlock, { files: story.files, t }),
        h(Timeline, { actions: story.actions, t }),
        h(ActionBar, { kind: 'story', item: story, t, onDone }),
      )
    }

    /**
     * 本地偏好（localStorage）。
     *
     * 与 `VIEW` 的分工：
     *   - `VIEW` 是**内存态**，负责页签切换时的记忆（组件卸载不丢），面板卸载即复位。
     *   - 这里是**落盘态**，负责"关掉 DSH 再打开还在"的偏好。
     *
     * 三类 key 的边界（重要）：
     *   1. **账号级筛选偏好**：按账号隔离。账号 A 的"只看某产品"不该带到账号 B。
     *   2. **全局外观偏好**：主题、色调等，与账号无关。
     *   3. **绝不落盘的临时态**：`page`（重开回到第 1 页更符合预期）、
     *      以及所有"当前打开了哪个详情/弹窗"——这些是瞬时交互，不是偏好。
     */
    const PREF_PREFIX = 'dsh-personal-workbench.'

    /** 全局偏好（与账号无关）。 */
    const PREF_KEYS = {
      theme: `${PREF_PREFIX}theme.v1`,
      tint: `${PREF_PREFIX}tint.v1`,
      grouped: `${PREF_PREFIX}grouped.v1`,
      kpiCollapsed: `${PREF_PREFIX}kpiCollapsed.v1`,
      splitRight: `${PREF_PREFIX}splitRight.v1`,
      // 浮层窗口的位置与尺寸（与账号无关：它是"我把工作台放哪儿"的桌面级习惯）。
      floatRect: `${PREF_PREFIX}floatRect.v1`,
    }

    /** 账号级筛选偏好的 key（按账号隔离）。 */
    function viewPrefKey(account) {
      return `${PREF_PREFIX}view.v1.${account === '' ? 'anonymous' : account}`
    }

    /**
     * 读偏好。**任何异常都回退到 fallback**——localStorage 在隐私模式、
     * 配额用尽、或存了非法 JSON 时都会抛，不能让它影响面板渲染。
     */
    function readPref(key, fallback) {
      try {
        if (typeof localStorage === 'undefined') return fallback
        const raw = localStorage.getItem(key)
        if (raw === null) return fallback
        const parsed = JSON.parse(raw)
        return parsed === undefined ? fallback : parsed
      } catch {
        return fallback
      }
    }

    /** 写偏好。失败静默（偏好写不进去不该打断操作）。 */
    function writePref(key, value) {
      try {
        if (typeof localStorage === 'undefined') return false
        localStorage.setItem(key, JSON.stringify(value))
        return true
      } catch {
        return false
      }
    }

    /** 删偏好（用于"恢复默认"）。 */
    function removePref(key) {
      try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key)
      } catch {
        /* 忽略 */
      }
    }

    /**
     * 跨页签保留的筛选状态：页签切换会卸载子组件，用这里存住选择。
     *
     * ⚠️ 这是**模块级单例**，面板卸载后不会自动重置，所以：
     *   - 它是「会话内记忆」，不是 React state：改它**不会触发渲染**，
     *     各页签靠自己的 useState 初始化时读取一次（见各 Tab 的 `useState(() => VIEW.x)`）。
     *   - key 是手工维护的字符串，拼错就是静默失效。新增筛选时**必须**
     *     同时在下面的 INITIAL_VIEW 里登记，并同步该 Tab 的写回 useEffect。
     *   - `resetView()` 会在面板卸载时调用（见 ZentaoPanel 的清理 effect），
     *     避免换账号/重开面板时看到上一个人的筛选残留。
     */
    const INITIAL_VIEW = {
      product: '',
      status: 'unclosed',
      page: 1,
      execution: '',
      storyProduct: 'all',
      storyScope: 'open',
      storyStatus: '',
      sessionWorkspace: '',
      mineKind: '',
      mineStatus: '',
      mineKeyword: '',
      mineOverdue: false,
      bugSeverity: '',
      bugPri: '',
      bugOwner: '',
      bugType: '',
      bugKeyword: '',
      bugSort: 'id',
      taskStatus: '',
      taskPri: '',
      taskOwner: '',
      taskKeyword: '',
      taskSort: 'id',
      storyStage: '',
      storyPri: '',
      storyOwner: '',
      storyKeyword: '',
      storySort: 'id',
    }

    // 各页签各自记忆筛选条件：缺陷页的"全部产品"(all) 不能带到需求页（需求接口必须给数字产品 ID）。
    // 缺陷默认"未关闭"（口径已收敛为"我创建的 ∪ 指派给我的"，所以"未关闭"就是我还需要管的）；
    // 需求默认"未关闭"（口径是"我参与的需求"，全生命周期数据都在手里，默认只看未关闭）。
    const VIEW = { ...INITIAL_VIEW }

    /**
     * 把跨页签筛选状态复位到默认（面板卸载时调用，避免跨账号/跨次残留）。
     *
     * ⚠️ 复位后必须**把当前账号的落盘偏好读回来**（batch 3 修的回归）：
     * 面板卸载不只发生在"换账号/关面板"，也发生在**主区域 ↔ 浮层切换**时
     * （浮层是另一个挂载点，切换会让 `ZentaoPanel` 卸载再挂载）。
     * 只清不读的话，用户的筛选会在切浮层时被无声清空——而
     * `hydrateViewPrefs` 对同一账号是**早退**的（见那里的说明），
     * 指望它补回来是不可能的。
     *
     * 跨账号残留仍然安全：换账号时 `hydrateViewPrefs` 会带 `next !== VIEW_ACCOUNT`
     * 的条件走完整流程（复位 + 叠加新账号偏好），不会继承上一个人。
     */
    function resetView() {
      for (const key of Object.keys(VIEW)) delete VIEW[key]
      Object.assign(VIEW, INITIAL_VIEW)
      if (VIEW_ACCOUNT_KNOWN) applyViewPrefs(VIEW_ACCOUNT)
    }

    /**
     * 哪些 `VIEW` 键属于「偏好」应当落盘。
     *
     * 刻意**不含** `page`：重开面板回到第 1 页比"记住上次翻到第 7 页"更符合预期
     * （数据可能已经变了，停在一个可能不存在的页码上会让人困惑）。
     * 其余筛选条件都是"我想一直这么看"，落盘有益。
     */
    const PERSISTED_VIEW_KEYS = [
      'product', 'status',
      'execution',
      'storyProduct', 'storyScope', 'storyStatus',
      'mineKind', 'mineStatus', 'mineKeyword', 'mineOverdue',
      'bugSeverity', 'bugPri', 'bugOwner', 'bugType', 'bugKeyword', 'bugSort',
      'taskStatus', 'taskPri', 'taskOwner', 'taskKeyword', 'taskSort',
      'storyStage', 'storyPri', 'storyOwner', 'storyKeyword', 'storySort',
      // 注意：'sessionWorkspace' 是指向具体工作区的选择，属环境相关而非偏好，
      // 换机器/换目录后可能失效，故不落盘。
    ]

    /** 当前账号（用于按账号隔离偏好）；未登录时为 ''。 */
    let VIEW_ACCOUNT = ''

    /** 账号是否已知（bootstrap 回来后为 true）。 */
    let VIEW_ACCOUNT_KNOWN = false

    /**
     * 把当前 `VIEW` 的偏好部分写盘（按账号隔离）。
     *
     * 账号未知时**不写**：否则会先写进 `anonymous`，等账号回来后又读到另一份，
     * 表现为"第一次打开时筛选被重置一次"。
     */
    function persistView() {
      if (!VIEW_ACCOUNT_KNOWN) return
      const payload = {}
      for (const key of PERSISTED_VIEW_KEYS) {
        if (key in VIEW) payload[key] = VIEW[key]
      }
      writePref(viewPrefKey(VIEW_ACCOUNT), payload)
    }

    /**
     * 把落盘的偏好合并进 `VIEW`（仅覆盖**已登记**的键，且类型要对得上）。
     *
     * 类型校验很关键：localStorage 里的值可能是旧版本写的、或被人手改过。
     * 直接灌进 `VIEW` 会让筛选器拿到 `"true"` 这种字符串当布尔用，
     * 出问题时表现为"筛选莫名其妙不生效"，很难查。
     *
     * ⚠️ 换账号时会**重新**调用（账号变了就重新读那一份）：
     * 各 Tab 的筛选 state 是 `useState(() => VIEW.x)` 只在挂载那一刻读，
     * 所以换账号后必须强制各 Tab 重挂载才能看到新账号的偏好——
     * 这一步由 `viewEpoch` 驱动（见 `setBootstrap` 处的说明）。
     */
    function hydrateViewPrefs(account) {
      const next = String(account ?? '')
      // 同一账号重复 hydrate 无意义（且会把用户刚改的筛选覆盖回去），直接跳过。
      if (VIEW_ACCOUNT_KNOWN && next === VIEW_ACCOUNT) return false
      VIEW_ACCOUNT = next
      VIEW_ACCOUNT_KNOWN = true
      // 换账号：先把筛选复位到默认，再叠加新账号的偏好。
      // 否则 A 账号存的键、B 账号没存，B 会继承 A 的残留值。
      Object.assign(VIEW, INITIAL_VIEW)
      applyViewPrefs(VIEW_ACCOUNT)
      return true
    }

    /**
     * 把某账号的落盘偏好**叠加**进 `VIEW`（只覆盖已登记且类型对得上的键）。
     *
     * 从 `hydrateViewPrefs` 里抽出来，因为 `resetView()`（面板卸载时）也需要
     * 重新读回当前账号的偏好——主区域 ↔ 浮层切换会卸载再挂载面板，
     * 那时账号没变、`hydrateViewPrefs` 会早退，只能由这里补。
     *
     * @param {string} account - 要读取偏好的账号。
     */
    function applyViewPrefs(account) {
      const saved = readPref(viewPrefKey(String(account ?? '')), null)
      if (saved === null || typeof saved !== 'object') return
      for (const key of PERSISTED_VIEW_KEYS) {
        if (!(key in saved)) continue
        const value = saved[key]
        const fallback = INITIAL_VIEW[key]
        // 只接受与默认值同类型的值（'' 这类空串默认值放宽为 string）
        const sameType = typeof value === typeof fallback
          || (typeof fallback === 'string' && typeof value === 'string')
        if (sameType) VIEW[key] = value
      }
    }

    /**
     * 把一组筛选值写回 `VIEW` 并落盘。
     *
     * 各 Tab 原本各自写一遍 `VIEW.x = x` 的长 useEffect（4 份重复）。这里统一：
     * 写入 → 落盘。落盘只写入盘的键（见 `PERSISTED_VIEW_KEYS`），
     * 所以 `page` 这类临时态即使一并传进来也不会被持久化。
     *
     * @param {Record<string, unknown>} patch - 要写回的 `VIEW` 键值。
     */
    function commitView(patch) {
      for (const [key, value] of Object.entries(patch)) VIEW[key] = value
      persistView()
    }

    /** 未指派在筛选下拉里的取值。 */
    const NO_OWNER = '__none__'

    /** 截止日排序用：空值排最后。 */
    function dueRank(value) {
      const ms = dayMs(value)
      return ms || Number.MAX_SAFE_INTEGER
    }

    /** 关键词匹配：编号 / 标题 / 处理人，忽略大小写。 */
    function hitKeyword(keyword, ...fields) {
      if (!keyword) return true
      const needle = String(keyword).trim().toLowerCase()
      if (!needle) return true
      return fields.some((field) => String(field ?? '').toLowerCase().includes(needle))
    }

    /** 处理人是否命中筛选（NO_OWNER 表示未指派）。 */
    function hitOwner(name, filter) {
      if (!filter) return true
      const value = String(name ?? '').trim()
      if (filter === NO_OWNER) return !value || value === '—'
      return value === filter
    }

    /** 从数据里现抽处理人选项：全部 / 未指派 / 具体的人。 */
    function ownerOptions(list, t, pick) {
      const names = new Set()
      let hasNone = false
      list.forEach((item) => {
        const name = String(pick(item) ?? '').trim()
        if (!name || name === '—') hasNone = true
        else names.add(name)
      })
      const options = [{ value: '', label: t('filter.all') }]
      if (hasNone) options.push({ value: NO_OWNER, label: t('filter.none') })
      Array.from(names)
        .sort((left, right) => left.localeCompare(right, 'zh-Hans-CN'))
        .forEach((name) => options.push({ value: name, label: name }))
      return options
    }

    /** 从数据里现抽某一列的取值（状态 / 类型 / 阶段），按出现顺序去重。 */
    function distinctOptions(list, t, pick) {
      const seen = new Set()
      const options = [{ value: '', label: t('filter.all') }]
      list.forEach((item) => {
        const value = String(pick(item) ?? '').trim()
        if (!value || seen.has(value)) return
        seen.add(value)
        options.push({ value, label: value })
      })
      return options
    }

    /**
     * 产品下拉的选项（缺陷页签与需求页签共用）。
     *
     * 两件事必须一起做：
     *   1. 首项固定是「全部产品」，其值 `all` 是业务层约定的聚合值；
     *   2. **重名时补上产品编号**（`名称 (#id)`）。
     *
     * 第 2 条不是洁癖：下拉现在**可输入筛选**，而筛选是按标签匹配的。
     * 禅道允许不同项目集下存在同名产品，此时输入名字会同时匹配到两条
     * **长得完全一样**的选项——用户无法判断该选哪个。
     * （原生 `<select>` 时代同样分不清，但那时只能上下拖；能搜之后这个问题会被放大。）
     *
     * 只在**确实重名**时才加编号：全都不重名时给每个都缀编号，只会让下拉更吵。
     *
     * @param {object[]} products - 产品列表（每项含 id / name）。
     * @param {Function} t - 文案函数。
     * @returns {{value: string, label: string}[]} 下拉选项。
     */
    function productOptions(products, t) {
      const list = Array.isArray(products) ? products : []
      // 先统计名称出现次数，才知道谁需要消歧。
      const count = new Map()
      for (const item of list) {
        const name = String(item?.name ?? '')
        count.set(name, (count.get(name) ?? 0) + 1)
      }
      return [
        { value: 'all', label: t('bugs.product.all') },
        ...list.map((item) => {
          const name = String(item?.name ?? '')
          const id = Number(item?.id ?? 0)
          // 重名才缀编号；同时把编号放进 label，使**输入编号也能筛到**。
          const label = (count.get(name) ?? 0) > 1 ? `${name} (#${id})` : name
          return { value: String(id), label }
        }),
      ]
    }

    /** 关键词输入框。 */
    function SearchInput({ value, onChange, placeholder }) {
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 8px',
            height: 27,
            color: C.text,
            background: C.layer1,
            border: `1px solid ${C.line}`,
            borderRadius: 8,
          },
        },
        h('span', { style: { fontSize: 12, color: C.dim } }, '⌕'),
        h('input', {
          value,
          placeholder,
          onChange: (event) => onChange(event.target.value),
          style: {
            font: 'inherit',
            fontSize: 12,
            width: 132,
            border: 'none',
            outline: 'none',
            background: 'transparent',
            color: C.text,
          },
        }),
        value
          ? h(
              'button',
              {
                type: 'button',
                onClick: () => onChange(''),
                style: {
                  font: 'inherit',
                  fontSize: 13,
                  lineHeight: 1,
                  padding: 0,
                  border: 'none',
                  background: 'transparent',
                  color: C.dim,
                  cursor: 'pointer',
                },
              },
              '✕',
            )
          : null,
      )
    }

    /** 工具栏：等宽换行的一排筛选控件。 */
    function FilterBar({ children }) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
        children,
      )
    }

    /** 筛选标签。 */
    function Label({ children }) {
      return h('span', { style: { fontSize: 11.5, color: C.dim } }, children)
    }

    function BugsTab({ bootstrap, products, t, jump, onJumped }) {
      const [product, setProduct] = useState(() => VIEW.product || 'all')
      // 默认「未关闭」：口径已经收敛为「我创建的 ∪ 指派给我的」，
      // 所以"未关闭"就是"我还需要管的缺陷"，不再需要单独的"指派给我"视图
      // （那曾是全公司 993 条的池子，自己那条会淹在第 30 页）。
      const [status, setStatus] = useState(() => VIEW.status || 'unclosed')
      const [severity, setSeverity] = useState(VIEW.bugSeverity || '')
      const [pri, setPri] = useState(VIEW.bugPri || '')
      const [owner, setOwner] = useState(VIEW.bugOwner || '')
      const [type, setType] = useState(VIEW.bugType || '')
      const [keyword, setKeyword] = useState(VIEW.bugKeyword || '')
      const [sort, setSort] = useState(VIEW.bugSort || 'id')
      const [page, setPage] = useState(VIEW.page)
      const [state, setState] = useState({ kind: 'loading' })
      const [openBug, setOpenBug] = useState(null)
      const [detail, setDetail] = useState(null)
      const selection = useSelection()
      const [batch, setBatch] = useState(null)

      // 禅道只认 all / unclosed 两种视图；assignedtome 是历史遗留的旧视图名，
      // 现在"指派给我"已经并入统一口径（我创建的 ∪ 指派给我的），统一按未关闭处理。
      const SERVER_VIEW = { unclosed: 'unclosed', all: 'all', assignedtome: 'unclosed' }
      const serverView = SERVER_VIEW[status] ?? 'unclosed'

      useEffect(() => {
        commitView({
          product,
          status,
          page,
          bugSeverity: severity,
          bugPri: pri,
          bugOwner: owner,
          bugType: type,
          bugKeyword: keyword,
          bugSort: sort,
        })
      }, [product, status, page, severity, pri, owner, type, keyword, sort])

      const latest = useLatest()
      const load = useCallback(async () => {
        if (product === '') return
        const isCurrent = latest()
        setState({ kind: 'loading' })
        try {
          // 拿全量后再在前端筛选分页，避免"筛选只在当前页内生效"这种静默错误。
          //
          // 必须**循环翻页**：服务端单页上限是 1000，而产品级缺陷数可以远超它
          // （实测产品 #63 有 1754 条），只取 page=1 会让第 1001 条起**没有任何入口**——
          // 界面上既不提示"还有 N 条未显示"，翻页控件也到不了，用户只会觉得数据莫名少一截。
          // 服务端本来就是全量扫完再切片（见 index.js 的 pageOf），
          // 多翻一页是**缓存命中**（实测 0ms / 0 次禅道往返），所以循环取满是廉价的。
          const PAGE_SIZE = 1000
          // 防御上限：即使 recTotal 异常大（或服务端 pager 有 bug）也不会无限循环。
          const MAX_PAGES = 50
          const collected = []
          const seenIds = new Set()
          let scope = null
          let recTotal = 0
          let pageID = 1
          for (; pageID <= MAX_PAGES; pageID += 1) {
            const body = await api(
              `/bugs?product=${product}&status=${serverView}&page=${pageID}&limit=${PAGE_SIZE}`,
            )
            if (!isCurrent()) return
            if (pageID === 1) {
              scope = body.scope ?? null
              recTotal = Number(body.pager?.recTotal ?? 0)
            }
            const rows = Array.isArray(body.bugs) ? body.bugs : []
            for (const bug of rows) {
              // 越界页可能重复吐最后一页，按 id 去重兜底。
              const id = Number(bug?.id ?? 0)
              if (id > 0) {
                if (seenIds.has(id)) continue
                seenIds.add(id)
              }
              collected.push(bug)
            }
            if (rows.length === 0) break
            if (recTotal > 0 && collected.length >= recTotal) break
            if (rows.length < PAGE_SIZE) break
          }
          setState({ kind: 'ready', bugs: collected, scope, recTotal, truncated: recTotal > collected.length })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [product, serverView, latest])

      useEffect(() => {
        void load()
        // 写操作成功后广播刷新，页签跟着重新拉一次数据。
        return REFRESH.on(() => void load())
      }, [load])

      // 全局搜索命中：直接打开对应详情（列表数据可能还没回来，详情按 id 单独拉）。
      useEffect(() => {
        if (!jump || jump.kind !== 'bug') return
        setOpenBug({ id: jump.id })
        onJumped()
      }, [jump])
      useEffect(() => {
        if (openBug === null) {
          setDetail(null)
          return
        }
        let alive = true
        setDetail({ kind: 'loading' })
        api(`/bug?id=${openBug.id}`)
          .then((body) => {
            if (alive) setDetail({ kind: 'ready', bug: body.bug })
          })
          .catch((error) => {
            if (alive) setDetail({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [openBug])

      const raw = state.kind === 'ready' ? state.bugs : []

      /** 本地筛选 + 排序。 */
      const bugs = useMemo(() => {
        const filtered = raw.filter((bug) => {
          if (status === 'active' || status === 'resolved' || status === 'closed') {
            if (bug.status !== status) return false
          }
          if (severity && String(bug.severity) !== severity) return false
          if (pri && String(bug.pri) !== pri) return false
          if (type && bug.typeText !== type) return false
          if (!hitOwner(bug.ownerName ?? bug.assignedToName, owner)) return false
          return hitKeyword(keyword, bug.id, bug.title, bug.ownerName ?? bug.assignedToName, bug.productName, bug.executionName)
        })
        const SORT = {
          id: (left, right) => right.id - left.id,
          pri: (left, right) => (left.pri ?? 9) - (right.pri ?? 9) || right.id - left.id,
          severity: (left, right) => (left.severity ?? 9) - (right.severity ?? 9) || right.id - left.id,
          deadline: (left, right) => dueRank(left.deadline) - dueRank(right.deadline) || right.id - left.id,
        }
        return filtered.sort(SORT[sort] ?? SORT.id)
      }, [raw, status, severity, pri, type, owner, keyword, sort])

      const filtered = severity || pri || type || owner || keyword || ['active', 'resolved', 'closed'].includes(status)
      const pageSize = 30
      const pageTotal = Math.max(1, Math.ceil(bugs.length / pageSize))
      const current = Math.min(page, pageTotal)
      const shown = bugs.slice((current - 1) * pageSize, current * pageSize)

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, flex: 1 } },
        h(
          FilterBar,
          null,
          h(Label, null, t('bugs.product')),
          // 产品下拉**可输入筛选**：产品有几十个，纯下拉得在一长串里用眼睛找。
          // compact 是为了与筛选栏其它控件同高，避免把工具条撑高
          // （工具条高度属于浮层固定区，920 那个下限是按实测校准的）。
          h(ComboInput, {
            value: product,
            width: 150,
            compact: true,
            t,
            placeholder: t('combo.filterPlaceholder'),
            onChange: (value) => {
              // ComboInput 只会在选中时回调，空值不会被提交；
              // 产品必须有值（'all' 表示全部产品），所以这里不做空值保护。
              if (value === '') return
              setProduct(value)
              setPage(1)
            },
            options: productOptions(products, t),
          }),
          h(Label, null, t('bugs.status')),
          h(Select, {
            value: status,
            width: 112,
            onChange: (value) => {
              setStatus(value)
              setPage(1)
            },
            options: [
              { value: 'unclosed', label: t('bugs.status.unclosed') },
              { value: 'all', label: t('bugs.status.all') },
              { value: 'active', label: '激活' },
              { value: 'resolved', label: '已解决' },
              { value: 'closed', label: '已关闭' },
            ],
          }),
          h(Select, {
            value: severity,
            width: 106,
            onChange: (value) => {
              setSeverity(value)
              setPage(1)
            },
            options: [
              { value: '', label: `${t('field.severity')} ${t('filter.any')}` },
              ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: t(`severity.${value}`) })),
            ],
          }),
          h(Select, {
            value: pri,
            width: 100,
            onChange: (value) => {
              setPri(value)
              setPage(1)
            },
            options: [
              { value: '', label: `${t('field.pri')} ${t('filter.any')}` },
              ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: t(`pri.${value}`) })),
            ],
          }),
          h(Select, {
            value: type,
            width: 120,
            onChange: (value) => {
              setType(value)
              setPage(1)
            },
            options: distinctOptions(raw, t, (bug) => bug.typeText).map((option) =>
              option.value === '' ? { value: '', label: `${t('field.type')} ${t('filter.all')}` } : option,
            ),
          }),
          h(Select, {
            value: owner,
            width: 120,
            onChange: (value) => {
              setOwner(value)
              setPage(1)
            },
            options: ownerOptions(raw, t, (bug) => bug.ownerName ?? bug.assignedToName).map((option) =>
              option.value === '' ? { value: '', label: `${t('field.assignee')} ${t('filter.all')}` } : option,
            ),
          }),
          h(SearchInput, {
            value: keyword,
            onChange: (value) => {
              setKeyword(value)
              setPage(1)
            },
            placeholder: t('filter.keyword'),
          }),
          h(Select, {
            value: sort,
            width: 104,
            onChange: setSort,
            options: [
              { value: 'id', label: t('sort.id') },
              { value: 'pri', label: t('sort.pri') },
              { value: 'severity', label: t('sort.severity') },
              { value: 'deadline', label: t('sort.deadline') },
            ],
          }),
          filtered
            ? h(
                Button,
                {
                  onClick: () => {
                    setSeverity('')
                    setPri('')
                    setType('')
                    setOwner('')
                    setKeyword('')
                    setPage(1)
                  },
                },
                t('filter.clear'),
              )
            : null,
          h(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: 'auto', whiteSpace: 'nowrap' } },
            // 口径提示：明确告诉用户这里是"与我相关的缺陷"，不是全公司缺陷池。
            h(
              'span',
              {
                style: { fontSize: 11, color: C.dim, whiteSpace: 'nowrap' },
                title: t('bugs.scope.hint'),
              },
              t('bugs.scope.hint'),
            ),
            h(
              'span',
              { style: { fontSize: 11.5, color: C.dim } },
              state.kind === 'ready' ? fill(t('bugs.total'), { n: bugs.length }) : '',
            ),
            // 截断必须可见：宁可显式告诉用户"还有 N 条没显示"，
            // 也不要让他对着一个残缺的列表却以为这就是全部。
            state.kind === 'ready' && state.truncated === true
              ? h(
                  'span',
                  { style: { fontSize: 11.5, color: C.warn, fontWeight: 600 } },
                  fill(t('bugs.truncated'), { shown: raw.length, total: state.recTotal ?? raw.length }),
                )
              : null,
            h(Button, { onClick: () => selection.replace(shown.map((bug) => bug.id)) }, t('batch.selectAll')),
            h(Button, { onClick: () => void load() }, t('panel.refresh')),
          ),
        ),
        h(SelectionBar, {
          count: selection.count,
          list: selection.list,
          shownIds: shown.map((bug) => bug.id),
          t,
          busy: false,
          onAction: (action) => setBatch(action),
          onSelectAll: (ids) => selection.replace(ids),
          onClear: () => selection.clear(),
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 12, minHeight: 0, flex: 1 } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0, flex: 1, overflow: 'auto', paddingRight: 2 } },
            state.kind === 'loading' ? h(SkeletonRows, { count: 6 }) : null,
            state.kind === 'error' ? h(State, { kind: 'error', message: state.message, onRetry: () => void load(), t }) : null,
            state.kind === 'ready' && bugs.length === 0
              ? h(State, {
                  kind: 'empty',
                  // 收敛后空态只有两种含义：拿不到账号（无法判定归属），
                  // 或者确实"与我相关的一条都没有"。不再有"没指派给我但别人有一堆"的歧义。
                  message:
                    state.scope?.unavailable === true
                      ? t('bugs.scope.unavailable')
                      : status === 'unclosed' && !severity && !pri && !owner && !type && !keyword
                        ? t('bugs.empty.unclosed')
                        : t('panel.empty'),
                  // 已收敛到"与我相关"，所以不再提供"切到未关闭看看别人缺陷"的出口——
                  // 那正是本次要去掉的"看到无关缺陷"的行为。
                  action: null,
                  t,
                })
              : null,
            state.kind === 'ready'
              ? shown.map((bug) =>
                  h(BugRow, {
                    key: bug.id,
                    bug,
                    t,
                    active: openBug?.id === bug.id,
                    onOpen: () => setOpenBug(bug),
                    selected: selection.has(bug.id),
                    onSelect: (on) => selection.toggle(bug.id, on),
                  }),
                )
              : null,
            state.kind === 'ready' && pageTotal > 1
              ? h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'center', padding: '6px 0' } },
                  h(Button, { disabled: current <= 1, onClick: () => setPage(Math.max(1, current - 1)) }, t('bugs.pager.prev')),
                  h('span', { style: { fontSize: 11.5, color: C.dim } }, fill(t('bugs.pager.info'), { page: current, total: pageTotal })),
                  h(Button, { disabled: current >= pageTotal, onClick: () => setPage(Math.min(pageTotal, current + 1)) }, t('bugs.pager.next')),
                )
              : null,
          ),
          openBug === null
            ? null
            : detail?.kind === 'ready'
              ? h(BugDetail, { bug: detail.bug, t, onClose: () => setOpenBug(null), onDone: () => setOpenBug(null) })
              : h(DetailPlaceholder, { kind: detail?.kind, message: detail?.message, onClose: () => setOpenBug(null), t }),
        ),
        batch === null
          ? null
          : h(BatchModal, {
              kind: 'bug',
              action: batch,
              ids: selection.list,
              t,
              onClose: () => setBatch(null),
              onDone: () => {
                setBatch(null)
                selection.clear()
              },
            }),
      )
    }

/** 我的待办页签：缺陷与任务合成一条按「逾期 → 到期 → 优先级」排序的清单。 */
    function MineTab({ t, jump, onJumped }) {
      const [state, setState] = useState({ kind: 'loading' })
      const [open, setOpen] = useState(null)
      const [detail, setDetail] = useState(null)
      const [kind, setKind] = useState(VIEW.mineKind || '')
      const [status, setStatus] = useState(VIEW.mineStatus || '')
      const [keyword, setKeyword] = useState(VIEW.mineKeyword || '')
      const [overdueOnly, setOverdueOnly] = useState(VIEW.mineOverdue || false)

      useEffect(() => {
        commitView({
          mineKind: kind,
          mineStatus: status,
          mineKeyword: keyword,
          mineOverdue: overdueOnly,
        })
      }, [kind, status, keyword, overdueOnly])

      const latest = useLatest()
      const load = useCallback(async (options = {}) => {
        const isCurrent = latest()
        if (options.force === true) setState((previous) => ({ ...previous, refreshing: true }))
        else if (options.silent !== true) setState({ kind: 'loading' })
        try {
          const body = await api(options.force === true ? '/mine?refresh=1' : '/mine')
          if (!isCurrent()) return
          setState({ kind: 'ready', ...body })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [latest])

      useEffect(() => {
        void load()
        // 写操作成功后广播刷新，页签跟着重新拉一次数据。
        return REFRESH.on(() => void load())
      }, [load])

      // 命中旧快照时（stale/partial）Host 已在后台跑权威扫描：这里过一会儿自动再拉一次，
      // 否则用户得手动刷新才能看到后台校准后的结果。限次，避免禅道不可用时无限轮询；
      // 数据一旦变新鲜就重置计数，下次再出现陈旧快照仍能自动跟进。
      const followed = useRef(0)
      useEffect(() => {
        const freshness = state.kind === 'ready' ? state.freshness : null
        if (!freshness || (!freshness.stale && !freshness.partial)) {
          followed.current = 0
          return
        }
        if (followed.current >= 3) return
        followed.current += 1
        // silent：后台校准的自动跟进不该把已有列表闪成"加载中"。
        const timer = setTimeout(() => void load({ silent: true }), 20000)
        return () => clearTimeout(timer)
      }, [state, load])

      useEffect(() => {
        if (!jump || (jump.kind !== 'bug' && jump.kind !== 'task')) return
        setOpen({ type: jump.kind, id: jump.id })
        onJumped()
      }, [jump])

      useEffect(() => {
        if (open === null) {
          setDetail(null)
          return
        }
        let alive = true
        setDetail({ kind: 'loading' })
        const path = open.type === 'bug' ? `/bug?id=${open.id}` : `/task?id=${open.id}`
        api(path)
          .then((body) => {
            if (alive) setDetail({ kind: 'ready', type: open.type, item: body.bug ?? body.task })
          })
          .catch((error) => {
            if (alive) setDetail({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [open])

      if (state.kind !== 'ready') {
        return h(
          'div',
          { style: { flex: 1 } },
          h(State, { kind: state.kind, message: state.message, onRetry: () => void load(), t }),
        )
      }

      /** 缺陷与任务合成一条清单，带上排序/筛选需要的字段。 */
      const all = [
        ...state.bugs.map((bug) => ({
          type: 'bug',
          id: bug.id,
          due: bug.deadline,
          pri: bug.pri,
          // 原始 status（不是 statusText）：逾期判定必须看状态本身，
          // 文案是本地化的、可能变，不能拿来当判据。
          status: bug.status,
          statusText: bug.statusText,
          title: bug.title,
          owner: bug.ownerName ?? bug.assignedToName,
          bug,
        })),
        ...state.tasks.map((task) => ({
          type: 'task',
          id: task.id,
          due: task.deadline,
          pri: task.pri,
          status: task.status,
          statusText: task.statusText,
          title: task.name,
          owner: task.assignedToName,
          task,
        })),
      ]

      // 已完成的条目不算逾期：它的截止日只是历史，不该继续被"逾期"催办。
      const overdueOf = (item) => (isDoneStatus(item.status) ? false : dueInfo(item.due).level === 'overdue')
      const overdueCount = all.filter(overdueOf).length

      const items = all
        .filter((item) => {
          if (kind && item.type !== kind) return false
          if (status && item.statusText !== status) return false
          if (overdueOnly && !overdueOf(item)) return false
          return hitKeyword(keyword, item.id, item.title, item.owner)
        })
        .sort((left, right) => {
          const leftOverdue = overdueOf(left) ? 0 : 1
          const rightOverdue = overdueOf(right) ? 0 : 1
          if (leftOverdue !== rightOverdue) return leftOverdue - rightOverdue
          const leftDue = dayMs(left.due) || Number.MAX_SAFE_INTEGER
          const rightDue = dayMs(right.due) || Number.MAX_SAFE_INTEGER
          if (leftDue !== rightDue) return leftDue - rightDue
          if (left.pri !== right.pri) return left.pri - right.pri
          return right.id - left.id
        })

      const active = kind || status || keyword || overdueOnly

      return h(
        'div',
        { style: { display: 'flex', gap: 12, minHeight: 0, flex: 1 } },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0, overflow: 'auto', paddingRight: 2 } },
          h(
            FilterBar,
            null,
            h('span', { style: { fontSize: 12.5, fontWeight: 650, color: C.text } }, t('mine.title')),
            h(Badge, null, String(items.length)),
            overdueCount > 0 ? h(Badge, { color: C.danger }, `${t('field.overdue')} ${overdueCount}`) : null,
            h(Select, {
              value: kind,
              width: 96,
              onChange: setKind,
              options: [
                { value: '', label: t('filter.all') },
                { value: 'bug', label: t('type.bug') },
                { value: 'task', label: t('type.task') },
              ],
            }),
            h(Select, {
              value: status,
              width: 106,
              onChange: setStatus,
              options: distinctOptions(all, t, (item) => item.statusText).map((option) =>
                option.value === '' ? { value: '', label: `${t('bugs.status')} ${t('filter.all')}` } : option,
              ),
            }),
            h(SearchInput, { value: keyword, onChange: setKeyword, placeholder: t('filter.keyword') }),
            // 手动刷新 = 强制刷新：跳过 Host 侧缓存，直接打禅道重新聚合。默认的 load()
            // 会命中缓存，用户点了"刷新"却看到一样的旧列表，就是这个原因。
            h(
              Button,
              { disabled: state.refreshing === true, onClick: () => void load({ force: true }) },
              state.refreshing === true ? t('fresh.refreshing') : t('panel.refresh'),
            ),
            h(FreshnessNote, { freshness: state.freshness, t }),
            h(
              Button,
              {
                primary: overdueOnly,
                onClick: () => setOverdueOnly((value) => !value),
              },
              t('filter.overdue'),
            ),
            active
              ? h(
                  Button,
                  {
                    onClick: () => {
                      setKind('')
                      setStatus('')
                      setKeyword('')
                      setOverdueOnly(false)
                    },
                  },
                  t('filter.clear'),
                )
              : null,
          ),
          items.length === 0
            ? h(State, {
                kind: 'empty',
                // 明确说明"确实是空的"，而不是接口失败——禅道里没有指派给你的缺陷/任务时就是这个状态。
                message: kind || status || keyword || overdueOnly ? t('panel.empty') : t('mine.empty'),
                t,
              })
            : items.map((item) =>
                item.type === 'bug'
                  ? h(BugRow, {
                      key: `b${item.id}`,
                      bug: item.bug,
                      t,
                      active: open?.type === 'bug' && open.id === item.id,
                      onOpen: () => setOpen({ type: 'bug', id: item.id }),
                    })
                  : h(TaskRow, {
                      key: `t${item.id}`,
                      task: item.task,
                      t,
                      active: open?.type === 'task' && open.id === item.id,
                      onOpen: () => setOpen({ type: 'task', id: item.id }),
                      parentLabel: item.task.parent > 0 ? fill(t('tasks.belongsTo'), { id: item.task.parent }) : '',
                    }),
              ),
        ),
        open === null
          ? null
          : detail?.kind === 'ready'
            ? detail.type === 'bug'
              ? h(BugDetail, { bug: detail.item, t, onClose: () => setOpen(null), onDone: () => setOpen(null) })
              : h(TaskDetail, {
                  task: detail.item,
                  t,
                  onClose: () => setOpen(null),
                  onDone: () => setOpen(null),
                  onOpenTask: (id) => setOpen({ type: 'task', id }),
                })
            : h(DetailPlaceholder, { kind: detail?.kind, message: detail?.message, onClose: () => setOpen(null), t }),
      )
    }

/** 任务页签。 */
    function TasksTab({ executions, t, jump, onJumped }) {
      const [execution, setExecution] = useState(() => VIEW.execution || String(executions[0]?.id ?? ''))
      const [status, setStatus] = useState(VIEW.taskStatus || '')
      const [pri, setPri] = useState(VIEW.taskPri || '')
      const [owner, setOwner] = useState(VIEW.taskOwner || '')
      const [keyword, setKeyword] = useState(VIEW.taskKeyword || '')
      const [sort, setSort] = useState(VIEW.taskSort || 'id')
      const [state, setState] = useState({ kind: 'loading' })
      const [openTask, setOpenTask] = useState(null)
      const [detail, setDetail] = useState(null)
      const selection = useSelection()
      const [batch, setBatch] = useState(null)

      useEffect(() => {
        commitView({
          execution,
          taskStatus: status,
          taskPri: pri,
          taskOwner: owner,
          taskKeyword: keyword,
          taskSort: sort,
        })
      }, [execution, status, pri, owner, keyword, sort])

      const latest = useLatest()
      const load = useCallback(async () => {
        const isCurrent = latest()
        setState({ kind: 'loading' })
        try {
          // 没有迭代时不带 execution：服务端会明确报缺参数。
          const query = execution === '' ? '' : `?execution=${encodeURIComponent(execution)}`
          const body = await api(`/tasks${query}`)
          if (!isCurrent()) return
          setState({ kind: 'ready', tasks: body.tasks ?? [] })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [execution, latest])

      useEffect(() => {
        void load()
        // 写操作成功后广播刷新，页签跟着重新拉一次数据。
        return REFRESH.on(() => void load())
      }, [load])

      useEffect(() => {
        if (!jump || jump.kind !== 'task') return
        setOpenTask(jump.id)
        onJumped()
      }, [jump])

      useEffect(() => {
        if (openTask === null) {
          setDetail(null)
          return
        }
        let alive = true
        setDetail({ kind: 'loading' })
        api(`/task?id=${openTask}`)
          .then((body) => {
            if (alive) setDetail({ kind: 'ready', task: body.task })
          })
          .catch((error) => {
            if (alive) setDetail({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [openTask])

      const raw = state.kind === 'ready' ? state.tasks : []

      const SORTERS = useMemo(
        () => ({
          id: (left, right) => right.id - left.id,
          pri: (left, right) => (left.pri ?? 9) - (right.pri ?? 9) || right.id - left.id,
          deadline: (left, right) => dueRank(left.deadline) - dueRank(right.deadline) || right.id - left.id,
          progress: (left, right) => (right.progress ?? 0) - (left.progress ?? 0) || right.id - left.id,
        }),
        [],
      )
      const compare = SORTERS[sort] ?? SORTERS.id

      /** 禅道的任务接口不吃 status 参数，全部在前端过滤。 */
      const matched = useMemo(
        () =>
          raw.filter((task) => {
            if (status && task.statusText !== status) return false
            if (pri && String(task.pri) !== pri) return false
            if (!hitOwner(task.assignedToName, owner)) return false
            return hitKeyword(keyword, task.id, task.name, task.assignedToName, task.executionName)
          }),
        [raw, status, pri, owner, keyword],
      )
      const matchedIds = useMemo(() => new Set(matched.map((task) => task.id)), [matched])

      /** 命中子任务时把父链补回来，避免树里出现孤儿行（补进来的父行会调暗）。 */
      const tasks = useMemo(() => {
        const byId = new Map(raw.map((task) => [task.id, task]))
        const kept = matched.slice()
        const seen = new Set(kept.map((task) => task.id))
        kept.forEach((task) => {
          let parentID = Number(task.parent ?? 0)
          let guard = 0
          while (parentID > 0 && guard < 16) {
            const parentTask = byId.get(parentID)
            if (!parentTask) break
            if (!seen.has(parentID)) {
              seen.add(parentID)
              kept.push(parentTask)
            }
            parentID = Number(parentTask.parent ?? 0)
            guard += 1
          }
        })
        return kept
      }, [raw, matched])

      const [collapsed, setCollapsed] = useState(() => new Set())
      const tree = useMemo(() => buildTaskTree(tasks, compare), [tasks, compare])

      /** 全选本页：包含父任务（父任务勾选即整棵子树，批量按 id 倒序执行，先关子任务）。 */
      const selectableIds = useMemo(() => {
        const ids = []
        const walk = (nodes) =>
          nodes.forEach((node) => {
            ids.push(node.task.id)
            walk(node.children)
          })
        walk(tree)
        return ids
      }, [tree])

      const parentIds = useMemo(() => {
        const ids = []
        const walk = (nodes) =>
          nodes.forEach((node) => {
            if (node.children.length > 0) {
              ids.push(node.task.id)
              walk(node.children)
            }
          })
        walk(tree)
        return ids
      }, [tree])

      /** 递归渲染：父行 + 缩进在竖线里的子行，视觉上是一组。 */
      const subtreeIds = (node) => {
        const out = [node.task.id]
        const walk = (current) => {
          for (const kid of current.children ?? []) {
            out.push(kid.task.id)
            walk(kid)
          }
        }
        walk(node)
        return out
      }
      const renderNodes = (nodes, depth) =>
        nodes.map((node) => {
          const kids = node.children
          const folded = collapsed.has(node.task.id)
          const scopeIds = subtreeIds(node)
          const pickedCount = scopeIds.filter((id) => selection.has(id)).length
          const allPicked = pickedCount === scopeIds.length
          return h(
            'div',
            { key: node.task.id, style: { display: 'flex', flexDirection: 'column' } },
            h(TaskRow, {
              task: node.task,
              t,
              kind: depth > 0 ? 'child' : 'parent',
              active: openTask === node.task.id,
              onOpen: () => setOpenTask(node.task.id),
              selected: allPicked,
              mixed: pickedCount > 0 && !allPicked,
              onSelect: (on) => selection.setMany(scopeIds, on),
              collapsed: folded,
              childCount: kids.length,
              onToggle:
                kids.length === 0
                  ? null
                  : () =>
                      setCollapsed((previous) => {
                        const next = new Set(previous)
                        if (next.has(node.task.id)) next.delete(node.task.id)
                        else next.add(node.task.id)
                        return next
                      }),
              summary: childSummary(kids),
              dimmed: !matchedIds.has(node.task.id),
            }),
            kids.length > 0 && !folded
              ? h(
                  'div',
                  {
                    className: 'zt-kids',
                    style: {
                      position: 'relative',
                      marginLeft: 20,
                      paddingLeft: 14,
                      marginTop: 8,
                      borderLeft: `2px solid ${C.line}`,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    },
                  },
                  h('span', {
                    style: {
                      position: 'absolute',
                      left: -2,
                      top: 0,
                      width: 2,
                      height: 16,
                      background: C.brand,
                      borderRadius: 2,
                    },
                  }),
                  renderNodes(kids, depth + 1),
                )
              : null,
          )
        })

      const filtered = status || pri || owner || keyword

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 } },
        h(
          FilterBar,
          null,
          h(Label, null, t('tasks.execution')),
          h(Select, {
            value: execution,
            width: 220,
            onChange: (value) => {
              setExecution(value)
              setOpenTask(null)
            },
            options: executions.map((item) => ({ value: String(item.id), label: item.name })),
          }),
          h(Select, {
            value: status,
            width: 106,
            onChange: setStatus,
            options: distinctOptions(raw, t, (task) => task.statusText).map((option) =>
              option.value === '' ? { value: '', label: `${t('bugs.status')} ${t('filter.all')}` } : option,
            ),
          }),
          h(Select, {
            value: pri,
            width: 100,
            onChange: setPri,
            options: [
              { value: '', label: `${t('field.pri')} ${t('filter.any')}` },
              ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: t(`pri.${value}`) })),
            ],
          }),
          h(Select, {
            value: owner,
            width: 120,
            onChange: setOwner,
            options: ownerOptions(raw, t, (task) => task.assignedToName).map((option) =>
              option.value === '' ? { value: '', label: `${t('field.assignee')} ${t('filter.all')}` } : option,
            ),
          }),
          h(SearchInput, { value: keyword, onChange: setKeyword, placeholder: t('filter.keyword') }),
          h(Select, {
            value: sort,
            width: 104,
            onChange: setSort,
            options: [
              { value: 'id', label: t('sort.id') },
              { value: 'pri', label: t('sort.pri') },
              { value: 'deadline', label: t('sort.deadline') },
              { value: 'progress', label: t('sort.progress') },
            ],
          }),
          filtered
            ? h(
                Button,
                {
                  onClick: () => {
                    setStatus('')
                    setPri('')
                    setOwner('')
                    setKeyword('')
                  },
                },
                t('filter.clear'),
              )
            : null,
          h(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: 'auto', whiteSpace: 'nowrap' } },
            h(
              'span',
              { style: { fontSize: 11.5, color: C.dim } },
              state.kind === 'ready' ? fill(t('bugs.total'), { n: tasks.length }) : '',
            ),
            parentIds.length > 0
              ? h(
                  Button,
                  {
                    onClick: () =>
                      setCollapsed((previous) => (previous.size > 0 ? new Set() : new Set(parentIds))),
                  },
                  collapsed.size > 0 ? t('tasks.expandAll') : t('tasks.collapseAll'),
                )
              : null,
            h(Button, { onClick: () => selection.replace(selectableIds) }, t('batch.selectAll')),
            h(Button, { onClick: () => void load() }, t('panel.refresh')),
          ),
        ),
        h(SelectionBar, {
          count: selection.count,
          list: selection.list,
          shownIds: selectableIds,
          t,
          busy: false,
          onAction: (action) => setBatch(action),
          onSelectAll: (ids) => selection.replace(ids),
          onClear: () => selection.clear(),
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 12, minHeight: 0, flex: 1 } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0, overflow: 'auto', paddingRight: 2 } },
            state.kind !== 'ready'
              ? h(State, { kind: state.kind, message: state.message, onRetry: () => void load(), t })
              : tasks.length === 0
                ? h(State, { kind: 'empty', t })
                : renderNodes(tree, 0),
          ),
          openTask === null
            ? null
            : detail?.kind === 'ready'
              ? h(TaskDetail, {
                  task: detail.task,
                  t,
                  onClose: () => setOpenTask(null),
                  onDone: () => setOpenTask(null),
                  onOpenTask: (id) => setOpenTask(id),
                })
              : h(DetailPlaceholder, { kind: detail?.kind, message: detail?.message, onClose: () => setOpenTask(null), t }),
        ),
        batch === null
          ? null
          : h(BatchModal, {
              kind: 'task',
              action: batch,
              ids: selection.list,
              t,
              onClose: () => setBatch(null),
              onDone: () => {
                setBatch(null)
                selection.clear()
              },
            }),
      )
    }
/** 需求页签。 */
    function StoriesTab({ products, t, jump, onJumped }) {
      const [product, setProduct] = useState(() => VIEW.storyProduct || 'all')
      // 口径已收敛为「我参与的需求」（后端按台账+字段决定，含已关闭）。
      // scope 现在只是**展示**范围：未关闭（默认，回答"我还要管什么"）/ 全部（看生命周期）。
      // 它不再作为 browseType 发给禅道——范围与归属都在业务层统一决定。
      const [scope, setScope] = useState(() => VIEW.storyScope || 'open')
      const [status, setStatus] = useState(VIEW.storyStatus || '')
      const [stage, setStage] = useState(VIEW.storyStage || '')
      const [pri, setPri] = useState(VIEW.storyPri || '')
      const [owner, setOwner] = useState(VIEW.storyOwner || '')
      const [keyword, setKeyword] = useState(VIEW.storyKeyword || '')
      const [sort, setSort] = useState(VIEW.storySort || 'id')
      const [state, setState] = useState({ kind: 'loading' })
      const [openStory, setOpenStory] = useState(null)
      const [detail, setDetail] = useState(null)
      const selection = useSelection()
      const [batch, setBatch] = useState(null)

      useEffect(() => {
        commitView({
          storyProduct: product,
          storyScope: scope,
          storyStatus: status,
          storyStage: stage,
          storyPri: pri,
          storyOwner: owner,
          storyKeyword: keyword,
          storySort: sort,
        })
      }, [product, scope, status, stage, pri, owner, keyword, sort])

      const latest = useLatest()
      const load = useCallback(async (options = {}) => {
        const isCurrent = latest()
        setState({ kind: 'loading' })
        try {
          // refresh=1：用户点刷新时强制重扫，不命中后端 60s 缓存。
          const body = await api(options.force === true ? '/stories?refresh=1' : '/stories')
          if (!isCurrent()) return
          setState({ kind: 'ready', stories: body.stories ?? [], scope: body.scope ?? null })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [latest])

      useEffect(() => {
        void load()
        // 写操作成功后广播刷新，页签跟着重新拉一次数据。
        return REFRESH.on(() => void load({ force: true }))
      }, [load])

      useEffect(() => {
        if (!jump || jump.kind !== 'story') return
        setOpenStory(jump.id)
        onJumped()
      }, [jump])

      useEffect(() => {
        if (openStory === null) {
          setDetail(null)
          return
        }
        let alive = true
        setDetail({ kind: 'loading' })
        api(`/story?id=${openStory}`)
          .then((body) => {
            if (alive) setDetail({ kind: 'ready', story: body.story })
          })
          .catch((error) => {
            if (alive) setDetail({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [openStory])

      const raw = state.kind === 'ready' ? state.stories : []

      /** 需求列表：产品 / 范围(待我处理/全部) / 状态 / 阶段 / 优先级 / 处理人 / 关键词 全部前端过滤。 */
      const stories = useMemo(() => {
        const filtered = raw.filter((story) => {
          // 后端为"我参与的需求"整体返回，产品筛选在前端做（避免每种组合重扫禅道）。
          if (product !== '' && product !== 'all' && String(story.product) !== String(product)) return false
          // scope=open：只看**还需要我处理**的（未关闭 且 处理人是我 / 待我评审）。
          // 我转派给别人、我已评审完、我已关闭的都不算"要我做"——它们的球已经不在我手上。
          // 这些仍留在 scope=all（含已关闭）里，保证"参与过就能追溯"。
          if (scope === 'open' && story.needsAction !== true) return false
          if (status && story.statusText !== status) return false
          if (stage && story.stageText !== stage) return false
          if (pri && String(story.pri) !== pri) return false
          if (!hitOwner(story.assignedToName, owner)) return false
          return hitKeyword(keyword, story.id, story.title, story.assignedToName, story.productName)
        })
        const SORT = {
          id: (left, right) => right.id - left.id,
          pri: (left, right) => (left.pri ?? 9) - (right.pri ?? 9) || right.id - left.id,
          estimate: (left, right) => (right.estimate ?? 0) - (left.estimate ?? 0) || right.id - left.id,
          // 期望交付时间：近的在前，没填的排最后。
          deadline: (left, right) => dueRank(left.deadline) - dueRank(right.deadline) || right.id - left.id,
        }
        return filtered.sort(SORT[sort] ?? SORT.id)
      }, [raw, product, scope, status, stage, pri, owner, keyword, sort])

      const filtered = status || stage || pri || owner || keyword
      const scopeInfo = state.kind === 'ready' ? state.scope : null

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 } },
        h(
          FilterBar,
          null,
          h(Label, null, t('stories.product')),
          // 同缺陷页签：产品下拉改成可输入筛选。
          h(ComboInput, {
            value: product,
            width: 160,
            compact: true,
            t,
            placeholder: t('combo.filterPlaceholder'),
            onChange: (value) => {
              if (value === '') return
              setProduct(value)
              setOpenStory(null)
            },
            options: productOptions(products, t),
          }),
          h(Label, null, t('stories.scope')),
          h(Select, {
            value: scope,
            width: 130,
            onChange: (value) => {
              setScope(value)
              // 切换范围时清掉按状态的前端过滤，避免"未关闭"里再筛出空结果。
              setStatus('')
              setOpenStory(null)
            },
            // 只有两个真实范围：未关闭（默认，回答"我还要管什么"）与全部（看生命周期）。
            // 归属维度由后端统一决定，不再让用户在这里选"我创建的/待我评审"——
            // 那些维度现在**全部并集**进同一个列表，用「参与方式」列展示。
            options: [
              { value: 'open', label: t('stories.scope.open') },
              { value: 'all', label: t('stories.scope.all') },
            ],
          }),
          h(Select, {
            value: status,
            width: 106,
            onChange: setStatus,
            options: distinctOptions(raw, t, (story) => story.statusText).map((option) =>
              option.value === '' ? { value: '', label: `${t('bugs.status')} ${t('filter.all')}` } : option,
            ),
          }),
          h(Select, {
            value: stage,
            width: 106,
            onChange: setStage,
            options: distinctOptions(raw.filter((story) => story.stageText), t, (story) => story.stageText).map((option) =>
              option.value === '' ? { value: '', label: `${t('field.stage')} ${t('filter.all')}` } : option,
            ),
          }),
          h(Select, {
            value: pri,
            width: 100,
            onChange: setPri,
            options: [
              { value: '', label: `${t('field.pri')} ${t('filter.any')}` },
              ...[1, 2, 3, 4].map((value) => ({ value: String(value), label: t(`pri.${value}`) })),
            ],
          }),
          h(Select, {
            value: owner,
            width: 120,
            onChange: setOwner,
            options: ownerOptions(raw, t, (story) => story.assignedToName).map((option) =>
              option.value === '' ? { value: '', label: `${t('field.assignee')} ${t('filter.all')}` } : option,
            ),
          }),
          h(SearchInput, { value: keyword, onChange: setKeyword, placeholder: t('filter.keyword') }),
          h(Select, {
            value: sort,
            width: 104,
            onChange: setSort,
            options: [
              { value: 'id', label: t('sort.id') },
              { value: 'pri', label: t('sort.pri') },
              { value: 'estimate', label: t('sort.estimate') },
              { value: 'deadline', label: t('sort.deadline') },
            ],
          }),
          filtered
            ? h(
                Button,
                {
                  onClick: () => {
                    setStatus('')
                    setStage('')
                    setPri('')
                    setOwner('')
                    setKeyword('')
                  },
                },
                t('filter.clear'),
              )
            : null,
          h(
            'span',
            { style: { display: 'inline-flex', alignItems: 'center', gap: 8, marginLeft: 'auto', whiteSpace: 'nowrap' } },
            // 口径提示：明确告诉用户这里是"我参与的需求"，而不是全公司需求池。
            h('span', { style: { fontSize: 11, color: C.dim, whiteSpace: 'nowrap' } }, t('stories.scope.hint')),
            h(
              'span',
              { style: { fontSize: 11.5, color: C.dim } },
              state.kind === 'ready' ? fill(t('bugs.total'), { n: stories.length }) : '',
            ),
            h(Button, { onClick: () => selection.replace(stories.map((item) => item.id)) }, t('batch.selectAll')),
            h(Button, { onClick: () => void load({ force: true }) }, t('panel.refresh')),
          ),
        ),
        // 数据不全时必须明说：后端有请求失败会置 degraded，不能装作结果是完整的。
        scopeInfo?.degraded === true
          ? h(
              'div',
              {
                style: {
                  fontSize: 11,
                  color: C.warn,
                  background: `color-mix(in srgb, ${C.warn} 10%, transparent)`,
                  border: `1px solid color-mix(in srgb, ${C.warn} 30%, transparent)`,
                  borderRadius: 8,
                  padding: '6px 10px',
                },
              },
              `${t('stories.scope.degraded')}${Array.isArray(scopeInfo.warnings) && scopeInfo.warnings.length > 0 ? `：${scopeInfo.warnings[0]}` : ''}`,
            )
          : null,
        // 增强通道不可用（典型是网页 Cookie 过期）：**不是**数据不全，
        // 所以用中性色弱提示，而不是上面的警告色——避免把"小事"染成"数据可能丢了"，
        // 那会让真正的 degraded 警告失去分量。
        scopeInfo?.degraded !== true && Array.isArray(scopeInfo?.notices) && scopeInfo.notices.length > 0
          ? h(
              'div',
              {
                style: {
                  fontSize: 11,
                  color: C.dim,
                  background: C.layer2,
                  border: `1px solid ${C.line}`,
                  borderRadius: 8,
                  padding: '5px 10px',
                },
              },
              scopeInfo.notices[0],
            )
          : null,
        h(SelectionBar, {
          count: selection.count,
          list: selection.list,
          shownIds: stories.map((item) => item.id),
          t,
          busy: false,
          onAction: (action) => setBatch(action),
          onSelectAll: (ids) => selection.replace(ids),
          onClear: () => selection.clear(),
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 12, minHeight: 0, flex: 1 } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0, overflow: 'auto', paddingRight: 2 } },
            state.kind !== 'ready'
              ? h(State, { kind: state.kind, message: state.message, onRetry: () => void load(), t })
              : stories.length === 0
                ? h(State, {
                    kind: 'empty',
                    // 三种含义要分清：拿不到账号 / 确实没有我参与的 / 我参与过但都不需我处理
                    // （最后一种最常见：需求都转派出去了，此时给一个切到「全部」的出口）。
                    message:
                      scopeInfo?.unavailable === true
                        ? t('stories.scope.unavailable')
                        : scope === 'open' && raw.length > 0
                          ? t('stories.empty.nothingToDo')
                          : t('panel.empty'),
                    // 「待我处理」为空但有参与记录时，给出一条出路，避免看起来像坏了。
                    action:
                      scopeInfo?.unavailable !== true && scope === 'open' && raw.length > 0
                        ? h(Button, { onClick: () => setScope('all') }, t('stories.empty.seeAll'))
                        : null,
                    t,
                  })
                : stories.map((story) =>
                    h(StoryRow, {
                      key: story.id,
                      story,
                      t,
                      active: openStory === story.id,
                      onOpen: () => setOpenStory(story.id),
                      selected: selection.has(story.id),
                      onSelect: (on) => selection.toggle(story.id, on),
                    }),
                  ),
          ),
          openStory === null
            ? null
            : detail?.kind === 'ready'
              ? h(StoryDetail, { story: detail.story, t, onClose: () => setOpenStory(null), onDone: () => setOpenStory(null) })
              : h(DetailPlaceholder, { kind: detail?.kind, message: detail?.message, onClose: () => setOpenStory(null), t }),
        ),
        batch === null
          ? null
          : h(BatchModal, {
              kind: 'story',
              action: batch,
              ids: selection.list,
              t,
              onClose: () => setBatch(null),
              onDone: () => {
                setBatch(null)
                selection.clear()
              },
            }),
      )
    }
    /** 面板主体：顶部标题 + 四个页签。 */
    function ZentaoPanel({ t, floating }) {
      const [bootstrap, setBootstrap] = useState({ kind: 'loading' })
      const [tab, setTab] = useState('overview')
      // 登录设置抽屉：账号没配、或接口返回 401 时自动打开。
      const [settingsOpen, setSettingsOpen] = useState(false)
      // 风险阈值设置弹窗。
      const [riskSettingsOpen, setRiskSettingsOpen] = useState(false)
      // 全局搜索点中的条目：切到对应页签后由页签自己打开详情。
      const [jump, setJump] = useState(null)
      /**
       * 账号版本号：换账号时 +1，用作各 Tab 的 `key` 强制重挂载。
       *
       * 为什么必须重挂载：Tab 的筛选初值是 `useState(() => VIEW.x)`，**只在挂载那一刻读**。
       * 换账号后 `hydrateViewPrefs` 会把新账号的偏好写进 `VIEW`，但已挂载的 Tab 不会重读，
       * 于是界面显示的还是上一个账号的筛选。加 `key` 让 React 卸载重建即可。
       */
      const [viewEpoch, setViewEpoch] = useState(0)
      // 宽度交给外层布局（width:100% + alignSelf:stretch）。不要用 JS 量视口：
      // Electron 高 DPI 下 clientWidth / innerWidth / devicePixelRatio 三者不自洽，量出来必然偏。
      const latest = useLatest()
      const load = useCallback(async () => {
        const isCurrent = latest()
        setBootstrap({ kind: 'loading' })
        try {
          const body = await api('/bootstrap')
          if (!isCurrent()) return
          // ⚠️ 顺序关键：必须在 `setBootstrap({kind:'ready'})` **之前**把落盘偏好合并进 VIEW。
          //
          // 各 Tab 的筛选 state 是 `useState(() => VIEW.x)`——只在**挂载那一刻**读一次。
          // bootstrap 从 loading→ready 才首次渲染出 Tab，所以只要 hydration 在
          // setBootstrap 之前完成，Tab 首挂载就能读到已恢复的偏好，**无需强制重挂载**。
          // 反过来（先 setBootstrap 再 hydrate）会让第一次挂载读到默认值、
          // 之后 hydrate 又改了 VIEW 但 Tab 不再重读——表现为"偏好没生效"。
          // 返回值表示「这次是否发生了账号切换」，是则推 viewEpoch 让已挂载的 Tab 重读。
          const switched = hydrateViewPrefs(body?.user?.account)
          if (switched) setViewEpoch((n) => n + 1)
          setBootstrap({ kind: 'ready', ...body })
        } catch (error) {
          if (!isCurrent()) return
          // 401 = 没登录或凭据失效：不再自动弹设置抽屉（否则挡住工作台、
          // 连线下任务都没法维护）。改为在总览/线下页顶部显示提示条，用户自行点开设置。
          setBootstrap({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [latest])

      useEffect(() => {
        void load()
        // 写操作成功后广播刷新，页签跟着重新拉一次数据。
        return REFRESH.on(() => void load())
      }, [load])

      // 面板卸载时复位跨页签筛选记忆：VIEW 是模块级单例，不清的话
      // 换账号/重开面板会看到上一次的筛选残留（甚至上一个账号的选择）。
      useEffect(() => () => resetView(), [])

      // 产品和迭代都按 ID 倒序（最新的排最前）；Host 侧已排过，这里再兜一次底。
      const byIdDesc = (list) => [...list].sort((left, right) => Number(right.id) - Number(left.id))
      const products = useMemo(
        () => (bootstrap.kind === 'ready' ? byIdDesc(bootstrap.products) : []),
        [bootstrap],
      )
      const executions = useMemo(
        () => (bootstrap.kind === 'ready' ? byIdDesc(bootstrap.executions) : []),
        [bootstrap],
      )
      const users = useMemo(
        () => (bootstrap.kind === 'ready' ? bootstrap.users ?? [] : []),
        [bootstrap],
      )
      // 项目列表：新建缺陷时填「所属项目」。
      // 取不到时是空数组，下拉里就只有空选项——所以 UI 侧要能容忍（见 CreateButton）。
      const projects = useMemo(
        () => (bootstrap.kind === 'ready' ? bootstrap.projects ?? [] : []),
        [bootstrap],
      )
      // 下拉选项数据（新建 / 指派用）经 Context 下发。
      // 曾经是三个模块级可变变量、在**渲染体内**赋值——那是渲染期副作用，
      // 且不触发重渲染（详见 WorkbenchDataContext 的注释）。这里改为正常的 useMemo + Provider。
      const sharedData = useMemo(
        () => ({ users, products, executions, projects }),
        [users, products, executions, projects],
      )

      const tabs = [
        { id: 'overview', label: t('tab.overview') },
        { id: 'offline', label: t('tab.offline') },
        { id: 'mine', label: t('tab.mine') },
        { id: 'bugs', label: t('tab.bugs') },
        { id: 'tasks', label: t('tab.tasks') },
        { id: 'stories', label: t('tab.stories') },
      ]

      return h(
        WorkbenchDataContext.Provider,
        { value: sharedData },
        h(
        'div',
        {
          'data-dsh-personal-workbench': '',
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            height: '100%',
            flex: '1 1 auto',
            alignSelf: 'stretch',
            minHeight: 0,
            width: '100%',
            maxWidth: '100%',
            minWidth: 0,
            overflow: 'hidden',
            position: 'relative',
            // 浮层里窗口本来就不大，留白收窄一些；主区域保持原有宽松留白。
            padding: floating ? '12px 14px' : '18px 20px',
            boxSizing: 'border-box',
            color: C.text,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 12, rowGap: 10, flexWrap: 'wrap', flex: 'none' } },
          h(
            'span',
            {
              style: {
                width: 34,
                height: 34,
                flex: 'none',
                borderRadius: 10,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: C.brand,
                background: `color-mix(in srgb, ${C.brand} 12%, transparent)`,
                border: `1px solid color-mix(in srgb, ${C.brand} 26%, transparent)`,
              },
            },
            h(
              'svg',
              { viewBox: '0 0 16 16', width: 18, height: 18, fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' },
              h('rect', { x: 1.75, y: 2.25, width: 12.5, height: 11.5, rx: 2 }),
              h('path', { d: 'M1.75 6h12.5' }),
              h('path', { d: 'M6 6v7.75' }),
            ),
          ),
          h(
            'span',
            { style: { display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: '1 1 160px' } },
            h('span', { style: { fontSize: 15.5, fontWeight: 680, letterSpacing: '-0.01em', whiteSpace: 'nowrap' } }, t('panel.title')),
            bootstrap.kind === 'ready'
              ? h(
                  'span',
                  { style: { fontSize: 11.5, color: C.dim, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } },
                  fill(t('panel.summary'), {
                    user: bootstrap.user.realname || bootstrap.user.account,
                    p: products.length,
                    e: executions.length,
                  }),
                )
              : null,
          ),
          tab === 'bugs'
            ? h(CreateButton, { kind: 'bug', t, onDone: () => REFRESH.emit() })
            : tab === 'tasks'
              ? h(CreateButton, { kind: 'task', t, onDone: () => REFRESH.emit() })
              : tab === 'stories'
                ? h(CreateButton, { kind: 'story', t, onDone: () => REFRESH.emit() })
                : null,
          // 模式切换：主区域 ↔ 浮层。放在这儿是为了**可发现**——
          // 右键侧栏图标虽然快，但没人猜得到（见 ModeToggle 的说明）。
          h(ModeToggle, { t, floating: floating === true }),
          h(SearchBox, {
            t,
            onPick: (hit) => {
              setJump(hit)
              setTab(hit.kind === 'bug' ? 'bugs' : hit.kind === 'task' ? 'tasks' : 'stories')
            },
          }),
          h(Button, { onClick: () => setSettingsOpen(true) }, t('settings.open')),
          h(Button, { onClick: () => void load() }, t('panel.refresh')),
        ),
        h(
          'div',
          {
            style: {
              display: 'inline-flex',
              gap: 2,
              padding: 3,
              borderRadius: 10,
              border: `1px solid ${C.line}`,
              background: C.layer2,
              alignSelf: 'flex-start',
              flex: 'none',
            },
          },
          tabs.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: 'zt-tab',
                'data-on': tab === item.id ? '1' : undefined,
                onClick: () => setTab(item.id),
              },
              item.label,
            ),
          ),
        ),
        bootstrap.kind === 'loading'
          ? h(State, { kind: 'loading', t })
          // `key` 带 viewEpoch：换账号时强制重挂载，让各 Tab 重新读 `VIEW`（见 viewEpoch 说明）。
          : tab === 'overview'
            ? h(OverviewTab, {
                key: `overview-${viewEpoch}`,
                t,
                bootstrap,
                onOpenRiskSettings: () => setRiskSettingsOpen(true),
              })
            : tab === 'offline'
              ? h(OfflineTab, { key: `offline-${viewEpoch}`, t, bootstrap })
              : bootstrap.kind === 'error'
                ? h(State, { kind: 'error', message: bootstrap.message, onRetry: () => void load(), t })
                : tab === 'bugs'
                  ? h(BugsTab, { key: `bugs-${viewEpoch}`, bootstrap, products, t, jump, onJumped: () => setJump(null) })
                  : tab === 'mine'
                    ? h(MineTab, { key: `mine-${viewEpoch}`, t, jump, onJumped: () => setJump(null) })
                    : tab === 'tasks'
                      ? h(TasksTab, { key: `tasks-${viewEpoch}`, executions, t, jump, onJumped: () => setJump(null) })
                      : h(StoriesTab, { key: `stories-${viewEpoch}`, products, t, jump, onJumped: () => setJump(null) }),
        settingsOpen
          ? h(SettingsDrawer, {
              t,
              onClose: () => setSettingsOpen(false),
              onSaved: () => {
                setSettingsOpen(false)
                void load()
                // 换账号/退出后，**已挂载**的页签不会因为 bootstrap 变化而重新拉数据
                // （各自的 useEffect 只依赖自己的筛选条件），必须显式广播一次刷新，
                // 否则线下任务/总览还显示上一个账号的内容。
                REFRESH.emit()
              },
            })
          : null,
        riskSettingsOpen
          ? h(RiskSettingsModal, {
              t,
              onClose: () => setRiskSettingsOpen(false),
              onSaved: () => {
                setRiskSettingsOpen(false)
                REFRESH.emit()
              },
            })
          : null,
        ),
      )
    }

    /** 风险等级颜色（彩色）。 */
    function riskColor(level) {
      if (level === 'high') return PALETTE.red
      if (level === 'medium') return PALETTE.amber
      if (level === 'low') return PALETTE.sky
      return C.dim
    }

    /**
     * 取风险规则的 **i18n 字典键名**（`risk.rule.<key>` 里的 `<key>`）。
     *
     * 为什么需要这一层：引擎的 `reason.code` 是 snake_case（`due_soon`、
     * `progress_lag`、`pace_lag`、`long_running`），而字典键是 camelCase。
     * 直接拼 `risk.rule.${code}` 会查不到键，宿主 locale 在缺键时**显示键名本身**，
     * 于是界面上出现 `risk.rule.due_soon` 这种字面量。
     *
     * 优先用 Host 下发的 `labelKey`（它由 `lib/risk.mjs` 的 `ruleKey()` 算出，
     * 规则集是封闭的、在那里集中维护）。回落到 `code` 是为了兼容
     * 旧缓存里没有 `labelKey` 的数据，以及 Host 未升级时的混跑状态。
     */
    function ruleLabelKey(reason) {
      const key = String(reason?.labelKey ?? '').trim()
      return key !== '' ? key : String(reason?.code ?? '')
    }

    /** 风险徽章：高红 / 中橙 / 低灰，title 浮层列原因。 */
    function RiskBadge({ level, reasons, t }) {
      if (!level || level === 'none') return null
      const color = riskColor(level)
      const text = level === 'high' ? t('risk.high') : level === 'medium' ? t('risk.medium') : t('risk.low')
      const hint = (reasons ?? []).map((reason) => `${t(`risk.rule.${ruleLabelKey(reason)}`)}：${reason.text}`).join('\n')
      return h(Badge, { color }, h('span', { title: hint || undefined, style: { cursor: 'help' } }, `[${text}]`))
    }

    /** KPI 卡片：大数字 + 标签 + 左侧色条（网页看板风格）。 */
    function KpiCard({ label, value, color, active, onClick, hint }) {
      return h(
        'div',
        {
          role: onClick ? 'button' : undefined,
          tabIndex: onClick ? 0 : undefined,
          onClick,
          onKeyDown:
            onClick === undefined
              ? undefined
              : (event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    onClick()
                  }
                },
          title: hint,
          className: 'zt-kpi',
          style: {
            position: 'relative',
            flex: '1 1 108px',
            minWidth: 100,
            padding: '10px 12px 9px 16px',
            borderRadius: 12,
            border: `1px solid ${active ? `color-mix(in srgb, ${color} 55%, transparent)` : `color-mix(in srgb, ${color} 22%, ${C.line})`}`,
            background: active
              ? `linear-gradient(135deg, color-mix(in srgb, ${color} 22%, transparent), transparent 74%), ${C.layer1}`
              : `linear-gradient(135deg, color-mix(in srgb, ${color} 13%, transparent), transparent 74%), ${C.layer1}`,
            boxShadow: '0 1px 3px rgba(15,23,42,.05)',
            cursor: onClick ? 'pointer' : 'default',
            display: 'flex',
            flexDirection: 'column',
            gap: 1,
            overflow: 'hidden',
            boxSizing: 'border-box',
          },
        },
        h('span', { style: { position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, background: color, opacity: 0.85 } }),
        h('span', { style: { fontSize: 21, fontWeight: 700, lineHeight: 1.15, color, fontVariantNumeric: 'tabular-nums' } }, String(value ?? 0)),
        h('span', { style: { fontSize: 11, color: C.sub, whiteSpace: 'nowrap' } }, label),
      )
    }

    /** 风险 KPI 行：大数字卡片 + 只看高风险 + 风险设置。 */
    function RiskStrip({ summary, onlyHigh, onToggleOnlyHigh, onOpenSettings, t }) {
      const counts = summary ?? {}
      const cells = [
        { key: 'high', label: t('risk.high'), value: counts.high, color: PALETTE.red, active: onlyHigh, onClick: onToggleOnlyHigh, hint: t('risk.onlyHigh') },
        { key: 'overdue', label: t('risk.overdue'), value: counts.overdue, color: PALETTE.orange },
        { key: 'dueSoon', label: t('risk.dueSoon'), value: counts.dueSoon, color: PALETTE.amber },
        { key: 'aging', label: t('risk.aging'), value: counts.aging, color: PALETTE.cyan },
        { key: 'stalled', label: t('risk.stalled'), value: counts.stalled, color: PALETTE.violet },
        { key: 'blocked', label: t('risk.blocked'), value: counts.blocked, color: PALETTE.rose },
      ]
      return h(
        'div',
        { style: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'stretch', flex: 'none' } },
        cells.map((cell) => h(KpiCard, { key: cell.key, ...cell })),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6, justifyContent: 'flex-end', minWidth: 104 } },
          h(Button, { onClick: onToggleOnlyHigh }, t('risk.onlyHigh')),
          h(Button, { onClick: onOpenSettings }, t('risk.settings')),
        ),
      )
    }

    /** 风险阈值设置弹窗。 */
    function RiskSettingsModal({ t, onClose, onSaved }) {
      const [state, setState] = useState({ kind: 'loading' })
      const [values, setValues] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      useEffect(() => {
        let alive = true
        api('/risk-config')
          .then((body) => {
            if (!alive) return
            setValues(body.config)
            setState({ kind: 'ready' })
          })
          .catch((failure) => {
            if (alive) setState({ kind: 'error', message: failure instanceof Error ? failure.message : String(failure) })
          })
        return () => {
          alive = false
        }
      }, [])

      const save = async () => {
        if (busy || !values) return
        setBusy(true)
        setError('')
        try {
          await api('/risk-config', { method: 'POST', body: values })
          onSaved()
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(false)
        }
      }

      const restore = async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const body = await api('/risk-config', { method: 'POST', body: { reset: true } })
          setValues(body.config)
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        } finally {
          setBusy(false)
        }
      }

      const setNum = (key, value, subKey) => {
        if (!values) return
        if (key === 'weights') {
          setValues({ ...values, weights: { ...values.weights, [subKey]: Number(value) } })
        } else if (key === 'thresholds') {
          setValues({ ...values, thresholds: { ...values.thresholds, [subKey]: Number(value) } })
        } else {
          setValues({ ...values, [key]: Number(value) })
        }
      }

      if (state.kind !== 'ready') {
        return h(Modal, { title: t('risk.settings'), onClose }, h(State, { kind: state.kind, message: state.message, t }))
      }

      const numRow = (label, key, value, min, max, subKey) =>
        h(
          'label',
          { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('span', { style: { fontSize: 11.5, color: C.dim } }, label),
          h('input', {
            type: 'number',
            min,
            max,
            value: value ?? '',
            onChange: (event) => setNum(key, event.target.value, subKey),
            style: {
              font: 'inherit',
              fontSize: 12,
              padding: '5px 8px',
              borderRadius: 8,
              border: `1px solid ${C.line}`,
              background: C.layer1,
              color: C.text,
              width: 90,
            },
          }),
        )

      return h(
        Modal,
        {
          title: t('risk.settings'),
          onClose,
          footer: h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            error ? h('span', { style: { fontSize: 11.5, color: C.danger, flex: 1 } }, error) : h('span', { style: { flex: 1 } }),
            h(Button, { onClick: () => void restore(), disabled: busy }, t('risk.restoreDefaults')),
            h(Button, { onClick: onClose, disabled: busy }, t('offline.cancel')),
            h(Button, { primary: true, onClick: () => void save(), disabled: busy }, t('risk.save')),
          ),
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.text } }, t('risk.params')),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 } },
            numRow(t('risk.dueSoonDays'), 'dueSoonDays', values.dueSoonDays, 0, 30),
            numRow(t('risk.stalledDays'), 'stalledDays', values.stalledDays, 0, 30),
            numRow(t('risk.dailyHours'), 'dailyHours', values.dailyHours, 1, 12),
            numRow(t('risk.progressLagRatio'), 'progressLagRatio', values.progressLagRatio, 0, 1),
            numRow(t('risk.paceMinDays'), 'paceMinDays', values.paceMinDays, 0, 30),
            numRow(t('risk.longRunningDays'), 'longRunningDays', values.longRunningDays, 1, 365),
            numRow(t('risk.agingDays'), 'agingDays', values.agingDays, 1, 365),
            numRow(t('risk.agingMax'), 'agingMax', values.agingMax, 1, 100),
            numRow(t('risk.overdueStepDays'), 'overdueStepDays', values.overdueStepDays, 1, 90),
            numRow(t('risk.overdueStepScore'), 'overdueStepScore', values.overdueStepScore, 0, 50),
          ),
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.text, marginTop: 4 } }, t('risk.weights')),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 } },
            numRow(t('risk.rule.overdue'), 'weights', values.weights.overdue, 0, 100, 'overdue'),
            numRow(t('risk.rule.blocked'), 'weights', values.weights.blocked, 0, 100, 'blocked'),
            numRow(t('risk.rule.progressLag'), 'weights', values.weights.progressLag, 0, 100, 'progressLag'),
            numRow(t('risk.rule.dueSoon'), 'weights', values.weights.dueSoon, 0, 100, 'dueSoon'),
            numRow(t('risk.rule.stalled'), 'weights', values.weights.stalled, 0, 100, 'stalled'),
            numRow(t('risk.rule.paceLag'), 'weights', values.weights.paceLag, 0, 100, 'paceLag'),
            numRow(t('risk.rule.longRunning'), 'weights', values.weights.longRunning, 0, 100, 'longRunning'),
            numRow(t('risk.rule.aging'), 'weights', values.weights.aging, 0, 100, 'aging'),
          ),
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.text, marginTop: 4 } }, t('risk.thresholds')),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 } },
            numRow(t('risk.threshold.high'), 'thresholds', values.thresholds.high, 1, 100),
            numRow(t('risk.threshold.medium'), 'thresholds', values.thresholds.medium, 1, 100),
          ),
        ),
      )
    }

    /** 线下任务表单（新建 / 编辑共用）。 */
    function OfflineTaskForm({ t, task, defaultOwner, onClose, onSaved }) {
      const isEdit = Boolean(task)
      const [values, setValues] = useState(() => ({
        title: task?.title ?? '',
        description: task?.description ?? '',
        status: task?.status ?? 'todo',
        progress: task?.progress ?? 0,
        priority: task?.priority ?? 'P2',
        owner: task?.owner ?? defaultOwner ?? '',
        due: task?.due ?? '',
        startedAt: task?.startedAt ?? '',
        estimateHours: task?.estimateHours ?? '',
        consumedHours: task?.consumedHours ?? '',
        tags: (task?.tags ?? []).join(', '),
        links: task?.links ?? [],
      }))
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [newLink, setNewLink] = useState({ kind: 'story', id: '' })

      const patch = (key, value) => setValues({ ...values, [key]: value })

      const addLink = () => {
        const id = Number(newLink.id)
        if (!Number.isInteger(id) || id <= 0) return
        if (values.links.some((link) => link.kind === newLink.kind && link.id === id)) return
        patch('links', [...values.links, { source: 'zentao', kind: newLink.kind, id }])
        setNewLink({ kind: 'story', id: '' })
      }

      const save = async () => {
        if (busy) return
        setError('')
        const fields = {
          title: values.title,
          description: values.description,
          status: values.status,
          progress: Number(values.progress),
          priority: values.priority,
          owner: values.owner,
          due: values.due || '',
          startedAt: values.startedAt || '',
          estimateHours: values.estimateHours === '' ? null : Number(values.estimateHours),
          consumedHours: values.consumedHours === '' ? null : Number(values.consumedHours),
          tags: values.tags.split(/[,，]/).map((tag) => tag.trim()).filter(Boolean),
          links: values.links,
        }
        setBusy(true)
        try {
          if (isEdit) {
            await api('/offline-task/update', { method: 'POST', body: { id: task.id, patch: fields } })
          } else {
            await api('/offline-task/create', { method: 'POST', body: fields })
          }
          onSaved()
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
          setBusy(false)
        }
      }

      const row = (label, control) =>
        h(
          'label',
          { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
          h('span', { style: { fontSize: 11.5, color: C.dim } }, label),
          control,
        )
      const inputStyle = {
        font: 'inherit',
        fontSize: 12,
        padding: '5px 8px',
        borderRadius: 8,
        border: `1px solid ${C.line}`,
        background: C.layer1,
        color: C.text,
        width: '100%',
        boxSizing: 'border-box',
      }

      return h(
        Modal,
        {
          title: isEdit ? t('offline.edit') : t('offline.new'),
          onClose,
          footer: h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            error ? h('span', { style: { fontSize: 11.5, color: C.danger, flex: 1, overflowWrap: 'anywhere' } }, error) : h('span', { style: { flex: 1 } }),
            h(Button, { onClick: onClose, disabled: busy }, t('offline.cancel')),
            h(Button, { primary: true, onClick: () => void save(), disabled: busy }, t('offline.save')),
          ),
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          row(t('offline.title'), h('input', { style: inputStyle, value: values.title, onChange: (e) => patch('title', e.target.value), placeholder: '…' })),
          row(t('offline.description'), h('textarea', { style: { ...inputStyle, minHeight: 60, resize: 'vertical', font: 'inherit' }, value: values.description, onChange: (e) => patch('description', e.target.value) })),
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 } },
            row(
              t('offline.status'),
              h(Select, {
                value: values.status,
                onChange: (value) => patch('status', value),
                options: ['todo', 'doing', 'blocked', 'done'].map((status) => ({ value: status, label: t(`offline.status.${status}`) })),
              }),
            ),
            row(
              t('offline.priority'),
              h(Select, {
                value: values.priority,
                onChange: (value) => patch('priority', value),
                options: ['P0', 'P1', 'P2', 'P3'].map((priority) => ({ value: priority, label: t(`offline.priority.${priority}`) })),
              }),
            ),
            row(t('offline.owner'), h('input', { style: inputStyle, value: values.owner, onChange: (e) => patch('owner', e.target.value) })),
            row(t('offline.due'), h('input', { type: 'date', style: inputStyle, value: values.due, onChange: (e) => patch('due', e.target.value) })),
            row(t('offline.startedAt'), h('input', { type: 'date', style: inputStyle, value: values.startedAt, onChange: (e) => patch('startedAt', e.target.value) })),
            row(t('offline.estimateHours'), h('input', { type: 'number', min: 0, max: 999, style: inputStyle, value: values.estimateHours, onChange: (e) => patch('estimateHours', e.target.value) })),
            row(t('offline.consumedHours'), h('input', { type: 'number', min: 0, max: 999, style: inputStyle, value: values.consumedHours, onChange: (e) => patch('consumedHours', e.target.value) })),
          ),
          row(t('offline.progress'), h('input', { type: 'range', min: 0, max: 100, step: 5, value: values.progress, onChange: (e) => patch('progress', e.target.value), style: { width: '100%' } })),
          h('span', { style: { fontSize: 11.5, color: C.dim, marginTop: -6 } }, `${values.progress}%`),
          row(t('offline.tags'), h('input', { style: inputStyle, value: values.tags, onChange: (e) => patch('tags', e.target.value), placeholder: '回归, 订单' })),
          h('div', { style: { fontSize: 12.5, fontWeight: 600, color: C.text, marginTop: 2 } }, t('offline.links')),
          ...(values.links ?? []).map((link, index) =>
            h(
              'div',
              { key: `${link.kind}-${link.id}`, style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 } },
              h(Badge, null, `${t('offline.linkKind')} ${link.kind} #${link.id}`),
              h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.sub } }, link.title || ''),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => patch('links', values.links.filter((_, index2) => index2 !== index)),
                  style: { border: 'none', background: 'transparent', color: C.danger, cursor: 'pointer', fontSize: 13 },
                },
                '✕',
              ),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center' } },
            h(Select, {
              value: newLink.kind,
              onChange: (value) => setNewLink({ ...newLink, kind: value }),
              options: ['story', 'bug', 'task'].map((kind) => ({ value: kind, label: `${t('offline.linkKind')} ${kind}` })),
              width: 110,
            }),
            h('input', {
              type: 'number',
              min: 1,
              style: { ...inputStyle, width: 90, flex: 'none' },
              value: newLink.id,
              onChange: (e) => setNewLink({ ...newLink, id: e.target.value }),
              placeholder: t('offline.linkId'),
            }),
            h(Button, { onClick: addLink }, t('offline.linkAdd')),
          ),
        ),
      )
    }

    /** 线下任务详情抽屉。 */
    function OfflineTaskDetail({ task, risk, t, onClose, onEdit, onDelete }) {
      const riskObj = risk ?? { level: 'none', score: 0, reasons: [] }
      return h(
        DetailShell,
        { title: t('offline.detail'), subtitle: task?.id, onClose },
        h('div', { style: { fontSize: 14, fontWeight: 650, lineHeight: 1.5, color: C.text } }, task?.title ?? ''),
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
          h(Field, { label: t('offline.status') }, task ? t(`offline.status.${task.status}`) : '—'),
          h(Field, { label: t('offline.priority') }, task ? t(`offline.priority.${task.priority}`) : '—'),
          h(Field, { label: t('offline.progress') }, task ? `${task.progress}%` : '—'),
          h(Field, { label: t('offline.owner') }, task?.owner || '—'),
          h(Field, { label: t('offline.due') }, task?.due || '—'),
          h(Field, { label: t('offline.startedAt') }, task?.startedAt || '—'),
          h(Field, { label: t('offline.estimateHours') }, task?.estimateHours ?? '—'),
          h(Field, { label: t('offline.consumedHours') }, task?.consumedHours ?? '—'),
          h(Field, { label: t('offline.updatedAt') }, String(task?.updatedAt ?? '').slice(0, 16) || '—'),
        ),
        task?.description ? h(TextBlock, { label: t('offline.description'), text: task.description }) : null,
        riskObj.reasons && riskObj.reasons.length > 0
          ? h(
              Section,
              { title: `${t('offline.riskReasons')} [${t(`risk.${riskObj.level}`)}]` },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 } },
                riskObj.reasons.map((reason, index) =>
                  h(
                    'div',
                    { key: index, style: { padding: '6px 8px', borderRadius: 8, border: `1px solid ${C.line}`, background: C.layer1 } },
                    h('span', { style: { fontWeight: 600, color: riskColor(reason.level) } }, `${t(`risk.rule.${ruleLabelKey(reason)}`)}：`),
                    h('span', { style: { color: C.text } }, reason.text),
                    reason.suggestion ? h('div', { style: { color: C.dim, marginTop: 2 } }, `→ ${reason.suggestion}`) : null,
                  ),
                ),
              ),
            )
          : null,
        Array.isArray(task?.links) && task.links.length > 0
          ? h(
              Section,
              { title: t('offline.links') },
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 } },
                task.links.map((link) =>
                  h(
                    'div',
                    { key: `${link.kind}-${link.id}`, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 8, border: `1px solid ${C.line}` } },
                    h(Badge, null, `${link.kind} #${link.id}`),
                    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: C.sub } }, link.title || ''),
                  ),
                ),
              ),
            )
          : null,
        h(
          Section,
          { title: t('offline.history') },
          Array.isArray(task?.history) && task.history.length > 0
            ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 } },
                task.history.map((item) =>
                  h(
                    'div',
                    { key: `${item.at}-${item.action}-${item.note}`, style: { display: 'flex', alignItems: 'baseline', gap: 8 } },
                    h('span', { style: { color: C.dim, whiteSpace: 'nowrap', fontSize: 11 } }, String(item.at ?? '').slice(0, 16)),
                    h('span', { style: { color: C.sub, flex: 'none' } }, item.note || item.action),
                    item.toValue ? h('span', { style: { color: C.text } }, `→ ${item.toValue}`) : null,
                  ),
                ),
              )
            : h('span', { style: { color: C.dim, fontSize: 12 } }, t('offline.history.empty')),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 8, marginTop: 8 } },
          h(Button, { onClick: () => onEdit(task) }, t('offline.edit')),
          h(Button, { onClick: () => onDelete(task) }, t('offline.delete')),
        ),
      )
    }

    /**
     * 看板列里的紧凑卡片。
     *
     * 从 `OverviewTab` 的内联闭包提取出来：它原先捕获了宿组件的整套局部变量，
     * 使那个 700+ 行的组件更难阅读，也无法脱离该组件复用。
     * 全部输入都经 props 传入，因此它现在是纯组件（同样的 props → 同样的输出）。
     */
    function BoardCard({ item, meta, t, onOpen, live }) {
      const riskLevel = item.risk?.level
      const accentColor =
        riskLevel === 'high' ? PALETTE.red : riskLevel === 'medium' ? PALETTE.amber : riskLevel === 'low' ? PALETTE.sky : meta.color
      return h(
        'div',
        {
          role: 'button',
          tabIndex: 0,
          onClick: onOpen,
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onOpen()
            }
          },
          className: 'zt-row',
          style: {
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            gap: 7,
            flex: 'none',
            padding: '9px 10px 9px 12px',
            borderRadius: 9,
            border: `1px solid color-mix(in srgb, ${accentColor} 26%, ${C.line})`,
            background: C.layer1,
            textAlign: 'left',
            cursor: 'pointer',
            boxShadow: '0 1px 2px rgba(15,23,42,.05)',
          },
        },
        // 左侧风险色条：一眼看出风险等级。
        h('span', {
          style: {
            position: 'absolute',
            left: 0,
            top: 9,
            bottom: 9,
            width: 3,
            background: accentColor,
            borderTopLeftRadius: 3,
            borderBottomLeftRadius: 3,
          },
        }),
        // 第一行：编号（+ 需求阶段）
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
          item.source === 'offline'
            ? h('span', { style: { color: C.dim, fontSize: 10.5, flex: 'none', whiteSpace: 'nowrap' } }, item.id)
            : h(IdTag, { id: item.id }),
          item.kind === 'story' && item.stageText ? h(Badge, { color: PALETTE.indigo }, item.stageText) : null,
        ),
        // 标题：窄列里换行显示完整标题。
        h(
          'span',
          { style: { fontSize: 12.6, fontWeight: 580, color: C.text, lineHeight: 1.45, wordBreak: 'break-word' } },
          item.title || t('panel.empty'),
        ),
        // 状态 + 风险 + 进度
        h(
          'span',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' } },
          h(StatusPill, { text: item.statusText, color: statusColor(item.status) }),
          // 会话状态徽标（紧凑态）。无关联时为 null，不占位。
          h(LiveBadge, { live: live, t, compact: true }),
          h(RiskBadge, { level: riskLevel, reasons: item.risk?.reasons, t }),
          item.progress !== null && item.progress !== undefined ? h(ProgressBar, { value: item.progress }) : null,
        ),
        // 处理人 + 截止：底部一行，左右分开。
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
          h(Assignee, { name: item.owner, fallback: t('field.unassigned') }),
          h('span', { style: { flex: 1 } }),
          item.due ? h(DueBadge, { value: item.due, t, done: isDoneStatus(item.status) }) : null,
        ),
      )
    }

    /** 线下任务列表行。 */
    function OfflineTaskRow({ item, t, onOpen }) {
      const risk = item.risk ?? { level: 'none', score: 0, reasons: [] }
      const finished = item.status === 'done'
      return h(
        Row,
        { active: false, overdue: false, onClick: () => onOpen(item), kind: 'card' },
        h(
          'span',
          { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, width: '100%' } },
          h(Badge, { color: C.brand }, '线下'),
          h('span', { style: { flex: 1, minWidth: 0, display: 'flex' } }, h(Title, { color: finished ? C.dim : C.text }, item.title)),
        ),
        h(
          'span',
          { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
          h(Assignee, { name: item.owner, fallback: t('field.unassigned') }),
          h(StatusPill, { text: t(`offline.status.${item.status}`), color: statusColor(item.status) }),
          h(Badge, null, t(`offline.priority.${item.priority}`)),
          h(ProgressBar, { value: item.progress }),
          item.due ? h(DueBadge, { value: item.due, t, done: isDoneStatus(item.status) }) : null,
          h(RiskBadge, { level: risk.level, reasons: risk.reasons, t }),
        ),
        h(Meta, {
          items: [
            item.tags && item.tags.length ? item.tags.join(' · ') : '',
            item.links && item.links.length ? `${item.links.length} 个关联` : '',
            String(item.updatedAt ?? '').slice(0, 10),
          ],
        }),
      )
    }

    /** 线下 Tab：任务列表 + 新建 / 编辑 / 详情。 */
    function OfflineTab({ t, bootstrap }) {
      const [state, setState] = useState({ kind: 'loading' })
      const [statusFilter, setStatusFilter] = useState('all')
      const [keyword, setKeyword] = useState('')
      const [formOpen, setFormOpen] = useState(false)
      const [editing, setEditing] = useState(null)
      const [openTask, setOpenTask] = useState(null)
      const [deleteTarget, setDeleteTarget] = useState(null)
      const [warnings, setWarnings] = useState([])

      const latest = useLatest()
      const load = useCallback(async () => {
        const isCurrent = latest()
        setState({ kind: 'loading' })
        try {
          const query = new URLSearchParams({ status: statusFilter, keyword })
          const body = await api(`/offline-tasks?${query.toString()}`)
          if (!isCurrent()) return
          setState({ kind: 'ready', tasks: body.tasks ?? [], summary: body.summary ?? {} })
          if (body.warnings?.length) setWarnings(body.warnings)
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [statusFilter, keyword, latest])

      useEffect(() => {
        void load()
        return REFRESH.on(() => void load())
      }, [load])

      const taskById = (id) => (state.kind === 'ready' ? state.tasks.find((task) => task.id === id) : null)
      const currentRisk = (id) => {
        if (state.kind !== 'ready') return { level: 'none', score: 0, reasons: [] }
        const task = state.tasks.find((item) => item.id === id)
        return task?.risk ?? { level: 'none', score: 0, reasons: [] }
      }

      const doDelete = async (task) => {
        try {
          await api('/offline-task/delete', { method: 'POST', body: { id: task.id } })
          setDeleteTarget(null)
          setOpenTask(null)
          void load()
        } catch (error) {
          window.alert(error instanceof Error ? error.message : String(error))
        }
      }

      const currentOwner = bootstrap?.user?.realname || bootstrap?.user?.account || ''
      const raw = state.kind === 'ready' ? state.tasks : []
      const filtered = raw.filter((task) => {
        if (statusFilter !== 'all' && task.status !== statusFilter) return false
        return true
      })

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0 } },
        warnings.length
          ? h('div', { style: { padding: '8px 12px', borderRadius: 8, border: `1px solid ${C.warn}`, color: C.warn, fontSize: 12, background: `color-mix(in srgb, ${C.warn} 8%, transparent)` } }, warnings.join('；'))
          : null,
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
          h(Button, { primary: true, onClick: () => setFormOpen(true) }, t('offline.new')),
          h(Select, {
            value: statusFilter,
            onChange: setStatusFilter,
            options: [
              { value: 'all', label: `${t('offline.status')} ${t('filter.all')}` },
              ...['todo', 'doing', 'blocked', 'done'].map((status) => ({ value: status, label: t(`offline.status.${status}`) })),
            ],
            width: 110,
          }),
          h(SearchInput, { value: keyword, onChange: setKeyword, placeholder: t('filter.keyword') }),
          h('span', { style: { flex: 1 } }),
          h('span', { style: { fontSize: 11.5, color: C.dim } }, filtered.length ? `${filtered.length} 条` : ''),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 12, flex: 1, minHeight: 0 } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0, overflow: 'auto', paddingRight: 2 } },
            state.kind !== 'ready'
              ? h(State, { kind: state.kind, message: state.message, onRetry: () => void load(), t })
              : filtered.length === 0
                ? h(State, { kind: 'empty', t })
                : filtered.map((task) => h(OfflineTaskRow, { key: task.id, item: task, t, onOpen: (item) => setOpenTask(item.id) })),
          ),
          openTask === null
            ? null
            : h(OfflineTaskDetail, {
                task: taskById(openTask),
                risk: currentRisk(openTask),
                t,
                onClose: () => setOpenTask(null),
                onEdit: (task) => {
                  setEditing(task)
                  setOpenTask(null)
                },
                onDelete: (task) => setDeleteTarget(task),
              }),
        ),
        formOpen
          ? h(OfflineTaskForm, {
              t,
              defaultOwner: currentOwner,
              onClose: () => setFormOpen(false),
              onSaved: () => {
                setFormOpen(false)
                void load()
              },
            })
          : null,
        editing
          ? h(OfflineTaskForm, {
              t,
              task: editing,
              defaultOwner: currentOwner,
              onClose: () => setEditing(null),
              onSaved: () => {
                setEditing(null)
                void load()
              },
            })
          : null,
        deleteTarget
          ? h(
              Modal,
              {
                title: t('offline.delete'),
                onClose: () => setDeleteTarget(null),
                footer: h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                  h(Button, { onClick: () => setDeleteTarget(null) }, t('offline.cancel')),
                  h(Button, { primary: true, onClick: () => void doDelete(deleteTarget) }, t('offline.delete')),
                ),
              },
              h('div', { style: { fontSize: 12.5, color: C.text, lineHeight: 1.6 } }, fill(t('offline.deleteConfirm'), { title: deleteTarget.title })),
            )
          : null,
      )
    }

    /** 未完成判定（与风险引擎一致）。 */
    function isOpenItem(item) {
      return item.status !== 'done' && item.status !== 'closed' && item.status !== 'cancelled'
    }

    /** 工作项 → 状态桶：待办 / 进行中 / 阻塞 / 已完成。 */
    function statusBucket(item) {
      const status = String(item.status ?? '')
      if (status === 'blocked' || status === 'pause' || status === 'paused') return 'blocked'
      if (status === 'done' || status === 'closed' || status === 'cancelled' || status === 'resolved') return 'done'
      if (status === 'doing' || status === 'active') return 'doing'
      return 'todo'
    }

    /** 到期负载热力图：每格一天，颜色深浅 = 当天到期任务数；点击某天回调 onPickDay。
     *
     * 可**按周前后翻页**：`offset` 以「周」为单位相对"本周一"偏移。
     * 原来只能看固定的未来 4 周，于是"上周哪些排期"和"下个月哪些排期"都无从查看——
     * 而热力图的价值恰恰在于横向比较时间分布，不能翻页等于只能看见很小一段排期。
     *
     * 翻页**不改动任何数据**：只移动 4 周窗口，格子里的条目仍来自同一份 `items`。
     */
    function HeatmapChart({ items, t, selectedDay, onPickDay }) {
      const todayStr = today()
      /**
       * 翻页上限 ±2 年。
       *
       * 不设上限的话，按住按钮就能翻到几十年后，格子全空、用户还得手动翻回来。
       * 上限只限制**按钮**，不影响"选中某天"的筛选能力。
       */
      const MAX_WEEKS = 104
      const [offset, setOffset] = useState(0)
      const shift = (delta) => setOffset((cur) => clampWeekOffset(cur, delta, MAX_WEEKS))
      const open = items.filter((item) => isOpenItem(item) && item.due)
      // 窗口计算走 heatmapWindow（纯函数，测试直接执行同一份实现）。
      const isos = heatmapWindow(todayStr, offset)
      const days = isos.map((iso) => ({ iso, hits: open.filter((item) => item.due === iso) }))
      const maxCount = Math.max(1, ...days.map((day) => day.hits.length))
      /**
       * 按周切分，并给每周算一个月份标签。
       *
       * 4 周网格经常跨月（今天 11-26 → 网格 11-23 ~ 12-20）。原来格子里只画"日"，
       * 于是 12 月的 1~20 号看起来像 11 月的，用户会以为日期错了。
       * 这里只在**月份变化的当周**打标签，避免每周都重复"11月"。
       */
      const weeks = Array.from({ length: 4 }, (_, week) => {
        const row = days.slice(week * 7, week * 7 + 7)
        const month = row[0]?.iso.slice(5, 7) ?? ''
        const prevMonth = week === 0 ? '' : (days[(week - 1) * 7]?.iso.slice(5, 7) ?? '')
        return { days: row, label: month !== prevMonth ? `${Number(month)}月` : '' }
      })
      /**
       * 逾期提示必须**跟着窗口走**。
       *
       * 原来固定写"逾期 N 项未显示"（因为窗口永远是未来 4 周，逾期必然在窗口外）。
       * 现在能往前翻页，逾期条目**可能就在当前窗口里**——
       * 那时再报"未显示"就是错的。所以只统计"不在当前窗口里"的逾期条目。
       */
      const windowIsos = new Set(days.map((day) => day.iso))
      const hiddenOverdueCount = open.filter((item) => item.due < todayStr && !windowIsos.has(item.due)).length
      /**
       * 当前窗口的范围标签（M/D – M/D）。
       *
       * 翻页后如果只写"4 周"，用户无从判断现在看的是哪一段——
       * 而热力图的用途正是横向比较时间分布，位置感是刚需。
       */
      const shortDate = (iso) => `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))}`
      const rangeLabel = `${shortDate(days[0].iso)} – ${shortDate(days[27].iso)}`
      const atLimit = offset <= -MAX_WEEKS || offset >= MAX_WEEKS
      const cellColor = (count) => {
        if (count === 0) return `color-mix(in srgb, ${PALETTE.sky} 8%, ${C.layer2})`
        const ratio = count / maxCount
        const color = ratio >= 0.75 ? PALETTE.red : ratio >= 0.5 ? PALETTE.orange : ratio >= 0.25 ? PALETTE.amber : PALETTE.sky
        const strength = 50 + Math.round(ratio * 38)
        return `color-mix(in srgb, ${color} ${strength}%, ${C.layer1})`
      }
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        /**
         * 标题行 = 标题 + 翻页控件。
         *
         * ⚠️ **刻意放在这一行，不另起一行。**
         * 浮层高度下限 920 是拿"固定区实测 679px"校准出来的，
         * 而固定区里图示区占 379px。**另加一行会让固定区变高**，
         * 920 就不再够用（历史上正因为把固定区估小，连续踩坑三次）。
         *
         * 把翻页控件并进原有标题行，已按同款结构做**对照测量**（headless Edge，
         * 复刻卡片 CSS 数值、逐条对齐源码）：
         *
         *   | | 行高 | 卡片总高 |
         *   |---|---|---|
         *   | 改前（标题独立一行） | 18.00px | 289.00px |
         *   | 改后（导航并入该行） | 20.50px | **287.50px** |
         *
         *   **Δ = −1.50px（略变矮，而非变高）**。
         * 原因：原来「标题 + gap 12」比现在「导航行 + gap 8」更高一点。
         * 所以固定区不会变大，920 这个已校准的下限**无需调整**。
         *
         * ⚠️ 测量范围要说清楚：量的是**该卡片的盒模型**（复刻同款 CSS 数值），
         * 不是整块面板的真实 DOM（本环境没有 react-dom，无法挂载组件树）。
         * 对"这一行有没有变高"这个问题它是充分的；若日后要重测**整块固定区**，
         * 仍应按 DESIGN-NOTES 的方法量完整面板。
         */
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: C.dim, minWidth: 0 } },
          /**
           * 标题可**收缩省略**，但绝不换行。
           *
           * 这张卡片 minWidth 只有 320，而「标题 + 三个按钮 + 范围 + 距本周 N 周」
           * 在翻页状态下约需 356px——窄的时候必然放不下。
           * 两条都不能选：`flexWrap` 换行会**加高固定区**（920 那个已校准的下限就悬了）；
           * 放任溢出会把卡片撑宽 / 触发横向滚动。
           * 所以让标题做唯一可收缩项 + ellipsis：高度恒为一行，宽度永不溢出。
           */
          h(
            'span',
            {
              style: {
                fontSize: 12,
                fontWeight: 600,
                color: C.text,
                marginRight: 2,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            t('chart.heatmap'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'zt-navbtn',
              onClick: () => shift(-4),
              // 到上限就禁用，避免"按了没反应"却不知道为什么。
              disabled: offset <= -MAX_WEEKS,
              title: t('chart.prevWeeks'),
              'aria-label': t('chart.prevWeeks'),
              style: navBtnStyle(offset <= -MAX_WEEKS),
            },
            '◀',
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'zt-navbtn',
              // 已在窗口原点时禁用：按钮点下去毫无变化，不如明确置灰。
              onClick: () => setOffset(0),
              disabled: offset === 0,
              title: t('chart.thisWeek'),
              style: { ...navBtnStyle(offset === 0), padding: '1px 7px' },
            },
            t('chart.thisWeek'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'zt-navbtn',
              onClick: () => shift(4),
              disabled: offset >= MAX_WEEKS,
              title: t('chart.nextWeeks'),
              'aria-label': t('chart.nextWeeks'),
              style: navBtnStyle(offset >= MAX_WEEKS),
            },
            '▶',
          ),
          h(
            'span',
            { style: { marginLeft: 'auto', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', fontSize: 11, flexShrink: 0 } },
            rangeLabel,
          ),
          // 翻到别处时明确标出"离本周多远"，到上限则提示翻不动了。
          offset !== 0
            ? h(
                'span',
                { style: { color: atLimit ? C.warn : C.dim, whiteSpace: 'nowrap', fontSize: 10.5, flexShrink: 0 } },
                atLimit ? t('chart.rangeLimit') : fill(t('chart.weeksAway'), { n: Math.abs(offset) }),
              )
            : null,
        ),
        // 星期标题行（周一~周日）；左侧留出月份标签的宽度。
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: '26px repeat(7, 1fr)', width: '100%', gap: 8, fontSize: 11.5, color: C.dim, textAlign: 'center' } },
          h('span', null, ''),
          ['一', '二', '三', '四', '五', '六', '日'].map((label) => h('span', { key: label }, label)),
        ),
        // 4 周 × 7 天；左侧一列显示月份（跨月时才标，否则留空）
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 8 } },
          weeks.map((week) =>
            h(
              'div',
              { key: week.days[0].iso, style: { display: 'grid', gridTemplateColumns: '26px repeat(7, 1fr)', gap: 8, alignItems: 'stretch' } },
              h(
                'span',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    paddingRight: 2,
                    fontSize: 10.5,
                    fontWeight: 600,
                    color: C.dim,
                    whiteSpace: 'nowrap',
                  },
                },
                week.label,
              ),
              week.days.map((day) =>
                h(
                  'div',
                  {
                    key: day.iso,
                    role: 'button',
                    className: 'zt-heat',
                    'data-today': day.iso === todayStr ? '1' : undefined,
                    'data-sel': selectedDay === day.iso ? '1' : undefined,
                    title: `${day.iso}：${day.hits.length} 个到期${day.hits.length ? '\n' + day.hits.map((x) => x.title).join('\n') : ''}\n${t('chart.filterDay')}`,
                    /*
                     * `title` 只对鼠标悬停有效——键盘 Tab 到、或触屏点按都不会显示它，
                     * 读屏软件也不保证念 title。所以再给一个 `aria-label`：
                     * 用同样的信息但压成一行（读屏不需要换行分隔的多行文本）。
                     * 纯语义属性，不影响这个已校准的盒模型。
                     */
                    'aria-label': `${day.iso}：${day.hits.length} ${t('chart.dueCount')}${selectedDay === day.iso ? `，${t('chart.selected')}` : ''}`,                    onClick: () => onPickDay(selectedDay === day.iso ? '' : day.iso),
                    style: {
                      position: 'relative',
                      width: '100%',
                      height: 40,
                      borderRadius: 8,
                      background: cellColor(day.hits.length),
                      boxSizing: 'border-box',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 13,
                      fontWeight: 600,
                      color: day.hits.length >= 2 ? '#fff' : C.sub,
                      fontVariantNumeric: 'tabular-nums',
                    },
                  },
                  // 日期始终显示（避免"有任务时显示数量"看起来像日期错误）。
                  h('span', null, String(Number(day.iso.slice(8, 10)))),
                  // 有条目时右上角显示数量角标。
                  day.hits.length > 0
                    ? h(
                        'span',
                        {
                          style: {
                            position: 'absolute',
                            top: 3,
                            right: 4,
                            fontSize: 8.5,
                            fontWeight: 700,
                            lineHeight: 1,
                            padding: '1px 3px',
                            borderRadius: 4,
                            background: 'rgba(0,0,0,0.30)',
                            color: '#fff',
                          },
                        },
                        String(day.hits.length),
                      )
                    : null,
                ),
              ),
            ),
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 4, fontSize: 10.5, color: C.dim } },
          h('span', null, t('chart.less')),
          [0, 1, 2, 3].map((n) => h('span', { key: n, style: { width: 10, height: 10, borderRadius: 2, background: cellColor(n), display: 'inline-block' } })),
          h('span', null, t('chart.more')),
          hiddenOverdueCount > 0
            ? h('span', { style: { marginLeft: 'auto', color: C.danger, whiteSpace: 'nowrap', fontSize: 10 } }, fill(t('chart.overdueHidden'), { n: hiddenOverdueCount }))
            : null,        ),
      )
    }

    /**
     * 热力图翻页按钮的样式。
     *
     * 单独抽出来是因为三个按钮要**完全一致**（含禁用态），
     * 复制三份迟早漂移成"其中一个禁用时颜色不一样"。
     * 禁用态用 `disabled` 属性 + 透明度双重表达：只有颜色变化时，
     * 色觉障碍用户可能分辨不出"能不能点"。
     *
     * ⚠️ **刻意放在 HeatmapChart 之后**：`grouped-view.test.mjs` 会切
     * `statusBucket` 到「到期负载热力图」注释之间的源码去执行（用桩环境）。
     * 这个函数引用 `C`，放进去会让那段切片带上一个桩里没有的标识符——
     * 当时就是因此让 8 个分组测试集体报"未找到结束标记"。
     * 凡是引用 `C`/`PALETTE` 的辅助函数，都别放进那个切片区间。
     */
    function navBtnStyle(disabled) {
      return {
        font: 'inherit',
        fontSize: 11,
        lineHeight: 1.5,
        padding: '1px 6px',
        borderRadius: 6,
        border: `1px solid ${C.line}`,
        background: C.layer2,
        color: C.sub,
        cursor: disabled ? 'default' : 'pointer',
        opacity: disabled ? 0.4 : 1,
        // 不参与收缩：窄卡片里被压扁的是按钮文字（"本周"变"本"），会看不懂。
        // 让标题去做那个唯一可收缩项。
        flexShrink: 0,
      }
    }

    /**
     * 热力图翻页：把偏移夹在 ±maxWeeks 之间。
     *
     * 抽成纯函数是为了能被测试**直接执行**（而不是让测试再抄一份逻辑 ——
     * 抄一份就只是测了抄写，真实现改了测试照样绿）。
     */
    function clampWeekOffset(current, delta, maxWeeks) {
      const cur = Number(current) || 0
      const next = cur + (Number(delta) || 0)
      return Math.min(maxWeeks, Math.max(-maxWeeks, next))
    }

    /**
     * 算出热力图要显示的 N×7 天窗口（返回连续 ISO 日期数组）。
     *
     * 锚点是**本周一**：`offsetWeeks=0` 时窗口是本周一到周日，
     * 往前/往后各按整周平移，因此"回到本周"永远是同一段日期，
     * 不会因为今天是周几而漂移。
     *
     * @param {string} todayIso - 今天（YYYY-MM-DD）。
     * @param {number} offsetWeeks - 相对本周的周偏移。
     * @param {number} [weeks] - 显示几周，默认 4。
     * @returns {string[]} 长度 weeks*7 的 ISO 日期数组。
     */
    function heatmapWindow(todayIso, offsetWeeks, weeks = 4) {
      const base = dayMs(todayIso)
      if (!base) return []
      const dow = new Date(base).getDay()
      const mondayOffset = (dow + 6) % 7
      const thisMonday = base - mondayOffset * 86400000
      const start = thisMonday + (Number(offsetWeeks) || 0) * 7 * 86400000
      return Array.from({ length: weeks * 7 }, (_, index) => {
        const date = new Date(start + index * 86400000)
        const pad = (n) => String(n).padStart(2, '0')
        return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
      })
    }

    /** 状态分布：一条横向堆叠条 + 百分比图例。 */
    function StatusBar({ items, t }) {
      const buckets = [
        { key: 'todo', color: PALETTE.cyan },
        { key: 'doing', color: PALETTE.violet },
        { key: 'blocked', color: PALETTE.rose },
        { key: 'done', color: PALETTE.green },
      ]
      const counts = { todo: 0, doing: 0, blocked: 0, done: 0 }
      for (const item of items) counts[statusBucket(item)] += 1
      const total = Math.max(1, items.length)
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(
          'div',
          { style: { display: 'flex', height: 14, borderRadius: 7, overflow: 'hidden', background: C.layer2, boxShadow: `inset 0 0 0 1px ${C.line}` } },
          buckets.map((bucket) =>
            counts[bucket.key] > 0
              ? h('div', {
                  key: bucket.key,
                  className: 'zt-seg',
                  title: `${t(`offline.status.${bucket.key}`)} ${counts[bucket.key]}（${Math.round((counts[bucket.key] / total) * 100)}%）`,
                  style: { width: `${(counts[bucket.key] / total) * 100}%`, background: bucket.color },
                })
              : null,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', flexWrap: 'wrap', gap: '6px 16px' } },
          buckets.map((bucket) =>
            h(
              'span',
              { key: bucket.key, style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: C.sub } },
              h('span', { style: { width: 8, height: 8, borderRadius: 2, background: bucket.color, display: 'inline-block' } }),
              h('span', null, t(`offline.status.${bucket.key}`)),
              h('span', { style: { color: C.text, fontWeight: 600, fontVariantNumeric: 'tabular-nums' } }, String(counts[bucket.key])),
              items.length > 0 ? h('span', { style: { color: C.dim } }, `${Math.round((counts[bucket.key] / total) * 100)}%`) : null,
            ),
          ),
          items.length === 0 ? h('span', { style: { color: C.dim } }, '—') : null,
        ),
      )
    }

    /** 总览 Tab：风险条 + 图示区 + 合并列表。 */
    function OverviewTab({ t, bootstrap, onOpenRiskSettings }) {
      const [state, setState] = useState({ kind: 'loading' })
      const [sourceFilter, setSourceFilter] = useState('all')
      const [statusFilter, setStatusFilter] = useState('')
      const [keyword, setKeyword] = useState('')
      const [onlyHigh, setOnlyHigh] = useState(false)
      // 已完成/已关闭默认不显示（总览是"还要干什么"的清单），需要时手动打开。
      const [includeDone, setIncludeDone] = useState(false)
      const [openOffline, setOpenOffline] = useState(null)
      /** 禅道条目（需求/缺陷/任务）的详情：{ kind, id } 或 null。 */
      const [openZentao, setOpenZentao] = useState(null)
      const [zentaoDetail, setZentaoDetail] = useState(null)
      const [editing, setEditing] = useState(null)
      const [deleteTarget, setDeleteTarget] = useState(null)
      const [showCharts, setShowCharts] = useState(true)
      const [selectedDay, setSelectedDay] = useState('')
      const [page, setPage] = useState(1)
      /** 分区模式：每个类型各自的页码 { [kind]: page }。 */
      const [sectionPages, setSectionPages] = useState({})
      /**
       * 视图模式（三选一）：`board` 分列看板 / `list` 平铺列表 / `grouped` 按状态分组折叠。
       *
       * 原先是一个布尔 `groupByKind`（看板 ↔ 平铺）。加第三种视图时**不能**再叠布尔——
       * 两个布尔有 4 种组合，其中 1 种非法（既看板又分组），迟早会出现"两个都亮/都不亮"
       * 的诡异状态。改成单一枚举后，非法组合在类型上就不存在。
       *
       * 初值从落盘偏好读（`PREF_KEYS.grouped` 在批次 1 就预留了，一直没用上）。
       */
      const [viewMode, setViewMode] = useState(() => {
        const saved = readPref(PREF_KEYS.grouped, null)
        return saved === 'board' || saved === 'list' || saved === 'grouped' ? saved : 'board'
      })
      /**
       * 分组视图里被**折叠**的状态组（存的是桶键）。
       *
       * 存"折叠了哪些"而不是"展开了哪些"：桶只有四个且都是已知键，
       * 用展开集的话，将来新增一个桶会因为不在集合里而默认折叠——用户会以为丢数据。
       * 折叠集则天然"新桶默认展开"。
       */
      const [collapsedGroups, setCollapsedGroups] = useState({})
      /** 列表每页条数（平铺模式，默认 10）。 */
      const PAGE_SIZE = 10
      /** 每列初始显示的条数；列内向下滚动可继续加载更多。 */
      const COLUMN_PAGE_SIZE = 10
      /**
       * 看板列宽：列之间等分可用宽度（flex 伸展），只保留一个最小宽度。
       * 列数多到低于最小宽度时，整个看板才横向滚动。
       */
      const COLUMN_MIN_WIDTH = 280

      const latest = useLatest()
      /**
       * 会话关联表（`session_links`）：工作项 key → 该工作项的 DSH 会话 id。
       *
       * 这份数据**不随工作项一起拉**：工作项每次筛选/刷新都重取，而关联很少变。
       * 单独取一次、单独刷新，筛选时不重复打接口。
       */
      const [sessionLinks, setSessionLinks] = useState([])
      const loadSessionLinks = useCallback(async () => {
        try {
          const body = await api('/session-links')
          setSessionLinks(Array.isArray(body?.links) ? body.links : [])
        } catch {
          // 取不到关联就当作"没有关联"：面板照常工作，只是不显示会话徽标。
          setSessionLinks([])
        }
      }, [])

      // 实时状态由宿主快照订阅驱动（**不轮询**）。没有关联时恒为空表。
      const liveStates = useLiveSessionStates(sessionLinks)

      const load = useCallback(async (options = {}) => {
        const isCurrent = latest()
        if (options.force === true) setState((previous) => ({ ...previous, refreshing: true }))
        else if (options.silent !== true) setState({ kind: 'loading' })
        try {
          const query = new URLSearchParams({
            source: sourceFilter,
            risk: onlyHigh ? 'high' : '',
            status: statusFilter,
            keyword,
            includeDone: includeDone ? '1' : '',
            limit: '500',
            refresh: options.force === true ? '1' : '',
          })
          const body = await api(`/workitems?${query.toString()}`)
          if (!isCurrent()) return
          setState({ kind: 'ready', ...body })
        } catch (error) {
          if (!isCurrent()) return
          setState({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
        }
      }, [sourceFilter, onlyHigh, statusFilter, keyword, includeDone, latest])

      useEffect(() => {
        void load()
        void loadSessionLinks()
        return REFRESH.on(() => {
          void load()
          void loadSessionLinks()
        })
      }, [load, loadSessionLinks])

      // 禅道侧命中旧快照时，Host 已在后台跑权威扫描：过一会儿自动再拉一次，
      // 让"转派出去的条目消失"这类变化自己浮现，而不必用户手动刷新。限次防无限轮询；
      // 数据变新鲜后重置计数，下次再陈旧仍能自动跟进。
      const followed = useRef(0)
      useEffect(() => {
        const freshness = state.kind === 'ready' ? state.freshness : null
        if (!freshness || (!freshness.stale && !freshness.partial)) {
          followed.current = 0
          return
        }
        if (followed.current >= 3) return
        followed.current += 1
        // silent：后台校准的自动跟进不该把已有列表闪成"加载中"。
        const timer = setTimeout(() => void load({ silent: true }), 20000)
        return () => clearTimeout(timer)
      }, [state, load])

      const items = state.kind === 'ready' ? state.items ?? [] : []
      const summary = state.kind === 'ready' ? state.summary ?? {} : {}
      const warnings = state.kind === 'ready' ? state.warnings ?? [] : []
      // 热力图点选某天后，列表只看那天到期的条目。
      const filteredItems = useMemo(
        () => (selectedDay ? items.filter((item) => item.due === selectedDay) : items),
        [items, selectedDay],
      )
      // 类型元信息：分区标题、颜色、徽章共用。section 是分区标题用的全称（需求/缺陷/任务/线下）。
      const KIND_META = {
        story: { label: t('kind.story'), section: t('group.label.story'), color: PALETTE.teal, order: 0 },
        bug: { label: t('kind.bug'), section: t('group.label.bug'), color: PALETTE.red, order: 1 },
        task: { label: t('kind.task'), section: t('group.label.task'), color: PALETTE.blue, order: 2 },
        offline: { label: t('kind.offline'), section: t('group.label.offline'), color: PALETTE.violet, order: 3 },
      }
      const kindMeta = (kind) => KIND_META[kind] ?? { label: String(kind ?? ''), section: String(kind ?? ''), color: C.sub, order: 9 }
      // 类型排序：story → bug → task → offline，未知类型排最后。
      const orderOf = (kind) => kindMeta(kind).order
      /**
       * 看板的分区数据。
       *
       * 这段曾经直接写在 render 体内、且**每个类型都重扫一遍全表**
       *（`orderedItems.filter(kind === ...)` 在 sectionKinds 循环里，k=4 时就是 4×n）。
       * 因为没有 useMemo，openOffline / deleteTarget / showCharts 这些**与本计算无关**的
       * state 变化都会让它整体重跑一遍。
       * 现在：一次 groupBy 建索引（O(n)），再按类型切片；整体 memo 化。
       */
      const board = useMemo(() => {
        // 「等你决策」的工作项提到最前（P1-3 的核心收益：每天先处理卡住的）。
        //
        // 只把 ask 提前，**不动其他状态的相对顺序**：后端给的是全局风险排序，
        // 若把 running/done 也塞进关键字，一条 P0 逾期缺陷会被一条顺手跑着的
        // 低优先任务挤到后面——那是拿真实缺陷换假收益。
        // 因此这里是"稳定"的两段式：先按 liveSortWeight 分组，组内保持原序。
        // Array.prototype.sort 在 ES2019 起保证稳定，所以组内顺序就是风险序。
        const ordered = [...filteredItems].sort((left, right) => {
          const weight = liveSortWeight(liveStates[left.key]) - liveSortWeight(liveStates[right.key])
          if (weight !== 0) return weight
          return orderOf(left.kind) - orderOf(right.kind)
        })
        const groupCounts = {}
        const byKind = new Map()
        for (const item of ordered) {
          groupCounts[item.kind] = (groupCounts[item.kind] ?? 0) + 1
          const bucket = byKind.get(item.kind)
          if (bucket === undefined) byKind.set(item.kind, [item])
          else bucket.push(item)
        }
        const sectionKinds = Object.keys(KIND_META).filter((kind) => (groupCounts[kind] ?? 0) > 0)
        const sections = sectionKinds.map((kind) => {
          const sectionItems = byKind.get(kind) ?? []
          const count = Math.max(1, Math.ceil(sectionItems.length / COLUMN_PAGE_SIZE))
          const safe = Math.min(sectionPages[kind] ?? 1, count)
          return {
            kind,
            meta: kindMeta(kind),
            count: sectionItems.length,
            page: safe,
            pageCount: count,
            items: sectionItems.slice((safe - 1) * COLUMN_PAGE_SIZE, safe * COLUMN_PAGE_SIZE),
          }
        })
        // 平铺模式仍共用一套分页，且保持后端的全局风险排序。
        const pageCount = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))
        const safePage = Math.min(page, pageCount)
        const pageItems = filteredItems.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

        /**
         * 分组视图：按**状态桶**（待办/进行中/阻塞/已完成）折叠。
         *
         * 为什么按状态分而不是按类型分：看板已经按类型分了（需求/缺陷/任务/线下），
         * 分组视图再按类型分就是同一个切法的两种画法，没有新信息。
         * "我现在手头哪些还没动、哪些卡住了"是**跨类型**的问题，必须换一个轴。
         *
         * 顺序固定 todo → doing → blocked → done，与状态分布图一致：
         * 先看没动的，最后看已完成的。
         */
        // 用 statusBucket（状态分布图也用它）作为唯一的状态轴，避免两处各有一套映射而漂移。
        const bucketMeta = {
          todo: { key: 'todo', color: PALETTE.cyan },
          doing: { key: 'doing', color: PALETTE.violet },
          blocked: { key: 'blocked', color: PALETTE.rose },
          done: { key: 'done', color: PALETTE.green },
        }
        const bucketOrder = ['todo', 'doing', 'blocked', 'done']
        const byBucket = new Map()
        for (const item of filteredItems) {
          const bucket = statusBucket(item)
          const list = byBucket.get(bucket)
          if (list === undefined) byBucket.set(bucket, [item])
          else list.push(item)
        }
        const groups = bucketOrder
          .map((key) => ({
            ...bucketMeta[key],
            items: byBucket.get(key) ?? [],
            count: (byBucket.get(key) ?? []).length,
            collapsed: collapsedGroups[key] === true,
          }))
          // 空组不渲染：与看板列一致（"只出现过的类型才出列"），
          // 否则一屏都是"0 条"的空壳，真正有事的组被挤下去。
          .filter((group) => group.count > 0)
        return { ordered, groupCounts, sections, pageCount, safePage, pageItems, groups }
      }, [filteredItems, sectionPages, page, t, collapsedGroups])
      const { sections, pageCount, safePage, pageItems, groups } = board
      const setSectionPage = (kind, value) => setSectionPages((prev) => ({ ...prev, [kind]: value }))
      // 筛选条件变化时回到第一页。
      useEffect(() => {
        setPage(1)
        setSectionPages({})
      }, [sourceFilter, statusFilter, keyword, onlyHigh, selectedDay, viewMode, includeDone])
      /**
       * 视图模式落盘。
       *
       * 用独立的 effect 而不是塞进 `commitView`：`viewMode` 是**组件 state**
       * （不是 `VIEW` 里的筛选键），而且它是全局外观偏好、与账号无关，
       * 所以走 `PREF_KEYS.grouped` 这个全局键，不走按账号隔离的 `viewPrefKey`。
       */
      useEffect(() => {
        writePref(PREF_KEYS.grouped, viewMode)
      }, [viewMode])
      const currentOwner = bootstrap?.user?.realname || bootstrap?.user?.account || ''

      const offlineTaskFor = (id) => {
        if (state.kind !== 'ready') return null
        const item = items.find((item) => item.key === `offline:${id}`)
        return item
          ? {
              id: item.id,
              title: item.title,
              description: item.description ?? '',
              status: item.status,
              progress: item.progress,
              priority: item.priorityCode ?? 'P2',
              owner: item.owner,
              due: item.due,
              startedAt: item.startedAt ?? '',
              estimateHours: item.estimate,
              consumedHours: item.consumed,
              tags: item.tags ?? [],
              links: item.links ?? [],
              updatedAt: item.lastActivityAt,
              risk: item.risk,
            }
          : null
      }

      const doDelete = async (task) => {
        try {
          await api('/offline-task/delete', { method: 'POST', body: { id: task.id } })
          setDeleteTarget(null)
          setOpenOffline(null)
          void load()
        } catch (error) {
          window.alert(error instanceof Error ? error.message : String(error))
        }
      }

      // 点开看板里的禅道条目：按类型拉对应详情（缺陷 / 任务 / 需求）。
      useEffect(() => {
        if (openZentao === null) {
          setZentaoDetail(null)
          return
        }
        let alive = true
        setZentaoDetail({ kind: 'loading' })
        const path =
          openZentao.kind === 'bug'
            ? `/bug?id=${openZentao.id}`
            : openZentao.kind === 'story'
              ? `/story?id=${openZentao.id}`
              : `/task?id=${openZentao.id}`
        api(path)
          .then((body) => {
            if (!alive) return
            const item = openZentao.kind === 'bug' ? body.bug : openZentao.kind === 'story' ? body.story : body.task
            if (!item) {
              setZentaoDetail({ kind: 'error', message: t('panel.error') })
              return
            }
            setZentaoDetail({ kind: 'ready', item })
          })
          .catch((error) => {
            if (alive) setZentaoDetail({ kind: 'error', message: error instanceof Error ? error.message : String(error) })
          })
        return () => {
          alive = false
        }
      }, [openZentao])

      /** 单条工作项卡片（分区模式与平铺模式共用）。 */
      const renderRow = (item) => {
        const meta = kindMeta(item.kind)
        const openItem = () =>
          item.source === 'offline' ? setOpenOffline(item.id) : setOpenZentao({ kind: item.kind, id: item.id })
        return h(
          Row,
          {
            key: item.key,
            onClick: openItem,
            kind: 'card',
            active: openZentao?.kind === item.kind && openZentao?.id === item.id,
            accent: true,
            accentColor:
              item.risk?.level === 'high'
                ? PALETTE.red
                : item.risk?.level === 'medium'
                  ? PALETTE.amber
                  : item.risk?.level === 'low'
                    ? PALETTE.sky
                    : meta.color,
          },
          h(
            'span',
            { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, width: '100%' } },
            h(Badge, { color: meta.color }, meta.label),
            item.source === 'offline'
              ? h('span', { style: { color: C.dim, fontSize: 11, flex: 'none', whiteSpace: 'nowrap' } }, item.id)
              : h(IdTag, { id: item.id }),
            h('span', { style: { flex: 1, minWidth: 0, display: 'flex' } }, h(Title, null, item.title)),
          ),
          h(
            'span',
            { style: { display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' } },
            h(Assignee, { name: item.owner, fallback: t('field.unassigned') }),
            h(StatusPill, { text: item.statusText, color: statusColor(item.status) }),
            item.kind === 'story' && item.stageText ? h(Badge, { color: PALETTE.indigo }, item.stageText) : null,
            item.progress !== null && item.progress !== undefined ? h(ProgressBar, { value: item.progress }) : null,
            item.due ? h(DueBadge, { value: item.due, t, done: isDoneStatus(item.status) }) : null,
            // 会话状态徽标：没有关联会话时 LiveBadge 自己返回 null（不给每条加噪音）。
            h(LiveBadge, { live: liveStates[item.key], t }),
            h(RiskBadge, { level: item.risk?.level, reasons: item.risk?.reasons, t }),
          ),
          h(Meta, {
            items: [
              item.source === 'zentao' && (item.productName || item.executionName) ? item.productName || item.executionName : '',
              item.estimate != null && item.estimate !== 0 ? `${t('field.estimate')} ${item.estimate}${t('unit.hour')}` : '',
            ],
          }),
        )
      }

      /**
       * 看板列里的紧凑卡片：窄列里纵向堆叠 —— 标题 → 状态/风险 → 处理人/截止。
       * 类型已在列头标明，卡内不再重复类型徽章。
       *
       * 已从 `OverviewTab` 内的内联闭包提为独立组件（原先它捕获了所在组件的
       * 一整套局部变量，既让 700+ 行的 `OverviewTab` 更难读，也无法单独复用）。
       */
      const renderColumnCard = (item) =>
        h(BoardCard, {
          key: item.key,
          item,
          meta: kindMeta(item.kind),
          t,
          live: liveStates[item.key],
          onOpen: () => (item.source === 'offline' ? setOpenOffline(item.id) : setOpenZentao({ kind: item.kind, id: item.id })),
        })

      /**
       * 一个状态分组：可折叠的组头 + 组内平铺行。
       *
       * 组内复用 `renderRow`（与平铺视图同一套行），所以分组视图不引入第二种行渲染，
       * 全文/徽标/风险显示天然一致。
       *
       * 折叠用真按钮（`aria-expanded`）而不是给组头挂 onClick：
       * 键盘用户与读屏用户需要知道"这块能展开"，一个纯 div 给不了这个信息。
       */
      const renderGroup = (group) => {
        const label = t(`offline.status.${group.key}`)
        return h(
          'div',
          {
            key: `group-${group.key}`,
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              borderRadius: 12,
              border: `1px solid color-mix(in srgb, ${group.color} 28%, ${C.line})`,
              background: `color-mix(in srgb, ${group.color} 4%, ${C.layer2})`,
              overflow: 'hidden',
            },
          },
          // 组头：色块 + 状态名 + 计数 + 折叠箭头，整条可点。
          h(
            'button',
            {
              type: 'button',
              'aria-expanded': group.collapsed !== true,
              onClick: () => setCollapsedGroups((previous) => ({ ...previous, [group.key]: previous[group.key] !== true })),
              style: {
                font: 'inherit',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                width: '100%',
                padding: '8px 10px',
                border: 'none',
                cursor: 'pointer',
                textAlign: 'left',
                color: C.text,
                background: `color-mix(in srgb, ${group.color} 10%, ${C.layer1})`,
                borderBottom: group.collapsed === true ? 'none' : `1px solid color-mix(in srgb, ${group.color} 22%, ${C.line})`,
              },
            },
            h('span', {
              'aria-hidden': 'true',
              style: { color: C.sub, fontSize: 10, flex: 'none', transform: group.collapsed === true ? 'rotate(-90deg)' : 'none', transition: 'transform .12s ease' },
            }, '▼'),
            h('span', { style: { width: 8, height: 8, borderRadius: 2, background: group.color, flex: 'none' } }),
            h('span', { style: { fontSize: 12.5, fontWeight: 700, whiteSpace: 'nowrap' } }, label),
            h(Badge, { color: group.color }, fill(t('group.count'), { n: group.count })),
            h('span', { style: { flex: 1 } }),
            group.collapsed === true ? h('span', { style: { fontSize: 11.5, color: C.dim, flex: 'none' } }, t('group.collapsed')) : null,
          ),
          // 组体：折叠时**不渲染**（不是 display:none）——否则几十条隐藏行照样参与布局与命中测试。
          group.collapsed === true
            ? null
            : h(
                'div',
                { className: 'zt-scroll', style: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, maxHeight: 520, overflowY: 'auto' } },
                group.items.map((item) => renderRow(item)),
              ),
        )
      }

      /** 一个类型列：竖排该类型的卡片，头部固定，列体独立滚动。 */
      const renderSection = (section) => {
        const meta = section.meta
        return h(
          'div',
          {
            key: `column-${section.kind}`,
            style: {
              display: 'flex',
              flexDirection: 'column',
              // 等分整行宽度：有剩余空间就一起变宽，少于最小宽度才横向滚动。
              flex: '1 1 0',
              minWidth: COLUMN_MIN_WIDTH,
              maxHeight: '100%',
              borderRadius: 12,
              border: `1px solid color-mix(in srgb, ${meta.color} 32%, ${C.line})`,
              background: `color-mix(in srgb, ${meta.color} 5%, ${C.layer2})`,
              overflow: 'hidden',
            },
          },
          // 列头：类型色条 + 名称（含计数），不随列体滚动。
          h(
            'div',
            {
              style: {
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '8px 10px',
                flex: 'none',
                borderBottom: `1px solid color-mix(in srgb, ${meta.color} 25%, ${C.line})`,
                background: `color-mix(in srgb, ${meta.color} 10%, ${C.layer1})`,
              },
            },
            h('span', { style: { width: 8, height: 8, borderRadius: 2, background: meta.color, flex: 'none' } }),
            h('span', { style: { fontSize: 12.5, fontWeight: 700, color: C.text, whiteSpace: 'nowrap' } }, meta.section),
            h(Badge, { color: meta.color }, fill(t('group.count'), { n: section.count })),
            h('span', { style: { flex: 1 } }),
            section.pageCount > 1
              ? h(
                  'span',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: 4, flex: 'none' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'zt-chipbtn',
                      disabled: section.page <= 1,
                      onClick: () => setSectionPage(section.kind, section.page - 1),
                      style: {
                        font: 'inherit',
                        fontSize: 12,
                        lineHeight: 1,
                        padding: '3px 7px',
                        border: `1px solid ${C.line}`,
                        borderRadius: 6,
                        cursor: section.page <= 1 ? 'default' : 'pointer',
                        opacity: section.page <= 1 ? 0.35 : 1,
                        color: C.text,
                        background: C.layer1,
                      },
                    },
                    '‹',
                  ),
                  h(
                    'span',
                    { style: { fontSize: 10.5, color: C.sub, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
                    `${section.page}/${section.pageCount}`,
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'zt-chipbtn',
                      disabled: section.page >= section.pageCount,
                      onClick: () => setSectionPage(section.kind, section.page + 1),
                      style: {
                        font: 'inherit',
                        fontSize: 12,
                        lineHeight: 1,
                        padding: '3px 7px',
                        border: `1px solid ${C.line}`,
                        borderRadius: 6,
                        cursor: section.page >= section.pageCount ? 'default' : 'pointer',
                        opacity: section.page >= section.pageCount ? 0.35 : 1,
                        color: C.text,
                        background: C.layer1,
                      },
                    },
                    '›',
                  ),
                )
              : null,
          ),
          // 列体：竖向堆叠卡片，超出时列内滚动。
          h(
            'div',
            {
              className: 'zt-scroll',
              style: { display: 'flex', flexDirection: 'column', gap: 8, padding: 8, flex: 1, minHeight: 0, overflowY: 'auto' },
            },
            section.items.length === 0
              ? h('div', { style: { padding: '14px 4px', fontSize: 12, color: C.dim } }, fill(t('group.empty'), { label: meta.section }))
              : section.items.map((item) => renderColumnCard(item)),
          ),
        )
      }

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 12, flex: 1, minHeight: 0 } },
        // 禅道未连接：不挡页面，只给提示条 + 去配置入口；线下任务照常可用。
        bootstrap?.kind === 'error'
          ? h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  flexWrap: 'wrap',
                  padding: '8px 12px',
                  borderRadius: 8,
                  border: `1px solid ${C.warn}`,
                  color: C.warn,
                  fontSize: 12,
                  background: `color-mix(in srgb, ${C.warn} 8%, transparent)`,
                },
              },
              h('span', { style: { flex: 1, minWidth: 200 } }, t('offline.unavailable')),
            )
          : null,
        warnings.length && bootstrap?.kind !== 'error'
          ? h('div', { style: { padding: '8px 12px', borderRadius: 8, border: `1px solid ${C.warn}`, color: C.warn, fontSize: 12, background: `color-mix(in srgb, ${C.warn} 8%, transparent)` } }, warnings.join('；'))
          : null,
        // 数据新鲜度 + 强制刷新：禅道侧的"我的待办"是缓存聚合（权威全量约 25s），
        // 不把新鲜度摆出来，用户就看不出列表是旧的（转派后仍显示在我名下即由此而来）。
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: 'none' } },
          h(FreshnessNote, { freshness: state.freshness, t }),
          h(
            Button,
            { disabled: state.refreshing === true, onClick: () => void load({ force: true }) },
            state.refreshing === true ? t('fresh.refreshing') : t('fresh.forceRefresh'),
          ),
        ),
        h(RiskStrip, { summary, onlyHigh, onToggleOnlyHigh: () => setOnlyHigh(!onlyHigh), onOpenSettings: onOpenRiskSettings, t }),
        // 图示区（网页看板风格：卡片行）
        showCharts
          ? h(
              'div',
              { style: { display: 'flex', gap: 12, flexWrap: 'wrap', flex: 'none' } },
              h(
                'div',
                {
                  style: {
                    flex: '1 1 420px',
                    maxWidth: 520,
                    minWidth: 320,
                    padding: '12px 16px',
                    borderRadius: 12,
                    border: `1px solid ${C.line}`,
                    background: C.layer1,
                    boxShadow: '0 1px 3px rgba(15,23,42,.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  },
                },
                // 标题已并入 HeatmapChart 的表头行（那里同时放翻页控件），
                // 这里不再单独渲染，否则会出现两个"到期热力图"。
                h(HeatmapChart, { items, t, selectedDay, onPickDay: setSelectedDay }),
              ),
              h(
                'div',
                {
                  style: {
                    flex: '1 1 320px',
                    minWidth: 260,
                    padding: '10px 14px',
                    borderRadius: 12,
                    border: `1px solid ${C.line}`,
                    background: C.layer1,
                    boxShadow: '0 1px 3px rgba(15,23,42,.05)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'center',
                    gap: 10,
                  },
                },
                h('span', { style: { fontSize: 11.5, fontWeight: 600, color: C.text } }, t('chart.status')),
                h(StatusBar, { items, t }),
              ),
            )
          : null,
        // 列表卡片：工具栏做卡片头，列表做卡片体
        h(
          'div',
          {
            style: {
              display: 'flex',
              flexDirection: 'column',
              flex: 1,
              minHeight: 0,
              border: `1px solid ${C.line}`,
              borderRadius: 14,
              background: C.layer1,
              boxShadow: '0 1px 3px rgba(15,23,42,.05)',
              overflow: 'hidden',
            },
          },
          h(
            'div',
            { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', borderBottom: `1px solid ${C.line}` } },
          h(
            Select,
            {
              value: sourceFilter,
              onChange: setSourceFilter,
              options: ['all', 'zentao', 'offline'].map((value) => ({ value, label: t(`filter.source.${value}`) })),
              width: 100,
            },
          ),
          h(
            Select,
            {
              value: statusFilter,
              onChange: setStatusFilter,
              options: [
                { value: '', label: `${t('offline.status')} ${t('filter.all')}` },
                ...['todo', 'doing', 'blocked', 'done'].map((status) => ({ value: status, label: t(`offline.status.${status}`) })),
              ],
              width: 110,
            },
          ),
          h(SearchInput, { value: keyword, onChange: setKeyword, placeholder: t('filter.keyword') }),
          h(Button, { onClick: () => setShowCharts(!showCharts) }, showCharts ? t('chart.hide') : t('chart.show')),
          // 三段式视图切换器（看板 / 平铺 / 分组）。见 viewMode 的说明：枚举而非布尔。
          h(ViewModeSwitch, { value: viewMode, onChange: setViewMode, t }),
          h(
            Button,
            { onClick: () => setIncludeDone(!includeDone), primary: includeDone },
            t('filter.includeDone'),
          ),
          h('span', { style: { flex: 1 } }),
          selectedDay
            ? h(
                'span',
                {
                  style: {
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '3px 8px',
                    borderRadius: 999,
                    fontSize: 11.5,
                    color: C.brand,
                    border: `1px solid color-mix(in srgb, ${C.brand} 45%, transparent)`,
                    background: `color-mix(in srgb, ${C.brand} 8%, transparent)`,
                    whiteSpace: 'nowrap',
                  },
                },
                fill(t('chart.dayFilter'), { date: selectedDay }),
                h(
                  'button',
                  { type: 'button', onClick: () => setSelectedDay(''), style: { border: 'none', background: 'transparent', color: C.brand, cursor: 'pointer', fontSize: 12, padding: 0, lineHeight: 1 } },
                  '✕',
                ),
              )
            : null,
          h(
            'span',
            { style: { fontSize: 11.5, color: C.dim, whiteSpace: 'nowrap' } },
            filteredItems.length ? `${filteredItems.length} 条` : '',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 12, flex: 1, minHeight: 0, padding: '10px 12px' } },
          h(
            'div',
            {
              style: viewMode === 'board'
                ? // 看板：几列横向并列，列太宽时整个看板横向滚动。
                  { display: 'flex', flexDirection: 'row', gap: 12, flex: 1, minWidth: 0, minHeight: 0, overflowX: 'auto', overflowY: 'hidden', paddingBottom: 2, alignItems: 'stretch' }
                : { display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0, overflow: 'auto', paddingRight: 2 },
            },
            state.kind !== 'ready'
              ? h(State, { kind: state.kind, message: state.message, onRetry: () => void load(), t })
              : filteredItems.length === 0
                ? h(State, { kind: 'empty', t })
                : viewMode === 'board'
                  ? sections.map((section) => renderSection(section))
                  : viewMode === 'grouped'
                    ? groups.map((group) => renderGroup(group))
                    : pageItems.map((item) => renderRow(item)),
          ),
          openOffline === null && openZentao === null
            ? null
            : [
                // 详情现在是悬浮框（DetailShell 自带 fixed 遮罩），不再占列表宽度。
                openZentao !== null
                  ? zentaoDetail?.kind === 'ready'
                    ? openZentao.kind === 'bug'
                      ? h(BugDetail, { key: 'zb', bug: zentaoDetail.item, t, onClose: () => setOpenZentao(null), onDone: () => { setOpenZentao(null); void load() } })
                      : openZentao.kind === 'story'
                        ? h(StoryDetail, { key: 'zs', story: zentaoDetail.item, t, onClose: () => setOpenZentao(null), onDone: () => { setOpenZentao(null); void load() } })
                        : h(TaskDetail, {
                            key: 'zt',
                            task: zentaoDetail.item,
                            t,
                            onClose: () => setOpenZentao(null),
                            onDone: () => { setOpenZentao(null); void load() },
                            onOpenTask: (id) => setOpenZentao({ kind: 'task', id }),
                          })
                    : h(DetailPlaceholder, {
                        key: 'zp',
                        kind: zentaoDetail?.kind,
                        message: zentaoDetail?.message,
                        onClose: () => setOpenZentao(null),
                        t,
                      })
                  : null,
                openOffline === null
                  ? null
                  : h(OfflineTaskDetail, {
                      key: 'off',
                      task: offlineTaskFor(openOffline),
                      risk: offlineTaskFor(openOffline)?.risk,
                      t,
                      onClose: () => setOpenOffline(null),
                      onEdit: (task) => {
                        setEditing(task)
                        setOpenOffline(null)
                      },
                      onDelete: (task) => setDeleteTarget(task),
                    }),
              ],
        ),
          state.kind === 'ready' && filteredItems.length > 0
            ? h(
                'div',
                {
                  style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 14px',
                    borderTop: `1px solid ${C.line}`,
                    flex: 'none',
                  },
                },
                h('span', { style: { fontSize: 11.5, color: C.dim, marginRight: 'auto' } }, fill(t('page.total'), { n: filteredItems.length })),
                // 只有平铺视图用底部这一套分页：
                //   看板每列自带分页、分组视图每组自带滚动，再给底部一套就是两套打架。
                viewMode === 'list'
                  ? [
                      h(Button, { key: 'prev', disabled: safePage <= 1, onClick: () => setPage(safePage - 1) }, t('page.prev')),
                      h(
                        'span',
                        { key: 'info', style: { fontSize: 11.5, color: C.sub, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
                        fill(t('page.info'), { page: safePage, total: pageCount }),
                      ),
                      h(Button, { key: 'next', disabled: safePage >= pageCount, onClick: () => setPage(safePage + 1) }, t('page.next')),
                    ]
                  : null,
              )
            : null,
        ),
        editing
          ? h(OfflineTaskForm, {
              t,
              task: editing,
              defaultOwner: currentOwner,
              onClose: () => setEditing(null),
              onSaved: () => {
                setEditing(null)
                void load()
              },
            })
          : null,
        deleteTarget
          ? h(
              Modal,
              {
                title: t('offline.delete'),
                onClose: () => setDeleteTarget(null),
                footer: h(
                  'div',
                  { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' } },
                  h(Button, { onClick: () => setDeleteTarget(null) }, t('offline.cancel')),
                  h(Button, { primary: true, onClick: () => void doDelete(deleteTarget) }, t('offline.delete')),
                ),
              },
              h('div', { style: { fontSize: 12.5, color: C.text, lineHeight: 1.6 } }, fill(t('offline.deleteConfirm'), { title: deleteTarget.title })),
            )
          : null,
      )
    }

    /**
     * 左侧栏入口图标（只画字形，行本身由宿主管）。
     *
     * 两种打开方式，都是**用户显式选择**，因此不存在歧义：
     *   - **左键** → 宿主默认行为（把工作台选进主区域）；这里只补一件事：
     *     关掉浮层，好让主区域那份真的显示出来（否则会被 `floating ? null` 挡住）。
     *   - **右键** → 浮层模式：`openFloat()` 把主区域还给对话，工作台浮在上面。
     *
     * 这就是"同一时刻只启用一个入口"的落地方式：两种模式由 `FLOAT.open` 单一真相
     * 决定谁渲染，而切换只发生在用户按键的那一刻，不靠猜宿主状态。
     */
    function ZentaoIcon({ size }) {
      return h(
        'svg',
        {
          'data-dsh-panel-entry': PANEL_ID,
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          // 左键：交给宿主选中主面板，我们只负责"别再让浮层挡着"。
          onClick: () => FLOAT.set(false),
          onContextMenu: (event) => {
            event.preventDefault()
            event.stopPropagation()
            openFloat()
          },
        },
        h('rect', { x: 1.75, y: 2.25, width: 12.5, height: 11.5, rx: 2 }),
        h('path', { d: 'M1.75 6h12.5' }),
        h('path', { d: 'M6 6v7.75' }),
      )
    }

    /**
     * `main` 槽位的注册点。
     *
     * 承担**单实例不变量**：浮层开着时渲染 `null`，避免浮层与主区域两处
     * 同时拉数（重复请求 + 状态不一致）。
     *
     * ⚠️ 这里**不能**写"挂载就关浮层"：主区域并不会因为渲染 `null` 而卸载，
     * 所以一次无条件 effect 会让浮层在打开后的下一次提交里被自己关掉
     * （表现为"右键点了没反应/闪一下就没了"）。
     * 切换模式只由用户按键驱动（见 `ZentaoIcon`），不靠嗅探宿主状态。
     */
    function MainPanelSlot({ t }) {
      const floating = useFloatOpen()
      return floating ? null : h(ZentaoPanel, { t, floating: false })
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          try {
            return ctx.locale.register(NS, { zh, en })
          } catch {
            return () => {}
          }
        }, 'personal-workbench: dictionaries')

        // 面板样式（hover / 选中态 / 滚动条），卸载时随 effect 一起清理。
        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-dsh-personal-workbench', '')
          style.textContent = PANEL_CSS
          document.head.appendChild(style)
          return () => style.remove()
        }, 'personal-workbench: styles')

        const t = ctx.locale.bind(NS)

        // 会话联动（P1-3）所需的宿主服务。全部是"取得到就增强、取不到就降级"，
        // 所以**刻意不写进 inject**：本面板必须能在没有会话控制器的精简宿主里照常工作。
        HOST_CTX = ctx
        /**
         * 客户端的 `workspaces` 服务（`WorkspaceController`）。
         *
         * ⚠️ 它**不同于 Host 的 `ctx.workspaceRegistry`**：
         *   - `workspaceRegistry.list()` 返回的实体只有 `id`（`constructor(host, id, record)`）
         *   - 这个客户端服务的 `list` 是经 RPC 投影的 model，items 上带 **`workspaceId`**
         *
         * 而 `uiWorkspace.startSession()` / `connectWorkspace()` 匹配工作区时用的是
         * `items.find(item => item.workspaceId === x)`。所以「转为会话」必须用
         * 这个服务的 workspaceId，拿 Host registry 的 id 会抛
         * `unknown workspace <id>` —— 症状就是"当前环境无法新建会话"。
         */
        bindServiceHandles()

        ctx.effect(() => {
          const disposers = [
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                { name: 'sidebar.panellist', id: PANEL_ID, order: PANEL_ORDER, label: () => t('entry.label') },
                ZentaoIcon,
              ),
            ),
            ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: PANEL_ID }, () => h(MainPanelSlot, { t })),
            ),
            // 浮层：`shell.overlay` 是 **list** 槽位（官方文档：additive、click-through），
            // 正是"加一个自己的全应用浮层，而不是替换掉别人的"。
            // 官方先例：dsh-client-ui-schedule / open-in-app / settings-general 都注册在这里。
            //
            // ⚠️ 这里**必须**把开合状态订阅在组件内部（`FloatOverlaySlot`），
            // 不能写成 `() => (FLOAT.open ? h(WorkbenchFloat) : null)`：
            // 那个渲染函数只在宿主自己重渲染时被调用，而宿主并不知道
            // `FLOAT.open` 变了——结果就是"点了右键毫无反应"（状态确实改了，
            // 但没人重渲染）。订阅进组件后，状态一变就由 React 自己重渲染。
            ctx.slots.inject('shell.overlay', () =>
              ctx.slots.register(
                { name: 'shell.overlay', id: FLOAT_ID, order: FLOAT_ORDER, locale: NS },
                FloatOverlaySlot,
              ),
            ),
          ]
          return () => {
            for (const dispose of disposers) dispose()
          }
        }, 'personal-workbench: placement')
      },
    }
  },
})
