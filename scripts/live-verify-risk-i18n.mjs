/**
 * 端到端验证：模拟 Host 的输出，确认每个 reason 都带可查的 labelKey。
 * 直接调 /workitems 路由的真实逻辑，不经过 HTTP。
 */
import { buildRoutes, ZentaoClient } from '../index.js'
import { WorkbenchStore } from '../lib/workbench-store.mjs'
import { loadSavedAccount } from './live-account.mjs'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const acc = loadSavedAccount()
// /workitems 会读风险配置，必须给真实 store；用只读方式打开现有库。
const dataDir = process.env.DSH_WORKBENCH_DATA_DIR
const store = new WorkbenchStore(join(dataDir, 'workbench.db')).open()

const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
}, store)
await client.ensureSession()

const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, store)
const target = routes.find((r) => String(r.path).endsWith('/workitems'))
if (!target) { console.log('❌ 未找到 /workitems 路由'); process.exit(1) }

const call = (url) => new Promise((resolve) => {
  const req = {
    url, method: 'GET',
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
    socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' },
  }
  const res = { writeHead: () => {}, setHeader: () => {}, end: (b) => resolve(String(b)) }
  target.handler(req, res).catch((e) => resolve(JSON.stringify({ error: String(e) })))
})

const raw = await call('/zentao-panel/api/workitems?limit=200&includeDone=1')
const body = JSON.parse(raw)
if (body.error) { console.log('路由错误:', body.error); process.exit(1) }

const items = body.items ?? []
console.log(`=== /workitems 返回 ${items.length} 条 ===`)

// 字典
const src = readFileSync('E:/works/DSH/demo/personal-workbench/client.js', 'utf8')
const zh = src.slice(src.indexOf('const zh = {'), src.indexOf('const en = {'))
const dict = new Set([...zh.matchAll(/'risk\.rule\.([A-Za-z_]+)'/g)].map((m) => m[1]))

// 检查每条 reason
let totalReasons = 0
const seen = new Map()
let broken = 0
for (const item of items) {
  for (const r of item.risk?.reasons ?? item.reasons ?? []) {
    totalReasons += 1
    seen.set(r.code, r.labelKey)
    if (!dict.has(r.labelKey)) {
      broken += 1
      console.log(`  ❌ code="${r.code}" labelKey="${r.labelKey}" 字典查不到`)
    }
  }
}

console.log(`\n共 ${totalReasons} 条 reason`)
console.log('=== code → labelKey 映射（实测）===')
for (const [code, key] of [...seen.entries()].sort()) {
  console.log(`  ${code.padEnd(14)} → ${String(key).padEnd(14)} 字典${dict.has(key) ? '✅' : '❌'}`)
}
console.log(`\n结论：${broken === 0 ? '✅ 全部可查，界面不会再出现字面量' : `❌ ${broken} 条查不到`}`)

console.log('\n只读：未修改任何业务数据。')
