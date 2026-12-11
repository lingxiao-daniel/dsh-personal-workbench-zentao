/**
 * 只读：从禅道提单页数据里解析 项目 / 执行 / 版本 / 模块 的结构。
 *
 * 这些是禅道给「提 Bug」页准备的候选数据 —— 权威来源，且已按产品过滤。
 * 不硬编码真实产品 ID：默认自动挑第一个能取到数据的产品。
 */
import { ZentaoWebScope } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const w = new ZentaoWebScope({ baseUrl: acc.baseUrl, account: acc.account, password: acc.password, cookies: acc.cookie })
const ready = await w.ensureSession()
if (!ready.ok) { console.log('登录失败:', ready.why); process.exit(1) }

const fetchBugCreate = async (productID, branchID) => {
  const res = await fetch(`${w.webRoot}/bug-create-${productID}-${branchID}.json`, {
    headers: { Cookie: w.jar.header(), 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(30000),
  })
  const text = await res.text()
  if (!text.trim().startsWith('{')) return null
  const outer = JSON.parse(text)
  return typeof outer.data === 'string' ? JSON.parse(outer.data) : outer.data
}

/** 找一个有数据的产品：优先用环境变量，否则自动探测。 */
const pickProduct = async () => {
  const explicit = Number(process.env.ZT_PROBE_PRODUCT_ID ?? 0)
  if (explicit > 0) return explicit
  const products = await fetch(`${w.webRoot}/product-browse-0-id_desc-0-50-1.json`, {
    headers: { Cookie: w.jar.header(), 'User-Agent': 'Mozilla/5.0', Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(25000),
  }).then((r) => r.text()).then((t) => {
    try {
      const o = JSON.parse(t)
      const d = typeof o.data === 'string' ? JSON.parse(o.data) : o.data
      const bag = d?.products ?? {}
      return Object.keys(Array.isArray(bag) ? {} : bag).map(Number).filter((n) => n > 0)
    } catch { return [] }
  }).catch(() => [])
  for (const pid of products) {
    const d = await fetchBugCreate(pid, 0).catch(() => null)
    if (d && Object.keys(d.projects ?? {}).length > 0) {
      console.log(`自动挑选产品 ${pid}`)
      return pid
    }
  }
  throw new Error('没有能取到提单页数据的产品')
}

const PRODUCT = await pickProduct()
const data = await fetchBugCreate(PRODUCT, 0)
if (!data) { console.log('取数失败'); process.exit(1) }

const dump = (label, v, limit = 8) => {
  console.log(`\n=== ${label} ===`)
  if (v === null || v === undefined) { console.log('  null/undefined'); return }
  if (Array.isArray(v)) {
    console.log(`  数组 ${v.length} 条`)
    v.slice(0, limit).forEach((x) => console.log(`    ${JSON.stringify(x).slice(0, 140)}`))
    return
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v)
    console.log(`  对象 ${keys.length} 键`)
    keys.slice(0, limit).forEach((k) => {
      const vv = v[k]
      console.log(`    ${k} → ${typeof vv === 'object' ? JSON.stringify(vv).slice(0, 90) : JSON.stringify(vv)}`)
    })
    return
  }
  console.log(`  ${JSON.stringify(v)}`)
}

dump('branches', data.branches)
dump('projects', data.projects)
dump('executions', data.executions)
dump('builds', data.builds, 5)
dump('moduleOptionMenu', data.moduleOptionMenu, 8)

console.log('\n=== 关键判据 ===')
const branches = Object.keys(data.branches ?? {})
console.log(`  分支数: ${branches.length}`)
const mods = Object.keys(data.moduleOptionMenu ?? {})
console.log(`  模块数: ${mods.length}（含根节点 "0"）`)
console.log(`  项目数: ${Object.keys(data.projects ?? {}).length}`)
console.log(`  执行数: ${Object.keys(data.executions ?? {}).length}`)

console.log('\n只读：仅登录一次，其余 GET。')
