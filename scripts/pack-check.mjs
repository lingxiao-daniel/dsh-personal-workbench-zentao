#!/usr/bin/env node
/**
 * 打包前自检：确认 tgz 里**不含**任何本机个人数据。
 *
 * 背景：本插件把禅道凭据和线下任务存在 DSH 数据目录（`account.json` / `workbench.db`），
 * 正常都在仓库之外；但谁也无法保证以后不会有人顺手把库、日志或抓下来的页面放进包目录。
 * `package.json` 的 `files` 是白名单，已经挡掉绝大部分，这里再做一道**显式**检查：
 * 既校验打包结果，也扫描包目录本身，避免"白名单改了但没人发现"。
 *
 * 用法：
 *   node scripts/pack-check.mjs          # 只检查（打包前跑）
 *   node scripts/pack-check.mjs --list   # 顺带打印将被打包的文件清单
 */

import { execFileSync } from 'node:child_process'
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const LIST = process.argv.includes('--list')

/** 绝不允许出现在包里的文件名/后缀（本机凭据与数据）。 */
const FORBIDDEN_NAMES = [
  /^account\.json$/i,
  /^\.env(\..*)?$/i,
  /\.db(-wal|-shm)?$/i,
  /\.sqlite3?$/i,
  /\.backup-/i,
  /\.corrupt-/i,
  /\.pem$/i,
  /\.key$/i,
  /credential/i,
  /secret/i,
]

/** 绝不允许出现在包里（也不该留在仓库目录）的路径片段。 */
const FORBIDDEN_PATHS = [
  /(^|\/)tmp-zt(\/|$)/,
  /(^|\/)\.cache(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)data(\/|$)/,
]

/**
 * 内容级敏感串：即使文件名正常也不许带出去。
 *
 * 注意区分「文档里必须写的占位路径」和「作者本机的绝对路径」：
 * README 需要告诉用户数据落在 `<DSH_HOME>/dsh-zentao-panel/`，这是该留的；
 * 但把作者自己的本机绝对路径带出去就是环境泄漏，要拦。
 *
 * 历史坑：早期版本只用 `[A-Za-z]:\\{1,2}[^\\\s"']*(?:DeepseekHermes|dsh-zentao-panel)[\\/]`，
 * 其中 `[^\\\s"']*` 不允许路径中间出现反斜杠，于是**多级真实路径全部漏报**
 * （典型的 `盘符:\某目录\DeepseekHermes\data\` 判定为不命中），给了虚假的安全感。
 * 现在的规则用 `[^\n"']*?` 允许跨越多级目录，并拆成三条互补规则；
 * 对应的正/反例夹具在 `test/pack-check-path.test.mjs` 里，改动规则前先跑它。
 */
const FORBIDDEN_CONTENT = [
  { label: '禅道会话 Cookie（真实 zentaosid）', re: /zentaosid=[0-9a-f]{16,}/i },
  /**
   * 网页端长期 cookie（`za`/`zp`）。
   *
   * 为什么必须单独加：批次 5 起插件用它们访问作用域端点（`/my-work-*.json`），
   * 有效期约 30 天，**与密码同级**（拿到即可冒充登录态读数据）。
   * 而上面那条 `zentaosid=` 规则**拦不住它们**——`za`/`zp` 是另外两个键。
   *
   * 实测过的漏网样本（本条规则就是为它们加的）：
   *   `za=a1b2c3…`（裸键值对）
   *   `"zp": "x9y8z7…"`（JSON 字段）
   * 二者原先都**静默通过**——而被扫的正是"将进包的源文件/文档/夹具"，
   * 一次误粘贴就是一次凭据泄漏。
   *
   * 值长度取 16+：真实值是长随机串；短的 `za=`/`zp=`（如文档里的占位说明）
   * 不会被误伤。
   */
  { label: '禅道网页端长期 Cookie（za/zp）', re: /["']?z[ap]["']?\s*[:=]\s*["']?[A-Za-z0-9]{16,}/i },
  { label: '账号密码字面量', re: /"password"\s*:\s*"(?!\*{3}|")([^"]{3,})"/ },
  // 作者专属环境目录：盘符路径里跨多级命中插件自有的数据目录名（正/反斜杠都认）
  { label: '作者本机绝对路径', re: /[A-Za-z]:[\\/][^\n"']*?(?:DeepseekHermes|dsh-zentao-panel)/i },
  // Windows 用户目录：`C:\Users\<真实用户名>`（`<你>` 这类占位不会被命中）
  { label: '本机用户目录路径', re: /[A-Za-z]:[\\/](?:Users|用户)[\\/][A-Za-z0-9._-]+/i },
  // POSIX 家目录
  { label: 'POSIX 家目录路径', re: /\/(?:home|Users)\/[A-Za-z0-9._-]+\// },
  /**
   * 真实线下任务 ID（业务数据片段）。
   *
   * 为什么必须加：这条是**实际漏过一次**的规则，不是预防性加固。
   * 2026-12-07 交付前审计发现 `lib/workbench-store.mjs` 的一句注释里
   * 写着作者本机某条真实任务的具体 id（`off_<base36>_<4位>`），
   * 而当时 pack:check **完全没反应**——它只认凭据与路径形状，
   * 不认识"业务数据"。tgz 已打包，等于把作者的一条真实任务 id 分发了出去。
   *
   * 规则形状：`off_` + 6 位以上 base36 + `_` + 恰好 4 位 base36。
   * 源码里的**合法写法**只有三种，都不会被误伤：
   *   `off_<时间戳>_<随机>`（中文占位）
   *   `off_<base36...`（模板字面量前缀，后面紧跟 `${`）
   *   `off_${base}`（模板插值）
   * 三者都在 `_` 后不具备"恰好 4 位字母数字再终止"的形状。
   */
  { label: '真实线下任务 ID（业务数据）', re: /\boff_[a-z0-9]{6,}_(?![\s<${])[a-z0-9]{4}\b/i },
]

/** 只对这些文本文件做内容扫描（二进制跳过）。 */
const TEXT_EXT = new Set(['.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.md', '.txt', '.svg', '.html'])

const problems = []
const warn = (message) => problems.push(message)

/** npm pack 的 JSON 输出拿实际会进包的文件清单。 */
function packedFiles() {
  // Windows 上 npm 是 .cmd，需要 shell；用整条命令字符串，避免 args 被拼接时的转义告警。
  const raw = execFileSync('npm pack --dry-run --json', {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    shell: true,
  })
  const report = JSON.parse(raw)
  const entry = Array.isArray(report) ? report[0] : report
  return (entry?.files ?? []).map((file) => file.path)
}

/** 递归列目录（跳过 node_modules，避免刷屏）。 */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

// ---------- 1. 校验实际打包清单 ----------
const packed = packedFiles()
if (LIST) {
  console.log(`将打包 ${packed.length} 个文件：`)
  for (const file of packed) console.log(`  ${file}`)
  console.log()
}

if (packed.length === 0) warn('npm pack 没有返回任何文件，检查 package.json 的 files 字段')

for (const file of packed) {
  const base = file.split('/').pop()
  if (FORBIDDEN_NAMES.some((re) => re.test(base))) warn(`打包清单含个人数据文件：${file}`)
  if (FORBIDDEN_PATHS.some((re) => re.test(file))) warn(`打包清单含禁入目录：${file}`)
  // 内容扫描：读真实文件（打包清单里的路径都是相对包根的真实路径）
  if (TEXT_EXT.has(extname(base).toLowerCase())) {
    let text = ''
    try {
      text = readFileSync(join(ROOT, file), 'utf8')
    } catch {
      continue
    }
    for (const { label, re } of FORBIDDEN_CONTENT) {
      if (re.test(text)) warn(`${file} 命中敏感内容「${label}」`)
    }
  }
}

// ---------- 2. 扫描包目录本身 ----------
for (const full of walk(ROOT)) {
  const rel = relative(ROOT, full).replace(/\\/g, '/')
  if (FORBIDDEN_NAMES.some((re) => re.test(rel.split('/').pop()))) {
    warn(`包目录存在个人数据文件（即使没进包也应删除）：${rel}`)
  }
  if (FORBIDDEN_PATHS.some((re) => re.test(rel))) {
    warn(`包目录存在不该提交的路径：${rel}`)
  }
}

// ---------- 3. 包内 markdown 的相对链接必须指向包内 ----------
/**
 * 为什么需要这条：`docs/` 是维护者文档，**故意不进包**。但 README 里一旦出现
 * `](./docs/xxx.md)` 这种相对链接，装包的用户点它就会 404——
 * 而 README 恰恰是唯一会被用户读到的文件。
 *
 * 实测触发过一次：README 重写时把「改代码前必读 docs/DESIGN-NOTES.md」写成了相对链接。
 * 正确做法是写 GitHub 绝对 URL（仓库里能点、包外也能点）。
 */
const packedSet = new Set(packed)
for (const file of packed) {
  const base = file.split('/').pop()
  if (!/\.(md|markdown)$/i.test(base)) continue
  let text = ''
  try {
    text = readFileSync(join(ROOT, file), 'utf8')
  } catch {
    continue
  }
  for (const m of text.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)) {
    const target = m[1].replace(/^\.\//, '').split('#')[0]
    if (target === '') continue
    // 相对 README 自身所在目录解析（README 都在包根）
    if (!packedSet.has(target)) {
      warn(`${file} 的相对链接指向包外文件：${m[1]}（docs/scripts/test/ 不进包，请改用 GitHub 绝对 URL）`)
    }
  }
}

// ---------- 结论 ----------
if (problems.length > 0) {
  console.error('打包自检未通过：\n')
  for (const problem of problems) console.error(`  ✖ ${problem}`)
  console.error(`\n共 ${problems.length} 项。修正后重跑。`)
  process.exit(1)
}

console.log(`打包自检通过：${packed.length} 个文件，无个人数据 / 凭据 / 缓存。`)
