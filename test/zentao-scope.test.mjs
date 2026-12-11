/**
 * 禅道数据范围回归测试（不依赖真实禅道，用打桩的 fetch）：
 *
 * 这三条是"密码模式登录后拿到不属于自己的缺陷/需求"的真实根因，必须锁住：
 * 1. 分页：v2 忽略 limit/page，只认 recPerPage + pageID；不翻页会只拿到默认 20 条
 *    （产品 31 只回 20、迭代 173 只回 20）。
 * 2. branch：产品是 branch 类型时，不传 branch=all 只回主干，分支上的数据整批漏掉。
 * 3. 缺陷 browseType=assignedtome 在 v2 上恒为 0 条（该视图只对需求生效），
 *    必须用 unclosed 集合按 assignedTo 本地筛选。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ZentaoClient } from '../index.js'

const BASE = 'http://zentao.example/biz/api.php/v2'

/** 造一个只读的假禅道：按 URL 返回预置分页数据，并记录所有请求。 */
function makeClient(t, handler, storeExtra = {}) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url)
    calls.push({ path: parsed.pathname.replace('/biz/api.php/v2', ''), query: parsed.searchParams, init })
    const result = handler(parsed, init)
    const status = result?.status ?? 200
    const body = status === 200 ? result.body : result.raw
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  }
  t.after(() => {
    globalThis.fetch = original
  })
  const store = {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }),
    ...storeExtra,
  }
  return { client: new ZentaoClient({}, store), calls }
}

/** 会话端点：任何模式下 ensureSession 都要先登录拿 token。 */
function loginBody() {
  return { status: 'success', token: 'tk', user: { account: 'me', realname: '我' } }
}

const pager = (recTotal) => ({ pager: { recTotal, recPerPage: 1000, pageID: 1, pageTotal: 1 } })

test('paged：v2 忽略 limit/page，必须用 recPerPage+pageID 翻页取全', async (t) => {
  const all = Array.from({ length: 31 }, (_unused, index) => ({ id: index + 1, name: `P${index + 1}`, status: 'normal' }))
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      const pageID = Number(url.searchParams.get('pageID') ?? '1')
      const size = Number(url.searchParams.get('recPerPage') ?? '20')
      const start = (pageID - 1) * size
      return { body: { status: 'success', products: all.slice(start, start + size), pager: { recTotal: 31, recPerPage: size, pageID, pageTotal: Math.ceil(31 / size) } } }
    }
    return { body: { status: 'success' } }
  })

  const products = await client.products()
  assert.equal(products.length, 31, '必须取到全部 31 个产品，而不是默认的 20 个')
  // 关键：请求里必须带 recPerPage（默认 20 条），且不能靠会被忽略的 limit 蒙混过关。
  const productCalls = calls.filter((call) => call.path.endsWith('/products'))
  assert.ok(productCalls.length >= 1)
  assert.ok(productCalls.every((call) => Number(call.query.get('recPerPage')) > 20),
    '必须显式放大 recPerPage，默认只回 20 条')
  assert.ok(productCalls.every((call) => call.query.get('limit') === null), '不应该依赖会被忽略的 limit 参数')
})

test('paged：recPerPage 受禅道上限约束时继续翻页取全', async (t) => {
  const all = Array.from({ length: 31 }, (_unused, index) => ({ id: index + 1, name: `P${index + 1}`, status: 'normal' }))
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      const pageID = Number(url.searchParams.get('pageID') ?? '1')
      // 模拟禅道把 recPerPage 压到 20。
      const size = Math.min(20, Number(url.searchParams.get('recPerPage') ?? '20'))
      const start = (pageID - 1) * size
      return { body: { status: 'success', products: all.slice(start, start + size), pager: { recTotal: 31, recPerPage: size, pageID, pageTotal: Math.ceil(31 / size) } } }
    }
    return { body: { status: 'success' } }
  })

  const products = await client.products()
  assert.equal(products.length, 31, '被压到每页 20 条时也必须翻页取全')
  const productCalls = calls.filter((call) => call.path.endsWith('/products'))
  assert.ok(productCalls.length >= 2, '产品接口应该被翻页调用多次')
  assert.ok(productCalls.every((call) => call.query.get('recPerPage') !== null), '每次请求都要带 recPerPage')
})

test('paged：按 recTotal 停止翻页，且对重复页去重', async (t) => {
  // 模拟禅道翻页越界时重复吐最后一页的行为。
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/executions')) {
      const pageID = Number(url.searchParams.get('pageID') ?? '1')
      const rows = pageID === 1 ? [{ id: 1 }, { id: 2 }] : [{ id: 2 }]
      return { body: { status: 'success', executions: rows, pager: { recTotal: 3, recPerPage: 2, pageID, pageTotal: 2 } } }
    }
    return { body: { status: 'success' } }
  })
  const executions = await client.executions()
  const ids = executions.map((item) => item.id).sort((a, b) => a - b)
  assert.deepEqual(ids, [1, 2], '同一 id 不应因翻页重复出现')
})

test('bugs：必须带 branch=all，否则分支上的缺陷会被漏掉', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      const branchAll = url.searchParams.get('branch') === 'all'
      // 只有 branch=all 才返回分支上的 #90001。
      return {
        body: {
          status: 'success',
          bugs: branchAll ? [{ id: 90001, assignedTo: 'me', status: 'resolved', title: '分支上的缺陷' }] : [],
          ...pager(branchAll ? 1 : 0),
        },
      }
    }
    return { body: { status: 'success' } }
  })

  const result = await client.bugs('all', 'unclosed', 1, 1000)
  assert.equal(result.bugs.length, 1)
  assert.equal(result.bugs[0].id, 90001)
  const bugCalls = calls.filter((call) => call.path.includes('/bugs'))
  assert.ok(bugCalls.length > 0)
  assert.ok(bugCalls.every((call) => call.query.get('branch') === 'all'), '每个缺陷列表请求都必须带 branch=all')
})

test('bugs：数据范围收敛为「我创建的 ∪ 指派给我的」，且用 openedbyme 服务端视图', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      const bt = url.searchParams.get('browseType')
      // openedbyme：我创建的（含已关闭，服务端视图不分状态）。
      if (bt === 'openedbyme') {
        return {
          body: {
            status: 'success',
            bugs: [
              { id: 1, openedBy: 'me', assignedTo: 'other', status: 'active', title: '我创建但派给别人的' },
              { id: 9, openedBy: 'me', assignedTo: 'closed', status: 'closed', title: '我创建的已关闭' },
              { id: 3, openedBy: 'other', assignedTo: 'other', status: 'active', title: '跟我无关的' },
            ],
            ...pager(3),
          },
        }
      }
      // unclosed：用来本地筛「指派给我的」。
      if (bt === 'unclosed') {
        return {
          body: {
            status: 'success',
            bugs: [
              { id: 2, openedBy: 'other', assignedTo: 'me', status: 'resolved', title: '指派给我的' },
              { id: 4, openedBy: 'other', assignedTo: 'nobody', status: 'active', title: '没人管的' },
            ],
            ...pager(2),
          },
        }
      }
      // all：仅「全部」视图会用到。
      return { body: { status: 'success', bugs: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  })

  const mine = await client.bugs('all', 'unclosed', 1, 1000)
  // 未关闭视图：我创建的(active) + 指派给我的(resolved)，不含别人的、不含已关闭的。
  assert.deepEqual(mine.bugs.map((bug) => bug.id).sort((a, b) => a - b), [1, 2],
    '只保留「我创建的」或「指派给我的」，且排除与我无关的')
  assert.equal(mine.scope.onlyMine, true, '要把口径回传给界面')
  assert.equal(mine.scope.account, 'me')

  const bugCalls = calls.filter((call) => call.path.includes('/bugs'))
  assert.ok(bugCalls.some((call) => call.query.get('browseType') === 'openedbyme'),
    '「我创建的」必须走服务端 openedbyme 视图（实测可用且与本地筛选一致），而不是下载全库再筛')
  assert.ok(bugCalls.every((call) => call.query.get('branch') === 'all'), '每个缺陷列表请求都必须带 branch=all')
  assert.ok(bugCalls.every((call) => call.query.get('browseType') !== 'assignedtome'),
    'assignedtome 在缺陷上恒为 0，不能再依赖它')
})

test('bugs：全部视图含已关闭，未关闭视图必须自己滤掉 closed', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      // openedbyme 不分状态：里面混着已关闭的缺陷。
      if (url.searchParams.get('browseType') === 'openedbyme') {
        return {
          body: {
            status: 'success',
            bugs: [
              { id: 1, openedBy: 'me', status: 'active', title: '未关闭' },
              { id: 2, openedBy: 'me', status: 'closed', title: '已关闭' },
            ],
            ...pager(2),
          },
        }
      }
      return { body: { status: 'success', bugs: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  })

  const open = await client.bugs('all', 'unclosed', 1, 1000)
  assert.deepEqual(open.bugs.map((bug) => bug.id), [1], '未关闭视图不能带出已关闭缺陷')

  const all = await client.bugs('all', 'all', 1, 1000)
  assert.deepEqual(all.bugs.map((bug) => bug.id).sort((a, b) => a - b), [1, 2], '全部视图要含已关闭')
})

test('bugs：全部视图也用 unclosed 取「指派给我的」，不为 38 条遗留脏数据付全量代价', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      const view = url.searchParams.get('browseType')
      if (view === 'openedbyme') {
        return {
          body: {
            status: 'success',
            bugs: [
              { id: 500, openedBy: 'me', status: 'closed', title: '我创建的已关闭' },
              { id: 501, openedBy: 'me', status: 'active', title: '我创建的未关闭' },
            ],
            ...pager(2),
          },
        }
      }
      if (view === 'unclosed') {
        return {
          body: {
            status: 'success',
            bugs: [{ id: 502, openedBy: 'other', assignedTo: 'me', status: 'active', title: '指派给我的' }],
            ...pager(1),
          },
        }
      }
      return { body: { status: 'success', bugs: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  })

  // 「全部」= 我创建的（含已关闭）+ 未关闭里指派给我的。
  const all = await client.bugs('all', 'all', 1, 1000)
  assert.deepEqual(all.bugs.map((bug) => bug.id).sort((a, b) => a - b), [500, 501, 502],
    '全部视图应含我创建的已关闭缺陷，以及指派给我的未关闭缺陷')
  assert.equal(all.scope.onlyMine, true)

  const bugCalls = calls.filter((call) => call.path.includes('/bugs'))
  assert.ok(bugCalls.every((call) => call.query.get('browseType') !== 'all'),
    '不应为「全部」视图下载全库缺陷（数万 条 / 96s），只用 openedbyme + unclosed')
  assert.ok(bugCalls.some((call) => call.query.get('browseType') === 'openedbyme'), '我创建的要走服务端视图')
  assert.ok(bugCalls.some((call) => call.query.get('browseType') === 'unclosed'), '指派给我的用未关闭集合本地筛')
  assert.ok(bugCalls.every((call) => call.query.get('branch') === 'all'), '必须带 branch=all')
})

test('bugs：结果按「账号+产品+视图」缓存 60s，重复打开不再重扫 29 个产品', async (t) => {
  let bugHits = 0
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      bugHits += 1
      return { body: { status: 'success', bugs: [{ id: 1, openedBy: 'me', status: 'active' }], ...pager(1) } }
    }
    return { body: { status: 'success' } }
  })

  const first = await client.bugs('all', 'unclosed', 1, 1000)
  assert.equal(first.bugs.length, 1)
  const hitsAfterFirst = bugHits

  // 第二次（模拟切回页签）应命中缓存，不再打禅道。
  const second = await client.bugs('all', 'unclosed', 1, 1000)
  assert.equal(second.bugs.length, 1)
  assert.equal(bugHits, hitsAfterFirst, '60s 内重复请求应命中缓存')

  // 换视图/换账号不能复用缓存。
  await client.bugs('all', 'all', 1, 1000)
  assert.ok(bugHits > hitsAfterFirst, '换视图必须重新取（口径不同）')

  // 写操作后缓存立刻失效，避免"已指派给别人却还挂在我名下"。
  client.invalidateMine()
  const hitsBeforeInvalidate = bugHits
  await client.bugs('all', 'all', 1, 1000)
  assert.ok(bugHits > hitsBeforeInvalidate, '写操作后缺陷缓存必须失效')
})

test('bugs：拿不到登录账号时不装作"有数据"，返回空集合并标记 unavailable', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: { status: 'success', token: 'tk', user: {} } }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    // 服务端照常回数据；若实现不校验归属，这些就会冒充"我的缺陷"。
    return { body: { status: 'success', bugs: [{ id: 1, openedBy: 'me', assignedTo: 'me', status: 'active' }], ...pager(1) } }
  }, {
    // 会话与配置里都没有账号 → 无法判定归属。
    read: () => ({ mode: 'password', baseUrl: BASE, account: '', password: '' }),
  })

  const result = await client.bugs('all', 'unclosed', 1, 1000)
  assert.equal(result.scope.unavailable, true, '必须显式标记无法判定归属')
  assert.deepEqual(result.bugs, [], '判定不了归属时宁可返回空，也不能把别人的缺陷当成自己的')
})

test('stories：支持 browseType，且带 branch=all', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 128, name: 'P128', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/128/stories')) {
      const bt = url.searchParams.get('browseType')
      return { body: { status: 'success', stories: bt === 'assignedtome' ? [{ id: 5, title: '我的需求' }] : [], ...pager(1) } }
    }
    return { body: { status: 'success' } }
  })

  const result = await client.stories('all', 'assignedtome')
  assert.equal(result.stories.length, 1)
  const storyCalls = calls.filter((call) => call.path.includes('/stories'))
  assert.ok(storyCalls.every((call) => call.query.get('browseType') === 'assignedtome'), '必须把视图透传给禅道')
  assert.ok(storyCalls.every((call) => call.query.get('branch') === 'all'), '需求列表也要带 branch=all')
})

test('mine：缺陷用 unclosed+branch=all 本地筛选，任务排除 cancel', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [{ id: 812, name: 'E' }], ...pager(1) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      return {
        body: {
          status: 'success',
          bugs: [
            { id: 10, assignedTo: 'me', status: 'resolved', title: '我的缺陷' },
            { id: 11, assignedTo: 'other', status: 'active', title: '别人的' },
          ],
          ...pager(2),
        },
      }
    }
    if (url.pathname.includes('/executions/812/tasks')) {
      return {
        body: {
          status: 'success',
          tasks: [
            { id: 20, assignedTo: 'me', status: 'doing', name: '进行中' },
            { id: 21, assignedTo: 'me', status: 'cancel', name: '已取消' },
            { id: 22, assignedTo: 'me', status: 'done', name: '已完成' },
          ],
          ...pager(3),
        },
      }
    }
    return { body: { status: 'success' } }
  })

  const mine = await client.mine()
  assert.deepEqual(mine.bugs.map((bug) => bug.id), [10], '我的缺陷只保留指派给我的')
  assert.deepEqual(mine.tasks.map((task) => task.id), [20], '已取消/已完成的任务不算待办')
})

test('mine：包含指派给我的需求（总览要有禅道需求这一列）', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    if (url.pathname.includes('/products/14/bugs')) {
      return { body: { status: 'success', bugs: [], ...pager(0) } }
    }
    if (url.pathname.includes('/products/14/stories')) {
      // 需求口径已统一到「我参与的需求」：未关闭池 + 我关闭的。
      const bt = url.searchParams.get('browseType')
      return {
        body: {
          status: 'success',
          stories: bt === 'unclosed'
            ? [
                { id: 12007, assignedTo: 'me', status: 'active', title: '我的需求' },
                { id: 12008, assignedTo: 'other', status: 'active', title: '别人的需求' },
              ]
            : [],
          ...pager(2),
        },
      }
    }
    return { body: { status: 'success' } }
  })

  const mine = await client.mine()
  assert.deepEqual(mine.stories.map((story) => story.id), [12007], 'mine() 必须带出指派给我的需求')
  assert.equal(mine.bugs.length, 0)
})

test('mine：跳过已关闭迭代，避免为拿 0 条任务多打几十个请求', async (t) => {
  const scanned = []
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [], ...pager(0) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return {
        body: {
          status: 'success',
          executions: [
            { id: 1, name: '进行中', status: 'doing' },
            { id: 2, name: '已完成', status: 'closed' },
            { id: 3, name: '待开始', status: 'wait' },
          ],
          ...pager(3),
        },
      }
    }
    const m = url.pathname.match(/\/executions\/(\d+)\/tasks/)
    if (m) {
      scanned.push(Number(m[1]))
      return { body: { status: 'success', tasks: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  })

  await client.mine()
  assert.deepEqual(scanned.sort((a, b) => a - b), [1, 3], '已关闭的迭代不应被扫描')
})

test('names/users：从 /my/work 的完整人员映射取（/users 对普通账号是 403）', async (t) => {
  const people = {
    zhangsan: '张三',
    wangwu: '符小华',
    admin: 'admin',
  }
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: people, tasks: [] } }
    }
    if (url.pathname.endsWith('/users')) {
      // 真实环境：普通账号访问 /users 会 403。
      return { body: { status: 'error', message: 'Not allowed' } }
    }
    return { body: { status: 'success' } }
  })

  const names = await client.names()
  assert.equal(names.get('zhangsan'), '张三', '人员映射必须能拿到')
  assert.equal(names.get('wangwu'), '符小华')
  assert.equal(names.size, 3)

  // 指派下拉用的 users() 也应来自同一份映射，且按账号排序。
  const users = await client.users()
  assert.deepEqual(
    users.map((user) => user.account),
    ['admin', 'wangwu', 'zhangsan'],
    'users() 应按账号排序且不为空',
  )

  const workCalls = calls.filter((call) => call.path.endsWith('/my/work'))
  assert.ok(workCalls.length > 0, '应优先从 /my/work 取人员')
})

test('names：/my/work 不带 users 时回落到 /users', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/my/work')) return { body: { status: 'success', tasks: [] } }
    if (url.pathname.endsWith('/users')) {
      return { body: { status: 'success', users: [{ account: 'zhangsan', realname: '张三' }] } }
    }
    return { body: { status: 'success' } }
  })
  const names = await client.names()
  assert.equal(names.get('zhangsan'), '张三', 'my/work 无 users 时应回落')
})

/** 三个列表接口都返回空的最小 handler。 */
function emptyHandler(url) {
  if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
  if (url.pathname.endsWith('/products')) {
    return { body: { status: 'success', products: [], ...pager(0) } }
  }
  if (url.pathname.endsWith('/executions')) {
    return { body: { status: 'success', executions: [], ...pager(0) } }
  }
  return { body: { status: 'success' } }
}

test('mine：进程重启后从磁盘暖缓存先顶上（避免首屏等 25s）', async (t) => {
  // 模拟"上次进程写下的缓存"：已过新鲜窗口（60s），但仍在 stale 窗口内。
  const saved = {
    at: Date.now() - 90_000,
    value: {
      account: 'me',
      bugs: [{ id: 1, title: '缓存的缺陷', status: 'active' }],
      stories: [{ id: 2, title: '缓存的需求', status: 'active' }],
      tasks: [],
    },
  }
  const { client } = makeClient(t, emptyHandler, {
    getJson: (key) => (key === 'mineCache' ? saved : undefined),
    setJson: () => true,
  })

  const result = await client.mine()
  assert.equal(result.stale, true, '重启后应先用磁盘缓存并标记 stale')
  assert.deepEqual(result.stories.map((story) => story.id), [2], '立刻返回上次的数据')
  assert.deepEqual(result.bugs.map((bug) => bug.id), [1])
  // 后台刷新会补齐（这里数据源为空）。
  await client.mineRefreshing
  const fresh = await client.mine()
  assert.deepEqual(fresh.stories, [], '后台刷新后换成真实数据')
})

test('mine：磁盘缓存账号不匹配时不复用（换账号不能看到别人的数据）', async (t) => {
  const { client } = makeClient(t, emptyHandler, {
    getJson: () => ({
      at: Date.now() - 90_000,
      value: { account: 'someoneelse', bugs: [{ id: 9 }], stories: [{ id: 9 }], tasks: [] },
    }),
    setJson: () => true,
  })
  // 假数据源是空的：如果误用了别人的缓存，这里会看到 id=9。
  const result = await client.mine()
  assert.equal(result.stale, undefined, '账号不匹配时应忽略磁盘缓存，走真实刷新')
  assert.deepEqual(result.stories, [], '绝不能拿到别人缓存的条目')
  assert.deepEqual(result.bugs, [])
})

test('mine：磁盘缓存太旧（超过 stale 上限）时忽略', async (t) => {
  const { client } = makeClient(t, emptyHandler, {
    getJson: () => ({
      // stale 上限已放宽到 1 小时（打开要秒出），这里给 2 小时算隔夜数据。
      at: Date.now() - 2 * 60 * 60 * 1000,
      value: { account: 'me', bugs: [{ id: 9 }], stories: [{ id: 9 }], tasks: [] },
    }),
    setJson: () => true,
  })
  const result = await client.mine()
  assert.notEqual(result.stale, true, '超过 stale 上限的磁盘缓存不能当作可用缓存')
  assert.deepEqual(result.stories, [], '不能把隔夜缓存当结果返回')
})

test('mine：磁盘缓存超过 5 分钟但在 1 小时内仍然复用（打开要秒出）', async (t) => {
  const { client } = makeClient(t, emptyHandler, {
    getJson: () => ({
      at: Date.now() - 10 * 60 * 1000,
      value: { account: 'me', bugs: [{ id: 9 }], stories: [{ id: 9 }], tasks: [] },
    }),
    setJson: () => true,
  })
  const result = await client.mine()
  assert.equal(result.stale, true, '10 分钟前的缓存应直接复用并标记 stale')
  assert.equal(result.cached, true)
  assert.deepEqual(result.stories.map((s) => s.id), [9], '立刻用缓存出数据')
})

test('mine：刷新成功后把结果写回磁盘（供下次重启预热）', async (t) => {
  const written = []
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    if (url.pathname.includes('/stories')) {
      return { body: { status: 'success', stories: [{ id: 7, assignedTo: 'me', status: 'active', title: '需求' }], ...pager(1) } }
    }
    return { body: { status: 'success', bugs: [], ...pager(0) } }
  }, {
    getJson: () => undefined,
    setJson: (key, value) => {
      written.push({ key, value })
      return true
    },
  })

  await client.mine()
  const saved = written.find((entry) => entry.key === 'mineCache')
  assert.ok(saved, '应把结果写回磁盘')
  assert.equal(saved.value.value.account, 'me')
  assert.equal(saved.value.value.stories.length, 1)
})

test('mine：三类扫描并行，各自并发有上限', async (t) => {
  let inflight = 0
  let peak = 0
  // 40 个产品 + 40 个迭代，验证并发被限制而不是一次性全发。
  const body = {
    status: 'success',
    products: Array.from({ length: 40 }, (_unused, index) => ({ id: index + 1, name: `P${index + 1}`, status: 'normal' })),
    executions: Array.from({ length: 40 }, (_unused, index) => ({ id: 1000 + index, name: `E${index}`, status: 'doing' })),
    bugs: [],
    stories: [],
    tasks: [],
    ...pager(40),
  }
  const original = globalThis.fetch
  globalThis.fetch = async (url) => {
    const path = new URL(url).pathname.replace('/biz/api.php/v2', '')
    if (path.endsWith('/users/login')) {
      return new Response(JSON.stringify(loginBody()), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    inflight += 1
    peak = Math.max(peak, inflight)
    await new Promise((resolve) => setTimeout(resolve, 5))
    inflight -= 1
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = { read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }) }
  const local = new ZentaoClient({}, store)
  await local.mine()
  // 三类扫描（缺陷/需求/任务）并行，每类上限 8，所以峰值不会到 40+。
  assert.ok(peak > 8, `三类并行应超过单池上限，实测峰值 ${peak}`)
  assert.ok(peak <= 24, `总并发应受控（3×8=24），实测峰值 ${peak}`)
})

test('mine：缓存过期但未太旧时先回旧数据，并在后台刷新', async (t) => {
  let hits = 0
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    if (url.pathname.includes('/stories')) {
      hits += 1
      return {
        body: {
          status: 'success',
          stories: [{ id: 100 + hits, assignedTo: 'me', status: 'active', title: '需求' }],
          ...pager(1),
        },
      }
    }
    return { body: { status: 'success', bugs: [], ...pager(0) } }
  })

  const first = await client.mine()
  assert.equal(first.cached, false)
  const firstId = first.stories[0].id

  // 把缓存时间往前拨到"刚过期"，下次调用应该立刻回旧数据。
  client.mineCache.at = Date.now() - 61_000
  const stale = await client.mine()
  assert.equal(stale.stale, true, '过期后应返回 stale 标记，而不是让界面干等')
  assert.equal(stale.stories[0].id, firstId, 'stale 期间仍返回上一次的数据')
  assert.equal(stale.cached, true)

  // 后台刷新会补齐新数据（等它跑完）。
  await client.mineRefreshing
  const fresh = await client.mine()
  assert.equal(fresh.cached, true)
  assert.notEqual(fresh.stories[0].id, firstId, '后台刷新后应换成新数据')
})

test('mine：缓存太旧（超过 stale 上限）时同步刷新', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [], ...pager(0) } }
    }    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    return { body: { status: 'success' } }
  })

  await client.mine()
  // 拨到远超 1 小时的 stale 上限：必须重新取，不能一直吐旧数据。
  client.mineCache.at = Date.now() - 2 * 60 * 60 * 1000
  const result = await client.mine()
  assert.equal(result.cached, false, '超过 stale 上限时必须重新取')
  assert.notEqual(result.stale, true)
})

/**
 * 真机复现的回归：需求指派报「禅道接口返回空响应」，但禅道里其实已经改成功了。
 *
 * 根因：禅道保存成功时回 HTTP 200 + 0 字节（content-type 仍是 text/html），
 * 旧代码把所有空体都当成"会话失效"，于是重登重试 → 再拿一次空体 → 抛 502，
 * 而写操作已经落库。这里锁死两条：
 *   1. 写操作空体 = 成功，不能抛错；
 *   2. 写操作的业务失败（status:fail）不该触发重登重试。
 */
/**
 * 「需求指派给别人了，但历史记录里没有这条」的根因回归。
 *
 * 实测三种对象的指派行为**不一致**，不能一概而论：
 *   - 需求：通用 PUT 带 assignedTo 会改库、但**不写 action 历史** → 必须走 /assignTo
 *   - 缺陷：通用 PUT 就写历史
 *   - 缺陷：通用 PUT **连处理人都不会改**（200 但仍指给原人）→ 必须走 /assignTo
 *   - 任务：通用 PUT 写历史，而 /assignTo 被拒（`Execution is not allowed.`，盲目改过去会把指派打挂）
 */
test('assign：需求走专用 /assignTo（通用 edit 不写历史）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET' })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    // 需求同值预检会读一次现值：这里返回一个**不同**的处理人，让指派照常发出。
    if (path === '/stories/12004') return { body: { status: 'success', story: { id: 12004, assignedTo: 'someoneelse' } } }
    return { body: {} } // 写操作成功 = 200 空体
  })

  await client.assign('story', 12004, 'sunqi')
  const put = calls.find((call) => call.method === 'PUT')
  assert.ok(put, '应发出一次 PUT')
  assert.equal(put.path, '/stories/12004/assignTo', '需求必须打专用 /assignTo，它才会写历史')
})

/**
 * ⚠️ 这条测试**曾经断言缺陷走通用 edit**，那是**错的**（实测纠正）。
 *
 * 真机实测 `PUT /bugs/{id}` 带 assignedTo：返回 200「保存成功」，
 * 但**处理人完全没变、也没有任何 action** —— 又一次静默失效。
 * 对照 `PUT /bugs/{id}/assignTo`：处理人真的变了并写入 assigned 历史（含备注）。
 * 所以缺陷必须和需求一样走专用端点。
 */
test('assign：缺陷必须走专用 /assignTo（通用 edit 实测静默失效）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  await client.assign('bug', 90002, 'sunqi')

  const put = calls.find((call) => call.method === 'PUT')
  assert.ok(put, '应发出一次 PUT')
  assert.equal(put.path, '/bugs/90002/assignTo', '缺陷必须走专用 /assignTo（通用 edit 不改处理人）')
  const sent = JSON.parse(String(put.body))
  assert.equal(sent.assignedTo, 'sunqi')
})

test('assign：任务仍走通用 edit，且不得走 /assignTo', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  await client.assign('task', 99001, 'sunqi')
  const puts = calls.filter((call) => call.method === 'PUT')
  assert.deepEqual(puts.map((call) => call.path), ['/tasks/99001'], '任务走通用 edit')
  // 实测 `PUT /tasks/{id}/assignTo` 被拒（"Execution is not allowed."），不能改过去。
  assert.ok(
    !puts.some((call) => call.path.includes('/assignTo')),
    '任务不能走 /assignTo（实测被拒）',
  )
  // 白名单必须放行 assignedTo：pickFields 按白名单过滤，
  // 漏掉就等于发一个不含处理人的 PUT —— 禅道返回 200 但处理人没变（静默失效）。
  const sent = JSON.parse(String(puts[0].body))
  assert.equal(sent.assignedTo, 'sunqi', '任务的请求体必须真的带上 assignedTo')
})

/**
 * 缺陷「编辑」里换处理人的回归。
 *
 * 真机实测：通用 `PUT /bugs/{id}` 带 assignedTo **连处理人都不会改**
 * （返回 200「保存成功」，但库里的 assignedTo 没变、也没有 action）。
 * 所以缺陷 edit 换人时也必须先补一次专用 `/assignTo`，和需求同样处理。
 */
test('act：缺陷 edit 换人时先补一条 /assignTo，再打通用 edit', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    // 现值：当前处理人是别人，所以要真的换人。
    if (path === '/bugs/90002') return { body: { status: 'success', bug: { id: 90002, assignedTo: 'someoneelse', title: 't' } } }
    return { body: {} }
  })

  await client.act('bug', 90002, 'edit', { assignedTo: 'sunqi', pri: 2 })

  const writes = calls.filter((call) => call.method === 'PUT')
  assert.deepEqual(
    writes.map((call) => call.path),
    ['/bugs/90002/assignTo', '/bugs/90002'],
    '必须先走专用 /assignTo 补历史，再走通用 edit 落其它字段',
  )
  const assignBody = JSON.parse(String(writes[0].body))
  assert.equal(assignBody.assignedTo, 'sunqi', '专用端点负责真正改处理人')
  const editBody = JSON.parse(String(writes[1].body))
  assert.equal(editBody.pri, 2, '通用 edit 仍要落其它字段')
})

test('act：缺陷 edit 没换人时不多发 /assignTo', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    if (path === '/bugs/90002') return { body: { status: 'success', bug: { id: 90002, assignedTo: 'sunqi', title: 't' } } }
    return { body: {} }
  })

  await client.act('bug', 90002, 'edit', { assignedTo: 'sunqi', pri: 3 })
  const writes = calls.filter((call) => call.method === 'PUT').map((call) => call.path)
  assert.deepEqual(writes, ['/bugs/90002'], '同值指派不该发 /assignTo')
})

test('act：缺陷 edit 白名单必须放行 assignedTo（否则指派静默失效）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    if (path === '/bugs/90002') return { body: { status: 'success', bug: { id: 90002, assignedTo: 'someoneelse', title: 't' } } }
    return { body: {} }
  })

  await client.act('bug', 90002, 'edit', { assignedTo: 'sunqi', pri: 2 })
  // 换人时先发 /assignTo 补历史，通用 edit 则是**第二个** PUT。
  const puts = calls.filter((call) => call.method === 'PUT')
  const editPut = puts.find((call) => call.path === '/bugs/90002')
  assert.ok(editPut, '应发出通用 edit（PUT /bugs/{id}）')
  const sent = JSON.parse(String(editPut.body))
  assert.equal(sent.assignedTo, 'sunqi', 'assignedTo 不能被白名单过滤掉')
  assert.equal(sent.pri, 2, '同一请求里的其它字段照常放行')
})

/**
 * 「编辑需求时顺手换了处理人，历史里没有这条」的回归。
 *
 * 需求编辑表单里也有「指派给」，走到这里仍是通用 edit；禅道 `story::update()`
 * 会改库但不写 action，于是又出现一条"无声改派"。必须补一次专用 /assignTo。
 */
test('act：需求 edit 换人时先补一条 /assignTo 历史，再打通用 edit', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    // 现值读出来是「我」，目标是 sunqi —— 确实换人了。
    if (path === '/stories/12001' && (init.method ?? 'GET') === 'GET') {
      return { body: { status: 'success', story: { id: 12001, title: '需求', assignedTo: 'zhangsan' } } }
    }
    return { body: {} }
  })

  await client.act('story', 12001, 'edit', { title: '改标题', assignedTo: 'sunqi' })

  const writes = calls.filter((call) => call.method === 'PUT').map((call) => call.path)
  assert.deepEqual(
    writes,
    ['/stories/12001/assignTo', '/stories/12001'],
    '必须先走 /assignTo 补历史，再走通用 edit 落其它字段',
  )
  // 顺序反了的话 assignedTo 已是新值，assignTo 的 old == new 会被禅道短路，历史照样为空。
  const assignBody = JSON.parse(String(calls.find((call) => call.path === '/stories/12001/assignTo').body))
  assert.equal(assignBody.assignedTo, 'sunqi', '补历史的这次指派要带上目标处理人')
})

test('act：需求 edit 没换人时不多发 /assignTo（也不多读详情）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    if (path === '/stories/12001' && (init.method ?? 'GET') === 'GET') {
      return { body: { status: 'success', story: { id: 12001, title: '需求', assignedTo: 'sunqi' } } }
    }
    return { body: {} }
  })

  // 处理人没变：只该有一次通用 edit，绝不该凭空多出一条指派记录。
  await client.act('story', 12001, 'edit', { title: '改标题', assignedTo: 'sunqi' })
  let writes = calls.filter((call) => call.method === 'PUT').map((call) => call.path)
  assert.deepEqual(writes, ['/stories/12001'], '同值指派不该发 /assignTo')

  // 表单压根没带 assignedTo（比如只改日期）：连现值都不用读，别给编辑动作加延迟。
  calls.length = 0
  await client.act('story', 12001, 'edit', { title: '只改标题' })
  const detailReads = calls.filter((call) => call.method === 'GET' && call.path === '/stories/12001')
  assert.equal(detailReads.length, 0, '不带 assignedTo 时不应预读详情')
  writes = calls.filter((call) => call.method === 'PUT').map((call) => call.path)
  assert.deepEqual(writes, ['/stories/12001'], '不带 assignedTo 时只发通用 edit')
})

test('写操作返回 200 空体时判成功，不再重登后误报「空响应」', async (t) => {
  const calls = []
  let loginCount = 0
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET' })
    if (path.endsWith('/users/login')) {
      loginCount += 1
      return new Response(JSON.stringify(loginBody()), { status: 200 })
    }
    // 需求同值预检会先 GET 一次现值：这里回一个"当前是别人"，
    // 让指派真的发出去（本测试要验的是**写操作空体**的判定）。
    if (path === '/stories/12005' && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ status: 'success', story: { id: 12005, assignedTo: 'someoneelse' } }), { status: 200 })
    }
    // 关键：PUT 保存成功 = 200 + 空体（content-type 是 text/html）。
    return new Response('', { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' } })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }),
  }
  const client = new ZentaoClient({}, store)

  const result = await client.assign('story', 12005, 'lisi')
  assert.equal(result.ok, true, '指派应判成功，而不是抛「禅道接口返回空响应」')
  assert.equal(loginCount, 1, '空体不该被当成会话失效而重登')

  // 指派走专用的 /assignTo（它才会写 assigned 历史）；空体同样只该写一次。
  const puts = calls.filter((call) => call.method === 'PUT' && call.path.endsWith('/stories/12005/assignTo'))
  assert.equal(puts.length, 1, '写请求只该发一次，不能重试后再写一遍')
})

test('assign：需求的备注必须与指派同一个请求发出（并写进历史）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  await client.assign('story', 12004, 'sunqi', '这个需求转给你跟进')
  const put = calls.find((call) => call.method === 'PUT')
  assert.ok(put, '应发出一次 PUT')
  assert.equal(put.path, '/stories/12004/assignTo', '需求仍走专用 /assignTo')
  const sent = JSON.parse(String(put.body))
  assert.equal(sent.assignedTo, 'sunqi')
  // 实测依据：story-assignTo 表单的 name 含 comment，所以专用端点收这个字段。
  // 分两个请求发会产生"指派成功、备注丢失"的半成品，必须一次带齐。
  assert.equal(sent.comment, '这个需求转给你跟进', '备注必须与指派一起发出')
  assert.equal(
    calls.filter((call) => call.method === 'PUT').length,
    1,
    '备注与指派不能拆成两次写（否则可能只成功一半）',
  )
})

test('assign：缺陷的备注随专用 /assignTo 一起发出（不会静默丢弃）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  await client.assign('bug', 90002, 'sunqi', '请按附件复现')
  const put = calls.find((call) => call.method === 'PUT')
  assert.equal(put.path, '/bugs/90002/assignTo', '缺陷走专用 /assignTo')
  const sent = JSON.parse(String(put.body))
  assert.equal(sent.assignedTo, 'sunqi')
  // 实测依据（真机）：`PUT /bugs/{id}/assignTo` 写入的 assigned 历史里
  // comment 就是这条备注；而通用 `PUT /bugs/{id}` 会静默忽略 assignedTo。
  assert.equal(sent.comment, '请按附件复现', '备注必须与指派一起发出')
})

test('assign：不传备注时不发空的 comment 字段', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    // 需求同值预检要读到"当前是别人"，指派才会真的发出。
    if (path === '/stories/12004') return { body: { status: 'success', story: { id: 12004, assignedTo: 'someoneelse' } } }
    return { body: {} }
  })

  await client.assign('bug', 90002, 'sunqi')
  await client.assign('story', 12004, 'sunqi', '   ') // 纯空白也视为没填
  for (const call of calls.filter((c) => c.method === 'PUT')) {
    const sent = JSON.parse(String(call.body))
    assert.equal(sent.comment, undefined, `${call.path} 不该写入空的备注字段`)
    assert.equal(sent.assignedTo, 'sunqi')
  }
})

test('assign：需求指派给「同一个人」时短路并给出说明（禅道不写历史）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    // 当前处理人就是目标 → 禅道会短路，不发写请求。
    if (path === '/stories/12004') return { body: { status: 'success', story: { id: 12004, assignedTo: 'sunqi' } } }
    return { body: {} }
  })

  const result = await client.assign('story', 12004, 'sunqi', '备注')
  // 真机实测：`PUT /stories/{id}/assignTo` 在 old == new 时**不写任何 action**。
  // 与其发一个静默无效的请求，不如直接告诉用户"处理人没变、禅道不会记历史"。
  assert.equal(result.unchanged, true, '同值指派应标记 unchanged')
  assert.match(String(result.note), /没有变化|不会.*历史/, '要给出可展示的说明')
  assert.equal(
    calls.filter((call) => call.method === 'PUT').length,
    0,
    '同值指派不该发写请求（发了也不会留下任何记录）',
  )
})

test('assign：缺陷指派给「同一个人」仍照常发出（实测会写历史）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  // 与需求不同：真机实测缺陷 `bug::assign()` 即使同值也会写一条 assigned 历史，
  // 所以这里**不能**做同值短路，否则会吞掉用户本想要的那条记录。
  const result = await client.assign('bug', 90002, 'sunqi')
  assert.equal(result.unchanged, undefined, '缺陷同值指派不做短路')
  const put = calls.find((call) => call.method === 'PUT')
  assert.equal(put.path, '/bugs/90002/assignTo', '照常发出专用指派请求')
})

test('assign：任务的指派备注显式拒绝，而不是静默丢掉', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  // 实测任务编辑表单没有 comment 字段，所以备注无处可写。
  // 若假装成功，用户会以为备注写进禅道了——必须明确报错。
  await assert.rejects(
    () => client.assign('task', 99001, 'sunqi', '顺手说一句'),
    /任务的指派不支持备注/,
    '任务带备注应明确报错',
  )
  assert.equal(
    calls.filter((call) => call.method === 'PUT').length,
    0,
    '被拒绝时不该向禅道发出任何写请求',
  )

  // 不带备注时任务指派照常可用（回归：别把正常路径也拦了）。
  await client.assign('task', 99001, 'sunqi')
  const put = calls.find((call) => call.method === 'PUT')
  assert.equal(put.path, '/tasks/99001', '任务指派仍走通用 edit')
})

test('act：assign 走 assign() 而不是通用动作表（需求才不会丢历史）', async (t) => {
  const calls = []
  const { client } = makeClient(t, (url, init = {}) => {
    const path = url.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET', body: init.body })
    if (path.endsWith('/users/login')) return { body: loginBody() }
    return { body: {} }
  })

  // 面板的 ActionBar 统一发 action='assign'。若它落进 ACTION_SPEC 当普通动作处理，
  // 需求就会退回"改得动库但不写历史"的老毛病。
  await client.act('story', 12004, 'assign', { assignedTo: 'sunqi', comment: '转派说明' })
  const put = calls.find((call) => call.method === 'PUT')
  assert.equal(put.path, '/stories/12004/assignTo', 'act(assign) 必须路由到专用端点')
  const sent = JSON.parse(String(put.body))
  assert.equal(sent.comment, '转派说明', '备注一并带出')
})

test('写操作的业务失败（status:fail）直接报错，不重登重试', async (t) => {
  const calls = []
  let loginCount = 0
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    calls.push({ path, method: init.method ?? 'GET' })
    if (path.endsWith('/users/login')) {
      loginCount += 1
      return new Response(JSON.stringify(loginBody()), { status: 200 })
    }
    if (path.endsWith('/stories/12005') && (init.method ?? 'GET') === 'GET') {
      return new Response(JSON.stringify({ status: 'success', story: { id: 12005, title: '需求标题' } }), { status: 200 })
    }
    // 指派人不存在 → 禅道回 status:fail（实测 200 + 50 字节）。
    return new Response(JSON.stringify({ status: 'fail', message: 'User does not exist.' }), { status: 200 })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }),
  }
  const client = new ZentaoClient({}, store)

  await assert.rejects(() => client.assign('story', 12005, 'zzz_nobody'), /User does not exist/)
  assert.equal(loginCount, 1, '业务失败不是会话失效，不该重登')
  const puts = calls.filter((call) => call.method === 'PUT')
  assert.equal(puts.length, 1, '业务失败不该重试写一次')
})

test('读操作的空体仍按会话失效处理（重登后重试）', async (t) => {
  const original = globalThis.fetch
  let logins = 0
  let storyReads = 0
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    if (path.endsWith('/users/login')) {
      logins += 1
      return new Response(JSON.stringify(loginBody()), { status: 200 })
    }
    if (path.includes('/stories')) {
      storyReads += 1
      // 第一次空体（会话被撞掉），重登后第二次给正常数据。
      if (storyReads === 1) return new Response('', { status: 200 })
      return new Response(JSON.stringify({ status: 'success', stories: [{ id: 1, assignedTo: 'me', title: '需求' }], ...pager(1) }), { status: 200 })
    }
    return new Response(JSON.stringify({ status: 'success', ...pager(0) }), { status: 200 })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = {
    read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }),
  }
  const client = new ZentaoClient({}, store)

  // 读空体必须重试，重试后拿到真实数据（不能被当成"成功但空"）。
  const payload = await client.request('/stories?status=all')
  assert.equal(payload.stories.length, 1, '读空体重登重试后应拿到数据')
  assert.ok(logins >= 2, '读空体应触发重登')
})

/**
 * 冷启动快路径：用服务端 `/my/work?type=assignedTo` 一次拿到"指派给我"，
 * 取代逐产品逐迭代的 168 次请求（实测全量扫描 49s）。
 * 快路径只负责"先出数据"，权威结果仍由后台全量扫描校正。
 */
test('mine：无缓存时先用 /my/work 快路径出数据，并打后台全量扫描校正', async (t) => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    const mode = parsed.searchParams.get('mode')
    calls.push({ path, mode, type: parsed.searchParams.get('type') })

    if (path.endsWith('/users/login')) {
      return new Response(JSON.stringify(loginBody()), { status: 200 })
    }
    if (path.endsWith('/products')) {
      return new Response(JSON.stringify({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) }), { status: 200 })
    }
    if (path.endsWith('/executions')) {
      return new Response(JSON.stringify({ status: 'success', executions: [], ...pager(0) }), { status: 200 })
    }
    // 快路径：一次给一条指派给我的需求。
    if (path.endsWith('/my/work') && parsed.searchParams.get('type') === 'assignedTo') {
      const key = mode === 'bug' ? 'bugs' : mode === 'story' ? 'stories' : 'tasks'
      const body = { status: 'success', pager: { recTotal: 1, pageTotal: 1, pageID: 1, recPerPage: 1000 } }
      body[key] = mode === 'story'
        ? { 7: { id: 7, title: '快路径需求', status: 'active', assignedTo: 'me', deleted: '0' } }
        : []
      return new Response(JSON.stringify(body), { status: 200 })
    }
    // /my/work 的其它用途（取人名）与逐产品扫描。
    if (path.endsWith('/my/work')) {
      return new Response(JSON.stringify({ status: 'success', users: { me: '我' } }), { status: 200 })
    }
    if (path.endsWith('/stories')) {
      return new Response(JSON.stringify({ status: 'success', stories: [{ id: 7, assignedTo: 'me', status: 'active', title: '快路径需求' }], ...pager(1) }), { status: 200 })
    }
    return new Response(JSON.stringify({ status: 'success', bugs: [], ...pager(0) }), { status: 200 })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = { read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }) }
  const client = new ZentaoClient({}, store)

  const result = await client.mine()
  assert.equal(result.cached, false, '冷启动第一次不算缓存命中')
  assert.equal(result.partial, true, '应标记为快路径的临时结果')
  assert.deepEqual(result.stories.map((s) => s.id), [7], '快路径应立刻给出指派的条目')

  const fastCalls = calls.filter((c) => c.path.endsWith('/my/work') && c.type === 'assignedTo')
  assert.ok(fastCalls.length >= 1, '应走 /my/work?type=assignedTo 快路径')
  assert.ok(
    !calls.some((c) => /\/products\/\d+\/bugs/.test(c.path)),
    '首屏不应等待逐产品缺陷全量扫描',
  )
})

test('mine：快路径三个维度全空时退回全量扫描（不把"空"当结果）', async (t) => {
  const original = globalThis.fetch
  let bugScans = 0
  globalThis.fetch = async (url) => {
    const parsed = new URL(url)
    const path = parsed.pathname.replace('/biz/api.php/v2', '')
    if (path.endsWith('/users/login')) return new Response(JSON.stringify(loginBody()), { status: 200 })
    if (path.endsWith('/products')) {
      return new Response(JSON.stringify({ status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) }), { status: 200 })
    }
    if (path.endsWith('/executions')) {
      return new Response(JSON.stringify({ status: 'success', executions: [], ...pager(0) }), { status: 200 })
    }
    // 快路径恒空 → 不足以证明"我没有待办"。
    if (path.endsWith('/my/work') && parsed.searchParams.get('type') === 'assignedTo') {
      return new Response(JSON.stringify({ status: 'success', bugs: [], stories: [], tasks: [], pager: { recTotal: 0, pageTotal: 0, pageID: 1 } }), { status: 200 })
    }
    if (path.endsWith('/my/work')) {
      return new Response(JSON.stringify({ status: 'success', users: { me: '我' } }), { status: 200 })
    }
    if (/\/products\/\d+\/bugs/.test(path)) {
      bugScans += 1
      return new Response(JSON.stringify({ status: 'success', bugs: [{ id: 900 + bugScans, assignedTo: 'me', status: 'active', title: '扫描到的缺陷' }], ...pager(1) }), { status: 200 })
    }
    if (path.endsWith('/stories')) {
      return new Response(JSON.stringify({ status: 'success', stories: [], ...pager(0) }), { status: 200 })
    }
    return new Response(JSON.stringify({ status: 'success', tasks: [], ...pager(0) }), { status: 200 })
  }
  t.after(() => {
    globalThis.fetch = original
  })

  const store = { read: () => ({ mode: 'password', baseUrl: BASE, account: 'me', password: 'pw', token: '', cookie: '' }) }
  const client = new ZentaoClient({}, store)

  const result = await client.mine()
  assert.ok(bugScans > 0, '快路径全空时必须退回逐产品全量扫描')
  assert.equal(result.bugs.length, 1, '权威扫描结果要能被拿到')
  assert.equal(result.partial, undefined, '这是权威结果，不是快路径结果')
})

/**
 * 「需求已经转派出去，工作台里还挂在我名下」的根因回归。
 *
 * 写操作从来没失效过 mine() 的聚合缓存（60s 新鲜 + 1h stale），
 * 于是转派后刷新页面仍然命中旧快照，看起来就是"指派了但没更新"。
 */
test('act：写操作成功后立即失效「我的待办」缓存（内存 + 磁盘）', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [], ...pager(0) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    // 写操作：禅道成功时回 200 空体。
    if (url.pathname.includes('/stories/')) return { body: {} }
    return { body: { status: 'success' } }
  })

  // 先塞一份"已经过期但仍在 stale 窗口内"的内存缓存，模拟刷新页面时会命中的旧快照。
  client.mineCache = {
    at: Date.now() - 90_000,
    value: { account: 'me', bugs: [], tasks: [], stories: [{ id: 12004, title: '已转派的需求' }] },
  }
  const before = await client.mine()
  assert.equal(before.stale, true, '前提：旧快照确实会被命中（就是这个 bug 的现场）')
  assert.deepEqual(before.stories.map((s) => s.id), [12004], '旧快照里还挂着我名下的需求')

  await client.act('story', 12004, 'edit', { title: '已转派的需求', assignedTo: 'sunqi' })

  assert.equal(client.mineCache, undefined, '写成功后内存缓存必须被清掉')
  assert.equal(client.mineFastCache, undefined, '快路径快照也要一并清掉')

  const after = await client.mine()
  assert.notEqual(after.stale, true, '不能再拿旧快照糊弄界面')
  assert.deepEqual(after.stories, [], '转派出去的需求不应再出现在「我的」列表里')
})

test('act：写操作同时清掉磁盘快照（否则进程重启会把旧数据捞回来）', async (t) => {
  const deleted = []
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.includes('/stories/')) return { body: {} }
    return { body: { status: 'success', products: [], executions: [], ...pager(0) } }
  }, {
    getJson: () => undefined,
    setJson: () => true,
    deleteJson: (key) => {
      deleted.push(key)
      return true
    },
  })

  await client.act('story', 12004, 'edit', { assignedTo: 'sunqi' })
  assert.deepEqual(deleted, ['mineCache'], '必须删除磁盘上的 mineCache 快照')
})

test('create：失效聚合缓存', async (t) => {
  const deleted = []
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.includes('/bugs')) return { body: {} }
    return { body: { status: 'success', products: [], executions: [], ...pager(0) } }
  }, {
    getJson: () => undefined,
    setJson: () => true,
    deleteJson: (key) => {
      deleted.push(key)
      return true
    },
  })

  // module 是禅道必填项（不传会报「所属模块不能为空」），夹具要带上。
  await client.create('bug', { productID: 14, title: '新缺陷', module: 0 })
  assert.deepEqual(deleted, ['mineCache'], '新建要失效缓存')
})

/**
 * 删除被彻底禁用：不可逆的高危操作一律去禅道网页做。
 *
 * 这条锁住四层入口，避免以后有人"顺手"把删除加回来（或只删了按钮、留着接口）。
 */
test('删除被彻底禁用：act / remove / batchAct 全部 403，且不打禅道', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    return { body: { status: 'success', products: [], executions: [], ...pager(0) } }
  })

  for (const kind of ['bug', 'task', 'story']) {
    // 1) 通过 act('delete')
    await assert.rejects(
      async () => client.act(kind, 1, 'delete', {}),
      (error) => error.status === 403 && /禅道网页|Deletion is not available/.test(error.message),
      `${kind} 的 act('delete') 必须被拒绝`,
    )
    // 2) 通过 remove()
    await assert.rejects(
      async () => client.remove(kind, 1),
      (error) => error.status === 403,
      `${kind} 的 remove() 必须被拒绝`,
    )
    // 3) 通过 batchAct('delete')（批量删除更危险，必须在入口拦）
    await assert.rejects(
      async () => client.batchAct(kind, [1, 2], 'delete', {}),
      (error) => error.status === 403,
      `${kind} 的批量删除必须被拒绝`,
    )
  }

  // 关键：被拒时**完全不能**发出 DELETE 请求（含批量循环里的逐条 DELETE）。
  const deletes = calls.filter((call) => call.init?.method === 'DELETE')
  assert.deepEqual(deletes, [], '任何删除请求都不能打到禅道')
})

test('mine({ force: true })：跳过缓存直接跑权威扫描', async (t) => {
  let scans = 0
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/products')) {
      return { body: { status: 'success', products: [{ id: 14, name: 'P14', status: 'normal' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/executions')) {
      return { body: { status: 'success', executions: [], ...pager(0) } }
    }
    if (/\/products\/\d+\/bugs/.test(url.pathname)) {
      scans += 1
      return { body: { status: 'success', bugs: [{ id: 700 + scans, assignedTo: 'me', status: 'active', title: '缺陷' }], ...pager(1) } }
    }
    if (url.pathname.endsWith('/stories')) {
      return { body: { status: 'success', stories: [], ...pager(0) } }
    }
    return { body: { status: 'success', tasks: [], ...pager(0) } }
  })

  // 塞一份新鲜缓存：默认 mine() 会命中它，force 必须无视它。
  client.mineCache = {
    at: Date.now(),
    value: { account: 'me', bugs: [{ id: 1, title: '缓存里的缺陷' }], tasks: [], stories: [] },
  }
  assert.equal((await client.mine()).cached, true, '前提：新鲜缓存会被命中')

  scans = 0
  const forced = await client.mine({ force: true })
  assert.ok(scans > 0, 'force 必须真的重新扫描禅道')
  assert.deepEqual(forced.bugs.map((bug) => bug.id), [700 + scans], '返回的是权威扫描结果，不是缓存')
  assert.equal(forced.generatedAt !== undefined, true, '应带上数据生成时刻供界面提示新鲜度')
})

/**
 * 「右上角搜索没生效」的回归。
 *
 * 旧实现逐个产品/迭代拉一页再本地过滤，而 v2 忽略 `limit`（只回 20 条）、
 * 且任务只扫前 12 个迭代 —— 搜真实关键词几乎必然 0 结果。
 * 现在必须走服务端 `/search/index?words=`。
 */
test('search：走服务端 /search/index（参数名是 words，不是 keyword）', async (t) => {
  const { client, calls } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/search/index')) {
      return {
        body: {
          status: 'success',
          results: {
            0: { objectType: 'bug', objectID: '12009', title: '示例项目- <span class=\'text-danger\'>示例</span>问题' },
            1: { objectType: 'story', objectID: '647', title: '示例平台需求' },
            2: { objectType: 'case', objectID: '999', title: '用例不该出现在结果里' },
          },
          pager: { recTotal: 3 },
        },
      }
    }
    if (/\/bugs\/12009$/.test(url.pathname)) {
      return { body: { status: 'success', bug: { id: 12009, title: '示例项目', assignedTo: 'me', status: 'closed', pri: 3 } } }
    }
    if (/\/stories\/647$/.test(url.pathname)) {
      return { body: { status: 'success', story: { id: 647, title: '示例平台需求', assignedTo: 'me', status: 'closed', pri: 2 } } }
    }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: { me: '我' }, ...pager(0) } }
    }
    return { body: { status: 'success', ...pager(0) } }
  })

  const result = await client.search('示例', 6)

  const used = calls.find((call) => call.path.endsWith('/search/index'))
  assert.ok(used, '必须请求服务端搜索接口')
  assert.equal(used.query.get('words'), '示例', '参数名必须是 words（用 keyword 会静默返回 0 条）')

  assert.deepEqual(result.bugs.map((b) => b.id), [12009])
  assert.deepEqual(result.stories.map((s) => s.id), [647])
  // 搜索接口标题里带高亮 HTML，必须剥掉，否则界面会显示标签原文
  assert.ok(!result.bugs[0].title.includes('<span'), '高亮标签必须被剥成纯文本')
  assert.equal(result.bugs[0].title, '示例项目- 示例问题')
  // 不支持的 objectType 不该混进来
  assert.equal(result.tasks.length, 0)
  // 处理人用人员表补成中文
  assert.equal(result.bugs[0].assignedToName, '我')
})

test('search：纯数字按编号查，且只认 ID 完全相同的结果（服务端会带噪声）', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/search/index')) {
      return {
        body: {
          status: 'success',
          // 服务端全文匹配会顺带匹到无关对象（实测搜 12003 会带出 bug #17001）
          results: {
            0: { objectType: 'bug', objectID: '17001', title: '示例统计问题' },
            1: { objectType: 'story', objectID: '12003', title: '示例产品功能需求' },
          },
          pager: { recTotal: 2 },
        },
      }
    }
    if (/\/stories\/12003$/.test(url.pathname)) {
      return { body: { status: 'success', story: { id: 12003, title: '示例产品功能需求', assignedTo: 'sunqi', status: 'active', pri: 2 } } }
    }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: { sunqi: '齐倩倩' }, ...pager(0) } }
    }
    // bug #17001 不该被展示；stories/12003 命中；其余 404
    return { body: { status: 'success', ...pager(0) } }
  })

  const result = await client.search('12003', 6)
  assert.deepEqual(result.stories.map((s) => s.id), [12003])
  assert.deepEqual(result.bugs.map((b) => b.id), [], '编号搜索不该带出 ID 不同的噪声结果')
})

test('search：编号搜不到时按 ID 直接查详情兜底（服务端编号搜索不可靠）', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    // 服务端搜索对这个编号返回 0 条（实测 "12001" 搜需求就是 0）
    if (url.pathname.endsWith('/search/index')) {
      return { body: { status: 'success', results: {}, pager: { recTotal: 0 } } }
    }
    // 但按 ID 直接查详情能拿到（同号既可能是需求也可能是缺陷）
    if (/\/stories\/12001$/.test(url.pathname)) {
      return { body: { status: 'success', story: { id: 12001, title: '示例规则管理需求', assignedTo: 'sunqi', status: 'active', pri: 2 } } }
    }
    if (/\/bugs\/12001$/.test(url.pathname)) {
      return { body: { status: 'success', bug: { id: 12001, title: '示例文件名建议', assignedTo: 'me', status: 'closed', pri: 3 } } }
    }
    if (/\/tasks\/12001$/.test(url.pathname)) {
      return { status: 404, raw: JSON.stringify({ status: 'fail', message: 'Not found' }) }
    }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: { sunqi: '齐倩倩', me: '我' }, ...pager(0) } }
    }
    return { body: { status: 'success', ...pager(0) } }
  })

  const result = await client.search('12001', 6)
  // 同号在两种对象下都存在，两个都要显示（否则用户会以为搜错了）
  assert.deepEqual(result.stories.map((s) => s.id), [12001])
  assert.deepEqual(result.bugs.map((b) => b.id), [12001])
  assert.deepEqual(result.tasks, [], '不存在的类型不该凭空造一条')
  assert.equal(result.stories[0].assignedToName, '齐倩倩')
})

test('search：服务端搜索失败时不报错，降级为按 ID 兜底', async (t) => {
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/search/index')) {
      return { status: 403, raw: JSON.stringify({ status: 'fail', message: 'Not allowed' }) }
    }
    if (/\/stories\/12001$/.test(url.pathname)) {
      return { body: { status: 'success', story: { id: 12001, title: '需求', assignedTo: 'me', status: 'active' } } }
    }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: { me: '我' }, ...pager(0) } }
    }
    return { body: { status: 'success', ...pager(0) } }
  })

  // 老版本禅道没有该接口 / 权限受限时，不该把用户的关键词搜索直接打挂
  const result = await client.search('12001', 6)
  assert.deepEqual(result.stories.map((s) => s.id), [12001])

  // 非数字关键词 + 服务端不可用时，安静地返回空，而不是抛异常
  const empty = await client.search('示例', 6)
  assert.deepEqual([empty.bugs, empty.tasks, empty.stories], [[], [], []])
})

test('search：结果缓存 60 秒（重复搜索不打第二条请求）', async (t) => {
  let searchCalls = 0
  const { client } = makeClient(t, (url) => {
    if (url.pathname.endsWith('/users/login')) return { body: loginBody() }
    if (url.pathname.endsWith('/search/index')) {
      searchCalls += 1
      return { body: { status: 'success', results: {}, pager: { recTotal: 0 } } }
    }
    if (url.pathname.endsWith('/my/work')) {
      return { body: { status: 'success', users: {}, ...pager(0) } }
    }
    return { body: { status: 'success', ...pager(0) } }
  })

  await client.search('示例', 6)
  await client.search('示例', 6)
  assert.equal(searchCalls, 1, '同一关键词 60 秒内应命中缓存')
})
