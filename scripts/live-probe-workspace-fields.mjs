/**
 * 核实：工作区记录里 `id` 与 `workspaceId` 是不是两个不同字段。
 *
 * 这是「无法新建会话」的根因候选：
 *   我的代码传 entry.id，而 DSH 的 startSession/connectWorkspace 按 item.workspaceId 匹配。
 *
 * 查 Host 侧 /workspaces 路由返回什么结构（只读，不启动 UI）。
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
const target = routes.find((r) => String(r.path).endsWith('/workspaces'))
if (!target) { console.log('未找到 /workspaces 路由'); process.exit(1) }

const call = (url) => new Promise((resolve) => {
  const req = { url, method: 'GET', headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' }, socket: { remoteAddress: '127.0.0.1', localAddress: '127.0.0.1' } }
  let status = 0
  const res = { writeHead: (s) => { status = s }, setHeader: () => {}, end: (b) => resolve({ status, body: (() => { try { return JSON.parse(b) } catch { return b } })() }) }
  target.handler(req, res).catch((e) => resolve({ status: 0, body: { error: String(e) } }))
})

const r = await call('/zentao-panel/api/workspaces')
console.log(`=== /workspaces HTTP ${r.status} ===`)
const list = r.body?.workspaces ?? []
console.log(`  工作区数: ${list.length}`)
console.log('\n  每个工作区的字段:')
for (const w of list.slice(0, 8)) {
  console.log(`    id=${JSON.stringify(w.id)}  workspaceId=${JSON.stringify(w.workspaceId)}  title=${JSON.stringify(w.title ?? w.name ?? '')}`)
}

console.log('\n=== 判定 ===')
const sample = list[0]
if (!sample) {
  console.log('  (无工作区)')
} else {
  const hasBoth = 'id' in sample && 'workspaceId' in sample
  const same = String(sample.id) === String(sample.workspaceId)
  console.log(`  同时含 id 与 workspaceId : ${hasBoth ? '是' : '否（只有 id）'}`)
  if (hasBoth) {
    console.log(`  两者是否相同             : ${same ? '相同（传 id 也行）' : '❌ 不同（传 id 会匹配失败）'}`)
  } else {
    console.log('  → DSH 的 startSession 按 item.workspaceId 匹配，若列表只有 id，')
    console.log('    说明这两个概念在服务层不同，需要取 workspaceId。')
  }
}

store.close()
