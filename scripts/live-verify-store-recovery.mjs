/**
 * 最终验证：修复后用真实路由 + 真实 store 跑一遍 /workitems，
 * 确认不再是"加载失败"。这是本次故障的最终判据。
 */
import { buildRoutes, ZentaoClient } from '../index.js'
import { WorkbenchStore } from '../lib/workbench-store.mjs'
import { loadSavedAccount } from './live-account.mjs'
import { join } from 'node:path'

const acc = loadSavedAccount()
const store = new WorkbenchStore(join(process.env.DSH_WORKBENCH_DATA_DIR, 'workbench.db')).open()
const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
}, store)
await client.ensureSession()

const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, store)
const target = routes.find((r) => String(r.path).endsWith('/workitems'))

const call = (url) => new Promise((resolve) => {
  const req = { url, method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' }, socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' } }
  let status = 0
  const res = {
    writeHead: (s) => { status = s },
    setHeader: () => {},
    end: (b) => resolve({ status, body: (() => { try { return JSON.parse(b) } catch { return b } })() }),
  }
  target.handler(req, res).catch((e) => resolve({ status: 0, body: { error: String(e) } }))
})

console.log('=== /workitems（真实数据）===')
const r = await call('/zentao-panel/api/workitems?limit=200')
console.log(`  HTTP ${r.status}`)
if (r.body?.error) {
  console.log(`  ❌ 错误: ${r.body.error}`)
} else {
  console.log(`  ✅ 成功`)
  console.log(`  条目数: ${r.body.items?.length ?? '?'}`)
  console.log(`  摘要  : ${JSON.stringify(r.body.summary ?? {})}`)
  console.log(`  有风险配置: ${typeof r.body.config === 'object' ? '✅' : '❌'}`)
}

console.log('\n=== 其它依赖 store 的路由 ===')
for (const p of ['/risk-summary', '/risk-config', '/offline-tasks']) {
  const t = routes.find((x) => String(x.path).endsWith(p))
  if (!t) continue
  const rr = await new Promise((resolve) => {
    let status = 0
    const req = { url: `/zentao-panel/api${p}`, method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' }, socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' } }
    const res = { writeHead: (s) => { status = s }, setHeader: () => {}, end: (b) => resolve({ status, body: (() => { try { return JSON.parse(b) } catch { return b } })() }) }
    t.handler(req, res).catch((e) => resolve({ status: 0, body: { error: String(e) } }))
  })
  const bad = rr.body?.error ? '❌ ' + String(rr.body.error).slice(0, 50) : '✅'
  console.log(`  ${p.padEnd(18)} HTTP ${rr.status}  ${bad}`)
}

store.close()
console.log('\n只读：未修改业务数据（仅读取）。')
