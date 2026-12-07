// 复刻 DSH app-boot 的兼容性判定（lib/index.js:1099-1107），验证 engines.dsh 会放行。
//
// 用法：
//   node scripts/verify-engines.mjs [package.json 路径] [dsh-app-boot 的 package.json 路径]
//
// 两个路径都可省略：package.json 默认取仓库根，app-boot 默认从 DSH 安装位置自动探测。
// 探不到时只打印“其他版本下的表现”表格，不做 PASS/BLOCK 总判定（不假装测过）。
import { createRequire } from 'node:module'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 找一个可用的 semver：本插件没有自己的 node_modules，所以依次尝试
 * ① 常规解析 ② 本仓库 node_modules ③ 从 DSH 安装位置向上找（DSH 自带 semver）。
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

/** 定位运行中的 DSH 版本（app-boot 的 package.json），尽量不依赖硬编码路径。 */
function findAppBoot() {
  // 1) 显式参数
  const explicit = process.argv[3]
  if (explicit !== undefined) return existsSync(explicit) ? explicit : null

  // 2) 让 Node 自己解析 @deepseek-ai/dsh-app-boot（覆盖全局安装与本地安装）
  try {
    return require.resolve('@deepseek-ai/dsh-app-boot/package.json')
  } catch {
    /* 继续尝试 */
  }

  // 3) 从 npm 全局根目录猜。Windows 上 npm 是 .cmd，必须借 shell 启动；
  //    命令写成单个字符串，避免 Node 对「args + shell」发 DEP0190 告警。
  try {
    const globalRoot = execFileSync('npm root -g', { encoding: 'utf8', shell: true }).trim()
    const candidate = join(globalRoot, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-app-boot', 'package.json')
    if (existsSync(candidate)) return candidate
  } catch {
    /* 继续 */
  }

  return null
}

const pkgPath = process.argv[2] ?? join(ROOT, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const range = pkg?.engines?.dsh
console.log('插件 package.json =', pkgPath)
console.log('插件 engines.dsh  =', range)

if (!range) {
  console.error('该 package.json 没有声明 engines.dsh，无需判定。')
  process.exit(1)
}

const appBoot = findAppBoot()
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

if (appBoot === null) {
  console.log('未找到本机 DSH 安装（dsh-app-boot），跳过“当前 runtime”总判定。')
  console.log('可用第二个参数显式指定 dsh-app-boot 的 package.json 路径。')
} else {
  const runtime = JSON.parse(readFileSync(appBoot, 'utf8')).version
  console.log('当前 DSH runtime  =', runtime)
  console.log('判定 =', satisfies(runtime, range) ? 'PASS（可安装）' : 'BLOCK（会被拒）')
}

console.log('\n其他版本下的表现：')
for (const v of ['0.2.2-rc.4', '0.2.2-rc.5', '0.2.2-rc.6', '0.2.2', '0.2.3-rc.1', '0.2.9', '0.3.0-rc.1', '0.3.0', '0.4.0']) {
  console.log(`   ${v.padEnd(14)} ${satisfies(v, range) ? 'PASS' : 'BLOCK'}`)
}
