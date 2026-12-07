/**
 * 凭据泄漏防护测试（批次 5 新增 cookie 之后）。
 *
 * 背景：批次 5 把网页端长期 cookie（`za`/`zp`）写进了 account.json。
 * 那是一份**等同于登录态**的凭据——拿到它就能以该用户身份读禅道数据。
 * 因此必须确认它不会从任何 HTTP 路由漏出去。
 *
 * 这类问题"看一眼代码觉得没问题"最不可靠（将来加字段时很容易顺手带上），
 * 所以这里对**真实路由返回值**做断言。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkbenchStore } from '../lib/workbench-store.mjs'
import { buildRoutes } from '../index.js'

/** 造一个"凭据里带着 cookie"的环境，并返回可调用的路由表。 */
function makeEnv(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-secret-'))
  const accountFile = join(dir, 'account.json')
  // 故意写入一份带 cookie 的凭据，模拟用户已登录过网页端。
  writeFileSync(
    accountFile,
    JSON.stringify({
      baseUrl: 'http://example.invalid/biz/api.php/v2',
      account: 'someone',
      password: 'secret-password',
      loggedOut: false,
      cookie: { za: 'ZA_SECRET_VALUE', zp: 'ZP_SECRET_VALUE', zentaosid: 'SID_SECRET' },
    }),
    { mode: 0o600 },
  )
  const store = new WorkbenchStore(join(dir, 'workbench.db')).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  // 直接构造 AccountStore（从 index.js 导出）以复用真实 read() 逻辑。
  return { store, accountFile, dir }
}

/** 调一个路由并返回解析后的响应体文本。 */
async function callRoute(route, url, method = 'GET', body) {
  const req = {
    url,
    method,
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
    on(event, handler) {
      if (event === 'data' && body !== undefined) handler(Buffer.from(JSON.stringify(body)))
      if (event === 'end') handler()
      return this
    },
  }
  let text = ''
  await route.handler(req, {
    writeHead() {},
    end(chunk) {
      text += chunk ?? ''
    },
  })
  return text
}

test('凭据泄漏：configView 不返回 cookie（只回 hasPassword 之类布尔）', async (t) => {
  const { store, accountFile } = makeEnv(t)
  // 用真实 AccountStore 验证 read() 确实读到了 cookie（否则后面的"没泄漏"没有意义）。
  const mod = await import('../index.js')
  const AccountStore = mod.AccountStore
  // 不能静默跳过：跳过会让"没泄漏"变成一个没测到的结论。
  assert.equal(typeof AccountStore, 'function', 'AccountStore 必须导出，否则本条测试失去前提')
  const account = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })
  const view = account.read()
  assert.equal(view.cookie?.za, 'ZA_SECRET_VALUE', '前提：store 确实读到了 cookie')
  assert.equal(view.cookie?.zp, 'ZP_SECRET_VALUE')

  // 路由层：用最小 client 桩，只验证 configView 的输出形状。
  const client = {
    store: { read: () => ({ baseUrl: 'http://x/biz/api.php/v2', account: 'someone', password: 'secret-password', cookie: { za: 'ZA_SECRET_VALUE' }, stored: true }) },
    baseUrl: 'http://x/biz/api.php/v2',
    account: 'someone',
    password: 'secret-password',
    session: { token: 'T', user: { account: 'someone', realname: '某人' } },
    async ensureSession() { return this.session },
  }
  const route = buildRoutes(client, {}, store).find((r) => r.path === '/zentao-panel/api/config')
  assert.ok(route, '应注册 /config 路由')
  const text = await callRoute(route, '/zentao-panel/api/config')

  // 关键断言：响应里不能出现任何 cookie 值，也不能出现 cookie 字段本身。
  assert.doesNotMatch(text, /ZA_SECRET_VALUE/, 'cookie 值绝不能出现在 /config 响应里')
  assert.doesNotMatch(text, /ZP_SECRET_VALUE/, 'cookie 值绝不能出现在 /config 响应里')
  assert.doesNotMatch(text, /"cookie"/, '/config 不应返回 cookie 字段')
  // 密码同样不能回传。
  assert.doesNotMatch(text, /secret-password/, '密码绝不能出现在响应里')
  // 但要有"是否已配置"的信息供界面使用。
  const parsed = JSON.parse(text)
  assert.equal(parsed.hasPassword, true, '应只回布尔 hasPassword')
  assert.equal(parsed.account, 'someone')
})

test('凭据泄漏：所有 GET 路由的响应都不含 cookie 值', async (t) => {
  const { store } = makeEnv(t)
  const client = {
    store: { read: () => ({ baseUrl: 'http://x/biz/api.php/v2', account: 'someone', password: 'p', cookie: { za: 'ZA_SECRET_VALUE' }, stored: true }) },
    baseUrl: 'http://x/biz/api.php/v2',
    account: 'someone',
    password: 'p',
    session: { token: 'T', user: { account: 'someone', realname: '某人' } },
    async ensureSession() { return this.session },
    // 其余业务方法给空实现，保证路由不因缺方法而抛（抛了也测不到泄漏）。
    async products() { return [] },
    async executions() { return [] },
    async users() { return [] },
    async currentAccount() { return 'someone' },
    async mine() { return { bugs: [], stories: [], tasks: [] } },
    async myStories() { return { stories: [], scope: {} } },
    async scopeAssignedBy() { return undefined },
    settings: { mode: 'password' },
  }
  const routes = buildRoutes(client, {}, store)
  const leaked = []
  for (const route of routes) {
    // 只查 GET 类（写操作需要 body 且语义不同）。
    for (const url of [route.path, `${route.path}?id=1`]) {
      let text
      try {
        text = await callRoute(route, url)
      } catch {
        continue
      }
      if (/ZA_SECRET_VALUE|ZP_SECRET_VALUE|SID_SECRET/.test(text)) leaked.push(`${route.path} (${url})`)
    }
  }
  assert.deepEqual(leaked, [], `这些路由泄漏了 cookie：${leaked.join(', ')}`)
})

test('凭据泄漏：/config 的字段集是白名单（新增字段不会自动带出）', async (t) => {
  const { store } = makeEnv(t)
  const client = {
    store: {
      read: () => ({
        baseUrl: 'http://x/biz/api.php/v2',
        account: 'someone',
        password: 'p',
        cookie: { za: 'Z' },
        stored: true,
        // 故意塞一个"未来的敏感字段"，确认它不会被自动带出。
        futureSecretField: 'MUST_NOT_LEAK',
      }),
    },
    baseUrl: 'http://x/biz/api.php/v2',
    account: 'someone',
    password: 'p',
    session: { token: 'T', user: { account: 'someone' } },
    async ensureSession() { return this.session },
  }
  const route = buildRoutes(client, {}, store).find((r) => r.path === '/zentao-panel/api/config')
  const parsed = JSON.parse(await callRoute(route, '/zentao-panel/api/config'))
  assert.doesNotMatch(JSON.stringify(parsed), /MUST_NOT_LEAK/, 'configView 必须是白名单，不能整份 settings 回传')
  // 明确列出允许的键，将来加字段时这条测试会提醒补白名单。
  assert.deepEqual(
    Object.keys(parsed).sort(),
    ['account', 'baseUrl', 'error', 'hasPassword', 'loggedIn', 'mode', 'stored', 'user'].sort(),
    'configView 的字段集应与预期完全一致（多了少了都要显式确认）',
  )
})

// ---------- cookie 持久化本身（批次 5 新增能力） ----------

test('cookie 持久化：saveCookies 后 read() 能拿回，且不破坏账号密码', async (t) => {
  const { accountFile } = makeEnv(t)
  const { AccountStore } = await import('../index.js')
  const store = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })

  store.saveCookies({ za: 'NEW_ZA', zp: 'NEW_ZP' })
  const view = store.read()
  assert.equal(view.cookie.za, 'NEW_ZA')
  assert.equal(view.cookie.zp, 'NEW_ZP')
  // 关键：存 cookie **不能**把账号密码冲掉（saveCookies 重写了整个文件）。
  assert.equal(view.account, 'someone', '账号必须保留')
  assert.equal(view.password, 'secret-password', '密码必须保留')
  assert.equal(view.baseUrl, 'http://example.invalid/biz/api.php/v2', '地址必须保留')
})

test('cookie 持久化：退出登录（clear）必须同时作废 cookie', async (t) => {
  const { accountFile } = makeEnv(t)
  const { AccountStore } = await import('../index.js')
  const store = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })
  assert.equal(store.read().cookie.za, 'ZA_SECRET_VALUE', '前提：本来有 cookie')

  store.clear()
  const view = store.read()
  assert.deepEqual(view.cookie, {}, '退出后 cookie 必须清空——否则"退出"等于没退')
  assert.equal(view.password, '', '密码同样清空')
  assert.equal(view.account, 'someone', '账号保留，便于重新登录')
})

test('cookie 持久化：换账号（save）必须清掉旧账号的 cookie', async (t) => {
  const { accountFile } = makeEnv(t)
  const { AccountStore } = await import('../index.js')
  const store = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })
  assert.equal(store.read().cookie.za, 'ZA_SECRET_VALUE', '前提：本来有 cookie')

  // 换成**另一个账号**：旧 cookie 属旧账号，必须清（否则会拿旧登录态查新账号的数据）。
  store.save({ baseUrl: 'http://other/biz/api.php/v2', account: 'other', password: 'pw2' })
  assert.deepEqual(store.read().cookie, {}, '换账号后不应残留上一个账号的 cookie')
  assert.deepEqual(JSON.parse(readFileSync(accountFile, 'utf8')).cookie, {}, '磁盘上也要清掉')

  // 重新读一个实例也要一致（防止只清了内存）。
  const reread = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })
  assert.deepEqual(reread.read().cookie, {})
})

test('cookie 持久化：同账号重填密码时应保留仍有效的 cookie', async (t) => {
  const { accountFile } = makeEnv(t)
  const { AccountStore } = await import('../index.js')
  const store = new AccountStore(accountFile, { baseUrl: '', account: '', password: '' })

  // 同一个账号改密码（cookie 仍属该账号、通常仍有效）。
  store.save({ baseUrl: 'http://example.invalid/biz/api.php/v2', account: 'someone', password: 'new-password' })
  const view = store.read()
  assert.equal(view.password, 'new-password', '新密码要生效')
  assert.equal(view.cookie.za, 'ZA_SECRET_VALUE', '同账号不该丢掉仍有效的 cookie')
  // cookie 字段必须是对象（写成 '' 会让下游按字符串索引、读不到）。
  assert.equal(typeof view.cookie, 'object')
})

