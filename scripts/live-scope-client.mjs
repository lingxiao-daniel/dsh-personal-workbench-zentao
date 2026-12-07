/**
 * 只读冒烟：用**真实实现**（lib/scope-client.mjs）跑一遍作用域端点。
 *
 * 这是批次 5 的关键验证——不像前几个批次只能靠静态断言，
 * 这里真的连上禅道、真的登录、真的解析双层 JSON 与键控对象。
 *
 * 只读：除了一次登录 POST，其余全部 GET，不改任何业务数据。
 *
 * 用法：node scripts/live-scope-client.mjs
 */
import { ZentaoWebScope, scopeRows, scopeTotal, unwrapScopeResponse, SCOPE_FIELDS } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
if (!acc.baseUrl || !acc.account || !acc.password) {
  console.error('凭据不完整')
  process.exit(1)
}

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures += 1
}

console.log('='.repeat(76))
console.log('作用域客户端 · 真实冒烟（lib/scope-client.mjs）')
console.log('='.repeat(76))

// ---------- 纯函数先自检 ----------
console.log('\n--- 纯函数 ---')
check('unwrapScopeResponse 认双层 JSON', (() => {
  const inner = { bugs: { 1: { id: 1 } }, pager: { recTotal: 5 } }
  const outer = JSON.stringify({ status: 'success', data: JSON.stringify(inner) })
  const r = unwrapScopeResponse(outer)
  return r.ok && r.inner.pager.recTotal === 5
})())
check('scopeRows 认键控对象（非数组）', scopeRows({ bugs: { 7: { id: 7 }, 8: { id: 8 } } }, 'bug').length === 2)
check('scopeRows 认不规则复数 stories', scopeRows({ stories: { 9: { id: 9 } } }, 'story').length === 1)
check('scopeRows 认空数组', scopeRows({ bugs: [] }, 'bug').length === 0)
check('scopeTotal 用 pager.recTotal（inner.recTotal 是 0 字符串）', scopeTotal({ recTotal: '0', pager: { recTotal: 920 } }) === 920)
check('scopeTotal 读得懂字符串数字', scopeTotal({ pager: { recTotal: '57' } }) === 57)

// ---------- 真实连接 ----------
const client = new ZentaoWebScope({
  baseUrl: acc.baseUrl,
  account: acc.account,
  password: acc.password,
})
console.log(`\n--- 连接 ---`)
console.log(`  网页根: ${client.webRoot}`)
check('configured', client.configured)
check('未登录时 hasSession=false', client.hasSession === false)

const t0 = Date.now()
const login = await client.ensureSession()
const loginMs = Date.now() - t0
check('网页登录成功', login.ok, login.ok ? `耗时 ${loginMs}ms` : login.why)
check('拿到长期 cookie za/zp', client.hasSession, `cookies=${client.jar.names().filter((n) => n === 'za' || n === 'zp').join(',')}`)
if (!login.ok) { console.log('\n登录失败，终止。'); process.exit(1) }

// ---------- 逐视角对照探针基线 ----------
console.log('\n--- 视角 × 类型（对照探针基线）---')
// 探针实测基线（本实例）
const BASELINE = {
  'bug/assignedBy': 920,
  'story/assignedBy': 57,
  'bug/openedBy': 2930,
  'bug/resolvedBy': 82,
  'story/assignedTo': 1,
}
for (const [key, expected] of Object.entries(BASELINE)) {
  const [kind, scope] = key.split('/')
  const t = Date.now()
  const r = await client.fetchScope(kind, scope, { page: 1 })
  const ms = Date.now() - t
  if (!r.ok) { check(`${key}`, false, r.why); continue }
  check(`${key}`, r.total === expected, `total=${r.total}（探针基线 ${expected}）首行 ${r.rows.length} 条，${ms}ms`)
}

// ---------- 全量翻页 ----------
console.log('\n--- 全量翻页（fetchScopeAll）---')
const all = await client.fetchScopeAll('bug', 'assignedBy')
check('bug/assignedBy 全量', all.ok, all.ok ? `取到 ${all.rows.length} 条 / 服务端总 ${all.total}，翻了 ${all.pages} 页` : all.why)
if (all.ok) {
  const ids = all.rows.map((r) => Number(r.id))
  check('无重复 id', new Set(ids).size === ids.length, `unique=${new Set(ids).size} total=${ids.length}`)
  check('条数与服务端一致', all.rows.length === all.total, `${all.rows.length} vs ${all.total}`)
  check('未被截断', all.truncated === false)
}

// ---------- 行字段可直接复用现有归一化 ----------
console.log('\n--- 行字段可复用性（决定能否套用 normalize*）---')
const storyAll = await client.fetchScopeAll('story', 'assignedBy')
if (storyAll.ok && storyAll.rows.length > 0) {
  const row = storyAll.rows[0]
  // 现有 normalizeStory 需要的字段
  const needed = ['id', 'title', 'status', 'pri', 'product', 'openedBy', 'assignedTo']
  const missing = needed.filter((f) => !(f in row))
  check('story 行含归一化所需字段', missing.length === 0, missing.length ? `缺 ${missing.join(',')}` : '')
  check('story assignedBy 条数与基线一致', storyAll.rows.length === 57, `${storyAll.rows.length}`)
} else {
  check('story/assignedBy 可查', false, storyAll.why ?? '空')
}

// ---------- 认证明失效时的行为（不重登、明确上报） ----------
console.log('\n--- 失效 Cookie 的行为 ---')
const bad = new ZentaoWebScope({
  baseUrl: acc.baseUrl,
  account: acc.account,
  password: acc.password,
  cookies: { za: 'invalid', zp: 'invalid' },
})
const badResult = await bad.fetchScope('bug', 'assignedBy')
check('坏 cookie 不抛异常', typeof badResult.ok === 'boolean')
check('坏 cookie 明确上报失败', badResult.ok === false, badResult.ok ? '（居然成功了）' : badResult.why)

console.log('\n' + '='.repeat(76))
console.log(failures === 0 ? '全部通过 ✓' : `${failures} 项失败 ✗`)
console.log('仅 POST 一次登录，其余 GET，未修改业务数据。')
process.exit(failures === 0 ? 0 : 1)
