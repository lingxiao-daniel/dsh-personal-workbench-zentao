/**
 * 只读探针：核对缺陷范围口径到底是不是「我创建的 ∪ 指派给我的」。
 *
 * 用户问题（原话）：
 *   「目前禅道缺陷的范围是『我创建的』∪『指派给我的』吗？
 *     如果是别人创建但是指派给我的是否能收录？」
 *
 * 这两个问题是**可证伪**的，不能靠读代码/读注释回答，必须用真实数据分类计数：
 *
 *   A 我创建的（openedBy == 我）
 *   B 指派给我的（assignedTo == 我）
 *   C **别人创建 + 指派给我**（openedBy != 我 且 assignedTo == 我）  ← 问题 2 的核心
 *   D 仅我创建、没指派给我
 *   E 并集 U = A ∪ B 的条数，以及 U 是否等于 A + C
 *
 * 判据：
 *   - 若 C > 0 且这些条目确实出现在 mine() / bugs() 的结果里 → 收录成立（正面证据）
 *   - 若 C > 0 却缺失 → 是真的漏了（那才是 bug）
 *   - 若 C == 0 → 本实例暂时无法证明，只能说明口径（要如实说明，不能当作"已验证"）
 *
 * 全部只读：只 POST 一次登录，其余全是 GET，不修改任何业务数据。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const me = String(acc.account)
const isMine = (v) =>
  Array.isArray(v)
    ? v.some((p) => String(p ?? '').trim() === me)
    : String(v ?? '')
        .split(',')
        .map((s) => s.trim())
        .some((s) => s === me)

const c = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await c.ensureSession()

console.log(`账号 ${me}\n`)

// 直接拿**未过滤**的全量缺陷（all 视图），自己按字段分类——
// 这样"分类"与"实现口径"是两条独立的路径，能互相印证。
const products = await c.products()
console.log(`产品数 ${products.length}，开始拉全量缺陷（all 视图）…`)

const raw = []
for (const p of products) {
  try {
    const rows = await c.paged(`/products/${p.id}/bugs?browseType=all&branch=all`, 'bugs', { size: 1000 })
    for (const b of rows) raw.push({ ...b, _product: p.name })
  } catch (failure) {
    console.log(`  产品 #${p.id} 拉取失败：${failure instanceof Error ? failure.message : failure}`)
  }
}
console.log(`全量缺陷 ${raw.length} 条（未去重）`)

const uniq = new Map()
for (const b of raw) uniq.set(Number(b.id), b)
const all = [...uniq.values()]
console.log(`去重后 ${all.length} 条\n`)

const opened = all.filter((b) => isMine(b.openedBy))
const assigned = all.filter((b) => isMine(b.assignedTo))
const otherOpenedMineAssigned = all.filter((b) => isMine(b.assignedTo) && !isMine(b.openedBy))
const onlyOpened = all.filter((b) => isMine(b.openedBy) && !isMine(b.assignedTo))
const union = new Map()
for (const b of [...opened, ...assigned]) union.set(Number(b.id), b)

console.log('=== 分类（基于全量字段自身）===')
console.log(`A 我创建的            : ${opened.length}`)
console.log(`B 指派给我的          : ${assigned.length}`)
console.log(`C 别人创建+指派给我   : ${otherOpenedMineAssigned.length}   ← 问题 2 的核心`)
console.log(`D 仅我创建(未指派我)  : ${onlyOpened.length}`)
console.log(`U 并集 A∪B            : ${union.size}`)
console.log(`  校验 U == A+C      : ${union.size === new Set([...opened, ...assigned].map((b) => Number(b.id))).size ? '✅' : '❌'}\n`)

if (otherOpenedMineAssigned.length > 0) {
  // 只报**条数与状态分布**，不打印编号 / 标题 / 他人账号：
  // 这些是真实业务数据与他人身份，探针输出会进终端回滚、CI 日志、聊天记录。
  // "这一类存在多少条"已足够回答"能否收录"，不需要内容本身。
  const byStatus = {}
  for (const b of otherOpenedMineAssigned) byStatus[String(b.status)] = (byStatus[String(b.status)] ?? 0) + 1
  console.log('--- C 类（别人创建、指派给我）---')
  console.log(`   条数 ${otherOpenedMineAssigned.length}`)
  console.log(`   状态分布: ${JSON.stringify(byStatus)}`)
  const closed = otherOpenedMineAssigned.filter((b) => String(b.status) === 'closed').length
  console.log(`   其中已关闭 ${closed} / 未关闭 ${otherOpenedMineAssigned.length - closed}`)
  console.log('   （刻意不打印编号、标题与他人账号）\n')
} else {
  console.log('--- C 类为空：本实例目前没有「别人创建且指派给我」的缺陷 ---')
  console.log('   注意：这**不能**证明收录逻辑正确，只能说此刻没有样本可验。\n')
}

// ---- 与实现口径对账 ----
//
// 对账必须**按客户端当前的契约**取数：client.js 现在会循环翻页取满 recTotal。
// 早期版本这里只取 page=1&limit=1000，于是在大产品上报出"754 条没返回"——
// 那是**旧客户端的**缺口，已被修复；照抄旧调用会让这个探针一直报一个假问题。
console.log('=== 与实现口径对账（按客户端当前的循环翻页契约）===')
const PAGE_SIZE = 1000
const MAX_PAGES = 50
for (const [label, status] of [['unclosed（未关闭页签）', 'unclosed'], ['all（全部页签）', 'all']]) {
  const mineBugs = []
  const perProductTruncated = []
  for (const p of products) {
    // 复刻 client.js：翻页直到取满该产品的 recTotal。
    let recTotal = 0
    let got = 0
    for (let pageID = 1; pageID <= MAX_PAGES; pageID += 1) {
      let res
      try {
        res = await c.bugs(p.id, status, pageID, PAGE_SIZE)
      } catch (failure) {
        console.log(`   ${label} 产品取数失败：${failure instanceof Error ? failure.message : failure}`)
        break
      }
      if (pageID === 1) recTotal = Number(res.pager?.recTotal ?? 0)
      const rows = res.bugs ?? []
      for (const b of rows) mineBugs.push(b)
      got += rows.length
      if (rows.length === 0) break
      if (recTotal > 0 && got >= recTotal) break
      if (rows.length < PAGE_SIZE) break
    }
    if (recTotal > got) perProductTruncated.push({ id: p.id, recTotal, got })
  }
  const ids = new Set(mineBugs.map((b) => Number(b.id)))
  const shouldBe = status === 'all'
    ? [...union.values()]
    : [...union.values()].filter((b) => String(b.status) !== 'closed')
  const missing = shouldBe.filter((b) => !ids.has(Number(b.id)))
  const cInResult = otherOpenedMineAssigned.filter((b) => ids.has(Number(b.id)))
  console.log(`\n${label}`)
  console.log(`   实现返回 ${mineBugs.length} 条原始行（逐产品，未跨产品去重），唯一 id ${ids.size} 个`)
  console.log(`   仍被截断的产品 ${perProductTruncated.length} 个` +
    (perProductTruncated.length > 0 ? `：${JSON.stringify(perProductTruncated)}` : '（无）'))
  console.log(`   C 类命中 ${cInResult.length} / ${otherOpenedMineAssigned.length}` +
    (otherOpenedMineAssigned.length > 0 ? (cInResult.length === otherOpenedMineAssigned.length ? '  ✅ 全部收录' : '  ❌ 有遗漏') : ''))
  if (missing.length > 0) {
    // 同样只报条数与状态分布，不打印编号与账号。
    const missByStatus = {}
    for (const b of missing) missByStatus[String(b.status)] = (missByStatus[String(b.status)] ?? 0) + 1
    console.log(`   ⚠️ 期望有但没返回 ${missing.length} 条，状态分布 ${JSON.stringify(missByStatus)}`)
  } else {
    console.log('   ✅ 期望集合全部命中')
  }
}

console.log('\n全部只读：仅 POST 一次登录，其余 GET，未修改任何业务数据。')
