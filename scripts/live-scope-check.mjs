// 只读验证：用改完的真实 ZentaoClient 核对结果是否与禅道仪表盘一致（1 BUG / 21 需求）。
// 凭据从 account.json 读；只读，不写禅道。
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const store = {
  read: () => ({
    baseUrl: acc.baseUrl,
    account: acc.account,
    password: acc.password,
  }),
}
const client = new ZentaoClient({}, store)
await client.ensureSession()

const products = await client.products()
const executions = await client.executions()
console.log('产品数:', products.length, '(禅道共 31)')
console.log('迭代数:', executions.length, '(禅道共 173)')

const mineBugs = await client.bugs('all', 'assignedtome', 1, 1000)
console.log('\n缺陷 · 指派给我:', mineBugs.bugs.length, '(仪表盘 1)')
mineBugs.bugs.forEach((b) => console.log(`   #${b.id} status=${b.status} ${b.statusText} 标题=${String(b.title).slice(0, 36)}`))

const allBugs = await client.bugs('all', 'unclosed', 1, 1000)
console.log('\n缺陷 · 未关闭:', allBugs.bugs.length)

const mineStories = await client.stories('all', 'assignedtome')
console.log('\n需求 · 指派给我:', mineStories.stories.length, '(仪表盘 21)')
mineStories.stories.slice(0, 5).forEach((s) => console.log(`   #${s.id} ${s.statusText} ${String(s.title).slice(0, 36)}`))

const allStories = await client.stories('all', 'all')
console.log('\n需求 · 全部:', allStories.stories.length)

const mine = await client.mine()
console.log('\n我的待办: bugs =', mine.bugs.length, ', stories =', mine.stories.length, ', tasks =', mine.tasks.length)
