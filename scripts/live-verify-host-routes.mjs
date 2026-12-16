/**
 * 验证运行中的 Host 是否已加载新代码：
 * 直接调 buildRoutes（与线上同一份源码，经 junction 直读），
 * 确认 /create-options 路由存在且能返回数据。
 *
 * 注意：这只是验证"源码逻辑正确"。线上进程是否加载了同一份，
 * 由进程启动时间 vs 文件修改时间判定（已确认 14:07 启动 > 所有改动）。
 */
import { buildRoutes, ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
await client.ensureSession()

const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, null)

console.log('=== 关键路由是否注册 ===')
for (const p of ['/create-options', '/builds', '/bootstrap']) {
  const hit = routes.find((r) => String(r.path).endsWith(p))
  console.log(`  ${p.padEnd(18)} ${hit ? '✅ ' + hit.path : '❌ 缺失'}`)
}

const target = routes.find((r) => String(r.path).endsWith('/create-options'))
if (!target) process.exit(1)

const call = (url) => new Promise((resolve) => {
  const req = {
    url, method: 'GET',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' },
  }
  const res = { writeHead: () => {}, setHeader: () => {}, end: (b) => resolve(String(b)) }
  target.handler(req, res).catch((e) => resolve(JSON.stringify({ error: String(e) })))
})

// 用自动挑选的产品，不硬编码
const products = await client.products()
let picked = null
for (const p of products.slice(0, 15)) {
  const o = await client.createOptions(p.id, 0).catch(() => null)
  if (o && o.projects.length > 0 && o.modules.length > 1 && o.branches.length >= 2) { picked = { p, o }; break }
}
if (!picked) { console.log('\n没有合适产品可用于验证'); process.exit(0) }

console.log(`\n=== 实测路由（产品 ${picked.p.id}）===`)
const raw = await call(`/zentao-panel/api/create-options?productID=${picked.p.id}&branchID=0`)
const body = JSON.parse(raw)
if (body.error) { console.log('  ❌ 路由错误:', body.error); process.exit(1) }
for (const k of ['branches', 'projects', 'executions', 'builds', 'modules']) {
  console.log(`  ${k.padEnd(11)}: ${Array.isArray(body[k]) ? body[k].length : '(缺失)'}`)
}

// 换分支后模块数应变
if (picked.o.branches.length > 1) {
  const other = picked.o.branches.find((b) => b.id !== 0)
  const raw2 = await call(`/zentao-panel/api/create-options?productID=${picked.p.id}&branchID=${other.id}`)
  const body2 = JSON.parse(raw2)
  console.log(`\n  切到分支 ${other.id}: modules=${body2.modules.length}（主干 ${body.modules.length}）`)
  console.log(`  → 级联生效: ${body2.modules.length !== body.modules.length ? '✅' : '⚠️ 数量相同，可能验不出'}`)
}

// 非法入参
const bad = JSON.parse(await call('/zentao-panel/api/create-options?productID=0'))
console.log(`\n  productID=0 → ${JSON.stringify(bad)}`)
