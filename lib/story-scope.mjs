/**
 * 需求参与口径（全生命周期跟踪）——纯函数，便于单测。
 *
 * ## 为什么单独抽出来
 *
 * 「我参与的需求」这件事在禅道上有两个来源，可靠性完全不同：
 *
 *   1. **当前字段**（assignedTo / openedBy / reviewer / reviewedBy / closedBy）：
 *      便宜，但会被后续操作覆盖。
 *   2. **动作历史**（actions）：准确，能识别"我转派给别人"这类已从字段消失的参与，
 *      但必须逐条查详情，成本高（实测单条约 54ms，未关闭池 1087 条 ≈ 60s）。
 *
 * 用户已明确：**转派后仍要跟踪到关闭**。而实测证明"转派出去的需求"
 * 在所有当前字段里都可能找不到我（13/13 全丢）。所以流程必须是：
 *
 *   字段筛出**候选** → 只对候选查动作历史**确认** → 结果写**本地台账**（只增不删）
 *
 * 之后每次打开只需「台账 ∪ 当前字段」，不再重扫历史；台账负责记住
 * "我曾经参与过，即使现在字段里没有我"。
 */

/**
 * 「我参与的」维度定义。
 *
 * 每个维度都能用 `isOwnedBy(story[field], account)` 判定。顺序即展示优先级。
 * 注意 `reviewer`（待评审人，当前值）与 `reviewedBy`（已评审人，累积列表）
 * 语义不同，不能合并成一个。
 */
export const STORY_DIMENSIONS = [
  { field: 'openedBy', label: '我创建' },
  { field: 'assignedTo', label: '指派给我' },
  { field: 'reviewer', label: '待我评审' },
  { field: 'reviewedBy', label: '我评审过' },
  { field: 'closedBy', label: '我关闭' },
  { field: 'lastEditedBy', label: '我最后编辑' },
]

/**
 * 命中的维度列表。
 * @param {object} story - 禅道需求（原始或已归一化）。
 * @param {string} account - 当前账号。
 * @param {(value: unknown, account: string) => boolean} isOwned - 归属判定（需支持数组）。
 * @returns {string[]} 命中的维度 field 名。
 */
export function matchedDimensions(story, account, isOwned) {
  const hit = []
  for (const dimension of STORY_DIMENSIONS) {
    if (isOwned(story?.[dimension.field], account)) hit.push(dimension.field)
  }
  return hit
}

/**
 * 动作历史里是否存在"我"（任意动作）。
 *
 * `actor` 是执行人账号。转派在禅道里就是 `action=assigned`，其 `actor` 就是我，
 * `extra` 是新处理人——所以"我转派过"能被这里捕获，即使 `assignedTo` 早已是别人。
 *
 * @param {Array<object>} actions - 归一化或原始的动作列表。
 * @param {string} account - 当前账号。
 * @returns {{ mine: boolean, assignedByMe: boolean }} 是否参与过 / 是否转派过。
 */
export function actionInvolvement(actions, account) {
  const who = String(account ?? '').trim()
  if (who === '') return { mine: false, assignedByMe: false }
  let mine = false
  let assignedByMe = false
  for (const action of Array.isArray(actions) ? actions : []) {
    if (String(action?.actor ?? '').trim() !== who) continue
    mine = true
    // 禅道的动作码实测是 `assigned`（不是 assign）。
    if (String(action?.action ?? '') === 'assigned') assignedByMe = true
  }
  return { mine, assignedByMe }
}

/**
 * 需求当前处于生命周期的哪个阶段（用于展示"直到关闭"的完整链路）。
 *
 * 禅道需求状态实测取值：draft / reviewing / active / changing / closed
 * （另有 stage 表示研发阶段，这里只看主状态，避免把"阶段"误当"生命周期"）。
 *
 * @param {string} status - 禅道需求状态。
 * @returns {{ phase: 'draft'|'review'|'active'|'changing'|'closed'|'unknown', closed: boolean }} 阶段。
 */
export function lifecyclePhase(status) {
  const value = String(status ?? '')
  switch (value) {
    case 'draft':
      return { phase: 'draft', closed: false }
    case 'reviewing':
      return { phase: 'review', closed: false }
    case 'active':
      return { phase: 'active', closed: false }
    case 'changing':
      return { phase: 'changing', closed: false }
    case 'closed':
      return { phase: 'closed', closed: true }
    default:
      return { phase: 'unknown', closed: false }
  }
}

/**
 * 这条需求是否**还需要我处理**（即"待办"语义，与"我参与过"区分开）。
 *
 * 口径（用户确认）：「未关闭」视图只显示还需要我处理的，
 * 我转派出去（`assignedTo` 已是别人）的收进「全部」里。
 *
 * 判定规则：**未关闭** 且满足其一：
 *   - `assignedTo` 是我 —— 当前处理人，必须我做；
 *   - `reviewer` 含我 —— 我是待评审人，欠一次评审（禅道该字段即"待评审人"）。
 *
 * 以下**都不算**需要我处理（它们只说明"我参与过"，不是我的待办）：
 *   - `openedBy` 是我但已指派给别人 → 我已把球传出去（正是"转派"的结果）；
 *   - `reviewedBy` 含我 → 我已经评审完了；
 *   - `lastEditedBy` 是我 → 只是历史痕迹；
 *   - `closedBy` 是我 → 已经关闭。
 *
 * @param {object} story - 需求（原始或归一化）。
 * @param {string} account - 当前账号。
 * @param {(value: unknown, account: string) => boolean} isOwned - 归属判定（需支持数组）。
 * @returns {boolean} 是否需要我处理。
 */
export function needsMyAction(story, account, isOwned) {
  if (lifecyclePhase(story?.status).closed) return false
  if (isOwned(story?.assignedTo, account)) return true
  if (isOwned(story?.reviewer, account)) return true
  return false
}

/**
 * 这条需求是否**已经不需要我处理但仍在追踪**（转派出去 / 我已完成我的部分）。
 * 界面据此把它归到「全部」，而不是「待我处理」。
 *
 * @param {object} story - 需求。
 * @param {string} account - 当前账号。
 * @param {(value: unknown, account: string) => boolean} isOwned - 归属判定。
 * @returns {boolean} 是否属于"我参与过、但不需我处理"。
 */
export function isDelegatedAway(story, account, isOwned) {
  if (needsMyAction(story, account, isOwned)) return false
  return true
}

/**
 * 合并「台账」与「当前字段命中」，得到最终的我参与的需求 id 集合。
 *
 * 口径（用户确认）：
 *   - **严格按创建人**：`openedBy` 必须真的等于当前账号，不看 assignedbyme 之类的
 *     服务端视图（实测 `assignedbyme` 语义是"我最后编辑的"，与"我创建的"不符）。
 *   - **纳入评审维度**：`reviewer` / `reviewedBy` 都算参与。
 *   - **全生命周期**：不按状态过滤，已关闭的也要留（否则"跟踪到关闭"无从谈起）。
 *
 * @param {object} input - { account, stories, ledger, isOwned, actionResults, scopeRows }。
 * @returns {{ entries: Map<number, object>, scanned: number, fromLedger: number, fromField: number, fromAction: number, fromScope: number }} 合并结果。
 */
export function buildParticipation(input) {
  const { account, stories, ledger, isOwned, actionResults, scopeRows } = input
  const who = String(account ?? '').trim()
  /** @type {Map<number, object>} */
  const entries = new Map()
  if (who === '') return { entries, scanned: 0, fromLedger: 0, fromField: 0, fromAction: 0, fromScope: 0 }

  // 1) 当前字段命中：最便宜的一层。
  let fromField = 0
  for (const story of Array.isArray(stories) ? stories : []) {
    const id = Number(story?.id ?? 0)
    if (id <= 0) continue
    const dimensions = matchedDimensions(story, who, isOwned)
    if (dimensions.length === 0) continue
    fromField += 1
    entries.set(id, {
      id,
      reason: 'field',
      dimensions: dimensions.join(','),
      status: String(story?.status ?? ''),
      title: String(story?.title ?? ''),
    })
  }

  // 2) 动作历史确认：能捞回"转派出去、字段里已经没有我"的需求。
  let fromAction = 0
  for (const [key, value] of Object.entries(actionResults ?? {})) {
    const id = Number(key)
    if (!Number.isFinite(id) || id <= 0) continue
    if (value?.mine !== true) continue
    fromAction += 1
    const previous = entries.get(id)
    const dimensions = new Set(previous ? String(previous.dimensions).split(',').filter(Boolean) : [])
    if (value.assignedByMe === true) dimensions.add('assigned')
    entries.set(id, {
      id,
      // action 比 field 更权威：字段会被覆盖，历史不会。
      reason: 'action',
      dimensions: [...dimensions].join(','),
      // 动作结果不携带状态时保留字段层拿到的状态。
      status: String(previous?.status ?? value?.status ?? ''),
      title: String(previous?.title ?? value?.title ?? ''),
    })
  }

  // 3) 本地台账：曾经确认过的一律保留（含已关闭），这是"不被覆盖"的兜底。
  let fromLedger = 0
  for (const row of Array.isArray(ledger) ? ledger : []) {
    const id = Number(row?.id ?? 0)
    if (id <= 0) continue
    fromLedger += 1
    const previous = entries.get(id)
    const dimensions = new Set(previous ? String(previous.dimensions).split(',').filter(Boolean) : [])
    for (const part of String(row?.dimensions ?? '').split(',')) if (part.trim() !== '') dimensions.add(part.trim())
    entries.set(id, {
      id,
      // 台账里 reason=action 的说明"当年是靠动作历史确认的"，保留这个更强的来源。
      reason: previous?.reason === 'action' || row?.reason === 'action' ? 'action' : (previous?.reason ?? row?.reason ?? 'ledger'),
      dimensions: [...dimensions].join(','),
      status: String(previous?.status ?? row?.lastStatus ?? ''),
      title: String(previous?.title ?? ''),
      fromLedger: true,
    })
  }

  /**
   * 4) 服务端 `assignedBy` 作用域（P2-1 / 批次 5）：**最权威**的一层。
   *
   * 为什么它比前三层都强：前两层分别依赖"当前字段"和"动作历史增量"，
   * 而实测有一批需求在被转派后对方编辑、再由第三人关闭，
   * 其 `assignedTo`/`lastEditedBy`/`closedBy` **全部被覆盖**，
   * `/my/dynamic` 又只能增量捕获窗口内的动作——两者都够不着。
   * 服务端按 `assignedBy` 直接查，**不受这些覆盖影响**。
   *
   * 另外它还顺带解决了"只有 id 没有标题"的问题：作用域端点返回的是**完整行**
   * （含 title/status），所以这里能直接补上，不必再逐条打详情接口。
   *
   * 放最后是为了让它能覆盖前面记下的状态/标题（它最新、最全），
   * 但**不降级**已确认的来源：reason 只升不降。
   */
  let fromScope = 0
  for (const row of Array.isArray(scopeRows) ? scopeRows : []) {
    const id = Number(row?.id ?? 0)
    if (id <= 0) continue
    fromScope += 1
    const previous = entries.get(id)
    const dimensions = new Set(previous ? String(previous.dimensions).split(',').filter(Boolean) : [])
    dimensions.add('assigned')
    entries.set(id, {
      id,
      // 服务端权威命中：标成 action（同一语义"我确实参与过"），
      // 不新增 reason 取值以免下游 toLedgerEntries 的二分判断漏掉它。
      reason: 'action',
      dimensions: [...dimensions].join(','),
      // 完整行带来的状态/标题优先（比台账里可能过期的 lastStatus 新）。
      status: String(row?.status ?? previous?.status ?? ''),
      title: String(row?.title ?? previous?.title ?? ''),
      fromScope: true,
    })
  }

  return {
    entries,
    scanned: Array.isArray(stories) ? stories.length : 0,
    fromLedger,
    fromField,
    fromAction,
    fromScope,
  }
}

/**
 * 台账增量：从合并结果里挑出需要写库的条目。
 * @param {Map<number, object>} entries - buildParticipation 的结果。
 * @returns {Array<object>} 可直接交给 store.recordStoryParticipation 的条目。
 */
export function toLedgerEntries(entries) {
  const out = []
  for (const entry of entries?.values?.() ?? []) {
    out.push({
      id: entry.id,
      reason: entry.reason === 'action' ? 'action' : 'field',
      dimensions: String(entry.dimensions ?? ''),
      status: String(entry.status ?? ''),
    })
  }
  return out
}
