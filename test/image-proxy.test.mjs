/**
 * 图片代理路由的离线集成测试。
 *
 * 背景：禅道的 zentaosid 是 `path=/biz/; HttpOnly` 且没有 SameSite=None，浏览器按 Lax 处理。
 * 工作台页面在 127.0.0.1:3080、禅道在别的 host，跨站 <img> 不会带上 Cookie，截图必然裂。
 * 因此前端改成请求同源代理 `/zentao-panel/api/image?src=<禅道绝对地址>`，由 Host 侧带 Cookie 取图。
 *
 * 这里用假的 client 替换真实禅道，只验证路由层的行为：
 * 前缀剥离（不能拼成 /biz/biz/...）、来源校验、类型校验、二进制响应头、异常状态码。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRoutes } from '../index.js'

/** 最小的 PNG 头，用来断言回吐的确实是图片字节。 */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])

/** 构造一个受控的假禅道客户端。 */
function fakeClient(overrides = {}) {
  const calls = []
  return {
    calls,
    webBaseUrl: 'http://zentao.test/biz',
    async fileBinary(fileId) {
      calls.push(String(fileId))
      return { body: PNG, contentType: 'image/png' }
    },
    ...overrides,
  }
}

/** 取图片代理路由。 */
function imageRoute(client) {
  // 不传 store，走非工作台路由那段；handler 仍需 ctx.connection，缺省即跳过信任检查。
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/image')
  assert.ok(route, '未注册图片代理路由')
  return route
}

/** 造一个最小的假 req/res，采集写出的响应。 */
function invoke(handler, url) {
  const req = {
    url,
    method: 'GET',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
  }
  const captured = { status: undefined, headers: undefined, body: undefined }
  const res = {
    writeHead(status, headers) {
      captured.status = status
      captured.headers = headers
    },
    end(body) {
      captured.body = body
    },
  }
  return handler(req, res).then(() => captured)
}

test('图片代理：按 file ID 向禅道取图，并回吐二进制', async () => {
  const client = fakeClient()
  const captured = await invoke(imageRoute(client).handler, '/zentao-panel/api/image?file=190001')
  // 关键：前端只传文件 ID，真正的地址由 Host 侧拼，避免这个口变成任意 URL 读取器。
  assert.deepEqual(client.calls, ['190001'])
  assert.equal(captured.status, 200)
  assert.equal(captured.headers['content-type'], 'image/png')
  assert.equal(captured.headers['content-length'], PNG.byteLength)
  assert.deepEqual(captured.body, PNG)
})

test('图片代理：file 必须是纯数字，其余一律拒绝且不触碰禅道', async () => {
  const client = fakeClient()
  const route = imageRoute(client)

  for (const query of [
    'file=http%3A%2F%2Fevil.test%2Fa.png',
    'file=../secret',
    'file=1%27',
    'file=',
    '',
  ]) {
    const captured = await invoke(route.handler, `/zentao-panel/api/image${query === '' ? '' : `?${query}`}`)
    assert.equal(captured.status, 400, `应拒绝：${query}`)
    assert.match(JSON.parse(captured.body).error, /非法的 file/)
  }
  assert.deepEqual(client.calls, [], '被拒绝的请求不应访问禅道')
})

test('图片代理：登录失效按 401 上报，不把登录页当成图片吐出去', async () => {
  const client = fakeClient({
    async fileBinary() {
      throw Object.assign(new Error('禅道登录已失效，请重新在「设置」里保存账号密码'), { status: 401 })
    },
  })
  const captured = await invoke(imageRoute(client).handler, '/zentao-panel/api/image?file=1')
  assert.equal(captured.status, 401)
  assert.match(JSON.parse(captured.body).error, /登录已失效/)
})

test('图片代理：非图片类型与 SVG 都转 415', async () => {
  for (const message of ['不支持的资源类型：text/html（#1）', '不支持的资源类型：image/svg+xml（#1）']) {
    const client = fakeClient({
      async fileBinary() {
        throw Object.assign(new Error(message), { status: 415 })
      },
    })
    const captured = await invoke(imageRoute(client).handler, '/zentao-panel/api/image?file=1')
    assert.equal(captured.status, 415)
  }
})

test('图片代理：非 GET 方法转 405', async () => {
  const client = fakeClient()
  const req = {
    url: '/zentao-panel/api/image?file=1',
    method: 'POST',
    headers: { host: '127.0.0.1:3080' },
    socket: { remoteAddress: '127.0.0.1' },
  }
  const captured = { status: undefined }
  const res = {
    writeHead(status) {
      captured.status = status
    },
    end() {},
  }
  await imageRoute(client).handler(req, res)
  assert.equal(captured.status, 405)
  assert.deepEqual(client.calls, [])
})

test('其它路由仍返回 JSON（图片分支没有影响原有协议）', async () => {
  const client = fakeClient({ async bug() { return { id: 1 } } })
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/bug')
  const captured = await invoke(route.handler, '/zentao-panel/api/bug?id=1')
  assert.equal(captured.status, 200)
  assert.deepEqual(JSON.parse(captured.body), { bug: { id: 1 } })
})

test('fileBinary：只放行位图，登录页 HTML 与 SVG 都被拒（真实客户端行为）', async () => {
  const { ZentaoClient } = await import('../index.js')
  const base = 'http://zentao.test/biz/api.php/v2'
  const store = { read: () => ({ baseUrl: base, account: 'a', password: 'p', mode: 'password' }) }
  const client = new ZentaoClient({}, store)
  // 跳过真实登录：直接给一个会话。
  client.session = { token: 'tk', user: {} }

  /** 用假 fetch 替换全局，按文件 ID 返回不同内容。 */
  const withFetch = async (bodies, run) => {
    const original = globalThis.fetch
    globalThis.fetch = async (url) => {
      const id = new URL(url).pathname.match(/\/files\/(\d+)\/download/)?.[1]
      const entry = bodies[id]
      if (entry === undefined) return new Response('nope', { status: 404 })
      return new Response(entry.body, {
        status: 200,
        headers: { 'content-type': entry.type, ...(entry.filename ? { 'content-disposition': `attachment; filename=${entry.filename}` } : {}) },
      })
    }
    try {
      return await run()
    } finally {
      globalThis.fetch = original
    }
  }
  const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

  // 真图片（禅道下载口返回 octet-stream，靠 disposition 的文件名判类型）
  const okPng = await withFetch(
    { 1: { body: PNG_BYTES, type: 'application/octet-stream', filename: 'image.png' } },
    () => client.fileBinary('1'),
  )
  assert.equal(okPng.contentType, 'image/png')

  // Content-Type 骗人是图片、内容却是 HTML → 被文件头挡住
  await assert.rejects(
    () =>
      withFetch(
        { 3: { body: '<!DOCTYPE html><html>登录已超时', type: 'application/octet-stream', filename: 'a.png' } },
        () => client.fileBinary('3'),
      ),
    /资源内容不是图片/,
  )

  // SVG 直接不放行
  await assert.rejects(
    () =>
      withFetch(
        { 4: { body: '<svg onload="alert(1)"/>', type: 'image/svg+xml', filename: 'a.svg' } },
        () => client.fileBinary('4'),
      ),
    /不支持的资源类型/,
  )

  // 非数字 file 参数在客户端也会被挡
  await assert.rejects(() => client.fileBinary('http://evil.test/a.png'), /非法的 file/)

  // 禅道返回 401/403 → 明确提示重新登录
  const original = globalThis.fetch
  globalThis.fetch = async () => new Response('{}', { status: 401 })
  await assert.rejects(() => client.fileBinary('5'), /登录已失效/)
  globalThis.fetch = original
})

/** 取任务列表路由。 */
function tasksRoute(client) {
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/tasks')
  assert.ok(route, '未注册 /tasks 路由')
  return route
}

/** 调用一个路由并按 JSON 解析出参。 */
async function callJson(handler, url) {
  const captured = await invoke(handler, url)
  return JSON.parse(captured.body)
}

test('任务列表：Cookie 模式下不带 execution 也返回我的任务（不再报参数缺失）', async () => {
  // 关键回归：/tasks 早期无条件走 numberParam，Cookie 模式没有迭代 → 报
  // 「缺少或非法的参数 execution」，禅道任务 tab 整页加载失败。
  const client = {
    settings: { mode: 'cookie' },
    async tasks(execution) {
      // 复刻真实实现的分支：Cookie 模式忽略 execution。
      return { tasks: [{ id: 1, name: '我的任务' }], execution }
    },
  }
  const body = await callJson(tasksRoute(client).handler, '/zentao-panel/api/tasks')
  assert.equal(body.error, undefined, `不应报错，实际：${body.error}`)
  assert.equal(body.tasks.length, 1)

  // execution= 空串同样视为未提供。
  const empty = await callJson(tasksRoute(client).handler, '/zentao-panel/api/tasks?execution=')
  assert.equal(empty.error, undefined)
})

test('任务列表：非 Cookie 模式传了 execution 会透传，缺参数由业务层报错', async () => {
  const seen = []
  const client = {
    settings: { mode: 'password' },
    async tasks(execution) {
      seen.push(execution)
      if (!Number.isFinite(Number(execution)) || Number(execution) <= 0) {
        throw Object.assign(new Error('缺少或非法的参数 execution'), { status: 400 })
      }
      return { tasks: [] }
    },
  }
  await callJson(tasksRoute(client).handler, '/zentao-panel/api/tasks?execution=42')
  assert.deepEqual(seen, [42], '合法 execution 应透传为数字')

  // 缺参数时业务层报错（路由本身不再抛 502/参数错）。
  const captured = await invoke(tasksRoute(client).handler, '/zentao-panel/api/tasks')
  assert.match(String(captured.body), /缺少或非法的参数 execution/)
})

/** 取需求列表路由。 */
function storiesRoute(client) {
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/stories')
  assert.ok(route, '未注册 /stories 路由')
  return route
}

test('需求列表：只回「我参与的需求」，不再接受 product/status 透传', async () => {
  // 口径已收敛到 myStories()：路由不再把 product/status 当"禅道视图"透传，
  // 因为范围与状态过滤都在业务层按"我参与的需求"统一决定（含已关闭，供全生命周期跟踪）。
  const seen = []
  const client = {
    async myStories(options) {
      seen.push(options ?? {})
      return { stories: [], scope: { account: 'me', onlyMine: true, unavailable: false } }
    },
  }

  const call = storiesRoute(client).handler
  assert.ok(call, '未注册 /stories 路由')

  // 带一堆参数也不该被透传成 browseType —— 一律走统一的 myStories。
  await callJson(call, '/zentao-panel/api/stories?product=all')
  assert.equal(seen.length, 1, '路由应调用 myStories')
  assert.equal(seen.at(-1).force, false, '默认不强制刷新')

  await callJson(call, '/zentao-panel/api/stories?product=221&status=assignedbyme')
  assert.equal(seen.length, 2, '带其它参数仍走 myStories')
  assert.ok(!('product' in seen.at(-1)), 'product 不应被透传给业务层（口径由台账+字段决定）')

  // refresh=1 走强制刷新。
  await callJson(call, '/zentao-panel/api/stories?refresh=1')
  assert.equal(seen.at(-1).force, true, 'refresh=1 应强制刷新')
})

test('缺陷列表：assignedtome 由业务层翻译，路由原样透传视图名', async () => {
  const seen = []
  const client = {
    async bugs(product, browseType) {
      seen.push({ product, browseType })
      return { bugs: [] }
    },
  }
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/bugs')
  assert.ok(route, '未注册 /bugs 路由')

  await callJson(route.handler, '/zentao-panel/api/bugs?product=all&status=assignedtome')
  assert.deepEqual(seen.at(-1), { product: 'all', browseType: 'assignedtome' })

  // 非法 status 回落 unclosed（不是 all：默认看未关闭）。
  await callJson(route.handler, '/zentao-panel/api/bugs?product=all&status=bogus')
  assert.equal(seen.at(-1).browseType, 'unclosed')
})

test('缺陷列表：不传 status 时服务端默认 unclosed（与前端默认一致）', async () => {
  const seen = []
  const client = {
    async bugs(product, browseType) {
      seen.push({ product, browseType })
      return { bugs: [] }
    },
  }
  const route = buildRoutes(client, {}, undefined).find((item) => item.path === '/zentao-panel/api/bugs')
  await callJson(route.handler, '/zentao-panel/api/bugs?product=all')
  assert.equal(seen.at(-1).browseType, 'unclosed', '默认必须是未关闭，而不是把已关闭也算进来')
})
