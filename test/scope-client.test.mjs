/**
 * 作用域客户端测试（批次 5 / P2-1）。
 *
 * 本批次的解析层全是"实测踩过的坑"，每一条都**不会报错、只会静默给错数据**：
 *   - 行数据是键控对象而非数组 → 判成 0 行
 *   - `story` 复数是不规则的 `stories` → 判成 0 行
 *   - 内层 `recTotal` 是字符串 `"0"`，真总量在 `pager.recTotal` → 分页失效，
 *     把"命中 920 条"误读成"总共 0 条"，于是只取第一页还以为是全部（**静默截断**）
 *
 * 所以这些都用**真实源码**跑真值断言，不靠正则猜。
 * 纯函数部分是真正的执行；网络部分用桩 fetch 覆盖分页与失败路径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  unwrapScopeResponse,
  scopeRows,
  scopeTotal,
  makeCookieJar,
  ZentaoWebScope,
  SCOPE_FIELDS,
  SCOPE_KINDS,
  SCOPE_ROW_KEYS,
} from '../lib/scope-client.mjs'

// ---------- 双层 JSON ----------

test('解析：认双层 JSON（data 是字符串，需二次 parse）', () => {
  const inner = { bugs: { 1: { id: 1 } }, pager: { recTotal: 5 } }
  const outer = JSON.stringify({ status: 'success', data: JSON.stringify(inner), md5: 'x' })
  const r = unwrapScopeResponse(outer)
  assert.equal(r.ok, true)
  assert.equal(r.inner.pager.recTotal, 5)
})

test('解析：data 已经是对象时也认（不必二次 parse）', () => {
  const r = unwrapScopeResponse(JSON.stringify({ status: 'success', data: { bugs: [] } }))
  assert.equal(r.ok, true)
})

test('解析：登录页 HTML / 非 JSON 要明确失败（不是默默返回空）', () => {
  const r = unwrapScopeResponse('<!DOCTYPE html><html>登录</html>')
  assert.equal(r.ok, false)
  assert.match(r.why, /非 JSON/)
})

test('解析：result=fail 与 status 非 success 都要失败并给出原因', () => {
  assert.equal(unwrapScopeResponse(JSON.stringify({ result: 'fail', message: '登录已超时' })).ok, false)
  assert.match(unwrapScopeResponse(JSON.stringify({ result: 'fail', message: '登录已超时' })).why, /登录已超时/)
  assert.equal(unwrapScopeResponse(JSON.stringify({ status: 'error' })).ok, false)
})

test('解析：data 是坏字符串要失败（不能把半个对象当成功）', () => {
  assert.equal(unwrapScopeResponse(JSON.stringify({ status: 'success', data: '{bad json' })).ok, false)
})

// ---------- 行展开：三种形状 ----------

test('行展开：键控对象（实测的主要形状，非数组！）', () => {
  // 这是最容易写错的一条：只用 Array.isArray 会把 920 条判成 0 条。
  const rows = scopeRows({ bugs: { 7: { id: 7 }, 8: { id: 8 } } }, 'bug')
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => r.id).sort(), [7, 8])
})

test('行展开：story 用不规则复数 stories（不是 storys）', () => {
  // `${kind}s` 会拼成 storys → 恒返回 0 条；表现为"pager 说 57 条、我拿到 0 行"。
  assert.equal(scopeRows({ stories: { 9: { id: 9 } } }, 'story').length, 1)
  assert.equal(scopeRows({ storys: { 9: { id: 9 } } }, 'story').length, 0, 'storys 是错的键名')
  assert.equal(SCOPE_ROW_KEYS.story, 'stories', 'story 的键必须显式映射为 stories')
})

test('行展开：空数组与缺失都返回空（不抛）', () => {
  assert.deepEqual(scopeRows({ bugs: [] }, 'bug'), [])
  assert.deepEqual(scopeRows({}, 'bug'), [])
  assert.deepEqual(scopeRows(null, 'bug'), [])
  assert.deepEqual(scopeRows(undefined, 'task'), [])
})

test('行展开：真正的数组也认（服务端个别情况会回数组）', () => {
  assert.equal(scopeRows({ tasks: [{ id: 1 }, { id: 2 }] }, 'task').length, 2)
})

// ---------- 总量：必须用 pager.recTotal ----------

test('总量：优先 pager.recTotal（内层 recTotal 实测是字符串 "0"）', () => {
  // 用错字段的后果：920 条被当成 0 条 → 分页失效 → 只取第一页当全量（静默截断）。
  assert.equal(scopeTotal({ recTotal: '0', pager: { recTotal: 920 } }), 920)
})

test('总量：字符串数字也能读（服务端回的是字符串）', () => {
  assert.equal(scopeTotal({ pager: { recTotal: '57' } }), 57)
})

test('总量：pager 缺失时回退内层 recTotal；都没有则 0', () => {
  assert.equal(scopeTotal({ recTotal: 12 }), 12)
  assert.equal(scopeTotal({}), 0)
  assert.equal(scopeTotal(null), 0)
  assert.equal(scopeTotal({ pager: { recTotal: 'abc' } }), 0)
})

// ---------- 视角字段映射 ----------

test('视角映射：resolvedBy 三类字段名各不相同（写错会静默回 0 条）', () => {
  // 实测：任务叫 finishedBy、需求叫 reviewedBy、缺陷才是 resolvedBy。
  assert.equal(SCOPE_FIELDS.resolvedBy.task, 'finishedBy')
  assert.equal(SCOPE_FIELDS.resolvedBy.story, 'reviewedBy')
  assert.equal(SCOPE_FIELDS.resolvedBy.bug, 'resolvedBy')
  // 其余三个视角三类同名。
  for (const scope of ['assignedTo', 'openedBy', 'assignedBy']) {
    for (const kind of SCOPE_KINDS) {
      assert.equal(SCOPE_FIELDS[scope][kind], scope, `${scope}/${kind} 应同名`)
    }
  }
})

// ---------- cookie jar ----------

test('cookie jar：吸收 Set-Cookie、拼请求头、导出对象', () => {
  const jar = makeCookieJar()
  assert.equal(jar.header(), '')
  const response = { headers: { getSetCookie: () => ['za=abc; Path=/; HttpOnly', 'zp=def; Path=/'] } }
  jar.absorb(response)
  assert.equal(jar.has('za'), true)
  assert.equal(jar.get('za'), 'abc')
  assert.equal(jar.header(), 'za=abc; zp=def')
  assert.deepEqual(jar.toJSON(), { za: 'abc', zp: 'def' })
})

test('cookie jar：构造时带入已存 cookie、且缺 getSetCookie 时不崩', () => {
  const jar = makeCookieJar({ za: 'x' })
  assert.equal(jar.header(), 'za=x')
  assert.doesNotThrow(() => jar.absorb({ headers: {} }))
})

// ---------- 分页与失败路径（桩 fetch） ----------

/** 造一个可控的 fetch 桩：按 URL 里的 page 返回不同页。 */
function stubFetch({ total = 2500, pageSize = 1000, failOn = null } = {}) {
  const calls = []
  const fetchImpl = async (url) => {
    calls.push(String(url))
    const match = /-0-(\d+)-(\d+)\.json$/.exec(String(url))
    const page = match ? Number(match[2]) : 1
    if (failOn !== null && page === failOn) {
      return { status: 500, headers: { getSetCookie: () => [] }, text: async () => 'boom' }
    }
    const start = (page - 1) * pageSize
    const count = Math.max(0, Math.min(pageSize, total - start))
    const bag = {}
    for (let i = 0; i < count; i += 1) {
      const id = start + i + 1
      bag[id] = { id, title: `t${id}`, status: 'closed' }
    }
    const inner = { bugs: bag, pager: { recTotal: total, pageID: page } }
    return {
      status: 200,
      headers: { getSetCookie: () => [] },
      text: async () => JSON.stringify({ status: 'success', data: JSON.stringify(inner) }),
    }
  }
  return { fetchImpl, calls }
}

test('分页：按 pager.recTotal 翻完所有页，条数与服务端一致', async () => {
  const { fetchImpl, calls } = stubFetch({ total: 2500, pageSize: 1000 })
  const client = new ZentaoWebScope({ baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p' })
  client.fetchText = (url, options) => client.constructor.prototype.fetchText.call(
    { ...client, fetchText: null, jar: client.jar, onCookies: undefined },
    url,
    options,
  ).catch(() => null) // 不用真实网络
  // 直接替换底层请求，避免真的联网。
  client.fetchText = async (url) => {
    const response = await fetchImpl(url)
    return { status: response.status, location: '', text: await response.text() }
  }
  const result = await client.fetchScopeAll('bug', 'assignedBy')
  assert.equal(result.ok, true)
  assert.equal(result.rows.length, 2500, '必须取满，不能只取第一页')
  assert.equal(result.total, 2500)
  assert.equal(result.pages, 3)
  assert.equal(result.truncated, false)
  assert.equal(new Set(result.rows.map((r) => r.id)).size, 2500, '不得重复')
  assert.equal(calls.length, 3, '应请求 3 页')
})

test('分页：最后一页不满时停止（不多打空请求）', async () => {
  const { fetchImpl, calls } = stubFetch({ total: 1000, pageSize: 1000 })
  const client = new ZentaoWebScope({ baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p' })
  client.fetchText = async (url) => {
    const response = await fetchImpl(url)
    return { status: response.status, location: '', text: await response.text() }
  }
  const result = await client.fetchScopeAll('bug', 'assignedBy')
  assert.equal(result.rows.length, 1000)
  assert.equal(calls.length, 1, '一页就够，不该再打第二页')
})

test('分页：中途某页失败必须整体失败（不许把半份当全量）', async () => {
  // 这是"静默漏数据"的关键防线：拿到 1000/2500 就返回会看起来正常但少一半。
  const { fetchImpl } = stubFetch({ total: 2500, pageSize: 1000, failOn: 2 })
  const client = new ZentaoWebScope({ baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p' })
  client.fetchText = async (url) => {
    const response = await fetchImpl(url)
    return { status: response.status, location: '', text: await response.text() }
  }
  const result = await client.fetchScopeAll('bug', 'assignedBy')
  assert.equal(result.ok, false, '中途失败不能返回半份数据')
  assert.match(result.why, /第 2 页/)
})

test('分页：unknown kind / 未知视角直接拒绝（不打网络）', async () => {
  const client = new ZentaoWebScope({ baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p' })
  let called = false
  client.fetchText = async () => { called = true; return { status: 200, location: '', text: '{}' } }
  assert.equal((await client.fetchScope('nope', 'assignedBy')).ok, false)
  assert.equal((await client.fetchScope('bug', 'nope')).ok, false)
  assert.equal(called, false, '参数非法不该发请求')
})

test('未认证：302 要明确上报 unauthenticated（而不是当空数据）', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    // 带一份 cookie，让"初始 hasSession=true"——这正是过期场景的起点。
    cookies: { za: 'stale', zp: 'stale' },
  })
  client.fetchText = async () => ({ status: 302, location: '/user-login.html', text: '' })
  // 关掉自愈重试，单看"底层是否如实上报"。
  const result = await client.fetchScope('bug', 'assignedBy', { retryOnAuthFail: false })
  assert.equal(result.ok, false)
  assert.equal(result.unauthenticated, true)
})

// ---------- cookie 过期自愈（缺陷修复） ----------

/**
 * 这一组守的是本轮的缺陷：
 * 过期的 `za`/`zp` 不会被 302 响应清掉（Set-Cookie 只能设值、不能表示"作废"），
 * 于是 `hasSession` 恒为 true、`ensureSession()` 永远跳过登录、**永不恢复**。
 * 而且过期 cookie 已落盘，所以连重启进程也救不回来。
 */
test('自愈：302 后清掉过期 cookie，并自动重登一次成功', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 'stale', zp: 'stale' },
  })
  let logins = 0
  // 第一次请求 302；重登后第二次请求成功。
  let calls = 0
  client.fetchText = async (url) => {
    calls += 1
    if (String(url).includes('my-work-')) {
      // 首次（带 stale cookie）返回 302；重登后成功
      return calls <= 1
        ? { status: 302, location: '/user-login.html', text: '' }
        : { status: 200, headers: { getSetCookie: () => [] }, text: JSON.stringify({ status: 'success', data: JSON.stringify({ bugs: { 1: { id: 1 } }, pager: { recTotal: 1 } }) }) }
    }
    // 登录流程：登录页 / 随机数 / POST
    if (String(url).includes('refreshRandom')) return { status: 200, text: '12345' }
    if (String(url).includes('user-login')) return { status: 200, text: JSON.stringify({ result: 'success' }) }
    return { status: 200, text: '' }
  }
  client.login = async () => { logins += 1; client.jar.absorb({ headers: { getSetCookie: () => ['za=fresh; Path=/', 'zp=fresh2; Path=/'] } }); client.loggedInAt = Date.now(); return { ok: true } }

  const result = await client.fetchScope('bug', 'assignedBy')
  assert.equal(result.ok, true, '自愈后应成功')
  assert.equal(result.healed, true, '应标记发生过自愈')
  assert.equal(logins, 1, '只重登一次')
  assert.equal(client.jar.get('za'), 'fresh', '旧 cookie 应被替换为新 cookie')
})

test('自愈：重登失败要如实上报（不能假装成功）', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'wrong',
    cookies: { za: 'stale', zp: 'stale' },
  })
  client.fetchText = async () => ({ status: 302, location: '/user-login.html', text: '' })
  client.login = async () => ({ ok: false, why: '登录 result=fail' })
  const result = await client.fetchScope('bug', 'assignedBy')
  assert.equal(result.ok, false)
  assert.equal(result.unauthenticated, true)
  assert.match(result.why, /重新登录失败/)
})

test('自愈：只重试一次（密码错时不反复打转）', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'wrong',
    cookies: { za: 'stale', zp: 'stale' },
  })
  let scopeCalls = 0
  client.fetchText = async (url) => {
    if (String(url).includes('my-work-')) { scopeCalls += 1; return { status: 302, location: '/x', text: '' } }
    return { status: 200, text: JSON.stringify({ result: 'success' }) }
  }
  client.login = async () => { client.jar.absorb({ headers: { getSetCookie: () => ['za=new; Path=/'] } }); return { ok: true } }
  const result = await client.fetchScope('bug', 'assignedBy')
  assert.equal(result.ok, false, '仍是 302，应失败')
  assert.equal(scopeCalls, 2, '只应尝试两次（原请求 + 一次重试）')
})

test('invalidateAuth：清会话键、保留无害偏好 cookie、并触发落盘', async () => {
  const saved = []
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 's', zp: 's2', zentaosid: 'sid', lang: 'zh-cn', theme: 'default' },
    onCookies: (next) => saved.push(next),
  })
  const changed = client.invalidateAuth()
  assert.equal(changed, true)
  assert.equal(client.jar.has('za'), false, '会话键必须清掉')
  assert.equal(client.jar.has('zp'), false)
  assert.equal(client.jar.has('zentaosid'), false)
  assert.equal(client.jar.get('lang'), 'zh-cn', '无害偏好 cookie 应保留')
  assert.equal(client.jar.get('theme'), 'default')
  // 必须落盘：否则重启进程会把过期 cookie 读回来，自愈退化成永不恢复。
  assert.equal(saved.length, 1)
  assert.equal(saved[0].za, undefined)
})

test('invalidateAuth：本来没有会话时返回 false（不无谓落盘）', async () => {
  const saved = []
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    onCookies: (next) => saved.push(next),
  })
  assert.equal(client.invalidateAuth(), false)
  assert.equal(saved.length, 0)
})

test('并发保护：期间已有别的请求完成重登时，不清掉新的有效 cookie', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 'stale', zp: 'stale' },
  })
  // 模拟：另一个并发请求已经重登成功，jar 里现在是 'fresh'
  client.jar.absorb({ headers: { getSetCookie: () => ['za=fresh; Path=/'] } })
  // 本请求"当初发出时"用的是 'stale' → 应识别出已被别人刷新，不再清
  const changed = client.invalidateAuth('stale')
  assert.equal(changed, false, '不该清掉别人刚拿到的新 cookie')
  assert.equal(client.jar.get('za'), 'fresh')
})

test('并发保护：za 没变时仍要正常清除（保护不能过头）', async () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p',
    cookies: { za: 'stale', zp: 'stale' },
  })
  const changed = client.invalidateAuth('stale')
  assert.equal(changed, true, 'za 未变说明没有并发刷新，应清除')
  assert.equal(client.jar.has('za'), false)
})

test('cookie jar：delete / clear 可用', () => {
  const jar = makeCookieJar({ a: '1', b: '2' })
  assert.equal(jar.delete('a'), true)
  assert.equal(jar.has('a'), false)
  assert.equal(jar.has('b'), true)
  jar.clear()
  assert.equal(jar.header(), '')
  assert.deepEqual(jar.toJSON(), {})
})

test('配置不全时不尝试登录（避免拿空账号去登）', async () => {
  const client = new ZentaoWebScope({ baseUrl: '', account: '', password: '' })
  assert.equal(client.configured, false)
  assert.equal((await client.login()).ok, false)
})

// ---------- 会话状态 ----------

test('会话：带 za/zp 时 hasSession 为真（跳过登录）', () => {
  const client = new ZentaoWebScope({
    baseUrl: 'http://h/biz/api.php/v2',
    account: 'a',
    password: 'p',
    cookies: { za: 'x', zp: 'y' },
  })
  assert.equal(client.hasSession, true)
})

test('会话：webRoot 从 v2 地址正确推导（去掉 /api.php/v2）', () => {
  const client = new ZentaoWebScope({ baseUrl: 'http://h/biz/api.php/v2', account: 'a', password: 'p' })
  assert.equal(client.webRoot, 'http://h/biz')
  const v1 = new ZentaoWebScope({ baseUrl: 'http://h/zentao/api.php/v1', account: 'a', password: 'p' })
  assert.equal(v1.webRoot, 'http://h/zentao')
})

// ---------- 与实现的接线一致性 ----------

test('客户端的 scopeAssignedBy 用 fetchScopeAll（保证会翻页）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  const block = src.slice(src.indexOf('async scopeAssignedBy('), src.indexOf('让「我的待办」聚合结果立即失效'))
  assert.match(block, /fetchScopeAll\(kind, 'assignedBy'\)/, '必须用 fetchScopeAll，否则大账号会被静默截断')
  assert.match(block, /catch/, '异常必须被吞掉并降级')
  assert.match(block, /return undefined/, '失败要返回 undefined（调用方按"没有这层"处理）')
})

test('story-scope 的第四层只加不减（并集语义）', async () => {
  const { buildParticipation } = await import('../lib/story-scope.mjs')
  const isOwned = (v, w) => String(v ?? '') === String(w ?? '')
  const withoutScope = buildParticipation({
    account: 'me',
    stories: [{ id: 1, title: 'a', status: 'closed', openedBy: 'me' }],
    ledger: [],
    isOwned,
  })
  const withScope = buildParticipation({
    account: 'me',
    stories: [{ id: 1, title: 'a', status: 'closed', openedBy: 'me' }],
    ledger: [],
    isOwned,
    scopeRows: [{ id: 2, title: 'b', status: 'closed', assignedTo: 'closed' }],
  })
  assert.equal(withoutScope.entries.size, 1)
  assert.equal(withScope.entries.size, 2, '作用域层要补进来')
  assert.equal(withScope.entries.has(1), true, '原有条目不能被挤掉')
  assert.equal(withScope.fromScope, 1)
  // 作用域行带完整状态/标题，要能直接用（省掉逐条打详情）。
  assert.equal(withScope.entries.get(2).title, 'b')
  assert.equal(withScope.entries.get(2).status, 'closed')
})

test('story-scope：作用域层的条目标记为 dimensions 含 assigned', async () => {
  const { buildParticipation } = await import('../lib/story-scope.mjs')
  const result = buildParticipation({
    account: 'me',
    stories: [],
    ledger: [],
    isOwned: (v, w) => String(v ?? '') === String(w ?? ''),
    scopeRows: [{ id: 9, title: 'x', status: 'active' }],
  })
  const entry = result.entries.get(9)
  assert.equal(entry.fromScope, true)
  assert.ok(String(entry.dimensions).split(',').includes('assigned'), '应标记"我转派过"维度')
  // reason 用 action（同一语义"我确实参与过"），避免下游 toLedgerEntries 的二分判断漏掉。
  assert.equal(entry.reason, 'action')
})

// ---------- 自证防护（迁移安全的关键防线） ----------

/**
 * 这是本批次**最重要**的一组测试。
 *
 * 实测发现：查询参数若不被服务端识别，端点会**忽略过滤并返回全量**
 * （`story/reviewer` 与 `story/zzzNotAField` 都返回 12712 条，仅 2 条属于我）。
 * 也就是说参数写错时，界面会显示**别人的工作项、并声称是我的**。
 *
 * 搬迁到作用域端点的前提因此不是"能取到数据"，而是"取到的数据确实是我的"。
 * `fetchVerifiedAssignedTo` 就是那道防线：逐行自证，发现他人的行就整体放弃。
 */
test('自证：全部行都属于我时才通过', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  const fake = {
    async fetchScopeAll() {
      return { ok: true, rows: [{ id: 1, assignedTo: 'me' }, { id: 2, assignedTo: 'me' }], total: 2 }
    },
  }
  const r = await fetchVerifiedAssignedTo(fake, 'bug', 'me')
  assert.equal(r.ok, true)
  assert.equal(r.rows.length, 2)
})

test('自证：出现他人的行则整体放弃（防止把别人的显示成我的）', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  const fake = {
    async fetchScopeAll() {
      // 混合数据：这正是"参数被忽略、返回全量"的典型形状。
      return { ok: true, rows: [{ id: 1, assignedTo: 'me' }, { id: 2, assignedTo: 'someone-else' }], total: 12712 }
    },
  }
  const r = await fetchVerifiedAssignedTo(fake, 'bug', 'me')
  assert.equal(r.ok, false, '必须放弃，绝不能返回混合数据')
  assert.match(r.why, /自证失败/)
  assert.match(r.why, /someone-else/, '错误信息应指出实际看到的账号，便于排查')
})

test('自证：`closed` 是禅道写的哨兵值，不算"他人"', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  const fake = {
    async fetchScopeAll() {
      // 禅道关闭缺陷时会把 assignedTo 改写成字符串 'closed'（不是真人账号）。
      return { ok: true, rows: [{ id: 1, assignedTo: 'me' }, { id: 2, assignedTo: 'closed' }], total: 2 }
    },
  }
  const r = await fetchVerifiedAssignedTo(fake, 'bug', 'me')
  assert.equal(r.ok, true, 'closed 是哨兵值，不应判为他人')
})

test('自证：空集"通过"但长度为 0（调用方须据此回退，不可当成功）', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  const fake = { async fetchScopeAll() { return { ok: true, rows: [], total: 0 } } }
  const r = await fetchVerifiedAssignedTo(fake, 'bug', 'me')
  // 空集本身无法自证视角是否正确（可能是"确实没有"，也可能是"字段名被忽略且恰好 0 条"）。
  assert.equal(r.ok, true)
  assert.equal(r.rows.length, 0)
})

test('自证：底层失败要向上传递（不吞成空集）', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  const fake = { async fetchScopeAll() { return { ok: false, why: '登录已超时' } } }
  const r = await fetchVerifiedAssignedTo(fake, 'bug', 'me')
  assert.equal(r.ok, false)
  assert.match(r.why, /登录已超时/)
})

test('自证：真正不支持的 kind 直接拒绝（不打网络）', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  let called = false
  const fake = { async fetchScopeAll() { called = true; return { ok: true, rows: [], total: 0 } } }
  // 'requirement' 根本不在 SCOPE_KINDS 里，也不在行字段映射里。
  const r = await fetchVerifiedAssignedTo(fake, 'requirement', 'me')
  assert.equal(r.ok, false)
  assert.equal(called, false, '不支持的 kind 不该发请求')
})

test('自证：story **可以**自证（排除需求是调用方的决定，不是这个函数的限制）', async () => {
  const { fetchVerifiedAssignedTo } = await import('../lib/scope-client.mjs')
  // 实测 story/assignedTo 能逐行自证（返回的确实是"指派给我"的需求）。
  // 需求不参与迁移，是因为它还有 reviewer/closedBy/lastEditedBy 等维度
  // 作用域覆盖不到（实测本账号差 15 条）——那是 **mineViaScope 的口径决定**，
  // 不该由这个通用助手去拒绝。
  const fake = {
    async fetchScopeAll() { return { ok: true, rows: [{ id: 1, assignedTo: 'me' }], total: 1 } },
  }
  const r = await fetchVerifiedAssignedTo(fake, 'story', 'me')
  assert.equal(r.ok, true, 'story 能自证，就不该被拒绝')
  assert.equal(r.rows.length, 1)
})

test('自证：迁移范围只含 bug/task（需求走回退，见 index.js 的说明）', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  // mineViaScope 只自证 bug/task；需求不在其中。
  const scoped = src.slice(src.indexOf('async mineViaScope('), src.indexOf('让「我的待办」聚合结果立即失效'))
  assert.match(scoped, /fetchVerifiedAssignedTo\(client, 'bug'/)
  assert.match(scoped, /fetchVerifiedAssignedTo\(client, 'task'/)
  assert.doesNotMatch(scoped, /fetchVerifiedAssignedTo\(client, 'story'/, '需求不可走快路径（会漏维度）')

  // refreshMine 里需求仍走 myStories（它同时服务需求页签，口径必须共用）。
  const refresh = src.slice(src.indexOf('async refreshMine()'), src.indexOf('const degraded = warnings.length > 0'))
  assert.match(refresh, /myStories\(\{ force: true \}\)/, '需求仍走现有扫描')
  assert.match(refresh, /scopeFast/, 'refreshMine 要接入快路径结果')
})

test('自证：用 SCOPE_ROW_OWNER_FIELD 而不是 SCOPE_FIELDS 取行字段', async () => {
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../lib/scope-client.mjs', import.meta.url), 'utf8')
  const block = src.slice(src.indexOf('export async function fetchVerifiedAssignedTo'), src.indexOf('export class ZentaoWebScope'))
  // 二者语义不同：SCOPE_FIELDS 是**查询参数名**，SCOPE_ROW_OWNER_FIELD 是**行字段**。
  // 混用会导致自证失败（实测 task/resolvedBy 就这样 0/1 不匹配）。
  assert.match(block, /SCOPE_ROW_OWNER_FIELD/, '必须用行字段映射做自证')
  assert.doesNotMatch(block, /SCOPE_FIELDS\[/, '不能用查询参数名当行字段')
})

test('字段映射：SCOPE_FIELDS（查询名）与 SCOPE_ROW_OWNER_FIELD（行字段）是两张表', async () => {
  const { SCOPE_FIELDS, SCOPE_ROW_OWNER_FIELD } = await import('../lib/scope-client.mjs')
  // 查询名保留 finishedBy（实测能查回数据）。
  assert.equal(SCOPE_FIELDS.resolvedBy.task, 'finishedBy')
  // 但行里没有稳定的"我"字段 → 明确标 null（表示"无法自证"，而不是"一定错"）。
  assert.equal(SCOPE_ROW_OWNER_FIELD.resolvedBy.task, null)
  assert.equal(SCOPE_ROW_OWNER_FIELD.assignedBy.bug, null)
  // assignedTo 两表一致。
  assert.equal(SCOPE_FIELDS.assignedTo.bug, SCOPE_ROW_OWNER_FIELD.assignedTo.bug)
})
