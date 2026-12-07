// 只读验证：暖缓存能否跨进程复用（模拟 DSH 重启后的首屏）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ZentaoClient } from '../index.js'
import { WorkbenchStore } from '../lib/workbench-store.mjs'
import { loadSavedAccount } from './live-account.mjs'

const acc = loadSavedAccount()
const dir = mkdtempSync(join(tmpdir(), 'warm-'))
const db = join(dir, 'wb.db')

// ---- 第一个"进程"：冷启动扫一次，然后落盘 ----
const store1 = new WorkbenchStore(db).open()
const c1 = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
  getJson: (k) => store1.getJson(k),
  setJson: (k, v) => store1.setJson(k, v),
})
await c1.ensureSession()
let t = Date.now()
const first = await c1.mine()
console.log(`进程1 冷启动: ${Date.now() - t} ms  bugs=${first.bugs.length} stories=${first.stories.length} tasks=${first.tasks.length}`)
console.log('落盘检查:', store1.getJson('mineCache') ? '已写入' : '未写入')
store1.close()

// ---- 第二个"进程"：新 client + 新 store 实例，应命中暖缓存 ----
const store2 = new WorkbenchStore(db).open()
const c2 = new ZentaoClient({}, {
  read: () => ({ mode: 'password', baseUrl: acc.baseUrl, account: acc.account, password: acc.password }),
  getJson: (k) => store2.getJson(k),
  setJson: (k, v) => store2.setJson(k, v),
})
t = Date.now()
const warm = await c2.mine()
const elapsed = Date.now() - t
console.log(`\n进程2 首屏: ${elapsed} ms  cached=${warm.cached} stale=${warm.stale ?? false}`)
console.log(`  bugs=${warm.bugs.length} stories=${warm.stories.length} tasks=${warm.tasks.length}`)
console.log(elapsed < 200 ? '  ✅ 秒出（无需等全量扫描）' : '  ⚠️ 仍然慢')

// 后台刷新不该阻塞上面的返回
if (c2.mineRefreshing) {
  t = Date.now()
  await c2.mineRefreshing
  console.log(`后台刷新完成: ${Date.now() - t} ms`)
}
store2.close()
rmSync(dir, { recursive: true, force: true })
