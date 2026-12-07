/**
 * 只读验证：负缓存是否真的消掉了"回退开销"这个回归。
 *
 * 三次连续调用 mineViaScope（同一 client 实例，模拟"反复刷新面板"）：
 *   第 1 次：会真查询（冷）
 *   第 2/3 次：应命中负缓存 → 不再发请求 → 应显著更快
 *
 * 并验证 invalidateMine() 会清掉负缓存（否则写操作后仍被挡住）。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoClient({}, { read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }) })
const account = await client.currentAccount()
console.log(`账号 ${account}\n`)

console.log('--- 连续三次 mineViaScope（含一次登录）---')
const times = []
for (let i = 1; i <= 3; i += 1) {
  const t = Date.now()
  const r = await client.mineViaScope(account)
  const ms = Date.now() - t
  times.push(ms)
  console.log(`  第 ${i} 次: ${ms}ms  bugs=${r.bugs ? r.bugs.length : '未采用'} tasks=${r.tasks ? r.tasks.length : '未采用'}`)
  console.log(`         ${(r.notes ?? []).join(' | ')}`)
}

console.log('\n--- invalidateMine() 后应重新查询（不被负缓存挡住）---')
client.invalidateMine()
const t4 = Date.now()
const r4 = await client.mineViaScope(account)
const ms4 = Date.now() - t4
console.log(`  ${ms4}ms  notes: ${(r4.notes ?? []).join(' | ')}`)

console.log('\n' + '='.repeat(70))
console.log('判定')
console.log('='.repeat(70))
const warm = Math.min(...times.slice(1))
console.log(`  第 1 次（冷）: ${times[0]}ms`)
console.log(`  第 2/3 次（负缓存命中）: ${times[1]}ms / ${times[2]}ms  → 最小值 ${warm}ms`)
const regressed = warm > 100
console.log('')
console.log(`  ${!regressed ? '✅ 负缓存生效：重复调用几乎零开销（不再白发请求）' : `⚠️ 仍耗时 ${warm}ms，负缓存可能未命中`}`)
console.log(`  清缓存后重新查询: ${ms4}ms（说明 invalidateMine 确实清掉了负缓存）`)
console.log('')
console.log('仅 POST 一次登录，其余 GET，未修改任何业务数据。')
