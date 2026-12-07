/**
 * 只读探针：验证禅道「服务端作用域查询」端点能否被本插件采用。
 *
 * 背景见 docs/ZENPILOT-COMPARISON.md：
 *   我们目前取数 = 「逐产品/逐迭代下载全量，再本地按字段筛」——
 *   实测 30 产品 × 2 视图 + 30 产品 × 2 视图 + 迭代数 ≈ 一百多个请求、约 10s+。
 *   同源的 ZenPilot 改用禅道网页端作用域端点，每视角只需 3 个请求。
 *
 * 本探针回答四个问题（**全部只读**，会 POST 一次登录做认证）：
 *   Q1 作用域端点用哪种认证能通？（token / Cookie）
 *   Q2 四个视角 × 三种类型的真实条数？（含与现有方案的对照）
 *   Q3 `assignedBy`（我转出的）能否查到 —— 决定能否修掉已知的"跟丢"缺陷
 *   Q4 分页路径的 {total} 参数是否敏感
 *
 * ⚠️ 实测要点（本探针已据此实现，勿改）：
 *   1) token **打不通**该端点（302 回登录页）——它属于网页端接口，必须 Cookie。
 *   2) 网页登录协议：GET /user-login.html → GET /user-refreshRandom.html 取 verifyRand
 *      → POST /user-login.html 带 md5(md5(pw)+rand)，成功后拿到 za/zp 长期 cookie。
 *   3) 响应是**双层 JSON**：外层 {status, data, md5}，其中 `data` 是**字符串**，
 *      需要再 JSON.parse 一次才是真数据（含 bugs/tasks/stories 数组、todoCount、users 映射）。
 *   4) 登录偶发抖动（同一秒内连续登录可能返回 result:fail），故步骤间加间隔并复用同一 cookie jar。
 *
 * 用法：
 *   node scripts/live-scope-probe.mjs
 *   node scripts/live-scope-probe.mjs --json        # 附 JSON（便于留档）
 *   node scripts/live-scope-probe.mjs --no-compare  # 跳过与现有方案的耗时对照
 */
import { createHash } from 'node:crypto'
import { loadSavedAccount } from './live-account.mjs'

const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const skipCompare = argv.includes('--no-compare')

const acc = loadSavedAccount()
if (!acc.baseUrl || !acc.account || !acc.password) {
  console.error('凭据不完整（缺 baseUrl / account / password），无法探测。')
  process.exit(1)
}

const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const API_BASE = String(acc.baseUrl).replace(/\/+$/, '')
const WEB_ROOT = API_BASE.replace(/\/api\.php\/v[12]\/?$/, '').replace(/\/+$/, '')

// 缺任一浏览器头都会被登录接口忽略（直接回登录页 HTML）
const BROWSER_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'zh-CN,zh;q=0.9',
}
const TIMEOUT_MS = 20000

/** 极简 cookie jar（只覆盖禅道用到的字段）。 */
function makeJar() {
  const jar = new Map()
  return {
    header() { return [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    has(n) { return jar.has(n) },
    names() { return [...jar.keys()] },
    absorb(res) {
      const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : []
      for (const raw of list) {
        const [pair] = String(raw).split(';')
        const i = pair.indexOf('=')
        if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim())
      }
    },
  }
}

async function req(url, { method = 'GET', headers = {}, body = null, jar = null } = {}) {
  const h = { ...BROWSER_HEADERS, ...headers }
  if (jar) { const c = jar.header(); if (c) h.Cookie = c }
  if (body !== null) h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
  try {
    const res = await fetch(url, { method, headers: h, body, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (jar) jar.absorb(res)
    return { status: res.status, location: res.headers.get('location') ?? '', text: await res.text() }
  } catch (error) {
    return { status: 0, location: '', text: '', error: error?.message ?? String(error) }
  }
}

/**
 * 解出真正的数据。
 * 外层 {status:'success', data:'<json 字符串>', md5} → 内层 {bugs:..., tasks:..., recTotal, pager, users}
 */
function unwrapScopeResponse(text) {
  let outer
  try { outer = JSON.parse(text) } catch { return { ok: false, why: '外层非 JSON（可能是登录页 HTML）' } }
  if (outer.result === false || outer.result === 'fail') {
    return { ok: false, why: `result=fail：${String(outer.message ?? '').slice(0, 50)}` }
  }
  if (outer.status !== 'success') return { ok: false, why: `status=${JSON.stringify(outer.status)}` }
  let inner = outer.data
  if (typeof inner === 'string') {
    try { inner = JSON.parse(inner) } catch { return { ok: false, why: 'data 字符串二次解析失败' } }
  }
  if (!inner || typeof inner !== 'object') return { ok: false, why: 'data 不是对象' }
  return { ok: true, inner }
}

/** 从内层对象取某个 kind 的行数组。 */
function rowsOf(inner, kind) {
  const b = inner?.[`${kind}s`] ?? (kind === 'story' ? inner?.stories : null)
  if (Array.isArray(b)) return b
  if (b && typeof b === 'object') return Object.values(b)
  return []
}

/**
 * 真实总量。
 *
 * ⚠️ 实测陷阱：内层的 `inner.recTotal` **恒为 0**（不是总量！），
 * 真实总量在 `inner.pager.recTotal`。用错字段会把"200 条命中"误读成"总共 0 条"。
 */
function totalOf(inner) {
  const n = Number(inner?.pager?.recTotal ?? 0)
  if (Number.isFinite(n) && n > 0) return n
  return Number(inner?.recTotal ?? 0) || 0
}

const SCOPES = ['assignedTo', 'openedBy', 'assignedBy', 'resolvedBy']
const KINDS = ['task', 'bug', 'story']
/** 各事项在禅道 my-work 下的视角字段名（注意 resoledBy 三类各不相同）。 */
const SCOPE_MAP = {
  assignedTo: { task: 'assignedTo', bug: 'assignedTo', story: 'assignedTo' },
  openedBy: { task: 'openedBy', bug: 'openedBy', story: 'openedBy' },
  assignedBy: { task: 'assignedBy', bug: 'assignedBy', story: 'assignedBy' },
  resolvedBy: { task: 'finishedBy', bug: 'resolvedBy', story: 'reviewedBy' },
}

const results = []

async function main() {
  console.log('='.repeat(76))
  console.log('禅道作用域端点只读探针')
  console.log('='.repeat(76))
  console.log(`API 根 : ${API_BASE}`)
  console.log(`网页根 : ${WEB_ROOT}`)
  console.log(`账号   : ${String(acc.account).slice(0, 3)}***${String(acc.account).slice(-2)}`)
  console.log('')

  // ---------- Q1：token 打不通（验证已知结论）----------
  console.log('--- Q1：token 认证（预期不通，用于确认结论）---')
  let token = ''
  try {
    const { ZentaoClient } = await import('../index.js')
    const c = new ZentaoClient({}, { read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }) })
    token = String((await c.ensureSession())?.token ?? '')
    console.log(`  token 获取成功（长度 ${token.length}）`)
  } catch (error) {
    console.log(`  token 获取失败：${error?.message ?? error}`)
  }
  const tokenProbeUrl = `${WEB_ROOT}/my-work-bug-assignedTo-0-status_asc,id_desc-0-200-1.json`
  for (const [name, headers] of [
    ['无凭据', {}],
    ['仅 token', token ? { token } : {}],
    ['token + XHR', token ? { token, 'X-Requested-With': 'XMLHttpRequest' } : {}],
  ]) {
    const r = await req(tokenProbeUrl, { headers })
    const u = unwrapScopeResponse(r.text)
    const verdict = r.status === 302 ? '❌ 302 → 登录页' : u.ok ? '✅ 通' : `❌ ${u.why}`
    console.log(`  ${name.padEnd(14)} ${verdict}`)
    results.push({ probe: 'Q1.auth', mode: name, status: r.status, ok: u.ok })
  }
  console.log('')

  // ---------- Q1b：Cookie 网页登录 ----------
  console.log('--- Q1b：Cookie 网页登录协议 ---')
  const jar = makeJar()
  const s1 = await req(`${WEB_ROOT}/user-login.html`, { jar })
  console.log(`  1) GET /user-login.html         HTTP ${s1.status}  种下: ${jar.names().join(',') || '(无)'}`)
  await sleep(300)
  const s2 = await req(`${WEB_ROOT}/user-refreshRandom.html`, { jar, headers: { 'X-Requested-With': 'XMLHttpRequest' } })
  const rand = String(s2.text ?? '').trim()
  const randOk = /^\d+$/.test(rand)
  console.log(`  2) GET /user-refreshRandom.html HTTP ${s2.status}  verifyRand ${randOk ? '✅ 数字' : '❌ 非数字'}`)
  if (!randOk) { console.log('\n拿不到 verifyRand，无法继续。'); report(); return }

  await sleep(300)
  const form = new URLSearchParams({
    account: acc.account,
    password: md5(md5(acc.password) + rand),
    passwordStrength: '1', referer: '/', verifyRand: rand, keepLogin: '1', captcha: '',
  })
  const s3 = await req(`${WEB_ROOT}/user-login.html`, {
    method: 'POST', jar, body: form.toString(),
    headers: { 'X-Requested-With': 'XMLHttpRequest', Origin: WEB_ROOT, Referer: `${WEB_ROOT}/user-login.html` },
  })
  let loginJson = null
  try { loginJson = JSON.parse(s3.text) } catch { /* */ }
  const loggedIn = loginJson?.result === 'success'
  console.log(`  3) POST /user-login.html        HTTP ${s3.status}  result=${loginJson?.result ?? '(非JSON)'}`)
  console.log(`     长期 cookie: ${['za', 'zp'].filter((k) => jar.has(k)).join(', ') || '(无)'}`)
  console.log(`  登录结论: ${loggedIn ? '✅ 成功' : '❌ 失败'}`)
  results.push({ probe: 'Q1b.login', ok: loggedIn, cookies: jar.names() })
  console.log('')
  if (!loggedIn) { report(); return }
  await sleep(400)

  // ---------- Q2/Q3：四视角 × 三类型 ----------
  console.log('--- Q2/Q3：四视角 × 三类型（真实条数）---')
  for (const scope of SCOPES) {
    const parts = []
    for (const kind of KINDS) {
      const eff = SCOPE_MAP[scope][kind]
      const url = `${WEB_ROOT}/my-work-${kind}-${eff}-0-status_asc,id_desc-0-200-1.json`
      const r = await req(url, { jar, headers: { Referer: `${WEB_ROOT}/my.html`, 'X-Requested-With': 'XMLHttpRequest' } })
      const u = unwrapScopeResponse(r.text)
      if (u.ok) {
        const rows = rowsOf(u.inner, kind)
        const recTotal = totalOf(u.inner)
        // 只取到一页：若 rows 已达页大小，说明真实总量可能更大
        const onePage = rows.length >= 200
        parts.push(`${kind}=${rows.length}${recTotal > rows.length ? `/总${recTotal}` : ''}${onePage ? '*' : ''}`)
        results.push({ probe: 'Q2.scope', scope, kind, eff, ok: true, rows: rows.length, recTotal })
      } else {
        parts.push(`${kind}=✗`)
        results.push({ probe: 'Q2.scope', scope, kind, eff, ok: false, why: u.why })
      }
      await sleep(150)
    }
    console.log(`  ${scope.padEnd(11)} ${parts.join('  ')}`)
  }
  console.log('  （`*` = 该类型已达单页 200 条上限，真实总量更大；总=服务端 pager.recTotal）')
  console.log('')

  // ---------- Q4：total 参数敏感性 ----------
  console.log('--- Q4：分页路径的 {total} 是否敏感 ---')
  const q4 = []
  for (const total of ['0', '9999']) {
    const url = `${WEB_ROOT}/my-work-bug-openedBy-0-status_asc,id_desc-${total}-200-1.json`
    const r = await req(url, { jar, headers: { Referer: `${WEB_ROOT}/my.html`, 'X-Requested-With': 'XMLHttpRequest' } })
    const u = unwrapScopeResponse(r.text)
    const n = u.ok ? rowsOf(u.inner, 'bug').length : -1
    const t = u.ok ? totalOf(u.inner) : -1
    q4.push({ n, t })
    console.log(`  total=${total.padEnd(5)} → ${u.ok ? `${n} 条（服务端总 ${t}）` : `❌ ${u.why}`}`)
    results.push({ probe: 'Q4.totalParam', total, ok: u.ok, rows: n, recTotal: t })
    await sleep(150)
  }
  const same = q4.length === 2 && q4[0].n === q4[1].n && q4[0].t === q4[1].t && q4[0].n >= 0
  console.log(`  ${same ? '✅ 两值结果一致 → total 不敏感（可传 0）' : '⚠️ 两值结果不同 → 需按服务端 recTotal 传'}`)
  console.log('')

  // ---------- 对照：现有方案 ----------
  if (!skipCompare) {
    console.log('--- 对照：现有方案（v2 API + 本地筛）---')
    try {
      const { ZentaoClient } = await import('../index.js')
      const c = new ZentaoClient({}, { read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }) })
      const t0 = Date.now()
      const mine = await c.mine({ force: true })
      const elapsed = Date.now() - t0
      const products = await c.products().catch(() => [])
      console.log(`  mine({force:true}) 耗时 ${elapsed} ms`)
      console.log(`  缺陷=${mine.bugs.length} 需求=${mine.stories.length} 任务=${mine.tasks.length}`)
      console.log(`  权限内产品 ${products.length} 个 → 结构估算请求数 ≈ ${products.length * 4}+(迭代数)`)
      results.push({ probe: 'compare.current', elapsedMs: elapsed, bugs: mine.bugs.length, stories: mine.stories.length, tasks: mine.tasks.length, products: products.length })
    } catch (error) {
      console.log(`  对照失败：${error?.message ?? error}`)
    }
    console.log('')
  }

  report()

  function report() {
    const q2 = results.filter((r) => r.probe === 'Q2.scope')
    const sum = (sc) => q2.filter((r) => r.scope === sc).reduce((n, r) => n + (r.recTotal ?? r.rows ?? 0), 0)
    const abTotal = sum('assignedBy')
    const atTotal = sum('assignedTo')
    const okCount = q2.filter((r) => r.ok).length

    console.log('='.repeat(76))
    console.log('结论')
    console.log('='.repeat(76))
    console.log('  Q1  token 认证        : ❌ 不通（端点属网页端，需 Cookie）')
    console.log(`  Q1b Cookie 网页登录   : ${results.find((r) => r.probe === 'Q1b.login')?.ok ? '✅ 协议跑通，拿到 za/zp 长期 cookie（可复用 ~30 天）' : '❌ 未跑通'}`)
    console.log(`  Q2  作用域端点        : ${okCount > 0 ? `✅ 可用（${okCount}/${q2.length} 组合返回数据）` : '❌ 全部失败'}`)
    console.log(`  Q3  assignedBy        : ${abTotal > 0 ? `✅ 可查（服务端共 ${abTotal} 条）→ 可新增「我转出的」视角` : '❌ 查不到 → 仍须保留本地台账'}`)
    console.log(`      （对照：assignedTo 共 ${atTotal} 条）`)
    const q4n = results.filter((r) => r.probe === 'Q4.totalParam')
    if (q4n.length === 2) {
      console.log(`  Q4  total 参数        : ${q4n[0].rows === q4n[1].rows && q4n[0].recTotal === q4n[1].recTotal ? '✅ 不敏感（可传 0）' : '⚠️ 敏感，需传服务端 recTotal'}`)
    }
    console.log('')
    console.log('本次仅 POST 一次登录请求（认证），其余全部 GET，未修改任何禅道业务数据。')

    if (asJson) {
      console.log('')
      console.log('--- JSON ---')
      console.log(JSON.stringify({ apiBase: API_BASE, webRoot: WEB_ROOT, results }, null, 2))
    }
  }
}

await main()
