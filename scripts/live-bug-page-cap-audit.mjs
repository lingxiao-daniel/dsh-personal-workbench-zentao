/**
 * 只读探针：核对「逐产品上限 1000」是否真的会截断结果。
 *
 * 起因：live-bug-scope-audit.mjs 在「全部」页签发现 754 条期望命中却没返回。
 * 宪法性判据：路由 `/bugs` 的 `pager.recTotal` 是**该产品作用域内的真实条数**，
 * 而返回的 `bugs` 数组被 `pageOf()` 按 `limit` 切片。所以只要
 * `recTotal > bugs.length`，就证明这一产品的列表被截断了（用户翻不到后面那些）。
 *
 * 只读。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

const products = await c.products()
console.log(`产品数 ${products.length}\n`)

// UI 实际用的就是 page=1&limit=1000（client.js 5191）。
for (const status of ['unclosed', 'all']) {
  console.log(`=== status=${status}（UI 真实入参 page=1 limit=1000）===`)
  let truncatedProducts = 0
  let unreachable = 0
  for (const p of products) {
    const res = await c.bugs(p.id, status, 1, 1000)
    const total = res.pager?.recTotal ?? 0
    const got = res.bugs?.length ?? 0
    if (total > got) {
      truncatedProducts += 1
      unreachable += total - got
      console.log(`   ❌ 产品 #${p.id} ${p.name}：作用域内 ${total} 条，返回 ${got} 条，翻不到 ${total - got} 条`)
    }
  }
  console.log(`   被截断的产品 ${truncatedProducts} 个，用户永远看不到的条目合计 ${unreachable} 条\n`)
}

console.log('只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
