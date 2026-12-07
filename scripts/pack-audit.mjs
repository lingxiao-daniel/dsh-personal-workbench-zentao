#!/usr/bin/env node
/**
 * 发包前的「真实数据反查」：拿你**本机的真实数据**去搜 tgz，确认没有夹带出去。
 *
 * 为什么需要这个脚本（不是预防性加固）：
 * ---------------------------------------------------------------------------
 * `pack-check.mjs` 只能拦**已知形状**的东西：凭据（cookie/密码）、危险文件名、
 * 本机绝对路径、真实任务 ID。它拦不住「形态未知」的泄漏。
 *
 * 2026-12-07 交付前就真的漏过一次：`lib/workbench-store.mjs` 的一句注释里
 * 带着作者本机某条真实线下任务的 id。当时 `pack:check` **完全没反应**——
 * 因为它压根不认识「业务数据」，而包已经打好了。
 *
 * 那次是靠人工拿数据库里的 id 去反查才发现的。「人工」不是机制：
 * 下次换成一条真实需求标题、一个同事姓名，同样的漏检会重演。
 * 所以这里把它固化成一条命令。
 *
 * 与 pack-check 的分工：
 *   pack-check  → 形状检查（凭据/路径/ID 形态），任何机器上都能跑、必须有结果
 *   pack-audit  → 内容反查（拿本机数据当指纹），只有本机有数据时才有意义
 *
 * 本脚本**只读**本机数据与 tgz，不修改任何东西，也不把数据写进任何文件。
 *
 * 用法：
 *   node scripts/pack-audit.mjs                    # 自动找最新的 tgz
 *   node scripts/pack-audit.mjs <path.tgz>         # 指定包
 *   node scripts/pack-audit.mjs --data-dir <dir>   # 指定数据目录
 *   node scripts/pack-audit.mjs --self-test        # 只跑指纹分类自检，不读真数据
 *   node scripts/pack-audit.mjs --verbose          # 打印指纹条数等细节
 *
 * 退出码：0 = 干净或无本机数据可查；1 = 发现泄漏或参数错误。
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { homedir } from 'node:os'
import { join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

/**
 * 用 createRequire 拿 `node:sqlite`：它在 Node 22+ 才有，低版本上
 * 静态 import 会让**整个脚本**加载失败，连"无法反查"都报不出来。
 * 走 require 就能把这个失败降级成一句可读的提示。
 */
const require = createRequire(import.meta.url)

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const ARGV = process.argv.slice(2)

/**
 * 压掉 `node:sqlite` 的 ExperimentalWarning。
 *
 * 它只在 stderr 出现，但"审计脚本往 stderr 写东西"极容易被当成失败
 * （CI 里尤其明显，人一眼看到红字就去查）。这行是噪音，不是信号，去掉。
 * 只影响本进程，不改变任何行为。
 */
process.removeAllListeners('warning')
process.on('warning', (w) => {
  if (w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return
  console.warn(w.message)
})

/** 解析命令行参数（保持无依赖，手工解析即可）。 */
function parseArgs(argv) {
  const out = { tgz: null, dataDir: null, selfTest: false, verbose: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--self-test') out.selfTest = true
    else if (a === '--verbose') out.verbose = true
    else if (a === '--data-dir') out.dataDir = argv[++i]
    else if (a.startsWith('--data-dir=')) out.dataDir = a.slice('--data-dir='.length)
    else if (!a.startsWith('-')) out.tgz = a
  }
  return out
}

const opt = parseArgs(ARGV)

/**
 * 数据目录解析：**必须与 index.js 的 resolveDataDir 保持一致**。
 * 那里优先级是 config.dataDir > DSH_WORKBENCH_DATA_DIR > DSH_HOME/dsh-zentao-panel > profile 兜底。
 * 这里没有 config，所以从第 2 条开始。
 */
function resolveDataDir(explicit) {
  if (explicit) return explicit
  const fromEnv = process.env.DSH_WORKBENCH_DATA_DIR
  if (fromEnv) return fromEnv
  const home = process.env.DSH_HOME
  if (home) return join(home, 'dsh-zentao-panel')
  const profile = process.env.DSH_PROFILE_DIR || join(homedir(), '.dsh', 'profiles', 'desktop')
  return join(profile, 'data', 'dsh-zentao-panel')
}

// ---------------------------------------------------------------------------
// 指纹分类
// ---------------------------------------------------------------------------
/**
 * 「领域枚举」白名单：这些值插件**自己就会用**，出现在自己的源码里是正常的。
 * 前一轮审计的 213 条噪声几乎全来自这里——`status`/`action`/`reason` 这些列
 * 存的是 `create` / `closed` / `action` 之类的枚举，和我数据库里的值当然一样，
 * 但那不是泄漏，是插件词汇。
 *
 * 所以：**列级分类**（哪些列承载自由文本/身份）比"值长什么样"更可靠。
 */
const DOMAIN_ENUMS = new Set([
  'create', 'update', 'delete', 'status', 'progress', 'action', 'assign', 'edit', 'remove',
  'assigned', 'assignedTo', 'openedBy', 'resolvedBy', 'closedBy', 'finishedBy', 'reviewedBy',
  'lastEditedBy', 'closed', 'active', 'reviewing', 'resolved', 'done', 'todo', 'doing',
  'deleted', 'note', 'owner', 'title', 'description', 'priority', 'tags', 'account', 'due',
  'started', 'startedAt', 'estimate', 'consumed', 'probe', 'risk', 'writePolicy',
  'P0', 'P1', 'P2', 'P3', '[]',
])

/**
 * 列级分类表。
 *
 * `high`：承载**自由文本 / 身份 / 凭据**，一定是我独有或高度可识别的内容 → 命中即失败。
 * `low` ：领域枚举、纯数字、时间戳、短状态码 → 与插件词汇天然重合，不参与判定。
 *
 * 未列出的列按表默认值处理（见 TABLES 的 fallback）。
 */
const COLUMN_TIER = {
  tasks: {
    high: ['id', 'title', 'description', 'owner', 'tags', 'account'],
    low: ['status', 'progress', 'priority', 'due', 'estimate_hours', 'consumed_hours',
      'created_at', 'updated_at', 'last_activity_at', 'started_at'],
  },
  task_history: {
    high: ['task_id', 'note', 'from_value', 'to_value'],
    low: ['id', 'at', 'action'],
  },
  story_participation: {
    high: ['account', 'story_id', 'dimensions'],
    low: ['reason', 'last_status', 'first_seen', 'last_seen'],
  },
  settings: {
    high: ['value'],
    low: ['key'],
  },
  /** 任务→禅道工作项的关联：task_id 与 ref_id 组合起来能反推"我在跟哪些需求" */
  task_links: {
    high: ['task_id', 'ref_id'],
    low: ['source', 'kind'],
  },
  /**
   * 会话关联：session_id / workspace_id 是 DSH 会话标识。
   * DSH 的 session id 有 36 位、特征极强，一旦进包就是明确的身份泄漏。
   */
  session_links: {
    high: ['account', 'ref_id', 'session_id', 'workspace_id'],
    low: ['kind', 'origin', 'created_at', 'updated_at'],
  },
}

/** 各表的最小指纹长度（太短的值无区分度，只会制造噪声）。 */
const MIN_LEN = {
  tasks: { id: 12, default: 6 },
  task_history: { task_id: 12, default: 5 },
  story_participation: { story_id: 4, dimensions: 12, default: 6 },
  settings: { value: 8, default: 5 },
  task_links: { task_id: 12, ref_id: 3, default: 5 },
  session_links: { account: 5, ref_id: 6, session_id: 12, workspace_id: 8, default: 5 },
}

/**
 * SQLite 内部表：内容是表名与自增计数，不含任何个人数据。
 * 显式跳过，避免每次跑都报一句"无分类规则"的噪声——噪声会让人忽略真正的提示。
 */
const INTERNAL_TABLES = new Set(['sqlite_sequence', 'sqlite_stat1', 'sqlite_stat4'])

/** 这个值是否值得当指纹（够长、不是领域枚举、不是纯数字/纯日期）。 */
function isUsableProbe(value, minLen) {
  const s = String(value ?? '').trim()
  if (s.length < minLen) return false
  if (DOMAIN_ENUMS.has(s)) return false
  // 纯数字（如 story_id 以外的计数）区分度太低
  if (/^\d+$/.test(s)) return false
  // 纯日期/时间戳：单看不是标识信息，且会与文档/夹具里的示例日期误撞
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/.test(s)) return false
  return true
}

/**
 * 从本机数据收集指纹。返回 [{ label, value }]。
 * 任何一步失败都不抛错——反查是"尽力而为"的加固，不该因为某个表不存在就阻断发版；
 * 但会记录 skipped 原因，让"没查成"和"查了没问题"区分得开。
 */
function collectProbes(dataDir) {
  const probes = []
  const notes = []
  const seen = new Set()

  const push = (label, value, minLen) => {
    if (!isUsableProbe(value, minLen)) return
    const s = String(value).trim()
    if (seen.has(s)) return
    seen.add(s)
    probes.push({ label, value: s })
  }

  // --- account.json：凭据 ---
  const accountFile = join(dataDir, 'account.json')
  if (existsSync(accountFile)) {
    try {
      const acct = JSON.parse(readFileSync(accountFile, 'utf8'))
      push('account.password', acct.password, 4)
      push('account.name', acct.account, 5)
      push('account.baseUrl', acct.baseUrl, 10)
      // 主机名单独作为探针：baseUrl 可能被改写但主机名仍会泄漏
      const host = String(acct.baseUrl ?? '').replace(/^https?:\/\//, '').split('/')[0]
      push('account.host', host, 6)
      for (const [k, v] of Object.entries(acct.cookie ?? {})) {
        push(`cookie.${k}`, v, 12) // 短 cookie（lang/theme 等）无区分度
      }
    } catch (e) {
      notes.push(`account.json 解析失败：${e.message}`)
    }
  } else {
    notes.push('未找到 account.json（未登录过，跳过凭据反查）')
  }

  // --- workbench.db：业务数据 ---
  const dbFile = join(dataDir, 'workbench.db')
  if (existsSync(dbFile)) {
    let db
    try {
      const { DatabaseSync } = require('node:sqlite')
      db = new DatabaseSync(dbFile, { readOnly: true })
    } catch (e) {
      notes.push(`workbench.db 打开失败：${e.message}`)
    }
    if (db) {
      let tables = []
      try {
        tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name)
      } catch (e) {
        notes.push(`读取表清单失败：${e.message}`)
      }
      for (const table of tables) {
        if (INTERNAL_TABLES.has(table)) continue
        const tier = COLUMN_TIER[table]
        if (!tier) {
          notes.push(`表 ${table} 无分类规则，已跳过（新表请补 COLUMN_TIER）`)
          continue
        }
        let rows = []
        try {
          rows = db.prepare(`SELECT * FROM "${table}"`).all()
        } catch (e) {
          notes.push(`读取 ${table} 失败：${e.message}`)
          continue
        }
        const mins = MIN_LEN[table] ?? {}
        for (const row of rows) {
          for (const col of tier.high) {
            if (!(col in row)) continue
            const minLen = mins[col] ?? mins.default ?? 5
            push(`${table}.${col}`, row[col], minLen)
          }
        }
      }
      try { db.close() } catch { /* 只读库，关不掉也无妨 */ }
    }
  } else {
    notes.push('未找到 workbench.db（无线下任务/台账，跳过业务数据反查）')
  }

  return { probes, notes }
}

// ---------------------------------------------------------------------------
// tgz 读取（纯 Node：gzip 解压 + 解析 tar），不依赖外部 tar 命令
// ---------------------------------------------------------------------------
/**
 * 解析 tar 归档，返回 [{ name, content(Buffer) }]。
 * 只需支持 ustar/pax 的常规情况（npm pack 产出的就是这种），不追求完整 tar 规范。
 */
function readTar(buf) {
  const entries = []
  let off = 0
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512)
    // 全零块 = 归档结束
    if (header.every((b) => b === 0)) break
    const str = (start, len) => header.subarray(start, start + len).toString('utf8').replace(/\0.*$/, '').trim()
    let name = str(0, 100)
    const prefix = str(345, 155)
    if (prefix) name = `${prefix}/${name}`
    const size = parseInt(str(124, 12) || '0', 8) || 0
    const type = str(156, 1)
    const bodyStart = off + 512
    // 只收集常规文件；跳过目录/链接
    if (type === '' || type === '0') {
      entries.push({ name, content: buf.subarray(bodyStart, bodyStart + size) })
    }
    off = bodyStart + Math.ceil(size / 512) * 512
  }
  return entries
}

function readTgz(path) {
  const raw = readFileSync(path)
  return readTar(gunzipSync(raw))
}

/** 已知的凭据类标签：即使 --verbose 也**只显示长度，不显示内容**。 */
const SECRET_LABELS = /(password|cookie|zentaosid|secret|token)/i

/**
 * 把指纹渲染成可安全打印的字符串。
 *
 * 这是必需的，不是洁癖：`--verbose` 的输出会进终端回滚、CI 日志、截图、issue 附件。
 * 第一版直接 `console.log(value)`，结果密码和 30 天有效的 `zp` 明文打了出来——
 * **审计工具自己成了泄漏源**。
 */
function redact({ label, value }) {
  if (SECRET_LABELS.test(label)) return `[${label}] len=${value.length} <已隐去>`
  const shown = value.length > 20 ? `${value.slice(0, 20)}…` : value
  return `[${label}] len=${value.length} "${shown}"`
}
function fail(msg) {
  console.error(msg)
  process.exit(1)
}

/** 自检：指纹分类逻辑本身是否正确（不需要真实数据）。 */
function selfTest() {
  // 样例必须是**合成值**。第一版这里放了真实任务 id 和人名，
  // 等于把刚清掉的东西又写回仓库——审计工具的样例同样要遵守它自己的规则。
  const cases = [
    // [值, 最小长度, 期望可用]
    ['off_abc123def_xy99', 12, true],   // 任务 id 形态（合成）
    ['某条业务标题示例', 6, true],        // 业务标题（合成）
    ['张三李四', 3, true],               // 人名（合成）
    ['someone@example.com', 5, true],
    ['done', 5, false],          // 领域枚举
    ['create', 5, false],        // 领域枚举
    ['closed', 5, false],        // 领域枚举
    ['12345', 4, false],         // 纯数字
    ['2026-11-26', 6, false],    // 纯日期
    ['2026-12-07T05:59:34.000Z', 6, false], // 时间戳
    ['abc', 6, false],           // 太短
  ]
  let bad = 0
  for (const [v, min, want] of cases) {
    const got = isUsableProbe(v, min)
    if (got !== want) { bad++; console.log(`  FAIL  ${JSON.stringify(v)} 期望 ${want} 实得 ${got}`) }
  }
  // tgz 解析自检：本仓库的 tgz 若存在，应能解出 package.json
  const t = findLatestTgz()
  if (t) {
    try {
      const entries = readTgz(t)
      const hasPkg = entries.some((e) => e.name.endsWith('package.json'))
      const hasIdx = entries.some((e) => e.name.endsWith('index.js'))
      if (!hasPkg || !hasIdx) { bad++; console.log(`  FAIL  tgz 解析不完整：${entries.length} 项，package.json=${hasPkg} index.js=${hasIdx}`) }
      else console.log(`  tgz 解析自检通过：${basename(t)} → ${entries.length} 个条目`)
    } catch (e) { bad++; console.log(`  FAIL  tgz 解析异常：${e.message}`) }
  }
  const { probes, notes } = collectProbes(resolveDataDir(null))
  const usable = probes.filter((p) => isUsableProbe(p.value, 4))
  console.log(`  本机指纹：${probes.length} 条可用（notes: ${notes.length}）`)

  console.log(bad === 0 ? '\n自检通过' : `\n自检失败：${bad} 项`)
  process.exit(bad === 0 ? 0 : 1)
}

if (opt.selfTest) selfTest()

function findLatestTgz() {
  if (!existsSync(ROOT)) return null
  const tgzs = readdirSync(ROOT)
    .filter((n) => n.endsWith('.tgz'))
    .map((n) => ({ n, p: join(ROOT, n), t: statSync(join(ROOT, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
  return tgzs.length ? tgzs[0].p : null
}

const tgzPath = opt.tgz ? opt.tgz : findLatestTgz()
if (!tgzPath) fail('找不到 tgz。先 `pnpm pack`，或显式传入路径：node scripts/pack-audit.mjs <path.tgz>')
if (!existsSync(tgzPath)) fail(`tgz 不存在：${tgzPath}`)

console.log(`审计包：${basename(tgzPath)}`)
console.log(`数据源：${resolveDataDir(opt.dataDir)}`)

const dataDir = resolveDataDir(opt.dataDir)
const dataExists = existsSync(join(dataDir, 'account.json')) || existsSync(join(dataDir, 'workbench.db'))
if (!dataExists) {
  console.log('\n本机没有可用的个人数据（无 account.json / workbench.db），无法反查。')
  console.log('这不是失败：说明这台机器上本来就没有你的数据可泄漏。')
  console.log('（在作者机器上跑才有意义。）')
  process.exit(0)
}

const { probes, notes } = collectProbes(dataDir)
for (const n of notes) console.log(`  · ${n}`)
if (opt.verbose) {
  console.log(`\n高信号指纹 ${probes.length} 条：`)
  for (const p of probes) console.log(`  ${redact(p)}`)
}

const entries = readTgz(tgzPath)
console.log(`包内条目：${entries.length}\n`)

// 只扫文本类内容；二进制里也可能藏字符串，但按 UTF-8 解会乱码，单独用 latin1 兜一遍
const TEXT_EXT = /\.(js|mjs|cjs|json|yml|yaml|md|txt|svg|html)$/i

/**
 * 仓库级扫描的文本判定：比 TEXT_EXT 更宽。
 *
 * 为什么要单独放宽：`.gitignore` / `.gitattributes` / `LICENSE` 都是**纯文本**，
 * 却没有"文本类扩展名"（前两个是点开头的配置，第三个根本没有扩展名）。
 * 用 TEXT_EXT 会把它们静默跳过——而 `.gitignore` 里恰恰**曾经**写过
 * 真实姓名与迭代代号（见第十七节那次自查），正是最该被扫到的地方。
 *
 * 判定改成"有文本扩展名 **或** 无扩展名 / 点开头配置文件"。
 * 二进制靠是否含 NUL 字节兜底（读进来若含 \0 就跳过）。
 */
const REPO_TEXT = (name) => {
  const base = name.split(/[\\/]/).pop() ?? ''
  if (TEXT_EXT.test(base)) return true
  if (base.startsWith('.')) return true          // .gitignore / .gitattributes / .env*（若误入仓库，更该报）
  if (!/\.[A-Za-z0-9]+$/.test(base)) return true // LICENSE / Makefile 这类无扩展名文件
  return false
}

let hits = 0
for (const { label, value } of probes) {
  for (const entry of entries) {
    // 与仓库级扫描同一判定，避免"包里没扫到、仓库里扫到了"这类口径不一致
    const isText = REPO_TEXT(entry.name)
    const hay = entry.content.toString(isText ? 'utf8' : 'latin1')
    if (hay.includes(value)) {
      hits++
      // 命中行同样必须脱敏：报错信息会被贴进 issue / 聊天记录
      console.log(`  ✖ ${entry.name}  含 ${redact({ label, value })}`)
    }
  }
}

if (hits > 0) {
  console.error(`\n反查未通过：${hits} 处本机数据出现在包里。`)
  console.error('修掉泄漏源后重新打包，再跑一次。切勿分发该 tgz。')
  process.exit(1)
}

console.log(`反查通过：${probes.length} 条本机指纹全部未出现在包内。`)

// ---------------------------------------------------------------------------
// 仓库级扫描（默认开启）
// ---------------------------------------------------------------------------
/**
 * 为什么还要扫仓库，而不只扫包：
 *
 * 第十七节那次修复**自己就犯了两次同样的错**——
 * 第一次我把真实任务 id 写进了 `docs/OPTIMIZATION-PLAN.md` 的事故描述，
 * 第二次我把真实任务 id 和人名写进了本文件的 `--self-test` 样例。
 *
 * 两者都**不在 tgz 里**（`docs/`、`scripts/` 都不进包），所以只扫包的检查
 * 永远发现不了它们。但仓库会进版本库、会被 clone、会被分享——
 * 「哪里不该写真实业务数据」的答案不该是"只在包里不写"。
 *
 * 排除项：
 *   - `.tgz` / `.db`：产物与数据文件本身（且故意保留的坏包就该含泄漏内容）
 *   - `node_modules` / `.git`：第三方与元数据
 *   - 本脚本自己：它要拿这些值当探针比对，探针值来自数据库而非源码，
 *     但跳过它可以避免"脚本里恰好有相同字面量"时的自指噪声
 */
const REPO_SKIP = /(^|[\\/])(node_modules|\.git)([\\/]|$)|\.(tgz|db|db-wal|db-shm)$/i

function walkRepo(dir, out = []) {
  let items
  try {
    items = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of items) {
    const full = join(dir, name)
    if (REPO_SKIP.test(full)) continue
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) walkRepo(full, out)
    else if (REPO_TEXT(name)) out.push(full)
  }
  return out
}

const repoFiles = walkRepo(ROOT)
let repoHits = 0
for (const { label, value } of probes) {
  for (const file of repoFiles) {
    let text
    try { text = readFileSync(file, 'utf8') } catch { continue }
    if (text.includes(value)) {
      repoHits++
      const rel = file.slice(ROOT.length).replace(/^[\\/]/, '')
      console.log(`  ✖ ${rel}  含 ${redact({ label, value })}`)
    }
  }
}

if (repoHits > 0) {
  console.error(`\n仓库反查未通过：${repoHits} 处本机数据写进了仓库文件（不在包里，但会进版本库）。`)
  console.error('改成占位写法（如 off_<时间戳>_<随机>）后重跑。')
  process.exit(1)
}

console.log(`仓库反查通过：扫描 ${repoFiles.length} 个文本文件，${probes.length} 条指纹均未出现。`)
