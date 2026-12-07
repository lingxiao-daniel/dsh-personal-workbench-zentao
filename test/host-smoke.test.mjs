/**
 * Host 集成冒烟测试（不依赖真实禅道）：
 * - WorkbenchStore 真实打开 + CRUD + 风险配置；
 * - lib/workitems buildWorkbench 合并（禅道降级路径）；
 * - 风险配置保存后 buildWorkbench 立即生效。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchStore, DEFAULT_RISK_CONFIG } from '../lib/workbench-store.mjs'
import { buildWorkbench } from '../lib/workitems.mjs'
import { buildRoutes } from '../index.js'

function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-host-'))
  const path = join(dir, 'workbench.db')
  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}

const NOW = new Date(2026, 10, 24, 10, 0, 0)

test('store CRUD + 风险配置', (t) => {
  const store = makeStore(t)
  const task = store.createTask({ title: '冒烟任务', due: '2026-11-20' }, { defaultOwner: '张三' })
  assert.equal(task.owner, '张三')
  assert.equal(store.listTasks().length, 1)
  const updated = store.updateTask(task.id, { status: 'done' })
  assert.equal(updated.progress, 100)
  assert.equal(store.deleteTask(task.id).ok, true)
  assert.equal(store.listTasks().length, 0)

  store.setRiskConfig({ ...DEFAULT_RISK_CONFIG, dueSoonDays: 7 })
  assert.equal(store.getRiskConfig().dueSoonDays, 7)
})

test('buildWorkbench：禅道降级 + 线下风险实时按配置变化', (t) => {
  const store = makeStore(t)
  // 12 天后到期：默认窗口（7 天）外 → 不告警
  store.createTask({ title: '远期任务', due: '2026-12-06' })
  const offline = store.listTasks()

  // 默认 dueSoonDays=7 → 12 天后不告警（禅道降级只产生 warning）
  const before = buildWorkbench({ zentao: null, zentaoWarning: 'down', offline }, { now: NOW, riskConfig: store.getRiskConfig() })
  assert.equal(before.items[0].risk.level, 'none')
  assert.equal(before.warnings.length, 1)

  // 放宽到 14 天 → 同一任务变成中风险（证明配置改动能实时生效）
  store.setRiskConfig({ ...DEFAULT_RISK_CONFIG, dueSoonDays: 14 })
  const after = buildWorkbench({ zentao: null, offline }, { now: NOW, riskConfig: store.getRiskConfig() })
  assert.equal(after.items[0].risk.level, 'medium')
  assert.ok(after.items[0].risk.reasons.some((r) => r.code === 'due_soon'))
})

/**
 * 总览默认不显示已完成条目。
 *
 * 真机复现：线下任务里有一条 done、到期日最早（2026-11-26），
 * 因为它的风险恒为 none、而排序是"风险 → 截止日"，它直接排到了第 1 条，
 * 把真正待办的事挤了下去。
 */
test('总览 /workitems 默认隐藏已完成；includeDone=1 时才返回', async (t) => {
  const store = makeStore(t)
  store.createTask({ title: '已完成的软著申请', status: 'done', due: '2026-11-26' })
  store.createTask({ title: '待办部署支撑', status: 'todo', due: '2026-12-01' })
  store.createTask({ title: '进行中版本测试', status: 'doing', due: '2026-12-04' })

  // 禅道侧不可用 → 只返回线下，避免测试依赖网络。
  const client = {
    store: undefined,
    settings: { mode: 'password' },
    async mine() {
      throw new Error('offline test')
    },
  }
  const route = buildRoutes(client, {}, store).find((item) => item.path === '/zentao-panel/api/workitems')
  assert.ok(route, '未注册 /workitems 路由')

  /** 调一次路由并解析返回。 */
  const call = async (url) => {
    const req = {
      url,
      method: 'GET',
      headers: { host: '127.0.0.1:3080' },
      socket: { remoteAddress: '127.0.0.1' },
    }
    let body = ''
    await route.handler(req, { writeHead() {}, end(chunk) { body = chunk ?? '' } })
    return JSON.parse(body)
  }

  const dflt = await call('/zentao-panel/api/workitems')
  assert.equal(dflt.items.length, 2, '默认应只返回未完成的 2 条')
  assert.ok(
    dflt.items.every((item) => item.status !== 'done'),
    '默认列表里不能出现已完成条目',
  )
  assert.equal(dflt.items[0].title, '待办部署支撑', '已完成不再排到最前')

  const withDone = await call('/zentao-panel/api/workitems?includeDone=1')
  assert.equal(withDone.items.length, 3, 'includeDone=1 时把已完成也带回来')
  assert.ok(withDone.items.some((item) => item.status === 'done'))

  // 显式按状态筛选时不能被默认过滤吃掉（否则"看已完成"永远为空）。
  const onlyDone = await call('/zentao-panel/api/workitems?status=done')
  assert.equal(onlyDone.items.length, 1, '显式 status=done 时应能查到已完成')
  assert.equal(onlyDone.items[0].title, '已完成的软著申请')
})

test('总览默认过滤覆盖禅道侧已完成状态（closed/cancelled）', async (t) => {
  const store = makeStore(t)
  const client = {
    settings: { mode: 'password' },
    async mine() {
      return {
        bugs: [{ id: 1, title: '已关闭缺陷', status: 'closed', statusText: '已关闭', ownerName: '我' }],
        tasks: [{ id: 2, name: '已取消任务', status: 'cancelled', statusText: '已取消', assignedToName: '我', progress: 0 }],
        stories: [{ id: 3, title: '激活需求', status: 'active', statusText: '激活', assignedToName: '我' }],
      }
    },
  }
  const route = buildRoutes(client, {}, store).find((item) => item.path === '/zentao-panel/api/workitems')
  const req = { url: '/zentao-panel/api/workitems', method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } }
  let body = ''
  await route.handler(req, { writeHead() {}, end(chunk) { body = chunk ?? '' } })
  const parsed = JSON.parse(body)
  assert.equal(parsed.items.length, 1, '只应剩下未完成的需求')
  assert.equal(parsed.items[0].id, '3')
})

/**
 * `/session-links` 路由（P1-3 的 Step 1）。
 *
 * 这个口是"面板 ↔ 会话"关联的唯一入口，前端拿到 sessionId 后回写、卡片再据此
 * 显示状态徽标。所以三件事必须成立：能写、能读回来、能解除。
 */
test('session-links：POST 写入关联，GET 读回，unlink 解除', async (t) => {
  const store = makeStore(t)
  // currentAccount() 取 client.session.user.account；给它一个账号，关联才会按账号落库。
  const client = {
    settings: { mode: 'password' },
    session: { user: { account: 'zhangsan', realname: '张三' } },
    async mine() {
      throw new Error('offline test')
    },
  }
  const route = buildRoutes(client, {}, store).find((item) => item.path === '/zentao-panel/api/session-links')
  assert.ok(route, '未注册 /session-links 路由')

  /** 调一次路由（GET / POST 都走这里）。 */
  const call = async (method, body) => {
    const req = {
      url: '/zentao-panel/api/session-links',
      method,
      headers: { host: '127.0.0.1:3080' },
      socket: { remoteAddress: '127.0.0.1' },
      // readJsonBody 会读 req；给出最小可读流形状。
      on(event, handler) {
        if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body)))
        if (event === 'end') handler()
        return this
      },
    }
    let text = ''
    await route.handler(req, { writeHead() {}, end(chunk) { text += chunk ?? '' } })
    return JSON.parse(text)
  }

  // 初始为空。
  assert.deepEqual((await call('GET')).links, [])

  // 写入一条缺陷的关联。
  const written = await call('POST', { kind: 'bug', id: 301, sessionId: 's-abc', workspaceId: 'ws1' })
  assert.equal(written.ok, true)
  assert.equal(written.links.length, 1)
  assert.equal(written.links[0].key, 'zentao:bug:301', 'key 必须与 WorkItem.key 同构')
  assert.equal(written.links[0].sessionId, 's-abc')

  // GET 要能读回来（前端每次打开面板都靠它）。
  const read = await call('GET')
  assert.equal(read.account, 'zhangsan', '要带上当前账号，便于前端核对')
  assert.equal(read.links.length, 1)
  assert.equal(read.links[0].id, '301')

  // 解除跟踪。
  const unlinked = await call('POST', { kind: 'bug', id: 301, unlink: true })
  assert.equal(unlinked.ok, true)
  assert.equal(unlinked.removed, true)
  assert.deepEqual(unlinked.links, [])
})

test('session-links：参数不全时拒绝（不写脏关联）', async (t) => {
  const store = makeStore(t)
  const client = {
    settings: { mode: 'password' },
    session: { user: { account: 'zhangsan' } },
    async mine() {
      throw new Error('offline test')
    },
  }
  const route = buildRoutes(client, {}, store).find((item) => item.path === '/zentao-panel/api/session-links')

  const call = async (body) => {
    const req = {
      url: '/zentao-panel/api/session-links',
      method: 'POST',
      headers: { host: '127.0.0.1:3080' },
      socket: { remoteAddress: '127.0.0.1' },
      on(event, handler) {
        if (event === 'data') handler(Buffer.from(JSON.stringify(body)))
        if (event === 'end') handler()
        return this
      },
    }
    let status = 0
    let text = ''
    await route.handler(req, {
      writeHead(code) {
        status = code
      },
      end(chunk) {
        text += chunk ?? ''
      },
    })
    return { status, body: JSON.parse(text) }
  }

  // 缺 sessionId：必须拒绝，否则会写出一行以后对不上人的关联。
  const noSession = await call({ kind: 'bug', id: 1 })
  assert.equal(noSession.status, 400)
  assert.match(noSession.body.error, /sessionId/)

  // 缺 kind / id：同样拒绝。
  const noKind = await call({ id: 1, sessionId: 's' })
  assert.equal(noKind.status, 400)

  // 未知 kind（不在白名单）：拒绝。
  const badKind = await call({ kind: 'requirement', id: 1, sessionId: 's' })
  assert.equal(badKind.status, 400)

  // 一条都没落库。
  assert.deepEqual(store.listSessionLinks('zhangsan'), [])
})