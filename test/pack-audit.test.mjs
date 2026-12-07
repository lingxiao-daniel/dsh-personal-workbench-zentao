/**
 * `scripts/pack-audit.mjs` 的回归测试。
 *
 * 这个脚本是**一次实际泄漏之后**写的：`pack-check` 只能拦已知形状
 * （凭据/路径/任务 ID），拦不住"某条真实需求标题被顺手粘进注释"。
 * 那次是靠人工反查发现的——"人工"不是机制，所以固化成命令。
 *
 * 这里断言它最关键的三件事，任何一边退化都会让"审计通过"变成空话：
 *   ① 指纹分类正确：自由文本/身份类值必须入选，领域枚举/纯日期/纯数字必须排除——
 *      上一轮 213 条噪声几乎全是领域枚举，噪声会淹掉真实命中；
 *   ② 纯 Node 的 tar 解析器真的能解出 npm 产出的 tgz（不依赖外部 tar 命令）；
 *   ③ 输出必须脱敏：审计工具自己不能把密码/cookie 打到终端和 CI 日志里
 *      （第一版就漏了这一点，`--verbose` 明文打印了密码和 zp）。
 *
 * 测试用**合成数据**，不含任何真实凭据或业务内容。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..')
const SRC = readFileSync(join(ROOT, 'scripts', 'pack-audit.mjs'), 'utf8')

/**
 * 从脚本源码里抽出 `isUsableProbe`，在测试里直接执行。
 *
 * 为什么重新求值而不是 import：脚本顶层就是主流程（会读真数据、可能 process.exit），
 * import 它会在跑测试时真的去审计一遍。这里只取这一个纯函数。
 */
function loadIsUsableProbe() {
  const start = SRC.indexOf('function isUsableProbe')
  assert.ok(start >= 0, 'pack-audit.mjs 里找不到 isUsableProbe')
  // 取到该函数结束（下一个顶层 `}` 后跟空行/注释）
  const body = SRC.slice(start, SRC.indexOf('\n}', start) + 2)
  const domainStart = SRC.indexOf('const DOMAIN_ENUMS')
  const domainEnd = SRC.indexOf('])', domainStart) + 2
  const domain = SRC.slice(domainStart, domainEnd).replace('const DOMAIN_ENUMS', 'const DOMAIN_ENUMS')
  // eslint-disable-next-line no-new-func
  return new Function(`${domain}\n${body}\nreturn isUsableProbe`)()
}

const isUsableProbe = loadIsUsableProbe()

test('自由文本与身份类值必须入选为指纹', () => {
  const mustCatch = [
    ['off_abc123def_xy99', 12],        // 任务 id 形态
    ['某条真实的业务标题', 6],           // 业务标题（合成）
    ['张三李四', 3],                    // 人名
    ['someone@example.com', 5],        // 邮箱
    ['192.168.1.1', 6],                // 内网主机（有区分度）
  ]
  for (const [value, min] of mustCatch) {
    assert.ok(isUsableProbe(value, min), `${JSON.stringify(value)} 应被当作指纹`)
  }
})

test('领域枚举与低区分度值必须排除（否则噪声淹掉真实命中）', () => {
  const mustIgnore = [
    ['done', 5], ['create', 5], ['update', 5], ['closed', 5], ['active', 5],
    ['assign', 5], ['progress', 5], ['resolved', 5], ['reviewing', 5],
    ['12345', 4],                      // 纯数字
    ['2026-11-26', 6],                 // 纯日期
    ['2026-12-07T05:59:34.000Z', 6],   // 时间戳
    ['abc', 6],                        // 太短
  ]
  for (const [value, min] of mustIgnore) {
    assert.ok(!isUsableProbe(value, min), `${JSON.stringify(value)} 不应被当作指纹`)
  }
})

test('必须存在凭据脱敏机制（审计工具自己不能成为泄漏源）', () => {
  assert.match(SRC, /SECRET_LABELS/, '缺少 SECRET_LABELS —— 凭据会被明文打印')
  assert.match(SRC, /<已隐去>/, '缺少脱敏输出')
  // --verbose 打印指纹时必须走 redact()
  assert.match(SRC, /for \(const p of probes\) console\.log\(`\s*\$\{redact\(p\)\}/,
    '--verbose 打印指纹没有走 redact()')
  // 命中行同样要脱敏
  assert.match(SRC, /含 \$\{redact\(/, '命中行未脱敏')
})

test('tar 解析器是纯 Node 实现，不依赖外部 tar 命令', () => {
  assert.match(SRC, /from 'node:zlib'/, '应使用 node:zlib 解 gzip')
  assert.match(SRC, /function readTar/, '应自带 tar 解析器')
  assert.doesNotMatch(SRC, /execFileSync\(\s*'tar'/, '不应依赖外部 tar 命令')
})

test('tgz 解析器能解出真实 tgz 的完整文件清单', async (t) => {
  const tgzs = existsSync(ROOT)
    ? readdirSync(ROOT).filter((n) => n.endsWith('.tgz'))
    : []
  if (!tgzs.length) {
    t.skip('本仓库暂无 tgz，跳过（先 pnpm pack）')
    return
  }
  // 动态导入会执行主流程，所以这里手工复刻解析路径：
  // 用 child_process 跑 --self-test，它内部就做了 tgz 解析自检。
  const { execFileSync } = await import('node:child_process')
  const out = execFileSync('node', ['scripts/pack-audit.mjs', '--self-test'], {
    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })
  assert.match(out, /tgz 解析自检通过/, `自检未通过 tgz 解析：\n${out}`)
  assert.match(out, /自检通过/, '自检应整体通过')
})

test('指纹来源覆盖 account.json 与 workbench.db 两类', () => {
  assert.match(SRC, /account\.json/, '应读取 account.json 取凭据指纹')
  assert.match(SRC, /workbench\.db/, '应读取 workbench.db 取业务指纹')
})

test('数据目录解析必须与 index.js 的优先级一致', () => {
  // index.js: DSH_WORKBENCH_DATA_DIR > DSH_HOME/dsh-zentao-panel > profile 兜底
  assert.match(SRC, /DSH_WORKBENCH_DATA_DIR/, '缺少 DSH_WORKBENCH_DATA_DIR')
  assert.match(SRC, /DSH_HOME/, '缺少 DSH_HOME')
  assert.match(SRC, /dsh-zentao-panel/, '缺少 dsh-zentao-panel 目录名')
})

test('新表未分类时应提示而不是静默跳过', () => {
  assert.match(SRC, /COLUMN_TIER/, '缺少列分类表')
  assert.match(SRC, /无分类规则，已跳过/, '未分类的表必须给出提示，否则新表会被静默漏掉')
})
