/**
 * 风险引擎单元测试。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assessRisk,
  computeSummary,
  sortByRisk,
  normalizeRiskConfig,
  dateOnly,
  diffDays,
  isDone,
  DEFAULT_RISK_CONFIG as CFG,
} from '../lib/risk.mjs'

/** 固定评估时点：2026-11-24。 */
const NOW = new Date(2026, 10, 24, 10, 0, 0)

test('dateOnly / diffDays', () => {
  assert.equal(dateOnly('2026-11-24T09:00:00+08:00'), '2026-11-24')
  assert.equal(dateOnly(new Date(2026, 10, 24)), '2026-11-24')
  assert.equal(dateOnly('garbage'), '')
  assert.equal(diffDays('2026-11-27', '2026-11-24'), 3)
  assert.equal(diffDays('2026-11-24', '2026-11-24'), 0)
  assert.equal(diffDays('', '2026-11-24'), Number.NaN)
})

test('isDone', () => {
  assert.equal(isDone('done'), true)
  assert.equal(isDone('closed'), true)
  assert.equal(isDone('doing'), false)
})

test('逾期：due < 今天 → overdue 原因（基准分 65，梯度递增）', () => {
  const result = assessRisk({ status: 'doing', due: '2026-11-20' }, NOW, CFG)
  // 逾期 4 天：未达 +5 档（需 8 天），故为基准分 65 → medium
  assert.equal(result.score, 65)
  assert.equal(result.level, 'medium')
  assert.ok(result.reasons.some((r) => r.code === 'overdue' && r.text.includes('逾期')))
})

test('逾期梯度：逾期越久分越高（旧实现 1 天与 330 天同为 80）', () => {
  const short = assessRisk({ status: 'doing', due: '2026-11-20' }, NOW, CFG) // 4 天
  const mid = assessRisk({ status: 'doing', due: '2026-11-10' }, NOW, CFG) // 14 天
  const long = assessRisk({ status: 'doing', due: '2026-09-01' }, NOW, CFG) // 84 天
  assert.ok(short.score < mid.score, `${short.score} < ${mid.score}`)
  assert.ok(mid.score < long.score, `${mid.score} < ${long.score}`)
  assert.equal(short.level, 'medium', '逾期 4 天还不够 high')
  assert.equal(mid.level, 'high', '逾期 14 天应进 high')
  assert.equal(long.score, 100, '长期逾期封顶 100')
})

test('今天到期 → medium + due_soon', () => {
  const result = assessRisk({ status: 'doing', due: '2026-11-24' }, NOW, CFG)
  assert.equal(result.level, 'medium')
  assert.equal(result.score, 45)
  assert.ok(result.reasons.some((r) => r.code === 'due_soon'))
})

test('临近到期：窗口内告警、窗口外不告警（dueSoonDays 已标定为 7）', () => {
  // NOW = 2026-11-24。窗口 7 天：11-25..12-01 命中。
  const near = assessRisk({ status: 'doing', due: '2026-11-26' }, NOW, CFG)
  assert.equal(near.level, 'medium')
  assert.equal(near.score, 45)
  // 9 天后（12-03）应落在窗口外
  const far = assessRisk({ status: 'doing', due: '2026-12-03' }, NOW, CFG)
  assert.equal(far.level, 'none')
  assert.equal(far.score, 0)
})

test('dueSoonDays 边界：正好第 7 天命中，第 8 天不命中', () => {
  assert.ok(assessRisk({ status: 'doing', due: '2026-12-01' }, NOW, CFG).reasons.some((r) => r.code === 'due_soon'))
  assert.ok(!assessRisk({ status: 'doing', due: '2026-12-02' }, NOW, CFG).reasons.some((r) => r.code === 'due_soon'))
})

test('到期当天 → "今天到期"（不是"0 天内到期"）', () => {
  const r = assessRisk({ status: 'doing', due: '2026-11-24' }, NOW, CFG)
  const hit = r.reasons.find((x) => x.code === 'due_soon')
  assert.equal(hit.text, '今天到期')
})

test('dueSoonDays 可配置：改 5 后 3 天后也告警', () => {
  const config = { ...CFG, dueSoonDays: 5 }
  const far = assessRisk({ status: 'doing', due: '2026-11-27' }, NOW, config)
  assert.equal(far.level, 'medium')
})

test('停滞：线下任务 3 天无活动 → low', () => {
  const result = assessRisk(
    { source: 'offline', status: 'doing', lastActivityAt: '2026-11-20T08:00:00+08:00' },
    NOW,
    CFG,
  )
  assert.equal(result.level, 'low')
  assert.equal(result.score, 35)
  assert.ok(result.reasons.some((r) => r.code === 'stalled'))
})

test('停滞边界：2 天不告警；stalledDays 可配', () => {
  const two = assessRisk(
    { source: 'offline', status: 'doing', lastActivityAt: '2026-11-22T08:00:00+08:00' },
    NOW,
    CFG,
  )
  assert.equal(two.level, 'none')
  const config = { ...CFG, stalledDays: 1 }
  const one = assessRisk(
    { source: 'offline', status: 'doing', lastActivityAt: '2026-11-22T08:00:00+08:00' },
    NOW,
    config,
  )
  assert.equal(one.level, 'low')
})

test('禅道条目无 lastActivityAt 不判停滞', () => {
  const result = assessRisk({ source: 'zentao', status: 'doing' }, NOW, CFG)
  assert.equal(result.level, 'none')
})

test('进度滞后：剩余工时 > 剩余自然日 × dailyHours', () => {
  // 2026-11-24 → 11-27 = 3 天 × 6h = 18h 可用，剩余 20h → 滞后。
  // 注：dueSoonDays=7 时 due=11-27 也会命中 due_soon，两条叠加后为 high。
  const lag = assessRisk({ status: 'doing', due: '2026-11-27', left: 20 }, NOW, CFG)
  assert.equal(lag.level, 'high', 'due_soon(45) + progress_lag(55) 叠加')
  assert.ok(lag.reasons.some((r) => r.code === 'progress_lag'))
  assert.ok(lag.reasons.some((r) => r.code === 'due_soon'))
  // 用窗口外的 due 单独验证 progress_lag 判定，避免 due_soon 干扰：
  // 12-02 剩 8 天（窗口外），8 天 × 6h = 48h 可用，剩余 50h 仍滞后。
  const lagOnly = assessRisk({ status: 'doing', due: '2026-12-02', left: 50 }, NOW, CFG)
  assert.equal(lagOnly.level, 'medium')
  assert.deepEqual(lagOnly.reasons.map((r) => r.code), ['progress_lag'])
  // 剩余 16h ≤ 18h → 不判滞后（此时只有 due_soon，不应用 progress_lag）。
  const ok = assessRisk({ status: 'doing', due: '2026-11-27', left: 16 }, NOW, CFG)
  assert.ok(!ok.reasons.some((r) => r.code === 'progress_lag'))
})

test('dailyHours 可配：每日 12h 时不再判进度滞后', () => {
  // 12-02 在 due_soon 窗口外，可干净地只看 progress_lag。
  const config = { ...CFG, dailyHours: 12 }
  const result = assessRisk({ status: 'doing', due: '2026-12-02', left: 50 }, NOW, config)
  assert.equal(result.level, 'none')
  assert.deepEqual(result.reasons, [])
})

test('无 left（bug）不判进度滞后', () => {
  const result = assessRisk({ status: 'doing', due: '2026-11-25', left: null }, NOW, CFG)
  assert.equal(result.reasons.some((r) => r.code === 'progress_lag'), false)
})

test('阻塞标记 → high', () => {
  const result = assessRisk({ status: 'blocked' }, NOW, CFG)
  assert.equal(result.level, 'high')
  assert.ok(result.reasons.some((r) => r.code === 'blocked'))
})

test('多规则叠加封顶 100：逾期(80) + 停滞(35) = 100', () => {
  const result = assessRisk(
    { source: 'offline', status: 'doing', due: '2026-11-20', lastActivityAt: '2026-11-18T00:00:00+08:00' },
    NOW,
    CFG,
  )
  assert.equal(result.score, 100)
  assert.equal(result.level, 'high')
  assert.equal(result.reasons.length, 2)
})

test('done 一律 none 且无原因', () => {
  const result = assessRisk({ status: 'done', due: '2026-11-01' }, NOW, CFG)
  assert.equal(result.level, 'none')
  assert.equal(result.score, 0)
  assert.equal(result.reasons.length, 0)
})

test('权重 0 关闭规则', () => {
  const config = { ...CFG, weights: { ...CFG.weights, overdue: 0 } }
  const result = assessRisk({ status: 'doing', due: '2026-11-20' }, NOW, config)
  assert.equal(result.level, 'none')
})

test('权重 0 关闭梯度规则：逾期再久也不计分（曾经的 0+extra 漏洞）', () => {
  const config = { ...CFG, weights: { ...CFG.weights, overdue: 0 } }
  // 逾期 300 天：若实现写成 min(100, 0 + extra) 会得正分，规则关不掉。
  const result = assessRisk({ status: 'doing', due: '2026-01-01' }, NOW, config)
  assert.equal(result.score, 0, '基准分为 0 时必须整体为 0，不能再叠加档位')
  assert.equal(result.level, 'none')
})

test('权重 0 关闭 aging：存活再久也不计分（同类漏洞）', () => {
  const config = { ...CFG, weights: { ...CFG.weights, aging: 0 } }
  const result = assessRisk(
    { source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2026-01-01' },
    NOW, config,
  )
  assert.equal(result.score, 0)
  assert.equal(result.level, 'none')
})

test('无截止日不产生 due 类风险', () => {
  const result = assessRisk({ status: 'doing', due: '' }, NOW, CFG)
  assert.equal(result.level, 'none')
})

test('normalizeRiskConfig：非法配置拒绝 / 越界拒绝 / 非数字回退', () => {
  assert.throws(() => normalizeRiskConfig({ thresholds: { high: 40, medium: 50 } }), (e) => e.status === 400)
  assert.throws(() => normalizeRiskConfig({ dueSoonDays: 99 }), (e) => e.status === 400)
  assert.throws(() => normalizeRiskConfig({ dailyHours: 0 }), (e) => e.status === 400)
  // dueSoonDays 已标定为 7（旧值 2 在真实数据上命中 0/7）；非数字回退到新默认值。
  assert.equal(normalizeRiskConfig({ dueSoonDays: 'abc' }).dueSoonDays, CFG.dueSoonDays)
  assert.equal(CFG.dueSoonDays, 7)
})

test('computeSummary 计数（同一条可入多类）', () => {
  const items = [
    { risk: { level: 'high', reasons: [{ code: 'overdue' }, { code: 'blocked' }] } },
    { risk: { level: 'medium', reasons: [{ code: 'due_soon' }] } },
    { risk: { level: 'none', reasons: [] } },
  ]
  const summary = computeSummary(items)
  assert.deepEqual(summary, {
    total: 3, high: 1, medium: 1, low: 0,
    overdue: 1, dueSoon: 1, stalled: 0, blocked: 1, progressLag: 0, paceLag: 0, longRunning: 0, aging: 0,
  })
})

test('sortByRisk：high 在前 → due 升序 → 空 due 最后', () => {
  const items = [
    { key: 'a', due: '2026-11-30', risk: { level: 'low' } },
    { key: 'b', due: '', risk: { level: 'none' } },
    { key: 'c', due: '2026-11-25', risk: { level: 'high' } },
    { key: 'd', due: '2026-11-20', risk: { level: 'medium' } },
  ]
  const sorted = sortByRisk(items)
  assert.deepEqual(sorted.map((x) => x.key), ['c', 'd', 'a', 'b'])
})

// ---------- pace_lag / long_running：startedAt 带来的新能力 ----------

test('pace_lag：无 due 的任务也能判滞后（progress_lag 做不到的场景）', () => {
  // 开工 10 天、预计 12h（=2 天工作量）、进度只有 10%。
  // 时间进度 = 10/2 = 500% → 应远高于阈值。
  const risk = assessRisk(
    { source: 'offline', status: 'doing', due: '', startedAt: '2026-11-14', estimate: 12, consumed: 2, progress: 10 },
    NOW, CFG,
  )
  assert.ok(risk.reasons.some((r) => r.code === 'pace_lag'), '无 due 也应命中 pace_lag')
  assert.ok(!risk.reasons.some((r) => r.code === 'progress_lag'), '无 due 不应命中 progress_lag')
})

test('pace_lag：刚开工不误报（paceMinDays 观察窗）', () => {
  const risk = assessRisk(
    { source: 'offline', status: 'doing', startedAt: '2026-11-24', estimate: 40, consumed: 0, progress: 0 },
    NOW, CFG,
  )
  assert.ok(!risk.reasons.some((r) => r.code === 'pace_lag'), '当天开工不应报滞后')
})

test('pace_lag：进度跟得上时不报', () => {
  // 开工 3 天（> paceMinDays 2），预计 18h（=3 天），进度 90% → 领先。
  const risk = assessRisk(
    { source: 'offline', status: 'doing', startedAt: '2026-11-21', estimate: 18, consumed: 16, progress: 90 },
    NOW, CFG,
  )
  assert.ok(!risk.reasons.some((r) => r.code === 'pace_lag'), '进度正常不应报 pace_lag')
})

test('pace_lag 与 progress_lag 互斥：due 在场时只报 progress_lag', () => {
  // due 很紧 + 剩余工时装不下 + 同时开工已久 → 只应有 progress_lag，避免重复计罚。
  const risk = assessRisk(
    { source: 'offline', status: 'doing', due: '2026-11-25', startedAt: '2026-11-01', estimate: 40, consumed: 4, progress: 10, left: 36 },
    NOW, CFG,
  )
  const codes = risk.reasons.map((r) => r.code)
  assert.ok(codes.includes('progress_lag'), '应命中 progress_lag')
  assert.ok(!codes.includes('pace_lag'), 'progress_lag 已命中时不应再报 pace_lag')
})

test('pace_lag：无 startedAt 时完全不参与（NULL 必须容忍）', () => {
  const risk = assessRisk(
    { source: 'offline', status: 'doing', due: '', startedAt: '', estimate: 12, consumed: 0, progress: 0 },
    NOW, CFG,
  )
  assert.ok(!risk.reasons.some((r) => r.code === 'pace_lag' || r.code === 'long_running'))
})

test('long_running：开工超过阈值触发（与进度无关）', () => {
  const risk = assessRisk(
    { source: 'offline', status: 'doing', startedAt: '2026-11-01', estimate: 8, consumed: 7, progress: 90 },
    NOW, CFG,
  )
  const reason = risk.reasons.find((r) => r.code === 'long_running')
  assert.ok(reason, '开工 23 天应触发 long_running')
  assert.match(reason.text, /23 天/)
})

test('long_running：阈值内不触发', () => {
  const risk = assessRisk(
    { source: 'offline', status: 'doing', startedAt: '2026-11-20', estimate: 8, consumed: 2, progress: 40 },
    NOW, CFG,
  )
  assert.ok(!risk.reasons.some((r) => r.code === 'long_running'))
})

test('done 任务即使开工已久也无任何风险', () => {
  const risk = assessRisk(
    { source: 'offline', status: 'done', startedAt: '2026-01-01', estimate: 8, consumed: 8, progress: 100 },
    NOW, CFG,
  )
  assert.equal(risk.level, 'none')
  assert.equal(risk.reasons.length, 0)
})

test('新增规则权重可配置为 0 以关闭', () => {
  const config = normalizeRiskConfig({ weights: { paceLag: 0, longRunning: 0 } })
  const risk = assessRisk(
    { source: 'offline', status: 'doing', startedAt: '2026-01-01', estimate: 2, consumed: 0, progress: 0 },
    NOW, config,
  )
  assert.ok(!risk.reasons.some((r) => r.code === 'pace_lag' || r.code === 'long_running'))
})

test('normalizeRiskConfig：新参数越界拒绝、非数字回退', () => {
  assert.throws(() => normalizeRiskConfig({ paceMinDays: 99 }), (e) => e.status === 400)
  assert.throws(() => normalizeRiskConfig({ longRunningDays: 0 }), (e) => e.status === 400)
  assert.equal(normalizeRiskConfig({ paceMinDays: 'x' }).paceMinDays, CFG.paceMinDays)
  assert.equal(normalizeRiskConfig({}).longRunningDays, 14)
  assert.equal(normalizeRiskConfig({}).weights.paceLag, 40)
})

// ---------- P0：单一配置源（防止再次漂移） ----------

test('P0 回归：workbench-store 与 risk 的默认配置必须完全同一份', async () => {
  // 真机现象：两处各存一份 DEFAULT_RISK_CONFIG，给 risk.mjs 加了 paceMinDays 等
  // 新字段却忘了同步 store，导致 /risk-config 返回缺键（面板 4 个空输入框），
  // 且用户保存的新值被 store 的 normalizeRiskConfig 静默丢弃。
  const riskMod = await import('../lib/risk.mjs')
  const storeMod = await import('../lib/workbench-store.mjs')
  assert.deepEqual(
    storeMod.DEFAULT_RISK_CONFIG,
    riskMod.DEFAULT_RISK_CONFIG,
    '两个模块必须导出同一份默认配置',
  )
  assert.equal(
    storeMod.DEFAULT_RISK_CONFIG,
    riskMod.DEFAULT_RISK_CONFIG,
    '应当是同一个对象引用（单一来源），而不是内容相同的两份',
  )
})

test('P0 回归：新字段经 store 的规范化后必须存活（不被静默丢弃）', async () => {
  const storeMod = await import('../lib/workbench-store.mjs')
  const input = { paceMinDays: 5, longRunningDays: 21, agingDays: 10, weights: { paceLag: 44, aging: 60 } }
  const out = storeMod.normalizeRiskConfig(input)
  assert.equal(out.paceMinDays, 5)
  assert.equal(out.longRunningDays, 21)
  assert.equal(out.agingDays, 10)
  assert.equal(out.weights.paceLag, 44)
  assert.equal(out.weights.aging, 60)
})

// ---------- aging：基于真实数据标定的新规则 ----------

test('aging：仅缺陷、仅无截止日时触发', () => {
  const opened = '2026-11-01' // 23 天前
  const bug = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: opened }, NOW, CFG)
  assert.ok(bug.reasons.some((r) => r.code === 'aging'), '缺陷应命中 aging')
  // 需求不参与（其周期是月级，7 天阈值会命中 6/7 = 噪声）
  const story = assessRisk({ source: 'zentao', kind: 'story', status: 'active', due: '', openedAt: opened }, NOW, CFG)
  assert.ok(!story.reasons.some((r) => r.code === 'aging'))
  assert.equal(story.level, 'none')
  // 禅道 task 也不参与
  const task = assessRisk({ source: 'zentao', kind: 'task', status: 'active', due: '', openedAt: opened }, NOW, CFG)
  assert.ok(!task.reasons.some((r) => r.code === 'aging'))
})

test('aging：与 due 互斥（有截止日时只走 due 类，不重复计罚）', () => {
  const r = assessRisk(
    { source: 'zentao', kind: 'bug', status: 'active', due: '2026-11-26', openedAt: '2026-01-01' },
    NOW, CFG,
  )
  const codes = r.reasons.map((x) => x.code)
  assert.ok(codes.includes('due_soon'))
  assert.ok(!codes.includes('aging'), '有 due 时不应再叠 aging')
})

test('aging：阈值 7 天（实测缺陷 p95=6，7 天≈top4% 真异常）', () => {
  const at6 = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2026-11-18' }, NOW, CFG)
  const at7 = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2026-11-17' }, NOW, CFG)
  assert.equal(at6.score, 0, '6 天不触发')
  assert.equal(at7.score, 45, '7 天触发基准分 45')
})

test('aging：梯度递增且有上限（304 天不应无限涨分淹没其他风险）', () => {
  const s7 = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2026-11-17' }, NOW, CFG)
  const s42 = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2026-10-13' }, NOW, CFG)
  const s999 = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '', openedAt: '2020-01-01' }, NOW, CFG)
  assert.ok(s7.score < s42.score)
  assert.ok(s42.score <= s999.score)
  assert.equal(s999.score, CFG.agingMax, '封顶 agingMax')
  assert.equal(s42.level, 'high', '42 天应进 high')
})

test('aging：无 openedAt 时完全不参与（容忍缺失字段）', () => {
  const r = assessRisk({ source: 'zentao', kind: 'bug', status: 'active', due: '' }, NOW, CFG)
  assert.equal(r.score, 0)
  assert.equal(r.level, 'none')
})

// ---------- 优先级倍率 ----------

test('优先级倍率：只在已有规则命中时生效，不凭空造风险', () => {
  // 命中 overdue 时，pri=1 应高于 pri=3
  const p1 = assessRisk({ status: 'doing', due: '2026-11-20', priority: 1 }, NOW, CFG)
  const p3 = assessRisk({ status: 'doing', due: '2026-11-20', priority: 3 }, NOW, CFG)
  assert.ok(p1.score > p3.score, `pri1=${p1.score} 应高于 pri3=${p3.score}`)
  // 没有任何规则命中时，无论优先级多高都必须是 0
  for (const priority of [1, 2, 3, 4]) {
    const none = assessRisk({ status: 'doing', due: '2030-01-01', priority }, NOW, CFG)
    assert.equal(none.score, 0, `pri=${priority} 无风险时必须为 0`)
    assert.equal(none.level, 'none')
  }
})

test('优先级倍率：pri 缺失或非 1-4 时不放大分数', () => {
  const base = assessRisk({ status: 'doing', due: '2026-11-20' }, NOW, CFG)
  const weird = assessRisk({ status: 'doing', due: '2026-11-20', priority: 99 }, NOW, CFG)
  assert.equal(weird.score, base.score)
})

test('优先级倍率：生效时在首个理由上标注 multiplier，便于解释', () => {
  const r = assessRisk({ status: 'doing', due: '2026-11-20', priority: 1 }, NOW, CFG)
  assert.equal(r.reasons[0].multiplier, 1.25)
  const neutral = assessRisk({ status: 'doing', due: '2026-11-20', priority: 3 }, NOW, CFG)
  assert.equal(neutral.reasons[0].multiplier, undefined, '倍率 1 不标注')
})

test('优先级倍率可配', () => {
  const config = normalizeRiskConfig({ priorityMultipliers: { 1: 2, 2: 1, 3: 1, 4: 1 } })
  const r = assessRisk({ status: 'doing', due: '2026-11-20', priority: 1 }, NOW, config)
  assert.equal(r.score, Math.min(100, Math.round(65 * 2)))
})