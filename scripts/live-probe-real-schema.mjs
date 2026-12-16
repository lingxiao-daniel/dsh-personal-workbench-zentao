/**
 * 端到端：真实库在 schema 升级后能否正常打开与查询。
 *
 * ⚠️ 只读打开：不触发迁移、不写任何东西。
 * 直接构造 store 并调 open() 会执行 migrate（对真实数据写 user_version），
 * 所以这里用 DatabaseSync 只读模式自己看结构，不经过 open()。
 */
import { createRequire } from 'node:module'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const { DatabaseSync } = require('node:sqlite')
const dbPath = join(process.env.DSH_WORKBENCH_DATA_DIR, 'workbench.db')

const db = new DatabaseSync(dbPath, { readOnly: true })
const v = db.prepare('PRAGMA user_version').get()
console.log(`  真实库 user_version: ${v.user_version}`)

const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_tasks_updated'").get()
console.log(`  真实库 updated_at 索引: ${idx ? '存在' : '不存在（旧库，下次 open() 时迁移补上）'}`)

const hist = db.prepare('SELECT COUNT(*) AS n FROM task_history').get().n
const tasks = db.prepare('SELECT COUNT(*) AS n FROM tasks').get().n
console.log(`  线下任务 ${tasks} 条，历史 ${hist} 条`)
db.close()
console.log('  只读：未修改任何数据')
