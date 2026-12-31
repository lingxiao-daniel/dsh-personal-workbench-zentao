// 复刻 DSH app-boot 的兼容性判定（lib/index.js:1099-1107），验证 engines.dsh 会放行。
//
// 用法：
//   node scripts/verify-engines.mjs [package.json 路径] [dsh-app-boot 的 package.json 路径]
//   node scripts/verify-engines.mjs --runtime 0.4.0-rc.1
//   node scripts/verify-engines.mjs --desktop "<DSH Desktop 安装目录>"
//
// 关键约定：脚本只做判定，**不猜**运行版本。探测到的每个来源都会打印出处；
// 若本机同时存在 Desktop 与 npm 全局旧版，脚本会提示用 --runtime/--desktop 指定，
// 以免拿残留旧版冒充"当前 runtime"。
import { createRequire } from 'node:module'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 找一个可用的 semver：本插件没有自己的 node_modules，所以依次尝试
 * ① 常规解析 ② 本仓库 node_modules ③ 从 app-boot 路径逐级向上找（DSH 自带 semver）。
 * 全部失败才放弃判定——不伪造结果。
 */
function loadSemver(appBootPath) {
  const tried = []
  const attempt = (loader, label) => {
    try {
      const mod = loader()
      if (mod && typeof mod.satisfies === 'function') return mod
    } catch {
      tried.push(label)
    }
    return null
  }

  let mod = attempt(() => require('semver'), 'require("semver")')
  if (mod) return mod

  mod = attempt(() => require(join(ROOT, 'node_modules', 'semver')), '本仓库 node_modules/semver')
  if (mod) return mod

  // 从 app-boot 路径逐级向上找 node_modules/semver（DSH 安装目录里一定有）
  if (appBootPath !== null) {
    let dir = dirname(appBootPath)
    for (let depth = 0; depth < 8; depth += 1) {
      const candidate = join(dir, 'node_modules', 'semver')
      mod = attempt(() => require(candidate), candidate)
      if (mod) return mod
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
  }

  return null
}

/** 读一个 JSON 文件；读不到返回 null（不抛）。 */
function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/**
 * 从 Desktop 安装目录读出 dshVersion。
 *
 * 接受三种形态的入参：安装根（含 resources/app.asar）、resources/app.asar 本身、
 * 或 app.asar 里的 desktop-runtime.json。
 *
 * ⚠️ app.asar 是归档文件：只有 Electron/DSH 宿主的 fs 有 asar 兜底能读进去，
 * 普通 node（在用户终端里跑本脚本）看不到内部文件。所以这条探测只在能读到
 * desktop-runtime.json 时生效，读不到就返回 null 交给下一个来源——不假装读过。
 */
function readDesktopRuntime(input) {
  if (typeof input !== 'string' || input === '') return null
  let base = input
  try {
    if (existsSync(base) && statSync(base).isFile() && base.endsWith('.json')) {
      const manifest = readJson(base)
      const version = manifest?.release?.dshVersion
      if (typeof version === 'string' && version !== '') return { version, from: base }
      return null
    }
  } catch {
    /* 继续按目录形态找 */
  }
  const candidates = [
    join(base, 'desktop-runtime.json'),
    join(base, 'app.asar', 'desktop-runtime.json'),
    join(base, 'resources', 'app.asar', 'desktop-runtime.json'),
  ]
  for (const candidate of candidates) {
    const manifest = readJson(candidate)
    const version = manifest?.release?.dshVersion
    if (typeof version === 'string' && version !== '') return { version, from: candidate }
  }
  return null
}

/** 定位 dsh-app-boot 的 package.json（真实目录安装；asar 内部读不到）。 */
function findAppBoot(explicitPath) {
  if (explicitPath !== undefined) return existsSync(explicitPath) ? explicitPath : null

  // 让 Node 自己解析 @deepseek-ai/dsh-app-boot（覆盖全局安装与本地安装）
  try {
    return require.resolve('@deepseek-ai/dsh-app-boot/package.json')
  } catch {
    /* 继续尝试 */
  }

  // 从 npm 全局根目录猜。Windows 上 npm 是 .cmd，必须借 shell 启动；
  // 命令写成单个字符串，避免 Node 对「args + shell」发 DEP0190 告警。
  try {
    const globalRoot = execFileSync('npm root -g', { encoding: 'utf8', shell: true }).trim()
    const candidate = join(globalRoot, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json')
    if (existsSync(candidate)) return candidate
  } catch {
    /* 继续 */
  }

  return null
}

// ---------- 命令行 ----------
const argv = process.argv.slice(2)
/** 取 `--flag value` 形式的参数；未给出返回 undefined。 */
function flag(name) {
  const i = argv.indexOf(name)
  if (i < 0) return undefined
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) {
    console.error(`参数 ${name} 缺少取值。`)
    process.exit(1)
  }
  return value
}
const positional = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')))

const explicitRuntime = flag('--runtime')
const explicitDesktop = flag('--desktop')
const pkgPath = positional[0] ?? join(ROOT, 'package.json')
const bootPathArg = positional[1]

const pkg = readJson(pkgPath)
if (pkg === null) {
  console.error('读不到插件 package.json：', pkgPath)
  process.exit(1)
}
const range = pkg?.engines?.dsh
console.log('插件 package.json =', pkgPath)
console.log('插件 engines.dsh  =', range)

if (!range) {
  console.error('该 package.json 没有声明 engines.dsh，无需判定。')
  process.exit(1)
}

// ---------- 定位运行版本（按可信度排序，并保留出处） ----------
let resolved = null
if (explicitRuntime !== undefined) {
  resolved = { version: explicitRuntime.replace(/^v/, ''), source: '命令行 --runtime' }
}
if (resolved === null && explicitDesktop !== undefined) {
  const desktop = readDesktopRuntime(explicitDesktop)
  if (desktop !== null) {
    resolved = { version: desktop.version, source: `命令行 --desktop → ${desktop.from}` }
  } else {
    console.log('⚠️ --desktop 指向的位置读不到 desktop-runtime.json（普通 node 读不进 app.asar）。')
  }
}
if (resolved === null) {
  const fromEnv = process.env.DSH_RUNTIME_VERSION
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    resolved = { version: fromEnv.trim().replace(/^v/, ''), source: '环境变量 DSH_RUNTIME_VERSION' }
  }
}
if (resolved === null) {
  const desktopEnv = process.env.DSH_DESKTOP_DIR
  if (typeof desktopEnv === 'string' && desktopEnv.trim() !== '') {
    const desktop = readDesktopRuntime(desktopEnv.trim())
    if (desktop !== null) resolved = { version: desktop.version, source: `环境变量 DSH_DESKTOP_DIR → ${desktop.from}` }
  }
}

// 最后才回落到 app-boot：它可能是 npm 全局的残留旧版，所以放在最低优先级，
// 且把完整路径打进来源，方便一眼判断是不是 Desktop。
const appBoot = findAppBoot(bootPathArg)
if (resolved === null && appBoot !== null) {
  const manifest = readJson(appBoot)
  if (typeof manifest?.version === 'string' && manifest.version !== '') {
    resolved = { version: manifest.version, source: appBoot }
  }
}

const semver = loadSemver(appBoot)

// DSH 的原始实现：
//   function satisfies(runtimeVersion, range) {
//     return range.trim() !== "" && semver.satisfies(runtimeVersion, range, { includePrerelease: true });
//   }
const satisfies = semver
  ? (runtimeVersion, r) => r.trim() !== '' && semver.satisfies(runtimeVersion, r, { includePrerelease: true })
  : null

if (!satisfies) {
  console.error('本机找不到可用的 semver，跳过 PASS/BLOCK 判定（不伪造结果）。')
  console.error('提示：在插件仓库内执行 `npm install semver --no-save` 后重跑。')
  process.exit(2)
}

if (resolved === null) {
  console.log('未找到本机 DSH 运行版本，跳过“当前 runtime”总判定。')
  console.log('可用 `--runtime <版本>` 或 `--desktop <Desktop 安装目录>` 显式指定。')
} else {
  console.log('当前 DSH runtime  =', resolved.version)
  console.log('                   （来源：' + resolved.source + '）')
  console.log('判定 =', satisfies(resolved.version, range) ? 'PASS（可安装）' : 'BLOCK（会被拒）')
  // 拿 npm 全局的旧版当"当前 runtime"是本机常见的假信号，明确点出来。
  if (/[\\/]AppData[\\/]Roaming[\\/]npm[\\/]/.test(resolved.source) || /[\\/]npm[\\/]node_modules/.test(resolved.source)) {
    console.log('提示：这个来源是 npm 全局安装。若你在跑 Desktop，它可能只是残留旧版；')
    console.log('      请用 `--runtime <版本>` 或 `--desktop <Desktop 安装目录>` 指定真实版本。')
  }
}

console.log('\n其他版本下的表现：')
for (const v of ['0.2.9', '0.3.0', '0.3.9', '0.4.0-rc.1', '0.4.0', '0.4.9', '0.5.0-rc.1', '0.5.0']) {
  console.log(`   ${v.padEnd(14)} ${satisfies(v, range) ? 'PASS' : 'BLOCK'}`)
}
