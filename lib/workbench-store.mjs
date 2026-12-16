/**
 * 测试工作台 SQLite 存储层。
 *
 * 职责：线下任务的 CRUD、任务-禅道关联、变更历史、风险阈值配置。
 * 使用 Node 内置 `node:sqlite`（DatabaseSync），零第三方依赖。
 *
 * 关键设计：
 * - WAL 模式 + busy_timeout，单进程同步调用天然串行。
 * - `PRAGMA user_version` 做版本迁移，升级前 `VACUUM INTO` 自动备份。
 * - 创建/更新/删除都在事务里完成（tasks + links + history），失败整体回滚。
 * - 打开失败时把坏库改名为 workbench.corrupt-<时间>.db 并新建空库（不静默丢数据）。
 */

import { mkdirSync, renameSync } from 'node:fs'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { DEFAULT_RISK_CONFIG, normalizeRiskConfig, localDay } from './risk.mjs'

/**
 * 当前库版本。
 * - v1：初始建表。
 * - v2：tasks 增加 `account` 列（任务归属的禅道账号），用于按登录账号隔离线下任务。
 *       v1 的老库升级时按 owner 姓名反查禅道账号尽力归户，查不到的统一留空（未归属）。
 * - v4：tasks 增加 `started_at` 列（**实际开始**日期，YYYY-MM-DD），用于周期与节奏类统计。
 *
 *       为什么单独存一列而不是复用 created_at：created_at 是"进入待办的时刻"，
 *       把"在待办里躺了几天"和"实际干了几天"混成一个数，周期统计必然偏大，
 *       且无法回答"这件事拖了多久才动手"。两者语义不同，必须分开。
 *
 *       为什么不是"首次转入 doing 的时刻"：现有流程允许 todo 直接跳 done
 *       （实测存在此类任务，形如 `off_<时间戳>_<随机>`），这类任务永远没有 doing 历史。
 *       所以列存**日期**且允许人工填写：自动写入只作为默认值兜底，
 *       用户可在表单里纠正（如补记"其实上周就开工了"）。
 *
 *       回填策略：升级时按 `task_history` 里最早的 `→doing` 推导（存量数据里
 *       没有 doing 历史的保持 NULL，不猜测）。NULL 表示"未知"，所有派生统计
 *       必须容忍 NULL，绝不把未知当 0 混进均值。
 * - v3：新增 `story_participation` 参与台账，用于「需求全生命周期跟踪」。
 *
 *       为什么必须要这张表：禅道把"我参与过"的信息**只存在动作历史里**，而当前
 *       字段会被后续操作覆盖。实测：一批被转派的需求，在转派后对方编辑、再由第三人关闭，
 *       这批需求里**无一例外在所有当前字段中都找不到原指派人**（assignedTo/lastEditedBy/closedBy
 *       全被覆盖）。所以「转派出去的需求」用任何字段筛选都必然跟丢。
 *
 *       禅道又没有批量动作查询接口（`/my/dynamic` 每次固定 50 条、pageID 被忽略、
 *       date 过滤一传就空、只有 next/prev 两个孤立窗口），无法每次重新推导。
 *       于是把"首次确认我参与"的需求 id **持久化**下来，之后只看这张表 + 当前字段，
 *       不再依赖禅道历史。台账**只增不删**：需求关闭后仍要能跟踪到生命周期终点。
 * - v5：新增 `session_links` 会话关联表，用于「AI 会话状态联动」（见 docs/OPTIMIZATION-PLAN.md 的 P1-3）。
 *
 *       为什么必须有这张表：面板的「转为会话」只**单向**调 `uiWorkspace.startSession`，
 *       创建完就断了——既不知道新会话的 id，也没法回读它跑到哪一步。
 *       要回答"这条 Bug 的 AI 处理到哪了"，就必须先把「工作台条目 ↔ DSH 会话」的
 *       对应关系**存下来**。创建时拿不到 id 的表单流程（见 client 侧说明），
 *       因此这里存的是"用户确认过的关联"，由前端在拿到 id 后回写。
 *
 *       为什么不放 localStorage：会话关联是**数据**不是偏好。它要和凭据/线下任务
 *       同处一个数据目录，才能跨浏览器、跨设备一致；放 localStorage 换个浏览器就丢，
 *       而"这条 Bug 我交代给 AI 了"恰恰是换设备后最需要还在的信息。
 *
 *       为什么 per-(account, kind, ref_id) 唯一：一条工作项同时只关心**一个**会话
 *       （最新那个）。重复"转为会话"是覆盖而不是追加——历史上那些会话已经不该再被追踪。
 *       反向查询（由 sessionId 找条目）另加索引，供"从会话回来核对"用。
 *
 *   v6  `tasks.updated_at` 索引 + `task_history` 历史裁剪（pruneHistory）。
 *       两件都是"量涨才痛"的事，趁数据少做：
 *       - `listTasks` 按 `ORDER BY updated_at DESC` 走，而该列一直没有索引。
 *       - `task_history` 只增不减，而界面只读每任务最近 50 条；
 *         按任务保留 `HISTORY_KEEP_PER_TASK` 条，避免无界增长拖慢备份与迁移。
 *
 * ⚠️ 新增迁移时**必须**同步上面这段版本说明，并让 `SCHEMA_VERSION` 跟着 +1。
 *    测试断言引用的是导出的 `SCHEMA_VERSION`（而不是字面量），
 *    所以这里改对就够了，不必再去测试里手改数字（手改正是以前漏掉的地方）。
 */
export const SCHEMA_VERSION = 6

/**
 * 默认风险配置：**单一来源**，直接复用 lib/risk.mjs 的那一份。
 *
 * ⚠️ 这里曾经是**第二份手抄副本**，注释还写着"与 lib/risk.mjs 保持一致，
 * 避免双源漂移"——结果还是漂移了：给 risk.mjs 加了 paceMinDays 等新字段后
 * 忘了同步这里，导致：
 *   1. /risk-config 返回的 config 缺这些键 → 前端渲染成空白输入框；
 *   2. 用户在面板填了值保存，经这里的 normalizeRiskConfig 又被**静默丢弃**。
 * 现在改为直接转出 risk.mjs 的定义，物理上不可能再漂移。
 */
export { DEFAULT_RISK_CONFIG } from './risk.mjs'

/**
 * 默认写保护策略：**Agent 工具不得改动禅道上的需求/缺陷**。
 *
 * 禅道是团队共享的真实数据，误改没有撤销入口（需求/缺陷的标题、状态、
 * 指派一旦写错，影响的是别人手上的工作）。所以默认为"拒绝"，只有用户在
 * 设置里显式打开才会放行。任务（task）不受此限制：它是本地工作台自己的概念，
 * 且禅道侧的任务流转本来就是执行者自己维护的。
 */
export const DEFAULT_WRITE_POLICY = {
  version: 1,
  allowAgentWriteBug: false,
  allowAgentWriteStory: false,
}

/** 写保护策略校验与规范化（未知字段丢弃，非布尔值按"拒绝"处理）。 */
export function normalizeWritePolicy(input = {}) {
  const source = input && typeof input === 'object' ? input : {}
  return {
    version: 1,
    // 只接受严格的 true：任何解析歧义都收敛到"禁止"，不能因为脏数据放开写权限。
    allowAgentWriteBug: source.allowAgentWriteBug === true,
    allowAgentWriteStory: source.allowAgentWriteStory === true,
  }
}

/** 线下任务状态枚举。 */
export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done']
/** 线下任务优先级枚举（P0 最高）。 */
export const TASK_PRIORITIES = ['P0', 'P1', 'P2', 'P3']
/** 允许关联的禅道对象类型。 */
export const LINK_KINDS = ['story', 'bug', 'task']
/**
 * 允许建立「会话关联」的条目类型。
 *
 * 比 `LINK_KINDS` 多一个 `offline`：线下任务同样可以"转为会话"
 * （本地任务描述交给 AI 去做），没有理由不能追踪它的会话状态。
 */
export const SESSION_LINK_KINDS = ['story', 'bug', 'task', 'offline']

/** 可被 update patch 修改的字段（白名单）。 */
export const PATCHABLE = new Set([
  'title', 'description', 'status', 'progress', 'priority', 'owner',
  'due', 'startedAt', 'estimateHours', 'consumedHours', 'tags', 'links',
])

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
/**
 * 每个任务保留的历史条数上限。
 *
 * 取 80 而不是恰好等于界面读的 50：留一点余量，避免"刚好第 51 条被裁掉"
 * 之后用户想看"上上次改了什么"时已经没了。80 条足够覆盖近期改动，
 * 又远小于无界增长的规模。
 */
const HISTORY_KEEP_PER_TASK = 80
/**
 * 把时刻转成本地自然日 `YYYY-MM-DD`。
 *
 * 实现已下沉到 `lib/risk.mjs` —— 那里是唯一的日期归一入口，
 * 全项目（风险引擎、store、前端）共用一套口径，避免同一份数据
 * 在不同路径上得到不同的日子。
 *
 * 这里保留同名再导出，是为了不打断既有调用方与测试。
 */
export { localDay }

/** 生成 `off_<base36 时间戳>_<4 位随机>` 的本地唯一 id。 */export function newTaskId(now = Date.now()) {
  let base = ''
  let value = Math.max(0, Math.floor(now))
  while (value > 0) {
    base = ID_ALPHABET[value % 36] + base
    value = Math.floor(value / 36)
  }
  let suffix = ''
  for (let index = 0; index < 4; index += 1) suffix += ID_ALPHABET[Math.floor(Math.random() * 36)]
  return `off_${base}_${suffix}`
}

/** 校验单个输入值并返回错误信息（返回 null 表示通过）。 */
function validateField(key, value) {
  if (key === 'title') {
    if (typeof value !== 'string' || value.trim() === '') return '标题不能为空'
    if (value.trim().length > 200) return '标题最长 200 字'
    return null
  }
  if (key === 'description') {
    if (typeof value !== 'string' || value.length > 5000) return '描述最长 5000 字'
    return null
  }
  if (key === 'status') {
    return TASK_STATUSES.includes(value) ? null : `状态必须是 ${TASK_STATUSES.join('/')}`
  }
  if (key === 'progress') {
    const number = Number(value)
    if (!Number.isInteger(number) || number < 0 || number > 100) return '进度必须是 0-100 的整数'
    return null
  }
  if (key === 'priority') {
    return TASK_PRIORITIES.includes(value) ? null : `优先级必须是 ${TASK_PRIORITIES.join('/')}`
  }
  if (key === 'owner') {
    if (typeof value !== 'string' || value.length > 40) return '处理人最长 40 字'
    return null
  }
  if (key === 'due' || key === 'startedAt') {
    if (value === '' || value === null || value === undefined) return null
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return `${key === 'due' ? '截止日期' : '实际开始'}格式必须是 YYYY-MM-DD`
    }
    return null
  }
  if (key === 'estimateHours' || key === 'consumedHours') {
    if (value === null || value === undefined || value === '') return null
    const number = Number(value)
    if (!Number.isFinite(number) || number < 0 || number > 999) return '工时必须是 0-999'
    return null
  }
  if (key === 'tags') {
    if (!Array.isArray(value)) return '标签必须是数组'
    if (value.length > 10) return '标签最多 10 个'
    if (value.some((tag) => typeof tag !== 'string' || tag.trim() === '' || tag.length > 20)) return '每个标签最长 20 字且不能为空'
    return null
  }
  if (key === 'links') {
    if (!Array.isArray(value)) return '关联必须是数组'
    if (value.length > 10) return '关联最多 10 条'
    for (const link of value) {
      if (!link || typeof link !== 'object') return '关联项必须是对象'
      if (link.source !== 'zentao') return '关联 source 只支持 zentao'
      if (!LINK_KINDS.includes(link.kind)) return `关联 kind 必须是 ${LINK_KINDS.join('/')}`
      const ref = Number(link.id ?? link.refId ?? link.ref_id)
      if (!Number.isInteger(ref) || ref <= 0) return '关联 id 必须是正整数'
    }
    return null
  }
  return null // 未知字段不校验（由调用方白名单控制）
}

/** 规范化输入：把对外字段映射成内部结构并做校验。 */
export function normalizeTaskInput(input = {}) {
  const task = {
    title: String(input.title ?? '').trim(),
    description: String(input.description ?? ''),
    status: String(input.status ?? 'todo'),
    progress: Number(input.progress ?? 0),
    priority: String(input.priority ?? 'P2'),
    owner: String(input.owner ?? '').trim(),
    due: String(input.due ?? '').trim(),
    startedAt: String(input.startedAt ?? input.started_at ?? '').trim(),
    estimateHours: input.estimateHours ?? input.estimate_hours ?? null,
    consumedHours: input.consumedHours ?? input.consumed_hours ?? null,
    tags: Array.isArray(input.tags) ? input.tags.map((tag) => String(tag).trim()).filter((tag) => tag !== '') : [],
    links: Array.isArray(input.links) ? input.links : [],
  }
  if (!Number.isFinite(task.progress)) task.progress = 0
  if (task.tags.length === 0) task.tags = []
  for (const key of Object.keys(task)) {
    const error = validateField(key, task[key])
    if (error !== null) {
      const failure = new Error(error)
      failure.status = 400
      throw failure
    }
  }
  return task
}

/**
 * SQLite 存储封装。
 */
export class WorkbenchStore {
  /**
   * @param {string} dbPath - sqlite 文件绝对路径。
   */
  constructor(dbPath) {
    this.dbPath = dbPath
    /** @type {import('node:sqlite').DatabaseSync | null} */
    this.db = null
  }

  /** 打开数据库并建库/迁移。 */
  open() {
    const { DatabaseSync } = loadSqlite()
    mkdirSync(dirname(this.dbPath), { recursive: true })
    let db
    try {
      db = this.tryOpen(DatabaseSync)
    } catch {
      // 损坏：隔离坏文件后重建空库，接口层会带 warning 提示。
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
      const corruptPath = `${this.dbPath}.corrupt-${timestamp}`
      try {
        renameSync(this.dbPath, corruptPath)
      } catch {
        // 文件可能不存在或无法移动，继续尝试重建。
      }
      db = this.tryOpen(DatabaseSync, true)
    }
    if (db === null) {
      throw new Error(`无法打开 SQLite 数据库（${this.dbPath}），且无法重建。请检查目录权限。`)
    }
    this.db = db
    /*
     * PRAGMA 与 migrate 都可能抛错（磁盘满、文件被占用、迁移语句失败…）。
     * 一旦抛出，`this.db` 已指向一个**打开着的**连接，而 open() 的调用方
     * 拿到的是异常、不会有人去 close 它 —— 每次失败都泄漏一个 SQLite 句柄。
     *
     * 所以这里要"失败即关闭并复位"：不能留下半开状态的 store，
     * 否则调用方可能误以为 this.db 可用（它是 truthy 的）而继续操作。
     */
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 3000;
      `)
      this.migrate()
    } catch (error) {
      try {
        db.close()
      } catch {
        // 关闭本身失败不覆盖原始错误 —— 真正要报的是最初那个。
      }
      this.db = null
      throw error
    }
    return this
  }

  /**
   * 尝试打开并探测：SQLite 对损坏文件通常打开成功、第一次查询才报
   * `file is not a database`，所以必须先跑一条探测语句。
   * @param {any} DatabaseSync - node:sqlite 类。
   * @param {boolean} [recreate] - 是否允许新建。
   * @returns {any | null} 打开的实例或 null。
   */
  tryOpen(DatabaseSync, recreate = false) {
    let db
    try {
      db = new DatabaseSync(this.dbPath)
      // 探测：建表语句会触发真正的文件访问。
      db.exec('CREATE TABLE IF NOT EXISTS __probe (id INTEGER)')
      db.exec('DROP TABLE IF EXISTS __probe')
      return db
    } catch {
      if (db !== undefined) {
        try {
          db.close()
        } catch {
          /* 忽略 */
        }
      }
      if (recreate) return null
      throw new Error('database open failed')
    }
  }

  /** 按 user_version 逐版本迁移；升级前自动备份。 */
  migrate() {
    const db = this.requireDb()
    const row = db.prepare('PRAGMA user_version').get()
    const current = Number(row?.user_version ?? 0)
    if (current === SCHEMA_VERSION) return
    if (current > SCHEMA_VERSION) {
      throw new Error(`数据库版本 ${current} 高于插件支持的 ${SCHEMA_VERSION}，请升级插件`)
    }
    if (current > 0) this.backup()
    // ⚠️ 整个迁移必须在一个事务里。
    //
    // 迁移是「一串 ALTER / CREATE / UPDATE 回填 + 最后写 user_version」。没有事务时，
    // 中途崩溃（断电、进程被杀）会留下**部分迁移 + 旧版本号**，下次启动会从头重放：
    // 虽然 ALTER 有列存在性检查勉强幂等，但 v3→v4 那段回填 UPDATE 的
    // `WHERE started_at = ''` 在重放时语义已经变了（第一次跑已把能填的填上）。
    // SQLite 的 DDL 也在事务保护范围内，所以整段包起来是安全且正确的。
    db.exec('BEGIN IMMEDIATE')
    try {
      this.runMigrations(db, current)
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      db.exec('COMMIT')
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // 已经回滚/连接已失效：不能让这次 rollback 失败盖掉真正的迁移错误。
      }
      throw error
    }
  }

  /**
   * 各版本的实际迁移语句（由 `migrate()` 在事务内调用）。
   * 不要单独调用它——脱离事务会让"部分迁移"的窗口重新出现。
   * @param {any} db - 已打开的数据库。
   * @param {number} current - 迁移前的 user_version。
   */
  runMigrations(db, current) {
    if (current < 1) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tasks (
          id               TEXT PRIMARY KEY,
          title            TEXT NOT NULL,
          description      TEXT NOT NULL DEFAULT '',
          status           TEXT NOT NULL DEFAULT 'todo'
                           CHECK (status IN ('todo','doing','blocked','done')),
          progress         INTEGER NOT NULL DEFAULT 0
                           CHECK (progress BETWEEN 0 AND 100),
          priority         TEXT NOT NULL DEFAULT 'P2'
                           CHECK (priority IN ('P0','P1','P2','P3')),
          owner            TEXT NOT NULL DEFAULT '',
          account          TEXT NOT NULL DEFAULT '',
          due              TEXT NOT NULL DEFAULT '',
          estimate_hours   REAL,
          consumed_hours   REAL,
          tags             TEXT NOT NULL DEFAULT '[]',
          created_at       TEXT NOT NULL,
          updated_at       TEXT NOT NULL,
          last_activity_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
        CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due);
        CREATE INDEX IF NOT EXISTS idx_tasks_account ON tasks(account);
        CREATE TABLE IF NOT EXISTS task_links (
          task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          source  TEXT NOT NULL DEFAULT 'zentao' CHECK (source IN ('zentao')),
          kind    TEXT NOT NULL CHECK (kind IN ('story','bug','task')),
          ref_id  INTEGER NOT NULL,
          title   TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (task_id, kind, ref_id)
        );
        CREATE TABLE IF NOT EXISTS task_history (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          task_id    TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          at         TEXT NOT NULL,
          action     TEXT NOT NULL,
          from_value TEXT,
          to_value   TEXT,
          note       TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_history_task ON task_history(task_id, id);
        CREATE TABLE IF NOT EXISTS settings (
          key   TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `)
    }
    if (current < 2) {
      // v1 -> v2：加 account 列。已有行 account 为空 = 未归属，
      // 归户由 open() 的 reconcileOwners() 在拿到禅道人员表后尽力完成。
      const columns = db.prepare('PRAGMA table_info(tasks)').all().map((column) => String(column.name))
      if (!columns.includes('account')) {
        db.exec("ALTER TABLE tasks ADD COLUMN account TEXT NOT NULL DEFAULT ''")
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_account ON tasks(account)')
    }
    if (current < 3) {
      // v2 -> v3：需求参与台账。见文件头 SCHEMA_VERSION 注释里"为什么需要这张表"。
      db.exec(`
        CREATE TABLE IF NOT EXISTS story_participation (
          account     TEXT NOT NULL,
          story_id    INTEGER NOT NULL,
          -- 判定来源：field=当前字段命中 / action=动作历史里确认（最可靠）/
          --           dynamic=我的动态增量捕获 / manual=人工标记
          reason      TEXT NOT NULL DEFAULT 'field',
          -- 命中的具体维度，逗号分隔（如 openedBy,assignedTo,reviewer,assigned）
          dimensions  TEXT NOT NULL DEFAULT '',
          -- 禅道侧最后已知状态，便于在禅道不可用时仍能展示生命周期阶段
          last_status TEXT NOT NULL DEFAULT '',
          first_seen  TEXT NOT NULL,
          last_seen   TEXT NOT NULL,
          PRIMARY KEY (account, story_id)
        );
        CREATE INDEX IF NOT EXISTS idx_story_part_account ON story_participation(account);
      `)
    }
    if (current < 4) {
      // v3 -> v4：加 started_at 列（实际开始日期），并从历史回填。
      // 回填只认「最早一次 →doing」，推不出来就留 NULL——不猜测、不用 created_at 冒充。
      const columns = db.prepare('PRAGMA table_info(tasks)').all().map((column) => String(column.name))
      if (!columns.includes('started_at')) {
        db.exec("ALTER TABLE tasks ADD COLUMN started_at TEXT NOT NULL DEFAULT ''")
      }
      db.exec(`
        UPDATE tasks SET started_at = COALESCE((
          SELECT substr(MIN(h.at), 1, 10) FROM task_history h
          WHERE h.task_id = tasks.id AND h.action = 'status' AND h.to_value = 'doing'
        ), '')
        WHERE started_at = ''
      `)
      db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_started ON tasks(started_at)')
    }
    if (current < 5) {
      // v4 -> v5：会话关联表。见文件头 SCHEMA_VERSION 注释里"为什么必须有这张表"。
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_links (
          account    TEXT NOT NULL,
          kind       TEXT NOT NULL CHECK (kind IN ('story','bug','task','offline')),
          ref_id     TEXT NOT NULL,
          session_id TEXT NOT NULL,
          -- 禅道工作区 id（创建会话时选的那个），便于从会话反查到业务对象
          workspace_id TEXT NOT NULL DEFAULT '',
          -- 这条关联是由哪次操作建立的：manual=用户点「转为会话」/ adopt=用户手工认领
          origin     TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (account, kind, ref_id)
        );
        -- 反查：由 sessionId 找它对应的工作项（"这个会话在做哪条 Bug"）。
        CREATE INDEX IF NOT EXISTS idx_session_links_session ON session_links(session_id);
      `)
    }
    if (current < 6) {
      /*
       * v5 -> v6：查询索引 + 历史清理。
       *
       * 两件事都是"量涨上来才痛"的类型，趁现在数据少做掉：
       *
       * 1) `updated_at` 索引。`listTasks` 按 `ORDER BY updated_at DESC, rowid DESC`
       *    取列表，而 updated_at 一直没索引 —— 全表排序。当前数据量小无感，
       *    但它是最常走的查询路径，索引成本又极低。
       *
       * 2) `task_history` 清理。这张表只增不减（每次改任务都插一行），
       *    而界面只读每个任务的最近 50 条（见 getTask 的 LIMIT 50）。
       *    所以按"每任务保留最近 N 条"裁剪，不设全局总量上限 ——
       *    全局上限会让"任务很多但每个都很短"和"任务少但改动频繁"两种情况
       *    得到完全不同的保留深度，按任务保留才符合"界面只读最近 50 条"的实际需求。
       */
      db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at)')
      this.pruneHistory(db)
    }
  }

  /**
   * 尽力回滚，且**绝不把回滚自身的错误抛出去**。
   *
   * 背景：写操作曾经是 `catch (error) { db.exec('ROLLBACK'); throw error }`。
   * 如果 SQLite 已经因约束冲突自动回滚、或 COMMIT 前连接已失效，
   * 这句 ROLLBACK 会**再抛一次**，把真正的业务错误（"标题重复"之类）
   * 替换成 "cannot rollback - no transaction is active"——排查时完全看不到真因。
   *
   * @param {any} db - 当前数据库。
   */
  rollbackQuietly(db) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 没有活跃事务 / 连接已关闭：原始错误更重要，这里吞掉即可。
    }
  }

  /**
   * 每个任务的历史只保留最近 `HISTORY_KEEP_PER_TASK` 条，更旧的删掉。
   *
   * 为什么要裁：`task_history` 只增不减（每次改任务插一行），而界面只读
   * 每个任务的最近 50 条（`getTask` 的 `LIMIT 50`）。不裁的话这张表会
   * 无界增长，最终拖慢备份与迁移。
   *
   * 为什么按任务保留而不是设全局上限：全局上限下，"任务多但每个都短"会保留很浅、
   * "任务少但改动频繁"几乎不裁 —— 保留深度取决于无关因素。按任务保留
   * 才与"界面只读最近若干条"这个真实需求对齐。
   *
   * 幂等：无历史可删时是空操作。迁移与每次写历史后都可安全调用。
   *
   * @param {any} db - 当前数据库。
   * @returns {number} 实际删除的行数。
   */
  pruneHistory(db) {
    const result = db
      .prepare(`
        DELETE FROM task_history
        WHERE id NOT IN (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY task_id ORDER BY id DESC
            ) AS rank FROM task_history
          ) WHERE rank <= ?
        )
      `)
      .run(HISTORY_KEEP_PER_TASK)
    return Number(result?.changes ?? 0)
  }

  /** 备份当前库到同名 .backup-<时间>.db（VACUUM INTO 只对已有表生效）。 */
  backup() {    const db = this.requireDb()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const target = `${this.dbPath}.backup-${stamp}.db`
    try {
      db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`)
    } catch {
      // 备份失败不阻塞迁移，仅尽力而为。
    }
  }

  requireDb() {
    if (this.db === null) throw new Error('WorkbenchStore 未打开：请先调用 open()')
    return this.db
  }

  /** 关闭数据库。 */
  close() {
    this.db?.close()
    this.db = null
  }

  /** 当前 ISO 时间。 */
  static now() {
    return new Date().toISOString()
  }

  /** 读取某任务的 links（按当前 connection 的 db）。 */
  getLinks(db, taskId) {
    return db
      .prepare('SELECT source, kind, ref_id AS id, title FROM task_links WHERE task_id = ? ORDER BY kind, ref_id')
      .all(taskId)
      .map((link) => ({ source: link.source, kind: link.kind, id: link.id, title: link.title }))
  }

  /** 把一行任务展开成对外结构（含 links / history）。 */
  rowToTask(row) {
    const db = this.requireDb()
    const links = this.getLinks(db, row.id)
    const history = db
      .prepare('SELECT at, action, from_value AS fromValue, to_value AS toValue, note FROM task_history WHERE task_id = ? ORDER BY id DESC LIMIT 50')
      .all(row.id)
    let tags = []
    try {
      tags = JSON.parse(row.tags ?? '[]')
    } catch {
      tags = []
    }
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      status: row.status,
      progress: Number(row.progress ?? 0),
      priority: row.priority,
      owner: row.owner,
      // 归属账号（'' = 未归属）。用于按登录账号隔离线下任务。
      account: row.account ?? '',
      due: row.due,
      startedAt: row.started_at ?? '',
      estimateHours: row.estimate_hours ?? null,
      consumedHours: row.consumed_hours ?? null,
      tags,
      links,
      history,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastActivityAt: row.last_activity_at,
    }
  }

  /**
   * 创建线下任务。
   * @param {object} input - { title, description?, status?, progress?, priority?, owner?, due?, estimateHours?, consumedHours?, links?, tags? }。
   * @param {object} [options] - { now, defaultOwner, account }。
   * @returns {object} 完整任务。
   */
  createTask(input = {}, options = {}) {
    const db = this.requireDb()
    const now = options.now ?? WorkbenchStore.now()
    const task = normalizeTaskInput(input)
    const id = newTaskId(Date.parse(now) || Date.now())
    if (task.owner === '' && options.defaultOwner) task.owner = String(options.defaultOwner).slice(0, 40)
    if (task.status === 'done') task.progress = 100
    const account = String(options.account ?? '').trim().slice(0, 60)
    // 直接以"进行中/阻塞"创建时，说明此刻已开工：自动补实际开始（用户可改）。
    if (task.startedAt === '' && (task.status === 'doing' || task.status === 'blocked')) {
      task.startedAt = localDay(now)
    }

    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare(`
        INSERT INTO tasks (id, title, description, status, progress, priority, owner, account, due,
          started_at, estimate_hours, consumed_hours, tags, created_at, updated_at, last_activity_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, task.title, task.description, task.status, task.progress, task.priority,
        task.owner, account, task.due,
        task.startedAt, task.estimateHours ?? null, task.consumedHours ?? null,
        JSON.stringify(task.tags), now, now, now,
      )
      this.replaceLinks(db, id, task.links)
      db.prepare('INSERT INTO task_history (task_id, at, action, from_value, to_value, note) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, now, 'create', null, null, '创建任务')
      db.exec('COMMIT')
      return this.getTask(id)
    } catch (error) {
      this.rollbackQuietly(db)
      throw error
    }
  }

  /** 事务内替换某任务的 links（必须处于事务中）。 */
  replaceLinks(db, taskId, links) {
    db.prepare('DELETE FROM task_links WHERE task_id = ?').run(taskId)
    const insert = db.prepare('INSERT OR IGNORE INTO task_links (task_id, source, kind, ref_id, title) VALUES (?, ?, ?, ?, ?)')
    for (const link of links) {
      insert.run(taskId, 'zentao', link.kind, Number(link.id), String(link.title ?? ''))
    }
  }

  /**
   * 更新线下任务。
   * @param {string} id - 任务 id。
   * @param {object} patch - 部分字段；links 传数组表示全量替换。
   * @param {object} [options] - { now, defaultOwner, account }。
   * @returns {object} 更新后的完整任务。
   */
  updateTask(id, patch = {}, options = {}) {
    const db = this.requireDb()
    /*
     * ⚠️ 事务必须从**读取**开始，不能只在写入前开。
     *
     * 早先的写法是「SELECT → owns() 校验 → …计算… → BEGIN IMMEDIATE → UPDATE」，
     * 读与校验都在事务外。那是一个 TOCTOU 窗口：读到的行可能在写之前被删掉，
     * 于是这次更新会作用在一个已不存在的任务上（或把归属判断建立在一个过期的快照上）。
     *
     * 为什么现在这么做代价可忽略：本 store 用的是 `node:sqlite` 的 **DatabaseSync（同步 API）**，
     * 单连接、单进程，且「读 → 校验 → 计算 → 写」之间**没有任何让出事件循环的点**
     * （全是同步调用，没有 await）。所以事务的持锁时间等于这段纯计算的时间，
     * 不存在"持锁等 I/O"的风险。
     *
     * 反过来说：**如果将来把本模块改成异步驱动、或出现多进程共同写这个库**，
     * 这里的事务边界就是必需的 —— 不是可选优化。
     */
    db.exec('BEGIN IMMEDIATE')
    let existing
    let claimAccount
    let now
    let task
    let events
    try {
      existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
      if (!existing || !this.owns(existing, options.account)) {
        const failure = new Error(`任务不存在：${id}`)
        failure.status = 404
        throw failure
      }
      // 未归属的老任务被任何账号改动时，顺手归属给该账号（改过就算自己的）。
      claimAccount =
        options.account !== undefined && String(existing.account ?? '') === ''
          ? String(options.account ?? '').trim().slice(0, 60)
          : null
      now = options.now ?? WorkbenchStore.now()
      const currentLinks = this.getLinks(db, id)
      let tags
      try {
        tags = JSON.parse(existing.tags ?? '[]')
      } catch {
        tags = []
      }
      const input = {
        title: patch.title !== undefined ? patch.title : existing.title,
        description: patch.description !== undefined ? patch.description : existing.description,
        status: patch.status !== undefined ? patch.status : existing.status,
        progress: patch.progress !== undefined ? patch.progress : existing.progress,
        priority: patch.priority !== undefined ? patch.priority : existing.priority,
        owner: patch.owner !== undefined ? patch.owner : existing.owner,
        due: patch.due !== undefined ? patch.due : existing.due,
        startedAt: patch.startedAt !== undefined ? patch.startedAt : existing.started_at,
        estimateHours: patch.estimateHours !== undefined ? patch.estimateHours : existing.estimate_hours,
        consumedHours: patch.consumedHours !== undefined ? patch.consumedHours : existing.consumed_hours,
        tags: patch.tags !== undefined ? patch.tags : tags,
        links: patch.links !== undefined ? patch.links : currentLinks,
      }
      task = normalizeTaskInput(input)
      if (task.status === 'done' && existing.status !== 'done') task.progress = 100
      if (task.owner === '' && options.defaultOwner) task.owner = String(options.defaultOwner).slice(0, 40)
      // 首次进入"进行中/阻塞"且尚未记录开工日：自动补上（patch 显式给值时不覆盖）。
      if (
        task.startedAt === '' &&
        patch.startedAt === undefined &&
        (task.status === 'doing' || task.status === 'blocked')
      ) {
        task.startedAt = localDay(now)
      }

      // 计算变更事件（除 links 外的可读字段）。
      const labelMap = { status: '状态', progress: '进度', priority: '优先级', due: '截止日期', startedAt: '实际开始', owner: '处理人', title: '标题', estimateHours: '预计工时', consumedHours: '已耗工时' }
      events = []
      for (const key of ['title', 'status', 'progress', 'priority', 'owner', 'due', 'startedAt', 'estimateHours', 'consumedHours', 'tags']) {
        const prev = key === 'estimateHours' ? existing.estimate_hours : key === 'consumedHours' ? existing.consumed_hours : key === 'startedAt' ? existing.started_at : key === 'tags' ? tags : existing[key]
        const next = task[key]
        const same = key === 'tags'
          ? JSON.stringify(prev ?? []) === JSON.stringify(next ?? [])
          : String(prev === null || prev === undefined ? '' : prev) === String(next === null || next === undefined ? '' : next)
        if (!same) {
          events.push({
            action: key === 'status' ? 'status' : key === 'progress' ? 'progress' : 'update',
            note: labelMap[key] ?? key,
            from: prev === null || prev === undefined ? null : String(prev),
            to: next === null || next === undefined ? null : String(next),
          })
        }
      }

      db.prepare(`
        UPDATE tasks SET title = ?, description = ?, status = ?, progress = ?, priority = ?,
          owner = ?, due = ?, started_at = ?, estimate_hours = ?, consumed_hours = ?, tags = ?,
          updated_at = ?, last_activity_at = ?, account = COALESCE(?, account)
        WHERE id = ?
      `).run(
        task.title, task.description, task.status, task.progress, task.priority,
        task.owner, task.due, task.startedAt,
        task.estimateHours ?? null, task.consumedHours ?? null,
        JSON.stringify(task.tags), now, now, claimAccount, id,
      )
      if (patch.links !== undefined) this.replaceLinks(db, id, task.links)
      const insertHistory = db.prepare('INSERT INTO task_history (task_id, at, action, from_value, to_value, note) VALUES (?, ?, ?, ?, ?, ?)')
      for (const event of events) {
        insertHistory.run(id, now, event.action, event.from, event.to, event.note)
      }
      if (events.length === 0) {
        insertHistory.run(id, now, 'update', null, null, '更新任务')
      }
      // 写历史后顺手裁一次：与写入同事务，要么都成、要么都回滚。
      // 只裁本任务（pruneHistory 按任务保留，这里是全表扫但走 idx_history_task）。
      this.pruneHistory(db)
      db.exec('COMMIT')
      return this.getTask(id)
    } catch (error) {
      this.rollbackQuietly(db)
      throw error
    }
  }

  /**
   * 删除线下任务。
   * @param {string} id - 任务 id。
   * @param {object} [options] - { account }：传了则无权删除他人已归属的任务。
   */
  deleteTask(id, options = {}) {
    const db = this.requireDb()
    // 与 updateTask 同理：事务从**读取**开始，让「读 → 归属校验 → 删」原子化。
    // 否则两次并发删除都可能通过校验，第二次删到 0 行却仍返回 ok。
    db.exec('BEGIN IMMEDIATE')
    try {
      const existing = db.prepare('SELECT id, account FROM tasks WHERE id = ?').get(id)
      if (!existing || !this.owns(existing, options.account)) {
        const failure = new Error(`任务不存在：${id}`)
        failure.status = 404
        throw failure
      }
      db.prepare('DELETE FROM tasks WHERE id = ?').run(id)
      // 会话关联一起删：tasks 有 ON DELETE CASCADE，但 session_links 是按
      // (account, kind, ref_id) 建的**通用**关联表（还要服务禅道条目，它们不在 tasks 里），
      // 不能挂外键。所以必须在这里显式清，否则会留一条指向已不存在任务的孤儿记录，
      // 前端拿着它去查会话状态只会显示一个永远不会更新的徽标。
      db.prepare("DELETE FROM session_links WHERE kind = 'offline' AND ref_id = ?").run(id)
      db.exec('COMMIT')
      return { ok: true }
    } catch (error) {
      this.rollbackQuietly(db)
      throw error
    }
  }

  /**
   * 查单个任务。
   * @param {string} id - 任务 id。
   * @param {object} [options] - { account }：传了则对非本人且已归属的任务返回 null。
   */
  getTask(id, options = {}) {
    const db = this.requireDb()
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id)
    if (!row) return null
    if (options.account !== undefined && !this.owns(row, options.account)) return null
    return this.rowToTask(row)
  }

  /**
   * 列出任务。
   *
   * `account` 非空时只返回该账号的任务，外加**未归属**（account = ''）的历史任务：
   * 老库升级时姓名反查不到账号的条目若一并隐藏，用户会以为数据丢了。
   *
   * @param {object} [filter] - { status, keyword, account }。
   * @returns {object[]} 任务数组。
   */
  listTasks(filter = {}) {
    const db = this.requireDb()
    const where = []
    const params = []
    if (filter.status && filter.status !== 'all') {
      where.push('status = ?')
      params.push(filter.status)
    }
    const account = String(filter.account ?? '').trim()
    if (account !== '') {
      where.push("(account = ? OR account = '')")
      params.push(account)
    }
    if (filter.keyword) {
      where.push('(title LIKE ? OR owner LIKE ?)')
      const needle = `%${String(filter.keyword).trim()}%`
      params.push(needle, needle)
    }
    const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, rowid DESC`
    const rows = db.prepare(sql).all(...params)
    return rows.map((row) => this.rowToTask(row))
  }

  /**
   * 该任务对给定账号是否可见/可改：本人任务或未归属任务。
   * @param {object} row - tasks 表原始行。
   * @param {string} account - 当前登录账号（空串 = 不做限制）。
   */
  owns(row, account) {
    const current = String(account ?? '').trim()
    if (current === '') return true
    const owner = String(row?.account ?? '')
    return owner === '' || owner === current
  }

  /**
   * 把 v1 老库里的未归属任务按处理人姓名反查账号。
   *
   * 只在能唯一确定账号时归户：姓名对不上、或同名多人时保持未归属（所有人可见），
   * 宁可共享也不要把任务错误地划给别人。
   *
   * @param {Array<{ account: string, realname: string }>} users - 禅道人员表。
   * @returns {number} 实际归户的条数。
   */
  reconcileOwners(users = []) {
    const db = this.requireDb()
    /** @type {Map<string, string[]>} 姓名 -> 账号列表 */
    const byName = new Map()
    for (const user of users) {
      const realname = String(user?.realname ?? '').trim()
      const account = String(user?.account ?? '').trim()
      if (realname === '' || account === '') continue
      const list = byName.get(realname) ?? []
      list.push(account)
      byName.set(realname, list)
    }
    const pending = db.prepare("SELECT id, owner FROM tasks WHERE account = ''").all()
    const claim = db.prepare('UPDATE tasks SET account = ? WHERE id = ?')
    let claimed = 0
    for (const row of pending) {
      const candidates = byName.get(String(row.owner ?? '').trim()) ?? []
      // 只在唯一命中时归户；同名多账号留空，避免把任务划错人。
      if (candidates.length !== 1) continue
      claim.run(candidates[0], row.id)
      claimed += 1
    }
    return claimed
  }

  // ---------- 风险配置 ----------

  /** 读取风险配置（缺失时返回默认值）。 */
  getRiskConfig() {
    const db = this.requireDb()
    const row = db.prepare("SELECT value FROM settings WHERE key = 'risk'").get()
    if (!row) return structuredClone(DEFAULT_RISK_CONFIG)
    try {
      return normalizeRiskConfig(JSON.parse(row.value))
    } catch {
      return structuredClone(DEFAULT_RISK_CONFIG)
    }
  }

  /** 保存风险配置（校验后写库，返回规范化结果）。 */
  setRiskConfig(config) {
    const db = this.requireDb()
    const normalized = normalizeRiskConfig(config)
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('risk', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(normalized))
    return normalized
  }

  /** 清空风险配置（恢复默认）。 */
  resetRiskConfig() {
    const db = this.requireDb()
    db.prepare("DELETE FROM settings WHERE key = 'risk'").run()
    return structuredClone(DEFAULT_RISK_CONFIG)
  }

  // ---------- 写保护（严禁擅自修改禅道） ----------

  /**
   * 读取写保护策略。
   *
   * 默认**禁止 Agent 工具改动禅道上的需求/缺陷**：禅道是团队共享的真实数据，
   * 一次误改（误关缺陷、误改需求标题）没有撤销入口。用户要放行就在这里显式打开。
   * 面板上人工点击的指派/解决/新建不受此限制——那是用户在界面上的主动操作。
   *
   * @returns {{allowAgentWriteBug: boolean, allowAgentWriteStory: boolean}} 策略。
   */
  getWritePolicy() {
    const row = this.requireDb().prepare("SELECT value FROM settings WHERE key = 'writePolicy'").get()
    if (!row) return { ...DEFAULT_WRITE_POLICY }
    try {
      return normalizeWritePolicy(JSON.parse(row.value))
    } catch {
      return { ...DEFAULT_WRITE_POLICY }
    }
  }

  /** 保存写保护策略（部分字段，返回规范化结果）。 */
  setWritePolicy(input) {
    const merged = { ...this.getWritePolicy(), ...(input && typeof input === 'object' ? input : {}) }
    const normalized = normalizeWritePolicy(merged)
    this.requireDb()
      .prepare(`
        INSERT INTO settings (key, value) VALUES ('writePolicy', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `)
      .run(JSON.stringify(normalized))
    return normalized
  }

  // ---------- 需求参与台账（全生命周期跟踪） ----------

  /**
   * 记一批"我参与过的需求"到台账。
   *
   * **只增不删**：已存在的不覆盖 `first_seen` / `reason`（首次确认最有价值），
   * 只刷新 `last_seen` / `last_status` 与维度并集。需求关闭后也必须留着——
   * 生命周期跟踪要到关闭为止，删了就断了。
   *
   * @param {string} account - 禅道账号（台账按账号隔离）。
   * @param {Array<{id: number, reason?: string, dimensions?: string, status?: string}>} entries - 条目。
   * @returns {number} 实际写入/更新的条数。
   */
  recordStoryParticipation(account, entries) {
    const who = String(account ?? '').trim()
    if (who === '' || !Array.isArray(entries) || entries.length === 0) return 0
    const db = this.requireDb()
    const now = WorkbenchStore.now()
    const statement = db.prepare(`
      INSERT INTO story_participation (account, story_id, reason, dimensions, last_status, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account, story_id) DO UPDATE SET
        last_seen   = excluded.last_seen,
        last_status = CASE WHEN excluded.last_status = '' THEN story_participation.last_status
                           ELSE excluded.last_status END,
        -- 维度取并集，避免"这次只因 assignedTo 命中"把上次的 reviewer 维度抹掉。
        dimensions  = CASE
          WHEN story_participation.dimensions = '' THEN excluded.dimensions
          WHEN excluded.dimensions = '' THEN story_participation.dimensions
          WHEN story_participation.dimensions = excluded.dimensions THEN story_participation.dimensions
          ELSE story_participation.dimensions || ',' || excluded.dimensions
        END,
        -- action 是最可靠的来源，一旦确认就升级，不被 field 降级。
        reason      = CASE WHEN story_participation.reason = 'action' THEN 'action'
                           WHEN excluded.reason = 'action' THEN 'action'
                           ELSE story_participation.reason END
    `)
    let claimed = 0
    for (const entry of entries) {
      const id = Number(entry?.id ?? 0)
      if (!Number.isFinite(id) || id <= 0) continue
      statement.run(
        who,
        Math.trunc(id),
        String(entry?.reason ?? 'field'),
        String(entry?.dimensions ?? ''),
        String(entry?.status ?? ''),
        now,
        now,
      )
      claimed += 1
    }
    return claimed
  }

  /** 读台账里的需求 id 集合（按账号）。 */
  listStoryParticipation(account) {
    const who = String(account ?? '').trim()
    if (who === '') return []
    return this.requireDb()
      .prepare('SELECT story_id AS id, reason, dimensions, last_status AS lastStatus, first_seen AS firstSeen, last_seen AS lastSeen FROM story_participation WHERE account = ? ORDER BY story_id DESC')
      .all(who)
      .map((row) => ({
        id: Number(row.id),
        reason: String(row.reason ?? ''),
        dimensions: String(row.dimensions ?? ''),
        lastStatus: String(row.lastStatus ?? ''),
        firstSeen: String(row.firstSeen ?? ''),
        lastSeen: String(row.lastSeen ?? ''),
      }))
  }

  /** 台账条数（按账号；不传账号则统计全部）。 */
  countStoryParticipation(account) {
    const who = String(account ?? '').trim()
    const db = this.requireDb()
    if (who === '') {
      const row = db.prepare('SELECT COUNT(*) AS n FROM story_participation').get()
      return Number(row?.n ?? 0)
    }
    const row = db.prepare('SELECT COUNT(*) AS n FROM story_participation WHERE account = ?').get(who)
    return Number(row?.n ?? 0)
  }

  // ---------- 会话关联（「AI 会话状态联动」，P1-3） ----------

  /**
   * 记一条「工作台条目 ↔ DSH 会话」的关联（同一账号 + 条目为覆盖写）。
   *
   * @param {string} account - 禅道账号。空账号**不写**：否则所有未登录用户会共用一份关联。
   * @param {{kind: string, id: string|number, sessionId: string, workspaceId?: string, origin?: string}} link - 关联。
   * @returns {boolean} 是否写入成功。
   */
  linkSession(account, link) {
    const who = String(account ?? '').trim()
    const kind = String(link?.kind ?? '').trim()
    const refId = String(link?.id ?? '').trim()
    const sessionId = String(link?.sessionId ?? '').trim()
    // 缺任何一项都写不了：宁可不记，也不要写一行以后再也对不上的脏关联。
    if (who === '' || !SESSION_LINK_KINDS.includes(kind) || refId === '' || sessionId === '') return false
    const now = WorkbenchStore.now()
    try {
      this.requireDb()
        .prepare(`
          INSERT INTO session_links (account, kind, ref_id, session_id, workspace_id, origin, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(account, kind, ref_id) DO UPDATE SET
            session_id   = excluded.session_id,
            workspace_id = excluded.workspace_id,
            origin       = excluded.origin,
            updated_at   = excluded.updated_at
        `)
        .run(
          who, kind, refId, sessionId,
          String(link?.workspaceId ?? ''), String(link?.origin ?? 'manual'),
          now, now,
        )
      return true
    } catch {
      // 关联写不进去不该让「转为会话」整体失败——用户已经跳去会话了，
      // 报错也回不来。失败只表现为下次打开面板时没有徽标。
      return false
    }
  }

  /**
   * 读某账号的全部会话关联。
   * @param {string} account - 禅道账号。
   * @returns {Array<{key: string, kind: string, id: string, sessionId: string, workspaceId: string, origin: string, createdAt: string, updatedAt: string}>}
   */
  listSessionLinks(account) {
    const who = String(account ?? '').trim()
    if (who === '') return []
    return this.requireDb()
      .prepare(`
        SELECT kind, ref_id AS refId, session_id AS sessionId, workspace_id AS workspaceId,
               origin, created_at AS createdAt, updated_at AS updatedAt
        FROM session_links WHERE account = ? ORDER BY updated_at DESC
      `)
      .all(who)
      .map((row) => ({
        // key 与 WorkItem.key 同构：线下是 `offline:<id>`，禅道是 `zentao:<kind>:<id>`。
        // 前端因此可以直接拿工作项的 key 查这张表，不必再拼一次。
        key: row.kind === 'offline'
          ? `offline:${row.refId}`
          : `zentao:${row.kind}:${row.refId}`,
        kind: String(row.kind ?? ''),
        id: String(row.refId ?? ''),
        sessionId: String(row.sessionId ?? ''),
        workspaceId: String(row.workspaceId ?? ''),
        origin: String(row.origin ?? 'manual'),
        createdAt: String(row.createdAt ?? ''),
        updatedAt: String(row.updatedAt ?? ''),
      }))
  }

  /**
   * 删除一条会话关联（条目闭环、或用户手工解除跟踪时调用）。
   * @param {string} account - 禅道账号。
   * @param {string} kind - 条目类型。
   * @param {string|number} id - 条目 id。
   * @returns {boolean} 是否有行被删除。
   */
  unlinkSession(account, kind, id) {
    const who = String(account ?? '').trim()
    const refId = String(id ?? '').trim()
    if (who === '' || refId === '') return false
    const result = this.requireDb()
      .prepare('DELETE FROM session_links WHERE account = ? AND kind = ? AND ref_id = ?')
      .run(who, String(kind ?? '').trim(), refId)
    return Number(result?.changes ?? 0) > 0
  }

  // ---------- 通用键值（用于缓存「我的待办」等昂贵聚合结果） ----------

  /** 读一个 JSON 值；缺失或损坏返回 undefined。 */
  getJson(key) {
    try {
      const row = this.requireDb().prepare('SELECT value FROM settings WHERE key = ?').get(String(key))
      if (!row) return undefined
      return JSON.parse(row.value)
    } catch {
      return undefined
    }
  }

  /** 删除一个 JSON 键（失败不抛）。用于让「我的待办」磁盘快照立即失效。 */
  deleteJson(key) {
    try {
      this.requireDb().prepare('DELETE FROM settings WHERE key = ?').run(String(key))
      return true
    } catch {
      return false
    }
  }

  /** 写一个 JSON 值（失败不抛，缓存写不进去不该影响主流程）。 */
  setJson(key, value) {
    try {
      this.requireDb()
        .prepare(`
          INSERT INTO settings (key, value) VALUES (?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `)
        .run(String(key), JSON.stringify(value))
      return true
    } catch {
      return false
    }
  }
}

/**
 * 风险配置校验与规范化：**单一来源**，转出 lib/risk.mjs 的实现。
 * 见上方 DEFAULT_RISK_CONFIG 的说明——这里原先也有一份手抄副本，
 * 正是它把新字段静默丢弃的。
 */
export { normalizeRiskConfig } from './risk.mjs'

/** 同步加载 node:sqlite（createRequire 兜底，便于 ESM/CommonJS 混用）。 */
function loadSqlite() {
  const require = createRequire(import.meta.url)
  try {
    return require('node:sqlite')
  } catch (error) {
    const failure = new Error(`需要 Node.js >= 24（内置 node:sqlite），当前不可用：${error?.code ?? error?.message ?? String(error)}`)
    failure.status = 500
    throw failure
  }
}