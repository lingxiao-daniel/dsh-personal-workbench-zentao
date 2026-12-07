// 只读验证：mine() 是否包含需求、耗时是否下降。
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const mk = () => new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})

const c = mk()
await c.ensureSession()

const t0 = Date.now()
const mine = await c.mine()
const ms = Date.now() - t0
console.log('=== mine() 冷启动 ===')
console.log(`耗时: ${ms} ms   (修复前约 50000 ms)`)
console.log(`account = ${mine.account}`)
console.log(`bugs    = ${mine.bugs.length}`)
console.log(`stories = ${mine.stories.length}`)
console.log(`tasks   = ${mine.tasks.length}`)
console.log('\nstories 样例:')
mine.stories.slice(0, 6).forEach((s) => console.log(`   #${s.id} ${s.statusText} ${String(s.title).slice(0, 40)}`))
console.log('\nbugs 样例:')
mine.bugs.slice(0, 3).forEach((b) => console.log(`   #${b.id} ${b.statusText} ${String(b.title).slice(0, 40)}`))

// 缓存命中应更快。
const t1 = Date.now()
await c.mine()
console.log(`\n缓存命中: ${Date.now() - t1} ms`)
