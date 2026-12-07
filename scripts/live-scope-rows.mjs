/**
 * 只读探针：作用域端点的行数据（**键控对象**）真实结构与分页语义。
 *
 * 上一轮修正：行数据不是数组，而是 `{ "<id>": {…} }` 的键控对象
 * （bug/task 有时又是空数组），两种形状都得认。原探针的 rowsOf 已经正确处理，
 * 我上一版结构探针只用 Array.isArray 判断、于是误报 0 行。
 *
 * 本探针回答实现真正需要的四件事：
 *   A 行对象的字段名（能否直接复用现有 normalize* 归一化）
 *   B 键控对象 → 数组的正确展开方式与去重
 *   C pager 的真实语义（recTotal 在哪、pageTotal 怎么算）
 *   D 「我转出的需求」这条主线的真实条数与可用性
 */
import { createHash } from 'node:crypto'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const md5 = (s) => createHash('md5').update(s, 'utf8').digest('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const WEB_ROOT = String(acc.baseUrl).replace(/\/+$/, '').replace(/\/api\.php\/v[12]\/?$/, '').replace(/\/+$/, '')
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  Accept: 'application/json, text/javascript, */*; q=0.01',
  'Accept-Language': 'zh-CN,zh;q=0.9',
}
function makeJar() {
  const jar = new Map()
  return {
    header: () => [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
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
  const h = { ...HEADERS, ...headers }
  if (jar) { const c = jar.header(); if (c) h.Cookie = c }
  if (body !== null) h['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
  const res = await fetch(url, { method, headers: h, body, signal: AbortSignal.timeout(25000) })
  if (jar) jar.absorb(res)
  return res.text()
}
function unwrap(text) {
  let outer
  try { outer = JSON.parse(text) } catch { return null }
  if (outer.status !== 'success') return null
  let inner = outer.data
  if (typeof inner === 'string') { try { inner = JSON.parse(inner) } catch { return null } }
  return inner && typeof inner === 'object' ? inner : null
}

/**
 * 行展开：**键控对象与数组都要认**，且 **story 的复数是不规则的 `stories`**。
 *
 * 这一条我踩了两次，记下来：
 *   ① 只用 `Array.isArray` 判断 → 键控对象被误判成"0 行"（第一次）；
 *   ② 用 `${kind}s` 拼复数 → `story` 拼成 `storys`，而实际键名是 `stories`
 *      （第二次，表现为"pager 说 57 条、我却拿到 0 行"）。
 * 原探针里那句 `?? (kind === 'story' ? inner?.stories : null)` 正是为此存在。
 */
function rowsOf(inner, kind) {
  const bag = inner?.[`${kind}s`] ?? (kind === 'story' ? inner?.stories : null)
  if (Array.isArray(bag)) return bag
  if (bag && typeof bag === 'object') return Object.values(bag)
  return []
}

const jar = makeJar()
await req(`${WEB_ROOT}/user-login.html`, { jar })
await sleep(300)
const rand = String(await req(`${WEB_ROOT}/user-refreshRandom.html`, { jar, headers: { 'X-Requested-With': 'XMLHttpRequest' } })).trim()
await sleep(300)
const form = new URLSearchParams({
  account: acc.account, password: md5(md5(acc.password) + rand),
  passwordStrength: '1', referer: '/', verifyRand: rand, keepLogin: '1', captcha: '',
})
const login = JSON.parse(await req(`${WEB_ROOT}/user-login.html`, {
  method: 'POST', jar, body: form.toString(),
  headers: { 'X-Requested-With': 'XMLHttpRequest', Origin: WEB_ROOT, Referer: `${WEB_ROOT}/user-login.html` },
}))
console.log(`登录 ${login.result === 'success' ? '✅' : '❌'}\n`)
if (login.result !== 'success') process.exit(1)
await sleep(400)

const fetchScope = async (kind, eff, size = 1000, page = 1) => {
  const url = `${WEB_ROOT}/my-work-${kind}-${eff}-0-status_asc,id_desc-0-${size}-${page}.json`
  const inner = unwrap(await req(url, { jar, headers: { Referer: `${WEB_ROOT}/my.html`, 'X-Requested-With': 'XMLHttpRequest' } }))
  return inner ? { inner, rows: rowsOf(inner, kind) } : null
}

// --- A/C：bug assignedBy 全量与字段 ---
console.log('--- A/C：bug / assignedBy（一次 size=1000）---')
const bug = await fetchScope('bug', 'assignedBy')
if (bug) {
  const pager = bug.inner.pager ?? {}
  console.log(`  行数 ${bug.rows.length}，内层 recTotal=${JSON.stringify(bug.inner.recTotal)}`)
  console.log(`  pager: recTotal=${pager.recTotal} recPerPage=${pager.recPerPage} pageID=${pager.pageID} pageTotal=${pager.pageTotal} offset=${pager.offset}`)
  if (bug.rows.length > 0) {
    const sample = bug.rows[0]
    console.log(`  行字段(${Object.keys(sample).length}): ${Object.keys(sample).join(', ')}`)
  }
  // 去重校验：键控对象的 key 是否唯一
  const ids = bug.rows.map((r) => Number(r.id))
  console.log(`  id 唯一性: ${new Set(ids).size === ids.length ? '✅ 无重复' : `❌ 重复 ${ids.length - new Set(ids).size} 条`}`)
  console.log(`  id 范围: ${Math.min(...ids)} ~ ${Math.max(...ids)}`)
}
await sleep(300)

// --- D：我转出的需求（Step 1 主线）---
console.log('\n--- D：story / assignedBy（「我转出的需求」主线）---')
const story = await fetchScope('story', 'assignedBy')
if (story) {
  const pager = story.inner.pager ?? {}
  console.log(`  行数 ${story.rows.length}，pager.recTotal=${pager.recTotal} pageTotal=${pager.pageTotal}`)
  if (story.rows.length > 0) {
    const s = story.rows[0]
    console.log(`  行字段: ${Object.keys(s).join(', ')}`)
    console.log(`  样本: id=${s.id} title=${String(s.title).slice(0, 24)} status=${s.status} assignedTo=${s.assignedTo} openedBy=${s.openedBy}`)
  }
}

// --- 对照：同一账号下 assignedTo（当前实现的口径）---
console.log('\n--- 对照：story / assignedTo（现有口径）---')
const own = await fetchScope('story', 'assignedTo')
console.log(`  行数 ${own?.rows.length ?? -1}，pager.recTotal=${own?.inner?.pager?.recTotal ?? '-'}`)

console.log('\n仅 POST 一次登录，其余 GET，未修改业务数据。')
