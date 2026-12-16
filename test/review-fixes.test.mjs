/**
 * 审阅报告 P2 / P3 项的回归测试。
 *
 * 五项都来自 docs/ANALYSIS-REPORT.html（独立审阅报告），已在
 * docs/ANALYSIS-REPORT-REVIEW.md 中逐条复核。这里锁住修复后的行为。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { dateOnly, localDay } from '../lib/risk.mjs'
import { localDay as storeLocalDay, WorkbenchStore, SCHEMA_VERSION } from '../lib/workbench-store.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8')

const tempStore = () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-fixes-'))
  const store = new WorkbenchStore(join(dir, 'wb.db')).open()
  return { store, dir, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }) } }
}

/* ---------------------------------------------------------------- P2-1 */

test('P2-1：带时区的 ISO 按本地时区换算，不再静默差一天', () => {
  // 修复前 dateOnly 只做字符串截取，`2026-11-26T18:00:00Z` 在东八区
  // 实际已是 11-27，却返回 11-26 —— 会让"今天到期"被算成"昨天已逾期"。
  assert.equal(dateOnly('2026-11-26T18:00:00Z'), '2026-11-27')
  assert.equal(dateOnly('2026-11-26T20:00:00-05:00'), '2026-11-27')
  // 禅道实际格式（空格分隔、无时区）不受影响
  assert.equal(dateOnly('2025-05-06 14:03:32'), '2025-05-06')
  assert.equal(dateOnly('2025-03-11'), '2025-03-11')
})

test('P2-1：dateOnly 与 store 的 localDay 是同一套口径', () => {
  // 两个函数曾经各写一份实现，行为不一致。现在 localDay 下沉到 risk.mjs，
  // store 只是再导出 —— 断言它们就是同一个函数引用。
  assert.equal(storeLocalDay, localDay, 'store 应复用 risk.mjs 的 localDay，而不是自己实现')
  const inputs = ['2026-11-26T18:00:00Z', '2025-05-06 14:03:32', '2025-03-11', new Date('2026-11-27T02:00:00+08:00')]
  for (const v of inputs) {
    assert.equal(dateOnly(v), localDay(v), `${String(v)} 两个函数应给出一致结果`)
  }
})

test('P2-1：非法输入返回空串而不是抛错或火星日期', () => {
  for (const v of ['', '   ', 'not-a-date', null, undefined]) {
    assert.equal(dateOnly(v), '', `${JSON.stringify(v)} 应返回空串`)
  }
})

/* ---------------------------------------------------------------- P2-2 */

test('P2-2：open() 中途失败要关闭句柄并复位 this.db', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-open-'))
  const dbPath = join(dir, 'wb.db')
  const store = new WorkbenchStore(dbPath)
  store.migrate = () => { throw new Error('模拟迁移失败') }

  let closed = false
  const origTryOpen = store.tryOpen.bind(store)
  store.tryOpen = (DatabaseSync, recreate) => {
    const db = origTryOpen(DatabaseSync, recreate)
    if (db && !db.__wrapped) {
      const origClose = db.close.bind(db)
      db.close = () => { closed = true; return origClose() }
      db.__wrapped = true
    }
    return db
  }

  assert.throws(() => store.open(), /模拟迁移失败/)
  assert.equal(store.db, null, '失败后 this.db 必须复位，否则调用方以为可用')
  assert.equal(closed, true, '失败后必须关闭底层句柄，否则每次失败泄漏一个连接')
  rmSync(dir, { recursive: true, force: true })
})

/* ---------------------------------------------------------------- P3-1 */

test('P3-1：schema 升到 6，且 updated_at 索引真的被查询计划使用', () => {
  assert.equal(SCHEMA_VERSION, 6)
  const { store, done } = tempStore()
  try {
    const idx = store.db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_tasks_updated'")
      .get()
    assert.ok(idx, 'idx_tasks_updated 应存在')
    // 索引存在不等于被用到 —— 看查询计划才算数
    const plan = store.db
      .prepare('EXPLAIN QUERY PLAN SELECT * FROM tasks ORDER BY updated_at DESC, rowid DESC')
      .all()
      .map((r) => String(r.detail))
      .join(' ')
    assert.match(plan, /idx_tasks_updated/, `查询计划应走该索引，实际: ${plan}`)
  } finally { done() }
})

test('P3-1：task_history 按任务裁剪，且任务之间互不影响', () => {
  const { store, done } = tempStore()
  try {
    const a = store.createTask({ title: 'A' }, { account: 'u' })
    for (let i = 0; i < 200; i += 1) store.updateTask(a.id, { progress: i % 101 }, { account: 'u' })
    const na = store.db.prepare('SELECT COUNT(*) AS n FROM task_history WHERE task_id = ?').get(a.id).n
    assert.ok(na <= 80, `历史应被裁到 80 条以内，实际 ${na}`)
    assert.ok(na >= 50, `至少要保留界面能读到的 50 条，实际 ${na}`)

    // 另一个任务的历史不受影响
    const b = store.createTask({ title: 'B' }, { account: 'u' })
    const nb = store.db.prepare('SELECT COUNT(*) AS n FROM task_history WHERE task_id = ?').get(b.id).n
    assert.equal(nb, 1, '新任务的历史不该被别人的裁剪波及')

    // 界面读取仍然可用
    assert.equal(store.getTask(a.id).history.length, 50)
  } finally { done() }
})

/* ---------------------------------------------------------------- P3-2 */

test('P3-2：updateTask 的读-校验-写在同一事务内', () => {
  // 修复前 SELECT 与 owns() 校验在 BEGIN 之前，是 TOCTOU 窗口。
  // 静态断言事务起点早于 SELECT。
  const src = readFileSync(join(here, '..', 'lib', 'workbench-store.mjs'), 'utf8')
  const fn = src.slice(src.indexOf('  updateTask('), src.indexOf('  deleteTask('))
  const beginAt = fn.indexOf("db.exec('BEGIN IMMEDIATE')")
  const selectAt = fn.indexOf("SELECT * FROM tasks WHERE id = ?")
  assert.ok(beginAt >= 0, 'updateTask 应有 BEGIN IMMEDIATE')
  assert.ok(selectAt >= 0, 'updateTask 应有 SELECT')
  assert.ok(beginAt < selectAt, '事务必须从读取开始，否则仍有 TOCTOU 窗口')
})

test('P3-2：404 语义不变，且失败后事务已回滚（不残留活跃事务）', () => {
  const { store, done } = tempStore()
  try {
    let failure = null
    try { store.updateTask('missing', { title: 'x' }, { account: 'u' }) } catch (e) { failure = e }
    assert.equal(failure?.status, 404, '不存在应给 404')
    assert.match(String(failure?.message), /任务不存在/)

    // 若事务没回滚，后续写操作会因"事务已存在"而失败
    assert.doesNotThrow(() => store.createTask({ title: '后续写入' }, { account: 'u' }), '失败后应能继续写')

    // 归属校验仍生效
    const other = store.createTask({ title: 'O' }, { account: 'other' })
    let denied = null
    try { store.updateTask(other.id, { title: 'hack' }, { account: 'u' }) } catch (e) { denied = e }
    assert.equal(denied?.status, 404, '改他人任务应被拒')

    let delFailure = null
    try { store.deleteTask('missing', { account: 'u' }) } catch (e) { delFailure = e }
    assert.equal(delFailure?.status, 404)
  } finally { done() }
})

/* ---------------------------------------------------------------- P3-3 */

test('P3-3：Modal 与 DetailShell 都声明了 dialog 语义', () => {
  /*
   * ⚠️ 切片的结束边界必须是**确实存在**的下一个函数名。
   * 初版把结束边界写成不存在的 `function DetailLoading(`，`indexOf` 返回 -1，
   * `slice(a, -1)` 于是取到「从 DetailShell 到文件末尾」——把后面的 Modal 也包进来了。
   * 结果「DetailShell 有 role=dialog」这条断言是被 Modal 满足的，
   * DetailShell 自己从没被真正验证（注入验证时暴露：删掉它的 role 测试照样绿）。
   */
  const sliceFn = (startName, endName) => {
    const a = clientSrc.indexOf(startName)
    const b = clientSrc.indexOf(endName)
    assert.ok(a >= 0, `未找到 ${startName}`)
    assert.ok(b > a, `未找到 ${endName}（切片结束边界），否则会一路切到文件末尾`)
    return clientSrc.slice(a, b)
  }

  const modal = sliceFn('function Modal(', 'function SessionModal(')
  assert.match(modal, /role: 'dialog'/, 'Modal 应有 role="dialog"')
  assert.match(modal, /'aria-modal': 'true'/, 'Modal 应有 aria-modal')
  assert.match(modal, /'aria-label': title/, 'Modal 应以标题作为可访问名')

  const detail = sliceFn('function DetailShell(', 'function DetailPlaceholder(')
  assert.match(detail, /role: 'dialog'/, 'DetailShell 应有 role="dialog"')
  assert.match(detail, /'aria-modal': 'true'/, 'DetailShell 应有 aria-modal')
  assert.match(detail, /'aria-label': title/, 'DetailShell 应以标题作为可访问名')
})

test('P3-3：遮罩层对读屏隐藏（presentation），不与对话框抢语义', () => {
  // 遮罩只是视觉背景。若不给 presentation，读屏会把它当成一个匿名可读区域。
  const count = (clientSrc.match(/role: 'presentation'/g) ?? []).length
  assert.ok(count >= 2, `两个遮罩都应标 presentation，实际 ${count} 处`)
})

test('P3-3：热力图格子除 title 外还有 aria-label（键盘/触屏也能读到）', () => {
  // title 只在鼠标悬停时出现，键盘 Tab 与触屏都看不到，读屏也不保证念。
  //
  // 注意切片起点：`zt-heat` 这个 className 出现在单元格属性**开头**，
  // 而 aria-label 在 title 之后若干行。所以要从 title 那一行起切，
  // 否则会把 aria-label 切在窗口外（初版就踩了这个）。
  const at = clientSrc.indexOf("title: `${day.iso}：")
  assert.ok(at > 0, '未找到热力图格子的 title')
  const seg = clientSrc.slice(at, at + 700)
  assert.match(seg, /'aria-label':/, '热力图格子应有 aria-label')
  assert.match(seg, /chart\.dueCount/, 'aria-label 应说明到期数量')
})

test('P3-3：新增 i18n 键中英双语齐全', () => {
  const zh = clientSrc.slice(clientSrc.indexOf('const zh = {'), clientSrc.indexOf('const en = {'))
  const en = clientSrc.slice(clientSrc.indexOf('const en = {'), clientSrc.indexOf('PALETTE', clientSrc.indexOf('const en = {')))
  for (const key of ['chart.dueCount', 'chart.selected']) {
    assert.match(zh, new RegExp(`'${key.replace('.', '\\.')}':`), `中文缺 ${key}`)
    assert.match(en, new RegExp(`'${key.replace('.', '\\.')}':`), `英文缺 ${key}`)
  }
})
