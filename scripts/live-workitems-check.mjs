// 只读验证：整条路由链上，总览现在同时有需求/缺陷/任务，且耗时下降。
import { buildRoutes, ZentaoClient } from '../index.js'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const client = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
})
const fakeStore = {
  getRiskConfig: () => ({ dueSoonDays: 2, stalledDays: 3, dailyHours: 8, progressLagRatio: 0.2, weights: {}, thresholds: { high: 60, medium: 30 } }),
  listTasks: () => [],
}
const routes = buildRoutes(client, { connection: { requestRejection: () => undefined } }, fakeStore)

const call = async (path) => {
  const route = routes.find((item) => item.path === path.split('?')[0])
  const req = { url: path, method: 'GET', headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' } }
  let body = ''
  await route.handler(req, { writeHead() {}, end(c) { body = String(c ?? '') } })
  try { return JSON.parse(body) } catch { return { _raw: body.slice(0, 200) } }
}

let t0 = Date.now()
const w = await call('/zentao-panel/api/workitems')
console.log(`/workitems 冷启动: ${Date.now() - t0} ms`)
console.log('warnings:', JSON.stringify(w.warnings ?? []))
console.log('总条数:', (w.items ?? []).length)

const byKind = {}
for (const it of w.items ?? []) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1
console.log('按类型分组:', JSON.stringify(byKind))
console.log('summary:', JSON.stringify(w.summary))

console.log('\n各类样例:')
for (const k of ['story', 'bug', 'task', 'offline']) {
  const list = (w.items ?? []).filter((x) => x.kind === k).slice(0, 3)
  console.log(`  ${k}: ${list.map((x) => `#${x.id} ${String(x.title).slice(0, 26)}`).join(' | ') || '(无)'}`)
}

t0 = Date.now()
await call('/zentao-panel/api/workitems')
console.log(`\n/workitems 缓存命中: ${Date.now() - t0} ms`)
