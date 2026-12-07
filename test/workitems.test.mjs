/**
 * 工作项归一化与合并单元测试。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  offlineToWorkItem,
  zentaoToWorkItem,
  zentaoStoryToWorkItem,
  buildWorkbench,
  paginateWithCounts,
  offlineStatusText,
  offlinePriorityText,
} from '../lib/workitems.mjs'
import { DEFAULT_RISK_CONFIG as CFG } from '../lib/risk.mjs'

const NOW = new Date(2026, 10, 24, 10, 0, 0)
const sampleBug = {
  id: 123,
  title: '登录失败',
  status: 'active',
  statusText: '激活',
  ownerName: '张三',
  deadline: '2026-11-20',
  pri: 1,
  priText: 'P1 紧急',
}
const sampleTask = {
  id: 45,
  name: '支付回归',
  status: 'doing',
  statusText: '进行中',
  assignedToName: '李四',
  deadline: '2026-11-25',
  progress: 60,
  pri: 2,
  priText: 'P2 高',
  estimate: 12,
  consumed: 9,
  left: 3, // 明天到期可用 1×6h，3 ≤ 6 不触发进度滞后 → 只 due_soon
}
const sampleOffline = {
  id: 'off_x',
  title: '回归用例补充',
  status: 'doing',
  progress: 60,
  priority: 'P2',
  owner: '张三',
  due: '2026-11-27',
  estimateHours: 8,
  consumedHours: 4,
  tags: ['回归'],
  links: [],
  createdAt: '2026-11-24T09:00:00+08:00',
  updatedAt: '2026-11-24T16:00:00+08:00',
  lastActivityAt: '2026-11-24T16:00:00+08:00',
}

test('zentaoToWorkItem：bug 归一化', () => {
  const item = zentaoToWorkItem(sampleBug, { now: NOW, riskConfig: CFG })
  assert.equal(item.key, 'zentao:bug:123')
  assert.equal(item.kind, 'bug')
  assert.equal(item.progress, null)
  assert.equal(item.owner, '张三')
  assert.equal(item.risk.level, 'high')
  assert.equal(item.risk.reasons[0].code, 'overdue')
})

test('zentaoToWorkItem：task 归一化（按 progress 字段区分）', () => {
  const item = zentaoToWorkItem(sampleTask, { now: NOW, riskConfig: CFG })
  assert.equal(item.kind, 'task')
  assert.equal(item.progress, 60)
  assert.equal(item.estimate, 12)
  assert.equal(item.consumed, 9)
  // 11-25 到期（1 天后）→ due_soon medium
  assert.equal(item.risk.level, 'medium')
})

test('offlineToWorkItem：状态中文 + 优先级 + 停滞风险', () => {
  const item = offlineToWorkItem({ ...sampleOffline, lastActivityAt: '2026-11-18T00:00:00+08:00' }, { now: NOW, riskConfig: CFG })
  assert.equal(item.source, 'offline')
  assert.equal(item.statusText, '进行中')
  // dueSoonDays 已放宽到 7：11-27 到期（3 天内）会命中 due_soon。
  // 叠加 6 天停滞(stalled 35) → 45+35=80，再乘 pri=2 倍率 1.15 → 92 high。
  assert.ok(item.risk.reasons.some((r) => r.code === 'stalled'))
  assert.ok(item.risk.reasons.some((r) => r.code === 'due_soon'))
  assert.equal(item.risk.level, 'high')
})

test('offline blocked → high', () => {
  const item = offlineToWorkItem({ ...sampleOffline, status: 'blocked' }, { now: NOW, riskConfig: CFG })
  assert.equal(item.risk.level, 'high')
})

test('offline done 无风险', () => {
  const item = offlineToWorkItem({ ...sampleOffline, status: 'done', progress: 100 }, { now: NOW, riskConfig: CFG })
  assert.equal(item.risk.level, 'none')
})

test('buildWorkbench 合并+排序+summary', () => {
  const offline = [
    { ...sampleOffline, id: 'off_b', due: '2026-11-27', lastActivityAt: NOW.toISOString() }, // 正常 → none
  ]
  const { items, summary, warnings } = buildWorkbench(
    {
      zentao: { bugs: [sampleBug], tasks: [sampleTask] },
      offline,
    },
    { now: NOW, riskConfig: CFG },
  )
  // 排序 high(逾期 bug) 在前，然后 medium(任务 due_soon / 停滞)
  assert.equal(items[0].key, 'zentao:bug:123')
  assert.equal(items.length, 3)
  assert.ok(summary.total === 3)
  assert.ok(summary.high >= 1)
  assert.equal(warnings.length, 0)
})

test('需求（story）归一化并带风险', () => {
  const story = {
    id: 11001,
    title: '两级接口上报文件优化',
    status: 'active',
    statusText: '激活',
    stage: 'projected',
    stageText: '已立项',
    ownerName: '张三',
    deadline: '2026-11-26', // 2 天内到期
    pri: 3,
    priText: 'P3 中',
    estimate: 0,
  }
  const item = zentaoStoryToWorkItem(story, { now: NOW, riskConfig: CFG })
  assert.equal(item.kind, 'story')
  assert.equal(item.key, 'zentao:story:11001')
  assert.equal(item.due, '2026-11-26')
  assert.equal(item.stageText, '已立项')
  assert.equal(item.risk.level, 'medium')
  assert.ok(item.risk.reasons.some((r) => r.code === 'due_soon'))
})

test('buildWorkbench 包含需求', () => {
  const story = {
    id: 7,
    title: '需求A',
    status: 'active',
    statusText: '激活',
    ownerName: '李四',
    deadline: '2026-11-25',
    pri: 2,
  }
  const { items, summary } = buildWorkbench(
    { zentao: { bugs: [], tasks: [], stories: [story] }, offline: [] },
    { now: NOW, riskConfig: CFG },
  )
  assert.equal(items.length, 1)
  assert.equal(items[0].kind, 'story')
  assert.equal(summary.total, 1)
  assert.ok(summary.medium >= 1)
})

test('buildWorkbench：禅道失败降级为仅线下 + warning', () => {
  const offline = [sampleOffline]
  const { items, warnings } = buildWorkbench(
    { zentao: null, zentaoWarning: '禅道连接失败：timeout', offline },
    { now: NOW, riskConfig: CFG },
  )
  assert.equal(items.length, 1)
  assert.equal(items[0].source, 'offline')
  assert.equal(warnings.length, 1)
})

test('buildWorkbench：空数据', () => {
  const { items, summary } = buildWorkbench({ zentao: { bugs: [], tasks: [] }, offline: [] }, { now: NOW, riskConfig: CFG })
  assert.equal(items.length, 0)
  assert.equal(summary.total, 0)
})

test('offlineStatusText / offlinePriorityText', () => {
  assert.equal(offlineStatusText('todo'), '待办')
  assert.equal(offlineStatusText('blocked'), '阻塞')
  assert.equal(offlinePriorityText('P1'), 'P1 高')
  assert.equal(offlinePriorityText('P3'), 'P3 低')
})

// ---------- paginateWithCounts：total / shown / truncated / counts 口径 ----------

const mkItems = (levels) => levels.map((level, i) => ({ key: `k${i}`, due: '', risk: { level, score: 0, reasons: [] } }))

test('paginateWithCounts：total 是全量、不受 limit 影响（曾经的 bug）', () => {
  const items = mkItems(['high', 'medium', 'medium', 'low', 'none'])
  // 真机现象：旧实现用 slice 后的长度当 total，limit 一变 total 就变。
  for (const limit of [1, 2, 3, 100]) {
    const page = paginateWithCounts(items, limit)
    assert.equal(page.total, 5, `limit=${limit} 时 total 必须恒为全量 5`)
  }
  assert.equal(paginateWithCounts(items, 2).shown, 2)
  assert.equal(paginateWithCounts(items, 100).shown, 5)
})

test('paginateWithCounts：truncated 正确反映是否被截断', () => {
  const items = mkItems(['high', 'medium', 'medium'])
  assert.equal(paginateWithCounts(items, 3).truncated, false)
  assert.equal(paginateWithCounts(items, 2).truncated, true)
  assert.equal(paginateWithCounts(items, 100).truncated, false)
})

test('paginateWithCounts：counts 对全量汇总，且 counts.total === total', () => {
  const items = mkItems(['high', 'medium', 'low', 'none', 'none'])
  const page = paginateWithCounts(items, 1)
  assert.equal(page.counts.total, 5, 'counts 必须覆盖全量，而不是只覆盖返回的那 1 条')
  assert.equal(page.counts.total, page.total)
  assert.equal(page.counts.high, 1)
  assert.equal(page.counts.medium, 1)
  assert.equal(page.counts.low, 1)
})

test('paginateWithCounts：空输入与 limit=0 的边界', () => {
  assert.deepEqual(paginateWithCounts([], 10).list, [])
  assert.equal(paginateWithCounts([], 10).total, 0)
  assert.equal(paginateWithCounts([], 10).truncated, false)
  // limit=0 时不应返回任何条目，但 total 仍如实反映命中量。
  const zero = paginateWithCounts(mkItems(['high', 'high']), 0)
  assert.equal(zero.shown, 0)
  assert.equal(zero.total, 2)
  assert.equal(zero.truncated, true)
})

test('paginateWithCounts：不做排序、不改动入参', () => {
  const items = mkItems(['medium', 'high'])
  const snapshot = JSON.parse(JSON.stringify(items))
  const page = paginateWithCounts(items, 10)
  assert.deepEqual(items, snapshot, '不应改动调用方的数组')
  assert.deepEqual(page.list.map((x) => x.key), ['k0', 'k1'], '应保持传入顺序（排序由 sortByRisk 负责）')
})