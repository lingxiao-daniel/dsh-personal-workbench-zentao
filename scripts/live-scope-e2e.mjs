/**
 * 端到端验证（批次 5）：作用域层真的能多带出「我转出的需求」。
 *
 * 这是本批次**唯一真正重要的验证**：不是"代码能跑"，
 * 而是"它确实带出了原来带不出来的条目"。
 *
 * 做法：对同一个账号分别跑
 *   A) 只用原有三层（字段 + 动作 + 台账）
 *   B) 再加上服务端 assignedBy 作用域层
 * 对比两者的 id 集合差异。差异必须非空——否则这一层白加了。
 *
 * 只读：一次登录 POST + 若干 GET。
 */
import { ZentaoClient } from '../index.js'
import { buildParticipation } from '../lib/story-scope.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoClient({}, { read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }) })

console.log('='.repeat(76))
console.log('批次 5 端到端：作用域层能否多带出「我转出的需求」')
console.log('='.repeat(76))

const account = await client.currentAccount()
console.log(`账号: ${account}`)

// --- 1. 作用域层本身可取 ---
console.log('\n--- 1. 作用域层取数 ---')
const t0 = Date.now()
const scope = await client.scopeAssignedBy('story')
const scopeMs = Date.now() - t0
if (scope === undefined) {
  console.log(`  ❌ 作用域层不可用：${client.scopeLastError}`)
  process.exit(1)
}
console.log(`  ✅ 取到 ${scope.rows.length} 条（服务端总 ${scope.total}），${scopeMs}ms，truncated=${scope.truncated}`)
console.log(`  样本: ${scope.rows.slice(0, 5).map((r) => `${r.id}(${r.status})`).join(', ')}`)

// --- 2. 只用原有三层 ---
console.log('\n--- 2. 只用原有三层（字段 + 动作 + 台账）---')
const products = await client.products()
const ledger = client.workbench?.listStoryParticipation?.(account) ?? []
const warnings = []
const targets = products.map((p) => p.id)

// 复用真实取数（未关闭 + 我关闭的）
const collect = async (view) => {
  const query = new URLSearchParams({ browseType: view, branch: 'all' }).toString()
  const pages = []
  for (const id of targets) {
    try {
      const rows = await client.paged(`/products/${id}/stories?${query}`, 'stories', { size: 1000 })
      pages.push(...(Array.isArray(rows) ? rows : []))
    } catch { /* 与实现一致：失败记 warning，不中断 */ }
  }
  return pages
}
console.log('  拉取需求池（未关闭 + 我关闭的）…')
const unclosed = await collect('unclosed')
const closedByMe = await collect('closedbyme')
const pool = [...unclosed, ...closedByMe].filter((s) => s && Number(s.deleted ?? 0) === 0)
console.log(`  池: ${pool.length} 条（原实现要扫 ${targets.length} 个产品 × 2 视图）`)

const dynamicEntries = await client.captureParticipationFromDynamic(account, warnings).catch(() => [])
const actionResults = {}
for (const e of dynamicEntries) actionResults[e.id] = { mine: true, assignedByMe: e.assignedByMe }
console.log(`  动作历史确认: ${dynamicEntries.length} 条；台账: ${ledger.length} 条`)

const threeLayers = buildParticipation({
  account, stories: pool, ledger, isOwned: (v, w) => String(v ?? '') === String(w ?? '') && String(w ?? '') !== '',
  actionResults,
})
const idsThree = new Set(threeLayers.entries.keys())
console.log(`  三层合并: ${idsThree.size} 条（字段 ${threeLayers.fromField} / 动作 ${threeLayers.fromAction} / 台账 ${threeLayers.fromLedger}）`)

// --- 3. 加上作用域层 ---
console.log('\n--- 3. 加上服务端作用域层 ---')
const fourLayers = buildParticipation({
  account, stories: pool, ledger,
  isOwned: (v, w) => String(v ?? '') === String(w ?? '') && String(w ?? '') !== '',
  actionResults,
  scopeRows: scope.rows,
})
const idsFour = new Set(fourLayers.entries.keys())
console.log(`  四层合并: ${idsFour.size} 条（作用域层贡献 ${fourLayers.fromScope}）`)

// --- 4. 关键对比 ---
console.log('\n--- 4. 关键对比：作用域层多带出了什么 ---')
const onlyByScope = [...idsFour].filter((id) => !idsThree.has(id))
const onlyByThree = [...idsThree].filter((id) => !idsFour.has(id))
console.log(`  仅作用域层带出: ${onlyByScope.length} 条`)
console.log(`  仅三层带出（不应被作用域层挤掉）: ${onlyByThree.length} 条`)
if (onlyByScope.length > 0) {
  const sample = scope.rows.filter((r) => onlyByScope.includes(Number(r.id))).slice(0, 10)
  for (const r of sample) {
    console.log(`    + #${r.id} [${r.status}] ${String(r.title).slice(0, 34)}  assignedTo=${r.assignedTo}`)
  }
}

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`\n  ${ok ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures++
}
console.log('')
check('作用域层多带出了条目（证明这一层有实际价值）', onlyByScope.length > 0, `${onlyByScope.length} 条`)
check('没有把原有三层的条目挤掉（并集语义）', onlyByThree.length === 0, `丢了 ${onlyByThree.length} 条`)
check('完整包含原三层结果', [...idsThree].every((id) => idsFour.has(id)))

// --- 5. 被带出的条目确实"字段里已无我" ---
if (onlyByScope.length > 0) {
  console.log('\n--- 5. 抽查：这些条目在原字段里确实找不到我 ---')
  let confirmed = 0
  for (const id of onlyByScope.slice(0, 5)) {
    const row = scope.rows.find((r) => Number(r.id) === Number(id))
    if (!row) continue
    const fieldHasMe = [row.assignedTo, row.openedBy, row.reviewedBy, row.lastEditedBy, row.closedBy]
      .some((v) => String(v ?? '') === account)
    if (!fieldHasMe) confirmed++
    console.log(`    #${id}: assignedTo=${row.assignedTo} openedBy=${row.openedBy} lastEditedBy=${row.lastEditedBy} → 字段命中我=${fieldHasMe}`)
  }
  check('抽查条目确实"当前字段已无我"（正是原实现跟丢的那类）', confirmed > 0, `${confirmed}/${Math.min(5, onlyByScope.length)} 确认`)
}

console.log('\n' + '='.repeat(76))
console.log(failures === 0 ? '端到端验证通过 ✓' : `${failures} 项失败 ✗`)
console.log('仅 POST 一次登录，其余 GET，未修改业务数据。')
process.exit(failures === 0 ? 0 : 1)
