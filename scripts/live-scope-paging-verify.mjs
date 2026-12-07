/**
 * 只读探针：**多页翻页**的正确性（批次 5 最容易静默出错的地方）。
 *
 * 为什么单独测这一条：`bug/openedBy` 服务端总 **2930** 条，单页 1000 → 必须翻 3 页。
 * 如果翻页写错（pageID 没传、或把第一页当全量），结果是**静默截断**：
 * 界面显示"1000 条"，看起来完全正常，实际少了 2/3。
 * 这类错不会报错，只能靠条数对账发现。
 *
 * 只读：一次登录 POST，其余 GET。
 */
import { ZentaoWebScope } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoWebScope({ baseUrl: acc.baseUrl, account: acc.account, password: acc.password })
const login = await client.ensureSession()
console.log(`登录 ${login.ok ? '✅' : '❌'} ${login.ok ? '' : login.why}`)
if (!login.ok) process.exit(1)

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures += 1
}

console.log('\n--- 逐页取，确认 pageID 真的换了内容 ---')
const pages = []
for (const page of [1, 2, 3]) {
  const t = Date.now()
  const r = await client.fetchScope('bug', 'openedBy', { page })
  console.log(`  page${page}: ${r.ok ? `${r.rows.length} 条（总 ${r.total}）` : `❌ ${r.why}`}  ${Date.now() - t}ms`)
  pages.push(r.ok ? r.rows.map((x) => Number(x.id)) : [])
}
const [p1, p2, p3] = pages
check('三页都有数据', p1.length > 0 && p2.length > 0 && p3.length > 0, `${p1.length}/${p2.length}/${p3.length}`)
const s1 = new Set(p1)
const overlap12 = p2.filter((id) => s1.has(id)).length
const s2 = new Set(p2)
const overlap23 = p3.filter((id) => s2.has(id)).length
check('page1∩page2 无重复', overlap12 === 0, `重复 ${overlap12} 条`)
check('page2∩page3 无重复', overlap23 === 0, `重复 ${overlap23} 条`)

console.log('\n--- fetchScopeAll 全量对账 ---')
const t0 = Date.now()
const all = await client.fetchScopeAll('bug', 'openedBy')
const ms = Date.now() - t0
if (!all.ok) {
  check('全量取回', false, all.why)
} else {
  console.log(`  取到 ${all.rows.length} 条，服务端总 ${all.total}，翻 ${all.pages} 页，${ms}ms`)
  check('条数 == 服务端总量（证明没有静默截断）', all.rows.length === all.total, `${all.rows.length} vs ${all.total}`)
  check('确实翻了多页', all.pages >= 3, `pages=${all.pages}`)
  check('未被截断标记', all.truncated === false)
  const ids = all.rows.map((r) => Number(r.id))
  check('全量无重复 id', new Set(ids).size === ids.length, `unique=${new Set(ids).size}`)
  check('第一页确实是子集（确认并集而非覆盖）', p1.every((id) => ids.includes(id)))
}

console.log('\n--- 与探针基线交叉验证 ---')
const baseline = await client.fetchScope('bug', 'openedBy', { page: 1 })
check('单次请求 total 与探针基线 2930 一致', baseline.ok && baseline.total === 2930, `total=${baseline.ok ? baseline.total : '-'}`)
check('单页上限 1000 生效（这正说明必须翻页）', baseline.ok && baseline.rows.length === 1000, `rows=${baseline.ok ? baseline.rows.length : '-'}`)

console.log('\n' + '='.repeat(60))
console.log(failures === 0 ? '多页翻页全部通过 ✓' : `${failures} 项失败 ✗`)
console.log('仅 POST 一次登录，其余 GET，未修改业务数据。')
process.exit(failures === 0 ? 0 : 1)
