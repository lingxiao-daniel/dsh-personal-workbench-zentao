/**
 * 截止日徽标测试（缺陷修复：已完成的任务仍显示「已逾期」）。
 *
 * 真实现象（用户截图）：线下页里三条「已完成 / 100%」的任务，
 * 却都标着红色的「已逾期 2026-11-26」。
 *
 * 根因：`dueInfo()` 只看日期不看状态——11-26 到期的任务在 12-05 看永远是"逾期"。
 * 而 Host 侧的风险引擎**正确地**用 `isDone` 把它们排除在外，
 * 所以同一行出现"没有风险徽标、却有逾期红标"的自相矛盾。
 *
 * 本测试守两件事：
 *   ① 已完成（done/closed/cancelled）的条目**绝不**判成 overdue；
 *   ② 客户端这份"已完成"判定必须与 `lib/risk.mjs` 的 `isDone` **完全一致**——
 *      两处漂移正是本缺陷的成因，所以直接对着两份实现断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { isDone as hostIsDone } from '../lib/risk.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'client.js'), 'utf8')

/** 从源码里按起止标记切一段（保证测的是真实实现）。 */
function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker)
  assert.ok(start >= 0, `未找到起始标记：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  assert.ok(end > start, `未找到结束标记：${endMarker}`)
  return source.slice(start, end)
}

/**
 * 取出真实的状态/截止判定层，并注入可控的"今天"。
 *
 * `dueInfo` 内部用 `new Date()` 取当天。要测"过去 / 今天 / 未来"三种情况
 * 就必须能控住它——这里把 Date 桩成一个固定时刻，避免测试随真实日期漂。
 */
function buildDueLayer(nowIso = '2026-12-05T10:00:00') {
  const fn = slice('/** 把禅道日期（YYYY-MM-DD 或带时间）转成当天 0 点的毫秒数，非法值返回 0。 */', '/** 进度条。 */')
  const code = `
    const C = { dim: 'dim', danger: 'danger', warn: 'warn', sub: 'sub' }
    const __now = new Date(${JSON.stringify(nowIso)})
    class FakeDate extends Date {
      constructor(...args) { if (args.length === 0) super(__now.getTime()); else super(...args) }
      static now() { return __now.getTime() }
    }
    const Date_ = FakeDate
    const { dayMs, isDoneStatus, dueInfo } = (() => {
      const Date = Date_
      ${fn}
      return { dayMs, isDoneStatus, dueInfo }
    })()
    return { dayMs, isDoneStatus, dueInfo }
  `
  // eslint-disable-next-line no-new-func
  return new Function(code)()
}

// ---------- 核心缺陷：已完成不得判成逾期 ----------

test('【缺陷】已完成任务绝不判成 overdue（截图里那三条）', () => {
  const L = buildDueLayer('2026-12-05T10:00:00')
  // 11-26 到期、12-04 到期，在今天（12-05）看都是过去日期。
  assert.equal(L.dueInfo('2026-11-26', false).level, 'overdue', '未完成时确实是逾期')
  // 但已完成之后就不再是逾期——这正是原来的 bug。
  assert.equal(L.dueInfo('2026-11-26', true).level, 'done', '已完成不应判逾期')
  assert.equal(L.dueInfo('2026-12-04', true).level, 'done', '已完成不应判逾期')
})

test('【缺陷】已完成任务即使今天到期也不算"今天到期"', () => {
  const L = buildDueLayer('2026-12-05T10:00:00')
  assert.equal(L.dueInfo('2026-12-05', false).level, 'today')
  assert.equal(L.dueInfo('2026-12-05', true).level, 'done', '完成态优先于到期态')
})

test('已完成：日期仍然保留（只是不喊逾期）', () => {
  const L = buildDueLayer('2026-12-05T10:00:00')
  const info = L.dueInfo('2026-11-26', true)
  // 截止日是有用的历史信息，不该整个消失；只是颜色转中性。
  assert.equal(info.color, 'dim', '已完成用中性色，不再是红色警示')
  assert.notEqual(info.level, 'none', '不应变成"无截止"，日期本身要看得到')
})

test('未完成：逾期 / 今天 / 正常 / 无截止 四态不变', () => {
  const L = buildDueLayer('2026-12-05T10:00:00')
  assert.equal(L.dueInfo('2026-12-04').level, 'overdue')
  assert.equal(L.dueInfo('2026-12-05').level, 'today')
  assert.equal(L.dueInfo('2026-12-06').level, 'normal')
  assert.equal(L.dueInfo('').level, 'none')
  assert.equal(L.dueInfo('not-a-date').level, 'none')
  // done 参数默认 false —— 不传时行为与修复前一致（不会把普通条目误判成 done）。
  assert.equal(L.dueInfo('2026-12-04').level, 'overdue')
})

// ---------- 口径一致性：客户端必须与 Host 风险引擎同定义 ----------

test('【关键】客户端 isDoneStatus 与 Host 侧 isDone 判定完全一致', () => {
  const L = buildDueLayer()
  // 这是本缺陷的成因：两处各有一套"已完成"的定义就会漂移。
  // 直接对同一批状态断言两份实现结果相同（含边界与未知值）。
  const statuses = [
    'done', 'closed', 'cancelled', 'active', 'doing', 'resolved', 'wait',
    'blocked', 'pause', 'paused', 'verified', 'released', 'postponed',
    'draft', '', 'weird', null, undefined,
  ]
  for (const status of statuses) {
    assert.equal(
      L.isDoneStatus(status),
      hostIsDone(status),
      `状态 ${JSON.stringify(status)} 的两处判定必须一致`,
    )
  }
})

test('已完成集合就是 done / closed / cancelled（与风险引擎一致）', () => {
  const L = buildDueLayer()
  for (const s of ['done', 'closed', 'cancelled']) assert.equal(L.isDoneStatus(s), true, `${s} 算已完成`)
  for (const s of ['active', 'doing', 'wait', 'blocked', 'resolved', 'verified']) {
    assert.equal(L.isDoneStatus(s), false, `${s} 不算已完成`)
  }
})

// ---------- 接线：每个徽标调用点都要传 done ----------

test('所有 DueBadge 调用点都传了 done（漏一个就会重现缺陷）', () => {
  const calls = [...source.matchAll(/h\(DueBadge, \{([^}]*)\}/g)].map((m) => m[1])
  assert.ok(calls.length >= 6, `应有多个调用点（实际 ${calls.length}）`)
  for (const args of calls) {
    assert.match(args, /done:/, `DueBadge 调用必须传 done，否则已完成条目会重现"已逾期"：${args.trim()}`)
    assert.match(args, /done: isDoneStatus\(/, 'done 应由 isDoneStatus 判定，不能就地硬编码比较')
  }
})

test('DueBadge 把 done 透传给 dueInfo（不是收了不用）', () => {
  const badge = slice('function DueBadge(', '/** 进度条。 */')
  assert.match(badge, /function DueBadge\(\{ value, t, done = false \}\)/, 'done 默认 false')
  assert.match(badge, /const due = dueInfo\(value, done\)/, '必须传给 dueInfo')
})

// ---------- 同一处问题的另外两个入口 ----------

test('「只看逾期」筛选不再把已完成条目算进来', () => {
  // MineTab 的筛选与计数都必须用 overdueOf（已排除完成态）。
  const mine = slice('const overdueOf = (item) =>', 'const active = kind || status')
  assert.match(mine, /isDoneStatus\(item\.status\) \? false : dueInfo\(item\.due\)\.level === 'overdue'/, 'overdueOf 要先排除完成态')
  assert.match(mine, /if \(overdueOnly && !overdueOf\(item\)\) return false/, '筛选用 overdueOf')
  assert.match(mine, /all\.filter\(overdueOf\)\.length/, '计数也用 overdueOf')
})

test('任务列表的行高亮早就排除了完成态（保持不倒退）', () => {
  // 这一处修复前就是对的（`&& !finished`），保留断言防止被"顺手统一"掉。
  const hits = [...source.matchAll(/overdue: due\.level === 'overdue' && !finished/g)].length
  assert.ok(hits >= 2, `行高亮应继续排除完成态（实际 ${hits} 处）`)
})
