// 只读验证：stale-while-revalidate 在真实环境下的表现。
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

let t = Date.now()
const a = await c.mine()
console.log(`第 1 次（冷启动）   ${String(Date.now() - t).padStart(6)} ms  cached=${a.cached} stale=${a.stale ?? false} stories=${a.stories.length}`)

t = Date.now()
const b = await c.mine()
console.log(`第 2 次（新鲜缓存） ${String(Date.now() - t).padStart(6)} ms  cached=${b.cached} stale=${b.stale ?? false}`)

// 把缓存时间拨到刚过期（61 秒前），模拟「1 分钟后刷新页面」。
c.mineCache.at = Date.now() - 61_000
t = Date.now()
const d = await c.mine()
console.log(`第 3 次（刚过期）   ${String(Date.now() - t).padStart(6)} ms  cached=${d.cached} stale=${d.stale ?? false}  <- 应立刻返回旧数据`)

// 等后台刷新完成。
t = Date.now()
await c.mineRefreshing
console.log(`后台刷新完成        ${String(Date.now() - t).padStart(6)} ms`)

t = Date.now()
const e = await c.mine()
console.log(`第 4 次（刷新后）   ${String(Date.now() - t).padStart(6)} ms  cached=${e.cached} stale=${e.stale ?? false} stories=${e.stories.length}`)
