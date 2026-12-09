/**
 * 只读探针：产品下拉框改成"可输入筛选"后，重名会不会造成歧义。
 *
 * 为什么值得先查：
 *   可输入筛选是按**标签**匹配的。若两个产品同名，用户输入名字会同时匹配到两条，
 *   下拉里出现两个一模一样的选项——**无法区分该选哪个**（原生 <select> 时代
 *   同样看不清，但那时只能上下拖，现在能搜反而是放大了这个问题）。
 *   禅道允许不同项目集下有同名产品，所以这不是理论风险。
 *
 * 只输出**统计**，不打印真实产品名（仓库是公开的）。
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
console.log(`产品总数 ${products.length}`)

const byName = new Map()
for (const p of products) {
  const name = String(p.name ?? '')
  if (!byName.has(name)) byName.set(name, [])
  byName.get(name).push(p.id)
}
const dupes = [...byName.entries()].filter(([, ids]) => ids.length > 1)

console.log(`去重后名称数 ${byName.size}`)
console.log(`重名组数 ${dupes.length}`)
if (dupes.length > 0) {
  console.log('\n重名情况（**不打印名称**，只报长度与涉及条数）：')
  for (const [name, ids] of dupes) {
    console.log(`  名称长度 ${name.length} 字符，出现 ${ids.length} 次 → 输入该名称会同时匹配 ${ids.length} 条`)
  }
  console.log(`\n结论：存在重名 → 下拉选项需要**附带可区分的后缀**（如产品编号），`)
  console.log(`      否则输入筛选后会出现多个同名选项，无法判断该选哪个。`)
} else {
  console.log('\n结论：本实例无重名产品，按名称筛选不会产生歧义。')
}

// 顺便如实报告名称长度分布：太长的名字在下拉里会被省略号截断。
const lens = products.map((p) => String(p.name ?? '').length).sort((a, b) => a - b)
console.log(`\n名称长度：最短 ${lens[0]}，中位 ${lens[Math.floor(lens.length / 2)]}，最长 ${lens[lens.length - 1]}`)
console.log(`（下拉宽度约 150px，过长的名称会以省略号显示；已加 title 悬停提示）`)

console.log('\n只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
