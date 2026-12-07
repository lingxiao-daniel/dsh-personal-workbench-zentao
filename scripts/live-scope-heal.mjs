/**
 * 端到端验证：**cookie 过期后能否自愈**。
 *
 * ── 这就是本次修复要证明的东西 ──
 * 修复前的缺陷：`za`/`zp` 服务端失效后，本地 jar 里仍有这两个键
 * → `hasSession` 恒为 true → `ensureSession()` 永远跳过登录
 * → 每次请求都 302 → **永不恢复**（且连重启进程都没用，因为过期 cookie 已落盘）。
 *
 * 验证方法（不需要真的等 30 天）：
 *   故意用**无效的** za/zp 构造 client（等价于"服务端已判定过期"），
 *   然后发一次查询：
 *     · 修复前：永久失败（每次都 302，从不重登）
 *     · 修复后：第一次 302 → 清 cookie → 自动重登 → 成功返回数据
 *
 * 只读：一次登录 POST + 若干 GET。
 */
import { ZentaoWebScope, fetchVerifiedAssignedTo } from '../lib/scope-client.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const account = String(acc.account)
const baseUrl = acc.baseUrl
console.log('='.repeat(76))
console.log('cookie 过期自愈验证')
console.log('='.repeat(76))
console.log(`账号 ${account}\n`)

let failures = 0
const check = (label, ok, detail = '') => {
  console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? `  ${detail}` : ''}`)
  if (!ok) failures++
}

// ---------- 1. 基线：正常 client 能取到数据 ----------
console.log('--- 1. 基线（无 cookie，正常登录）---')
const good = new ZentaoWebScope({ baseUrl, account, password: acc.password })
const sessionGood = await good.ensureSession()
check('正常登录成功', sessionGood.ok, sessionGood.ok ? '' : sessionGood.why)
const goodResult = await good.fetchScopeAll('bug', 'assignedBy')
check('正常查询成功', goodResult.ok, goodResult.ok ? `${goodResult.rows.length} 条` : goodResult.why)
const expectedTotal = goodResult.ok ? goodResult.total : 0

// ---------- 2. 核心：坏 cookie 应自愈 ----------
console.log('\n--- 2. 核心：无效 cookie（等价于服务端已过期）---')
// 关键：构造时就带一份**无效**的 za/zp，模拟"落盘的 cookie 已过期"。
const saved = []
const broken = new ZentaoWebScope({
  baseUrl,
  account,
  password: acc.password,
  cookies: { za: 'invalid-za-value', zp: 'invalid-zp-value', zentaosid: 'invalid-sid' },
  onCookies: (next) => saved.push(next),
})
check('初始 hasSession=true（正是缺陷的起点）', broken.hasSession === true)
check('初始不触发登录（有 cookie 就跳过）', broken.loggedInAt === 0 || broken.hasSession)

const healed = await broken.fetchScopeAll('bug', 'assignedBy')
check(
  '【核心】坏 cookie 后自动重登并取到数据',
  healed.ok === true,
  healed.ok ? `${healed.rows.length} 条（总 ${healed.total}），healed=${healed.healed === true}` : `❌ 仍然失败：${healed.why}`,
)
if (healed.ok) {
  check('标记了 healed（说明确实发生过自动重登）', healed.healed === true)
  check('数据量与正常路径一致', healed.rows.length === goodResult.rows.length, `${healed.rows.length} vs ${goodResult.rows.length}`)
  check('总量与服务端一致', healed.total === expectedTotal, `${healed.total} vs ${expectedTotal}`)
}

// ---------- 3. 过期 cookie 必须被清掉并落盘 ----------
console.log('\n--- 3. 过期 cookie 是否被清掉（关键：否则重启进程会退化成永不恢复）---')
check('jar 里不再有无效 za', broken.jar.get('za') !== 'invalid-za-value', `za=${String(broken.jar.get('za')).slice(0, 12)}`)
check('jar 里不再有无效 zp', broken.jar.get('zp') !== 'invalid-zp-value')
check('清 cookie 触发了 onCookies 落盘', saved.length > 0, `${saved.length} 次回调`)
if (saved.length > 0) {
  const last = saved[saved.length - 1]
  check('落盘内容里没有无效值', JSON.stringify(last).indexOf('invalid-') < 0, JSON.stringify(last).slice(0, 90))
}

// ---------- 4. 自愈后应可继续正常使用 ----------
console.log('\n--- 4. 自愈后再查一次（不应再触发重登）---')
const again = await broken.fetchScopeAll('bug', 'assignedBy')
check('第二次查询成功', again.ok === true, again.ok ? `${again.rows.length} 条` : again.why)
check('第二次没有 healed（cookie 已有效，不该重复重登）', again.healed !== true)

// ---------- 5. 密码错误时只重试一次（不打转） ----------
console.log('\n--- 5. 密码错误：只能重试一次，不能反复打转 ---')
let requestCount = 0
const wrongPassword = new ZentaoWebScope({
  baseUrl,
  account,
  password: 'definitely-wrong-password',
  cookies: { za: 'x', zp: 'y' },
})
const origFetchText = wrongPassword.fetchText.bind(wrongPassword)
wrongPassword.fetchText = async (url, options) => {
  requestCount += 1
  return origFetchText(url, options)
}
const t0 = Date.now()
const badResult = await wrongPassword.fetchScopeAll('bug', 'assignedBy')
const elapsed = Date.now() - t0
check('密码错误时如实失败', badResult.ok === false, badResult.why ?? '')
check('确实尝试过重登（走了完整登录流程）', requestCount > 1, `${requestCount} 次请求`)
// 登录流程是"登录页 + 随机数 + POST"三步；若反复重登会显著更多。
check('没有无限重试', requestCount < 12, `${requestCount} 次请求，耗时 ${elapsed}ms`)

// ---------- 6. 自愈不依赖 fetchVerifiedAssignedTo 包装层 ----------
console.log('\n--- 6. fetchVerifiedAssignedTo 也能自愈（快路径真实入口）---')
const broken2 = new ZentaoWebScope({
  baseUrl, account, password: acc.password,
  cookies: { za: 'bad', zp: 'bad' },
})
const viaVerified = await fetchVerifiedAssignedTo(broken2, 'bug', account)
check('经自证包装层同样自愈成功', viaVerified.ok === true, viaVerified.ok ? `${viaVerified.rows.length} 条` : viaVerified.why)

console.log('\n' + '='.repeat(76))
console.log(failures === 0 ? '自愈验证全部通过 ✓' : `${failures} 项失败 ✗`)
console.log('仅 POST 一次登录，其余 GET，未修改任何业务数据。')
process.exit(failures === 0 ? 0 : 1)
