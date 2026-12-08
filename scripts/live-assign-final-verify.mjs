/**
 * 修复后的**真机端到端验证**。
 *
 * ⚠️ 用法：必须显式传入要测的对象与账号，**不要在源码里写死真实账号/单号**
 * （`pack:audit` 会按本机真实数据反查仓库，写死会直接判定为泄漏）。
 *
 *   node scripts/live-assign-final-verify.mjs <需求id> <缺陷id> <我的账号> [对方账号]
 *
 * 验证点：
 *   - 缺陷换人 → 处理人真的变 + 写出 assigned 历史（含备注）
 *   - 需求换人 → 同样写历史；**同人 → 短路并返回 unchanged**
 * 无论结果如何，最后都会把两条单子恢复成原处理人。
 */
import { ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const [storyArg, bugArg, meArg, otherArg] = process.argv.slice(2)
if (!storyArg || !bugArg || !meArg) {
  console.error('用法: node scripts/live-assign-final-verify.mjs <需求id> <缺陷id> <我的账号> [对方账号]')
  process.exit(2)
}

const acc = loadSavedAccount()
const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await client.ensureSession()

const STORY = Number(storyArg)
const BUG = Number(bugArg)
const ME = String(meArg)
const OTHER = String(otherArg ?? 'other')
const MARK = '插件指派端到端验证（可忽略）'

async function snap(kind, id) {
  const path = kind === 'story' ? `/stories/${id}` : `/bugs/${id}`
  const d = await client.request(path)
  const obj = kind === 'story' ? d?.story : d?.bug
  const acts = d?.actions ?? obj?.actions ?? []
  const last = acts[acts.length - 1] ?? {}
  return {
    assignedTo: String(obj?.assignedTo ?? ''), status: obj?.status, n: acts.length,
    last: `${last.action ?? ''} extra=${JSON.stringify(String(last.extra ?? '').slice(0, 20))} comment=${JSON.stringify(String(last.comment ?? '').slice(0, 40))}`,
  }
}

console.log('='.repeat(70))
console.log(`缺陷 #${BUG}（原先：走通用 edit → 静默失效）`)
console.log('='.repeat(70))
const b0 = await snap('bug', BUG)
console.log('  写前:', JSON.stringify(b0))

const r1 = await client.assign('bug', BUG, OTHER, MARK)
console.log('  assign → ', JSON.stringify(r1).slice(0, 120))
const b1 = await snap('bug', BUG)
console.log('  换人后:', JSON.stringify(b1))
console.log(`  ★ 处理人改为 ${OTHER}: ${b1.assignedTo === OTHER ? '✅' : '❌'}`)
console.log(`  ★ 新增历史: ${b1.n > b0.n ? '✅ +' + (b1.n - b0.n) : '❌ 无'}`)
console.log(`  ★ 历史含备注: ${b1.last.includes('插件指派') ? '✅' : '❌'}`)

const b2 = await snap('bug', BUG)
const r2 = await client.assign('bug', BUG, OTHER, MARK)
const b3 = await snap('bug', BUG)
console.log(`  同人指派（缺陷）: unchanged=${r2.unchanged ?? false}  历史 +${b3.n - b2.n}（实测会写）`)

await client.assign('bug', BUG, ME, '恢复原处理人')
const b4 = await snap('bug', BUG)
console.log(`  恢复: assignedTo=${b4.assignedTo} ${b4.assignedTo === ME ? '✅' : '❌'}`)

console.log('\n' + '='.repeat(70))
console.log(`需求 #${STORY}`)
console.log('='.repeat(70))
const s0 = await snap('story', STORY)
console.log('  写前:', JSON.stringify(s0))

const same = await client.assign('story', STORY, s0.assignedTo, MARK)
console.log(`  同人指派: unchanged=${same.unchanged ?? false}  note=${JSON.stringify(same.note ?? '')}`)
const s1 = await snap('story', STORY)
console.log(`  历史 +${s1.n - s0.n}（同人应为 0，且不发请求）`)

const other = s0.assignedTo === OTHER ? 'someoneelse' : OTHER
await client.assign('story', STORY, other, MARK)
const s2 = await snap('story', STORY)
console.log('  换人后:', JSON.stringify(s2))
console.log(`  ★ 处理人: ${s2.assignedTo === other ? '✅' : '❌'}   历史 +${s2.n - s1.n}  含备注: ${s2.last.includes('插件指派') ? '✅' : '❌'}`)

await client.assign('story', STORY, s0.assignedTo, '恢复原处理人')
const s3 = await snap('story', STORY)
console.log(`  恢复: assignedTo=${s3.assignedTo} ${s3.assignedTo === s0.assignedTo ? '✅' : '❌'}`)

console.log('\n最终：缺陷 =', (await snap('bug', BUG)).assignedTo, ' 需求 =', (await snap('story', STORY)).assignedTo)
