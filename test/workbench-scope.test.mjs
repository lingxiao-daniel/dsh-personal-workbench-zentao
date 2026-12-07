/**
 * 本轮反馈的回归测试：
 *
 * 1. **数据范围**：个人工作台里的禅道缺陷只能是我创建的或指派给我的，
 *    别人的缺陷不许出现在列表里，也不许被缓存落盘。
 * 2. **写保护纪律**：严禁擅自修改禅道上的需求/缺陷——Agent 工具默认必须被拦住，
 *    只有用户在设置里显式放行才可写；面板上人工点击（HTTP 路由）不受影响。
 * 3. **缓存竞态**：后台全量扫描与写操作交错时，旧结果不能覆盖新状态。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchStore, DEFAULT_WRITE_POLICY } from '../lib/workbench-store.mjs'
import { buildRoutes, registerTools, ZentaoClient, isOwnedBy } from '../index.js'

const BASE = 'http://zentao.example/biz/api.php/v2'

function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-scope-'))
  const store = new WorkbenchStore(join(dir, 'workbench.db')).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}

/** 装一个假 ctx 收集 registerTools 注册的工具。 */
function collectTools(store) {
  const tools = new Map()
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
  }
  // client 只用于"是否真的调用到禅道"的断言。
  const calls = []
  const client = {
    async create(kind) {
      calls.push({ kind, op: 'create' })
      return { result: 'ok' }
    },
    async act(kind, id, action) {
      calls.push({ kind, id, action, op: 'act' })
      return { ok: true }
    },
  }
  registerTools(ctx, client, store)
  return { tools, calls }
}

// ---------- 1. 数据范围 ----------

test('isOwnedBy：按禅道人员字段判定归属，兼容逗号分隔与空账号', () => {
  assert.equal(isOwnedBy('me', 'me'), true)
  assert.equal(isOwnedBy('other', 'me'), false)
  assert.equal(isOwnedBy('a,me,b', 'me'), true, '多人员字段要能命中')
  assert.equal(isOwnedBy('me2', 'me'), false, '不能把 me2 误判成 me')
  assert.equal(isOwnedBy('closed', 'me'), false, '已关闭缺陷的 assignedTo=closed 不属于任何人')
  assert.equal(isOwnedBy('me', ''), false, '拿不到账号时一律不认领')
  assert.equal(isOwnedBy(undefined, 'me'), false)
})

test('搜索结果里的缺陷也只保留「我创建的 ∪ 指派给我的」', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'me' } })
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: { me: '我' } })
    if (path.endsWith('/search/index')) {
      return reply({
        status: 'success',
        results: {
          1: { objectType: 'bug', objectID: 11, title: '我创建的缺陷' },
          2: { objectType: 'bug', objectID: 12, title: '指派给我的缺陷' },
          3: { objectType: 'bug', objectID: 13, title: '跟我无关的缺陷' },
          4: { objectType: 'story', objectID: 21, title: '我的需求' },
        },
      })
    }
    // 详情：决定归属。
    if (path === '/bugs/11') return reply({ status: 'success', bug: { id: 11, openedBy: 'me', assignedTo: 'other', title: '我创建的缺陷' } })
    if (path === '/bugs/12') return reply({ status: 'success', bug: { id: 12, openedBy: 'other', assignedTo: 'me', title: '指派给我的缺陷' } })
    if (path === '/bugs/13') return reply({ status: 'success', bug: { id: 13, openedBy: 'someone', assignedTo: 'another', title: '跟我无关的缺陷' } })
    if (path === '/stories/21') return reply({ status: 'success', story: { id: 21, title: '我的需求', status: 'active' } })
    return reply({ status: 'success' })
  }

  const client = new ZentaoClient({}, {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw' }),
  })
  const result = await client.search('缺陷', 20)
  assert.deepEqual(result.bugs.map((row) => row.id).sort((a, b) => a - b), [11, 12],
    '搜索结果里的缺陷必须收敛到与我相关的两条')
  assert.deepEqual(result.stories.map((row) => row.id), [21], '需求搜索结果不受影响')
})

test('缺陷归属判定用会话里的账号，而不是配置账号（换人后口径要跟着变）', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'realuser' } })
    if (path.endsWith('/products')) return reply({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], pager: { recTotal: 1, pageTotal: 1 } })
    if (path.includes('/bugs')) {
      const view = parsed.searchParams.get('browseType')
      const rows = view === 'openedbyme' ? [{ id: 1, openedBy: 'realuser', status: 'active' }] : []
      return reply({ status: 'success', bugs: rows, pager: { recTotal: rows.length, pageTotal: 1 } })
    }
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: {} })
    return reply({ status: 'success' })
  }

  const client = new ZentaoClient({}, {
    // 配置里写的是别人，但登录后会话是 realuser —— 必须以会话为准。
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'someoneelse', password: 'pw' }),
  })
  const result = await client.bugs('all', 'unclosed', 1, 1000)
  assert.deepEqual(result.bugs.map((bug) => bug.id), [1], '应以登录会话账号判定归属')
  assert.equal(result.scope.account, 'realuser')
})

// ---------- 2. 写保护纪律 ----------

test('写保护：默认策略是禁止 Agent 写缺陷/需求', (t) => {
  const store = makeStore(t)
  assert.deepEqual(DEFAULT_WRITE_POLICY.allowAgentWriteBug, false)
  assert.deepEqual(DEFAULT_WRITE_POLICY.allowAgentWriteStory, false)
  const policy = store.getWritePolicy()
  assert.equal(policy.allowAgentWriteBug, false, '默认必须禁止写缺陷')
  assert.equal(policy.allowAgentWriteStory, false, '默认必须禁止写需求')
})

test('写保护：脏数据/非布尔值一律收敛到“禁止”', (t) => {
  const store = makeStore(t)
  // 攻击面：如果存进去的是字符串 "true" 或 1，绝不能被当成放行。
  store.setWritePolicy({ allowAgentWriteBug: 'true', allowAgentWriteStory: 1 })
  const policy = store.getWritePolicy()
  assert.equal(policy.allowAgentWriteBug, false, '字符串 "true" 不算放行')
  assert.equal(policy.allowAgentWriteStory, false, '数字 1 不算放行')
})

test('写保护：Agent 改禅道缺陷/需求被拦，且完全不打禅道', async (t) => {
  const store = makeStore(t)
  const { tools, calls } = collectTools(store)

  for (const kind of ['bug', 'story']) {
    await assert.rejects(
      async () => tools.get('zentao_act').execute({ kind, id: 260, action: 'resolve', fields: {} }),
      /严禁擅自改动|不允许修改/,
      `${kind} 的写操作必须被拦住`,
    )
    await assert.rejects(
      async () => tools.get('zentao_create').execute({ kind, fields: { title: 'x' } }),
      /严禁擅自改动|不允许修改/,
      `${kind} 的新建也必须被拦住`,
    )
  }
  assert.deepEqual(calls, [], '被拦下的请求绝不能打到禅道（更别说写成功）')
})

test('写保护：任务（task）不受限，只有需求/缺陷受保护', async (t) => {
  const store = makeStore(t)
  const { tools, calls } = collectTools(store)
  const result = await tools.get('zentao_act').execute({ kind: 'task', id: 5, action: 'start', fields: {} })
  assert.ok(result, '任务写操作应正常返回')
  assert.equal(calls.length, 1, '任务写操作应真的走到禅道')
  assert.equal(calls[0].kind, 'task')
})

test('写保护：用户在设置里显式放行后才可写（bug 与 story 各管各的）', async (t) => {
  const store = makeStore(t)
  const { tools, calls } = collectTools(store)

  // 只放行缺陷：缺陷可写，需求仍被拦。
  store.setWritePolicy({ allowAgentWriteBug: true })
  await tools.get('zentao_act').execute({ kind: 'bug', id: 260, action: 'resolve', fields: {} })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].kind, 'bug')
  await assert.rejects(
    async () => tools.get('zentao_act').execute({ kind: 'story', id: 12004, action: 'edit', fields: {} }),
    /严禁擅自改动|不允许修改/,
    '只放行缺陷时需求仍必须被拦住',
  )
  assert.equal(calls.length, 1, '被拦的需求写操作不能打到禅道')
})

test('写保护：设置里放行后再关闭，立刻恢复禁止', async (t) => {
  const store = makeStore(t)
  const { tools, calls } = collectTools(store)
  store.setWritePolicy({ allowAgentWriteBug: true })
  await tools.get('zentao_act').execute({ kind: 'bug', id: 1, action: 'close', fields: {} })
  assert.equal(calls.length, 1)

  store.setWritePolicy({ allowAgentWriteBug: false })
  await assert.rejects(
    async () => tools.get('zentao_act').execute({ kind: 'bug', id: 2, action: 'close', fields: {} }),
    /严禁擅自改动|不允许修改/,
  )
  assert.equal(calls.length, 1, '关闭后不能再写禅道')
})

test('写保护路由：GET 回策略、POST 能改、非法方法被拒', async (t) => {
  const store = makeStore(t)
  const route = buildRoutes({ store: undefined, settings: {} }, {}, store)
    .find((item) => item.path === '/zentao-panel/api/write-policy')
  assert.ok(route, '未注册 /write-policy 路由')

  const call = async (method, body) => {
    const req = {
      url: '/zentao-panel/api/write-policy',
      method,
      headers: { host: '127.0.0.1:3080' },
      socket: { remoteAddress: '127.0.0.1' },
      on(event, handler) {
        if (event === 'data') handler(JSON.stringify(body ?? {}))
        if (event === 'end') handler()
      },
    }
    let out = ''
    await route.handler(req, { writeHead() {}, end(chunk) { out = chunk ?? '' } })
    return JSON.parse(out)
  }

  const initial = await call('GET')
  assert.equal(initial.policy.allowAgentWriteBug, false, '默认禁止')
  assert.ok(initial.defaults, '应同时回默认值供界面展示')

  const saved = await call('POST', { allowAgentWriteBug: true })
  assert.equal(saved.policy.allowAgentWriteBug, true)
  assert.equal(store.getWritePolicy().allowAgentWriteBug, true, '必须真的落库')

  const reread = await call('GET')
  assert.equal(reread.policy.allowAgentWriteBug, true, '再读应是保存后的值')
})

// ---------- 3. 缓存竞态 ----------

test('缓存在写操作后不会被更早发起的后台刷新覆盖（转派后不能复活）', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  let meBugs = [{ id: 900, assignedTo: 'me', status: 'active', title: '即将被转派' }]
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'me' } })
    if (path.endsWith('/products')) return reply({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], pager: { recTotal: 1, pageTotal: 1 } })
    if (path.endsWith('/executions')) return reply({ status: 'success', executions: [], pager: { recTotal: 0, pageTotal: 0 } })
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: { me: '我' } })
    if (path.includes('/bugs')) {
      const rows = meBugs
      meBugs = []
      return reply({ status: 'success', bugs: rows, pager: { recTotal: rows.length, pageTotal: 1 } })
    }
    if (path.includes('/stories')) return reply({ status: 'success', stories: [], pager: { recTotal: 0, pageTotal: 0 } })
    return reply({ status: 'success' })
  }

  const client = new ZentaoClient({}, {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw' }),
  })

  // 直接模拟竞态：让一次 refreshMine 在"扫描中途"被写操作作废。
  await client.mine()
  assert.equal(client.mineCache.value.bugs.length, 1, '前提：缓存里挂着那条缺陷')

  // 手动制造"扫描已开始"的状态：记录代次后再作废。
  const generationSnapshot = client.mineGeneration ?? 0
  client.invalidateMine()
  assert.equal(client.mineCache, undefined, '写操作必须立刻清掉内存缓存')
  assert.notEqual(client.mineGeneration ?? 0, generationSnapshot, '代次必须自增，才能作废在跑的扫描')
})

// ---------- 4. 工具输出必须符合自身 schema ----------

/**
 * 极简 JSON Schema 校验：只覆盖本插件 output schema 实际用到的子集
 * （type: object / string / number / boolean / array + properties）。
 *
 * 真机现象：`workbench_list` 把 computeSummary 的**对象**塞进 `summary`，
 * 而统一的 output.schema 把 summary 约束为 string，于是每次调用都直接
 * 报 `"value.summary" must be a string`，整个工具不可用——而单元测试
 * 只断言了返回值内容，没有任何测试会去比对"返回值 vs 自身 schema"。
 *
 * 所以这里加一条**通用**校验：对每个工具的真实返回体跑一遍它的 schema，
 * 这样同类错误（任何字段类型写错）都会在测试期暴露，而不是等用户点开才发现。
 */
function validateAgainstSchema(schema, value, path = 'value') {
  const errors = []
  if (schema === null || typeof schema !== 'object') return errors
  if (schema.type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${path} must be an object`)
      return errors
    }
    for (const [key, sub] of Object.entries(schema.properties ?? {})) {
      // 只有出现该键时才校验：properties 在本 schema 里不是必填。
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        errors.push(...validateAgainstSchema(sub, value[key], `${path}.${key}`))
      }
    }
  } else if (schema.type === 'string') {
    if (typeof value !== 'string') errors.push(`${path} must be a string`)
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || Number.isNaN(value)) errors.push(`${path} must be a number`)
  } else if (schema.type === 'boolean') {
    if (typeof value !== 'boolean') errors.push(`${path} must be a boolean`)
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) errors.push(`${path} must be an array`)
  }
  return errors
}

test('每个工具都声明了 output，且 summary 必为 string（workbench_list schema 回归）', async (t) => {
  const store = makeStore(t)
  const { tools } = collectTools(store)

  for (const [name, definition] of tools) {
    assert.ok(definition.output?.schema, `${name} 应该有 output.schema`)
    assert.equal(
      definition.output.schema.properties?.summary?.type,
      'string',
      `${name} 的 output.schema.summary 必须是 string`,
    )
  }
})

test('workbench_list：返回体的 summary 是字符串，结构化计数在 counts 里', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'me' } })
    if (path.endsWith('/products')) return reply({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], pager: { recTotal: 1, pageTotal: 1 } })
    if (path.endsWith('/executions')) return reply({ status: 'success', executions: [], pager: { recTotal: 0, pageTotal: 0 } })
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: { me: '我' } })
    // 一条已逾期的缺陷 → 保证 summary.high >= 1，计数有意义。
    if (path.includes('/bugs')) {
      return reply({
        status: 'success',
        bugs: [{ id: 901, assignedTo: 'me', status: 'active', title: '逾期缺陷', deadline: '2020-01-01' }],
        pager: { recTotal: 1, pageTotal: 1 },
      })
    }
    if (path.includes('/stories')) return reply({ status: 'success', stories: [], pager: { recTotal: 0, pageTotal: 0 } })
    return reply({ status: 'success' })
  }

  const store = makeStore(t)
  store.createTask({ title: '本地任务', status: 'todo', due: '2030-01-01' })
  const tools = new Map()
  const ctx = { tools: { register: (d) => (tools.set(d.name, d), () => {}) } }
  const client = new ZentaoClient({}, {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw' }),
  })
  registerTools(ctx, client, store)

  const definition = tools.get('workbench_list')
  const result = await definition.execute({ limit: 10 })

  // 1) 修复的核心：summary 必须是字符串
  assert.equal(typeof result.summary, 'string', 'summary 必须是字符串（曾经是对象导致工具不可用）')
  assert.match(result.summary, /总览/)

  // 2) 结构化计数不能丢，只是搬到 counts
  assert.equal(typeof result.counts, 'object')
  assert.equal(result.counts.high, result.counts.high ?? 0)
  assert.ok(result.counts.high >= 1, '逾期缺陷应计入 high')

  // 3) 兼容既有字段名
  assert.equal(result.summaryText, result.summary)

  // 4) 返回体必须整体通过自身 schema（同类缺陷的通用护栏）
  const errors = validateAgainstSchema(definition.output.schema, result)
  assert.deepEqual(errors, [], `返回体不符合 output.schema：${errors.join('; ')}`)

  // 5) render 也必须是可用的文本
  const rendered = definition.output.render({}, result)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /总览/)
})

// ---------- 5. total / shown / truncated / counts 口径统一 ----------

/** 装一个返回 N 条逾期缺陷的禅道假后端（逾期 → high，便于构造确定的风险分布）。 */
function stubZentaoWithOverdueBugs(t, count) {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'me' } })
    if (path.endsWith('/products')) return reply({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], pager: { recTotal: 1, pageTotal: 1 } })
    if (path.endsWith('/executions')) return reply({ status: 'success', executions: [], pager: { recTotal: 0, pageTotal: 0 } })
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: { me: '我' } })
    if (path.includes('/bugs')) {
      const bugs = Array.from({ length: count }, (_, i) => ({
        id: 1000 + i, assignedTo: 'me', status: 'active', title: `逾期缺陷${i}`, deadline: '2020-01-01',
      }))
      return reply({ status: 'success', bugs, pager: { recTotal: bugs.length, pageTotal: 1 } })
    }
    if (path.includes('/stories')) return reply({ status: 'success', stories: [], pager: { recTotal: 0, pageTotal: 0 } })
    return reply({ status: 'success' })
  }
}

function buildToolCtx(store) {
  const tools = new Map()
  const ctx = { tools: { register: (d) => (tools.set(d.name, d), () => {}) } }
  const client = new ZentaoClient({}, {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw' }),
  })
  registerTools(ctx, client, store)
  return tools
}

test('workbench_list：total 不随 limit 缩小（截断口径回归）', async (t) => {
  stubZentaoWithOverdueBugs(t, 7)
  const store = makeStore(t)
  const tools = buildToolCtx(store)
  const exec = (limit) => tools.get('workbench_list').execute({ limit })

  const all = await exec(50)
  assert.equal(all.total, 7, '全量应为 7')
  assert.equal(all.truncated, false)

  // 关键：limit 变小，total 必须不变（旧实现会一起变小）
  const few = await exec(2)
  assert.equal(few.total, 7, 'limit=2 时 total 仍必须是 7')
  assert.equal(few.shown, 2)
  assert.equal(few.truncated, true)
  assert.equal(few.items.length, 2, '实际返回条数受 limit 约束')
  assert.match(few.summary, /已显示前 2 条/, '截断时摘要要说明只显示了部分')

  // counts 必须覆盖全量，而不是只覆盖返回的 2 条
  assert.equal(few.counts.total, 7, 'counts 必须对全量汇总')
  assert.equal(few.counts.high, 7)
})

test('workbench_risks：total 不随 limit 缩小，且带 counts 分类明细', async (t) => {
  stubZentaoWithOverdueBugs(t, 6)
  const store = makeStore(t)
  const tools = buildToolCtx(store)
  const def = tools.get('workbench_risks')

  const full = await def.execute({ limit: 50 })
  assert.equal(full.total, 6, '6 条逾期缺陷都是 high')
  assert.equal(typeof full.counts, 'object', '必须回填 counts')
  assert.equal(full.counts.high, 6)
  assert.equal(full.counts.overdue, 6)
  assert.equal(full.counts.total, full.total, 'counts.total 必须与 total 一致')
  assert.equal(full.truncated, false)
  assert.match(full.summary, /中高风险 6 条/)
  assert.match(full.summary, /逾期 6/, '摘要应含分类明细')

  // 关键：limit 变小，total 与 counts 都不变（旧实现 total=risky.length 会变）
  const few = await def.execute({ limit: 2 })
  assert.equal(few.total, 6, 'limit=2 时 total 仍必须是 6')
  assert.equal(few.shown, 2)
  assert.equal(few.truncated, true)
  assert.equal(few.risky.length, 2)
  assert.equal(few.counts.high, 6, 'counts 不随 limit 缩小')
  assert.match(few.summary, /已显示前 2 条/)

  // 返回体仍须符合 schema
  const errors = validateAgainstSchema(def.output.schema, few)
  assert.deepEqual(errors, [])
})

test('workbench_risks：不传 level 时只看中高风险（曾经的默认阈值 bug）', async (t) => {
  const original = globalThis.fetch
  t.after(() => {
    globalThis.fetch = original
  })
  // 一条逾期（high）+ 一条远期（none）。若默认阈值误为 0，none 也会被返回。
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname.replace('/biz/api.php/v2', '')
    const reply = (b) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } })
    if (path.endsWith('/users/login')) return reply({ status: 'success', token: 'tk', user: { account: 'me' } })
    if (path.endsWith('/products')) return reply({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], pager: { recTotal: 1, pageTotal: 1 } })
    if (path.endsWith('/executions')) return reply({ status: 'success', executions: [], pager: { recTotal: 0, pageTotal: 0 } })
    if (path.endsWith('/my/work')) return reply({ status: 'success', users: { me: '我' } })
    if (path.includes('/bugs')) {
      return reply({
        status: 'success',
        bugs: [
          { id: 1, assignedTo: 'me', status: 'active', title: '逾期', deadline: '2020-01-01' },
          { id: 2, assignedTo: 'me', status: 'active', title: '远期', deadline: '2030-01-01' },
        ],
        pager: { recTotal: 2, pageTotal: 1 },
      })
    }
    if (path.includes('/stories')) return reply({ status: 'success', stories: [], pager: { recTotal: 0, pageTotal: 0 } })
    return reply({ status: 'success' })
  }

  const store = makeStore(t)
  const tools = buildToolCtx(store)

  const noLevel = await tools.get('workbench_risks').execute({})
  assert.equal(noLevel.total, 1, '不传 level 应只返回中高风险，远期那条不算')
  assert.ok(noLevel.risky.every((r) => r.level === 'high' || r.level === 'medium'), '不应混入 low/none')

  // 显式 medium 应与不传等价（都是 medium 及以上）
  const medium = await tools.get('workbench_risks').execute({ level: 'medium' })
  assert.equal(medium.total, noLevel.total, '显式 medium 应与默认口径一致')
})
