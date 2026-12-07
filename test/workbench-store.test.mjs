/**
 * WorkbenchStore 单元测试（node:test + 临时目录 SQLite）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  WorkbenchStore,
  SCHEMA_VERSION,
  DEFAULT_RISK_CONFIG,
  normalizeRiskConfig,
  normalizeTaskInput,
  newTaskId,
  localDay,
} from '../lib/workbench-store.mjs'

/** 建一个指向临时目录的 store 并打开。 */
function makeStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'wb-test-'))
  const path = join(dir, 'workbench.db')
  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return store
}

/** 基础任务样例。 */
const BASE = {
  title: '回归用例补充',
  description: '补充异常分支',
  status: 'doing',
  progress: 60,
  priority: 'P2',
  owner: '张三',
  due: '2026-11-27',
  estimateHours: 8,
  consumedHours: 4,
  links: [{ source: 'zentao', kind: 'story', id: 4821, title: '订单导出' }],
  tags: ['回归'],
}

test(`首次打开自动建表 user_version=${SCHEMA_VERSION}，重复打开不重建`, (t) => {
  const store = makeStore(t)
  const row = store.db.prepare('PRAGMA user_version').get()
  assert.equal(Number(row.user_version), SCHEMA_VERSION)
  // 表存在性
  for (const table of ['tasks', 'task_links', 'task_history', 'settings', 'story_participation', 'session_links']) {
    const found = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = ?").get(table)
    assert.ok(found, `表 ${table} 应存在`)
  }
  // v2 新增的归属列
  const columns = store.db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name)
  assert.ok(columns.includes('account'), 'tasks 应有 account 列')
  // v4 新增的实际开始列
  assert.ok(columns.includes('started_at'), 'tasks 应有 started_at 列')
})

test('createTask 返回完整任务，owner 缺省用 defaultOwner', (t) => {
  const store = makeStore(t)
  const task = store.createTask({ title: '只填标题' }, { defaultOwner: '李四' })
  assert.match(task.id, /^off_[a-z0-9]+_[a-z0-9]{4}$/)
  assert.equal(task.owner, '李四')
  assert.equal(task.status, 'todo')
  assert.equal(task.progress, 0)
  assert.equal(task.links.length, 0)
  assert.equal(task.history.length, 1)
})

test('createTask 本地 id 不同', () => {
  const ids = new Set(Array.from({ length: 50 }, () => newTaskId()))
  assert.equal(ids.size, 50)
})

test('createTask status=done 时 progress 强制 100', (t) => {
  const store = makeStore(t)
  const task = store.createTask({ title: 'x', status: 'done', progress: 30 })
  assert.equal(task.progress, 100)
})

test('createTask 校验：空标题 / 非法状态 / 非法截止日期 抛 400', (t) => {
  const store = makeStore(t)
  assert.throws(() => store.createTask({ title: '   ' }), (e) => e.status === 400)
  assert.throws(() => store.createTask({ title: 'x', status: 'wat' }), (e) => e.status === 400)
  assert.throws(() => store.createTask({ title: 'x', due: '2026/11/27' }), (e) => e.status === 400)
  assert.throws(() => store.createTask({ title: 'x', progress: 101 }), (e) => e.status === 400)
})

test('updateTask 支持部分字段，状态/进度变更进 history', (t) => {
  const store = makeStore(t)
  const task = store.createTask(BASE)
  const before = store.getTask(task.id)
  assert.equal(before.history.length, 1)

  const updated = store.updateTask(task.id, { status: 'blocked', priority: 'P1', due: '2026-11-25' })
  assert.equal(updated.status, 'blocked')
  assert.equal(updated.priority, 'P1')
  assert.equal(updated.due, '2026-11-25')
  assert.equal(updated.history.length, 4) // create + status + priority + due

  // 未改动的字段保留
  assert.equal(updated.title, BASE.title)
  assert.equal(updated.progress, 60)
  assert.ok(updated.history[0].note === '截止日期')
})

test('updateTask 不存在抛 404', (t) => {
  const store = makeStore(t)
  assert.throws(() => store.updateTask('off_nope', { title: 'x' }), (e) => e.status === 404)
})

test('updateTask status=done 强制 progress=100', (t) => {
  const store = makeStore(t)
  const task = store.createTask(BASE)
  const updated = store.updateTask(task.id, { status: 'done', progress: 50 })
  assert.equal(updated.progress, 100)
})

test('links 全量替换：清空 / 换绑', (t) => {
  const store = makeStore(t)
  const task = store.createTask(BASE)
  assert.equal(store.getTask(task.id).links.length, 1)

  const cleared = store.updateTask(task.id, { links: [] })
  assert.equal(cleared.links.length, 0)

  const swapped = store.updateTask(task.id, {
    links: [
      { source: 'zentao', kind: 'bug', id: 99, title: '缺陷' },
      { source: 'zentao', kind: 'task', id: 7, title: '任务' },
    ],
  })
  assert.deepEqual(
    swapped.links.map((l) => `${l.kind}:${l.id}`),
    ['bug:99', 'task:7'],
  )
})

test('deleteTask 级联删除 links 与 history', (t) => {
  const store = makeStore(t)
  const task = store.createTask(BASE)
  assert.equal(store.deleteTask(task.id).ok, true)
  assert.equal(store.getTask(task.id), null)
  assert.equal(store.db.prepare('SELECT COUNT(*) c FROM task_links').get().c, 0)
  assert.equal(store.db.prepare('SELECT COUNT(*) c FROM task_history').get().c, 0)
  assert.throws(() => store.deleteTask(task.id), (e) => e.status === 404)
})

test('listTasks 按 updated_at 倒序并支持关键字过滤', (t) => {
  const store = makeStore(t)
  const a = store.createTask({ title: '订单导出回归', owner: '张三' })
  const b = store.createTask({ title: '环境巡检', owner: '李四' })
  const list = store.listTasks()
  assert.equal(list.length, 2)
  assert.deepEqual(list.map((x) => x.id), [b.id, a.id]) // 后创建的在前

  const hit = store.listTasks({ keyword: '订单' })
  assert.equal(hit.length, 1)
  assert.equal(hit[0].id, a.id)
  const byOwner = store.listTasks({ keyword: '李四' })
  assert.equal(byOwner.length, 1)
})

test('risk config：默认值 / 保存 / 改阈值 / 恢复默认', (t) => {
  const store = makeStore(t)
  assert.deepEqual(store.getRiskConfig(), DEFAULT_RISK_CONFIG)
  store.setRiskConfig({ ...DEFAULT_RISK_CONFIG, dueSoonDays: 5, weights: { ...DEFAULT_RISK_CONFIG.weights, overdue: 90 } })
  const config = store.getRiskConfig()
  assert.equal(config.dueSoonDays, 5)
  assert.equal(config.weights.overdue, 90)
  store.resetRiskConfig()
  assert.deepEqual(store.getRiskConfig(), DEFAULT_RISK_CONFIG)
})

test('risk config 非法值拒绝：high <= medium / 越界', () => {
  assert.throws(() => normalizeRiskConfig({ thresholds: { high: 50, medium: 60 } }), (e) => e.status === 400)
  assert.throws(() => normalizeRiskConfig({ dueSoonDays: 99 }), (e) => e.status === 400)
  assert.throws(() => normalizeRiskConfig({ dailyHours: 0 }), (e) => e.status === 400)
  // 非数字回退默认，不报错
  assert.equal(normalizeRiskConfig({ dueSoonDays: 'abc' }).dueSoonDays, DEFAULT_RISK_CONFIG.dueSoonDays)
})

test('并发 20 次写不丢', async (t) => {
  const store = makeStore(t)
  await Promise.all(
    Array.from({ length: 20 }, (_, index) =>
      Promise.resolve().then(() => store.createTask({ title: `任务${index}`, progress: index })),
    ),
  )
  assert.equal(store.listTasks().length, 20)
})

test('json 损坏时 settings 回退默认', (t) => {
  const store = makeStore(t)
  store.db.prepare("INSERT INTO settings (key, value) VALUES ('risk', ?)").run('{bad json')
  assert.deepEqual(store.getRiskConfig(), DEFAULT_RISK_CONFIG)
})

test('整个文件损坏：隔离坏库并重建空库', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-corrupt-'))
  const path = join(dir, 'workbench.db')
  writeFileSync(path, 'this is not a sqlite database at all, definitely not',
  )
  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  // 重建后能正常 CRUD
  const task = store.createTask({ title: '重建后任务' })
  assert.equal(store.getTask(task.id).title, '重建后任务')
  // 坏文件被改名保留
  const files = readdirSync(dir)
  assert.ok(files.some((file) => file.startsWith('workbench.db.corrupt-')))
})

test('normalizeTaskInput 空格标签清洗并过滤空值', () => {
  const task = normalizeTaskInput({ title: 'x', tags: [' 回归 ', '', ' 订单 '] })
  assert.deepEqual(task.tags, ['回归', '订单'])
})

/**
 * 「切换到别人的账号后，线下任务还是同一批」的回归。
 *
 * 根因：tasks 表没有归属列，`listTasks()` 也没有任何按人过滤 —— 换账号后
 * 看到的还是同一个人的任务。v2 起用 account 列隔离。
 */
test('listTasks：按账号隔离，换账号看不到别人的任务', (t) => {
  const store = makeStore(t)
  const mine = store.createTask({ title: '我的任务' }, { account: 'zhangsan' })
  store.createTask({ title: '别人的任务' }, { account: 'lisi' })

  const asWang = store.listTasks({ account: 'zhangsan' })
  assert.deepEqual(
    asWang.map((task) => task.title),
    ['我的任务'],
    '只应看到自己账号的任务',
  )
  const asHou = store.listTasks({ account: 'lisi' })
  assert.deepEqual(asHou.map((task) => task.title), ['别人的任务'])

  // 不带 account（内部工具调用兜底）不设限，避免后台任务取不到数据。
  assert.equal(store.listTasks().length, 2)
  assert.equal(mine.account, 'zhangsan', 'account 要写进库里并回读出来')
})

test('listTasks：未归属（account 为空）的历史任务对所有账号可见', (t) => {
  const store = makeStore(t)
  store.createTask({ title: '老库遗留任务' }) // 不带 account → 未归属
  store.createTask({ title: 'lisi 的任务' }, { account: 'lisi' })

  for (const account of ['zhangsan', 'lisi']) {
    const titles = store.listTasks({ account }).map((task) => task.title)
    assert.ok(
      titles.includes('老库遗留任务'),
      `${account} 也应看到未归属任务（否则升级后像丢数据）`,
    )
  }
  // 但归属明确的他人任务仍然不可见
  assert.ok(!store.listTasks({ account: 'zhangsan' }).some((task) => task.title === 'lisi 的任务'))
})

test('get / update / delete：不能读写他人已归属的任务', (t) => {
  const store = makeStore(t)
  const other = store.createTask({ title: '别人的任务' }, { account: 'lisi' })

  assert.equal(store.getTask(other.id, { account: 'zhangsan' }), null, '不该读到别人的任务')
  assert.equal(store.getTask(other.id, { account: 'lisi' })?.id, other.id, '本人应读得到')

  assert.throws(
    () => store.updateTask(other.id, { title: '篡改' }, { account: 'zhangsan' }),
    (e) => e.status === 404,
    '改别人的任务 → 404（不是 403，避免泄露存在性）',
  )
  assert.throws(
    () => store.deleteTask(other.id, { account: 'zhangsan' }),
    (e) => e.status === 404,
    '删别人的任务 → 404',
  )
  // 别人的任务没被改动
  assert.equal(store.getTask(other.id, { account: 'lisi' }).title, '别人的任务')

  // 本人可以改
  const updated = store.updateTask(other.id, { title: '我自己改' }, { account: 'lisi' })
  assert.equal(updated.title, '我自己改')
})

test('未归属任务被某账号改动后归属给该账号', (t) => {
  const store = makeStore(t)
  const legacy = store.createTask({ title: '老任务' })
  assert.equal(legacy.account, '')

  const updated = store.updateTask(legacy.id, { status: 'doing' }, { account: 'zhangsan' })
  assert.equal(updated.account, 'zhangsan', '改过就算自己的，之后别人不再看到')

  assert.ok(!store.listTasks({ account: 'lisi' }).some((task) => task.id === legacy.id))
  assert.ok(store.listTasks({ account: 'zhangsan' }).some((task) => task.id === legacy.id))
})

test('reconcileOwners：按姓名唯一命中才归户，同名多人保持未归属', (t) => {
  const store = makeStore(t)
  const unique = store.createTask({ title: '唯一命中', owner: '张三' })
  const ambiguous = store.createTask({ title: '同名多人', owner: '张伟' })
  const unknown = store.createTask({ title: '查无此人', owner: '查无此人' })

  const users = [
    { account: 'zhangsan', realname: '张三' },
    { account: 'zhangwei1', realname: '张伟' },
    { account: 'zhangwei2', realname: '张伟' },
  ]
  const claimed = store.reconcileOwners(users)
  assert.equal(claimed, 1, '只有唯一命中的那条被归户')

  assert.equal(store.getTask(unique.id).account, 'zhangsan')
  assert.equal(store.getTask(ambiguous.id).account, '', '同名多账号不猜，保持未归属')
  assert.equal(store.getTask(unknown.id).account, '', '查无此人也保持未归属')

  // 幂等：再跑一次不再重复归户
  assert.equal(store.reconcileOwners(users), 0)
})

test('v1 老库升级到 v2：补 account 列且老数据不丢', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-migrate-'))
  const path = join(dir, 'workbench.db')

  // 造一个 v1 结构的库（没有 account 列）。
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo', progress INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'P2', owner TEXT NOT NULL DEFAULT '',
      due TEXT NOT NULL DEFAULT '', estimate_hours REAL, consumed_hours REAL,
      tags TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, last_activity_at TEXT NOT NULL
    );
    CREATE TABLE task_links (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      source TEXT NOT NULL DEFAULT 'zentao' CHECK (source IN ('zentao')),
      kind TEXT NOT NULL CHECK (kind IN ('story','bug','task')),
      ref_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (task_id, kind, ref_id)
    );
    CREATE TABLE task_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      at TEXT NOT NULL, action TEXT NOT NULL, from_value TEXT, to_value TEXT,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO tasks (id,title,status,progress,priority,owner,due,tags,created_at,updated_at,last_activity_at)
      VALUES ('off_legacy_0001','历史任务','todo',0,'P2','张三','2026-12-01','[]','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z');
    PRAGMA user_version = 1;
  `)
  legacy.close()

  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(Number(store.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
  const migrated = store.getTask('off_legacy_0001')
  assert.ok(migrated, '老数据必须还在')
  assert.equal(migrated.title, '历史任务')
  assert.equal(migrated.account, '', '升级后先留未归属，等人员表到位再归户')
  // v2 -> v3 新增的参与台账表必须建出来（老库升级后也要有）。
  const table = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name = 'story_participation'").get()
  assert.ok(table, 'v1 老库升级到 v3 后应有 story_participation 表')

  // 归户后按账号可见
  store.reconcileOwners([{ account: 'zhangsan', realname: '张三' }])
  assert.equal(store.getTask('off_legacy_0001').account, 'zhangsan')
  assert.ok(store.listTasks({ account: 'zhangsan' }).some((task) => task.id === 'off_legacy_0001'))
})

// ---------- v4：started_at（实际开始） ----------

test('v4：以 doing 创建时自动补实际开始（本地日）', (t) => {
  const store = makeStore(t)
  const now = '2026-11-24T02:30:00.000Z'
  const task = store.createTask({ ...BASE, status: 'doing' }, { now })
  assert.equal(task.startedAt, localDay(now), 'doing 创建应自动补当天')
})

test('v4：以 todo 创建时不补实际开始', (t) => {
  const store = makeStore(t)
  const task = store.createTask({ ...BASE, status: 'todo' }, { now: '2026-11-24T02:30:00.000Z' })
  assert.equal(task.startedAt, '', 'todo 尚未开工，应为空')
})

test('v4：首次转入 doing 时自动补实际开始', (t) => {
  const store = makeStore(t)
  const created = store.createTask({ ...BASE, status: 'todo' }, { now: '2026-11-20T02:00:00.000Z' })
  assert.equal(created.startedAt, '')
  const updated = store.updateTask(created.id, { status: 'doing' }, { now: '2026-11-24T02:30:00.000Z' })
  assert.equal(updated.startedAt, localDay('2026-11-24T02:30:00.000Z'))
})

test('v4：已开工后再改状态不覆盖实际开始', (t) => {
  const store = makeStore(t)
  const created = store.createTask({ ...BASE, status: 'doing' }, { now: '2026-11-20T02:00:00.000Z' })
  const first = created.startedAt
  const updated = store.updateTask(created.id, { status: 'doing', progress: 50 }, { now: '2026-11-24T02:30:00.000Z' })
  assert.equal(updated.startedAt, first, '开工日一旦记下就不该被后续更新改动')
})

test('v4：显式传入 startedAt 优先于自动推导', (t) => {
  const store = makeStore(t)
  const created = store.createTask({ ...BASE, status: 'todo' }, { now: '2026-11-20T02:00:00.000Z' })
  const updated = store.updateTask(created.id, { status: 'doing', startedAt: '2026-11-15' }, { now: '2026-11-24T02:30:00.000Z' })
  assert.equal(updated.startedAt, '2026-11-15', '人工补记应生效')
})

test('v4：startedAt 格式校验与清空', (t) => {
  const store = makeStore(t)
  const created = store.createTask({ ...BASE, status: 'doing' }, { now: '2026-11-24T02:30:00.000Z' })
  assert.throws(() => store.updateTask(created.id, { startedAt: '2026/11/24' }), (e) => e.status === 400)
  const cleared = store.updateTask(created.id, { startedAt: '' })
  assert.equal(cleared.startedAt, '', '应允许清空回未知')
})

test('v4：实际开始的变更写入历史', (t) => {
  const store = makeStore(t)
  const created = store.createTask({ ...BASE, status: 'todo' }, { now: '2026-11-20T02:00:00.000Z' })
  store.updateTask(created.id, { startedAt: '2026-11-15' }, { now: '2026-11-24T02:30:00.000Z' })
  const task = store.getTask(created.id)
  const row = task.history.find((h) => h.note === '实际开始')
  assert.ok(row, '实际开始的变更应进历史')
  assert.equal(row.toValue, '2026-11-15')
})

test('v3 -> v4 迁移：按最早的 →doing 历史回填 started_at', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-v3-'))
  const path = join(dir, 'workbench.db')
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo', progress INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'P2', owner TEXT NOT NULL DEFAULT '',
      account TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '',
      estimate_hours REAL, consumed_hours REAL, tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_activity_at TEXT NOT NULL
    );
    CREATE TABLE task_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
      at TEXT NOT NULL, action TEXT NOT NULL, from_value TEXT, to_value TEXT,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- v3 库本就该有的其余表（user_version=3 会跳过 v1/v3 的建表块，
    -- 夹具必须自带，否则 getTask 读 links 会报表不存在）。
    CREATE TABLE task_links (
      task_id TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'zentao',
      kind TEXT NOT NULL, ref_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (task_id, kind, ref_id)
    );
    CREATE TABLE story_participation (
      account TEXT NOT NULL, story_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT 'field',
      dimensions TEXT NOT NULL DEFAULT '', last_status TEXT NOT NULL DEFAULT '',
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (account, story_id)
    );
    INSERT INTO tasks (id,title,status,created_at,updated_at,last_activity_at)
      VALUES ('off_with_hist','有开工历史','doing','2026-11-01T00:00:00.000Z','2026-11-10T00:00:00.000Z','2026-11-10T00:00:00.000Z');
    INSERT INTO tasks (id,title,status,created_at,updated_at,last_activity_at)
      VALUES ('off_no_hist','无开工历史','todo','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z');
    -- 两次 →doing，应取最早的 2026-11-05
    INSERT INTO task_history (task_id,at,action,from_value,to_value,note)
      VALUES ('off_with_hist','2026-11-08T10:00:00.000Z','status','blocked','doing','状态');
    INSERT INTO task_history (task_id,at,action,from_value,to_value,note)
      VALUES ('off_with_hist','2026-11-05T09:00:00.000Z','status','todo','doing','状态');
    PRAGMA user_version = 3;
  `)
  legacy.close()

  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(Number(store.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
  assert.equal(store.getTask('off_with_hist').startedAt, '2026-11-05', '应回填最早的 →doing 日期')
  assert.equal(store.getTask('off_no_hist').startedAt, '', '推不出来就留空，不用 createdAt 冒充')
})

// ---------- v5：会话关联（「AI 会话状态联动」P1-3） ----------

test('v5：会话关联可写可读，key 与 WorkItem.key 同构', (t) => {
  const store = makeStore(t)
  assert.equal(store.linkSession('zhangsan', { kind: 'bug', id: 301, sessionId: 's-bug', workspaceId: 'ws1' }), true)
  assert.equal(store.linkSession('zhangsan', { kind: 'offline', id: 'off_abc', sessionId: 's-off' }), true)
  assert.equal(store.linkSession('zhangsan', { kind: 'story', id: 12, sessionId: 's-story' }), true)
  assert.equal(store.linkSession('zhangsan', { kind: 'task', id: 9, sessionId: 's-task' }), true)

  const links = store.listSessionLinks('zhangsan')
  assert.equal(links.length, 4)
  const byKey = Object.fromEntries(links.map((l) => [l.key, l.sessionId]))
  // 禅道条目是 zentao:<kind>:<id>，线下是 offline:<id>——与 lib/workitems.mjs 的 key 一致。
  assert.equal(byKey['zentao:bug:301'], 's-bug')
  assert.equal(byKey['zentao:story:12'], 's-story')
  assert.equal(byKey['zentao:task:9'], 's-task')
  assert.equal(byKey['offline:off_abc'], 's-off')
})

test('v5：同一账号同一工作项重复关联是覆盖（一条工作项只追踪最新那个会话）', (t) => {
  const store = makeStore(t)
  store.linkSession('zhangsan', { kind: 'bug', id: 301, sessionId: 'old' })
  store.linkSession('zhangsan', { kind: 'bug', id: 301, sessionId: 'new' })
  const links = store.listSessionLinks('zhangsan')
  assert.equal(links.length, 1, '重复"转为会话"不该留两条')
  assert.equal(links[0].sessionId, 'new', '应指向最新会话')
})

test('v5：会话关联按账号隔离（换账号看不到别人的）', (t) => {
  const store = makeStore(t)
  store.linkSession('zhangsan', { kind: 'bug', id: 301, sessionId: 's-a' })
  store.linkSession('lisi', { kind: 'bug', id: 301, sessionId: 's-b' })
  assert.equal(store.listSessionLinks('zhangsan')[0].sessionId, 's-a')
  assert.equal(store.listSessionLinks('lisi')[0].sessionId, 's-b')
  assert.deepEqual(store.listSessionLinks('wangwu'), [])
})

test('v5：非法关联一律拒绝（缺账号 / 缺 sessionId / 未知 kind 都不落库）', (t) => {
  const store = makeStore(t)
  // 空账号不写：否则所有未登录用户会共用一份关联。
  assert.equal(store.linkSession('', { kind: 'bug', id: 1, sessionId: 's' }), false)
  assert.equal(store.linkSession('zhangsan', { kind: 'bug', id: 1, sessionId: '' }), false)
  assert.equal(store.linkSession('zhangsan', { kind: 'bug', id: '', sessionId: 's' }), false)
  // 未知 kind（如想塞 'requirement'）不写。
  assert.equal(store.linkSession('zhangsan', { kind: 'requirement', id: 1, sessionId: 's' }), false)
  assert.deepEqual(store.listSessionLinks('zhangsan'), [])
  // 空账号读也返回空，不泄露任何东西。
  assert.deepEqual(store.listSessionLinks(''), [])
})

test('v5：解除关联只删自己那条', (t) => {
  const store = makeStore(t)
  store.linkSession('zhangsan', { kind: 'bug', id: 301, sessionId: 's-a' })
  store.linkSession('zhangsan', { kind: 'bug', id: 302, sessionId: 's-b' })
  assert.equal(store.unlinkSession('zhangsan', 'bug', 301), true)
  const left = store.listSessionLinks('zhangsan')
  assert.equal(left.length, 1)
  assert.equal(left[0].id, '302')
  // 再删同一条返回 false（没有行被删）。
  assert.equal(store.unlinkSession('zhangsan', 'bug', 301), false)
})

test('v5：删除线下任务会连带清掉它的会话关联', (t) => {
  const store = makeStore(t)
  const task = store.createTask({ title: '会被删的任务' }, { account: 'zhangsan' })
  store.linkSession('zhangsan', { kind: 'offline', id: task.id, sessionId: 's-x' })
  assert.equal(store.listSessionLinks('zhangsan').length, 1)

  store.deleteTask(task.id, { account: 'zhangsan' })
  // 关联必须一起走：否则会留一条指向已不存在工作项的孤儿记录。
  assert.deepEqual(store.listSessionLinks('zhangsan'), [])
})

test('v5：v4 老库升级到 v5 后 session_links 表被建出来', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'wb-v4-'))
  const path = join(dir, 'workbench.db')
  const legacy = new DatabaseSync(path)
  legacy.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo', progress INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'P2', owner TEXT NOT NULL DEFAULT '',
      account TEXT NOT NULL DEFAULT '', due TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL DEFAULT '',
      estimate_hours REAL, consumed_hours REAL, tags TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_activity_at TEXT NOT NULL
    );
    CREATE TABLE task_links (
      task_id TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'zentao',
      kind TEXT NOT NULL, ref_id INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (task_id, kind, ref_id)
    );
    CREATE TABLE task_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL,
      at TEXT NOT NULL, action TEXT NOT NULL, from_value TEXT, to_value TEXT,
      note TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE story_participation (
      account TEXT NOT NULL, story_id INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT 'field',
      dimensions TEXT NOT NULL DEFAULT '', last_status TEXT NOT NULL DEFAULT '',
      first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY (account, story_id)
    );
    INSERT INTO tasks (id,title,status,created_at,updated_at,last_activity_at)
      VALUES ('off_v4','v4 老任务','todo','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z');
    PRAGMA user_version = 4;
  `)
  legacy.close()

  const store = new WorkbenchStore(path).open()
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })

  assert.equal(Number(store.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION)
  // 老数据必须原样还在。
  assert.equal(store.getTask('off_v4').title, 'v4 老任务')
  // 新表可用（不只是存在）。
  assert.equal(store.linkSession('zhangsan', { kind: 'bug', id: 5, sessionId: 's' }), true)
  assert.equal(store.listSessionLinks('zhangsan').length, 1)
})