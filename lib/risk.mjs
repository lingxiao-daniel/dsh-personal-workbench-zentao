/**
 * 测试工作台风险引擎（纯函数，无副作用）。
 *
 * 规则全部集中在 DEFAULT_RISK_CONFIG，可通过 normalizeRiskConfig 覆盖：
 * - overdue      已逾期（**梯度计分**：逾期越久分越高）
 * - due_soon     临近到期（dueSoonDays）
 * - aging        久未解决（**仅缺陷**；用 openedAt 而非截止日）
 * - stalled      停滞（stalledDays，仅线下任务有 lastActivityAt）
 * - progress_lag 进度滞后（剩余工时 > 剩余工作日 × dailyHours；需要 due）
 * - blocked      阻塞（手动标记 / 关联未关闭 Bug）
 * - pace_lag     节奏滞后（开工已久但进度落后于时间进度；**不需要 due**）
 * - long_running 周期过长（从开工算起已超过 longRunningDays）
 *
 * 评分：score = min(100, Σ命中规则权重) × 优先级倍率，按 thresholds 分级。
 * done 状态一律 none。
 *
 * ⚠️ progress_lag 与 pace_lag 是**互补**而非替代关系：
 * - progress_lag 看"剩余工作量 vs 剩余时间"，必须有 due 才能算；
 * - pace_lag     看"已耗时间 vs 已完成比例"，只要有 startedAt 就能算。
 * 之前 progressLagRatio 是个死配置（声明了、UI 也渲染了，但引擎从不读），
 * 现在由 pace_lag 真正消费。
 *
 * ⚠️ aging 与 due_soon/overdue 互斥：都属"时间压力"，同一条只出一张牌。
 *
 * 标定依据（基于本机真实数据实测，非拍脑袋）：
 * - 缺陷 deadline 覆盖率 **0/200** → overdue/due_soon 对缺陷永不触发，
 *   这就是"200 条真实缺陷全部 none"的根因；因此必须有 aging 这条不依赖截止日的规则。
 * - 缺陷处理周期（197 条 openedDate→resolvedDate）：p50=0 p75=2 p90=4 p95=6 max=13 天
 *   → agingDays=7 命中率约 4%，是"真异常"而非噪声（3 天会命中 23%，太吵）。
 * - 需求周期是月级（实测存活 50/24/5/25/25/25/246 天）→ aging **只给缺陷**，
 *   给需求会命中 6/7 = 纯噪声。
 * - 需求到期分布 21/14/34/34/34/3/34 天：旧 dueSoonDays=2 命中 **0/7**（剩 3 天那条刚好漏掉）
 *   → 放宽到 7 天，能提前一周预警。
 * - 优先级分布 {1:3, 2:120, 3:77}（pri2 占 60%）→ 需要倍率才有区分度。
 */

/** 默认风险配置（对外的规范默认值，持久化与 UI 都以它为准）。 */
export const DEFAULT_RISK_CONFIG = {
  version: 1,
  /**
   * 临近到期的预警窗口（天）。旧值 2 在真实数据上命中 0/7，
   * 最紧的一条（剩 3 天）刚好漏在窗口外；7 天能提前一周预警。
   */
  dueSoonDays: 7,
  stalledDays: 3,
  dailyHours: 6,
  progressLagRatio: 0.3,
  /** 节奏滞后的观察窗：开工不足这么多天不判（避免刚开工就误报）。 */
  paceMinDays: 2,
  /** 周期过长阈值：从开工算起超过这么多天仍未完成。 */
  longRunningDays: 14,
  /**
   * 久未解决（aging）阈值：**仅对缺陷生效**。
   * 实测缺陷周期 p95=6 天，取 7 天 ≈ 只标记 top 4% 的真异常；
   * 取 3 天会命中 23%（噪声），取 14 天则长尾全漏（实测命中 0%）。
   */
  agingDays: 7,
  /** aging 的分数上限：避免"陈年旧账"无限涨分掩盖其他风险。 */
  agingMax: 85,
  /** aging 每超出多少天加一档分。 */
  agingStepDays: 7,
  /** aging 每档加多少分。 */
  agingStepScore: 5,
  /**
   * 逾期**梯度**：`weights.overdue` 是逾期第 1 天的基准分，
   * 之后每 overdueStepDays 天加一档 overdueStepScore（上限 100）。
   * 旧实现用固定权重，逾期 1 天与 330 天同为 80 分，导致"高"失去区分度。
   * 注意这里没有单独的 overdueBase——同义字段并存正是本文件此前漂移的成因。
   */
  overdueStepDays: 7,
  overdueStepScore: 5,
  /**
   * 优先级倍率：**只在已有规则命中时生效**，不会凭空造风险。
   * 依据：实测优先级分布 {1:3, 2:120, 3:77}，pri2 占 60%，需要区分度。
   */
  priorityMultipliers: { 1: 1.25, 2: 1.15, 3: 1.0, 4: 0.9 },
  weights: {
    /**
     * ⚠️ overdue 是**基准分**（逾期第 1 天的分数），不是固定权重：
     * 逾期越久越高，由 overdueStep* 决定增幅。
     * 取 65（而非旧的 80）是刻意的：逾期 1 天落在 medium，
     * 累积到逾期 8 天才进 high——否则一次逾期潮会让所有条目同时变红、无法排序。
     * 设 0 = 关闭逾期规则。
     */
    overdue: 65,
    blocked: 75,
    progressLag: 55,
    dueSoon: 45,
    stalled: 35,
    paceLag: 40,
    longRunning: 30,
    /** aging 基准分（第 agingDays 天的分数），随后按档递增。 */
    aging: 45,
  },
  thresholds: { high: 70, medium: 40 },
}

/** 风险等级排序权重（用于列表排序）。 */
export const LEVEL_RANK = { high: 3, medium: 2, low: 1, none: 0 }

/** 状态是否视为"已完成"（不参与风险）。 */
export function isDone(status) {
  return status === 'done' || status === 'closed' || status === 'cancelled'
}

/** 把 'YYYY-MM-DD' 转成当天 0 点时间戳，非法返回 0。 */
export function dayMs(value) {
  const text = String(value ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return 0
  const time = Date.parse(`${text}T00:00:00`)
  return Number.isFinite(time) ? time : 0
}

/**
 * 把一个时刻取成**本地时区**的 `YYYY-MM-DD`。
 *
 * 全项目统一的日期口径。之所以强调"本地"：
 * 一个 `2026-11-27T02:00+08:00` 的开工时刻，若按 UTC 切会落到 11-26，
 * 于是"今天开工"被算成昨天、周期凭空多一天。
 *
 * 这是**唯一的**日期归一入口；`dateOnly` 与 store 的 `localDay` 都基于它，
 * 避免同一份数据在不同路径上得到不同的日子。
 *
 * @param {unknown} value - Date / ISO 时刻 / 日期字符串。
 * @returns {string} `YYYY-MM-DD`；无法解析时返回空串。
 */
export function localDay(value) {
  const parsed = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(parsed.getTime())) return ''
  const year = parsed.getFullYear()
  const month = String(parsed.getMonth() + 1).padStart(2, '0')
  const day = String(parsed.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * 把任意值取成日期字符串（支持 Date / ISO / `YYYY-MM-DD` / 禅道的空格分隔格式）。
 *
 * ⚠️ **不能只做字符串截取。** 早先的实现是"只要以 `YYYY-MM-DD` 开头就 `slice(0,10)`"，
 * 看似快且对禅道当前的格式（`2025-05-06 14:03:32`，无时区）恰好正确，
 * 但对**带时区**的 ISO（`2026-11-26T18:00:00Z`）会漏掉时区换算——
 * 该时刻在东八区是 11-27，截取却给出 11-26，**静默差一天**。
 *
 * 实测禅道现在返回的都是"空格分隔无时区"或"纯日期"，所以这个偏差
 * 目前不会被真实数据触发；但 `dateOnly` 是导出的公共函数，
 * 一旦上游格式变化或别的调用方传入 ISO，就会出错。
 * 现在统一走 `localDay`，任何输入都按本地时区换算。
 *
 * @param {unknown} value - 任意日期表示。
 * @returns {string} `YYYY-MM-DD`；无法解析时返回空串。
 */
export function dateOnly(value) {
  // Date 直接换算。
  if (value instanceof Date) return localDay(value)
  const text = String(value ?? '').trim()
  if (text === '') return ''
  /*
   * 判断是否为**无时区**的日期串：`2026-11-27` 或 `2025-05-06 14:03:32`。
   *
   * 无时区时可以直接截前 10 位 —— 因为 `new Date()` 也按本地时区解释它们，
   * 字面量的日期就是本地日期，截取与换算必然一致（实测确认）。
   * 一旦带 `Z` 或 `±HH:MM`，就必须换算到本地再看是哪一天，不能截取。
   */
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/.test(text)
  if (!hasZone && /^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
  return localDay(text)
}

/** 两个 YYYY-MM-DD 之间的自然日差（后 - 前）。非法值返回 NaN。 */
export function diffDays(later, earlier) {
  const a = dayMs(later)
  const b = dayMs(earlier)
  if (!a || !b) return Number.NaN
  return Math.round((a - b) / 86400000)
}

/** 风险配置校验与规范化（非法值抛 400；未知字段丢弃）。 */
export function normalizeRiskConfig(input = {}) {
  const source = { ...DEFAULT_RISK_CONFIG, ...(input && typeof input === 'object' ? input : {}) }
  const weights = { ...DEFAULT_RISK_CONFIG.weights, ...(source.weights && typeof source.weights === 'object' ? source.weights : {}) }
  const pickNumber = (value, fallback, min, max, integer = true) => {
    const number = Number(value)
    if (!Number.isFinite(number)) return fallback
    if (number < min || number > max) {
      const failure = new Error(`配置值必须在 ${min}-${max} 之间`)
      failure.status = 400
      throw failure
    }
    return integer ? Math.round(number) : number
  }
  const multipliers = { ...DEFAULT_RISK_CONFIG.priorityMultipliers, ...(source.priorityMultipliers && typeof source.priorityMultipliers === 'object' ? source.priorityMultipliers : {}) }
  const config = {
    version: 1,
    dueSoonDays: pickNumber(source.dueSoonDays, DEFAULT_RISK_CONFIG.dueSoonDays, 0, 30),
    stalledDays: pickNumber(source.stalledDays, DEFAULT_RISK_CONFIG.stalledDays, 0, 30),
    dailyHours: pickNumber(source.dailyHours, DEFAULT_RISK_CONFIG.dailyHours, 1, 12),
    progressLagRatio: pickNumber(source.progressLagRatio, DEFAULT_RISK_CONFIG.progressLagRatio, 0, 1, false),
    paceMinDays: pickNumber(source.paceMinDays, DEFAULT_RISK_CONFIG.paceMinDays, 0, 30),
    longRunningDays: pickNumber(source.longRunningDays, DEFAULT_RISK_CONFIG.longRunningDays, 1, 365),
    agingDays: pickNumber(source.agingDays, DEFAULT_RISK_CONFIG.agingDays, 1, 365),
    agingMax: pickNumber(source.agingMax, DEFAULT_RISK_CONFIG.agingMax, 1, 100),
    agingStepDays: pickNumber(source.agingStepDays, DEFAULT_RISK_CONFIG.agingStepDays, 1, 90),
    agingStepScore: pickNumber(source.agingStepScore, DEFAULT_RISK_CONFIG.agingStepScore, 0, 50),
    overdueStepDays: pickNumber(source.overdueStepDays, DEFAULT_RISK_CONFIG.overdueStepDays, 1, 90),
    overdueStepScore: pickNumber(source.overdueStepScore, DEFAULT_RISK_CONFIG.overdueStepScore, 0, 50),
    priorityMultipliers: {
      1: pickNumber(multipliers[1], DEFAULT_RISK_CONFIG.priorityMultipliers[1], 0, 3, false),
      2: pickNumber(multipliers[2], DEFAULT_RISK_CONFIG.priorityMultipliers[2], 0, 3, false),
      3: pickNumber(multipliers[3], DEFAULT_RISK_CONFIG.priorityMultipliers[3], 0, 3, false),
      4: pickNumber(multipliers[4], DEFAULT_RISK_CONFIG.priorityMultipliers[4], 0, 3, false),
    },
    weights: {
      overdue: pickNumber(weights.overdue, DEFAULT_RISK_CONFIG.weights.overdue, 0, 100),
      blocked: pickNumber(weights.blocked, DEFAULT_RISK_CONFIG.weights.blocked, 0, 100),
      progressLag: pickNumber(weights.progressLag, DEFAULT_RISK_CONFIG.weights.progressLag, 0, 100),
      dueSoon: pickNumber(weights.dueSoon, DEFAULT_RISK_CONFIG.weights.dueSoon, 0, 100),
      stalled: pickNumber(weights.stalled, DEFAULT_RISK_CONFIG.weights.stalled, 0, 100),
      paceLag: pickNumber(weights.paceLag, DEFAULT_RISK_CONFIG.weights.paceLag, 0, 100),
      longRunning: pickNumber(weights.longRunning, DEFAULT_RISK_CONFIG.weights.longRunning, 0, 100),
      aging: pickNumber(weights.aging, DEFAULT_RISK_CONFIG.weights.aging, 0, 100),
    },
    thresholds: {
      high: pickNumber(source.thresholds?.high, DEFAULT_RISK_CONFIG.thresholds.high, 1, 100),
      medium: pickNumber(source.thresholds?.medium, DEFAULT_RISK_CONFIG.thresholds.medium, 1, 100),
    },
  }
  if (config.thresholds.high <= config.thresholds.medium) {
    const failure = new Error('高风险阈值必须大于中风险阈值')
    failure.status = 400
    throw failure
  }
  return config
}

/**
 * 单条工作项风险评估。
 * @param {object} ctx - 风险上下文：
 *   { source, kind, status, due, progress, left, estimate, consumed, lastActivityAt, blocked }。
 * @param {Date | string | number} [now] - 评估基准时间。
 * @param {object} [config] - 风险配置（默认 DEFAULT_RISK_CONFIG）。
 * @returns {{ level: string, score: number, reasons: Array<object> }}
 */
export function assessRisk(ctx = {}, now = new Date(), config = DEFAULT_RISK_CONFIG) {
  const cfg = normalizeRiskConfig(config) // 防御：外部可能传非法配置
  const today = dateOnly(now)
  const reasons = []
  const done = isDone(ctx.status)
  let score = 0
  const add = (code, level, weight, text, suggestion) => {
    if (weight <= 0) return // 权重 0 = 关闭该规则
    score = Math.min(100, score + weight)
    // `labelKey` 是给界面查 i18n 字典用的键名（camelCase）。
    // 在这里统一带上，所有消费方（/workitems、/risk-summary、Agent 工具、前端）
    // 就都能直接用，不必各自实现一套 snake→camel 的转换。
    // 只在**构造点**加一次，比在每个出站口各补一次更不容易漏。
    reasons.push({ code, labelKey: ruleKey(code), level, weight, text, suggestion })
  }
  const due = String(ctx.due ?? '')

  if (!done) {
    // 逾期（**梯度**）：逾期 1 天给基础分，之后每 overdueStepDays 天 +overdueStepScore。
    // 旧实现是固定权重，逾期 1 天与 330 天同为 80 分——一眼看去全是 high，无法排序。
    if (due && due < today) {
      const days = diffDays(today, due)
      const extra = Math.floor(Math.max(0, days - 1) / cfg.overdueStepDays) * cfg.overdueStepScore
      // 同 aging：必须先判 0（关闭），再叠加档位，否则 0 + extra 关不掉规则。
      const base = cfg.weights.overdue
      const weight = base <= 0 ? 0 : Math.min(100, base + extra)
      add('overdue', 'high', weight, `已逾期 ${days} 天`, '今天优先处理或申请改期')
    }
    // 临近到期
    if (due && due >= today && due !== '') {
      if (due === today) {
        add('due_soon', 'medium', cfg.weights.dueSoon, '今天到期', '确认能否按期完成')
      } else {
        const days = diffDays(due, today)
        if (days <= cfg.dueSoonDays) {
          add('due_soon', 'medium', cfg.weights.dueSoon, `${days} 天内到期`, '确认能否按期，必要时拆小')
        }
      }
    }
    // 久未解决（aging）：**仅缺陷**，且**无截止日**时才用。
    //
    // 为什么必须有这条：实测缺陷 deadline 覆盖率 0/200，所以 overdue/due_soon
    // 对缺陷永不触发——200 条真实缺陷全部落到 none，风险引擎对缺陷完全失灵。
    // aging 改用 openedAt（创建时刻），不依赖任何截止日。
    //
    // 为什么只给缺陷：需求周期是月级（实测存活 50/24/5/25/25/25/246 天），
    // 用 7 天阈值会命中 6/7，纯噪声；缺陷周期 p95=6 天，7 天才是真异常。
    //
    // 为什么与 due 互斥：有截止日时 overdue/due_soon 已经表达了时间压力，
    // 再叠 aging 等于对同一件事罚两次。
    if (!due && ctx.source === 'zentao' && ctx.kind === 'bug' && ctx.openedAt) {
      const openedDay = dateOnly(ctx.openedAt)
      const age = openedDay ? diffDays(today, openedDay) : Number.NaN
      if (Number.isFinite(age) && age >= cfg.agingDays) {
        // ⚠️ weights.aging 是**基准分**，同时承担"0 = 关闭"的语义：
        // 必须先判 0 再叠加档位，否则 0 + extra 仍为正数、规则关不掉。
        const base = cfg.weights.aging
        const extra = Math.floor((age - cfg.agingDays) / cfg.agingStepDays) * cfg.agingStepScore
        const weight = base <= 0 ? 0 : Math.min(cfg.agingMax, base + extra)
        add('aging', 'medium', weight, `已挂起 ${age} 天未解决`, '确认是否仍在跟进；无进展就关闭或重排')
      }
    }
    // 停滞（仅线下任务有 lastActivityAt；禅道条目 MVP 不含此项）
    if (ctx.source === 'offline' && ctx.lastActivityAt) {
      const lastDate = dateOnly(ctx.lastActivityAt)
      if (lastDate) {
        const days = diffDays(today, lastDate)
        if (Number.isFinite(days) && days >= cfg.stalledDays) {
          add('stalled', 'low', cfg.weights.stalled, `已停滞 ${days} 天`, '更新进度或说明阻塞')
        }
      }
    }
    // 进度滞后：剩余工时 > 剩余自然日 × 每日工时（锚定 due，最具体）
    let progressLagFired = false
    if (due && due >= today && due !== '' && ctx.left != null && Number.isFinite(Number(ctx.left))) {
      const remainDays = diffDays(due, today)
      if (Number.isFinite(remainDays) && remainDays >= 0) {
        const available = Math.max(0, remainDays) * cfg.dailyHours
        const left = Number(ctx.left)
        if (left > available) {
          progressLagFired = true
          add(
            'progress_lag', 'medium', cfg.weights.progressLag,
            `剩余 ${left}h 大于可用 ${Math.round(available)}h`,
            '缩减范围、加人或改期',
          )
        }
      }
    }
    // 节奏滞后：开工已久，但进度明显落后于"时间进度"。
    //
    // 这是 progress_lag 补不上的那一半：progress_lag 必须锚定 due，
    // 而没有 due 的任务以前**完全不做滞后判断**（`due &&` 直接挡掉）。
    // 这里改用开工日 + 预计工时推算应有的进度，因此无 due 也能判。
    //
    // 与 progress_lag 互斥（progressLagFired 时不重复计）：两者都在描述
    // "落后"这同一件事，同时命中会把同一次滑期罚两遍、并且给出两条读起来
    // 重复的理由。due 在场时以 progress_lag 为准（它更具体）。
    if (
      !progressLagFired &&
      ctx.source === 'offline' &&
      ctx.startedAt &&
      ctx.estimate != null &&
      Number.isFinite(Number(ctx.estimate)) &&
      Number(ctx.estimate) > 0
    ) {
      const startedDay = dateOnly(ctx.startedAt)
      const elapsed = startedDay ? diffDays(today, startedDay) : Number.NaN
      // 同一天开工不判：否则新建即报"滞后"。
      if (Number.isFinite(elapsed) && elapsed > cfg.paceMinDays) {
        const plannedDays = Math.max(1, Number(ctx.estimate) / cfg.dailyHours)
        const expected = Math.min(100, (elapsed / plannedDays) * 100)
        const actual = Number(ctx.progress ?? 0)
        const gap = expected - actual
        if (gap >= cfg.progressLagRatio * 100) {
          add(
            'pace_lag', 'medium', cfg.weights.paceLag,
            `开工 ${elapsed} 天，进度 ${actual}% 低于应有 ${Math.round(expected)}%`,
            '说明卡点、拆小任务或调整预计工时',
          )
        }
      }
    }
    // 周期过长：从开工算起拖得太久（只看绝对时长，不看进度快慢）。
    if (ctx.source === 'offline' && ctx.startedAt) {
      const startedDay = dateOnly(ctx.startedAt)
      const elapsed = startedDay ? diffDays(today, startedDay) : Number.NaN
      if (Number.isFinite(elapsed) && elapsed >= cfg.longRunningDays) {
        add(
          'long_running', 'low', cfg.weights.longRunning,
          `已开工 ${elapsed} 天仍未完成`,
          '确认是否仍要做；必要时关闭或重排',
        )
      }
    }
    // 阻塞
    if (ctx.blocked === true || ctx.status === 'blocked') {
      add('blocked', 'high', cfg.weights.blocked, '被阻塞', '先解阻塞，再排期')
    }
  }

  // 优先级倍率：**只在已有规则命中时生效**——score 为 0 时保持 0，
  // 绝不因为"这是个 P0"就凭空造出风险（那会让所有高优先级条目永久飘红）。
  let finalScore = score
  if (score > 0) {
    const priority = Number(ctx.priority)
    const multiplier = Number.isFinite(priority) ? cfg.priorityMultipliers[priority] : undefined
    if (multiplier !== undefined) {
      finalScore = Math.min(100, Math.round(score * multiplier))
      // 倍率不等于 1 时，在首个理由上标注，避免"分数变了但看不出为什么"。
      if (multiplier !== 1 && reasons.length > 0) {
        reasons[0] = { ...reasons[0], multiplier }
      }
    }
  }

  const level =
    finalScore >= cfg.thresholds.high
      ? 'high'
      : finalScore >= cfg.thresholds.medium
        ? 'medium'
        : finalScore > 0
          ? 'low'
          : 'none'
  return { level, score: finalScore, reasons }
}

/**
 * 风险规则 code → i18n 字典键名。
 *
 * 引擎内部用 snake_case（`due_soon` / `progress_lag` / `pace_lag` / `long_running`），
 * 因为这些是**规则的标识**，与 `DEFAULT_RISK_CONFIG.weights` 的键一一对应。
 * 但界面字典的键是 camelCase（`risk.rule.dueSoon` / `risk.rule.progressLag` …），
 * 而渲染处直接拼 `t(\`risk.rule.${code}\`)` —— 不加转换就会查不到键。
 *
 * 宿主 locale 服务在缺键时的行为是**显示键名本身**（见其 bind 文档：
 * "before showing the key itself"），所以用户会看到字面量 `risk.rule.due_soon`。
 *
 * 这个转换放在引擎侧而不是渲染处：code 是引擎的对外契约，
 * 键名映射规则也应由它给出，避免每个消费方各自实现一套（或像修复前那样，谁都没实现）。
 *
 * @param {string} code - 规则 code（snake_case）。
 * @returns {string} i18n 字典键名（camelCase）；未知 code 原样返回。
 */
export function ruleKey(code) {
  const text = String(code ?? '')
  if (text === '') return ''
  // snake_case → camelCase：下划线后的字母大写，其余小写（首个字符保持原样）。
  const known = {
    overdue: 'overdue',
    due_soon: 'dueSoon',
    stalled: 'stalled',
    blocked: 'blocked',
    progress_lag: 'progressLag',
    pace_lag: 'paceLag',
    long_running: 'longRunning',
    aging: 'aging',
  }
  // 显式表优先：规则集是封闭的，用表比正则更不容易出错，也便于将来增删规则时一眼看全。
  return known[text] ?? text
}

/**
 * 汇总一组已评估工作项的风险计数（同一条可计入多类）。
 * @param {Array<{ risk: { level: string, reasons: Array<{ code: string }> } }>} items
 * @returns {{ total: number, high: number, medium: number, low: number, overdue: number, dueSoon: number, stalled: number, blocked: number, progressLag: number, paceLag: number, longRunning: number }}
 */
export function computeSummary(items = []) {
  const counts = {
    total: items.length,
    high: 0, medium: 0, low: 0,
    overdue: 0, dueSoon: 0, stalled: 0, blocked: 0, progressLag: 0, paceLag: 0, longRunning: 0, aging: 0,
  }
  for (const item of items) {
    const risk = item.risk ?? {}
    if (risk.level === 'high') counts.high += 1
    else if (risk.level === 'medium') counts.medium += 1
    else if (risk.level === 'low') counts.low += 1
    for (const reason of risk.reasons ?? []) {
      if (reason.code === 'overdue') counts.overdue += 1
      else if (reason.code === 'due_soon') counts.dueSoon += 1
      else if (reason.code === 'stalled') counts.stalled += 1
      else if (reason.code === 'blocked') counts.blocked += 1
      else if (reason.code === 'progress_lag') counts.progressLag += 1
      else if (reason.code === 'pace_lag') counts.paceLag += 1
      else if (reason.code === 'long_running') counts.longRunning += 1
      else if (reason.code === 'aging') counts.aging += 1
    }
  }
  return counts
}

/**
 * 按"风险等级 → 截止日(空最后) → 优先级"排序（返回新数组）。
 * @param {Array<object>} items - 已含 risk 的工作项。
 */
export function sortByRisk(items = []) {
  return [...items].sort((left, right) => {
    const lr = LEVEL_RANK[left.risk?.level] ?? 0
    const rr = LEVEL_RANK[right.risk?.level] ?? 0
    if (lr !== rr) return rr - lr
    const ld = dayMs(left.due) || Number.MAX_SAFE_INTEGER
    const rd = dayMs(right.due) || Number.MAX_SAFE_INTEGER
    if (ld !== rd) return ld - rd
    const lp = Number(left.priority ?? 99)
    const rp = Number(right.priority ?? 99)
    return lp - rp
  })
}