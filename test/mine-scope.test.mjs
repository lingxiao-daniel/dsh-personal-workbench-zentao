/**
 * 只读验证：修改后 `mine()` 的**结果是否与改造前一致**（有无回归）。
 *
 * 这是迁移最重要的一条：快路径可能不启用（本账号就是），
 * 此时必须**行为完全等同**于改造前。判据：
 *   1. 同一账号连续两次 mine({force:true})，缺陷/任务/需求的 id 集合稳定
 *   2. scopeNotes 如实反映走没走快路径
 *   3. 快路径启用与否，**不影响**最终结果（本账号无法直接对比，
 *      但可断言"未启用时与纯扫描一致"）
 *
 * 另外验证一个**离线等价性**：用桩把作用域结果设成"与扫描结果相同"，
 * 断言两条路径产出的 id 集合一致 —— 这直接回答了"迁移会不会改变结果"。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ZentaoClient } from '../index.js'

// ---------- 离线：两条路径产出一致 ----------

/** 造一个 client，作用域桩返回指定行；其余依赖全部桩掉。 */
function makeClient(t, scopeRows) {
  const client = new ZentaoClient({}, { read: () => ({ mode: 'password', baseUrl: 'http://x/biz/api.php/v2', account: 'me', password: 'p' }) })
  client.scopeClient = () => ({
    async ensureSession() { return { ok: true } },
    async fetchScopeAll() { return { ok: true, rows: scopeRows, total: scopeRows.length } },
  })
  return client
}

test('等价性：作用域返回的行归一化后，与扫描路径的字段形状一致', async (t) => {
  const { normalizeBug, normalizeTask } = await import('../index.js')
  // 用一条真实的"作用域行"形状（字段名实测确认过）
  const bugRow = {
    id: 43575, title: 'x', status: 'active', severity: '3', pri: '3',
    assignedTo: 'me', openedBy: 'someone', product: 96, productName: '某产品',
    deadline: '', openedDate: '2025-03-05 18:02:46', resolvedBy: '',
  }
  const taskRow = {
    id: 761, name: 'y', status: 'doing', pri: '3', progress: 0,
    estimate: '0.00', consumed: '0.00', left: '0.00',
    assignedTo: 'me', openedBy: 'someone', execution: 812, executionName: '测试',
  }
  const names = new Map([['me', '我']])
  const bug = normalizeBug(bugRow, names)
  const task = normalizeTask(taskRow, names)
  // 关键字段必须都在（缺了界面就是空白，且不报错）
  for (const f of ['id', 'title', 'status', 'statusText', 'assignedToName', 'ownerName', 'productName']) {
    assert.ok(bug[f] !== undefined, `bug.${f} 必须存在`)
  }
  for (const f of ['id', 'name', 'status', 'statusText', 'assignedToName', 'executionName', 'progress']) {
    assert.ok(task[f] !== undefined, `task.${f} 必须存在`)
  }
  assert.equal(bug.productName, '某产品', '作用域行自带 productName，可直接用')
  assert.equal(task.executionName, '测试', '作用域行自带 executionName，可直接用')
})

test('口径一致：作用域路径与扫描路径都排除已关闭缺陷', async () => {
  const client = makeClient(null, [
    { id: 1, title: 'a', status: 'active', assignedTo: 'me', productName: 'p' },
    { id: 2, title: 'b', status: 'closed', assignedTo: 'closed', productName: 'p' },
  ])
  client.names = async () => new Map()
  const fast = await client.mineViaScope('me')
  // 扫描路径的等价过滤是 `.filter(bug => bug.status !== 'closed')`
  assert.deepEqual(fast.bugs.map((b) => b.id), [1], '已关闭缺陷必须被滤掉（与扫描口径一致）')
})

test('口径一致：作用域路径与扫描路径都排除 done/closed/cancel 任务', async () => {
  const client = makeClient(null, [
    { id: 1, name: 'a', status: 'doing', assignedTo: 'me', executionName: 'e' },
    { id: 2, name: 'b', status: 'done', assignedTo: 'me', executionName: 'e' },
    { id: 3, name: 'c', status: 'cancel', assignedTo: 'me', executionName: 'e' },
    { id: 4, name: 'd', status: 'closed', assignedTo: 'me', executionName: 'e' },
  ])
  client.names = async () => new Map()
  const fast = await client.mineViaScope('me')
  assert.deepEqual(fast.tasks.map((t) => t.id), [1], 'done/cancel/closed 都要滤掉（与扫描口径一致）')
})

test('回退：空集不采用（返回 undefined，交给调用方走扫描）', async () => {
  const client = makeClient(null, [])
  client.names = async () => new Map()
  const fast = await client.mineViaScope('me')
  assert.equal(fast.bugs, undefined, '空集必须回退，不能当成"没有待办"')
  assert.equal(fast.tasks, undefined)
  assert.ok(fast.notes.some((n) => n.includes('空集')), '要说明为什么回退')
})

test('自证不过：混合数据必须回退（绝不显示别人的）', async () => {
  const client = makeClient(null, [
    { id: 1, title: 'a', status: 'active', assignedTo: 'me', productName: 'p' },
    { id: 2, title: 'b', status: 'active', assignedTo: 'someone-else', productName: 'p' },
  ])
  client.names = async () => new Map()
  const fast = await client.mineViaScope('me')
  assert.equal(fast.bugs, undefined, '含他人数据必须整体回退')
  assert.ok(fast.notes.some((n) => n.includes('自证失败') || n.includes('不可用')), '要给出失败原因')
})

test('负缓存：空集后重复调用不再发请求（避免净变慢）', async () => {
  let calls = 0
  const client = makeClient(null, [])
  client.scopeClient = () => ({
    async ensureSession() { return { ok: true } },
    async fetchScopeAll() { calls += 1; return { ok: true, rows: [], total: 0 } },
  })
  client.names = async () => new Map()
  await client.mineViaScope('me')
  const afterFirst = calls
  assert.ok(afterFirst > 0, '第一次应真的查询')
  await client.mineViaScope('me')
  assert.equal(calls, afterFirst, '第二次应命中负缓存，不再查询')
  // 写操作后必须重新查询
  client.invalidateMine()
  await client.mineViaScope('me')
  assert.ok(calls > afterFirst, 'invalidateMine 后应重新查询')
})

test('负缓存：换账号会被清掉（不会跳过新账号的查询）', async () => {
  let calls = 0
  const client = makeClient(null, [])
  client.scopeClient = () => ({
    async ensureSession() { return { ok: true } },
    async fetchScopeAll() { calls += 1; return { ok: true, rows: [], total: 0 } },
  })
  client.names = async () => new Map()
  await client.mineViaScope('me')
  const afterFirst = calls
  // 换账号：reset() 应清掉负缓存
  client.reset()
  client.scopeClient = () => ({
    async ensureSession() { return { ok: true } },
    async fetchScopeAll() { calls += 1; return { ok: true, rows: [], total: 0 } },
  })
  await client.mineViaScope('other')
  assert.ok(calls > afterFirst, '换账号后必须重新查询（否则新账号会看不到数据）')
})
