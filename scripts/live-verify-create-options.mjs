/**
 * 只读验证：createOptions(productID, branchID) 返回的项目/执行/版本是否符合预期。
 *
 * 不硬编码真实产品 ID：默认自动挑一个"有项目且有执行"的产品，
 * 因为它才能验出「项目 → 执行」的归属是否正确。需要指定时用 `ZT_PROBE_PRODUCT_ID`。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

const pickProduct = async () => {
  const explicit = Number(process.env.ZT_PROBE_PRODUCT_ID ?? 0)
  if (explicit > 0) return explicit
  const products = await c.products()
  for (const p of products.slice(0, 15)) {
    const o = await c.createOptions(p.id, 0).catch(() => null)
    if (o === null) continue
    // 要有项目、有执行、有版本，才验得全
    if (o.projects.length > 0 && o.executions.length > 0 && o.builds.length > 0) {
      console.log(`自动挑选产品 ${p.id}（项目 ${o.projects.length} / 执行 ${o.executions.length} / 版本 ${o.builds.length}）`)
      return p.id
    }
  }
  throw new Error('没有同时含 项目+执行+版本 的产品，本实例验不了')
}

const PRODUCT = await pickProduct()
const t0 = Date.now()
const opts = await c.createOptions(PRODUCT, 0)
const ms = Date.now() - t0

console.log(`\n=== 产品 ${PRODUCT}：耗时 ${ms}ms ===`)
console.log(`  branches  : ${opts.branches.length}`)
console.log(`  projects  : ${opts.projects.length}`)
console.log(`  executions: ${opts.executions.length}`)
console.log(`  builds    : ${opts.builds.length}`)
console.log(`  modules   : ${opts.modules.length}`)

console.log('\n  项目：')
opts.projects.slice(0, 8).forEach((p) => console.log(`    ${p.id}: ${p.name}`))

console.log('\n  执行（含 projectName 归属）：')
opts.executions.slice(0, 8).forEach((e) => console.log(`    ${e.id}: ${e.name}  ← projectName="${e.projectName}"`))

console.log('\n  版本（前 5 个）：')
opts.builds.slice(0, 5).forEach((b) => console.log(`    ${JSON.stringify(b.id)}: ${b.name}`))

// 级联正确性：随便挑一个项目，看它名下有几个执行
const target = opts.projects[0]
if (target) {
  const owned = opts.executions.filter((e) => e.projectName === target.name)
  console.log(`\n  === 项目 ${target.id} "${target.name}" → ${owned.length} 个执行 ===`)
  owned.slice(0, 5).forEach((e) => console.log(`    ${e.id}: ${e.name}`))
}

// 缓存
const t1 = Date.now()
await c.createOptions(PRODUCT, 0)
console.log(`\n二次调用（缓存）：${Date.now() - t1}ms`)

// 边界
console.log(`\ncreateOptions(0) = ${JSON.stringify(await c.createOptions(0))}`)

console.log('\n只读：未修改任何业务数据。')
