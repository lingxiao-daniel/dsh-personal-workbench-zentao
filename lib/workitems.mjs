/**
 * 工作项归一化与合并（在线禅道 + 线下任务 → 统一 WorkItem 视图）。
 */

import { assessRisk, computeSummary, sortByRisk, dateOnly } from './risk.mjs'

/**
 * 归一化一条线下任务为 WorkItem。
 * @param {object} task - WorkbenchStore 返回的任务。
 * @param {object} [opts] - { now, riskConfig }。
 */
export function offlineToWorkItem(task, opts = {}) {
  return {
    key: `offline:${task.id}`,
    source: 'offline',
    kind: 'offline',
    id: task.id,
    title: task.title,
    description: task.description ?? '',
    status: task.status,
    statusText: offlineStatusText(task.status),
    owner: task.owner,
    // 归属账号（'' = 未归属历史任务）。界面可据此标注"共享/未归属"。
    account: task.account ?? '',
    due: task.due || '',
    progress: Number(task.progress ?? 0),
    priority: offlinePriorityRank(task.priority ?? 'P2'),
    priorityText: task.priority ?? 'P2',
    priorityCode: task.priority ?? 'P2',
    estimate: task.estimateHours ?? null,
    consumed: task.consumedHours ?? null,
    tags: task.tags ?? [],
    links: task.links ?? [],
    lastActivityAt: task.lastActivityAt ?? task.updatedAt ?? null,
    // 真实"实际开始日期"（'' = 未知）。此前这里是 createdAt 的别名，
    // 语义撒谎（把"创建"当"开工"）；现在直接透出磁盘上的真字段。
    startedAt: task.startedAt ?? '',
    start: task.startedAt || task.createdAt || task.updatedAt || null,
    createdAt: task.createdAt ?? null,
    link: null,
    risk: assessRisk(
      {
        source: 'offline',
        kind: 'offline',
        status: task.status,
        due: task.due || '',
        left: task.status === 'done' ? 0 : Math.max(0, (task.estimateHours ?? 0) - (task.consumedHours ?? 0)),
        estimate: task.estimateHours ?? null,
        consumed: task.consumedHours ?? null,
        progress: Number(task.progress ?? 0),
        startedAt: task.startedAt ?? '',
        lastActivityAt: task.lastActivityAt ?? task.updatedAt ?? null,
        blocked: task.status === 'blocked' || hasOpenBugLink(task.links ?? []),
        // 线下优先级已归一化为 1..4（与禅道刻度一致），可直接参与倍率。
        priority: offlinePriorityRank(task.priority ?? 'P2'),
      },
      opts.now,
      opts.riskConfig,
    ),
  }
}

/** 线下任务是否有未关闭的关联 Bug（MVP 无法核实状态，按存在关联 Bug 视为潜在阻塞提示，不直接判 blocked）。 */
function hasOpenBugLink(links) {
  return Array.isArray(links) && links.some((link) => link.kind === 'bug')
}

/** 线上禅道 bug/task 归一化为 WorkItem。 */
export function zentaoToWorkItem(item, opts = {}) {
  // 禅道 task 有 progress 字段（0-100），bug 没有 —— 用这个区分（更稳）。
  const kind = item.progress !== undefined && item.progress !== null ? 'task' : 'bug'
  return {
    key: `zentao:${kind}:${item.id}`,
    source: 'zentao',
    kind,
    id: String(item.id),
    title: item.title ?? item.name ?? '',
    status: item.status ?? '',
    statusText: item.statusText ?? String(item.status ?? ''),
    owner: item.ownerName ?? item.assignedToName ?? '',
    due: item.deadline || '',
    progress: kind === 'task' ? Number(item.progress ?? 0) : null,
    priority: Number(item.pri ?? 3),
    priorityText: item.priText ?? '',
    estimate: kind === 'task' ? Number(item.estimate ?? 0) : null,
    consumed: kind === 'task' ? Number(item.consumed ?? 0) : null,
    tags: [],
    links: [],
    lastActivityAt: null,
    start: item.estStarted || item.openedDate || null,
    link: null,
    risk: assessRisk(
      {
        source: 'zentao',
        kind,
        status: item.status ?? '',
        due: item.deadline || '',
        left: kind === 'task' ? Number(item.left ?? 0) : null,
        estimate: kind === 'task' ? Number(item.estimate ?? 0) : null,
        consumed: kind === 'task' ? Number(item.consumed ?? 0) : null,
        lastActivityAt: null,
        blocked: false,
        // aging 规则的输入：缺陷创建时刻。实测缺陷 deadline 覆盖率 0/200，
        // 唯一不依赖截止日、又能反映"久拖未决"的信号就是创建时间。
        openedAt: item.openedDate || null,
        // 优先级倍率的输入（禅道 pri: 1=紧急 2=高 3=中 4=低）。
        priority: Number(item.pri ?? 3),
      },
      opts.now,
      opts.riskConfig,
    ),
  }
}

/** 线上禅道需求（story）归一化为 WorkItem。 */
export function zentaoStoryToWorkItem(story, opts = {}) {
  return {
    key: `zentao:story:${story.id}`,
    source: 'zentao',
    kind: 'story',
    id: String(story.id),
    title: story.title ?? '',
    status: story.status ?? '',
    statusText: story.statusText ?? String(story.status ?? ''),
    stage: story.stage ?? '',
    stageText: story.stageText ?? '',
    owner: story.ownerName ?? story.assignedToName ?? '',
    due: story.deadline || '',
    progress: null,
    priority: Number(story.pri ?? 3),
    priorityText: story.priText ?? '',
    estimate: Number(story.estimate ?? 0) || null,
    consumed: null,
    tags: [],
    links: [],
    lastActivityAt: null,
    start: story.openedDate || null,
    link: null,
    risk: assessRisk(
      {
        source: 'zentao',
        kind: 'story',
        status: story.status ?? '',
        due: story.deadline || '',
        left: null,
        estimate: Number(story.estimate ?? 0) || null,
        consumed: null,
        lastActivityAt: null,
        blocked: false,
        // 需求**不**参与 aging（其周期是月级，7 天阈值会命中 6/7 = 噪声），
        // 但仍传入 priority 以便倍率生效。
        priority: Number(story.pri ?? 3),
      },
      opts.now,
      opts.riskConfig,
    ),
  }
}

/** 状态中文。 */
export function offlineStatusText(status) {
  return { todo: '待办', doing: '进行中', blocked: '阻塞', done: '已完成' }[status] ?? String(status ?? '')
}

/** 优先级中文。 */
export function offlinePriorityText(priority) {
  return { P0: 'P0 紧急', P1: 'P1 高', P2: 'P2 中', P3: 'P3 低' }[priority] ?? String(priority ?? '')
}

/** 线下优先级 → 数字权重（P0=1 最高，用于混合排序）。 */
export function offlinePriorityRank(priority) {
  return { P0: 1, P1: 2, P2: 3, P3: 4 }[priority] ?? 3
}

/**
 * 合并禅道 + 线下为总览列表。
 * @param {object} inputs - { zentao: { bugs, tasks, stories }, offline: object[] }。
 * @param {object} [opts] - { now, riskConfig }。
 * @returns {{ items: object[], summary: object, warnings: string[] }}
 */
export function buildWorkbench(inputs, opts = {}) {
  const warnings = []
  const zentao = inputs.zentao ?? {}
  const zentaoBugs = Array.isArray(zentao.bugs) ? zentao.bugs : []
  const zentaoTasks = Array.isArray(zentao.tasks) ? zentao.tasks : []
  const zentaoStories = Array.isArray(zentao.stories) ? zentao.stories : []
  const offline = Array.isArray(inputs.offline) ? inputs.offline : []
  if (inputs.zentaoWarning) warnings.push(inputs.zentaoWarning)

  const now = opts.now ?? new Date()
  const config = opts.riskConfig

  const items = [
    ...zentaoBugs.map((bug) => zentaoToWorkItem(bug, { now, riskConfig: config })),
    ...zentaoTasks.map((task) => zentaoToWorkItem(task, { now, riskConfig: config })),
    ...zentaoStories.map((story) => zentaoStoryToWorkItem(story, { now, riskConfig: config })),
    ...offline.map((task) => offlineToWorkItem(task, { now, riskConfig: config })),
  ]
  const summary = computeSummary(items)
  return { items: sortByRisk(items), summary, warnings }
}

/**
 * 把"已过滤的工作项"切成返回页，并给出**描述筛选结果**的统计。
 *
 * 为什么要抽出来：`workbench_list` 与 `workbench_risks` 都要"截断 + 计数"，
 * 而两处各写一遍必然漂移——事实上它们就漂移过：两个工具都曾用
 * `list.length`（**截断后**）当 total，导致 limit 一设小，总数就跟着变小，
 * 用户以为"就这么多"，实际有更多条目被静默丢掉。
 *
 * 口径约定（两个工具共用，别再各写一套）：
 * - `total`      = 命中筛选的**全量**条数（与 shown 无关，不受 limit 影响）
 * - `shown`      = 本次真正返回的条数
 * - `truncated`  = 是否因 limit 截断
 * - `counts`     = 对**命中筛选的全量**做分类汇总，故恒有 counts.total === total
 *
 * @param {object[]} matched - 已完成筛选、尚未截断的工作项（应为 sortByRisk 后的顺序）。
 * @param {number} limit - 最多返回条数。
 * @returns {{ list: object[], total: number, shown: number, truncated: boolean, counts: object }}
 */
export function paginateWithCounts(matched, limit) {
  const list = Array.isArray(matched) ? matched : []
  const total = list.length
  const shown = Math.min(total, Math.max(0, Number(limit) || 0))
  return {
    list: list.slice(0, shown),
    total,
    shown,
    truncated: total > shown,
    counts: computeSummary(list),
  }
}

/** 'YYYY-MM-DD' 或空串。 */
export function dueOf(value) {
  return dateOnly(value) ?? ''
}